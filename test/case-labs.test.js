'use strict';
// Checks for row D4a1: case-catalog.js, analytic 4 "Lab and vital trends" in V2. Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const L = T.LABS, LOINC = T.SYSTEMS.loinc;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const ob = (id, code, o = {}) => ({ patient_id: id, code, code_system: LOINC, unit: '%', n: 1, n_num: 1, lo: 1, hi: 1, ...o });

function stub({ p = P, rows = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM ob GROUP BY/.test(sql)) return { rows };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'lab-trends', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });

test('the analytic is registered with V2 only; V1 and V4 are refused', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'lab-trends');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v2']); assert.strictEqual(a.text, undefined);
  for (const mode of ['v1', 'v4']) await assert.rejects(stub().eng.run(req({ mode })), e => e.status === 400 && e.code === 'MODE_NOT_OFFERED', mode);
});

test('V2 lists each code and unit apart with counts, lowest and highest, names LOINC codes only, counts records without a number or code, reads no date', async () => {
  const s = stub({ rows: [
    ob('p1', L.hba1c.code, { n: 4, n_num: 3, lo: 5.9, hi: 8.1 }), ob('p1', L.hba1c.code, { unit: 'mmol/mol', n: 1, lo: 48, hi: 48 }),
    ob('p1', L.sbp.code, { unit: null, code_system: null, n: 2, n_num: 0, lo: null, hi: null }), ob('p1', L.bmi.code, { code_system: 'http://example.org/local', unit: 'kg/m2' }),
    ob('p1', null, { n: 3 }), ob('p1', ' ', { n: 1 }), ob('outsider', L.hba1c.code, { n: 9 })] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'tests']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 4, 3, 5, 3, 4], ['p2', 0, 0, 0, 0, 0]]);
  const rows = r.sections[1].rows; assert.strictEqual(rows.length, 4);
  assert.deepStrictEqual(rows.find(x => x[1] === L.hba1c.code && x[4] === '%'), ['p1', L.hba1c.code, LOINC, L.hba1c.display, '%', 4, 3, 5.9, 8.1]);
  assert.deepStrictEqual(rows.find(x => x[1] === L.sbp.code), ['p1', L.sbp.code, null, L.sbp.display, null, 2, 0, null, null]);
  assert.strictEqual(rows.find(x => x[1] === L.bmi.code)[3], null, 'another code system gets no demo name');
  assert.ok(r.notes.includes('p1: 4 lab or vital record(s) have no code, so V2 cannot list them.'));
  assert.ok(r.notes.includes('p1: 3 coded record(s) have no stored number; they are counted but are not part of the lowest or highest value.'));
  assert.match(r.notes[0], /^V2 uses codes only.*never converted.*no reference range, goal or abnormal flag/); assert.ok(!JSON.stringify(r).includes('outsider'));
  const q = s.log.find(x => / FROM ob GROUP BY/.test(x.sql)).sql; assert.ok(!/_date|json_content/.test(q.slice(q.lastIndexOf(') SELECT '))), 'no date and no raw FHIR');
});

test('missing cases and more than 2000 rows are reported', async () => {
  const rows = Array.from({ length: 2001 }, (_, i) => ob('p1', 'C' + String(i).padStart(4, '0')));
  const r = await stub({ p: [], rows }).eng.run(req({ patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows.length, 2000); assert.ok(r.notes.includes('Only the first 2000 lab and vital rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the V2 lab summary of the six demo cases agrees with the base table', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, b) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(b) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const res = await call('/api/case-analytics/run', { id: 'lab-trends', mode: 'v2', cases: ids.map(id => `batch:dbx/${id}`) }); const j = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(j));
    const out = j.result || j; let numbers = 0;
    for (const id of ids) {
      const q = (await pool.query("SELECT code, unit, count(*)::int AS n, count(value)::int AS m, min(value)::float8 AS lo, max(value)::float8 AS hi FROM fhir_observation_dbx WHERE patient_id = $1 AND btrim(coalesce(code, '')) <> '' GROUP BY code, code_system, unit", [id])).rows;
      const mine = out.sections[1].rows.filter(x => x[0] === id); assert.strictEqual(mine.length, q.length, id);
      for (const w of q) { const row = mine.find(x => x[1] === w.code && x[4] === (w.unit || null)); assert.deepStrictEqual(row.slice(5), [w.n, w.m, w.lo, w.hi], `${id} ${w.code}`); numbers += w.m; }
    }
    assert.ok(numbers > 0, 'the pack has numeric results');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
