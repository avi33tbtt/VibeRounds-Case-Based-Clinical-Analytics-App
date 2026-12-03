'use strict';
// Checks for row D1b: the runner. A recording stub stands in for the read-only pool (no PostgreSQL); see the real-database note in the tracker.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');

function stubPool({ suffixes = ['demo', 'demo_2'], failOn = null } = {}) {
  const log = [], rel = [];
  const client = {
    async query(sql, params) {
      log.push({ sql, params });
      if (failOn && failOn.test(sql)) { const e = new Error('canceling statement due to statement timeout'); e.code = '57014'; throw e; }
      if (/information_schema/.test(sql)) return { rows: suffixes.map(suffix => ({ suffix })) };
      return { rows: [{ n: 3 }] };
    },
    release(err) { rel.push(err || null); },
  };
  return { log, rel, pool: { async connect() { return client; } } };
}
const dummy = { id: 'dummy', title: 'Dummy', v3: async (p, ctx) => ({ sections: [{ id: 's', title: 'Rows', kind: 'table', cols: ['n'], rows: (await ctx.query('SELECT count(*)::int AS n FROM dx WHERE code = $2', ['x'])).map(r => [r.n]) }], notes: ['mode ' + ctx.mode], evidence: [{ resource: 'Condition', id: 'c1' }] }), v4: async () => ({ sections: [] }) };
const mk = (o = {}, eo = {}) => { const s = stubPool(o); const eng = E.createEngine({ getPool: () => s.pool, newRunId: () => 'run-1', ...eo }); eng.register(dummy); return { ...s, eng }; };
const req = (x = {}) => ({ analyticId: 'dummy', scope: 'batch:demo', patientIds: ['p1', 'p2'], ...x });
const fails = async (p, status, code) => assert.rejects(p, e => e instanceof E.EngineError && e.status === status && e.code === code, `${status} ${code}`);

test('a run opens a read-only transaction, scopes the views and always rolls back', async () => {
  const { eng, log, rel } = mk();
  const r = await eng.run(req({ asOf: '2026-01-31' }));
  const sql = log.map(l => l.sql);
  assert.match(sql[0], /information_schema/);
  assert.strictEqual(sql[1], 'BEGIN READ ONLY');
  assert.match(sql[2], /^SET LOCAL statement_timeout = \d+$/);
  assert.match(sql[3], /^WITH p AS \(.*\) SELECT count\(\*\)::int AS n FROM dx WHERE code = \$2$/);
  assert.strictEqual(sql[sql.length - 1], 'ROLLBACK');
  assert.deepStrictEqual(log[3].params, [['p1', 'p2'], 'x']);
  assert.ok(!sql.includes('COMMIT'));
  assert.deepStrictEqual(rel, [null], 'the connection goes back to the pool, not destroyed');
  assert.deepStrictEqual([r.provider, r.runId, r.mode, r.scope, r.notes], ['case-analytics', 'run-1', 'v2', { cases: ['p1', 'p2'], asOf: '2026-01-31' }, ['mode v2']]);
  assert.deepStrictEqual(r.sections[0].rows, [[3]]);
  assert.deepStrictEqual(r.egress, { sent: false, categories: [], bytes: 0, payloadHash: null });
  assert.ok(E.validateResult(r).ok);
});

test('mode dispatch: none means V2 (runs v3), V4 runs v4, V1 is not offered, V3 and V5 are not offered without `enrich`', async () => {
  const { eng } = mk();
  assert.strictEqual((await eng.run(req())).sections.length, 1);
  assert.strictEqual((await eng.run(req({ mode: 'v4' }))).mode, 'v4');
  assert.strictEqual((await eng.run(req({ mode: 'v4' }))).sections.length, 0);
  await fails(eng.run(req({ mode: 'v1' })), 400, 'MODE_NOT_OFFERED');
  await fails(eng.run(req({ mode: 'v5' })), 400, 'MODE_NOT_OFFERED');
  await fails(eng.run(req({ mode: 'v3' })), 400, 'MODE_NOT_OFFERED');
  await fails(eng.run(req({ mode: 'v9' })), 400, 'BAD_MODE');
});

test('bad requests are refused before any transaction starts', async () => {
  const { eng, log } = mk();
  await fails(eng.run(req({ analyticId: 'nope' })), 404, 'UNKNOWN_ANALYTIC');
  await fails(eng.run(null), 404, 'UNKNOWN_ANALYTIC');
  await fails(eng.run(req({ asOf: '2026-02-30' })), 400, 'BAD_REQUEST');
  await fails(eng.run(req({ params: [] })), 400, 'BAD_REQUEST');
  await fails(eng.run(req({ scope: "batch:demo'; DROP TABLE x;--" })), 400, 'BAD_REQUEST');
  await fails(eng.run(req({ scope: 'batch:other' })), 404, 'SCOPE_NOT_FOUND');
  for (const ids of [[], "p1", ["p1'; DROP TABLE x;--"], ['p1', 'p1'], Array.from({ length: 21 }, (_, i) => 'p' + i), [5]]) await fails(eng.run(req({ patientIds: ids })), 400, 'BAD_REQUEST');
  assert.ok(log.every(l => !/BEGIN|SET LOCAL/.test(l.sql)), 'no transaction was opened');
});

test('the database timeout becomes 504 and the connection is destroyed, not reused', async () => {
  const { eng, rel, log } = mk({ failOn: /FROM dx/ });
  await fails(eng.run(req()), 504, 'TIMEOUT');
  assert.strictEqual(log[log.length - 1].sql, 'ROLLBACK');
  assert.strictEqual(rel.length, 1); assert.ok(rel[0]);
});

