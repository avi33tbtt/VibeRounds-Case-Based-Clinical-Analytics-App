'use strict';
// Checks for rows D3c2 and D3c3: case-catalog.js, analytic 8 "Allergy profile" in V1 and V2. Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');

const quiet = { log() {}, warn() {}, error() {} };
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const al = (id, substance, n = 1, reaction = null, severity = null) => ({ patient_id: id, substance, reaction, severity, n });

function stub({ p = P, rows = [], coded = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM al GROUP BY/.test(sql)) return { rows: / code, code_system, reaction/.test(sql) ? coded : rows };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'allergy-profile', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v1', ...o });

test('the analytic is registered with V1 and V2, asks for the extra columns in V2 only, and V4 is refused', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'allergy-profile');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2']); assert.deepStrictEqual(a.text, ['v2']);
  for (const mode of ['v4']) await assert.rejects(stub().eng.run(req({ mode })), e => e.status === 400 && e.code === 'MODE_NOT_OFFERED', mode);
});

test('V1 names allergens by whole word, merges spellings, keeps reaction and severity, leaves out negated mentions and lists other text', async () => {
  const s = stub({ rows: [
    al('p1', 'Penicillin', 2, 'Skin rash', 'mild'), al('p1', 'Allergy to penicillin', 1, 'Skin rash', 'mild'), al('p1', 'penicillin', 1, 'Hives', 'severe'),
    al('p1', 'no known allergy to latex', 3), al('p1', 'No latex allergy but shellfish', 1), al('p1', 'sulfasalazine', 1, 'Nausea', null), al('p1', '  ', 2), al('p1', null, 1),
    al('p2', 'sulfa drugs', 1), al('outsider', 'peanut', 9)] });
  const r = await s.eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'allergens', 'other']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 2, 1, 3, 3], ['p2', 1, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'Penicillin', 'Hives', 'severe', 1], ['p1', 'Penicillin', 'Skin rash', 'mild', 3], ['p1', 'Shellfish', null, null, 1], ['p2', 'Sulfonamide', null, null, 1]]);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', 'sulfasalazine', 'Nausea', null, 1]]);
  assert.ok(r.notes.includes('p1: 3 allergy record(s) mention an allergen only after a negation word (such as "no" or "denies"), so they are left out.'));
  assert.ok(r.notes.includes('p1: 3 allergy record(s) have no substance text, so V1 cannot read them.'));
  assert.match(r.notes[0], /^V1 reads text only.*not a statement that there is no allergy/); assert.ok(!JSON.stringify(r).includes('outsider'));
  assert.ok(!/ AS code| AS recorded_date/.test(s.log.find(q => /WITH /.test(q.sql) && / FROM al GROUP BY/.test(q.sql)).sql), 'no new view columns');
});

test('missing cases and more than 2000 allergy rows are reported', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => al('p1', 'thing ' + String(i).padStart(4, '0')));
  const r = await stub({ p: [], rows: many }).eng.run(req({ patientIds: ['p1'] }));
  assert.ok(r.notes.includes('Only the first 2000 allergy rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
});

const SCT = require('../terminology').SYSTEMS.snomed, AL = require('../terminology').ALLERGENS;
const cd = (id, code, n = 1, code_system = SCT, reaction = null, severity = null) => ({ patient_id: id, code, code_system, reaction, severity, n });

test('V2 lists allergen codes with demo names for SNOMED only, reaction, severity and counts, counts uncoded records, reads no text or date', async () => {
  const s = stub({ coded: [
    cd('p1', AL.penicillin.code, 2, SCT, 'Skin rash', 'mild'), cd('p1', AL.penicillin.code, 1, SCT, 'Hives', 'severe'), cd('p1', AL.latex.code, 1, null),
    cd('p1', AL.peanut.code, 4, 'http://example.org/local'), cd('p1', '999999', 1), cd('p1', null, 2, null), cd('p1', ' ', 1), cd('outsider', AL.latex.code, 9)] });
  const r = await s.eng.run(req({ mode: 'v2' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'allergens']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 4, 2, 3], ['p2', 0, 0, 0]]);
  const by = (code, reaction) => r.sections[1].rows.find(x => x[1] === code && x[4] === reaction);
  assert.strictEqual(r.sections[1].rows.length, 5);
  assert.deepStrictEqual(by(AL.penicillin.code, 'Skin rash'), ['p1', AL.penicillin.code, SCT, 'Penicillin', 'Skin rash', 'mild', 2]);
  assert.deepStrictEqual(by(AL.latex.code, null), ['p1', AL.latex.code, null, 'Latex', null, null, 1]);
  assert.strictEqual(by(AL.peanut.code, null)[3], null, 'another code system gets no demo name'); assert.strictEqual(by('999999', null)[3], null);
  assert.ok(r.notes.includes('p1: 3 allergy record(s) have no code, so V2 cannot list them (V1 reads their text).'));
  assert.match(r.notes[0], /^V2 uses codes only.*not a statement that there is no allergy/); assert.ok(!JSON.stringify(r).includes('outsider'));
  const q = s.log.find(x => /WITH /.test(x.sql) && / FROM al GROUP BY/.test(x.sql)).sql, sel = q.slice(q.lastIndexOf(') SELECT '));
  assert.ok(/ AS code_system/.test(q), 'V2 asked for the code columns'); assert.ok(!/substance|_date|json_content|note|display/.test(sel), 'no text or date selected');
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the allergy profile of the six demo cases accounts for every allergy record', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const res = await call('/api/case-analytics/run', { id: 'allergy-profile', mode: 'v1', cases: ids.map(id => `batch:dbx/${id}`) }); const j = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(j));
    const out = j.result || j; let total = 0;
    for (const id of ids) {
      const q = (await pool.query('SELECT count(*)::int AS n FROM fhir_allergy_dbx WHERE patient_id = $1', [id])).rows[0];
      const o = out.sections[0].rows.find(x => x[0] === id), named = out.sections[1].rows.filter(x => x[0] === id).reduce((a, x) => a + x[4], 0);
      assert.strictEqual(named + o[2] + o[3] + o[4], q.n, id); total += named;
    }
    assert.ok(total > 0, 'the pack has allergies named in text');
    const res2 = await call('/api/case-analytics/run', { id: 'allergy-profile', mode: 'v2', cases: ids.map(id => `batch:dbx/${id}`) }); const j2 = await res2.json(); assert.strictEqual(res2.status, 200, JSON.stringify(j2));
    const two = j2.result || j2; let named2 = 0;
    for (const id of ids) {
      const q = (await pool.query("SELECT json_content->'code'->'coding'->0->>'code' AS code, count(*)::int AS n FROM fhir_allergy_dbx WHERE patient_id = $1 GROUP BY 1", [id])).rows;
      const coded = q.filter(x => x.code), o = two.sections[0].rows.find(x => x[0] === id), listed = two.sections[1].rows.filter(x => x[0] === id);
      assert.deepStrictEqual([o[1], o[3]], [coded.length, q.filter(x => !x.code).reduce((a, x) => a + x.n, 0)], id + ' V2');
      for (const c of coded) assert.strictEqual(listed.filter(x => x[1] === c.code).reduce((a, x) => a + x[6], 0), c.n, `${id} ${c.code}`);
      named2 += o[2];
    }
    assert.ok(named2 > 0, 'demo names are found from real codes');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
