'use strict';
// Checks for row D1c1: cacheKey, the in-memory result cache, and the engine using it (stub pool; one real-database test at the end).
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');

const base = { analyticId: 'a', version: '1', scope: 'batch:demo', cases: ['p2', 'p1'], mode: 'v2', params: { x: 1, y: { b: 2, a: 1 } }, asOf: '2026-01-31', enrich: 'none', stamp: '1.2' };

test('cacheKey ignores case order and key order, and changes with every other part', () => {
  const k = E.cacheKey(base);
  assert.match(k, /^[0-9a-f]{64}$/);
  assert.strictEqual(E.cacheKey({ ...base, cases: ['p1', 'p2'], params: { y: { a: 1, b: 2 }, x: 1 } }), k);
  const changes = { analyticId: 'b', version: '2', scope: 'batch:other', cases: ['p1'], mode: 'v4', params: { x: 2 }, asOf: '2026-02-01', enrich: 'v7', stamp: '1.3' };
  for (const [f, v] of Object.entries(changes)) assert.notStrictEqual(E.cacheKey({ ...base, [f]: v }), k, f);
  assert.notStrictEqual(E.cacheKey({ ...base, asOf: null }), k);
  assert.notStrictEqual(E.cacheKey({ ...base, params: { x: 1, y: { b: 2, a: 1 }, z: [] } }), k);
  assert.notStrictEqual(E.cacheKey({ ...base, cases: ['p1', 'p2', 'p3'] }), k);
});

test('the cache is least-recently-used, expires, copies values and skips big ones', () => {
  let t = 0; const c = E.createResultCache({ max: 2, ttlMs: 100, maxBytes: 50, now: () => t });
  c.set('a', { v: 1 }); c.set('b', { v: 2 }); assert.deepStrictEqual(c.get('a'), { v: 1 });
  c.set('c', { v: 3 });                                   // b is the least recently used
  assert.strictEqual(c.get('b'), undefined); assert.ok(c.get('a') && c.get('c')); assert.strictEqual(c.size(), 2);
  const got = c.get('a'); got.v = 99; assert.deepStrictEqual(c.get('a'), { v: 1 }, 'a caller cannot change the cached value');
  const src = { v: [1] }; c.set('d', src); src.v.push(2); assert.deepStrictEqual(c.get('d'), { v: [1] }, 'nor can the writer afterwards');
  t = 101; assert.strictEqual(c.get('d'), undefined, 'expired');
  assert.strictEqual(c.set('big', { s: 'x'.repeat(60) }), false); assert.strictEqual(c.get('big'), undefined);
  assert.ok(c.stats().hits >= 3 && c.stats().misses >= 2);
  c.clear(); assert.strictEqual(c.size(), 0);
  for (const o of [{ max: 0 }, { max: 1.5 }, { ttlMs: 0 }]) assert.throws(() => E.createResultCache(o));
  assert.throws(() => E.createEngine({ getPool() {}, cache: {} }), /cache must have/);
});

function setup(opts = {}) {
  const log = []; let stamp = 5, runs = 0;
  const client = { async query(sql) { log.push(sql); if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] }; if (/AS dx, /.test(sql)) return { rows: [{ p: 2, dx: stamp }] }; return { rows: [{ n: 1 }] }; }, release() {} };
  let t = 0, enrich = 'none'; const cache = E.createResultCache({ now: () => t });
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }), cache, now: () => t, enrichVersion: () => enrich, newRunId: () => 'run-' + (++runs), ...opts });
  eng.register({ id: 'a', title: 'A', v3: async () => ({ sections: [{ id: 's', title: 'S', kind: 'text', text: 'hi' }] }), v4: async () => { throw new Error('boom'); } });
  return { eng, cache, log, runs: () => runs, setStamp: v => { stamp = v; }, setEnrich: v => { enrich = v; }, tick: ms => { t += ms; } };
}
const req = (x = {}) => ({ analyticId: 'a', scope: 'batch:demo', patientIds: ['p1', 'p2'], ...x });

