'use strict';
// Checks for row G3b8: Chronic disease control V3 and V5 (V2 and V4 plus measures reached through approved enrichment). Stub pool; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const M = C.MEASURES.find(m => m.cond.code === T.CONDITIONS.diabetes.code), LOINC = T.SYSTEMS.loinc, SCT = T.SYSTEMS.snomed;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ table = true, dx = [], dxe = [], obe = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: P.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    if (/ FROM dx_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: dxe };
    if (/ FROM ob_e WHERE value IS NOT NULL/.test(sql)) return { rows: obe };
    if (/ FROM dx GROUP BY patient_id, code, code_system ORDER BY/.test(sql)) return { rows: dx };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'chronic-control', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v3', ...o });
const sec = (r, id) => r.sections.find(x => x.id === id);
const cond = (id, o = {}) => ({ patient_id: id, code: M.cond.code, code_system: SCT, display: M.cond.display, n: 1, n_asof: 1, n_undated: 0, n_after: 0, first_date: '2020-01-05', last_date: '2020-01-05', ...o });
const res = (id, v, o = {}) => ({ patient_id: id, code: M.lab.code, code_system: LOINC, unit: M.lab.unit, v, n: 1, d: null, ...o });

test('V3: source tables unchanged; an enriched result completes a source condition and no goal is applied', async () => {
  const dx = [{ patient_id: 'p1', code: M.cond.code, code_system: SCT, n: 1 }], obe = [res('p1', 6), res('p1', 9), res('p1', 50, { unit: 'other' })];
  const v2 = await stub({ dx }).eng.run(req({ mode: 'v2', args: undefined })), r = await stub({ dx, obe }).eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'measures', 'enriched']);
  assert.deepStrictEqual(sec(r, 'measures').rows, sec(v2, 'measures').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -1)), sec(v2, 'overview').rows);
  assert.deepStrictEqual(sec(r, 'enriched').rows, [['p1', M.label, 0, 2, 6, 9, 1, 'condition and result (depends on enrichment)', 'enriched']]);
  assert.ok(!sec(r, 'enriched').cols.some(c => /goal|poor/i.test(c))); assert.match(r.notes[0], /^V3 is V2/);
});

test('V5: record dates and values of enriched results, as-of cut applied', async () => {
  const obe = [res('p1', 7, { d: '2025-01-10' }), res('p1', 8, { d: '2026-01-10' })];
  const r = await stub({ dxe: [cond('p1')], obe }).eng.run(req({ mode: 'v5', asOf: '2025-06-30' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const x = sec(r, 'enriched').rows[0]; assert.deepStrictEqual(x.slice(2, 9), [1, '2020-01-05', 0, 1, '2025-01-10', '2025-01-10', 7]);
  assert.deepStrictEqual([x[10], x[13]], [1, 'condition and result (depends on enrichment)']); assert.match(r.notes[0], /^V5 is V4/);
});

test('an enriched code from another system is not read', async () => {
  const r = await stub({ obe: [res('p1', 7, { code_system: 'http://example.org/local' })] }).eng.run(req());
  assert.deepStrictEqual(sec(r, 'enriched').rows, []);
});

test('V1, V2 and V4 never touch the enrichment layer; without the table V3 and V5 add nothing', async () => {
  for (const mode of ['v1', 'v2', 'v4']) { const s = stub(); await s.eng.run(req({ mode })); assert.ok(!s.log.some(x => /dx_e|ob_e|code_enrichment|to_regclass/.test(x.sql)), mode); }
  for (const mode of ['v3', 'v5']) { const s = stub({ table: false }), r = await s.eng.run(req({ mode })); assert.deepStrictEqual(sec(r, 'enriched').rows, [], mode); assert.ok(!s.log.some(x => x.sql.includes('code_enrichment') && !/to_regclass/.test(x.sql)), mode); }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database V3 and V5 keep the source tables and list enriched measures apart', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'chronic-control', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2025-06-30' } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.ok(E.validateResult(j.result).ok); return j.result; };
    assert.deepStrictEqual(sec(await run('v3'), 'enriched').rows, [], 'nothing approved yet');
    const t = (await pool.query("SELECT lower(btrim(display)) AS k FROM (SELECT json_content->'code'->>'text' AS display, json_content->'code'->'coding'->0->>'code' AS c FROM fhir_diagnosis_dbx) x WHERE btrim(coalesce(c,'')) = '' AND btrim(coalesce(display,'')) <> '' LIMIT 1")).rows[0];
    if (!t) return;
    await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('dx', $1, $2, $3, 'x', 'confirmed', 'approved', 'tester', NOW())", [t.k, SCT, M.cond.code]);
    const v2 = await run('v2'), v3 = await run('v3'), v4 = await run('v4'), v5 = await run('v5');
    assert.deepStrictEqual(sec(v3, 'measures').rows, sec(v2, 'measures').rows); assert.deepStrictEqual(sec(v5, 'measures').rows, sec(v4, 'measures').rows);
    for (const r of [v3, v5]) { const rows = sec(r, 'enriched').rows; assert.ok(rows.length > 0 && rows.every(x => x[1] === M.label && x[x.length - 1] === 'enriched')); }
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
