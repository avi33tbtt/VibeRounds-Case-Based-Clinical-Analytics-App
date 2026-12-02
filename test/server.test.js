// Checks for row B1 (server.js). The gate and pure checks always run, with no database.
// The database checks run only when TEST_DATABASE_URL points at a SCRATCH database (they create and drop tables):
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/case_test npm test
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const S = require('../server');
const { generateBundle } = require('../synthetic');

const quiet = { log() {}, warn() {}, error() {} };
const PW = 'test-import-password';

async function serve(pool, env) {
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', ...env }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    let json = null; try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, json };
  };
  return { call, close: () => new Promise(r => srv.close(r)) };
}

test('server.js self-test passes', () => { S.selftest(); });

test('gate: imports, schema init and deletes are refused without the password, and locked when none is set', async () => {
  const boom = { query() { throw new Error('the database must not be touched'); }, connect() { throw new Error('the database must not be touched'); } };
  const locked = await serve(boom, {});
  try {
    for (const [m, p] of [['POST', '/api/import-fhir'], ['POST', '/api/init-schema'], ['DELETE', '/api/batches/x'], ['DELETE', '/api/batch-groups/x']]) {
      const r = await locked.call(m, p, m === 'POST' ? {} : undefined, { 'x-import-password': 'anything' });
      assert.strictEqual(r.status, 503, `${m} ${p} with no IMPORT_PASSWORD must fail closed`);
    }
  } finally { await locked.close(); }
  const s = await serve(boom, { IMPORT_PASSWORD: PW });
  try {
    assert.strictEqual((await s.call('POST', '/api/import-fhir', {})).status, 401);
    assert.strictEqual((await s.call('POST', '/api/import-fhir', {}, { 'x-import-password': 'wrong' })).status, 401);
    assert.strictEqual((await s.call('DELETE', '/api/batches/demo', undefined, { 'x-import-password': 'wrong' })).status, 401);
    assert.strictEqual((await s.call('POST', '/api/import-fhir', 'not json', { 'x-import-password': PW })).status, 400, 'bad JSON is a 400');
    // 10 wrong passwords lock the address
    for (let i = 0; i < 10; i++) await s.call('POST', '/api/init-schema', {}, { 'x-import-password': 'bad' + i });
    assert.strictEqual((await s.call('POST', '/api/init-schema', {}, { 'x-import-password': PW })).status, 429);
  } finally { await s.close(); }
});

test('import validation: batchId rules are enforced before any database work', async () => {
  const fakePool = { connect() { throw new Error('must not connect'); } };
  const s = await serve(fakePool, { IMPORT_PASSWORD: PW });
  const h = { 'x-import-password': PW };
  try {
    assert.strictEqual((await s.call('POST', '/api/import-fhir', { bundle: { resourceType: 'Bundle', entry: [] } }, h)).status, 400);
    assert.strictEqual((await s.call('POST', '/api/import-fhir', { batchId: '!!!', bundle: { resourceType: 'Bundle', entry: [] } }, h)).status, 400);
    const long = await s.call('POST', '/api/import-fhir', { batchId: 'x'.repeat(S.MAX_SUFFIX + 1), bundle: { resourceType: 'Bundle', entry: [] } }, h);
    assert.strictEqual(long.status, 400); assert.match(long.json.error, /30 characters/);
    assert.strictEqual((await s.call('POST', '/api/import-fhir', { batchId: 'ok', bundle: { foo: 1 } }, h)).status, 400);
  } finally { await s.close(); }
});