test('the second identical run is served from the cache with the same run id', async () => {
  const s = setup(), one = await s.eng.run(req()), two = await s.eng.run(req({ patientIds: ['p2', 'p1'] }));
  assert.deepStrictEqual([one.cached, two.cached, s.runs()], [false, true, 1]);
  assert.strictEqual(two.runId, one.runId); assert.deepStrictEqual(two.sections, one.sections);
  assert.ok(E.validateResult(two).ok);
  two.sections.push('junk'); assert.strictEqual((await s.eng.run(req())).sections.length, 1, 'changing a returned result does not touch the cache');
  assert.strictEqual((await s.eng.run(req({ refresh: true }))).cached, false, 'refresh runs it again');
});

test('a changed request, data stamp, enrichment version or expiry misses', async () => {
  const s = setup(); await s.eng.run(req());
  for (const x of [{ asOf: '2026-01-31' }, { params: { k: 1 } }, { patientIds: ['p1'] }, { scope: 'group:demo' }]) assert.strictEqual((await s.eng.run(req(x))).cached, false, JSON.stringify(x));
  assert.strictEqual((await s.eng.run(req())).cached, true);
  s.setStamp(6); assert.strictEqual((await s.eng.run(req())).cached, false, 'data changed');
  assert.strictEqual((await s.eng.run(req())).cached, true);
  s.setEnrich('v2'); assert.strictEqual((await s.eng.run(req())).cached, false, 'enrichment changed');
  s.tick(600001); assert.strictEqual((await s.eng.run(req())).cached, false, 'expired');
});

test('the stamp is read inside the read-only transaction; failures and bad input are never cached', async () => {
  const s = setup(); await s.eng.run(req());
  const i = s.log.findIndex(q => /AS dx, /.test(q));
  assert.ok(s.log.indexOf('BEGIN READ ONLY') < i && i < s.log.indexOf('ROLLBACK'));
  assert.match(s.log[i], /^WITH p AS .* SELECT \(SELECT count\(\*\) FROM p\)::int AS p/);
  const before = s.cache.size();
  await assert.rejects(s.eng.run(req({ mode: 'v4' })), e => e.status === 500); await assert.rejects(s.eng.run(req({ mode: 'v4' })), e => e.status === 500);
  assert.strictEqual(s.cache.size(), before);
  await assert.rejects(s.eng.run(req({ params: { big: 'x'.repeat(9000) } })), e => e.status === 400 && e.code === 'BAD_REQUEST');
});

test('without a cache nothing changes: no stamp query, cached is false', async () => {
  const s = setup({ cache: null }); const r = await s.eng.run(req());
  assert.strictEqual(r.cached, false); assert.ok(!s.log.some(q => /AS dx, /.test(q)));
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database an import or delete changes the stamp, so the cache misses', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB }), quiet = { log() {}, warn() {}, error() {} };
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const eng = E.createEngine({ getPool: () => pool, cache: E.createResultCache() });
    eng.register({ id: 'n', title: 'N', v3: async (p, ctx) => ({ sections: [{ id: 's', title: 'n', kind: 'text', text: String((await ctx.query('SELECT count(*)::int AS n FROM dx'))[0].n) }] }) });
    const go = () => eng.run({ analyticId: 'n', scope: 'batch:dbx', patientIds: ids });
    const first = await go(); assert.strictEqual(first.cached, false); assert.strictEqual((await go()).cached, true);
    await pool.query('DELETE FROM fhir_diagnosis_dbx WHERE patient_id = $1 AND fhir_resource_id IN (SELECT fhir_resource_id FROM fhir_diagnosis_dbx WHERE patient_id = $1 LIMIT 1)', [ids[0]]);
    const after = await go(); assert.strictEqual(after.cached, false);
    assert.strictEqual(Number(after.sections[0].text), Number(first.sections[0].text) - 1, 'the new result sees the deleted row');
  } finally { srv.close(); await pool.end(); }
});
