'use strict';
// LLM stub (tracker row F0): a local fake of the OpenRouter chat-completions gateway, used by EVERY LLM test. No test may call a real model.
// It speaks the same wire format the cohort app uses (POST <base>/api/v1/chat/completions, `Authorization: Bearer <key>`, body
// { model, messages, max_tokens? }, reply { id, model, choices: [{ message: { role, content }, finish_reason }], usage }), so llm.js (F1a) can be
// pointed at it without any change in how it calls out. Replies are deterministic: the same messages give the same text.
//   const stub = await createStub({ replies?, fail? });   // starts a server on 127.0.0.1 with a free port
//   stub.url            base URL of the fake gateway (use it as the gateway base)
//   stub.fetch          a fetch for llm.js: calls to the real OpenRouter URL go to the stub; ANY other host throws (so a test cannot reach the internet)
//   stub.calls          what the stub received: [{ model, messages, maxTokens, hadKey }]  (the key itself is never kept)
//   stub.queue(x)       the next reply: a text, or { status } to fail with that HTTP status, or { malformed: true } for a non-JSON body, or { delayMs, text }
//   stub.close()
//   options.replies     (messages, model) -> text for calls with nothing queued; default is "STUB:" + 12 hex characters of the SHA-256 of the messages
// guardRealLlm()  -> restore(): while on, globalThis.fetch refuses openrouter.ai, so a test that forgot the stub fails instead of calling out.
// Self-test:  node llm-stub.js --selftest

const http = require('http');
const crypto = require('crypto');
const OR_URL = 'https://openrouter.ai/api/v1/chat/completions';
const PATH = '/api/v1/chat/completions';
const defaultReply = messages => 'STUB:' + crypto.createHash('sha256').update(JSON.stringify(messages)).digest('hex').slice(0, 12);
const words = t => String(t).split(/\s+/).filter(Boolean).length;

async function createStub({ replies = defaultReply } = {}) {
  const calls = [], pending = []; let n = 0;
  const server = http.createServer((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', async () => {
      const send = (status, body, raw) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(raw !== undefined ? raw : JSON.stringify(body)); };
      if (req.method !== 'POST' || req.url !== PATH) return send(404, { error: { message: 'not found' } });
      const auth = String(req.headers.authorization || '');
      if (!/^Bearer \S+/.test(auth)) return send(401, { error: { message: 'no key' } });
      let b; try { b = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { error: { message: 'body is not JSON' } }); }
      if (!b || typeof b.model !== 'string' || !Array.isArray(b.messages) || b.messages.length === 0 || b.messages.some(m => !m || typeof m.role !== 'string' || typeof m.content !== 'string')) return send(400, { error: { message: 'model and messages are required' } });
      calls.push({ model: b.model, messages: b.messages, maxTokens: b.max_tokens, hadKey: true });
      const q = pending.length ? pending.shift() : null, spec = q === null ? {} : typeof q === 'string' ? { text: q } : q;
      if (spec.delayMs) await new Promise(r => setTimeout(r, spec.delayMs));
      if (spec.status) return send(spec.status, { error: { message: 'stub failure ' + spec.status } });
      if (spec.malformed) return send(200, null, 'this is not json');
      const text = spec.text !== undefined ? String(spec.text) : String(replies(b.messages, b.model)), pt = b.messages.reduce((s, m) => s + words(m.content), 0), ct = words(text);
      send(200, { id: 'stub-' + (++n), model: b.model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: pt, completion_tokens: ct, total_tokens: pt + ct } });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  const stubFetch = (u, init) => {
    const s = String(u);
    if (s === OR_URL) return realFetch(url + PATH, init);
    if (s.startsWith(url + '/')) return realFetch(s, init);
    return Promise.reject(new Error('llm stub: refusing to call ' + s.slice(0, 80) + ' (tests may only reach the stub)'));
  };
  return { url, fetch: stubFetch, calls, queue: x => { pending.push(x); }, close: () => new Promise(r => server.close(r)) };
}

function guardRealLlm() {
  const real = globalThis.fetch;
  globalThis.fetch = (u, init) => /openrouter\.ai/i.test(String(u)) ? Promise.reject(new Error('a test tried to call the real OpenRouter; use llm-stub.js')) : real(u, init);
  return () => { globalThis.fetch = real; };
}

module.exports = { createStub, guardRealLlm, defaultReply, OR_URL };

module.exports.selftest = async () => {
  const assert = require('assert'), s = await createStub();
  try {
    const call = body => s.fetch(OR_URL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer k' }, body: JSON.stringify(body) });
    const a = await (await call({ model: 'm/x', messages: [{ role: 'user', content: 'hi' }] })).json(), b = await (await call({ model: 'm/x', messages: [{ role: 'user', content: 'hi' }] })).json();
    assert.strictEqual(a.choices[0].message.content, b.choices[0].message.content); assert.match(a.choices[0].message.content, /^STUB:[0-9a-f]{12}$/); assert.strictEqual(s.calls.length, 2);
    await assert.rejects(s.fetch('https://example.org/x', {}), /refusing/);
    s.queue({ status: 429 }); assert.strictEqual((await call({ model: 'm/x', messages: [{ role: 'user', content: 'hi' }] })).status, 429);
  } finally { await s.close(); }
  console.log('llm-stub selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
