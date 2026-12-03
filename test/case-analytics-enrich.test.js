'use strict';
// Checks for row G3a2: the engine offers V3 and V5 to an analytic that declares `enrich`, joins the separate lookup, and leaves V1, V2, V4 as they were.
// A recording stub stands in for the read-only pool (no PostgreSQL).
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');

function stub({ table = true, stamp = { n: 2, t: '2026-12-03 10:00:00' } } = {}) {
  const log = [];
  const client = {
    async query(sql, params) {
      log.push({ sql, params });
      if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
      if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
      if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [stamp] };
      return { rows: [{ n: 1 }] };
    },
    release() {},
  };
  return { log, pool: { async connect() { return client; } } };
}
const seen = [];
const probe = async (p, ctx) => { seen.push({ mode: ctx.mode, enrich: ctx.enrich }); await ctx.query('SELECT count(*)::int AS n FROM dx_e'); return { sections: [{ id: 's', title: 'x', kind: 'text', text: 'ok' }] }; };
const plain = async () => ({ sections: [] });
const mk = (s, opts = {}) => { const eng = E.createEngine({ getPool: () => s.pool, ...opts }); eng.register({ id: 'prob', title: 'Prob', version: '1', text: ['v1'], enrich: ['dx'], v1: plain, v3: probe, v4: probe }); eng.register({ id: 'flat', title: 'Flat', v3: plain, v4: plain }); return eng; };
const req = o => ({ analyticId: 'prob', scope: 'batch:demo', patientIds: ['p1'], ...o });
const fails = async (p, status, code) => { await assert.rejects(p, e => e instanceof E.EngineError && e.status === status && e.code === code, code); };
const sqls = s => s.log.map(x => x.sql);

test('V3 and V5 run for an analytic with `enrich`: the WITH clause gains the lookup, views get text columns, one parameter only', async () => {
  for (const [mode, fn] of [['v3', 'v3'], ['v5', 'v4']]) {
    const s = stub(), eng = mk(s); seen.length = 0;
    const r = await eng.run(req({ mode })); assert.strictEqual(r.mode, mode); assert.deepStrictEqual(seen, [{ mode, enrich: ['dx'] }], fn);
    const q = s.log.find(x => /FROM dx_e/.test(x.sql)); assert.ok(q, 'the analytic query ran');
    assert.ok(q.sql.includes('enr_dx AS (') && q.sql.includes('dx_e AS (') && q.sql.includes('code_enrichment'));
    assert.ok(/display/.test(q.sql), 'the views carry the text columns');
    assert.deepStrictEqual(q.params, [['p1']]);
    assert.ok(sqls(s).some(x => /to_regclass/.test(x)));
  }
});

test('without the table the lookup is empty and the run still works', async () => {
  const s = stub({ table: false }), eng = mk(s); await eng.run(req({ mode: 'v3' }));
  const q = s.log.find(x => /FROM dx_e/.test(x.sql)); assert.ok(q.sql.includes('WHERE FALSE') && !q.sql.includes('code_enrichment'));
});

test('V1, V2 and V4 do not touch the enrichment layer', async () => {
  for (const mode of ['v1', 'v2', 'v4']) {
    const s = stub(), eng = mk(s); seen.length = 0;
    await eng.run(req({ mode: mode === 'v2' ? undefined : mode }));
    assert.ok(!sqls(s).some(x => /enr_dx|code_enrichment|to_regclass/.test(x)), mode);
    if (mode !== 'v1') assert.deepStrictEqual(seen, [{ mode, enrich: [] }]);
  }
});

test('an analytic without `enrich` refuses V3 and V5; unknown modes stay BAD_MODE', async () => {
  const eng = mk(stub());
  for (const mode of ['v3', 'v5']) await fails(eng.run(req({ analyticId: 'flat', mode })), 400, 'MODE_NOT_OFFERED');
  await fails(eng.run(req({ mode: 'v9' })), 400, 'BAD_MODE');
  assert.deepStrictEqual(eng.list().map(a => [a.id, a.modes]), [['prob', ['v1', 'v2', 'v3', 'v4', 'v5']], ['flat', ['v2', 'v4']]]);
});

test('registering a bad `enrich` list is refused', () => {
  const eng = E.createEngine({ getPool: () => ({}) });
  for (const enrich of [[], ['im'], ['dx', 'dx'], 'dx', ['zz']]) assert.throws(() => eng.register({ id: 'x' + String(enrich).length, title: 'x', v3: plain, enrich }), /Invalid analytic/);
});

test('the cache key follows the enrichment stamp for V3 and V5 only', async () => {
  let t = 0; const cache = E.createResultCache({ now: () => t });
  const s = stub(), eng = mk(s, { cache, newRunId: () => 'r' + (++t) });
  assert.strictEqual((await eng.run(req({ mode: 'v3' }))).cached, false);
  assert.strictEqual((await eng.run(req({ mode: 'v3' }))).cached, true);
  s.log.length = 0; const s2 = stub({ stamp: { n: 3, t: '2026-12-03 11:00:00' } }), eng2 = mk(s2, { cache });
  assert.strictEqual((await eng2.run(req({ mode: 'v3' }))).cached, false, 'an approved code changed the stamp');
  assert.strictEqual((await eng2.run(req({ mode: 'v4' }))).cached, false); assert.strictEqual((await eng2.run(req({ mode: 'v4' }))).cached, true);
  assert.ok(sqls(s2).some(x => /count\(\*\)::int AS n, COALESCE\(max/.test(x)), 'the stamp was read in the run');
});
