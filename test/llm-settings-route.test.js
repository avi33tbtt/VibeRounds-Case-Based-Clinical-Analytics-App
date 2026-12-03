'use strict';
// Checks for row F8a: AI settings and test routes in the real server. The model is the F0 stub and the database a stub pool. Roles: permissions.test.js.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const KEY = 'sk-or-secret-value-9876';
async function start(t, env = {}) {
  const S = require('../server'), stub = await createStub(), saved = new Map(), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const pool = { async query(sql, p) {
    if (/^INSERT INTO app_settings/.test(sql)) { p[0].forEach((k, i) => saved.set(k, p[1][i])); return { rows: [] }; }
    if (/FROM app_settings/.test(sql)) return { rows: [...saved].map(([key, value]) => ({ key, value })) };
    throw new Error('unexpected sql');
  }, connect: async () => { throw new Error('no db'); } };
  const app = S.createApp({ pool, readonlyPool: pool, llmFetch: stub.fetch, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise(r => srv.close(r)); await stub.close(); });
  const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); const text = await r.text(); return { status: r.status, text, json: JSON.parse(text) }; };
  return { call, stub, saved, audit };
}

test('a saved key and model win over .env; the key is never returned or audited', async t => {
  const s = await start(t, { OPENROUTER_API_KEY: 'sk-env-key-1234567', OPENROUTER_MODEL: 'env/model' });
  assert.strictEqual((await s.call('GET', '/api/llm/settings')).json.keySource, 'env');
  const r = await s.call('POST', '/api/llm/settings', { apiKey: KEY, model: 'saved/model' });
  assert.strictEqual(r.status, 200, r.text); assert.deepStrictEqual([r.json.keySource, r.json.keyLast4, r.json.model], ['saved', '9876', 'saved/model']);
  assert.doesNotMatch(r.text + (await s.call('GET', '/api/llm/settings')).text, /secret-value|sk-env-key/);
  await new Promise(x => setTimeout(x, 100));
  assert.ok(s.audit.some(a => a.action === 'settings.llm_update')); assert.doesNotMatch(JSON.stringify(s.audit), /secret-value/);
});

test('bad input saves nothing', async t => {
  const s = await start(t);
  for (const body of [{}, { apiKey: 'has space in it' }, { model: 'x' }, { apiKey: 5 }]) assert.strictEqual((await s.call('POST', '/api/llm/settings', body)).status, 400, JSON.stringify(body));
  assert.strictEqual(s.saved.size, 0);
});

test('the test call needs a key, sends no case data and never returns the model text', async t => {
  const s = await start(t);
  const none = await s.call('POST', '/api/llm/test', {}); assert.strictEqual(none.json.ok, false); assert.strictEqual(s.stub.calls.length, 0);
  await s.call('POST', '/api/llm/settings', { apiKey: KEY, model: 'saved/model' }); s.stub.queue('model words');
  const ok = await s.call('POST', '/api/llm/test', { text: 'zebrafish' }); assert.strictEqual(ok.json.ok, true, ok.text);
  assert.deepStrictEqual(s.stub.calls[0].messages, [{ role: 'user', content: 'Reply OK' }]); assert.doesNotMatch(ok.text, /model words|secret-value/);
});
