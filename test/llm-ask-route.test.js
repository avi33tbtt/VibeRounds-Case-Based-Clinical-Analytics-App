'use strict';
// Checks for row F4b1: POST /api/llm/case/ask in the real server. The model is the F0 stub and the database a stub pool.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const P = '/api/llm/case/ask', Q = 'Is there anything about zebrafish?';
const DETAIL = { conditions: [{ code: '44054006', system: 'http://snomed.info/sct', display: 'Type 2 diabetes', date: '2020-05-01', status: 'active', note: 'Narrative text' }], medications: [], labs: [], procedures: [], encounters: [], allergies: [], immunizations: [] };
const ANSWER = JSON.stringify({ findings: [{ text: 'Sent row.', evidence: [{ resource: 'conditions', id: 1 }] }, { text: 'Invented row.', evidence: [{ resource: 'conditions', id: 7 }] }] });

function stubPool() {
  const consent = [];
  return { async query(sql, p) {
    if (/^INSERT INTO llm_consent/.test(sql)) { consent.push([p[0], p[1], p[2]]); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: consent.filter(c => c[0] === p[0] && c[2] === p[1] && c[1] === p[2]).map(() => ({ x: 1 })) };
    if (/FROM app_settings/.test(sql)) return { rows: [] };
    if (/information_schema\.tables/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/FROM "fhir_patient_/.test(sql)) return { rows: [{ batch: 'demo', gender: 'female', age: 61 }] };
    if (/json_agg/.test(sql)) return { rows: [DETAIL] };
    throw new Error('unexpected sql');
  }, connect: async () => { throw new Error('no db'); } };
}
async function start(t, env = ON, { consent = true } = {}) {
  const S = require('../server'), stub = await createStub(), pool = stubPool(), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool, readonlyPool: pool, llmFetch: stub.fetch, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise(r => srv.close(r)); await stub.close(); });
  const call = async (path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'vr_session=real-tok' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  if (consent) await call('/api/llm/consent', { attested: true, version: 'DISC-1' });
  const preview = async (feature = 'case-ask') => (await call('/api/llm/case/preview', { case: 'batch:demo/pat-77', feature, mode: 'v2' })).json;
  return { call, audit, stub, preview };
}
const FAKE = 'a'.repeat(32);

test('switch off and no consent are 403 and the model is not called', async t => {
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' });
  assert.strictEqual((await off.call(P, { previewId: FAKE, question: Q })).json.code, 'LLM_DISABLED');
  const none = await start(t, ON, { consent: false });
  assert.strictEqual((await none.call(P, { previewId: FAKE, question: Q })).json.code, 'LLM_NO_CONSENT');
  assert.strictEqual(off.stub.calls.length + none.stub.calls.length, 0);
});

test('the previewed payload and question are sent once; findings are checked; the audit holds neither', async t => {
  const s = await start(t), p = await s.preview(); s.stub.queue(ANSWER);
  const r = await s.call(P, { previewId: p.previewId, question: Q }); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(r.json.findings.map(f => f.verified), [true, false]); assert.strictEqual(r.json.egress.model, 'stub/model'); assert.strictEqual(r.json.preview.payloadHash, p.payloadHash);
  assert.strictEqual(r.json.text, undefined); assert.strictEqual(r.json.sentJson, undefined);
  assert.ok(s.stub.calls[0].messages[1].content.includes(JSON.stringify(p.payload)) && s.stub.calls[0].messages[1].content.includes(Q));
  const again = await s.call(P, { previewId: p.previewId, question: Q }); assert.strictEqual(again.status, 409); assert.strictEqual(s.stub.calls.length, 1);
  await new Promise(x => setTimeout(x, 100));
  assert.strictEqual(s.audit.filter(a => a.action === 'llm.case_data_sent').length, 1);
  assert.doesNotMatch(JSON.stringify(s.audit), /zebrafish|Sent row|44054006|pat-77|sk-test-key|real-tok/);
});

test('no preview and a case-summary preview are 409 and nothing is sent', async t => {
  const s = await start(t);
  assert.strictEqual((await s.call(P, { previewId: FAKE, question: Q })).status, 409);
  const p = await s.preview('case-summary');
  const r = await s.call(P, { previewId: p.previewId, question: Q }); assert.strictEqual(r.status, 409); assert.strictEqual(r.json.code, 'PREVIEW_WRONG_FEATURE');
  assert.strictEqual(s.stub.calls.length, 0);
});

test('bad input is 400 and does not use up the preview', async t => {
  const s = await start(t), p = await s.preview();
  for (const body of [{ question: Q }, { previewId: 'x', question: Q }, { previewId: p.previewId }, { previewId: p.previewId, question: 'hi' }, { previewId: p.previewId, question: 'y'.repeat(601) }]) assert.strictEqual((await s.call(P, body)).status, 400);
  s.stub.queue(ANSWER); assert.strictEqual((await s.call(P, { previewId: p.previewId, question: Q })).status, 200);
});

test('an unreadable reply or a model failure after sending is 502 without the model text', async t => {
  const s = await start(t);
  const a = await s.preview(); s.stub.queue('free text secret');
  const r = await s.call(P, { previewId: a.previewId, question: Q }); assert.strictEqual(r.status, 502); assert.strictEqual(r.json.sent, true); assert.ok(r.json.egress.sentAt); assert.doesNotMatch(JSON.stringify(r.json), /secret/);
  const b = await s.preview(); s.stub.queue({ status: 500 });
  const f = await s.call(P, { previewId: b.previewId, question: Q }); assert.strictEqual(f.status, 502); assert.doesNotMatch(JSON.stringify(f.json), /sk-test-key/);
});
