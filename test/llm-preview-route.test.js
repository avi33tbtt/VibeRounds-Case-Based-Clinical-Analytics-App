'use strict';
// Checks for row F2c2: POST /api/llm/case/preview on a bare express app with a stub pool and a stub case loader (not mounted in the server yet; that is row F2c3).
// No model, no network, no database. The route must build and keep a preview and send nothing.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const R = require('../llm-routes');
const { sha256 } = require('../llm');

const REC = {
  patient: { id: 'pat-77', caseKey: 'batch:demo/pat-77', gender: 'female', ageYears: 61.4 },
  conditions: [{ code: '44054006', system: 'http://snomed.info/sct', display: 'Type 2 diabetes', date: '2020-05-01', status: 'active', note: 'Long narrative about T2D' }],
  medications: [{ code: '860975', display: 'Metformin', date: '2020-05-02', status: 'active', dosage: '500 mg', note: 'rx note' }],
};
const KEY = 'batch:demo/pat-77', OK = { attested: true, version: 'DISC-1' };

function stubPool() {
  const p = { consent: [], async query(sql, params) {
    if (/^INSERT INTO llm_consent/.test(sql)) { p.consent.push({ user: params[0], version: params[1], hash: params[2] }); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: p.consent.filter(c => c.user === params[0] && c.hash === params[1] && c.version === params[2]).map(() => ({ x: 1 })) };
    if (/FROM app_settings/.test(sql)) return { rows: [] };
    throw new Error('unexpected sql: ' + sql);
  } };
  return p;
}
async function setup(t, { env = { LLM_CASE_DATA_ENABLED: 'true' }, loader = async () => REC, withLoader = true } = {}) {
  const calls = [], pool = stubPool(), app = express(); app.use(express.json());
  app.use((req, res, next) => { req.user = { id: 7 }; next(); });
  R.register(app, { pool, env, ...(withLoader ? { loadCase: async (req, key) => { calls.push(key); return loader(req, key); } } : {}) });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const call = async (method, path, body, cookie = 'vr_session=tok-A') => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }); const txt = await r.text(); let json = null; try { json = JSON.parse(txt); } catch { /* not JSON */ } return { status: r.status, json }; };
  const consent = () => call('POST', '/api/llm/consent', OK);
  return { call, consent, calls, app };
}
const BODY = { case: KEY, feature: 'case-summary', mode: 'v2' };
const P = '/api/llm/case/preview';

test('the route exists only when a case loader is given', async t => {
  const { call } = await setup(t, { withLoader: false });
  assert.strictEqual((await call('POST', P, BODY)).status, 404);
});

test('switch off: 403 LLM_DISABLED and the case is never loaded', async t => {
  const { call, calls } = await setup(t, { env: {} });
  const r = await call('POST', P, BODY); assert.strictEqual(r.status, 403); assert.strictEqual(r.json.code, 'LLM_DISABLED'); assert.deepStrictEqual(calls, []);
});

test('no consent in this session: 403 LLM_NO_CONSENT, nothing loaded, nothing stored; another session does not borrow the consent', async t => {
  const { call, consent, calls, app } = await setup(t);
  let r = await call('POST', P, BODY); assert.strictEqual(r.status, 403); assert.strictEqual(r.json.code, 'LLM_NO_CONSENT');
  await consent(); r = await call('POST', P, BODY, 'vr_session=tok-B'); assert.strictEqual(r.status, 403); assert.strictEqual(r.json.code, 'LLM_NO_CONSENT');
  assert.deepStrictEqual(calls, []); assert.strictEqual(app.locals.llmPreviewStore.size(), 0);
});

