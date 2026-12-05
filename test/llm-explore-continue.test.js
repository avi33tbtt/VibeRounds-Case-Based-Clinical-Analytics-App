'use strict';
// Checks for row F6a4: one explorer round sent in the real server. No model is called (TASKS.md A4): the stub only proves it; replies are posted back by the test. The F0 stub and the database a stub pool.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const CHECK = '/api/llm/explore/check', START = '/api/llm/explore/start', GO = '/api/llm/explore/continue', PRE = '/api/llm/case/preview';
const DETAIL = { conditions: [], medications: [], labs: [], procedures: [], encounters: [], allergies: [], immunizations: [] };
const table = rows => ({ id: 't', title: 'Problems', kind: 'table', cols: ['patient_id', 'code'], rows });
const RESULT = (sections = [table([['pat-77', '44054006']])]) => ({ provider: 'case-query', runId: 'run-1', mode: 'v2', scope: { cases: ['pat-77', 'pat-78'], asOf: null }, sections, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });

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

const reply = next => JSON.stringify({ findings: [{ text: 'Sent row.', evidence: [{ resource: 'section1', id: 1 }] }], next });
const SQL = 'SELECT code FROM dx ORDER BY code';
async function open(t, rounds = 3) {
  const s = await start(t), id = (await s.call(START, { mode: 'v2', rounds })).json.session.id;
  const preview = async (exploreId = id) => (await s.call(PRE, { feature: 'explorer', exploreId, mode: 'v2', result: RESULT() })).json.previewId;
  return { ...s, id, preview, go: (previewId, exploreId = id) => s.call(GO, { exploreId, previewId }), check: body => s.call(CHECK, { exploreId: id, ...body }) };
}

test('only the preview of this exploration is released', async t => {
  const s = await open(t), other = (await s.call(START, { mode: 'v2', rounds: 2 })).json.session.id;
  assert.strictEqual((await s.go(FAKE)).status, 409);
  assert.strictEqual((await s.go(await s.preview(other))).status, 409);
  assert.strictEqual((await s.go(await s.preview(), FAKE)).status, 404);
  assert.strictEqual(s.stub.calls.length, 0);
});

test('a round releases the preview once; an analytic step is not repeated; an SQL step pauses and nothing is run', async t => {
  const s = await open(t), first = await s.preview();
  const a = await s.go(first); assert.strictEqual(a.status, 200, JSON.stringify(a.json)); assert.strictEqual(a.json.session.busy, true); assert.strictEqual(a.json.messages.length, 2);
  assert.strictEqual((await s.go(first)).status, 409);
  const ac = await s.check({ ticket: a.json.ticket, reply: reply({ kind: 'analytic', id: 'problem-list' }) });
  assert.deepStrictEqual([ac.json.round, ac.json.step, ac.json.session.state, ac.json.counts.verified], [1, 'analytic', 'ready', 1]);
  assert.strictEqual((await s.check({ ticket: a.json.ticket, reply: reply(null) })).status, 409);
  const b = await s.go(await s.preview()); assert.doesNotMatch(b.json.messages[0].content, /problem-list =/);
  const bc = await s.check({ ticket: b.json.ticket, reply: reply({ kind: 'sql', title: 'Codes', sql: SQL }) });
  assert.strictEqual(bc.json.session.state, 'awaiting-review'); assert.strictEqual(bc.json.next.sql, SQL);
  assert.strictEqual((await s.call(PRE, { feature: 'explorer', exploreId: s.id, mode: 'v2', result: RESULT() })).status, 409);
  await new Promise(x => setTimeout(x, 100));
  assert.strictEqual(s.audit.filter(e => e.action === 'llm.case_data_sent').length, 2); assert.doesNotMatch(JSON.stringify(s.audit), /Sent row|SELECT code|pat-7/);
  assert.strictEqual(s.stub.calls.length, 0);
});

test('an unreadable reply or a reported failure uses the round and hides the model text', async t => {
  for (const body of [{ reply: 'free text secret' }, { failed: true }]) {
    const s = await open(t, 1), g = await s.go(await s.preview()), r = await s.check({ ticket: g.json.ticket, ...body });
    assert.strictEqual(r.status, body.failed ? 200 : 422); assert.strictEqual(r.json.sent, true); assert.strictEqual(r.json.session.rounds, 1); assert.doesNotMatch(JSON.stringify(r.json), /secret/);
    assert.strictEqual((await s.call(PRE, { feature: 'explorer', exploreId: s.id, mode: 'v2', result: RESULT() })).json.code, 'EXPLORE_NOT_READY');
  }
});
