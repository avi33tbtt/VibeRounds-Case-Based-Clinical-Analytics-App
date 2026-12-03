'use strict';
// Checks for row F3b2: query-runner.js (one checked SELECT, read-only, case-scoped, row cap). Stub pool plus one real-database test; no model is involved.
const test = require('node:test');
const assert = require('node:assert');
const { runQuery, cell } = require('../query-runner');
const { EngineError } = require('../case-analytics');

function stubPool({ suffixes = ['demo'], have = ['p1'], fields, rows = [{ n: 3 }], failOn = null, failCode = '57014', failMessage = 'DB TEXT 12345' } = {}) {
  const log = [], rel = []; let connects = 0;
  const client = {
    async query(sql, params) {
      log.push({ sql, params });
      if (failOn && failOn.test(sql)) { const e = new Error(failMessage); e.code = failCode; throw e; }
      if (/information_schema/.test(sql)) return { rows: suffixes.map(suffix => ({ suffix })) };
      if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: have.map(patient_id => ({ patient_id })) };
      if (/FROM \(/.test(sql)) return { fields: fields || Object.keys(rows[0] || { n: 1 }).map(name => ({ name })), rows };
      return { rows: [] };
    },
    release(err) { rel.push(err || null); },
  };
  return { log, rel, connects: () => connects, pool: { async connect() { connects++; return client; } } };
}
const base = (s, o = {}) => ({ getPool: () => s.pool, scope: 'batch:demo', patientIds: ['p1'], mode: 'v2', sql: 'SELECT count(*)::int AS n FROM dx', newRunId: () => 'run-1', ...o });
const fails = async (p, status, code) => { try { await p; } catch (e) { assert.ok(e instanceof EngineError, String(e)); assert.strictEqual(e.status, status); if (code) assert.strictEqual(e.code, code); return e; } assert.fail('should have failed'); };

