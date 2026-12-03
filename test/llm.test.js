'use strict';
// Checks for row F1a: llm.js settings, master switch and client. Every call to a model goes to the stub (llm-stub.js); none reaches the internet.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../llm');
const { createStub, guardRealLlm, OR_URL } = require('../llm-stub');

const KEY = 'sk-or-v1-SECRETKEY123456';
const CFG = { apiKey: KEY, model: 'vendor/model-x' };
const MSG = [{ role: 'user', content: 'hello' }];
const poolWith = rows => ({ calls: [], async query(sql, params) { this.calls.push({ sql, params }); if (rows instanceof Error) throw rows; return { rows }; } });
async function stub(t, opts) { const s = await createStub(opts); t.after(() => s.close()); return s; }

// ---- settings ----
test('config: saved values win over env, env is the fallback, nothing gives empty values', async () => {
  const env = { OPENROUTER_API_KEY: 'env-key-12345678', OPENROUTER_MODEL: 'env/model' };
  assert.deepStrictEqual(await L.getConfig(poolWith([{ key: 'openrouter_api_key', value: 'saved-key-12345678' }, { key: 'openrouter_model', value: 'saved/model' }]), env), { apiKey: 'saved-key-12345678', keySource: 'saved', model: 'saved/model', modelSource: 'saved' });
  assert.deepStrictEqual(await L.getConfig(poolWith([]), env), { apiKey: 'env-key-12345678', keySource: 'env', model: 'env/model', modelSource: 'env' });
  assert.deepStrictEqual(await L.getConfig(null, {}), { apiKey: '', keySource: 'none', model: '', modelSource: 'none' });
});

test('config: a bad saved value is ignored; a missing table means nothing saved; other errors are raised', async () => {
  const bad = poolWith([{ key: 'openrouter_api_key', value: 'has space' }, { key: 'openrouter_model', value: 'no' }]);
  assert.deepStrictEqual(await L.getConfig(bad, { OPENROUTER_API_KEY: 'env-key-12345678' }), { apiKey: 'env-key-12345678', keySource: 'env', model: '', modelSource: 'none' });
  assert.strictEqual((await L.getConfig(poolWith(Object.assign(new Error('x'), { code: '42P01' })), {})).keySource, 'none');
  await assert.rejects(L.getConfig(poolWith(Object.assign(new Error('boom'), { code: '08006' })), {}), /boom/);
  assert.deepStrictEqual(bad.calls[0].params, [['openrouter_api_key', 'openrouter_model']]);
});

test('publicView never holds the key; the last 4 characters only for keys of 12 or more', () => {
  const v = L.publicView({ apiKey: KEY, keySource: 'saved', model: 'm/x', modelSource: 'env' });
  assert.deepStrictEqual(v, { hasKey: true, keyLast4: KEY.slice(-4), model: 'm/x', keySource: 'saved', modelSource: 'env' }); assert.ok(!JSON.stringify(v).includes(KEY));
  assert.strictEqual(L.publicView({ apiKey: 'short-key-1', keySource: 'env', model: '', modelSource: 'none' }).keyLast4, '');
  assert.deepStrictEqual(L.publicView({ apiKey: '', keySource: 'none', model: '', modelSource: 'none' }).hasKey, false);
});

test('cleanSave accepts a key, a model or both and trims; empty parts keep what is saved', () => {
  assert.deepStrictEqual(L.cleanSave({ apiKey: ` ${KEY} `, model: ' vendor/m:free ' }), { openrouter_api_key: KEY, openrouter_model: 'vendor/m:free' });
  assert.deepStrictEqual(L.cleanSave({ apiKey: '', model: 'vendor/m' }), { openrouter_model: 'vendor/m' }); assert.deepStrictEqual(L.cleanSave({ apiKey: KEY, model: null }), { openrouter_api_key: KEY });
});

test('cleanSave refuses bad input with status 400, and its messages never hold the key', () => {
  const bads = [null, [], 'x', {}, { model: 5 }, { apiKey: 7 }, { model: 'a b' }, { model: 'ab' }, { apiKey: 'short' }, { apiKey: 'has space in it' }, { apiKey: 'x'.repeat(501) }];
  for (const b of bads) assert.throws(() => L.cleanSave(b), e => e.status === 400 && !/SECRET/.test(e.message), JSON.stringify(b));
  assert.throws(() => L.cleanSave({ apiKey: KEY + ' x' }), e => !e.message.includes('SECRETKEY'));
});

test('saveSettings sends parameters only; a missing table says to run Initialize Schema', async () => {
  const p = poolWith([]); await L.saveSettings(p, { openrouter_model: 'v/m' });
  assert.deepStrictEqual(p.calls[0].params, [['openrouter_model'], ['v/m']]); assert.doesNotMatch(p.calls[0].sql, /v\/m/);
  await assert.rejects(L.saveSettings(poolWith(Object.assign(new Error('x'), { code: '42P01' })), { openrouter_model: 'v/m' }), e => e.status === 500 && /Initialize Schema/.test(e.message));
});

// ---- master switch ----
test('case-data master switch is on only for the exact text "true"', () => {
  assert.strictEqual(L.caseDataEnabled({ LLM_CASE_DATA_ENABLED: 'true' }), true);
  for (const v of [undefined, '', 'TRUE', 'True', '1', 'yes', 'false', ' true', 'true ']) assert.strictEqual(L.caseDataEnabled({ LLM_CASE_DATA_ENABLED: v }), false, String(v));
  assert.strictEqual(L.caseDataEnabled({}), false);
});

