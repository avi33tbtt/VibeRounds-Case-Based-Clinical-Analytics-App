'use strict';
// Checks for row I2: every case-data LLM route fails closed in the real server. The model is the F0 stub and the database a stub pool that
// logs its SQL. Three refusals are checked on EVERY gated route: master switch off, no consent in this session, and (for the routes that send)
// no preview. In each case the stub model must not be called, no `llm.case_data_sent` may be recorded, and no record data may be read.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const A = 'vr_session=tok-session-A', B = 'vr_session=tok-session-B';
const FAKE = 'a'.repeat(32);
const DETAIL = { conditions: [{ code: '44054006', system: 'http://snomed.info/sct', display: 'Type 2 diabetes', date: '2020-05-01', status: 'active', note: 'Narrative text' }], medications: [], labs: [], procedures: [], encounters: [], allergies: [], immunizations: [] };

// Every route behind `requireCaseData` (llm-routes.js). The inventory test below fails when the source has a gated route that is not listed here.
const GATED = [
  '/api/llm/query/plan', '/api/llm/query/check', '/api/llm/query/run', '/api/llm/templates/recommend', '/api/enrichment/propose',
  '/api/llm/case/preview', '/api/llm/case/ask', '/api/llm/case/summary', '/api/llm/case/check', '/api/llm/insights', '/api/llm/next-steps',
  '/api/llm/explore/start', '/api/llm/explore/stop', '/api/llm/explore/continue', '/api/llm/explore/review',
];
// The routes that call the model with a held preview: without a preview they answer 409 and send nothing.
const SENDERS = ['/api/llm/case/ask', '/api/llm/case/summary', '/api/llm/insights', '/api/llm/next-steps'];

