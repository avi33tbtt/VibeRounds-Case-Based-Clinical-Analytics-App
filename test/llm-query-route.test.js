'use strict';
// Checks for row F3b3: POST /api/llm/query/plan in the real server (consent gate, query tier only, audited as llm.query_request).
// The model is the F0 stub and the database a stub pool: no real model, no database.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const P = '/api/llm/query/plan', BODY = { question: 'How many diagnoses mention zebrafish?', mode: 'v1' };
const GOOD = JSON.stringify({ title: 'Count', explanation: 'Counts matches.', sql: "SELECT count(*)::int AS n FROM dx WHERE display ILIKE '%zebrafish%'" });
const BAD = JSON.stringify({ title: 'Codes', explanation: 'x', sql: 'SELECT code FROM dx' });

function stubPool() {
  const p = { consent: [], other: [], async query(sql, params) {
    if (/^INSERT INTO llm_consent/.test(sql)) { p.consent.push({ user: params[0], version: params[1], hash: params[2] }); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: p.consent.filter(c => c.user === params[0] && c.hash === params[1] && c.version === params[2]).map(() => ({ x: 1 })) };
    if (/FROM app_settings/.test(sql)) return { rows: [] };
    p.other.push(sql); throw new Error('unexpected sql');
  }, connect: async () => { throw new Error('no db'); } };
  return p;
}
async function start(t, env, { consent = true } = {}) {
  const S = require('../server'), stub = await createStub(), pool = stubPool(), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool, readonlyPool: pool, llmFetch: stub.fetch, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise(r => srv.close(r)); await stub.close(); });
  const call = async (path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'vr_session=real-tok' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  if (consent) await call('/api/llm/consent', { attested: true, version: 'DISC-1' });
  return { call, audit, stub, pool };
}

test('switch off and no consent are 403 and the model is not called', async t => {
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' });
  const a = await off.call(P, BODY); assert.strictEqual(a.status, 403); assert.strictEqual(a.json.code, 'LLM_DISABLED');
  const none = await start(t, ON, { consent: false });
  const b = await none.call(P, BODY); assert.strictEqual(b.status, 403); assert.strictEqual(b.json.code, 'LLM_NO_CONSENT');
  assert.strictEqual(off.stub.calls.length + none.stub.calls.length, 0);
});

test('a good question returns the checked SQL, reads no patient data and is audited without the question or SQL', async t => {
  const s = await start(t, ON); s.stub.queue(GOOD);
  const r = await s.call(P, BODY); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.sql, /^SELECT count/); assert.strictEqual(r.json.repaired, false); assert.strictEqual(r.json.mode, 'v1');
  assert.strictEqual(s.stub.calls.length, 1); assert.deepStrictEqual(s.pool.other, []);
  await new Promise(x => setTimeout(x, 100));
  assert.ok(s.audit.some(a => a.action === 'llm.query_request'), s.audit.map(a => a.action).join());
  assert.doesNotMatch(JSON.stringify(s.audit), /zebrafish|SELECT count|sk-test-key|real-tok/);
});

test('one repair; a second refusal is 422 with the reason and no SQL', async t => {
  const s = await start(t, ON); s.stub.queue(BAD); s.stub.queue(GOOD);
  const a = await s.call(P, BODY); assert.strictEqual(a.status, 200); assert.strictEqual(a.json.repaired, true);
  s.stub.queue(BAD); s.stub.queue(BAD);
  const b = await s.call(P, BODY); assert.strictEqual(b.status, 422); assert.strictEqual(b.json.code, 'LLM_QUERY_REFUSED');
  assert.strictEqual(b.json.sql, undefined); assert.strictEqual(b.json.reply, undefined); assert.strictEqual(s.stub.calls.length, 4);
});

test('bad input is 400 before any call; no key is 400; a model failure is 502 without the key', async t => {
  const s = await start(t, ON);
  for (const body of [{ mode: 'v1' }, { question: BODY.question, mode: 'v3' }, { ...BODY, mode: 'v4', asOf: '2026-13-40' }, []]) assert.strictEqual((await s.call(P, body)).status, 400, JSON.stringify(body));
  assert.strictEqual(s.stub.calls.length, 0);
  s.stub.queue({ status: 500 });
  const f = await s.call(P, BODY); assert.strictEqual(f.status, 502); assert.doesNotMatch(JSON.stringify(f.json), /sk-test-key/);
  const nokey = await start(t, { LLM_CASE_DATA_ENABLED: 'true' });
  const n = await nokey.call(P, BODY); assert.strictEqual(n.status, 400); assert.strictEqual(n.json.code, 'LLM_NO_KEY'); assert.strictEqual(nokey.stub.calls.length, 0);
});
