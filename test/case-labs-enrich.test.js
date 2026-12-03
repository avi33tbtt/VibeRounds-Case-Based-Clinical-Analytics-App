'use strict';
// Checks for row G3b3: Lab and vital trends V3 and V5 (V2 and V4 plus observations coded by approved enrichment). Stub pool; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const [A, B] = Object.values(T.LABS).filter(l => l.code), LN = T.SYSTEMS.loinc;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ table = true, ob = [], ob4 = [], enr3 = [], enr5 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: P.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    if (/ FROM ob_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: /n_asof/.test(sql) ? enr5 : enr3 };
    if (/abnormal_flag/.test(sql)) return { rows: [] };
    if (/AS v, COUNT/.test(sql)) return { rows: ob4 };
    if (/COUNT\(value\)::int AS n_num/.test(sql)) return { rows: ob };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'lab-trends', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v3', ...o });
const sec = (r, id) => r.sections.find(x => x.id === id);
const e3 = (id, d, n) => ({ patient_id: id, code: String(d.code), code_system: LN, display: d.display, n });
const e5 = (id, d, n_asof, first, last, x = {}) => ({ patient_id: id, code: String(d.code), code_system: LN, display: d.display, n_asof, n_undated: 0, n_after: 0, first_date: first, last_date: last, ...x });

test('V3: V2 tables unchanged, plus an extra overview column and an enriched table with code and name only', async () => {
  const ob = [{ patient_id: 'p1', code: String(A.code), code_system: LN, unit: '%', n: 2, n_num: 2, lo: 6, hi: 7 }], enr3 = [e3('p1', B, 1), e3('p1', A, 4)];
  const v2 = await stub({ ob }).eng.run(req({ mode: 'v2' })), s = stub({ ob, enr3 }), r = await s.eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'tests', 'enriched']);
  assert.deepStrictEqual(sec(r, 'tests').rows, sec(v2, 'tests').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -1)), sec(v2, 'overview').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x[x.length - 1]), [5, 0]);
  assert.deepStrictEqual(sec(r, 'enriched').rows, [['p1', String(A.code), LN, A.display, 4, 'enriched'], ['p1', String(B.code), LN, B.display, 1, 'enriched']]);
  assert.match(r.notes[0], /^V3 is V2/); assert.ok(r.notes.some(n => /^p1: 5 lab or vital record\(s\) without a source code/.test(n)));
  const q = s.log.find(x => / FROM ob_e WHERE/.test(x.sql)), main = q.sql.slice(q.sql.lastIndexOf(') SELECT ')); assert.ok(!/effective_date|value|unit/.test(main), 'V3 reads no date, value or unit');
});

test('V5: V4 tables unchanged, enriched tests with the record dates, after-as-of left out and noted', async () => {
  const ob4 = [{ patient_id: 'p1', code: String(A.code), code_system: LN, unit: '%', d: '2020-01-05', v: 7, n: 1 }];
  const enr5 = [e5('p1', B, 2, '2021-03-01', '2022-01-01'), e5('p1', A, 0, null, null, { n_after: 2 }), e5('p2', B, 0, null, null, { n_undated: 1 })];
  const v4 = await stub({ ob4 }).eng.run(req({ mode: 'v4', asOf: '2025-06-30' })), s = stub({ ob4, enr5 }), r = await s.eng.run(req({ mode: 'v5', asOf: '2025-06-30' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'tests', 'series', 'enriched']);
  for (const id of ['tests', 'series']) assert.deepStrictEqual(sec(r, id).rows, sec(v4, id).rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -1)), sec(v4, 'overview').rows);
  assert.deepStrictEqual(sec(r, 'enriched').rows, [['p1', String(B.code), LN, B.display, '2021-03-01', '2022-01-01', 2, 0, 'enriched'], ['p2', String(B.code), LN, B.display, null, null, 0, 1, 'enriched']]);
  assert.ok(r.notes.some(n => /^p1: 1 enriched test code\(s\) have records only after 2025-06-30/.test(n))); assert.match(r.notes[0], /^V5 is V4/);
  assert.deepStrictEqual(s.log.find(x => / FROM ob_e WHERE/.test(x.sql)).params, [['p1', 'p2'], '2025-06-30']);
});

test('V1, V2 and V4 never touch the enrichment layer', async () => {
  for (const mode of ['v1', 'v2', 'v4']) { const s = stub(); await s.eng.run(req({ mode })); assert.ok(!s.log.some(x => /ob_e|enr_ob|code_enrichment|to_regclass/.test(x.sql)), mode); }
});

test('without the table V3 and V5 still run with an empty enriched table', async () => {
  for (const mode of ['v3', 'v5']) {
    const s = stub({ table: false }), r = await s.eng.run(req({ mode })); assert.deepStrictEqual(sec(r, 'enriched').rows, [], mode);
    assert.ok(s.log.some(x => x.sql.includes('WHERE FALSE')) && !s.log.some(x => x.sql.includes('code_enrichment') && !/to_regclass/.test(x.sql)), mode);
  }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database V3 and V5 keep the source tables and list enriched tests apart', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'lab-trends', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2025-06-30' } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.ok(E.validateResult(j.result).ok); return j.result; };
    assert.deepStrictEqual(sec(await run('v3'), 'enriched').rows, [], 'nothing approved yet');
    const t = (await pool.query("SELECT lower(btrim(display)) AS k FROM (SELECT json_content->'code'->>'text' AS display, json_content->'code'->'coding'->0->>'code' AS c FROM fhir_observation_dbx) x WHERE btrim(coalesce(c,'')) = '' AND btrim(coalesce(display,'')) <> '' LIMIT 1")).rows[0];
    if (!t) return;
    await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('ob', $1, $2, $3, 'x', 'confirmed', 'approved', 'tester', NOW())", [t.k, LN, String(A.code)]);
    const v2 = await run('v2'), v3 = await run('v3'), v4 = await run('v4'), v5 = await run('v5');
    assert.deepStrictEqual(sec(v3, 'tests').rows, sec(v2, 'tests').rows); assert.deepStrictEqual(sec(v5, 'tests').rows, sec(v4, 'tests').rows);
    for (const r of [v3, v5]) { const rows = sec(r, 'enriched').rows; assert.ok(rows.length > 0 && rows.every(x => x[1] === String(A.code) && x[x.length - 1] === 'enriched')); }
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