test('a preview after consent: payload is de-identified, hash and size match, and the same user and session can take it once', async t => {
  const { call, consent, calls, app } = await setup(t); await consent();
  const r = await call('POST', P, BODY); assert.strictEqual(r.status, 200);
  const j = r.json; assert.strictEqual(j.success, true); assert.match(j.previewId, /^[0-9a-f]{32}$/); assert.deepStrictEqual(calls, [KEY]);
  assert.strictEqual(j.alias, 'CASE-1'); assert.strictEqual(j.payload.alias, 'CASE-1'); assert.strictEqual(j.feature, 'case-summary'); assert.strictEqual(j.mode, 'v2'); assert.strictEqual(j.cases, 1);
  const json = JSON.stringify(j.payload); assert.strictEqual(j.payloadHash, sha256(json)); assert.strictEqual(j.bytes, Buffer.byteLength(json, 'utf8'));
  assert.ok(!/pat-77|batch:demo|2020-05|Long narrative|rx note/.test(JSON.stringify(j)), 'no id, key, date or narrative in the reply');
  assert.ok(j.categories.includes('conditions') && j.categories.includes('age'));
  const owner = { userId: 7, sessionHash: R.sessionHash({ headers: { cookie: 'vr_session=tok-A' } }) };
  assert.strictEqual(app.locals.llmPreviewStore.take(j.previewId, { userId: 7, sessionHash: R.sessionHash({ headers: { cookie: 'vr_session=tok-B' } }) }).ok, false);
  const taken = app.locals.llmPreviewStore.take(j.previewId, owner); assert.ok(taken.ok); assert.strictEqual(taken.entry.json, json);
  assert.strictEqual(app.locals.llmPreviewStore.take(j.previewId, owner).ok, false);
});

test('narratives are off unless exactly true (V1); each call makes its own preview id', async t => {
  const { call, consent } = await setup(t); await consent();
  const off = await call('POST', P, { ...BODY, mode: 'v1' }), on = await call('POST', P, { ...BODY, mode: 'v1', narratives: true });
  assert.ok(!/Long narrative/.test(JSON.stringify(off.json.payload))); assert.ok(/Long narrative/.test(JSON.stringify(on.json.payload)));
  assert.notStrictEqual(off.json.previewId, on.json.previewId);
  assert.strictEqual((await call('POST', P, { ...BODY, mode: 'v1', narratives: 'yes' })).status, 400);
});

test('V4 with dateShift: dates are moved and the offset is not in the reply', async t => {
  const { call, consent } = await setup(t); await consent();
  const r = await call('POST', P, { ...BODY, mode: 'v4', dateShift: true }); assert.strictEqual(r.status, 200);
  assert.ok(!/2020-05-01|2020-05-02/.test(JSON.stringify(r.json.payload))); assert.ok(!/shiftDays|offset/i.test(JSON.stringify(r.json.payload)));
  const plain = await call('POST', P, { ...BODY, mode: 'v4' }); assert.ok(/2020-05-01/.test(JSON.stringify(plain.json.payload)));
});

test('bad requests are 400, never reach the loader and store nothing', async t => {
  const { call, consent, calls, app } = await setup(t); await consent();
  const bad = [[1, 'array'], { ...BODY, case: 'no-slash' }, { ...BODY, case: undefined }, { ...BODY, feature: 'insights' }, { ...BODY, feature: undefined }, { ...BODY, mode: 'v3' }, { ...BODY, mode: 'V2' },
    { ...BODY, narratives: 1 }, { ...BODY, dateShift: 'true' }];
  for (const b of bad) { const r = await call('POST', P, b); assert.strictEqual(r.status, 400, JSON.stringify(b)); assert.strictEqual(r.json.code, 'BAD_REQUEST'); }
  assert.deepStrictEqual(calls, []); assert.strictEqual(app.locals.llmPreviewStore.size(), 0);
});

test('a case that is not found is 404; a loader failure is 500 with no detail; neither stores anything', async t => {
  const a = await setup(t, { loader: async () => null }); await a.consent();
  let r = await a.call('POST', P, BODY); assert.strictEqual(r.status, 404); assert.strictEqual(r.json.code, 'CASE_NOT_FOUND'); assert.strictEqual(a.app.locals.llmPreviewStore.size(), 0);
  const b = await setup(t, { loader: async () => { throw new Error('connection to db-secret-host refused'); } }); await b.consent();
  r = await b.call('POST', P, BODY); assert.strictEqual(r.status, 500); assert.strictEqual(r.json.code, 'PREVIEW_FAILED'); assert.ok(!/db-secret-host/.test(JSON.stringify(r.json))); assert.strictEqual(b.app.locals.llmPreviewStore.size(), 0);
});

test('a record that cannot make a payload is 400 with the reason, and nothing is stored', async t => {
  const { call, consent, app } = await setup(t, { loader: async () => 'not a record' }); await consent();
  const r = await call('POST', P, BODY); assert.strictEqual(r.status, 400); assert.strictEqual(r.json.code, 'LLM_BAD_PAYLOAD'); assert.strictEqual(app.locals.llmPreviewStore.size(), 0);
});
