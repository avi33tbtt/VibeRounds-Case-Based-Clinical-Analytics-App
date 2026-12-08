'use strict';
// FHIR_EMR_INTEGRATION.md EMR-2 on a REAL database: rows shaped like the EMR feed (fhir_*_emr) work in this app. PROTOTYPE. Synthetic data only.
// Runs only when TEST_DATABASE_URL points at a SCRATCH database (it drops and creates fhir_* tables):
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/case_test node --test test/emr-rows-db.test.js
// emr-feed.fixture.json is the json_content of every row the EMR projector wrote (EMR repo: seedStore seed 7 count 4 plus one SNOMED CT immunization),
// already de-identified and with the derived blood pressure component rows. The EMR writes the tables directly (import refuses `emr`), so this does too.
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const S = require('../server');
const { validateResult } = require('../case-analytics');
const { resources } = require('./emr-feed.fixture.json');

const DB = process.env.TEST_DATABASE_URL, quiet = { log() {}, info() {}, warn() {}, error() {} };
const skip = DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)';
const ofType = (t) => resources.filter((r) => r.resourceType === t);
const PATIENTS = ofType('Patient').map((p) => p.id), KEYS = PATIENTS.map((id) => `batch:emr/${id}`);
const hasCode = (r, c) => r.code?.coding?.[0]?.code === c;
const ASOF = '2026-12-01';
let pool, srv, call;