test('the 60 s budget covers the whole run: each query gets only the time left', async () => {
  let t = 1000;
  const two = { id: 'two', title: 'Two', v3: async (p, ctx) => { await ctx.query('SELECT 1'); t += 59000; await ctx.query('SELECT 2'); return { sections: [] }; } };
  const s = stubPool(); const eng = E.createEngine({ getPool: () => s.pool, now: () => t }); eng.register(two);
  await eng.run(req({ analyticId: 'two' }));
  const set = s.log.filter(l => /SET LOCAL/.test(l.sql)).map(l => Number(l.sql.match(/\d+/)[0]));
  assert.deepStrictEqual(set, [60000, 1000]);
  const slow = { id: 'slow', title: 'Slow', v3: async (p, ctx) => { t += 60001; await ctx.query('SELECT 1'); return { sections: [] }; } };
  eng.register(slow); await fails(eng.run(req({ analyticId: 'slow' })), 504, 'TIMEOUT');
});

test('table names that fail the suffix rule are ignored and never reach the SQL', async () => {
  const { eng, log } = mk({ suffixes: ['demo', 'demo_2', 'demo_2x"y', 'demo_3;drop'] });
  await eng.run(req({ scope: 'group:demo' }));
  const q = log.find(l => /^WITH/.test(l.sql)).sql;
  assert.ok(q.includes('fhir_diagnosis_demo_2"') && q.includes('fhir_diagnosis_demo"'), 'good names are used');
  assert.ok(!/x"y|drop|demo_3/.test(q), 'bad names are not');
});

test('query() takes one SELECT only', async () => {
  for (const bad of ['DELETE FROM dx', 'SELECT 1; SELECT 2', 'WITH x AS (SELECT 1) SELECT * FROM x', 'UPDATE p SET gender = 1', '', 5]) {
    const a = { id: 'bad', title: 'Bad', v3: async (p, ctx) => ({ sections: [{ id: 's', title: 'x', kind: 'text', text: String((await ctx.query(bad)).length) }] }) };
    const s = stubPool(); const eng = E.createEngine({ getPool: () => s.pool }); eng.register(a);
    await fails(eng.run(req({ analyticId: 'bad' })), 500, 'INTERNAL');
    if (typeof bad === 'string' && bad) assert.ok(s.log.every(l => !l.sql.includes(bad)), 'the bad statement never reached the database: ' + bad);
  }
});

test('an analytic that throws or returns a bad Result gives 500 without leaking the cause', async () => {
  const boom = { id: 'boom', title: 'Boom', v3: async () => { throw new Error('secret: password=hunter2'); } };
  const junk = { id: 'junk', title: 'Junk', v3: async () => ({ sections: [{ id: 's', title: 'x', kind: 'pie' }] }) };
  const s = stubPool(); const eng = E.createEngine({ getPool: () => s.pool }); eng.register(boom); eng.register(junk);
  await assert.rejects(eng.run(req({ analyticId: 'boom' })), e => e.status === 500 && !/hunter2/.test(e.message));
  await fails(eng.run(req({ analyticId: 'junk' })), 500, 'INTERNAL');
  assert.strictEqual(s.rel.length, 2);
});

test('register refuses bad or repeated analytics; list shows offered modes', () => {
  const { eng } = mk();
  assert.throws(() => eng.register(dummy), /already registered/);
  assert.throws(() => eng.register({ id: 'x y', title: 't', v1() {} }), /Invalid analytic/);
  assert.deepStrictEqual(eng.list(), [{ id: 'dummy', title: 'Dummy', modes: ['v2', 'v4'] }]);
  assert.throws(() => E.createEngine({}), /getPool/);
  assert.throws(() => E.createEngine({ getPool() {}, timeoutMs: 0 }), /timeoutMs/);
});

// Real PostgreSQL: TEST_DATABASE_URL must point at a SCRATCH database (it creates and drops fhir_* tables).
const DB = process.env.TEST_DATABASE_URL;
test('on a real database the views show only the chosen cases, and the timeout cancels a slow query', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB }), quiet = { log() {}, warn() {}, error() {} };
  const t = (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows;
  for (const x of t) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const call = (path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const count = { id: 'count', title: 'Count', v3: async (p, ctx) => ({ sections: [{ id: 's', title: 'n', kind: 'table', cols: ['patients', 'dx'], rows: [[(await ctx.query('SELECT count(DISTINCT patient_id)::int AS n FROM p'))[0].n, (await ctx.query('SELECT count(*)::int AS n FROM dx'))[0].n]] }] }) };
    const eng = E.createEngine({ getPool: () => pool, timeoutMs: 300 }); eng.register(count);
    eng.register({ id: 'slow', title: 'Slow', v3: async (p, ctx) => { await ctx.query('SELECT pg_sleep(3)'); return { sections: [] }; } });
    const two = (await eng.run({ analyticId: 'count', scope: 'batch:dbx', patientIds: ids.slice(0, 2) })).sections[0].rows[0];
    const direct = (await pool.query('SELECT count(*)::int AS n FROM fhir_diagnosis_dbx WHERE patient_id = ANY($1)', [ids.slice(0, 2)])).rows[0].n;
    assert.deepStrictEqual(two, [2, direct]);
    assert.strictEqual((await eng.run({ analyticId: 'count', scope: 'batch:dbx', patientIds: ids })).sections[0].rows[0][0], 6);
    await fails(eng.run({ analyticId: 'slow', scope: 'batch:dbx', patientIds: ids }), 504, 'TIMEOUT');
    assert.strictEqual((await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'idle in transaction'")).rows[0].n, 0, 'no transaction left open');
  } finally { srv.close(); await pool.end(); }
});
