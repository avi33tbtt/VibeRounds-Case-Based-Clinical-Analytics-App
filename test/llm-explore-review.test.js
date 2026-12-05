'use strict';
// Checks for row F6a5: review of the SQL an exploration round proposed (approve, edit, reject) in the real server.
// The model is the F0 stub; both databases are stub pools.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const START = '/api/llm/explore/start', GO = '/api/llm/explore/continue', PRE = '/api/llm/case/preview', REV = '/api/llm/explore/review';
const DETAIL = { conditions: [], medications: [], labs: [], procedures: [], encounters: [], allergies: [], immunizations: [] };
const RESULT = () => ({ provider: 'case-query', runId: 'run-1', mode: 'v2', scope: { cases: ['pat-77'], asOf: null }, sections: [{ id: 't', title: 'Problems', kind: 'table', cols: ['patient_id', 'code'], rows: [['pat-77', '44054006']] }], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
const SQL = 'SELECT code FROM dx ORDER BY code', EDITED = 'SELECT count(*)::int AS n FROM dx', CASES = ['batch:demo/pat-77'];

function pools() {
  const consent = [], ran = [];
  const main = { async query(sql, p) {
    if (/^INSERT INTO llm_consent/.test(sql)) { consent.push([p[0], p[1], p[2]]); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: consent.filter(c => c[0] === p[0] && c[2] === p[1] && c[1] === p[2]).map(() => ({ x: 1 })) };
    if (/FROM app_settings/.test(sql)) return { rows: [] };
    if (/information_schema\.tables/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/FROM "fhir_patient_/.test(sql)) return { rows: [{ batch: 'demo', gender: 'female', age: 61 }] };
    if (/json_agg/.test(sql)) return { rows: [DETAIL] };
    throw new Error('unexpected sql on the main pool');
  }, connect: async () => { throw new Error('the owner pool must not run queries'); } };
  const client = { async query(q) {
    if (/information_schema/.test(q)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p/.test(q)) return { rows: [{ patient_id: 'pat-77' }] };
    if (/FROM \(/.test(q)) { ran.push(q); return { fields: [{ name: 'n' }], rows: [{ n: 7 }] }; }
    return { rows: [] };
  }, release() {} };
  return { main, readonly: { connect: async () => client, query: client.query }, ran };
}
async function open(t, rounds = 3) {
  const S = require('../server'), stub = await createStub(), db = pools(), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool: db.main, readonlyPool: db.readonly, llmFetch: stub.fetch, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...ON }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise(r => srv.close(r)); await stub.close(); });
  const call = async (path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'vr_session=real-tok' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  await call('/api/llm/consent', { attested: true, version: 'DISC-1' });
  const id = (await call(START, { mode: 'v2', rounds })).json.session.id;
  // one round whose reply proposes SQL: the exploration now awaits review
  const propose = async (sql = SQL) => {
    const reply = JSON.stringify({ findings: [{ text: 'Sent row.', evidence: [{ resource: 'section1', id: 1 }] }], next: { kind: 'sql', title: 'Codes', sql } });
    const pv = (await call(PRE, { feature: 'explorer', exploreId: id, mode: 'v2', result: RESULT() })).json.previewId;
    const g = await call(GO, { exploreId: id, previewId: pv });
    return call('/api/llm/explore/check', { exploreId: id, ticket: g.json.ticket, reply });
  };
  return { call, audit, stub, db, id, propose, review: (body, exploreId = id) => call(REV, { exploreId, ...body }) };
}

test('nothing to review before a round proposes SQL; bad bodies are 400; another exploration is 404', async t => {
  const s = await open(t);
  assert.strictEqual((await s.review({ decision: 'approve', cases: CASES })).json.code, 'EXPLORE_NO_REVIEW');
  assert.strictEqual((await s.review({ decision: 'maybe' })).status, 400);
  assert.strictEqual((await s.review({ decision: 'approve', sql: 5 })).status, 400);
  assert.strictEqual((await s.review({ decision: 'approve', cases: CASES }, 'f'.repeat(32))).status, 404);
  assert.strictEqual(s.db.ran.length, 0);
});

test('approve runs the proposed SQL once and returns a Result for the next round', async t => {
  const s = await open(t); assert.strictEqual((await s.propose()).json.session.state, 'awaiting-review');
  assert.strictEqual((await s.review({ decision: 'approve' })).status, 400);   // cases are required
  const r = await s.review({ decision: 'approve', cases: CASES });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.deepStrictEqual([r.json.edited, r.json.session.state, r.json.result.provider, r.json.rowCount], [false, 'ready', 'case-query', 1]);
  assert.strictEqual(s.db.ran.length, 1);
  assert.strictEqual((await s.review({ decision: 'approve', cases: CASES })).json.code, 'EXPLORE_NO_REVIEW'); assert.strictEqual(s.db.ran.length, 1);
  const next = await s.call(PRE, { feature: 'explorer', exploreId: s.id, mode: 'v2', result: r.json.result });
  assert.strictEqual(next.status, 200, JSON.stringify(next.json));
});

test('an edited SQL is the one that runs; an unsafe edit is refused and the review stays open', async t => {
  const s = await open(t); await s.propose();
  const bad = await s.review({ decision: 'approve', cases: CASES, sql: 'DELETE FROM dx' });
  assert.ok(bad.status >= 400 && bad.status < 500, JSON.stringify(bad.json)); assert.strictEqual(s.db.ran.length, 0);
  const ok = await s.review({ decision: 'approve', cases: CASES, sql: EDITED });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.json)); assert.strictEqual(ok.json.edited, true);
  assert.match(s.db.ran[0], /count\(\*\)/); assert.strictEqual(ok.json.session.state, 'ready');
});

test('reject runs nothing and the exploration can go on', async t => {
  const s = await open(t); await s.propose();
  const r = await s.review({ decision: 'reject' });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.session.state, 'ready'); assert.strictEqual(s.db.ran.length, 0);
  assert.strictEqual((await s.review({ decision: 'reject' })).json.code, 'EXPLORE_NO_REVIEW');
});

test('the review is audited without the result or patient ids', async t => {
  const s = await open(t); await s.propose(); await s.review({ decision: 'approve', cases: CASES, sql: EDITED });
  await new Promise(x => setTimeout(x, 100));
  const e = s.audit.filter(x => x.action === 'llm.explore_review'); assert.strictEqual(e.length, 1);
  assert.doesNotMatch(JSON.stringify(e), /pat-77|44054006/); assert.match(JSON.stringify(e), /approve/);
});