const DB = process.env.TEST_DATABASE_URL;
const dbTest = (name, fn) => test(name, { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, fn);

if (DB) {
  const cleanup = async (pool) => {
    const r = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','provider_registry','code_enrichment','app_settings'))");
    for (const x of r.rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  };
  const pool = new Pool({ connectionString: DB });
  test.before(async () => { await cleanup(pool); });
  test.after(async () => { await cleanup(pool); await pool.end(); });
}

const withApp = async (fn) => {
  const pool = new Pool({ connectionString: DB });
  const s = await serve(pool, { IMPORT_PASSWORD: PW });
  const h = { 'x-import-password': PW };
  try { await fn(s, h, pool); } finally { await s.close(); await pool.end(); }
};
const tableList = async (pool, like) => (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE $1 ORDER BY 1", [like])).rows.map(r => r.table_name);

dbTest('init-schema: creates the case tables, is repeatable, and creates no cohort tables', () => withApp(async (s, h, pool) => {
  assert.strictEqual((await s.call('POST', '/api/init-schema', {}, h)).status, 200);
  assert.strictEqual((await s.call('POST', '/api/init-schema', {}, h)).status, 200, 'second run is a no-op');
  const all = (await tableList(pool, '%'));
  for (const t of ['case_sets', 'case_templates', 'llm_consent', 'provider_registry', 'code_enrichment', 'app_settings', 'fhir_patient', 'fhir_allergy']) assert.ok(all.includes(t), 'missing ' + t);
  for (const t of ['cohorts', 'pico_templates', 'concept_overrides', 'saved_sessions']) assert.ok(!all.includes(t), 'cohort table created: ' + t);
}));

dbTest('case table constraints: basket 1 to 20, scope key shape, reviewed templates carry reviewer', () => withApp(async (s, h, pool) => {
  await s.call('POST', '/api/init-schema', {}, h);
  const ins = (ids, scope = 'batch:demo') => pool.query('INSERT INTO case_sets (name, batch_scope, patient_ids) VALUES ($1,$2,$3)', ['t', scope, ids]);
  await ins(['p1']);
  await ins(Array.from({ length: 20 }, (_, i) => 'p' + i));
  await assert.rejects(ins([]), /check/i);
  await assert.rejects(ins(Array.from({ length: 21 }, (_, i) => 'p' + i)), /check/i);
  await assert.rejects(ins(['p1'], 'demo'), /check/i);
  await assert.rejects(ins(['p1'], "batch:x'; drop"), /check/i);
  await pool.query("INSERT INTO case_templates (key, body, status, origin) VALUES ('a','{}','draft','ai')");
  await assert.rejects(pool.query("INSERT INTO case_templates (key, body, status, origin) VALUES ('b','{}','reviewed','user')"), /check/i);
  await assert.rejects(pool.query("INSERT INTO case_templates (key, body, status, origin) VALUES ('c','{}','published','user')"), /check/i);
  await pool.query("INSERT INTO case_templates (key, body, status, origin, reviewed_by, reviewed_at) VALUES ('d','{}','reviewed','starter','Avinash', NOW())");
  await pool.query('DELETE FROM case_sets');
}));

dbTest('batch tables have exactly the shape of the base fhir_* tables, each with its own patient_id index', () => withApp(async (s, h, pool) => {
  await s.call('POST', '/api/init-schema', {}, h);
  const r = await s.call('POST', '/api/import-fhir', { attested: true, batchId: 'Shape Check', bundle: { resourceType: 'Bundle', entry: [] } }, h);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.batchSuffix, 'shape_check');
  const cols = async (t) => (await pool.query("SELECT column_name, data_type, character_maximum_length, is_nullable, column_default IS NOT NULL AS d FROM information_schema.columns WHERE table_name=$1 ORDER BY ordinal_position", [t])).rows.map(x => JSON.stringify(x).replace(/nextval[^"]*/g, '')).join('|');
  for (const t of S.FHIR_TABLES) assert.strictEqual(await cols(`${t.tbl}_shape_check`), await cols(t.tbl), `${t.tbl} shape differs`);
  assert.ok((await tableList(pool, 'fhir_organization_shape_check')).length === 1);
  for (const t of S.FHIR_TABLES) {
    const ix = (await pool.query('SELECT indexname FROM pg_indexes WHERE tablename=$1', [`${t.tbl}_shape_check`])).rows.map(x => x.indexname);
    assert.ok(ix.includes(`idx_fhir_shape_check_${t.type}_patient_id`), `${t.tbl}: no patient_id index (${ix})`);
    assert.ok(ix.includes(`idx_fhir_shape_check_${t.type}_batch`), `${t.tbl}: no batch index`);
  }
}));

dbTest('import: counts, columns, idempotent re-import, duplicates (last wins), bad rows skipped not fatal', () => withApp(async (s, h, pool) => {
  await s.call('POST', '/api/init-schema', {}, h);
  const entry = (resource) => ({ resource });
  const bundle = { resourceType: 'Bundle', entry: [
    entry({ resourceType: 'Patient', id: 'p1', gender: 'female', birthDate: '1970-05-17' }),
    entry({ resourceType: 'Condition', id: 'c1', subject: { reference: 'Patient/p1' }, code: { coding: [{ system: 'http://snomed.info/sct', code: '44054006' }] }, onsetDateTime: '2015-02-03T00:00:00Z' }),
    entry({ resourceType: 'Observation', id: 'o1', subject: { reference: 'Patient/p1' }, code: { coding: [{ code: '4548-4' }] }, valueQuantity: { value: 8.2, unit: '%' }, effectiveDateTime: '2024-01-10' }),
    entry({ resourceType: 'Observation', id: 'o1', subject: { reference: 'Patient/p1' }, code: { coding: [{ code: '4548-4' }] }, valueQuantity: { value: 7.4, unit: '%' }, effectiveDateTime: '2024-01-10' }),
    entry({ resourceType: 'MedicationRequest', id: 'm1', subject: { reference: 'Patient/p1' }, medicationCodeableConcept: { coding: [{ code: '860975' }] }, authoredOn: '2023-06-01' }),
    entry({ resourceType: 'Encounter', id: 'e1', subject: { reference: 'Patient/p1' }, class: { code: 'IMP' }, period: { start: '2024-02-01T08:00:00Z', end: '2024-02-05T10:00:00Z' } }),
    entry({ resourceType: 'Procedure', id: 'r1', subject: { reference: 'Patient/p1' }, code: { coding: [{ code: '123' }] }, performedDateTime: '2022-01-01' }),
    entry({ resourceType: 'Immunization', id: 'i1', patient: { reference: 'Patient/p1' }, vaccineCode: { coding: [{ code: '140' }] }, occurrenceDateTime: '2023-10-01' }),
    entry({ resourceType: 'AllergyIntolerance', id: 'a1', patient: { reference: 'Patient/p1' }, code: { text: 'Penicillin' }, reaction: [{ severity: 'severe', manifestation: [{ coding: [{ display: 'Rash' }] }] }] }),
    entry({ resourceType: 'AllergyIntolerance', id: 'a2', code: { text: 'no patient reference: violates NOT NULL' } }),
    entry({ resourceType: 'Organization', id: 'org1', name: 'Clinic', address: [{ city: 'X' }] }),
    entry({ resourceType: 'Device', id: 'd1' }),
    { fullUrl: 'no resource here' }
  ] };
  const r = await s.call('POST', '/api/import-fhir', { attested: true, batchId: 'imp1', bundle }, h);
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(r.json.imported, { patients: 1, conditions: 1, observations: 2, medications: 1, encounters: 1, procedures: 1, immunizations: 1, allergies: 1, organizations: 1, skipped: 1 });
  assert.match(r.json.skippedSamples[0], /AllergyIntolerance\/a2/);
  const q = async (sql) => (await pool.query(sql)).rows;
  assert.strictEqual((await q('SELECT count(*)::int n FROM fhir_observation_imp1'))[0].n, 1, 'duplicate resource id stored once');
  assert.strictEqual(Number((await q("SELECT value FROM fhir_observation_imp1 WHERE fhir_resource_id='o1'"))[0].value), 7.4, 'last occurrence wins');
  const p = (await q("SELECT *, to_char(birth_date, 'YYYY-MM-DD') AS birth_text FROM fhir_patient_imp1"))[0];   // DATE read as text: a JS Date would shift with the local timezone
  assert.strictEqual(p.gender, 'female'); assert.strictEqual(p.ingestion_batch_id, 'imp1'); assert.strictEqual(p.birth_text, '1970-05-17');
  assert.strictEqual((await q('SELECT patient_id FROM fhir_diagnosis_imp1'))[0].patient_id, 'p1');
  assert.strictEqual((await q('SELECT fhir_resource_type t FROM fhir_medication_imp1'))[0].t, 'MedicationRequest');
  assert.strictEqual((await q('SELECT severity FROM fhir_allergy_imp1'))[0].severity, 'severe');
  assert.strictEqual((await q('SELECT count(*)::int n FROM fhir_allergy_imp1'))[0].n, 1, 'the bad allergy row is not stored');
  // re-import the same bundle: same rows, nothing doubled
  const again = await s.call('POST', '/api/import-fhir', { attested: true, batchId: 'IMP1', bundle }, h);
  assert.strictEqual(again.status, 200); assert.strictEqual(again.json.batchSuffix, 'imp1');
  for (const t of ['patient', 'diagnosis', 'observation', 'medication', 'encounter', 'procedure', 'immunization', 'allergy', 'organization'])
    assert.strictEqual((await q(`SELECT count(*)::int n FROM fhir_${t}_imp1`))[0].n, 1, t + ' doubled on re-import');
}));

dbTest('import: a bare array and a single resource are accepted; a hostile batch name cannot reach SQL', () => withApp(async (s, h, pool) => {
  await s.call('POST', '/api/init-schema', {}, h);
  const a = await s.call('POST', '/api/import-fhir', { attested: true, batchId: 'arr1', bundle: [{ resourceType: 'Patient', id: 'x1' }, { resourceType: 'Patient', id: 'x2' }] }, h);
  assert.strictEqual(a.json.imported.patients, 2);
  const one = await s.call('POST', '/api/import-fhir', { attested: true, batchId: 'arr1', bundle: { resourceType: 'Patient', id: 'x3' } }, h);
  assert.strictEqual(one.json.imported.patients, 1);
  assert.strictEqual((await pool.query('SELECT count(*)::int n FROM fhir_patient_arr1')).rows[0].n, 3);
  const evil = await s.call('POST', '/api/import-fhir', { attested: true, batchId: "a'; DROP TABLE fhir_patient; --", bundle: [{ resourceType: 'Patient', id: 'z' }] }, h);
  assert.strictEqual(evil.status, 200); assert.strictEqual(evil.json.batchSuffix, 'a___drop_table_fhir_patient');
  assert.ok((await tableList(pool, 'fhir_patient')).includes('fhir_patient'), 'base table survived');
  assert.ok(!(await s.call('POST', '/api/import-fhir', { attested: true, batchId: 'p'.repeat(40), bundle: [] }, h)).json.success);
}));

dbTest('a synthetic bundle imports cleanly and the overview, groups and per-batch counts add up', () => withApp(async (s, h, pool) => {
  await s.call('POST', '/api/init-schema', {}, h);
  const g = generateBundle({ count: 12, seed: 'b1', endDate: '2026-01-01' });
  const expected = {}; for (const e of g.bundle.entry) expected[e.resource.resourceType] = (expected[e.resource.resourceType] || 0) + 1;
  const half = Math.ceil(g.bundle.entry.length / 2);
  const r1 = await s.call('POST', '/api/import-fhir', { attested: true, batchId: 'grp_0', bundle: { resourceType: 'Bundle', entry: g.bundle.entry.slice(0, half) } }, h);
  const r2 = await s.call('POST', '/api/import-fhir', { attested: true, batchId: 'grp_1', bundle: { resourceType: 'Bundle', entry: g.bundle.entry.slice(half) } }, h);
  assert.ok(r1.json.success && r2.json.success);
  assert.strictEqual(r1.json.imported.skipped + r2.json.imported.skipped, 0, 'synthetic data imports without skips');
  assert.strictEqual(r1.json.imported.patients + r2.json.imported.patients, expected.Patient);
  assert.strictEqual(r1.json.imported.observations + r2.json.imported.observations, expected.Observation);
  const ov = (await s.call('GET', '/api/db-overview')).json;
  const names = ov.batches.map(b => b.batchId);
  assert.ok(names.includes('grp_0') && names.includes('grp_1'));
  const grp = ov.batchGroups.find(x => x.baseName === 'grp');
  assert.deepStrictEqual(grp.batches.sort(), ['grp_0', 'grp_1']);
  assert.strictEqual(grp.overview.Patients, expected.Patient);
  assert.strictEqual(grp.overview.Observations, expected.Observation);
  const one = (await s.call('GET', '/api/db-overview?batchId=grp_0')).json;
  assert.strictEqual(one.overview.Patients, r1.json.imported.patients);
  assert.strictEqual((await s.call('GET', "/api/db-overview?batchId=x'%3Bdrop")).status, 200, 'hostile batchId is sanitised, not executed');
  assert.strictEqual((await s.call('GET', '/api/db-overview?batchId=' + 'q'.repeat(60))).status, 400);
}));

dbTest('delete: batch and group removal drop the tables and exactly the case sets that lose their population', () => withApp(async (s, h, pool) => {
  await s.call('POST', '/api/init-schema', {}, h);
  for (const b of ['del_0', 'del_1', 'keep_1']) await s.call('POST', '/api/import-fhir', { attested: true, batchId: b, bundle: [{ resourceType: 'Patient', id: b + 'p' }] }, h);
  const mk = async (name, scope) => (await pool.query("INSERT INTO case_sets (name, batch_scope, patient_ids) VALUES ($1,$2,ARRAY['p']) RETURNING id", [name, scope])).rows[0].id;
  await mk('on-del_0', 'batch:del_0'); await mk('group-del', 'group:del'); await mk('on-keep', 'batch:keep_1'); await mk('group-keep', 'group:keep');
  const prev = (await s.call('GET', '/api/populations/del_0/case-sets')).json;
  assert.deepStrictEqual(prev.caseSets.map(x => x.name), ['on-del_0'], 'group:del survives while del_1 exists');
  assert.strictEqual((await s.call('GET', '/api/populations/nope/case-sets')).status, 404);
  const d1 = await s.call('DELETE', '/api/batches/DEL_0', undefined, h);
  assert.strictEqual(d1.status, 200, JSON.stringify(d1.json)); assert.deepStrictEqual(d1.json.deletedCaseSets.map(x => x.name), ['on-del_0']);
  assert.strictEqual((await tableList(pool, 'fhir\\_%\\_del\\_0')).length, 0, 'all nine tables dropped');
  assert.strictEqual((await tableList(pool, 'fhir\\_%\\_del\\_1')).length, 9);
  assert.strictEqual((await s.call('DELETE', '/api/batches/del_0', undefined, h)).status, 404);
  assert.strictEqual((await s.call('DELETE', '/api/batches/fhir_patient', undefined, h)).status, 404, 'cannot delete a base table through the batch route');
  const d2 = await s.call('DELETE', '/api/batch-groups/del', undefined, h);
  assert.strictEqual(d2.status, 200); assert.deepStrictEqual(d2.json.deletedCaseSets.map(x => x.name), ['group-del']);
  assert.strictEqual((await tableList(pool, 'fhir\\_%\\_del\\_1')).length, 0);
  const left = (await pool.query('SELECT name FROM case_sets ORDER BY name')).rows.map(r => r.name);
  assert.deepStrictEqual(left, ['group-keep', 'on-keep'], 'unrelated case sets untouched');
  assert.ok((await tableList(pool, 'fhir_patient')).includes('fhir_patient'));
  assert.strictEqual((await s.call('DELETE', '/api/batch-groups/nothere', undefined, h)).status, 404);
}));
