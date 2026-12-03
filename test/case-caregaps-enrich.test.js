'use strict';
// Checks for row G3b7: Care gaps V3 and V5 (V2 and V4 plus screenings seen by an approved enriched procedure code). Stub pool; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const SCT = T.SYSTEMS.snomed, MAM = T.PROCEDURES.mammography.code, COL = T.PROCEDURES.colonoscopy.code;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 55 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ table = true, rows = [], rows4 = [], enr3 = [], enr5 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: P.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    if (/ FROM pr_e WHERE enrich_code IS NOT NULL GROUP BY/.test(sql)) return { rows: /performed_date::date, 'YYYY/.test(sql) ? enr5 : enr3 };
    if (/ FROM pr GROUP BY patient_id, code, performed_date::date/.test(sql)) return { rows: rows4 };
    if (/ FROM pr GROUP BY patient_id, code/.test(sql)) return { rows };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'care-gaps', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v3', ...o });
const sec = (r, id) => r.sections.find(x => x.id === id);
const en = (id, code, o = {}) => ({ patient_id: id, code: String(code), code_system: SCT, n: 1, d: null, ...o });

test('V3: source tables unchanged; an enriched screening is listed apart and labelled as depending on enrichment', async () => {
  const rows = [{ patient_id: 'p2', code: String(COL), n: 1 }], enr3 = [en('p1', MAM), en('p2', COL), en('p1', COL, { code_system: 'http://example.org/local' })];
  const v2 = await stub({ rows }).eng.run(req({ mode: 'v2' })), r = await stub({ rows, enr3 }).eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'screenings', 'enriched']);
  assert.deepStrictEqual(sec(r, 'screenings').rows, sec(v2, 'screenings').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x.slice(0, -1)), sec(v2, 'overview').rows);
  assert.deepStrictEqual(sec(r, 'overview').rows.map(x => x[x.length - 1]), [1, 0]);
  assert.deepStrictEqual(sec(r, 'enriched').rows.map(x => [x[0], x[4], x[5]]), [['p1', 'no', 'recorded only through enrichment (depends on enrichment)'], ['p2', 'yes', 'also recorded with a source code']]);
});

test('V5: enriched dates change the status in the enriched table only; later records are left out', async () => {
  const enr5 = [en('p1', MAM, { d: '2025-01-10' }), en('p2', COL, { d: '2026-01-01' })];
  const v4 = await stub().eng.run(req({ mode: 'v4', asOf: '2025-06-30' })), r = await stub({ enr5 }).eng.run(req({ mode: 'v5', asOf: '2025-06-30' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); assert.deepStrictEqual(sec(r, 'screenings').rows, sec(v4, 'screenings').rows);
  const rows = sec(r, 'enriched').rows;
  assert.deepStrictEqual(rows[0].slice(3, 8), [1, '2025-01-10', null, '2027-01-10', 'inside interval (depends on enrichment)']);
  assert.deepStrictEqual([rows[1][3], rows[1][7], rows[1][8]], [0, 'no record up to as-of (depends on enrichment)', 1]);
  assert.match(r.notes[0], /^V5 is V4/);
});

test('V1, V2 and V4 never touch the enrichment layer; without the table V3 and V5 add nothing', async () => {
  for (const mode of ['v1', 'v2', 'v4']) { const s = stub(); await s.eng.run(req({ mode })); assert.ok(!s.log.some(x => /pr_e|enr_pr|code_enrichment|to_regclass/.test(x.sql)), mode); }
  for (const mode of ['v3', 'v5']) { const s = stub({ table: false }), r = await s.eng.run(req({ mode })); assert.deepStrictEqual(sec(r, 'enriched').rows, [], mode); assert.ok(!s.log.some(x => x.sql.includes('code_enrichment') && !/to_regclass/.test(x.sql)), mode); }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database V3 and V5 keep the source tables and list enriched screenings apart', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'care-gaps', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2025-06-30' } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.ok(E.validateResult(j.result).ok); return j.result; };
    assert.deepStrictEqual(sec(await run('v3'), 'enriched').rows, [], 'nothing approved yet');
    const t = (await pool.query("SELECT lower(btrim(display)) AS k FROM (SELECT json_content->'code'->>'text' AS display, json_content->'code'->'coding'->0->>'code' AS c FROM fhir_procedure_dbx) x WHERE btrim(coalesce(c,'')) = '' AND btrim(coalesce(display,'')) <> '' LIMIT 1")).rows[0];
    if (!t) return;
    await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('pr', $1, $2, $3, 'x', 'confirmed', 'approved', 'tester', NOW())", [t.k, SCT, String(MAM)]);
    const v2 = await run('v2'), v3 = await run('v3'), v4 = await run('v4'), v5 = await run('v5');
    assert.deepStrictEqual(sec(v3, 'screenings').rows, sec(v2, 'screenings').rows); assert.deepStrictEqual(sec(v5, 'screenings').rows, sec(v4, 'screenings').rows);
    for (const r of [v3, v5]) { const rows = sec(r, 'enriched').rows; assert.ok(rows.every(x => x[x.length - 1] === 'enriched')); }
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
