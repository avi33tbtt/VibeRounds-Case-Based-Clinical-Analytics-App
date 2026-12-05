'use strict';
// Checks for row F7a2: POST /api/llm/templates/recommend in the real server (consent gate, query tier only, catalog with the caller's saved templates,
// audited as llm.template_recommend without the concepts). The model is the F0 stub and the database a stub pool.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const CHECK = '/api/llm/templates/check', P = '/api/llm/templates/recommend', BODY = { concepts: ['zebrafish disease', 'hypertension'], mode: 'v2' };
const MINE = { ...require('../templates/generic.json'), key: 'mine', title: 'My saved template', status: 'user' };
const rec = (...keys) => JSON.stringify({ recommendations: keys.map(key => ({ key, reason: 'Fits.' })) });

function stubPool({ savedFails = false } = {}) {
  const p = { consent: [], other: [], async query(sql, params) {
    if (/^INSERT INTO llm_consent/.test(sql)) { p.consent.push({ user: params[0], version: params[1], hash: params[2] }); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: p.consent.filter(c => c.user === params[0] && c.hash === params[1] && c.version === params[2]).map(() => ({ x: 1 })) };
    if (/FROM app_settings/.test(sql)) return { rows: [] };
    if (/FROM case_templates/.test(sql)) { p.other.push('case_templates'); if (savedFails) throw new Error('no table'); return { rows: [{ body: MINE }] }; }
    p.other.push(sql); throw new Error('unexpected sql');
  }, connect: async () => { throw new Error('no db'); } };
  return p;
}
async function start(t, env, { consent = true, savedFails = false } = {}) {
  const S = require('../server'), stub = await createStub(), pool = stubPool({ savedFails }), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool, readonlyPool: pool, llmFetch: stub.fetch, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise(r => srv.close(r)); await stub.close(); });
  const call = async (path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'vr_session=real-tok' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  if (consent) await call('/api/llm/consent', { attested: true, version: 'DISC-1' });
  return { call, audit, stub, pool };
}

test('switch off and no consent are 403 and the model is not called', async t => {
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' }), none = await start(t, ON, { consent: false });
  assert.strictEqual((await off.call(P, BODY)).json.code, 'LLM_DISABLED'); assert.strictEqual((await none.call(P, BODY)).json.code, 'LLM_NO_CONSENT');
  assert.strictEqual(off.stub.calls.length + none.stub.calls.length, 0);
});

test('a recommendation lists only known templates, including the saved one, marked ai; the messages hold concepts and templates only', async t => {
  const s = await start(t, { LLM_CASE_DATA_ENABLED: 'true' }), g = await s.call(P, BODY); assert.strictEqual(g.status, 200, JSON.stringify(g.json));
  const sent = JSON.stringify(g.json.messages); assert.match(sent, /zebrafish disease/); assert.match(sent, /key=user:mine/); assert.ok(!/patient|pat-|narrative/i.test(sent));
  const r = await s.call(CHECK, { ticket: g.json.ticket, reply: rec('diabetes', 'user:mine', 'bogus'), model: 'v/m' });
  assert.deepStrictEqual(r.json.recommendations.map(x => x.key), ['diabetes', 'user:mine']); assert.ok(r.json.recommendations.every(x => x.source === 'ai')); assert.strictEqual(r.json.notes.length, 1);
  assert.deepStrictEqual([r.json.source, r.json.mode, r.json.model], ['ai', 'v2', 'v/m']); assert.strictEqual(s.stub.calls.length, 0);
  assert.strictEqual((await s.call(CHECK, { ticket: g.json.ticket, reply: rec('diabetes') })).status, 409);
  assert.ok(s.pool.other.every(x => x === 'case_templates'));
});

test('the call is audited as llm.template_recommend with a count and a hash, not the concepts', async t => {
  const s = await start(t, ON); await s.call(P, BODY); await new Promise(x => setTimeout(x, 100));
  const e = s.audit.filter(x => x.action === 'llm.template_recommend'); assert.strictEqual(e.length, 1);
  const text = JSON.stringify(e); assert.ok(!/zebrafish|hypertension/.test(text)); assert.match(text, /concepts_sha256/); assert.match(text, /"concepts":2/);
});

test('bad input is 400, an unreadable reply is 422, and unreadable saved templates still leave the starters', async t => {
  const s = await start(t, ON);
  for (const body of [{ concepts: [], mode: 'v2' }, { concepts: ['a b'], mode: 'v3' }, { concepts: 'diabetes', mode: 'v2' }, { concepts: ['MRN 12345678'], mode: 'v2' }]) assert.strictEqual((await s.call(P, body)).status, 400, JSON.stringify(body));
  assert.strictEqual((await s.call(P, [1])).status, 400);
  const g = await s.call(P, BODY), r = await s.call(CHECK, { ticket: g.json.ticket, reply: 'free text' }); assert.strictEqual(r.status, 422); assert.doesNotMatch(JSON.stringify(r.json), /free text/);
  const f = await start(t, ON, { savedFails: true }), ok = await f.call(P, BODY);
  assert.strictEqual(ok.status, 200); assert.ok(!/user:mine/.test(JSON.stringify(ok.json.messages)));
});
