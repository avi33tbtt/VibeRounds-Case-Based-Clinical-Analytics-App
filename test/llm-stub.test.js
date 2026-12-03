'use strict';
// Checks for row F0: the local fake OpenRouter gateway (llm-stub.js). It makes no outside call.
const test = require('node:test');
const assert = require('node:assert');
const { createStub, guardRealLlm, defaultReply, OR_URL } = require('../llm-stub');

const MSG = [{ role: 'user', content: 'Summarise this case please' }];
const post = (s, body, headers = { authorization: 'Bearer sk-test-SECRET' }, url = OR_URL) => s.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
async function stub(t, opts) { const s = await createStub(opts); t.after(() => s.close()); return s; }

test('a reply has the OpenRouter shape, the model is echoed and usage adds up', async t => {
  const s = await stub(t), r = await post(s, { model: 'vendor/model-x', messages: MSG, max_tokens: 50 }), j = await r.json();
  assert.strictEqual(r.status, 200); assert.strictEqual(j.model, 'vendor/model-x'); assert.match(j.id, /^stub-\d+$/);
  assert.deepStrictEqual(Object.keys(j.choices[0]).sort(), ['finish_reason', 'index', 'message']); assert.strictEqual(j.choices[0].message.role, 'assistant');
  assert.strictEqual(j.usage.total_tokens, j.usage.prompt_tokens + j.usage.completion_tokens); assert.ok(j.usage.prompt_tokens > 0);
});

test('replies are deterministic: same messages, same text; different messages, different text', async t => {
  const s = await stub(t), get = async m => (await (await post(s, { model: 'm/x', messages: m })).json()).choices[0].message.content;
  const a = await get(MSG), b = await get(MSG), c = await get([{ role: 'user', content: 'something else' }]);
  assert.strictEqual(a, b); assert.notStrictEqual(a, c); assert.strictEqual(a, defaultReply(MSG)); assert.match(a, /^STUB:[0-9a-f]{12}$/);
});

test('the stub records model, messages and max_tokens, and never keeps the key', async t => {
  const s = await stub(t); await post(s, { model: 'm/x', messages: MSG, max_tokens: 7 });
  assert.deepStrictEqual(s.calls, [{ model: 'm/x', messages: MSG, maxTokens: 7, hadKey: true }]); assert.doesNotMatch(JSON.stringify(s.calls), /SECRET/);
});

test('a custom replies function gets the messages and the model', async t => {
  const seen = [], s = await stub(t, { replies: (m, model) => { seen.push([m, model]); return 'custom ' + model; } });
  assert.strictEqual((await (await post(s, { model: 'a/b', messages: MSG })).json()).choices[0].message.content, 'custom a/b'); assert.deepStrictEqual(seen, [[MSG, 'a/b']]);
});

test('queued replies come out in order, then the default returns: text, failure status, malformed body, delay', async t => {
  const s = await stub(t); s.queue('first'); s.queue({ status: 429 }); s.queue({ malformed: true }); s.queue({ delayMs: 40, text: 'slow' });
  const body = { model: 'm/x', messages: MSG }, t0 = Date.now();
  assert.strictEqual((await (await post(s, body)).json()).choices[0].message.content, 'first');
  assert.strictEqual((await post(s, body)).status, 429);
  const m = await post(s, body); assert.strictEqual(m.status, 200); await assert.rejects(m.json());
  assert.strictEqual((await (await post(s, body)).json()).choices[0].message.content, 'slow'); assert.ok(Date.now() - t0 >= 35);
  assert.match((await (await post(s, body)).json()).choices[0].message.content, /^STUB:/);
});

test('the fake gateway checks what a real one checks: key, JSON, model, messages, path', async t => {
  const s = await stub(t), ok = { model: 'm/x', messages: MSG };
  assert.strictEqual((await post(s, ok, {})).status, 401);
  assert.strictEqual((await s.fetch(OR_URL, { method: 'POST', headers: { authorization: 'Bearer k' }, body: '{nope' })).status, 400);
  for (const bad of [{ messages: MSG }, { model: 'm/x' }, { model: 'm/x', messages: [] }, { model: 'm/x', messages: [{ role: 'user' }] }, { model: 5, messages: MSG }]) assert.strictEqual((await post(s, bad)).status, 400, JSON.stringify(bad));
  assert.strictEqual((await post(s, ok, undefined, s.url + '/other')).status, 404); assert.strictEqual(s.calls.length, 0);
});

test('stub.fetch refuses every host except the real OpenRouter URL (sent to the stub) and the stub itself', async t => {
  const s = await stub(t);
  for (const u of ['https://example.org/x', 'http://127.0.0.1:9/api/v1/chat/completions', 'https://openrouter.ai/api/v1/models']) await assert.rejects(s.fetch(u, {}), /refusing/, u);
  assert.strictEqual((await post(s, { model: 'm/x', messages: MSG })).status, 200); assert.strictEqual(s.calls.length, 1);
});

test('guardRealLlm blocks openrouter.ai while on and restores fetch afterwards', async t => {
  const s = await stub(t), before = globalThis.fetch, restore = guardRealLlm();
  try {
    await assert.rejects(globalThis.fetch(OR_URL, {}), /real OpenRouter/); await assert.rejects(globalThis.fetch('https://OpenRouter.ai/x'), /real OpenRouter/);
    assert.strictEqual((await globalThis.fetch(s.url + '/nothing')).status, 404);
  } finally { restore(); }
  assert.strictEqual(globalThis.fetch, before);
});

test('selftest passes', () => {
  const r = require('node:child_process').spawnSync(process.execPath, [require('node:path').join(__dirname, '..', 'llm-stub.js'), '--selftest'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr); assert.match(r.stdout, /llm-stub selftest ok/);
});
