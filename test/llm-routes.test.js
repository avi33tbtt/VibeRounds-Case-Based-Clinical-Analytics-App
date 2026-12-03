'use strict';
// Checks for row F2a1: llm-routes.js on a bare express app with a stub pool (not mounted in the server yet; that is row F2a2). No model, no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const R = require('../llm-routes');

function stubPool(o = {}) {
  const p = { consent: [], inserts: 0, queries: 0, settings: o.settings || [],
    async query(sql, params) {
      p.queries++; if (o.fail) throw Object.assign(new Error(o.fail === 'missing' ? 'relation does not exist' : 'boom secret-detail'), o.fail === 'missing' ? { code: '42P01' } : {});
      if (/^INSERT INTO llm_consent/.test(sql)) { p.inserts++; p.consent.push({ user: params[0], version: params[1], hash: params[2] }); return { rows: [] }; }
      if (/FROM llm_consent/.test(sql)) return { rows: p.consent.filter(c => c.user === params[0] && c.hash === params[1] && c.version === params[2]).map(() => ({ '?column?': 1 })) };
      if (/FROM app_settings/.test(sql)) return { rows: p.settings };
      throw new Error('unexpected sql: ' + sql);
    } };
  return p;
}
async function setup(t, { env = { LLM_CASE_DATA_ENABLED: 'true' }, pool = stubPool(), user = { id: 7 } } = {}) {
  const app = express(); app.use(express.json());
  app.use((req, res, next) => { if (user) req.user = user; next(); });
  R.register(app, { pool, env });
  app.post('/gated', R.requireCaseData({ pool, env }), (req, res) => res.json({ ran: true }));
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const call = async (method, path, body, cookie = 'vr_session=tok-A') => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  return { call, pool };
}
const OK = { attested: true, version: 'DISC-1' };

test('status with the switch off: disabled, not consented, not configured, and no key anywhere', async t => {
  const { call } = await setup(t, { env: { OPENROUTER_API_KEY: 'sk-secret-123456789' } }), r = await call('GET', '/api/llm/status');
  assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.json, { success: true, caseDataEnabled: false, disclaimerVersion: 'DISC-1', consented: false, configured: false });
});

