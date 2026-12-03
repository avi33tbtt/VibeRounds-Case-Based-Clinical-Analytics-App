'use strict';
// Checks for row F4c1: POST /api/llm/case/summary in the real server. The model is the F0 stub and the database a stub pool.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const P = '/api/llm/case/summary';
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
  const preview = async (feature = 'case-summary') => (await call('/api/llm/case/preview', { case: 'batch:demo/pat-77', feature, mode: 'v2' })).json;
  return { call, audit, stub, preview };
}

const FAKE = 'a'.repeat(32);

test('switch off, no consent, bad input and no preview send nothing', async t => {
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' });
  assert.strictEqual((await off.call(P, { previewId: FAKE })).json.code, 'LLM_DISABLED');
  const none = await start(t, ON, { consent: false });
  assert.strictEqual((await none.call(P, { previewId: FAKE })).json.code, 'LLM_NO_CONSENT');
  const s = await start(t);
  assert.strictEqual((await s.call(P, { previewId: 'x' })).status, 400);
  assert.strictEqual((await s.call(P, { previewId: FAKE })).status, 409);
  assert.strictEqual(off.stub.calls.length + none.stub.calls.length + s.stub.calls.length, 0);
});

test('the previewed payload is sent once without any caller text; findings are checked; the audit holds no content', async t => {
  const s = await start(t), p = await s.preview(); s.stub.queue(ANSWER);
  const r = await s.call(P, { previewId: p.previewId, question: 'zebrafish should not travel' }); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual(r.json.findings.map(f => f.verified), [true, false]); assert.strictEqual(r.json.preview.feature, 'case-summary');
  const sent = s.stub.calls[0].messages; assert.strictEqual(sent[1].content, 'Case data (JSON):\n' + JSON.stringify(p.payload)); assert.doesNotMatch(JSON.stringify(sent), /zebrafish/);
  assert.strictEqual((await s.call(P, { previewId: p.previewId })).status, 409); assert.strictEqual(s.stub.calls.length, 1);
  await new Promise(x => setTimeout(x, 100));
  assert.strictEqual(s.audit.filter(a => a.action === 'llm.case_data_sent').length, 1);
  assert.doesNotMatch(JSON.stringify(s.audit), /zebrafish|Sent row|44054006|pat-77|sk-test-key|real-tok/);
});

test('a case-ask preview is refused; an unreadable reply is 502, marked as sent', async t => {
  const s = await start(t), a = await s.preview('case-ask');
  const r = await s.call(P, { previewId: a.previewId }); assert.strictEqual(r.json.code, 'PREVIEW_WRONG_FEATURE'); assert.strictEqual(s.stub.calls.length, 0);
  const b = await s.preview(); s.stub.queue('free text secret');
  const f = await s.call(P, { previewId: b.previewId }); assert.strictEqual(f.status, 502); assert.strictEqual(f.json.sent, true); assert.doesNotMatch(JSON.stringify(f.json), /secret/);
});
