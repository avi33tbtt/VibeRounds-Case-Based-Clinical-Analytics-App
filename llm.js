'use strict';
// LLM part 1 (tracker row F1a): OpenRouter settings, the test call, the case-data master switch and a client that tests can point at the stub.
// Settings, key and model handling are copied from the cohort app (evidence.js, "LLM (OpenRouter) settings"; commit 1589e5c); this file adds the
// master switch and `createClient`. No routes here (the settings and status routes come with F2a), nothing here reads patient data.
//   getConfig(pool, env)    server only: { apiKey, keySource, model, modelSource }. NEVER send it to the browser or log it.
//   publicView(cfg)         what the browser may see: { hasKey, keyLast4, model, keySource, modelSource }
//   cleanSave(body)         body { apiKey?, model? } -> pairs to store, or an Error with .status 400 (messages never hold the key)
//   saveSettings(pool, pairs)
//   caseDataEnabled(env)    the master switch: true ONLY when LLM_CASE_DATA_ENABLED is exactly "true" (anything else, or unset, is off)
//   createClient({ fetchImpl, url, timeoutMs }) -> { chat(cfg, messages, { maxTokens, timeoutMs }), test(cfg) }
//       fetchImpl defaults to the global fetch (looked up at call time); every LLM test passes `stub.fetch` from llm-stub.js, so no test reaches a real model.
//       chat() -> { text, model, usage }; failures throw LlmError (safe message, no key, no reply text). test() never throws and never returns model text.
// Self-test (no database, no network):  node llm.js --selftest

const OR_URL = 'https://openrouter.ai/api/v1/chat/completions';
const KEY_NAME = 'openrouter_api_key', MODEL_NAME = 'openrouter_model';
const MODEL_RE = /^[A-Za-z0-9._:/-]{3,100}$/;   // openrouter.ai/models slug, e.g. provider/model-name or provider/model:free
const KEY_RE = /^[\x21-\x7e]{8,500}$/;          // printable ASCII, no spaces (it is sent in an Authorization header)
const CHAT_TIMEOUT_MS = 60000, TEST_TIMEOUT_MS = 15000, MAX_MESSAGES = 50;
const HTTP_MSG = {
  401: 'Unauthorized: OpenRouter rejected the API key',
  403: 'Forbidden: the API key is not allowed to use this model',
  402: 'Payment required: the OpenRouter account has no credits for this model',
  404: 'Model not found: check the model slug on openrouter.ai/models',
  408: 'OpenRouter timed out',
  429: 'Rate limited by OpenRouter (free models are limited more strictly): try again in a minute',
};

class LlmError extends Error { constructor(message, code, status) { super(message); this.name = 'LlmError'; this.code = code; this.status = status; } }
const bad = msg => Object.assign(new Error(msg), { status: 400 });
const isPlain = o => o !== null && typeof o === 'object' && !Array.isArray(o) && [Object.prototype, null].includes(Object.getPrototypeOf(o));
const cleanKey = v => (typeof v === 'string' && v.trim().length <= 500 && !/[\u0000-\u001f\s]/.test(v.trim()) ? v.trim() : '');
const cleanModel = v => (typeof v === 'string' && MODEL_RE.test(v.trim()) ? v.trim() : '');

async function savedSettings(pool) {
  if (!pool) return {};
  try {
    const r = await pool.query('SELECT key, value FROM app_settings WHERE key = ANY($1)', [[KEY_NAME, MODEL_NAME]]);
    return Object.fromEntries(r.rows.map(x => [x.key, x.value]));
  } catch (err) { if (err.code === '42P01') return {}; throw err; }   // the table is made by Initialize Schema: missing means nothing saved
}

async function getConfig(pool, env = process.env) {
  const saved = await savedSettings(pool);
  const savedKey = cleanKey(saved[KEY_NAME]), envKey = cleanKey(env.OPENROUTER_API_KEY), savedModel = cleanModel(saved[MODEL_NAME]), envModel = cleanModel(env.OPENROUTER_MODEL);
  return { apiKey: savedKey || envKey, keySource: savedKey ? 'saved' : envKey ? 'env' : 'none', model: savedModel || envModel, modelSource: savedModel ? 'saved' : envModel ? 'env' : 'none' };
}

// The last 4 characters are shown only for keys of 12+ characters, so a short key is never half-revealed.
const publicView = cfg => ({ hasKey: !!cfg.apiKey, keyLast4: cfg.apiKey.length >= 12 ? cfg.apiKey.slice(-4) : '', model: cfg.model, keySource: cfg.keySource, modelSource: cfg.modelSource });

function cleanSave(body) {
  if (!isPlain(body)) throw bad('Request body must be a JSON object');
  const out = {};
  if (body.apiKey !== undefined && body.apiKey !== null && body.apiKey !== '') {
    if (typeof body.apiKey !== 'string') throw bad('apiKey must be text');
    const k = body.apiKey.trim();
    if (k) { if (!KEY_RE.test(k)) throw bad('apiKey must be 8-500 printable characters with no spaces'); out[KEY_NAME] = k; }
  }
  if (body.model !== undefined && body.model !== null && body.model !== '') {
    if (typeof body.model !== 'string') throw bad('model must be text');
    const m = body.model.trim();
    if (m) { if (!MODEL_RE.test(m)) throw bad('model must be 3-100 characters: letters, digits and . _ : / - (for example provider/model-name)'); out[MODEL_NAME] = m; }
  }
  if (!Object.keys(out).length) throw bad('Send a model slug, an API key, or both');
  return out;
}