function stubPool(log) {
  const consent = [];
  return { async query(sql, p) {
    log.push(String(sql));
    if (/^INSERT INTO llm_consent/.test(sql)) { consent.push([p[0], p[1], p[2]]); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: consent.filter(c => c[0] === p[0] && c[2] === p[1] && c[1] === p[2]).map(() => ({ x: 1 })) };
    if (/FROM app_settings/.test(sql)) return { rows: [] };
    if (/information_schema\.tables/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/FROM "fhir_patient_/.test(sql)) return { rows: [{ batch: 'demo', gender: 'female', age: 61 }] };
    if (/json_agg/.test(sql)) return { rows: [DETAIL] };
    throw new Error('unexpected sql');
  }, connect: async () => { throw new Error('no db'); } };
}

async function start(t, env = ON) {
  const S = require('../server'), stub = await createStub(), sql = [], audit = [], quiet = { log() {}, warn() {}, error() {} };
  const pool = stubPool(sql);
  const app = S.createApp({ pool, readonlyPool: pool, llmFetch: stub.fetch, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise(r => srv.close(r)); await stub.close(); });
  const call = async (p, body, cookie = A) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  const consent = (cookie = A) => call('/api/llm/consent', { attested: true, version: 'DISC-1' }, cookie);
  const preview = async (feature = 'case-ask', cookie = A) => (await call('/api/llm/case/preview', { case: 'batch:demo/pat-77', feature, mode: 'v2' }, cookie)).json;
  // Nothing may have left: the model was not called and no send was recorded. Called after the requests under test.
  const nothingSent = async () => { await new Promise(x => setTimeout(x, 80)); assert.strictEqual(stub.calls.length, 0, 'the model was called'); assert.strictEqual(audit.filter(a => a.action === 'llm.case_data_sent').length, 0, 'a send was recorded'); };
  // Record data is read by the loader (patient and json_agg queries); the gate and settings may only read consent and settings.
  const recordReads = from => sql.slice(from).filter(q => /fhir_|json_agg|information_schema/.test(q));
  return { call, consent, preview, nothingSent, stub, sql, audit, recordReads };
}

test('inventory: every route behind requireCaseData in llm-routes.js is in the list above', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'llm-routes.js'), 'utf8');
  const found = new Set();
  for (const m of src.matchAll(/app\.post\('([^']+)',\s*requireCaseData/g)) found.add(m[1]);
  for (const m of src.matchAll(/\bpath:\s*'([^']+)'/g)) found.add(m[1]);
  for (const m of src.matchAll(/(?:exploreRoute|queryRoute)\('([^']+)'/g)) found.add(m[1]);
  assert.deepStrictEqual([...found].sort(), [...GATED].sort());
  // Each route is registered with the gate, not beside it: no gated path is registered on a line without `requireCaseData`.
  for (const p of GATED) {
    const lines = src.split('\n').filter(l => l.includes(`'${p}'`) && /\bapp\.(get|post|put|delete)\(|sendRoute\(|releaseRoute\(|exploreRoute\(|queryRoute\(/.test(l));
    assert.ok(lines.length >= 1, p + ' is not registered');
    for (const l of lines) assert.ok(/requireCaseData|sendRoute\(|releaseRoute\(|exploreRoute\(|queryRoute\(/.test(l), p + ' is registered without the gate');
  }
});

test('switch off: every gated route is 403 LLM_DISABLED, even with consent; nothing is read and nothing sent', async t => {
  const s = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' }); await s.consent();   // consent stored first so only the switch can be the reason
  const mark = s.sql.length;
  for (const p of GATED) {
    const r = await s.call(p, {});
    assert.strictEqual(r.status, 403, p); assert.strictEqual(r.json.code, 'LLM_DISABLED', p); assert.strictEqual(r.json.success, false, p);
  }
  assert.deepStrictEqual(s.sql.slice(mark).filter(q => /llm_consent|fhir_|json_agg|information_schema|code_enrichment/.test(q)), [], 'the database was read although the switch is off');
  await s.nothingSent();
});

test('anything but exactly "true" keeps the switch off', async t => {
  for (const v of ['TRUE', 'True', '1', 'yes', ' true', 'true ', '']) {
    const s = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: v }); await s.consent();
    for (const p of GATED) { const r = await s.call(p, {}); assert.strictEqual(r.json.code, 'LLM_DISABLED', `${JSON.stringify(v)} ${p}`); }
    await s.nothingSent();
  }
  const unset = { ...ON }; delete unset.LLM_CASE_DATA_ENABLED;
  const s = await start(t, unset); await s.consent();
  for (const p of GATED) assert.strictEqual((await s.call(p, {})).json.code, 'LLM_DISABLED', 'unset ' + p);
  await s.nothingSent();
});

test('switch on but no consent in this session: every gated route is 403 LLM_NO_CONSENT and no record is read', async t => {
  const s = await start(t), mark = s.sql.length;
  for (const p of GATED) {
    const r = await s.call(p, {});
    assert.strictEqual(r.status, 403, p); assert.strictEqual(r.json.code, 'LLM_NO_CONSENT', p); assert.strictEqual(r.json.disclaimerVersion, 'DISC-1', p);
  }
  assert.deepStrictEqual(s.recordReads(mark), []);
  await s.nothingSent();
});

test('consent given in another session does not open this one', async t => {
  const s = await start(t); assert.strictEqual((await s.consent(A)).status, 200);
  for (const p of GATED) { const r = await s.call(p, {}, B); assert.strictEqual(r.status, 403, p); assert.strictEqual(r.json.code, 'LLM_NO_CONSENT', p); }
  await s.nothingSent();
});

test('a refused consent (not attested, or another disclaimer version) leaves every gated route closed', async t => {
  const s = await start(t);
  for (const body of [{}, { attested: false, version: 'DISC-1' }, { attested: 'true', version: 'DISC-1' }, { attested: true }, { attested: true, version: 'DISC-0' }]) {
    const r = await s.call('/api/llm/consent', body); assert.ok(r.status >= 400, JSON.stringify(body));
  }
  for (const p of GATED) assert.strictEqual((await s.call(p, {})).json.code, 'LLM_NO_CONSENT', p);
  await s.nothingSent();
});

test('switch off wins over no consent', async t => {
  const s = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' });
  for (const p of GATED) assert.strictEqual((await s.call(p, {})).json.code, 'LLM_DISABLED', p);
  await s.nothingSent();
});

test('no preview: every route that sends answers 409 and the model is not called', async t => {
  const s = await start(t); await s.consent();
  for (const p of SENDERS) {
    const r = await s.call(p, { previewId: FAKE, question: 'Is there anything about zebrafish?' });
    assert.strictEqual(r.status, 409, p); assert.strictEqual(r.json.code, 'PREVIEW_NOT_FOUND', p);
  }
  const ex = await s.call('/api/llm/explore/start', { mode: 'v2', rounds: 2 }); assert.strictEqual(ex.status, 200, JSON.stringify(ex.json));
  const c = await s.call('/api/llm/explore/continue', { exploreId: ex.json.session.id, previewId: FAKE });
  assert.strictEqual(c.status, 409); assert.strictEqual(c.json.code, 'PREVIEW_NOT_FOUND');
  await s.nothingSent();
});

test('a preview made in one session cannot be sent from another, even one that has consented', async t => {
  const s = await start(t); await s.consent(A); await s.consent(B);
  const p = await s.preview('case-ask', A); assert.ok(/^[0-9a-f]{32}$/.test(p.previewId), JSON.stringify(p));
  const r = await s.call('/api/llm/case/ask', { previewId: p.previewId, question: 'Is there anything about zebrafish?' }, B);
  assert.strictEqual(r.status, 409); assert.strictEqual(r.json.code, 'PREVIEW_NOT_FOUND');
  await s.nothingSent();
});

test('a preview is not a send: building one reads the record but calls no model and records no send', async t => {
  const s = await start(t); await s.consent();
  const p = await s.preview(); assert.ok(p.previewId, JSON.stringify(p));
  assert.ok(Number.isInteger(p.bytes) && /^[0-9a-f]{64}$/.test(p.payloadHash));
  await s.nothingSent();
});

test('no API key or no model saved: the send is refused before anything leaves and no send is recorded', async t => {
  const noKey = { ...ON }; delete noKey.OPENROUTER_API_KEY;
  const noModel = { ...ON }; delete noModel.OPENROUTER_MODEL;
  for (const [env, code] of [[noKey, 'LLM_NO_KEY'], [noModel, 'LLM_NO_MODEL']]) {
    const s = await start(t, env); await s.consent();
    const p = await s.preview(); assert.ok(p.previewId, JSON.stringify(p));
    const r = await s.call('/api/llm/insights', { previewId: p.previewId });
    assert.strictEqual(r.status, 400, code); assert.strictEqual(r.json.code, code);
    await s.nothingSent();
  }
});

test('the refusal bodies carry no key, session token or record text', async t => {
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' }), none = await start(t);
  const all = [];
  for (const p of GATED) { all.push((await off.call(p, {})).json, (await none.call(p, {})).json); }
  assert.doesNotMatch(JSON.stringify(all), /sk-test-key|tok-session|44054006|pat-77|zebrafish/);
});
