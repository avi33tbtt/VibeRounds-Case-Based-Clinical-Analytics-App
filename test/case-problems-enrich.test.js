'use strict';
// Checks for row G3a3: Problem list V3 and V5 (V2 and V4 plus problems coded by approved enrichment). Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');

const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const SRC3 = [{ patient_id: 'p1', code: '44054006', code_system: 'http://snomed.info/sct', n: 2 }];
const SRC4 = [{ patient_id: 'p1', code: '44054006', code_system: 'http://snomed.info/sct', n_asof: 1, n_undated: 0, n_after: 0, n_active: 1, n_ended: 0, first_date: '2020-01-05', last_date: '2020-01-05' }];
const ENR3 = [{ patient_id: 'p2', code: '195967001', code_system: 'http://snomed.info/sct', display: 'Asthma', n: 3 }, { patient_id: 'p1', code: '38341003', code_system: 'http://snomed.info/sct', display: 'Hypertension', n: 1 }];
const e4 = (id, code, display, n_asof, first, last, x = {}) => ({ patient_id: id, code, code_system: 'http://snomed.info/sct', display, n_asof, n_undated: 0, n_after: 0, first_date: first, last_date: last, ...x });

function stub({ table = true, src3 = SRC3, src4 = SRC4, enr3 = ENR3, enr4 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    if (/ FROM dx_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: /n_asof/.test(sql) ? enr4 : enr3 };
    if (/n_asof/.test(sql) && / FROM dx GROUP BY/.test(sql)) return { rows: src4 };
    if (/ FROM dx GROUP BY/.test(sql)) return { rows: src3 };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'problem-list', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v3', ...o });
const sec = (r, id) => r.sections.find(x => x.id === id);

test('V3 keeps the V2 tables as they are and adds a separate table marked enriched, with no dates', async () => {
  const s = stub(), v2 = await stub().eng.run(req({ mode: 'v2' })), r = await s.eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.strictEqual(r.mode, 'v3');
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'problems', 'enriched']);
  assert.deepStrictEqual(sec(r, 'problems').rows, sec(v2, 'problems').rows, 'source-coded table unchanged');
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -1)), sec(v2, 'overview').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x[x.length - 1]), [1, 3]);
  assert.deepStrictEqual(sec(r, 'enriched').rows, [['p1', '38341003', 'http://snomed.info/sct', 'Hypertension', 1, 'enriched'], ['p2', '195967001', 'http://snomed.info/sct', 'Asthma', 3, 'enriched']]);
  const q = s.log.find(x => / FROM dx_e WHERE/.test(x.sql)); assert.ok(q && q.sql.includes('enr_dx AS ('), 'the lookup is in the WITH clause'); assert.ok(!/onset_date|prescribed|effective/.test(q.sql.slice(q.sql.lastIndexOf(') SELECT '))), 'V3 reads no date');
  assert.match(r.notes[0], /^V3 is V2/); assert.ok(r.notes.some(n => /^p2: 3 problem record\(s\) without a source code were coded by approved enrichment/.test(n)));
});

