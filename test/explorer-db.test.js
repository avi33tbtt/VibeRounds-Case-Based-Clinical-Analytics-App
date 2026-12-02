'use strict';
// Row C2b on a REAL database. Runs only when TEST_DATABASE_URL points at a SCRATCH database (it creates and drops fhir_* tables):
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/case_test node --test test/explorer-db.test.js
// Loads the six demo cases through the real import route, then checks the explorer's richness against plain SQL counts.
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const S = require('../server');
const { buildDemoPack } = require('../demo-pack');

const DB = process.env.TEST_DATABASE_URL, PW = 'test-import-password', quiet = { log() {}, warn() {}, error() {} };
const skip = DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)';
const wipe = async pool => { const r = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','provider_registry','code_enrichment','app_settings'))"); for (const x of r.rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`); };

test('explorer richness on the demo pack matches plain SQL counts, and filters behave', { skip }, async () => {
  const pool = new Pool({ connectionString: DB });
  await wipe(pool);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: PW }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-import-password': PW }, body: body && JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  try {
    assert.strictEqual((await call('POST', '/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), id = p => pack.cases.find(c => c.profile === p).patientId;
    const imp = await call('POST', '/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle }); assert.strictEqual(imp.status, 200, JSON.stringify(imp.json));
    const list = async q => { const r = await call('GET', '/api/explorer/patients?batchId=dbx' + (q || '')); assert.strictEqual(r.status, 200, JSON.stringify(r.json)); return r.json; };
    const all = await list(); assert.strictEqual(all.total, 6); assert.strictEqual(all.patients.length, 6);
    const by = Object.fromEntries(all.patients.map(p => [p.patientId, p]));
    // counts equal a direct count per table
    for (const p of all.patients) {
      for (const [k, tbl] of [['conditions', 'diagnosis'], ['labs', 'observation'], ['medications', 'medication'], ['encounters', 'encounter'], ['allergies', 'allergy'], ['procedures', 'procedure'], ['immunizations', 'immunization']]) {
        const n = (await pool.query(`SELECT COUNT(*)::int AS n FROM fhir_${tbl}_dbx WHERE patient_id = $1`, [p.patientId])).rows[0].n;
        assert.strictEqual(p.counts[k], n, `${p.patientId} ${k}`);
      }
      assert.strictEqual(p.counts.records, Object.entries(p.counts).filter(([k]) => k !== 'records').reduce((a, [, v]) => a + v, 0));
      assert.ok(!/birth|json/i.test(JSON.stringify(p)));
    }
    // percentages equal an independent SQL computation (codable = dx ob rx pr im; datable = those + encounters; narrative = any resource with text.div)
    const q1 = async (sql, pid) => (await pool.query(sql, [pid])).rows[0];
    for (const p of all.patients) {
      const e = await q1(`WITH r AS (
        SELECT code <> '' AS c, onset_date IS NOT NULL AS d, 1 AS codable, json_content AS j FROM fhir_diagnosis_dbx WHERE patient_id = $1
        UNION ALL SELECT COALESCE(code,'') <> '', effective_date IS NOT NULL, 1, json_content FROM fhir_observation_dbx WHERE patient_id = $1
        UNION ALL SELECT COALESCE(medication_code,'') <> '', prescribed_date IS NOT NULL, 1, json_content FROM fhir_medication_dbx WHERE patient_id = $1
        UNION ALL SELECT COALESCE(code,'') <> '', performed_date IS NOT NULL, 1, json_content FROM fhir_procedure_dbx WHERE patient_id = $1
        UNION ALL SELECT COALESCE(vaccine_code,'') <> '', occurrence_date IS NOT NULL, 1, json_content FROM fhir_immunization_dbx WHERE patient_id = $1
        UNION ALL SELECT FALSE, start_date IS NOT NULL, 0, json_content FROM fhir_encounter_dbx WHERE patient_id = $1
        UNION ALL SELECT FALSE, FALSE, 0, json_content FROM fhir_allergy_dbx WHERE patient_id = $1)
        SELECT SUM(codable)::int AS codable, COUNT(*) FILTER (WHERE c)::int AS coded, (COUNT(*) FILTER (WHERE codable = 1) + (SELECT COUNT(*) FROM fhir_encounter_dbx WHERE patient_id = $1))::int AS datable,
          COUNT(*) FILTER (WHERE d)::int AS dated, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE COALESCE(j->'text'->>'div','') <> '')::int AS texted FROM r`, p.patientId);
      const pc = (x, y) => (y > 0 ? Math.round(x / y * 100) : null);
      assert.strictEqual(p.codedPct, pc(e.coded, e.codable), p.patientId + ' coded%'); assert.strictEqual(p.datedPct, pc(e.dated, e.datable), p.patientId + ' dated%'); assert.strictEqual(p.narrativePct, pc(e.texted, e.n), p.patientId + ' narrative%');
    }
    assert.ok(all.patients.some(p => p.counts.allergies > 0 && p.datedPct !== null), 'the check above includes a patient with allergies');
    // what each profile should look like to the three modes
    assert.deepStrictEqual(by[id('default')].modeFit, { v1: true, v2: true, v4: true });
    assert.strictEqual(by[id('text-only')].modeFit.v2, false); assert.strictEqual(by[id('text-only')].modeFit.v1, true); assert.strictEqual(by[id('text-only')].codedPct, 0);
    assert.strictEqual(by[id('no-dates')].modeFit.v4, false); assert.strictEqual(by[id('no-dates')].modeFit.v2, true);
    assert.ok(by[id('sparse')].counts.records < by[id('rich-chronic')].counts.records);
    assert.match(by[id('default')].dateRange.first, /^\d{4}-\d{2}-\d{2}$/); assert.ok(by[id('default')].dateRange.first <= by[id('default')].dateRange.last);
    // filters
    assert.ok((await list('&hasCodes=false')).patients.map(p => p.patientId).includes(id('text-only')));
    assert.ok(!(await list('&hasCodes=false')).patients.map(p => p.patientId).includes(id('default')));
    assert.ok((await list('&hasCodes=true')).patients.every(p => p.codedPct > 0));
    assert.ok((await list('&hasDates=false')).patients.every(p => p.datedPct === 0));
    const richest = (await list('&sort=richness')).patients[0]; assert.strictEqual(richest.patientId, id('rich-chronic'));
    const code = (await pool.query("SELECT code FROM fhir_diagnosis_dbx WHERE patient_id = $1 AND code IS NOT NULL LIMIT 1", [id('rich-chronic')])).rows[0].code;
    const hit = await list('&concept=' + encodeURIComponent(code)); assert.ok(hit.patients.map(p => p.patientId).includes(id('rich-chronic')));
    assert.strictEqual((await list('&concept=' + encodeURIComponent("zz'; DROP TABLE fhir_patient_dbx;--"))).total, 0);
    assert.strictEqual((await pool.query('SELECT COUNT(*)::int AS n FROM fhir_patient_dbx')).rows[0].n, 6, 'table still there');
    // two batches in one group: same patient ids twice; each row must carry only its own batch's counts
    const imp2 = await call('POST', '/api/import-fhir', { attested: true, batchId: 'dbx_2', bundle: pack.bundle }); assert.strictEqual(imp2.status, 200, JSON.stringify(imp2.json));
    const grp = (await call('GET', '/api/explorer/patients?batchGroup=dbx')).json;
    assert.strictEqual(grp.total, 12); assert.deepStrictEqual(grp.batches, ['dbx', 'dbx_2']); assert.ok(grp.patients.every(p => p.inMultipleBatches));
    for (const p of grp.patients) assert.deepStrictEqual(p.counts, by[p.patientId].counts, p.patientId + ' in ' + p.batch);
    const page = await list('&limit=2&offset=4'); assert.strictEqual(page.patients.length, 2); assert.strictEqual(page.total, 6);
  } finally { await new Promise(r => srv.close(r)); await wipe(pool); await pool.end(); }
});

test('C2c: one patient on a real database: records match plain SQL, timeline is date-ordered, group ambiguity is 409', { skip }, async () => {
  const pool = new Pool({ connectionString: DB });
  await wipe(pool);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: PW }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-import-password': PW }, body: body && JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  try {
    assert.strictEqual((await call('POST', '/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), id = p => pack.cases.find(c => c.profile === p).patientId;
    assert.strictEqual((await call('POST', '/api/import-fhir', { attested: true, batchId: 'dby', bundle: pack.bundle })).status, 200);
    const get = async (pid, q = '&batchId=dby') => call('GET', `/api/explorer/patient?id=${encodeURIComponent(pid)}${q}`);
    for (const prof of ['default', 'rich-chronic', 'sparse', 'text-only', 'no-dates', 'inpatient']) {
      const r = await get(id(prof)); assert.strictEqual(r.status, 200, prof + JSON.stringify(r.json)); const d = r.json;
      for (const [k, tbl] of [['conditions', 'diagnosis'], ['labs', 'observation'], ['medications', 'medication'], ['encounters', 'encounter'], ['allergies', 'allergy'], ['procedures', 'procedure'], ['immunizations', 'immunization']]) {
        assert.strictEqual(d.counts[k], (await pool.query(`SELECT COUNT(*)::int AS n FROM fhir_${tbl}_dby WHERE patient_id = $1`, [id(prof)])).rows[0].n, `${prof} ${k}`);
        assert.strictEqual(d[k].length, d.counts[k]);
      }
      const dated = Object.values(d.counts).reduce((a, b) => a + b, 0) - d.counts.allergies - Object.entries(d.undated).filter(([k]) => k !== 'allergy').reduce((a, [, v]) => a + v, 0);
      assert.strictEqual(d.timeline.length, dated, prof + ' timeline holds every dated record');
      assert.ok(d.timeline.every((e, i) => i === 0 || d.timeline[i - 1].date <= e.date), prof + ' ordered by date');
      assert.ok(!/birth|"name"|address|json_content|<div/i.test(JSON.stringify(d)), 'no identifying fields, no markup');
      assert.ok(d.conditions.every(c => c.note === undefined || !/</.test(c.note || '')));
    }
    const rich = (await get(id('rich-chronic'))).json; assert.ok(rich.conditions.some(c => c.display) && rich.labs.some(l => l.flag !== undefined) && rich.labs.every(l => l.value === null || typeof l.value === 'number'));
    assert.ok(rich.encounters.some(e => e.start && e.end) || rich.counts.encounters > 0);
    const nd = (await get(id('no-dates'))).json; assert.ok(Object.values(nd.undated).reduce((a, b) => a + b, 0) > 0 && nd.timeline.length < Object.values(nd.counts).reduce((a, b) => a + b, 0));
    assert.strictEqual((await get('nobody-1')).status, 404); assert.strictEqual((await get(id('default'), '&batchId=zzz')).status, 404);
    assert.strictEqual((await get("x'; DROP TABLE fhir_patient_dby;--")).status, 400);
    assert.strictEqual((await pool.query('SELECT COUNT(*)::int AS n FROM fhir_patient_dby')).rows[0].n, 6);
    // same ids in a second batch: the group is ambiguous until batch= is given
    assert.strictEqual((await call('POST', '/api/import-fhir', { attested: true, batchId: 'dby_2', bundle: pack.bundle })).status, 200);
    const amb = await get(id('default'), '&batchGroup=dby'); assert.strictEqual(amb.status, 409); assert.deepStrictEqual(amb.json.batches, ['dby', 'dby_2']);
    const pick = await get(id('default'), '&batchGroup=dby&batch=dby_2'); assert.strictEqual(pick.status, 200); assert.strictEqual(pick.json.batch, 'dby_2'); assert.strictEqual(pick.json.patient.caseKey, `group:dby/${id('default')}`);
  } finally { await new Promise(r => srv.close(r)); await wipe(pool); await pool.end(); }
});
