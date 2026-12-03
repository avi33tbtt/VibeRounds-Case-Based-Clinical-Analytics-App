'use strict';
// Checks for row G3b1: Comorbidity and burden V3 and V5 (V2 and V4 plus chronic conditions found through approved enrichment). Stub pool; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const { diabetes: DM, hypertension: HT, ckd: CKD } = T.CONDITIONS, SNOMED = T.SYSTEMS.snomed;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ table = true, dx = [], dx4 = [], enr3 = [], enr4 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    if (/ FROM dx_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: /n_asof/.test(sql) ? enr4 : enr3 };
    if (/n_asof/.test(sql) && / FROM dx GROUP BY/.test(sql)) return { rows: dx4 };
    if (/ FROM dx GROUP BY/.test(sql)) return { rows: dx };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'comorbidity-burden', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v3', ...o });
const sec = (r, id) => r.sections.find(x => x.id === id);
const s3 = (id, code, n) => ({ patient_id: id, code, code_system: SNOMED, display: 'x', n });
const s4 = (id, code, n_asof, first, last, x = {}) => ({ patient_id: id, code, code_system: SNOMED, display: 'x', n_asof, n_undated: 0, n_after: 0, first_date: first, last_date: last, ...x });
const d4 = (id, code, n_asof, first, last) => ({ patient_id: id, code, code_system: SNOMED, n_asof, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: first, last_date: last });

test('registered with V1 to V5 and `enrich: dx`', () => {
  const a = C.ANALYTICS.find(x => x.id === 'comorbidity-burden'); assert.ok(E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.deepStrictEqual(a.enrich, ['dx']);
});

test('V3: V2 tables unchanged, an enriched table marked enriched, and three labelled burden columns', async () => {
  const dx = [{ patient_id: 'p1', code: String(DM.code), code_system: SNOMED, n: 2 }], enr3 = [s3('p1', String(HT.code), 1), s3('p1', String(DM.code), 4), s3('p2', String(CKD.code), 3), s3('p2', '123', 1)];
  const v2 = await stub({ dx }).eng.run(req({ mode: 'v2' })), s = stub({ dx, enr3 }), r = await s.eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'conditions', 'pairs', 'enriched']);
  assert.deepStrictEqual(sec(r, 'conditions').rows, sec(v2, 'conditions').rows); assert.deepStrictEqual(sec(r, 'pairs').rows, sec(v2, 'pairs').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -3)), sec(v2, 'overview').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(-3)), [[1, 2, 1], [1, 1, 0]], 'p1: hypertension added, diabetes already in the source; p2: ckd added');
  assert.deepStrictEqual(sec(r, 'enriched').rows, [['p1', String(DM.code), DM.display, 4, 'enriched'], ['p1', String(HT.code), HT.display, 1, 'enriched'], ['p2', String(CKD.code), CKD.display, 3, 'enriched']]);
  assert.match(r.notes[0], /^V3 is V2/); assert.ok(r.notes.some(n => /^p1: 1 chronic condition\(s\) are known only through approved enrichment; the total with enrichment is 2\./.test(n)));
  const q = s.log.find(x => / FROM dx_e WHERE/.test(x.sql)); assert.ok(!/onset_date/.test(q.sql.slice(q.sql.lastIndexOf(') SELECT '))), 'V3 reads no date');
});

test('V5: V4 tables unchanged, enriched table by first date with the record dates, after-as-of left out and noted', async () => {
  const dx4 = [d4('p1', String(DM.code), 1, '2020-01-05', '2020-01-05')];
  const enr4 = [s4('p1', String(HT.code), 2, '2021-03-01', '2022-01-01'), s4('p1', String(CKD.code), 0, null, null, { n_after: 2 }), s4('p2', String(CKD.code), 0, null, null, { n_undated: 1 })];
  const v4 = await stub({ dx4 }).eng.run(req({ mode: 'v4', asOf: '2025-06-30' })), s = stub({ dx4, enr4 }), r = await s.eng.run(req({ mode: 'v5', asOf: '2025-06-30' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'accrual', 'enriched']);
  assert.deepStrictEqual(sec(r, 'accrual').rows, sec(v4, 'accrual').rows); assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -3)), sec(v4, 'overview').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(-3)), [[1, 2, 1], [1, 1, 0]]);
  assert.deepStrictEqual(sec(r, 'enriched').rows, [['p1', String(HT.code), HT.display, '2021-03-01', '2022-01-01', 2, 0, 'enriched'], ['p2', String(CKD.code), CKD.display, null, null, 0, 1, 'enriched']]);
  assert.ok(r.notes.some(n => /^p1: 1 enriched chronic code\(s\) have records only after 2025-06-30, so they are left out\./.test(n))); assert.match(r.notes[0], /^V5 is V4/);
  assert.deepStrictEqual(s.log.find(x => / FROM dx_e WHERE/.test(x.sql)).params, [['p1', 'p2'], '2025-06-30']);
});

test('V1, V2 and V4 never touch the enrichment layer', async () => {
  for (const mode of ['v1', 'v2', 'v4']) { const s = stub(); await s.eng.run(req({ mode })); assert.ok(!s.log.some(x => /dx_e|enr_dx|code_enrichment|to_regclass/.test(x.sql)), mode); }
});

test('without the table V3 and V5 still run with an empty enriched table and the same totals', async () => {
  for (const mode of ['v3', 'v5']) {
    const s = stub({ table: false }), r = await s.eng.run(req({ mode })); assert.deepStrictEqual(sec(r, 'enriched').rows, [], mode);
    assert.ok(s.log.some(x => x.sql.includes('WHERE FALSE')) && !s.log.some(x => x.sql.includes('code_enrichment') && !/to_regclass/.test(x.sql)), mode);
  }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database V3 and V5 keep the source tables and list enriched chronic conditions apart', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack'), quiet = { log() {}, warn() {}, error() {} };
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','code_enrichment'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, b) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(b) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'comorbidity-burden', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2025-06-30' } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.ok(E.validateResult(j.result).ok); return j.result; };
    assert.deepStrictEqual(sec(await run('v3'), 'enriched').rows, [], 'nothing approved yet');
    const t = (await pool.query("SELECT lower(btrim(display)) AS k FROM (SELECT json_content->'code'->>'text' AS display, json_content->'code'->'coding'->0->>'code' AS c FROM fhir_diagnosis_dbx) x WHERE btrim(coalesce(c,'')) = '' AND btrim(coalesce(display,'')) <> '' LIMIT 1")).rows[0];
    if (!t) return;
    await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('dx', $1, $2, $3, 'x', 'confirmed', 'approved', 'tester', NOW())", [t.k, SNOMED, String(DM.code)]);
    const v2 = await run('v2'), v3 = await run('v3'), v4 = await run('v4'), v5 = await run('v5');
    assert.deepStrictEqual(sec(v3, 'conditions').rows, sec(v2, 'conditions').rows); assert.deepStrictEqual(sec(v5, 'accrual').rows, sec(v4, 'accrual').rows);
    for (const r of [v3, v5]) { const rows = sec(r, 'enriched').rows; assert.ok(rows.length > 0 && rows.every(x => x[1] === String(DM.code) && x[x.length - 1] === 'enriched')); }
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