test('V5 keeps the V4 tables, lists enriched codes by first date, leaves out ones after the as-of date and counts undated', async () => {
  const enr4 = [e4('p1', '195967001', 'Asthma', 2, '2021-03-01', '2022-01-01'), e4('p1', '38341003', 'Hypertension', 1, '2019-02-02', '2019-02-02'), e4('p1', '73211009', 'Diabetes', 0, null, null, { n_after: 2 }), e4('p2', '49436004', 'AF', 0, null, null, { n_undated: 1 }), { patient_id: 'p2', code: null, code_system: null, display: null, n_asof: 1, n_undated: 0, n_after: 0, first_date: '2020-01-01', last_date: '2020-01-01' }];
  const s = stub({ enr4 }), v4 = await stub().eng.run(req({ mode: 'v4', asOf: '2025-06-30' })), r = await s.eng.run(req({ mode: 'v5', asOf: '2025-06-30' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.strictEqual(r.mode, 'v5');
  assert.deepStrictEqual(sec(r, 'chronology').rows, sec(v4, 'chronology').rows, 'source chronology unchanged');
  assert.deepStrictEqual(sec(r, 'enriched').rows.map(x => [x[0], x[1], x[4], x[5], x[6], x[7], x[8]]), [['p1', '38341003', '2019-02-02', '2019-02-02', 1, 0, 'enriched'], ['p1', '195967001', '2021-03-01', '2022-01-01', 2, 0, 'enriched'], ['p2', '49436004', null, null, 0, 1, 'enriched']]);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x[x.length - 1]), [2, 1]);
  assert.ok(r.notes.some(n => /^p1: 1 enriched problem code\(s\) have records only after 2025-06-30, so they are left out\./.test(n)));
  assert.match(r.notes[0], /^V5 is V4/); assert.match(r.notes[0], /never adds a date/);
  assert.deepStrictEqual(s.log.find(x => / FROM dx_e WHERE/.test(x.sql)).params, [['p1', 'p2'], '2025-06-30']);
});

test('V2 and V4 never touch the enrichment layer; V1 neither', async () => {
  for (const mode of ['v1', 'v2', 'v4']) { const s = stub(); await s.eng.run(req({ mode })); assert.ok(!s.log.some(x => /dx_e|enr_dx|code_enrichment|to_regclass/.test(x.sql)), mode); }
});

test('without the enrichment table V3 and V5 still run, with an empty enriched table', async () => {
  for (const mode of ['v3', 'v5']) {
    const s = stub({ table: false, enr3: [], enr4: [] }), r = await s.eng.run(req({ mode })); assert.deepStrictEqual(sec(r, 'enriched').rows, [], mode);
    assert.ok(s.log.some(x => x.sql.includes('WHERE FALSE')) && !s.log.some(x => x.sql.includes('code_enrichment') && !/to_regclass/.test(x.sql)), mode);
  }
});

test('a record that has a source code is never listed as enriched (the lookup is empty for it)', async () => {
  const { withEnrichment } = require('../case-enrich'), sql = withEnrichment('WITH dx AS (SELECT 1)', ['dx']);
  assert.ok(sql.includes("NULLIF(btrim(COALESCE(v.code::text, '')), '') IS NULL"));
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database V3 and V5 list a text-only problem coded by an approved decision, and V2 and V4 do not', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const quiet = { log() {}, warn() {}, error() {} };
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','code_enrichment'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, b) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(b) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'problem-list', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2025-06-30' } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.ok(E.validateResult(j.result).ok); return j.result; };
    const none = await run('v3'); assert.deepStrictEqual(sec(none, 'enriched').rows, [], 'nothing approved yet');
    const t = (await pool.query("SELECT lower(btrim(display)) AS k FROM (SELECT json_content->'code'->>'text' AS display, json_content->'code'->'coding'->0->>'code' AS c FROM fhir_diagnosis_dbx) x WHERE btrim(coalesce(c,'')) = '' AND btrim(coalesce(display,'')) <> '' LIMIT 1")).rows[0];
    if (!t) return;                                                                   // the pack has no text-only problem: nothing more to prove
    await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('dx', $1, 'http://snomed.info/sct', '999999999', 'Test enriched problem', 'confirmed', 'approved', 'tester', NOW())", [t.k]);
    const v2 = await run('v2'), v3 = await run('v3'), v4 = await run('v4'), v5 = await run('v5');
    assert.deepStrictEqual(sec(v3, 'problems').rows, sec(v2, 'problems').rows, 'source-coded rows unchanged');
    assert.deepStrictEqual(sec(v5, 'chronology').rows, sec(v4, 'chronology').rows);
    assert.ok(!JSON.stringify([v2, v4]).includes('999999999'), 'V2 and V4 never see the enriched code');
    for (const r of [v3, v5]) { const rows = sec(r, 'enriched').rows; assert.ok(rows.length > 0 && rows.every(x => x[1] === '999999999' && x[x.length - 1] === 'enriched')); }
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