test('status: configured needs a key AND a model; neither the key nor the model name is returned', async t => {
  const a = await setup(t, { env: { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-secret-123456789', OPENROUTER_MODEL: 'vendor/model-x' } }), r = await a.call('GET', '/api/llm/status');
  assert.strictEqual(r.json.configured, true); assert.ok(!/sk-secret|model-x/.test(JSON.stringify(r.json)));
  const b = await setup(t, { env: { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-secret-123456789' } }); assert.strictEqual((await b.call('GET', '/api/llm/status')).json.configured, false);
});

test('consent is refused when the switch is off, and nothing is written', async t => {
  const { call, pool } = await setup(t, { env: {} }), r = await call('POST', '/api/llm/consent', OK);
  assert.strictEqual(r.status, 403); assert.strictEqual(r.json.code, 'LLM_DISABLED'); assert.strictEqual(pool.inserts, 0);
});

test('consent needs attested to be exactly true; nothing is written otherwise', async t => {
  const { call, pool } = await setup(t);
  for (const body of [{ version: 'DISC-1' }, { attested: false, version: 'DISC-1' }, { attested: 'true', version: 'DISC-1' }, { attested: 1, version: 'DISC-1' }, {}]) {
    const r = await call('POST', '/api/llm/consent', body); assert.strictEqual(r.status, 400, JSON.stringify(body)); assert.strictEqual(r.json.code, 'ATTESTATION_REQUIRED');
  }
  assert.strictEqual((await call('POST', '/api/llm/consent', [1])).status, 400); assert.strictEqual(pool.inserts, 0);
});

test('a different disclaimer version is 409 and says the current one; nothing is written', async t => {
  const { call, pool } = await setup(t);
  for (const v of ['DISC-0', 'disc-1', '', undefined, 1]) { const r = await call('POST', '/api/llm/consent', { attested: true, version: v }); assert.strictEqual(r.status, 409); assert.strictEqual(r.json.disclaimerVersion, 'DISC-1'); }
  assert.strictEqual(pool.inserts, 0);
});

test('consent writes user, version and a session hash (never the token); status then shows consented', async t => {
  const { call, pool } = await setup(t), r = await call('POST', '/api/llm/consent', OK);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.consented, true); assert.strictEqual(pool.inserts, 1);
  const row = pool.consent[0]; assert.strictEqual(row.user, 7); assert.strictEqual(row.version, 'DISC-1'); assert.match(row.hash, /^[0-9a-f]{64}$/); assert.ok(!JSON.stringify(row).includes('tok-A'));
  assert.strictEqual((await call('GET', '/api/llm/status')).json.consented, true);
});

test('accepting twice in one session writes one row', async t => {
  const { call, pool } = await setup(t); await call('POST', '/api/llm/consent', OK); const r = await call('POST', '/api/llm/consent', OK);
  assert.strictEqual(r.status, 200); assert.strictEqual(pool.inserts, 1);
});

test('consent is per session, per user and per version: a new sign-in, another user or an old version asks again', async t => {
  const { call, pool } = await setup(t); await call('POST', '/api/llm/consent', OK);
  assert.strictEqual((await call('GET', '/api/llm/status', undefined, 'vr_session=tok-B')).json.consented, false, 'new session');
  assert.strictEqual((await call('GET', '/api/llm/status', undefined, 'other=1')).json.consented, false, 'no session cookie');
  const o = await setup(t, { pool, user: { id: 8 } }); assert.strictEqual((await o.call('GET', '/api/llm/status')).json.consented, false, 'other user');
  pool.consent[0].version = 'DISC-0'; assert.strictEqual((await call('GET', '/api/llm/status')).json.consented, false, 'old version');
});

test('gate: switch off is 403 LLM_DISABLED even with consent, and the database is not asked', async t => {
  const pool = stubPool(), on = await setup(t, { pool }); await on.call('POST', '/api/llm/consent', OK);
  const q = pool.queries, off = await setup(t, { pool, env: { LLM_CASE_DATA_ENABLED: 'false' } }), r = await off.call('POST', '/gated', {});
  assert.strictEqual(r.status, 403); assert.strictEqual(r.json.code, 'LLM_DISABLED'); assert.ok(!r.json.ran); assert.strictEqual(pool.queries, q);
});

test('gate: no consent is 403 LLM_NO_CONSENT and the handler does not run; with consent it runs', async t => {
  const { call } = await setup(t), no = await call('POST', '/gated', {});
  assert.strictEqual(no.status, 403); assert.strictEqual(no.json.code, 'LLM_NO_CONSENT'); assert.strictEqual(no.json.ran, undefined);
  await call('POST', '/api/llm/consent', OK); const yes = await call('POST', '/gated', {}); assert.strictEqual(yes.status, 200); assert.strictEqual(yes.json.ran, true);
  assert.strictEqual((await call('POST', '/gated', {}, 'vr_session=tok-B')).status, 403, 'another session is refused');
});

test('gate fails closed: a database error is 500 and the handler does not run; a missing table means no consent', async t => {
  const bad = await setup(t, { pool: stubPool({ fail: 'x' }) }), r = await bad.call('POST', '/gated', {});
  assert.strictEqual(r.status, 500); assert.strictEqual(r.json.ran, undefined); assert.ok(!/boom|secret-detail/.test(JSON.stringify(r.json)));
  const miss = await setup(t, { pool: stubPool({ fail: 'missing' }) }); assert.strictEqual((await miss.call('POST', '/gated', {})).json.code, 'LLM_NO_CONSENT');
});

test('errors never show database text: status and consent answer a safe 500; a missing table names Initialize Schema', async t => {
  const bad = await setup(t, { pool: stubPool({ fail: 'x' }) });
  for (const r of [await bad.call('GET', '/api/llm/status'), await bad.call('POST', '/api/llm/consent', OK)]) { assert.strictEqual(r.status, 500); assert.ok(!/boom|secret-detail/.test(JSON.stringify(r.json))); }
  const miss = await setup(t, { pool: stubPool({ fail: 'missing' }) }); assert.match((await miss.call('POST', '/api/llm/consent', OK)).json.error, /Initialize Schema/);
  assert.strictEqual((await miss.call('GET', '/api/llm/status')).json.consented, false);
});

test('works with no signed-in user (auth switched off in development): consent is for user null in that session', async t => {
  const { call, pool } = await setup(t, { user: null }); await call('POST', '/api/llm/consent', OK);
  assert.strictEqual(pool.consent[0].user, null); assert.strictEqual((await call('POST', '/gated', {})).status, 200);
});

test('selftest passes', () => { const { spawnSync } = require('child_process'); const r = spawnSync(process.execPath, [require('path').join(__dirname, '..', 'llm-routes.js'), '--selftest'], { encoding: 'utf8' }); assert.strictEqual(r.status, 0, r.stderr); assert.match(r.stdout, /selftest ok/); });

// ---- F2a2: mounted in the real server, audited ----
async function realServer(t, env, pool) {
  const S = require('../server'), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'content-type': 'application/json', cookie: 'vr_session=real-tok' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  return { call, audit };
}

test('real server: status and consent are mounted and audited (data.view, llm.consent); the key and the consent body are not recorded', async t => {
  const pool = Object.assign(stubPool(), { connect: async () => { throw new Error('no db'); } });
  const { call, audit } = await realServer(t, { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-secret-123456789', OPENROUTER_MODEL: 'vendor/model-x' }, pool);
  const s1 = await call('GET', '/api/llm/status'); assert.strictEqual(s1.status, 200); assert.deepStrictEqual(s1.json, { success: true, caseDataEnabled: true, disclaimerVersion: 'DISC-1', consented: false, configured: true });
  const c = await call('POST', '/api/llm/consent', { attested: true, version: 'DISC-1' }); assert.strictEqual(c.status, 200); assert.strictEqual(c.json.consented, true);
  assert.strictEqual((await call('GET', '/api/llm/status')).json.consented, true); assert.strictEqual(pool.inserts, 1);
  await new Promise(r => setTimeout(r, 100));
  const acts = audit.map(a => a.action); assert.ok(acts.includes('llm.consent') && acts.includes('data.view'), acts.join());
  assert.doesNotMatch(JSON.stringify(audit), /sk-secret|real-tok|model-x/);
});

test('real server: with the switch off the status says so and consent is refused with nothing written', async t => {
  const pool = Object.assign(stubPool(), { connect: async () => { throw new Error('no db'); } });
  const { call } = await realServer(t, {}, pool);
  assert.strictEqual((await call('GET', '/api/llm/status')).json.caseDataEnabled, false);
  const c = await call('POST', '/api/llm/consent', { attested: true, version: 'DISC-1' }); assert.strictEqual(c.status, 403); assert.strictEqual(c.json.code, 'LLM_DISABLED'); assert.strictEqual(pool.inserts, 0);
});