const wipe = async () => { const r = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','provider_registry','code_enrichment','app_settings'))"); for (const x of r.rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`); };
const run = async (id, mode, args = {}) => {
  const r = await call('POST', '/api/case-analytics/run', { id, mode, cases: KEYS, context: { asOf: ASOF }, args });
  assert.strictEqual(r.status, 200, `${id} ${mode}: ${JSON.stringify(r.json).slice(0, 300)}`);
  return r.json.result;
};
const section = (res, id) => res.sections.find((s) => s.id === id);

test.before(async () => {
  if (skip) return;
  pool = new Pool({ connectionString: DB });
  await wipe();
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'test-import-password' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-import-password': 'test-import-password' }, body: body && JSON.stringify(body) }); return { status: res.status, json: await res.json().catch(() => null) }; };
  assert.strictEqual((await call('POST', '/api/init-schema', {})).status, 200);
  for (const sql of S.batchDdl('emr')) await pool.query(sql);
  for (const r of resources) {
    const [type, values] = S.mapResource(r, r.id, JSON.stringify(r), 'emr');
    const cols = (await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name NOT IN ('id','imported_at') ORDER BY ordinal_position", [`fhir_${type}_emr`])).rows.map((x) => x.column_name);
    assert.strictEqual(cols.length, values.length, type);
    await pool.query(`INSERT INTO fhir_${type}_emr (${cols.join()}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join()})`, values);
  }
});
test.after(async () => { if (skip) return; await new Promise((r) => srv.close(r)); await wipe(); await pool.end(); });

test('SNOMED CT vaccine code: stored with its system and shown in the Explorer', { skip }, async () => {
  const imm = ofType('Immunization')[0], pid = imm.patient.reference.slice('Patient/'.length);
  const row = (await pool.query("SELECT patient_id, vaccine_code, json_content->'vaccineCode'->'coding'->0->>'system' AS system FROM fhir_immunization_emr")).rows;
  assert.deepStrictEqual(row, [{ patient_id: pid, vaccine_code: '46233009', system: 'http://snomed.info/sct' }]);
  const d = await call('GET', `/api/explorer/patient?batchId=emr&id=${pid}`);
  assert.strictEqual(d.status, 200, JSON.stringify(d.json));
  assert.deepStrictEqual(d.json.immunizations, [{ code: '46233009', display: 'Influenza virus vaccine', date: '2026-10-05' }]);
});

test('blood pressure: analytics read each reading once from the component rows, never from the panel', { skip }, async () => {
  const panels = ofType('Observation').filter((r) => hasCode(r, '85354-9'));
  assert.ok(panels.length > 0);
  for (const c of ['8480-6', '8462-4']) assert.strictEqual(ofType('Observation').filter((r) => hasCode(r, c)).length, panels.length);
  const v2 = section(await run('htn-bp-control', 'v2'), 'overview');
  const sum = (name) => v2.rows.reduce((n, r) => n + Number(r[v2.cols.indexOf(name)]), 0);
  assert.strictEqual(sum('Systolic results'), panels.length);
  assert.strictEqual(sum('Diastolic results'), panels.length);
  assert.strictEqual(sum('Results in another unit (not read)'), 0);
  // V4 pairs systolic with diastolic by day: one reading per panel
  const v4 = section(await run('htn-bp-control', 'v4'), 'overview');
  assert.strictEqual(v4.rows.reduce((n, r) => n + Number(r[v4.cols.indexOf('Blood pressure days')]), 0), panels.length);
  // The panel row is still a record: the Explorer lists it, with no number and no flag, beside its two component rows
  for (const id of PATIENTS) {
    const mine = ofType('Observation').filter((r) => r.subject.reference === 'Patient/' + id);
    const d = await call('GET', `/api/explorer/patient?batchId=emr&id=${id}`);
    assert.strictEqual(d.json.counts.labs, mine.length);
    const shown = d.json.labs.filter((l) => l.code === '85354-9');
    assert.strictEqual(shown.length, mine.filter((r) => hasCode(r, '85354-9')).length);
    for (const l of shown) assert.deepStrictEqual([l.value, l.flag], [null, null]);
  }
});

test('year-only birth dates: stored as 1 January in any time zone, and age is counted from that day', { skip }, async () => {
  const rows = (await pool.query("SELECT patient_id, to_char(birth_date, 'YYYY-MM-DD') AS b, date_part('year', age(CURRENT_DATE, birth_date))::int AS a FROM fhir_patient_emr")).rows;
  assert.strictEqual(rows.length, PATIENTS.length);
  for (const r of rows) {
    assert.match(r.b, /^\d{4}-01-01$/);
    assert.strictEqual(r.b, ofType('Patient').find((p) => p.id === r.patient_id).birthDate);
    const d = await call('GET', `/api/explorer/patient?batchId=emr&id=${r.patient_id}`);
    assert.strictEqual(d.json.patient.ageYears, r.a);
  }
});

test('pseudonymous ids: every analytic runs on the EMR batch in every mode and every record reference resolves', { skip }, async () => {
  for (const r of resources) assert.match(r.id, /^[a-z]+-[0-9a-f]{24}(-\d+-\d)?$/);
  const list = await call('GET', '/api/explorer/patients?batchId=emr');
  assert.strictEqual(list.status, 200, JSON.stringify(list.json));
  for (const id of PATIENTS) assert.ok(JSON.stringify(list.json).includes(id), id);
  const cat = (await call('GET', '/api/case-analytics/catalog')).json.analytics;
  let linked = 0;
  for (const a of cat) for (const mode of a.modes.filter((m) => ['v1', 'v2', 'v4'].includes(m))) {
    const res = await run(a.id, mode, a.id === 'what-changed' ? { since: '2024-01-01' } : {});
    assert.ok(validateResult(res).ok, `${a.id} ${mode}`);
    const refs = new Map();
    const add = (l) => { for (const x of [].concat(l || [])) if (x?.resource && x.id) refs.set(x.resource + '/' + x.id, x); };
    for (const s of res.sections) {
      for (const l of s.drill || []) add(l);
      for (const x of s.series || []) for (const p of x.points || []) add(p.ref);
      for (const l of s.lanes || []) for (const e of l.events || []) add(e.ref);
    }
    const all = [...refs.values()]; linked += all.length;
    for (let i = 0; i < all.length; i += 200) {
      const chunk = all.slice(i, i + 200);
      const d = await call('POST', '/api/case-drill', { cases: KEYS, mode, context: { asOf: ASOF }, refs: chunk });
      assert.strictEqual(d.status, 200, `${a.id} ${mode}`);
      assert.strictEqual(d.json.result.rows.length, chunk.length, `${a.id} ${mode}: a reference did not resolve`);
    }
  }
  assert.ok(linked > 0);
});
