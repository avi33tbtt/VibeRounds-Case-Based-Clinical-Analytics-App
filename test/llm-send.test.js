'use strict';
// Checks for row F2c4: llm-send.js (send exactly the previewed payload, once, then audit). Every model call goes to the F0 stub; no real model, no network.
const test = require('node:test');
const assert = require('node:assert');
const { sendPreview } = require('../llm-send');
const { createPreviewStore } = require('../llm-preview');
const { buildPayload, createClient, LlmError } = require('../llm');
const { sessionHash } = require('../llm-routes');
const { createStub, guardRealLlm } = require('../llm-stub');

const ENV = { LLM_CASE_DATA_ENABLED: 'true' }, CFG = { apiKey: 'sk-secret-123456789', model: 'vendor/model-x' };
const REC = { patient: { id: 'pat-77', caseKey: 'batch:demo/pat-77', gender: 'female', ageYears: 61 }, conditions: [{ code: '44054006', system: 'http://snomed.info/sct', display: 'Type 2 diabetes', date: '2020-05-01' }] };
const reqOf = (tok = 'tok-A', id = 7) => ({ headers: { cookie: 'vr_session=' + tok }, user: { id } });

async function setup(t, { ttlMs } = {}) {
  const restore = guardRealLlm(); t.after(restore);
  const stub = await createStub(); t.after(() => stub.close());
  const store = createPreviewStore({ ttlMs }), events = [], audit = { record: e => events.push(e) }, client = createClient({ fetchImpl: stub.fetch });
  const built = buildPayload({ feature: 'case-summary', mode: 'v2', caseRecord: REC });
  const put = (req = reqOf()) => store.put({ userId: req.user.id, sessionHash: sessionHash(req), cases: 1, built });
  const send = (o = {}) => sendPreview({ client, cfg: CFG, store, audit, req: reqOf(), instructions: 'Summarise this case.', env: ENV, ...o });
  return { stub, store, events, built, put, send };
}
const fails = async (p, status, code) => { try { await p; } catch (e) { assert.ok(e instanceof LlmError, String(e)); assert.strictEqual(e.status, status); if (code) assert.strictEqual(e.code, code); return e; } assert.fail('should have failed'); };

test('sends exactly the previewed JSON with the instructions, and returns the egress record and the preview facts', async t => {
  const { stub, built, put, send } = await setup(t), id = put();
  const r = await send({ previewId: id, maxTokens: 300 });
  assert.strictEqual(stub.calls.length, 1); const m = stub.calls[0].messages;
  assert.deepStrictEqual(m.map(x => x.role), ['system', 'user']); assert.strictEqual(m[0].content, 'Summarise this case.');
  assert.strictEqual(m[1].content, 'Case data (JSON):\n' + JSON.stringify(built.payload)); assert.strictEqual(stub.calls[0].maxTokens, 300);
  assert.match(r.text, /^STUB:/); assert.strictEqual(r.egress.model, 'vendor/model-x'); assert.strictEqual(r.egress.disclaimerVersion, 'DISC-1'); assert.ok(!Number.isNaN(Date.parse(r.egress.sentAt)));
  assert.deepStrictEqual(r.preview, { feature: 'case-summary', mode: 'v2', cases: 1, bytes: built.bytes, payloadHash: built.payloadHash, categories: built.categories });
});

test('audit: one llm.case_data_sent with the facts, and never the payload, instructions, question, key or session', async t => {
  const { events, built, put, send } = await setup(t), id = put();
  await send({ previewId: id, question: 'Is the patient on insulin?' });
  assert.strictEqual(events.length, 1); const e = events[0];
  assert.strictEqual(e.action, 'llm.case_data_sent'); assert.strictEqual(e.category, 'llm'); assert.strictEqual(e.outcome, 'success'); assert.strictEqual(e.req.user.id, 7);
  assert.deepStrictEqual(e.details, { cases: 1, mode: 'v2', model: 'vendor/model-x', feature: 'case-summary', categories: built.categories, bytes: built.bytes, payloadHash: built.payloadHash, disclaimerVersion: 'DISC-1' });
  const text = JSON.stringify({ ...e, req: undefined });
  assert.doesNotMatch(text, /44054006|Type 2 diabetes|CASE-1|Summarise|insulin|sk-secret|tok-A|pat-77/);
});

test('the question goes to the model after the data, and only when given', async t => {
  const { stub, put, send } = await setup(t);
  await send({ previewId: put(), question: 'Is the patient on insulin?' }); await send({ previewId: put() });
  assert.match(stub.calls[0].messages[1].content, /\n\nQuestion: Is the patient on insulin\?$/); assert.doesNotMatch(stub.calls[1].messages[1].content, /Question/);
});

test('a preview is single use: the second send is 409, calls nothing and records nothing', async t => {
  const { stub, events, put, send } = await setup(t), id = put();
  await send({ previewId: id }); const e = await fails(send({ previewId: id }), 409, 'PREVIEW_NOT_FOUND');
  assert.match(e.message, /preview what will be sent first/); assert.strictEqual(stub.calls.length, 1); assert.strictEqual(events.length, 1);
});