// ---- client, against the stub ----
test('chat sends the key, model, messages and max_tokens to the gateway and returns text, model and usage', async t => {
  const s = await stub(t), c = L.createClient({ fetchImpl: s.fetch }), r = await c.chat(CFG, MSG, { maxTokens: 20 });
  assert.match(r.text, /^STUB:[0-9a-f]{12}$/); assert.strictEqual(r.model, 'vendor/model-x'); assert.ok(r.usage.promptTokens > 0 && r.usage.completionTokens > 0);
  assert.deepStrictEqual(s.calls, [{ model: 'vendor/model-x', messages: MSG, maxTokens: 20, hadKey: true }]);
});

test('chat without a key or model, or with bad messages, makes no call', async t => {
  const s = await stub(t), c = L.createClient({ fetchImpl: s.fetch });
  const codes = [];
  for (const [cfg, m, o] of [[{ model: 'a/b' }, MSG], [{ apiKey: KEY }, MSG], [CFG, []], [CFG, [{ role: 'root', content: 'x' }]], [CFG, [{ role: 'user', content: 5 }]], [CFG, MSG, { maxTokens: 0 }], [CFG, Array(51).fill(MSG[0])]]) {
    try { await c.chat(cfg, m, o); assert.fail('should refuse'); } catch (e) { assert.ok(e instanceof L.LlmError); codes.push(e.code); }
  }
  assert.deepStrictEqual(codes, ['LLM_NO_KEY', 'LLM_NO_MODEL', 'LLM_BAD_MESSAGES', 'LLM_BAD_MESSAGES', 'LLM_BAD_MESSAGES', 'LLM_BAD_MESSAGES', 'LLM_BAD_MESSAGES']); assert.strictEqual(s.calls.length, 0);
});

test('chat maps gateway failures to safe messages that never hold the key or the reply', async t => {
  const s = await stub(t), c = L.createClient({ fetchImpl: s.fetch }), fail = async q => { s.queue(q); try { await c.chat(CFG, MSG); } catch (e) { return e; } assert.fail('should fail'); };
  assert.match((await fail({ status: 401 })).message, /rejected the API key/); assert.match((await fail({ status: 429 })).message, /Rate limited/); assert.match((await fail({ status: 418 })).message, /returned HTTP 418/);
  const m = await fail({ malformed: true }); assert.strictEqual(m.code, 'LLM_BAD_REPLY'); assert.match(m.message, /not JSON/);
  for (const e of [await fail({ status: 500 }), m]) assert.ok(e instanceof L.LlmError && e.status === 502 && !e.message.includes('SECRETKEY'));
});

test('chat: a reply with no completion, an error object or no text is refused', async t => {
  const c = L.createClient({ fetchImpl: async () => ({ ok: true, json: async () => body }) }); let body;
  for (const [b, re] of [[{ choices: [] }, /no completion/], [{ error: { message: 'x' } }, /reported an error/], [{ choices: [{ message: { content: 5 } }] }, /no completion/], [[], /no completion/]]) { body = b; await assert.rejects(c.chat(CFG, MSG), re); }
  body = { choices: [{ message: { content: 'ok' } }] }; assert.deepStrictEqual(await c.chat(CFG, MSG), { text: 'ok', model: 'vendor/model-x', usage: { promptTokens: null, completionTokens: null } });
});

test('chat: a slow gateway times out with a clear message; a dead gateway is a network error without the address', async t => {
  const s = await stub(t), c = L.createClient({ fetchImpl: s.fetch, timeoutMs: 30 });
  s.queue({ delayMs: 400, text: 'late' }); await assert.rejects(c.chat(CFG, MSG), e => e.code === 'LLM_NETWORK' && /No answer from OpenRouter within 0 seconds/.test(e.message));
  const dead = L.createClient({ fetchImpl: async () => { throw new Error('connect ECONNREFUSED 10.0.0.1 with ' + KEY); } });
  await assert.rejects(dead.chat(CFG, MSG), e => e.code === 'LLM_NETWORK' && /Could not reach OpenRouter/.test(e.message) && !e.message.includes('10.0.0.1') && !e.message.includes('SECRETKEY'));
});

test('test() never throws, never returns reply text or the key, and reports the model', async t => {
  const s = await stub(t, { replies: () => 'SECRET-REPLY' }), c = L.createClient({ fetchImpl: s.fetch });
  const ok = await c.test(CFG); assert.strictEqual(ok.ok, true); assert.strictEqual(ok.model, 'vendor/model-x'); assert.deepStrictEqual(Object.keys(ok).sort(), ['model', 'ms', 'ok']); assert.strictEqual(s.calls[0].maxTokens, 5);
  s.queue({ status: 403 }); const no = await c.test(CFG); assert.strictEqual(no.ok, false); assert.match(no.error, /not allowed to use this model/);
  assert.doesNotMatch(JSON.stringify([ok, no]), /SECRET/); assert.strictEqual((await c.test({ model: 'a/b' })).ok, false); assert.strictEqual((await c.test(undefined)).ok, false);
});

test('the default client uses the global fetch at call time, so the real-LLM guard stops it', async () => {
  const c = L.createClient(), restore = guardRealLlm();
  try { await assert.rejects(c.chat(CFG, MSG), e => e.code === 'LLM_NETWORK'); } finally { restore(); }
  assert.strictEqual(L.OR_URL, OR_URL);
});

test('selftest passes', () => {
  const r = require('node:child_process').spawnSync(process.execPath, [require('node:path').join(__dirname, '..', 'llm.js'), '--selftest'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr); assert.match(r.stdout, /llm selftest ok/);
});