async function saveSettings(pool, pairs) {
  const keys = Object.keys(pairs);
  try {
    await pool.query(`INSERT INTO app_settings (key, value, updated_at) SELECT k, v, NOW() FROM unnest($1::text[], $2::text[]) AS t(k, v)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [keys, keys.map(k => pairs[k])]);
  } catch (err) {
    if (err.code === '42P01') throw Object.assign(new Error('app_settings table is missing: run Initialize Schema first'), { status: 500 });
    throw err;
  }
}

// The master switch for sending case data. Fail closed: only the exact text "true" turns it on.
const caseDataEnabled = (env = process.env) => env.LLM_CASE_DATA_ENABLED === 'true';

function createClient({ fetchImpl, url = OR_URL, timeoutMs = CHAT_TIMEOUT_MS } = {}) {
  const doFetch = fetchImpl || ((...a) => (typeof globalThis.fetch === 'function' ? globalThis.fetch(...a) : undefined));   // looked up at call time, so a test guard on globalThis.fetch is honoured
  async function chat(cfg, messages, { maxTokens, timeoutMs: tm = timeoutMs } = {}) {
    if (typeof (fetchImpl || globalThis.fetch) !== 'function') throw new LlmError('This Node version has no built-in fetch: use Node 18 or newer', 'LLM_NO_FETCH', 500);
    if (!cfg || !cfg.apiKey) throw new LlmError('No API key saved: save one first', 'LLM_NO_KEY', 400);
    if (!cfg.model) throw new LlmError('No model saved: save one first', 'LLM_NO_MODEL', 400);
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string')) throw new LlmError('messages must be 1 to ' + MAX_MESSAGES + ' items of { role, content }', 'LLM_BAD_MESSAGES', 400);
    if (maxTokens !== undefined && !(Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 8000)) throw new LlmError('maxTokens must be a whole number from 1 to 8000', 'LLM_BAD_MESSAGES', 400);
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), tm);
    try {
      const r = await doFetch(url, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}`, 'X-Title': 'Vibe Rounds Case' },
        body: JSON.stringify({ model: cfg.model, messages, ...(maxTokens ? { max_tokens: maxTokens } : {}) }) });
      if (!r.ok) throw new LlmError(HTTP_MSG[r.status] || `OpenRouter returned HTTP ${r.status}`, 'LLM_HTTP', 502);
      let j = null; try { j = await r.json(); } catch { /* handled below */ }
      if (!j || typeof j !== 'object') throw new LlmError('OpenRouter sent a reply that is not JSON', 'LLM_BAD_REPLY', 502);
      if (j.error) throw new LlmError('OpenRouter reported an error for this model: check the model slug and your account', 'LLM_UPSTREAM', 502);
      const text = Array.isArray(j.choices) && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : undefined;
      if (typeof text !== 'string') throw new LlmError('OpenRouter reply had no completion', 'LLM_BAD_REPLY', 502);
      const u = j.usage && typeof j.usage === 'object' ? j.usage : {};
      return { text, model: typeof j.model === 'string' ? j.model : cfg.model, usage: { promptTokens: Number.isInteger(u.prompt_tokens) ? u.prompt_tokens : null, completionTokens: Number.isInteger(u.completion_tokens) ? u.completion_tokens : null } };
    } catch (err) {
      if (err instanceof LlmError) throw err;
      throw new LlmError(err && err.name === 'AbortError' ? `No answer from OpenRouter within ${Math.round(tm / 1000)} seconds` : 'Could not reach OpenRouter (network error)', 'LLM_NETWORK', 502);   // never err.message: it could hold the URL or key
    } finally { clearTimeout(timer); }
  }

  // -> { ok, ms, model, error? }. Never throws, never includes the key, never returns the model's text.
  async function test(cfg, { timeoutMs: tm = TEST_TIMEOUT_MS } = {}) {
    const t0 = Date.now(), done = (ok, error) => ({ ok, ms: Date.now() - t0, model: cfg && cfg.model, ...(ok ? {} : { error }) });
    try { await chat(cfg, [{ role: 'user', content: 'Reply OK' }], { maxTokens: 5, timeoutMs: tm }); return done(true); } catch (err) { return done(false, err instanceof LlmError ? err.message : 'The test failed'); }
  }
  return { chat, test };
}

module.exports = { getConfig, publicView, cleanSave, saveSettings, caseDataEnabled, createClient, LlmError, OR_URL, HTTP_MSG };

module.exports.selftest = async () => {
  const assert = require('assert'), { createStub } = require('./llm-stub'), stub = await createStub();
  try {
    const c = createClient({ fetchImpl: stub.fetch }), cfg = { apiKey: 'sk-test-12345678', model: 'vendor/model-x' };
    const r = await c.chat(cfg, [{ role: 'user', content: 'hi' }], { maxTokens: 5 }); assert.match(r.text, /^STUB:/); assert.strictEqual(stub.calls[0].maxTokens, 5);
    assert.strictEqual((await c.test(cfg)).ok, true); assert.strictEqual((await c.test({ ...cfg, apiKey: '' })).ok, false);
    assert.strictEqual(caseDataEnabled({ LLM_CASE_DATA_ENABLED: 'true' }), true); assert.strictEqual(caseDataEnabled({ LLM_CASE_DATA_ENABLED: '1' }), false); assert.strictEqual(caseDataEnabled({}), false);
    assert.throws(() => cleanSave({}), /Send a model slug/);
  } finally { await stub.close(); }
  console.log('llm selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