test('no preview, an unknown id, another user, another session: 409, nothing sent, nothing recorded, and the owner can still send', async t => {
  const { stub, events, put, send } = await setup(t), id = put();
  for (const previewId of [undefined, null, '', 'f'.repeat(32), 42]) await fails(send({ previewId }), 409, 'PREVIEW_NOT_FOUND');
  await fails(send({ previewId: id, req: reqOf('tok-A', 8) }), 409, 'PREVIEW_NOT_FOUND'); await fails(send({ previewId: id, req: reqOf('tok-B', 7) }), 409, 'PREVIEW_NOT_FOUND');
  await fails(send({ previewId: id, req: { headers: {} } }), 409, 'PREVIEW_NOT_FOUND');
  assert.strictEqual(stub.calls.length, 0); assert.strictEqual(events.length, 0);
  await send({ previewId: id }); assert.strictEqual(stub.calls.length, 1);
});

test('an expired preview is 409 PREVIEW_EXPIRED with a clear message; nothing is sent or recorded', async t => {
  const { stub, events, store, built } = await setup(t, { ttlMs: 1 }), id = store.put({ userId: 7, sessionHash: sessionHash(reqOf()), cases: 1, built });
  await new Promise(r => setTimeout(r, 15));
  const e = await fails(sendPreview({ client: createClient({ fetchImpl: stub.fetch }), cfg: CFG, store, audit: { record: x => events.push(x) }, req: reqOf(), previewId: id, instructions: 'x', env: ENV }), 409, 'PREVIEW_EXPIRED');
  assert.match(e.message, /expired/); assert.strictEqual(stub.calls.length, 0); assert.strictEqual(events.length, 0);
});

test('switch off, no key, no model: refused, nothing sent or recorded, and the preview is NOT used up', async t => {
  const { stub, events, store, put, send } = await setup(t), id = put();
  await fails(send({ previewId: id, env: {} }), 403, 'LLM_DISABLED'); await fails(send({ previewId: id, env: { LLM_CASE_DATA_ENABLED: 'TRUE' } }), 403, 'LLM_DISABLED');
  await fails(send({ previewId: id, cfg: { apiKey: '', model: 'm' } }), 400, 'LLM_NO_KEY'); await fails(send({ previewId: id, cfg: { apiKey: 'k', model: '' } }), 400, 'LLM_NO_MODEL'); await fails(send({ previewId: id, cfg: null }), 400, 'LLM_NO_KEY');
  assert.strictEqual(store.size(), 1); assert.strictEqual(stub.calls.length, 0); assert.strictEqual(events.length, 0);
  await send({ previewId: id }); assert.strictEqual(stub.calls.length, 1);
});

test('bad instructions or question are 400 before the preview is touched', async t => {
  const { stub, events, store, put, send } = await setup(t), id = put();
  for (const o of [{ instructions: '' }, { instructions: '   ' }, { instructions: undefined }, { instructions: 'x'.repeat(4001) }, { question: 5 }, { question: 'x'.repeat(4001) }]) await fails(send({ previewId: id, ...o }), 400, 'LLM_BAD_SEND');
  assert.strictEqual(store.size(), 1); assert.strictEqual(stub.calls.length, 0); assert.strictEqual(events.length, 0);
});

test('the model failing after the request left: the error is passed on, one failure is recorded, the preview is used up', async t => {
  const { stub, events, store, put, send } = await setup(t), id = put(); stub.queue({ status: 500 });
  await fails(send({ previewId: id }), 502, 'LLM_HTTP');
  assert.strictEqual(events.length, 1); assert.strictEqual(events[0].outcome, 'failure'); assert.strictEqual(events[0].action, 'llm.case_data_sent'); assert.strictEqual(store.size(), 0);
  await fails(send({ previewId: id }), 409, 'PREVIEW_NOT_FOUND');
});

test('a network error or a malformed reply is also recorded as sent (the request left), without the payload', async t => {
  const { stub, events, put, send } = await setup(t); stub.queue({ malformed: true });
  await fails(send({ previewId: put() }), 502, 'LLM_BAD_REPLY');
  const down = createClient({ fetchImpl: async () => { throw new Error('connect ECONNREFUSED 10.0.0.1'); } });
  const e = await fails(send({ previewId: put(), client: down }), 502, 'LLM_NETWORK'); assert.doesNotMatch(e.message, /ECONNREFUSED|10\.0\.0\.1/);
  assert.strictEqual(events.length, 2); assert.ok(events.every(x => x.outcome === 'failure')); assert.doesNotMatch(JSON.stringify(events.map(x => x.details)), /44054006|CASE-1/);
});

test('missing client, store or audit is a 500 and nothing is taken', async t => {
  const { store, put, send } = await setup(t), id = put();
  await fails(send({ previewId: id, audit: undefined }), 500, 'LLM_BAD_SEND'); await fails(send({ previewId: id, client: {} }), 500, 'LLM_BAD_SEND'); await fails(send({ previewId: id, store: {} }), 500, 'LLM_BAD_SEND');
  assert.strictEqual(store.size(), 1);
});

test('selftest passes', () => { const { spawnSync } = require('child_process'); const r = spawnSync(process.execPath, [require('path').join(__dirname, '..', 'llm-send.js'), '--selftest'], { encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); });