test('happy path: read-only transaction, timeout, case check, the wrapped query with a row limit, rollback, a valid Result', async () => {
  const s = stubPool(), r = await runQuery(base(s));
  const sqls = s.log.map(x => x.sql);
  assert.match(sqls[0], /information_schema/); assert.strictEqual(sqls[1], 'BEGIN READ ONLY'); assert.match(sqls[2], /^SET LOCAL statement_timeout = \d+$/);
  assert.match(sqls[3], /SELECT DISTINCT patient_id FROM p$/); assert.deepStrictEqual(s.log[3].params, [['p1']]);
  const q = s.log.find(x => /FROM \(/.test(x.sql)); assert.match(q.sql, /SELECT \* FROM \(SELECT count\(\*\)::int AS n FROM dx\) AS q LIMIT \$2$/); assert.deepStrictEqual(q.params, [['p1'], 501]);
  assert.strictEqual(sqls[sqls.length - 1], 'ROLLBACK'); assert.deepStrictEqual(s.rel, [null]);
  assert.deepStrictEqual([r.rowCount, r.truncated, r.result.provider, r.result.runId, r.result.mode], [1, false, 'case-query', 'run-1', 'v2']);
  assert.deepStrictEqual(r.result.sections[0], { id: 'query-result', title: 'Query result', kind: 'table', cols: ['n'], rows: [[3]] });
  assert.deepStrictEqual(r.result.egress, { sent: false, categories: [], bytes: 0, payloadHash: null }); assert.deepStrictEqual(r.result.scope, { cases: ['p1'], asOf: null });
});

test('the views: only the allowed aliases, text columns on, ref left out, ids passed as one parameter', async () => {
  const s = stubPool(); await runQuery(base(s));
  const w = s.log.find(x => /FROM \(/.test(x.sql)).sql;
  for (const a of ['p', 'dx', 'ob', 'rx', 'pr', 'en', 'al', 'im']) assert.ok(w.includes(` ${a} AS (`) || w.startsWith(`WITH ${a} AS (`), a);
  assert.ok(!/(^|[ ,])ref AS \(/.test(w)); assert.match(w, /AS display/); assert.match(w, /patient_id = ANY\(\$1::text\[\]\)/);
});

test('a query that breaks the rules is refused before any connection is made', async () => {
  for (const [sql, mode, re] of [['DELETE FROM dx', 'v2', /read-only|SELECT/i], ['SELECT onset_date FROM dx', 'v2', /does not use dates/], ['SELECT 1 FROM users', 'v4', /"users" is not allowed/], ['SELECT code FROM dx', 'v1', /text only/], ['SELECT 1', 'v3', /V3 and V5/], ['SELECT $1', 'v4', /\$/]]) {
    const s = stubPool(), e = await fails(runQuery(base(s, { sql, mode })), 400, 'BAD_QUERY'); assert.match(e.message, re); assert.strictEqual(s.connects(), 0);
  }
});

test('row cap: one more row is read, only maxRows shown, and the note says so', async () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({ n: i }));
  const s = stubPool({ rows }), r = await runQuery(base(s, { maxRows: 3 }));
  assert.deepStrictEqual(s.log.find(x => /FROM \(/.test(x.sql)).params[1], 4); assert.strictEqual(r.rowCount, 3); assert.strictEqual(r.truncated, true);
  assert.deepStrictEqual(r.result.sections[0].rows, [[0], [1], [2]]); assert.ok(r.result.notes.some(n => /first 3 rows/.test(n)));
  await fails(runQuery(base(stubPool(), { maxRows: 0 })), 500); await fails(runQuery(base(stubPool(), { maxRows: 5001 })), 500);
});

test('scope and cases: bad or unknown scope, missing patient, bad ids', async () => {
  await fails(runQuery(base(stubPool(), { scope: 'nope' })), 400, 'BAD_REQUEST');
  await fails(runQuery(base(stubPool({ suffixes: ['other'] }))), 404, 'SCOPE_NOT_FOUND');
  const s = stubPool({ have: [] }); await fails(runQuery(base(s)), 404, 'CASES_NOT_FOUND'); assert.strictEqual(s.log[s.log.length - 1].sql, 'ROLLBACK'); assert.deepStrictEqual(s.rel, [null]);
  await fails(runQuery(base(stubPool(), { patientIds: [] })), 400, 'BAD_REQUEST'); await fails(runQuery(base(stubPool(), { patientIds: ['a', 'a'] })), 400, 'BAD_REQUEST');
});

test('timeouts: database cancel and an exhausted budget are 504; a database error gives only its code, never its text', async () => {
  let s = stubPool({ failOn: /FROM \(/ }); await fails(runQuery(base(s)), 504, 'TIMEOUT'); assert.strictEqual(s.log[s.log.length - 1].sql, 'ROLLBACK'); assert.ok(s.rel[0] instanceof Error, 'a timed-out connection is dropped, as in the engine');
  let t = 1000; s = stubPool(); await fails(runQuery(base(s, { timeoutMs: 10, now: () => (t += 20) })), 504, 'TIMEOUT');
  s = stubPool({ failOn: /FROM \(/, failCode: '42703', failMessage: 'column "secret value 998877" does not exist' });
  const e = await fails(runQuery(base(s)), 400, 'QUERY_FAILED'); assert.match(e.message, /database code 42703/); assert.ok(!/998877|secret/.test(e.message));
  s = stubPool({ failOn: /FROM \(/, failCode: '08006', failMessage: 'boom' }); await fails(runQuery(base(s)), 500, 'INTERNAL'); assert.ok(s.rel[0] instanceof Error);
});

test('cells are JSON-safe; duplicate output columns are refused', async () => {
  assert.deepStrictEqual([cell(null), cell(undefined), cell(5), cell(true), cell(10n), cell('x'), cell({ a: 1 }), cell(Buffer.from('a')), cell(new Date(NaN))], [null, null, 5, true, '10', 'x', '{"a":1}', '[binary]', null]);
  assert.strictEqual(cell(new Date(2021, 11, 31)), '2021-12-31'); assert.strictEqual(cell(new Date(Date.UTC(2021, 5, 1, 13, 5, 7))).length >= 10, true);
  assert.strictEqual(cell('y'.repeat(600)).length, 503); assert.ok(cell('y'.repeat(600)).endsWith('...'));
  const s = stubPool({ fields: [{ name: 'a' }, { name: 'a' }], rows: [{ a: 1 }] }); await fails(runQuery(base(s)), 400, 'QUERY_FAILED');
  const ok = await runQuery(base(stubPool({ fields: [{ name: 'd' }, { name: 'j' }], rows: [{ d: new Date(2020, 0, 5), j: { k: 1 } }] }))); assert.deepStrictEqual(ok.result.sections[0].rows, [['2020-01-05', '{"k":1}']]);
});

test('the connection is always released, and a pool without getPool is a programming error', async () => {
  const s = stubPool(); await runQuery(base(s)); assert.deepStrictEqual(s.rel, [null]);
  await fails(runQuery({ ...base(stubPool()), getPool: undefined }), 500, 'INTERNAL');
});

// Real PostgreSQL: TEST_DATABASE_URL must point at a SCRATCH database (it creates and drops fhir_* tables).
const DB = process.env.TEST_DATABASE_URL;
test('on a real database the query sees only the chosen cases, counts match the base tables, and writes cannot get through', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'qrx', bundle: pack.bundle })).status, 200);
    const run = (patientIds, sql, mode = 'v4', o = {}) => runQuery({ getPool: () => pool, scope: 'batch:qrx', patientIds, mode, sql, ...o });
    const all = await run(ids, 'SELECT count(DISTINCT patient_id)::int AS patients FROM p'); assert.deepStrictEqual(all.result.sections[0].rows, [[ids.length]]);
    const one = await run([ids[0]], 'SELECT count(DISTINCT patient_id)::int AS patients FROM p'); assert.deepStrictEqual(one.result.sections[0].rows, [[1]]);
    const base1 = (await pool.query('SELECT count(*)::int AS n FROM fhir_diagnosis_qrx WHERE patient_id = $1', [ids[0]])).rows[0].n;
    const dx = await run([ids[0]], 'SELECT count(*)::int AS n FROM dx'); assert.deepStrictEqual(dx.result.sections[0].rows, [[base1]]);
    const cte = await run([ids[0]], 'WITH a AS (SELECT code FROM dx) SELECT count(*)::int AS n FROM a'); assert.deepStrictEqual(cte.result.sections[0].rows, [[base1]]);
    const dates = await run([ids[0]], 'SELECT min(onset_date) AS first_dx FROM dx'); assert.match(String(dates.result.sections[0].rows[0][0]), /^\d{4}-\d{2}-\d{2}$/);
    const capped = await run(ids, 'SELECT code FROM dx ORDER BY code', 'v2', { maxRows: 2 }); assert.deepStrictEqual([capped.rowCount, capped.truncated], [2, true]);
    await fails(run(ids, 'SELECT count(*) FROM fhir_patient_qrx'), 400, 'BAD_QUERY'); await fails(run(ids, 'SELECT count(*)::int AS n FROM dx; DROP TABLE p'), 400, 'BAD_QUERY');
    await fails(run(ids, 'SELECT nosuchcolumn FROM dx'), 400, 'QUERY_FAILED'); await fails(run(['no-such-patient'], 'SELECT 1 AS n FROM p'), 404, 'CASES_NOT_FOUND');
    assert.strictEqual((await pool.query('SELECT count(*)::int AS n FROM fhir_patient_qrx')).rows[0].n, ids.length);
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
