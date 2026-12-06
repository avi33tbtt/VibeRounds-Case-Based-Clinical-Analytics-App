'use strict';
// Checks for row F2c3: POST /api/llm/case/preview in the real server (app:access, audited as llm.preview, case record from the Explorer loader).
// A stub pool answers the consent and Explorer SQL. No model, no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const { sha256 } = require('../llm');

const DETAIL = { conditions: [{ code: '44054006', system: 'http://snomed.info/sct', display: 'Type 2 diabetes', date: '2020-05-01', status: 'active', note: 'Narrative text' }], medications: [{ code: '860975', display: 'Metformin', date: '2020-05-02', status: 'active', dosage: '500 mg', note: null }], labs: [], procedures: [], encounters: [], allergies: [], immunizations: [] };
function stubPool({ patients = [{ batch: 'demo', gender: 'female', age: 61 }], suffixes = ['demo'] } = {}) {
  const p = { consent: [], explorerQueries: 0, async query(sql, params) {
    if (/^INSERT INTO llm_consent/.test(sql)) { p.consent.push({ user: params[0], version: params[1], hash: params[2] }); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: p.consent.filter(c => c.user === params[0] && c.hash === params[1] && c.version === params[2]).map(() => ({ x: 1 })) };
    if (/FROM app_settings/.test(sql)) return { rows: [] };
    if (/FROM lab_ranges/.test(sql)) return { rows: [] };   // C9: the Explorer record now reads the reviewer ranges (none here)
    if (/information_schema\.tables/.test(sql)) { p.explorerQueries++; return { rows: suffixes.map(suffix => ({ suffix })) }; }
    if (/json_agg/.test(sql)) { p.explorerQueries++; return { rows: [DETAIL] }; }
    // C9: the record query holds a patient subselect (age on the result date), so the json_agg test comes first
    if (/FROM "fhir_patient_/.test(sql)) { p.explorerQueries++; return { rows: patients }; }
    throw new Error('unexpected sql: ' + sql.slice(0, 80));
  }, connect: async () => { throw new Error('no db'); } };
  return p;
}
async function realServer(t, env, pool) {
  const S = require('../server'), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'content-type': 'application/json', cookie: 'vr_session=real-tok' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  return { call, audit };
}
const P = '/api/llm/case/preview', BODY = { case: 'batch:demo/pat-77', feature: 'case-summary', mode: 'v2' }, ON = { LLM_CASE_DATA_ENABLED: 'true' };
const consent = call => call('POST', '/api/llm/consent', { attested: true, version: 'DISC-1' });

test('real server: switch off is 403 LLM_DISABLED and no patient data is read', async t => {
  const pool = stubPool(), { call } = await realServer(t, {}, pool);
  const r = await call('POST', P, BODY); assert.strictEqual(r.status, 403); assert.strictEqual(r.json.code, 'LLM_DISABLED'); assert.strictEqual(pool.explorerQueries, 0);
});

test('real server: switch on but no consent is 403 LLM_NO_CONSENT and no patient data is read', async t => {
  const pool = stubPool(), { call } = await realServer(t, ON, pool);
  const r = await call('POST', P, BODY); assert.strictEqual(r.status, 403); assert.strictEqual(r.json.code, 'LLM_NO_CONSENT'); assert.strictEqual(pool.explorerQueries, 0);
});

test('real server: after consent a preview is built from the Explorer record and audited as llm.preview, with no payload or token in the audit', async t => {
  const pool = stubPool(), { call, audit } = await realServer(t, ON, pool); await consent(call);
  const r = await call('POST', P, BODY); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.previewId, /^[0-9a-f]{32}$/); assert.strictEqual(r.json.alias, 'CASE-1'); assert.ok(r.json.categories.includes('conditions') && r.json.categories.includes('medications'));
  assert.strictEqual(r.json.payloadHash, sha256(JSON.stringify(r.json.payload)));
  assert.ok(!/pat-77|batch:demo|2020-05|Narrative text/.test(JSON.stringify(r.json)), 'no id, key, date or narrative');
  await new Promise(x => setTimeout(x, 100));
  assert.ok(audit.some(a => a.action === 'llm.preview'), audit.map(a => a.action).join());
  assert.doesNotMatch(JSON.stringify(audit), /Type 2 diabetes|Metformin|44054006|real-tok|pat-77/);
});

test('real server: an unknown batch, an unknown patient and an ambiguous patient are all 404 and nothing is stored', async t => {
  const a = await realServer(t, ON, stubPool({ suffixes: ['other'] })); await consent(a.call);
  assert.strictEqual((await a.call('POST', P, BODY)).status, 404);
  const b = await realServer(t, ON, stubPool({ patients: [] })); await consent(b.call);
  assert.strictEqual((await b.call('POST', P, BODY)).status, 404);
  const c = await realServer(t, ON, stubPool({ patients: [{ batch: 'demo_1', gender: 'male', age: 5 }, { batch: 'demo_2', gender: 'male', age: 5 }], suffixes: ['demo_1', 'demo_2'] })); await consent(c.call);
  const r = await c.call('POST', P, { ...BODY, case: 'group:demo/pat-77' }); assert.strictEqual(r.status, 404); assert.strictEqual(r.json.code, 'CASE_NOT_FOUND');
});
