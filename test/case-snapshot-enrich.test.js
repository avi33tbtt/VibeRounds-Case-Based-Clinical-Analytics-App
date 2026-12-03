'use strict';
// Checks for row G3b6: Case snapshot V3 and V5 (V2 and V4 plus enriched counts beside the source counts). Stub pool; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const { diabetes: DM } = T.CONDITIONS, { metformin: MET } = T.MEDICATIONS, { latex: LAT } = T.ALLERGENS, SCT = T.SYSTEMS.snomed, RX = T.SYSTEMS.rxnorm;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ table = true, dxe = [], rxe = [], ale = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: P.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    if (/ FROM dx_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: dxe };
    if (/ FROM rx_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: rxe };
    if (/ FROM al_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: ale };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'case-snapshot', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v3', ...o });
const sec = (r, id) => r.sections.find(x => x.id === id);
const row = (id, d, sys, o = {}) => ({ patient_id: id, code: String(d.code), code_system: sys, display: d.display, n: 2, n_asof: 1, n_undated: 0, n_after: 0, first_date: '2021-01-01', last_date: '2021-01-01', ...o });

test('V3: source tables unchanged, enriched counts beside them and one enriched table', async () => {
  const v2 = await stub().eng.run(req({ mode: 'v2' })), r = await stub({ dxe: [row('p1', DM, SCT)], rxe: [row('p1', MET, RX)], ale: [row('p2', LAT, SCT)] }).eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'problems', 'drugs', 'allergies', 'enriched']);
  for (const id of ['problems', 'drugs', 'allergies']) assert.deepStrictEqual(sec(r, id).rows, sec(v2, id).rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -3)), sec(v2, 'overview').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(-3)), [[1, 1, 0], [0, 0, 2]]);
  assert.deepStrictEqual(sec(r, 'enriched').rows.map(x => [x[0], x[1], x[5], x[6]]), [['p1', 'Problem', 2, 'enriched'], ['p1', 'Drug', 2, 'enriched'], ['p2', 'Allergy', 2, 'enriched']]);
  assert.match(r.notes[0], /^V3 is V2/);
});

test('V5: record dates for problems and drugs, none for allergies, after-as-of left out and noted', async () => {
  const r = await stub({ dxe: [row('p1', DM, SCT)], rxe: [row('p1', MET, RX, { n_asof: 0, n_after: 1 })], ale: [row('p2', LAT, SCT)] }).eng.run(req({ mode: 'v5', asOf: '2025-06-30' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(sec(r, 'enriched').rows.map(x => [x[0], x[1], x[5], x[6], x[7], x[8]]), [['p1', 'Problem', '2021-01-01', '2021-01-01', 1, 0], ['p2', 'Allergy', null, null, 2, null]]);
  assert.ok(r.notes.some(n => /^p1: 1 enriched problem or drug code\(s\) have records only after 2025-06-30/.test(n))); assert.match(r.notes[0], /^V5 is V4/);
});

test('V1, V2 and V4 never touch the enrichment layer; without the table V3 and V5 add nothing', async () => {
  for (const mode of ['v1', 'v2', 'v4']) { const s = stub(); await s.eng.run(req({ mode })); assert.ok(!s.log.some(x => /dx_e|rx_e|al_e|code_enrichment|to_regclass/.test(x.sql)), mode); }
  for (const mode of ['v3', 'v5']) { const s = stub({ table: false }), r = await s.eng.run(req({ mode })); assert.deepStrictEqual(sec(r, 'enriched').rows, [], mode); assert.ok(!s.log.some(x => x.sql.includes('code_enrichment') && !/to_regclass/.test(x.sql)), mode); }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database V3 and V5 keep the source tables and list enriched records apart', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'case-snapshot', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2025-06-30' } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.ok(E.validateResult(j.result).ok); return j.result; };
    assert.deepStrictEqual(sec(await run('v3'), 'enriched').rows, [], 'nothing approved yet');
    const t = (await pool.query("SELECT lower(btrim(display)) AS k FROM (SELECT json_content->'code'->>'text' AS display, json_content->'code'->'coding'->0->>'code' AS c FROM fhir_diagnosis_dbx) x WHERE btrim(coalesce(c,'')) = '' AND btrim(coalesce(display,'')) <> '' LIMIT 1")).rows[0];
    if (!t) return;
    await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('dx', $1, $2, $3, 'x', 'confirmed', 'approved', 'tester', NOW())", [t.k, SCT, String(DM.code)]);
    const v2 = await run('v2'), v3 = await run('v3'), v4 = await run('v4'), v5 = await run('v5');
    assert.deepStrictEqual(sec(v3, 'problems').rows, sec(v2, 'problems').rows); assert.deepStrictEqual(sec(v5, 'problems').rows, sec(v4, 'problems').rows);
    for (const r of [v3, v5]) { const rows = sec(r, 'enriched').rows; assert.ok(rows.length > 0 && rows.every(x => x[2] === String(DM.code) && x[x.length - 1] === 'enriched')); }
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
