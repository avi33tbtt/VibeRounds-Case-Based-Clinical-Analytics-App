'use strict';
// Checks for row F6a3: explorer start, stop and round preview in the real server. The model is the F0 stub and the database a stub pool.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const START = '/api/llm/explore/start', STOP = '/api/llm/explore/stop', PRE = '/api/llm/case/preview';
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

const round = (id, over = {}) => ({ feature: 'explorer', exploreId: id, mode: 'v2', result: RESULT(), ...over });

test('switch off or no consent refuses start and stop', async t => {
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' }), none = await start(t, ON, { consent: false });
  for (const p of [START, STOP]) {
    assert.strictEqual((await off.call(p, { mode: 'v2', rounds: 2 })).json.code, 'LLM_DISABLED');
    assert.strictEqual((await none.call(p, { mode: 'v2', rounds: 2 })).json.code, 'LLM_NO_CONSENT');
  }
});

test('start, preview a round with a reminder, stop: nothing is sent and start and stop are audited', async t => {
  const s = await start(t);
  assert.strictEqual((await s.call(START, { mode: 'v2', rounds: 21 })).status, 400);
  const a = (await s.call(START, { mode: 'v2', rounds: 3 })).json; assert.strictEqual(a.session.state, 'ready'); assert.match(a.reminder, /Round 1 of 3/);
  const p = await s.call(PRE, round(a.session.id)); assert.strictEqual(p.status, 200, JSON.stringify(p.json));
  assert.strictEqual(p.json.round, 1); assert.match(p.json.reminder, /nothing has been sent/); assert.doesNotMatch(JSON.stringify(p.json.payload), /pat-7/);
  assert.strictEqual((await s.call(STOP, { exploreId: a.session.id })).json.session.state, 'stopped');
  assert.strictEqual((await s.call(PRE, round(a.session.id))).json.code, 'EXPLORE_NOT_READY');
  assert.strictEqual(s.stub.calls.length, 0);
  await new Promise(x => setTimeout(x, 100));
  for (const action of ['llm.explore_start', 'llm.explore_stop']) assert.ok(s.audit.some(e => e.action === action), action);
});

test('a round preview needs a known exploration and its mode', async t => {
  const s = await start(t), id = (await s.call(START, { mode: 'v4', rounds: 1 })).json.session.id;
  assert.strictEqual((await s.call(PRE, round(FAKE))).status, 404);
  assert.strictEqual((await s.call(PRE, round(undefined))).status, 404);
  assert.strictEqual((await s.call(PRE, round(id))).status, 400);
  assert.strictEqual((await s.call(STOP, { exploreId: FAKE })).status, 404);
});
