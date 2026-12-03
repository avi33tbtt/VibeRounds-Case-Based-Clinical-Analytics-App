'use strict';
// Checks for row F3b4: POST /api/llm/query/run in the real server (consent gate, basket rules, SQL re-checked, read-only pool, audited as llm.query_run).
// Stub pools only: no model, no database.
const test = require('node:test');
const assert = require('node:assert');

const ON = { LLM_CASE_DATA_ENABLED: 'true' }, P = '/api/llm/query/run';
const BODY = { cases: ['batch:demo/pat-77'], mode: 'v2', sql: 'SELECT count(*)::int AS n FROM dx' };

function pools({ patients = ['pat-77'] } = {}) {
  const consent = [], log = [];
  const main = { async query(sql, p) {
    if (/^INSERT INTO llm_consent/.test(sql)) { consent.push([p[0], p[1], p[2]]); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: consent.filter(c => c[0] === p[0] && c[2] === p[1] && c[1] === p[2]).map(() => ({ x: 1 })) };
    throw new Error('unexpected sql on the main pool');
  }, connect: async () => { throw new Error('the owner pool must not run queries'); } };
  const client = { async query(q) {
    log.push(q);
    if (/information_schema/.test(q)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p/.test(q)) return { rows: patients.map(patient_id => ({ patient_id })) };
    if (/FROM \(/.test(q)) return { fields: [{ name: 'n' }], rows: [{ n: 4242 }] };
    return { rows: [] };
  }, release() {} };
  return { main, readonly: { connect: async () => client, query: client.query }, log };
}
async function start(t, env, opts, { consent = true } = {}) {
  const S = require('../server'), db = pools(opts), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool: db.main, readonlyPool: db.readonly, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const call = async (path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'vr_session=real-tok' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  if (consent) await call('/api/llm/consent', { attested: true, version: 'DISC-1' });
  return { call, audit, log: db.log };
}

test('switch off and no consent are 403 and nothing is run', async t => {
  const off = await start(t, {});
  const a = await off.call(P, BODY); assert.strictEqual(a.status, 403); assert.strictEqual(a.json.code, 'LLM_DISABLED');
  const none = await start(t, ON, {}, { consent: false });
  const b = await none.call(P, BODY); assert.strictEqual(b.status, 403); assert.strictEqual(b.json.code, 'LLM_NO_CONSENT');
  assert.deepStrictEqual([...off.log, ...none.log], []);
});

test('a checked query runs read-only, rolls back, and is audited without the result or patient ids', async t => {
  const s = await start(t, ON);
  const r = await s.call(P, BODY); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(r.json.result.sections[0].rows, [[4242]]); assert.strictEqual(r.json.rowCount, 1); assert.strictEqual(r.json.truncated, false);
  assert.ok(s.log.includes('BEGIN READ ONLY')); assert.strictEqual(s.log[s.log.length - 1], 'ROLLBACK');
  await new Promise(x => setTimeout(x, 100));
  const a = s.audit.find(x => x.action === 'llm.query_run'); assert.ok(a, s.audit.map(x => x.action).join());
  assert.match(JSON.stringify(a), /FROM dx/);
  assert.doesNotMatch(JSON.stringify(s.audit), /4242|pat-77|real-tok/);
});

test('the edited SQL is re-checked and a bad basket is 400: the database is not touched', async t => {
  const s = await start(t, ON);
  for (const sql of ['DELETE FROM dx', 'SELECT 1 FROM users', 'SELECT onset_date FROM dx', '']) { const r = await s.call(P, { ...BODY, sql }); assert.strictEqual(r.status, 400, sql); assert.strictEqual(r.json.code, 'BAD_QUERY'); }
  for (const cases of [undefined, [], ['nope'], ['batch:demo/pat-77', 'batch:other/pat-78']]) assert.strictEqual((await s.call(P, { ...BODY, cases })).status, 400, String(cases));
  assert.deepStrictEqual(s.log, []);
});

test('an unknown batch and an unknown patient are 404 and the query is not run', async t => {
  const s = await start(t, ON, { patients: [] });
  const a = await s.call(P, { ...BODY, cases: ['batch:other/pat-77'] }); assert.strictEqual(a.status, 404); assert.strictEqual(a.json.code, 'SCOPE_NOT_FOUND');
  const b = await s.call(P, BODY); assert.strictEqual(b.status, 404); assert.strictEqual(b.json.code, 'CASES_NOT_FOUND');
  assert.ok(!s.log.some(q => /FROM \(/.test(q)));
});
