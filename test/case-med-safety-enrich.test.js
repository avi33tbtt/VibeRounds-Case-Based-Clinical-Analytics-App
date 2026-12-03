'use strict';
// Checks for row G3b5: Medication safety V3 and V5 (V2 and V4 plus findings that depend on approved enrichment). Stub pool; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const { warfarin: WAR, aspirin: ASP } = T.MEDICATIONS, RX = T.SYSTEMS.rxnorm, SCT = T.SYSTEMS.snomed;
const MAP = T.ALLERGY_DRUGS[0], ALG = T.ALLERGENS[MAP.allergen], DRG = T.MEDICATIONS[MAP.drug];
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ table = true, rx = [], rx4 = [], al = [], rxe = [], ale = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: P.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    if (/ FROM rx_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: rxe };
    if (/ FROM al_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: ale };
    if (/lag\(/.test(sql)) return { rows: [] };
    if (/n_asof/.test(sql) && / FROM rx GROUP BY/.test(sql)) return { rows: rx4 };
    if (/ FROM rx GROUP BY/.test(sql)) return { rows: rx };
    if (/ FROM al GROUP BY/.test(sql)) return { rows: al };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'medication-safety', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v3', ...o });
const sec = (r, id) => r.sections.find(x => x.id === id);
const drug = (id, d, o = {}) => ({ patient_id: id, code: String(d.code), n: 1, n_asof: 1, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: null, last_date: null, ...o });
const edrug = (id, d, o = {}) => drug(id, d, { code_system: RX, ...o });
const alg = (id, a, o = {}) => ({ patient_id: id, code: String(a.code), code_system: SCT, reaction: null, severity: null, recorded_date: null, n: 1, ...o });

test('V3: source tables unchanged; only findings that need enrichment are listed apart, naming the side', async () => {
  const rx = [drug('p1', WAR), drug('p2', WAR), drug('p2', ASP)], rxe = [edrug('p1', ASP), edrug('p2', ASP), edrug('p2', DRG)], ale = [alg('p2', ALG)];
  const v2 = await stub({ rx }).eng.run(req({ mode: 'v2' })), r = await stub({ rx, rxe, ale }).eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'pairs', 'conflicts', 'enriched-pairs', 'enriched-conflicts']);
  for (const id of ['pairs', 'conflicts']) assert.deepStrictEqual(sec(r, id).rows, sec(v2, id).rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -2)), sec(v2, 'overview').rows);
  const p1 = sec(r, 'enriched-pairs').rows.filter(x => x[0] === 'p1'); assert.strictEqual(p1.length, 1); assert.strictEqual(p1[0][3], 'drug B');
  assert.ok(!sec(r, 'enriched-pairs').rows.some(x => x[0] === 'p2' && x[1] === WAR.display && x[2] === ASP.display), 'a source pair is not listed twice');
  assert.ok(sec(r, 'enriched-conflicts').rows.some(x => x[0] === 'p2' && x[1] === ALG.display && x[3] === 'the drug and the allergy'));
  assert.match(r.notes[0], /^V3 is V2/);
});

test('V3 ignores an enriched drug whose decision is not RxNorm', async () => {
  const r = await stub({ rx: [drug('p1', WAR)], rxe: [edrug('p1', ASP, { code_system: 'http://example.org/local' })] }).eng.run(req());
  assert.deepStrictEqual(sec(r, 'enriched-pairs').rows, []);
});

test('V5: record dates on enriched findings; after-as-of and undated-only drugs make no pair', async () => {
  const rx4 = [drug('p1', WAR, { first_date: '2024-01-10', last_date: '2024-01-10' }), drug('p2', WAR, { first_date: '2024-01-10', last_date: '2024-01-10' })];
  const rxe = [edrug('p1', ASP, { first_date: '2024-03-01', last_date: '2024-04-01' }), edrug('p2', ASP, { n_asof: 0, n_undated: 1 })];
  const r = await stub({ rx4, rxe }).eng.run(req({ mode: 'v5', asOf: '2024-12-31' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const rows = sec(r, 'enriched-pairs').rows; assert.strictEqual(rows.length, 1); assert.deepStrictEqual(rows[0].slice(0, 8), ['p1', WAR.display, ASP.display, '2024-01-10', '2024-01-10', '2024-03-01', '2024-04-01', 'drug B']);
  assert.match(r.notes[0], /^V5 is V4/);
});

test('V5: an allergy recorded only after the as-of date gives no enriched conflict', async () => {
  const rxe = [edrug('p1', DRG, { first_date: '2024-03-01', last_date: '2024-03-01' })];
  const late = await stub({ rxe, ale: [alg('p1', ALG, { recorded_date: '2025-06-01' })] }).eng.run(req({ mode: 'v5', asOf: '2024-12-31' }));
  assert.deepStrictEqual(sec(late, 'enriched-conflicts').rows, []);
  const ok = await stub({ rxe, ale: [alg('p1', ALG, { recorded_date: '2024-01-01' })] }).eng.run(req({ mode: 'v5', asOf: '2024-12-31' }));
  assert.deepStrictEqual(sec(ok, 'enriched-conflicts').rows.map(x => x.slice(0, 7)), [['p1', ALG.display, DRG.display, '2024-01-01', '2024-03-01', '2024-03-01', 'the drug and the allergy']]);
});

test('V1, V2 and V4 never touch the enrichment layer; without the table V3 and V5 list nothing extra', async () => {
  for (const mode of ['v1', 'v2', 'v4']) { const s = stub(); await s.eng.run(req({ mode })); assert.ok(!s.log.some(x => /rx_e|al_e|code_enrichment|to_regclass/.test(x.sql)), mode); }
  for (const mode of ['v3', 'v5']) { const s = stub({ table: false }), r = await s.eng.run(req({ mode })); assert.deepStrictEqual([sec(r, 'enriched-pairs').rows, sec(r, 'enriched-conflicts').rows], [[], []]); assert.ok(!s.log.some(x => x.sql.includes('code_enrichment') && !/to_regclass/.test(x.sql)), mode); }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database V3 and V5 keep the source findings and list enrichment-dependent ones apart', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'medication-safety', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2025-06-30' } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.ok(E.validateResult(j.result).ok); return j.result; };
    for (const m of ['v3', 'v5']) assert.deepStrictEqual(sec(await run(m), 'enriched-pairs').rows, [], 'nothing approved yet');
    const t = (await pool.query("SELECT lower(btrim(display)) AS k FROM (SELECT json_content->'medicationCodeableConcept'->>'text' AS display, json_content->'medicationCodeableConcept'->'coding'->0->>'code' AS c FROM fhir_medication_dbx) x WHERE btrim(coalesce(c,'')) = '' AND btrim(coalesce(display,'')) <> '' LIMIT 1")).rows[0];
    if (!t) return;
    await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('rx', $1, $2, $3, 'x', 'confirmed', 'approved', 'tester', NOW())", [t.k, RX, String(ASP.code)]);
    const v2 = await run('v2'), v3 = await run('v3'), v4 = await run('v4'), v5 = await run('v5');
    assert.deepStrictEqual(sec(v3, 'pairs').rows, sec(v2, 'pairs').rows); assert.deepStrictEqual(sec(v5, 'pairs').rows, sec(v4, 'pairs').rows);
    for (const r of [v3, v5]) for (const x of sec(r, 'enriched-pairs').rows) assert.ok(x.includes(ASP.display));
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
