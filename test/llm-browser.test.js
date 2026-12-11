'use strict';
// TASKS.md A2: the browser LLM client. Storage and fetch are fakes; nothing reaches a network.
const test = require('node:test');
const assert = require('node:assert');
const { create, STORE } = require('../llm-browser');
const mem = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k), m }; };
const KEY = 'sk-test-abcdefgh1234';
const ok = body => async () => ({ ok: true, status: 200, json: async () => body });

test('save, view without the key, keep the key on the same origin, drop it for a new one, clear', () => {
  const storage = mem(), c = create({ storage });
  assert.strictEqual(c.isConfigured(), false);
  c.save({ preset: 'openrouter', model: 'vendor/model', apiKey: KEY });
  assert.strictEqual(c.settings().keyLast4, '1234'); assert.ok(!JSON.stringify(c.settings()).includes(KEY)); assert.strictEqual(c.isConfigured(), true);
  assert.strictEqual(c.save({ model: 'vendor/other' }).hasKey, true);
  const moved = c.save({ preset: 'openai' }); assert.strictEqual(moved.hasKey, false); assert.strictEqual(moved.keyDropped, true);
  c.clear(); assert.strictEqual(storage.m.has(STORE), false);
});

test('endpoint, model and key are checked; http is for localhost only', () => {
  const c = create({ storage: mem() });
  assert.throws(() => c.save({ endpoint: 'http://example.com/v1' }), /https/);
  assert.throws(() => c.save({ endpoint: 'https://u:p@example.com/v1' }), /user name/);
  assert.throws(() => c.save({ model: 'has space' }), /model name/);
  assert.throws(() => c.save({ apiKey: 'short' }), /API key/);
  c.save({ preset: 'ollama', model: 'llama3' }); assert.strictEqual(c.isConfigured(), true);
});

test('chat posts to <endpoint>/chat/completions with the key; Ollama sends none', async () => {
  const calls = [], fetchImpl = async (u, o) => { calls.push([u, o]); return ok({ choices: [{ message: { content: 'OK' } }] })(); };
  const c = create({ storage: mem(), fetchImpl });
  c.save({ model: 'v/m', apiKey: KEY });
  assert.strictEqual((await c.chat([{ role: 'user', content: 'hi' }], { maxTokens: 7 })).text, 'OK');
  assert.strictEqual(calls[0][0], 'https://openrouter.ai/api/v1/chat/completions'); assert.strictEqual(calls[0][1].headers.Authorization, 'Bearer ' + KEY); assert.strictEqual(JSON.parse(calls[0][1].body).max_tokens, 7);
  c.clear(); c.save({ preset: 'ollama', model: 'llama3' }); await c.chat([{ role: 'user', content: 'hi' }]);
  assert.strictEqual(calls[1][1].headers.Authorization, undefined);
});

test('errors are fixed text and never hold the key; test() never throws', async () => {
  for (const fetchImpl of [async () => { throw new Error('boom ' + KEY); }, async () => ({ ok: false, status: 401 }), ok({ error: { message: KEY } }), ok({})]) {
    const c = create({ storage: mem(), fetchImpl }); c.save({ model: 'v/m', apiKey: KEY });
    const r = await c.test(); assert.strictEqual(r.ok, false); assert.ok(r.error && !r.error.includes(KEY));
  }
});

test('works in memory when storage throws', () => {
  const no = () => { throw new Error('blocked'); }, c = create({ storage: { getItem: no, setItem: no, removeItem: no } });
  assert.strictEqual(c.save({ model: 'v/m', apiKey: KEY }).persisted, false); assert.strictEqual(c.isConfigured(), true);
});

test('reasoning models: test() leaves room to answer, a cut-off reply still proves the connection, chat() says why', async () => {
  let sent; const cut = { choices: [{ finish_reason: 'length', message: { content: null } }] };
  const c = create({ storage: mem(), fetchImpl: async (u, o) => { sent = JSON.parse(o.body); return ok(cut)(); } }); c.save({ model: 'v/m', apiKey: KEY });
  assert.strictEqual((await c.test()).ok, true); assert.ok(sent.max_tokens >= 256);
  await assert.rejects(c.chat([{ role: 'user', content: 'hi' }]), /token limit/);
});

test('a reply in text parts is joined', async () => {
  const c = create({ storage: mem(), fetchImpl: ok({ choices: [{ message: { content: [{ type: 'text', text: 'O' }, { type: 'text', text: 'K' }] } }] }) }); c.save({ model: 'v/m', apiKey: KEY });
  assert.strictEqual((await c.chat([{ role: 'user', content: 'hi' }])).text, 'OK');
});

test('ChatGPT, Gemini: OpenAI-style calls to their own hosts; Claude: native Messages API with its own headers and reply shape', async () => {
  const calls = [], fetchImpl = async (u, o) => { calls.push([u, o]); const b = JSON.parse(o.body); return ok(String(u).endsWith('/messages') ? { model: b.model, content: [{ type: 'text', text: 'O' }, { type: 'text', text: 'K' }], usage: { input_tokens: 3, output_tokens: 2 } } : { choices: [{ message: { content: 'OK' } }] })(); };
  const c = create({ storage: mem(), fetchImpl }), msgs = [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'a' }, { role: 'user', content: 'b' }];
  c.save({ preset: 'openai', model: 'gpt-4o-mini', apiKey: KEY }); assert.strictEqual((await c.chat(msgs, { maxTokens: 9 })).text, 'OK');
  assert.strictEqual(calls[0][0], 'https://api.openai.com/v1/chat/completions'); assert.strictEqual(JSON.parse(calls[0][1].body).max_completion_tokens, 9); assert.strictEqual(calls[0][1].headers.Authorization, 'Bearer ' + KEY);
  c.save({ preset: 'gemini', model: 'gemini-2.5-flash', apiKey: KEY }); await c.chat(msgs);
  assert.strictEqual(calls[1][0], 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  c.save({ preset: 'anthropic', model: 'claude-sonnet-4-5', apiKey: KEY }); const r = await c.chat(msgs, { maxTokens: 50 });
  const [url, init] = calls[2], body = JSON.parse(init.body);
  assert.strictEqual(url, 'https://api.anthropic.com/v1/messages'); assert.strictEqual(init.headers['x-api-key'], KEY); assert.strictEqual(init.headers.Authorization, undefined);
  assert.strictEqual(init.headers['anthropic-dangerous-direct-browser-access'], 'true'); assert.strictEqual(body.system, 'be brief'); assert.strictEqual(body.max_tokens, 50);
  assert.deepStrictEqual(body.messages, [{ role: 'user', content: 'a\n\nb' }]); assert.strictEqual(r.text, 'OK'); assert.strictEqual(r.usage.promptTokens, 3);
  assert.strictEqual((await c.test()).ok, true);
});
