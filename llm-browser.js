'use strict';
// Browser LLM client (TASKS.md A2). The endpoint, key and model are kept in THIS browser (localStorage) and calls go browser -> your LLM. Nothing here talks to the app server.
//   LLMBrowser (page) / require('./llm-browser') (tests): create({ storage, fetchImpl, timeoutMs }) -> { settings, save, clear, isConfigured, chat, test }
//   settings()  -> { preset, endpoint, model, hasKey, keyLast4 }   never the key
//   save({ preset, endpoint, model, apiKey })   an empty apiKey keeps the saved key, but ONLY while the endpoint's origin is unchanged (a key is never sent to a new host)
//   chat(messages, { maxTokens }) -> { text, model, usage }   throws LlmBrowserError with a fixed, safe message (no key, no reply text, nothing is logged)
//   test() -> { ok, ms, model, error? }   one tiny prompt, no case data; never throws
(function (root) {
  const STORE = 'vr_llm_settings';
  const PRESETS = Object.freeze({
    openrouter: { label: 'OpenRouter', endpoint: 'https://openrouter.ai/api/v1', needsKey: true, kind: 'openai', modelHint: 'provider/model-name' },
    openai: { label: 'ChatGPT (OpenAI)', endpoint: 'https://api.openai.com/v1', needsKey: true, kind: 'openai', modelHint: 'gpt-4o-mini' },
    anthropic: { label: 'Claude (Anthropic)', endpoint: 'https://api.anthropic.com/v1', needsKey: true, kind: 'anthropic', modelHint: 'claude-sonnet-4-5' },
    gemini: { label: 'Gemini (Google)', endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai', needsKey: true, kind: 'openai', modelHint: 'gemini-2.5-flash' },
    ollama: { label: 'Local Ollama', endpoint: 'http://localhost:11434/v1', needsKey: false, kind: 'openai', modelHint: 'llama3' }
  });
  const TEST_TOKENS = 512;   // reasoning models spend tokens before the first word, so a tiny limit gives an empty reply
  const MODEL_RE = /^[A-Za-z0-9._:/-]{1,100}$/, KEY_RE = /^[\x21-\x7e]{8,500}$/, LOCAL = ['localhost', '127.0.0.1', '[::1]'];
  const HTTP_MSG = { 401: 'Unauthorized: the provider rejected the API key', 402: 'Payment required: the account has no credits for this model', 403: 'Forbidden: the API key is not allowed to use this model (a local server may also be refusing this page\'s origin)', 404: 'Not found: check the endpoint and the model name', 408: 'The endpoint timed out', 429: 'Rate limited: try again in a minute' };
  class LlmBrowserError extends Error { constructor(message, code) { super(message); this.name = 'LlmBrowserError'; this.code = code; } }
  const fail = (m, c) => new LlmBrowserError(m, c || 'LLM_BAD_SETTINGS');

  function cleanEndpoint(v) {
    let u; try { u = new URL(String(v || '').trim()); } catch { throw fail('The endpoint must be a full address, for example https://openrouter.ai/api/v1'); }
    if (u.username || u.password || u.search || u.hash) throw fail('The endpoint must not contain a user name, password, ? or #');
    if (!(u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL.includes(u.hostname)))) throw fail('The endpoint must use https (plain http is allowed for localhost only)');
    return u.origin + u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|messages)$/, '');
  }

  function create({ storage, fetchImpl, timeoutMs = 60000 } = {}) {
    let memory = null;   // used when the browser refuses storage
    const box = () => { try { return storage || root.localStorage || null; } catch { return null; } };
    function read() {
      let s = memory;
      try { const t = box() && box().getItem(STORE); if (t) s = JSON.parse(t); } catch { /* keep memory */ }
      const o = s && typeof s === 'object' ? s : {}, preset = Object.prototype.hasOwnProperty.call(PRESETS, o.preset) ? o.preset : 'openrouter';
      return { preset, endpoint: typeof o.endpoint === 'string' && o.endpoint ? o.endpoint : PRESETS[preset].endpoint, model: typeof o.model === 'string' ? o.model : '', apiKey: typeof o.apiKey === 'string' ? o.apiKey : '' };
    }
    const configured = s => !!(s.model && (s.apiKey || !PRESETS[s.preset].needsKey));
    function settings() { const s = read(); return { preset: s.preset, endpoint: s.endpoint, model: s.model, hasKey: !!s.apiKey, keyLast4: s.apiKey.length >= 12 ? s.apiKey.slice(-4) : '' }; }
    function save(input = {}) {
      const old = read(), preset = input.preset || old.preset;
      if (!Object.prototype.hasOwnProperty.call(PRESETS, preset)) throw fail('Choose one of the presets');
      const endpoint = cleanEndpoint(input.endpoint || (preset === old.preset ? old.endpoint : PRESETS[preset].endpoint));
      const model = String(input.model || '').trim() || old.model;
      if (model && !MODEL_RE.test(model)) throw fail('The model name may use letters, digits and . _ : / - (up to 100)');
      let apiKey = String(input.apiKey || '').trim();
      if (apiKey && !KEY_RE.test(apiKey)) throw fail('The API key must be 8 to 500 printable characters with no spaces');
      let dropped = false;
      if (!apiKey && old.apiKey) { if (new URL(endpoint).origin === new URL(cleanEndpoint(old.endpoint)).origin) apiKey = old.apiKey; else dropped = true; }
      memory = { preset, endpoint, model, apiKey };
      let persisted = true; try { box().setItem(STORE, JSON.stringify(memory)); } catch { persisted = false; }
      return { ...settings(), persisted, keyDropped: dropped };
    }
    function clear() { memory = null; try { box().removeItem(STORE); } catch { /* nothing stored */ } return settings(); }
    async function chat(messages, { maxTokens, timeoutMs: tm = timeoutMs } = {}) {
      if (root.AIGate && typeof root.AIGate.enabled === 'function' && !root.AIGate.enabled()) throw fail('AI features are switched off: turn them on in the Connect tab', 'LLM_OFF');   // master switch, off by default
      const s = read(), endpoint = cleanEndpoint(s.endpoint);
      if (!s.model) throw fail('No model is set: add one on the Connect tab', 'LLM_NO_MODEL');
      if (!s.apiKey && PRESETS[s.preset].needsKey) throw fail('No API key is set: add one on the Connect tab', 'LLM_NO_KEY');
      if (!Array.isArray(messages) || !messages.length || messages.length > 50 || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string')) throw fail('There is nothing valid to send', 'LLM_BAD_MESSAGES');
      const doFetch = fetchImpl || ((...a) => root.fetch(...a)), ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), tm);
      try {
        const anthropic = PRESETS[s.preset].kind === 'anthropic', headers = { 'Content-Type': 'application/json' }; let url, body;
        if (anthropic) {   // Claude uses its own Messages API; this header is Anthropic's opt-in for calls made straight from a browser
          headers['x-api-key'] = s.apiKey; headers['anthropic-version'] = '2023-06-01'; headers['anthropic-dangerous-direct-browser-access'] = 'true';
          const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n'), turns = [];
          for (const m of messages.filter(m => m.role !== 'system')) { const last = turns[turns.length - 1]; if (last && last.role === m.role) last.content += '\n\n' + m.content; else turns.push({ role: m.role, content: m.content }); }
          if (!turns.length || turns[0].role !== 'user') turns.unshift({ role: 'user', content: system ? 'Follow the instructions above.' : 'Hello' });
          url = endpoint + '/messages'; body = { model: s.model, max_tokens: Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : 4096, ...(system ? { system } : {}), messages: turns };
        } else {
          if (s.apiKey) headers.Authorization = 'Bearer ' + s.apiKey;
          const tokenField = s.preset === 'openai' ? 'max_completion_tokens' : 'max_tokens';   // newer ChatGPT models reject max_tokens
          url = endpoint + '/chat/completions'; body = { model: s.model, messages, ...(Number.isInteger(maxTokens) && maxTokens > 0 ? { [tokenField]: maxTokens } : {}) };
        }
        const r = await doFetch(url, { method: 'POST', signal: ctl.signal, headers, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', body: JSON.stringify(body) });
        if (!r.ok) throw fail(HTTP_MSG[r.status] || 'The endpoint returned HTTP ' + Number(r.status), 'LLM_HTTP');
        let j = null; try { j = await r.json(); } catch { /* below */ }
        if (j && j.error) throw fail('The endpoint reported an error: check the model name and your account', 'LLM_UPSTREAM');
        if (anthropic) {
          const parts = j && Array.isArray(j.content) ? j.content.filter(p => p && p.type === 'text' && typeof p.text === 'string') : [], text = parts.map(p => p.text).join('');
          if (!text.trim() && j && j.stop_reason === 'max_tokens') throw fail('The model reached the token limit before writing an answer (common with reasoning models): try another model', 'LLM_CUT_OFF');
          if (!parts.length) throw fail('The reply had no completion', 'LLM_BAD_REPLY');
          const u = j.usage && typeof j.usage === 'object' ? j.usage : {};
          return { text, model: typeof j.model === 'string' ? j.model : s.model, usage: { promptTokens: Number.isInteger(u.input_tokens) ? u.input_tokens : null, completionTokens: Number.isInteger(u.output_tokens) ? u.output_tokens : null } };
        }
        const choice = j && Array.isArray(j.choices) ? j.choices[0] : null;
        let text = choice && choice.message ? choice.message.content : undefined;
        if (Array.isArray(text)) { const parts = text.filter(p => p && p.type === 'text' && typeof p.text === 'string'); text = parts.length ? parts.map(p => p.text).join('') : null; }   // some endpoints answer in parts
        if ((typeof text !== 'string' || !text.trim()) && choice && choice.finish_reason === 'length') throw fail('The model reached the token limit before writing an answer (common with reasoning models): try another model', 'LLM_CUT_OFF');
        if (typeof text !== 'string') throw fail('The reply had no completion', 'LLM_BAD_REPLY');
        const u = j.usage && typeof j.usage === 'object' ? j.usage : {};
        return { text, model: typeof j.model === 'string' ? j.model : s.model, usage: { promptTokens: Number.isInteger(u.prompt_tokens) ? u.prompt_tokens : null, completionTokens: Number.isInteger(u.completion_tokens) ? u.completion_tokens : null } };
      } catch (err) {
        if (err instanceof LlmBrowserError) throw err;
        if (err && err.name === 'AbortError') throw fail('No answer within ' + Math.round(tm / 1000) + ' seconds', 'LLM_NETWORK');
        throw fail('Could not reach the endpoint (network error, or the endpoint does not allow calls from this page)', 'LLM_NETWORK');   // never err.message
      } finally { clearTimeout(timer); }
    }
    async function test() {
      const t0 = Date.now(), model = read().model;
      try { await chat([{ role: 'user', content: 'Reply OK' }], { maxTokens: TEST_TOKENS, timeoutMs: 30000 }); return { ok: true, ms: Date.now() - t0, model }; }
      catch (err) {
        if (err instanceof LlmBrowserError && err.code === 'LLM_CUT_OFF') return { ok: true, ms: Date.now() - t0, model };   // the endpoint, key and model all answered
        return { ok: false, ms: Date.now() - t0, model, error: err instanceof LlmBrowserError ? err.message : 'The test failed' }; }
    }
    return { settings, save, clear, isConfigured: () => configured(read()), chat, test };
  }
  const api = { create, PRESETS, LlmBrowserError, STORE };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LLMBrowser = Object.assign(create(), api);
})(typeof window === 'object' ? window : globalThis);
