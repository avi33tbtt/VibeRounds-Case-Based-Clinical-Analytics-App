'use strict';
// Checks for row F5a: result preview and POST /api/llm/insights in the real server. The model is the F0 stub and the database a stub pool.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const CHECK = '/api/llm/case/check', P = '/api/llm/insights', PRE = '/api/llm/case/preview';
const DETAIL = { conditions: [], medications: [], labs: [], procedures: [], encounters: [], allergies: [], immunizations: [] };
const table = rows => ({ id: 't', title: 'Problems', kind: 'table', cols: ['patient_id', 'code'], rows });
const RESULT = (sections = [table([['pat-77', '44054006']])]) => ({ provider: 'case-query', runId: 'run-1', mode: 'v2', scope: { cases: ['pat-77', 'pat-78'], asOf: null }, sections, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
const ANSWER = JSON.stringify({ findings: [{ text: 'Sent row.', evidence: [{ resource: 'section1', id: 1 }] }, { text: 'Invented row.', evidence: [{ resource: 'section1', id: 250 }] }] });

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

test('switch off, no consent and bad results prepare and send nothing', async t => {
  const body = { feature: 'insights', mode: 'v2', result: RESULT() };
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' });
  assert.strictEqual((await off.call(P, { previewId: FAKE })).json.code, 'LLM_DISABLED');
  const none = await start(t, ON, { consent: false });
  assert.strictEqual((await none.call(PRE, body)).json.code, 'LLM_NO_CONSENT');
  const s = await start(t);
  assert.strictEqual((await s.call(PRE, { ...body, result: undefined })).status, 400);
  assert.strictEqual((await s.call(PRE, { ...body, mode: 'v4' })).status, 400);
  assert.strictEqual((await s.call(PRE, { ...body, result: RESULT([table([[{ id: 'pat-77' }, 'x']])]) })).status, 400);
  assert.strictEqual((await s.call(PRE, { ...body, result: RESULT([]) })).json.code, 'NOTHING_TO_SEND');
  assert.strictEqual((await s.call(P, { previewId: FAKE })).status, 409);
  assert.strictEqual(off.stub.calls.length + none.stub.calls.length + s.stub.calls.length, 0);
});

test('a result is previewed with aliases and capped rows, sent once, checked and audited without content', async t => {
  const s = await start(t), rows = Array.from({ length: 250 }, (_, i) => [i % 2 ? 'pat-78' : 'pat-77', 'code-x']);
  const p = (await s.call(PRE, { feature: 'insights', mode: 'v2', result: RESULT([table(rows)]) })).json;
  assert.strictEqual(p.cases, 2); assert.strictEqual(p.payload.sections[0].rows.length, 200); assert.doesNotMatch(JSON.stringify(p.payload), /pat-7/);
  const g = await s.call(P, { previewId: p.previewId, question: 'zebrafish' }); assert.strictEqual(g.status, 200, JSON.stringify(g.json));
  assert.strictEqual(g.json.messages[1].content, 'Case data (JSON):\n' + JSON.stringify(p.payload));
  const r = await s.call(CHECK, { ticket: g.json.ticket, reply: ANSWER });
  assert.deepStrictEqual(r.json.findings.map(f => f.verified), [true, false]);
  assert.strictEqual((await s.call(P, { previewId: p.previewId })).status, 409); assert.strictEqual(s.stub.calls.length, 0);
  await new Promise(x => setTimeout(x, 100));
  const sends = s.audit.filter(a => a.action === 'llm.case_data_sent'); assert.strictEqual(sends.length, 1);
  assert.doesNotMatch(JSON.stringify(s.audit), /zebrafish|Sent row|code-x|pat-7|real-tok/);
});

test('a case preview cannot be sent as insights', async t => {
  const s = await start(t), p = await s.preview();
  assert.strictEqual((await s.call(P, { previewId: p.previewId })).json.code, 'PREVIEW_WRONG_FEATURE'); assert.strictEqual(s.stub.calls.length, 0);
});
