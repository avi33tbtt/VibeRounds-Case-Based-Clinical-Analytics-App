'use strict';
// Checks for row F4b1: POST /api/llm/case/ask in the real server. No model is called (TASKS.md A4a): the stub only proves it. The database is a stub pool.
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

const CHECK = '/api/llm/case/check';

test('switch off, no consent, bad input and no preview release nothing', async t => {
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' });
  assert.strictEqual((await off.call(P, { previewId: FAKE, question: Q })).json.code, 'LLM_DISABLED');
  assert.strictEqual((await off.call(CHECK, { ticket: FAKE, reply: ANSWER })).json.code, 'LLM_DISABLED');
  const none = await start(t, ON, { consent: false });
  assert.strictEqual((await none.call(P, { previewId: FAKE, question: Q })).json.code, 'LLM_NO_CONSENT');
  const s = await start(t);
  assert.strictEqual((await s.call(P, { previewId: 'x', question: Q })).status, 400);
  const p = await s.preview(); for (const body of [{ previewId: p.previewId }, { previewId: p.previewId, question: 'hi' }, { previewId: p.previewId, question: 'y'.repeat(601) }]) assert.strictEqual((await s.call(P, body)).status, 400);
  assert.strictEqual((await s.call(P, { previewId: p.previewId, question: Q })).status, 200);
  assert.strictEqual((await s.call(P, { previewId: FAKE, question: Q })).status, 409);
  const w = await s.preview('case-summary'); assert.strictEqual((await s.call(P, { previewId: w.previewId, question: Q })).json.code, 'PREVIEW_WRONG_FEATURE');
});

test('the messages hold exactly the preview, once; the reply is checked; no key is needed and the audit holds no content', async t => {
  const s = await start(t, { LLM_CASE_DATA_ENABLED: 'true' }), p = await s.preview();
  const r = await s.call(P, { previewId: p.previewId, question: Q, model: 'vendor/m' }); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.messages[1].content, 'Case data (JSON):\n' + JSON.stringify(p.payload) + '\n\nQuestion: ' + Q);
  assert.strictEqual(r.json.egress.model, 'vendor/m'); assert.strictEqual(r.json.preview.payloadHash, p.payloadHash); assert.strictEqual(r.json.refs, undefined);
  assert.strictEqual((await s.call(P, { previewId: p.previewId, question: Q })).status, 409);
  const bad = await s.call(CHECK, { ticket: r.json.ticket, reply: 'free text secret' }); assert.strictEqual(bad.status, 422); assert.doesNotMatch(JSON.stringify(bad.json), /secret/);
  const c = await s.call(CHECK, { ticket: r.json.ticket, reply: ANSWER }); assert.deepStrictEqual(c.json.findings.map(f => f.verified), [true, false]);
  assert.strictEqual((await s.call(CHECK, { ticket: r.json.ticket, reply: ANSWER })).status, 409);
  assert.strictEqual(s.stub.calls.length, 0);
  await new Promise(x => setTimeout(x, 100));
  assert.strictEqual(s.audit.filter(a => a.action === 'llm.case_data_sent').length, 1);
  assert.doesNotMatch(JSON.stringify(s.audit), /zebrafish|Sent row|44054006|pat-77|real-tok/);
});
