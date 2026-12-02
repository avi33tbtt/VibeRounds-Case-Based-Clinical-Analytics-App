// Checks for row B4d3: the cohort FHIR connector routes (/api/ehr/*) are mounted behind sign-in, the data:import permission,
// the import password (fetch only) and the audit trail. No database and no network: the pool is a stub that must not be touched.
process.env.EHR_BASE_URL = 'http://127.0.0.1:9';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');
const { auth } = require('../security');

const quiet = { log() {}, warn() {}, error() {} };
const PW = 'a very long password';
const pool = { query: async () => { throw new Error('database must not be used'); }, connect: async () => { throw new Error('database must not be used'); } };

function memAuth() {
  const users = [], sessions = new Map();
  return { users, async init() {}, async purgeExpired() {}, async countUsers() { return users.length; },
    async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; },
    async setPassword() {}, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); },
    async findSession(th) { const u = users.find(x => x.id === sessions.get(th)); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
}

async function setup(importPassword = 'imp') {
  const store = memAuth(), events = [];
  const env = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: PW, ...(importPassword ? { IMPORT_PASSWORD: importPassword } : {}) };
  const app = S.createApp({ pool, env, logger: quiet, authStore: store, auditStore: { async init() {}, async append(e) { events.push(e); } }, readonlyPool: pool });
  await app.locals.auth.ready();
  await store.createUser({ email: 'reviewer@example.org', hash: await auth.pure.hashPassword(PW), role: 'reviewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async email => (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie').split(';')[0];
  const cookies = { admin: await login('admin@example.org'), reviewer: await login('reviewer@example.org') };
  const call = async (method, path, { actor, body, headers } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(actor ? { cookie: cookies[actor] } : {}), ...(headers || {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, json };
  };
  return { call, app, events, close: () => new Promise(r => srv.close(r)) };
}

test('info is mounted and reports the configured server, resources and limits', async () => {
  const s = await setup();
  try {
    const r = await s.call('GET', '/api/ehr/info', { actor: 'admin' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.baseUrl, 'http://127.0.0.1:9');
    assert.ok(r.json.resources.includes('Condition') && r.json.maxPatients > 0);
    assert.strictEqual((await s.call('GET', '/api/ehr/info')).status, 401, 'anonymous refused');
    assert.strictEqual((await s.call('GET', '/api/ehr/jobs/nope', { actor: 'admin' })).status, 404);
  } finally { await s.close(); }
});

test('test, fetch and cancel need data:import: a reviewer is refused, anonymous is refused', async () => {
  const s = await setup();
  try {
    for (const p of ['/api/ehr/test', '/api/ehr/fetch', '/api/ehr/jobs/x/cancel']) {
      const r = await s.call('POST', p, { actor: 'reviewer', body: {}, headers: { 'x-import-password': 'imp' } });
      assert.strictEqual(r.status, 403, 'reviewer ' + p); assert.strictEqual(r.json.code, 'FORBIDDEN');
      assert.strictEqual((await s.call('POST', p, { body: {}, headers: { 'x-import-password': 'imp' } })).status, 401, 'anonymous ' + p);
      assert.strictEqual(auth.pure.requiredPermission('POST', p), 'data:import');
    }
  } finally { await s.close(); }
});

test('fetch is behind the import password and fails closed when none is set; a bad batch name is a 400', async () => {
  const s = await setup();
  try {
    let r = await s.call('POST', '/api/ehr/fetch', { actor: 'admin', body: { batchId: 'ok' } });
    assert.strictEqual(r.status, 401); assert.strictEqual(r.json.code, 'IMPORT_PASSWORD_REQUIRED');
    r = await s.call('POST', '/api/ehr/fetch', { actor: 'admin', body: { batchId: 'ok' }, headers: { 'x-import-password': 'wrong' } });
    assert.strictEqual(r.status, 401); assert.strictEqual(r.json.error, 'Wrong import password.');
    r = await s.call('POST', '/api/ehr/fetch', { actor: 'admin', body: {}, headers: { 'x-import-password': 'imp' } });
    assert.strictEqual(r.status, 400); assert.match(r.json.error, /Batch name/);
  } finally { await s.close(); }
  const open = await setup(null);
  try {
    const r = await open.call('POST', '/api/ehr/fetch', { actor: 'admin', body: { batchId: 'ok' }, headers: { 'x-import-password': 'anything' } });
    assert.strictEqual(r.status, 503, 'no IMPORT_PASSWORD set: locked');
  } finally { await open.close(); }
});

test('the loopback import token passes the sign-in gate for import only, and the import still needs attested:true', async () => {
  const s = await setup();
  try {
    const tok = s.app.locals.importToken;
    assert.ok(tok && tok.length >= 32);
    const bundle = { resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Patient', id: 'p1' } }] };
    let r = await s.call('POST', '/api/import-fhir', { body: { batchId: 'ok', bundle }, headers: { 'x-import-token': tok } });
    assert.strictEqual(r.status, 400, 'passes both gates, then the attestation check'); assert.strictEqual(r.json.code, 'ATTESTATION_REQUIRED');
    r = await s.call('POST', '/api/import-fhir', { body: { batchId: 'ok', bundle, attested: true } });
    assert.strictEqual(r.status, 401, 'no token, no cookie: refused');
    r = await s.call('POST', '/api/ehr/fetch', { body: { batchId: 'ok' }, headers: { 'x-import-token': tok } });
    assert.notStrictEqual(r.status, 200, 'the token does not open the fetch route to a signed-out caller');
  } finally { await s.close(); }
});

test('an admin fetch attempt is audited as ehr.fetch', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/api/ehr/fetch', { actor: 'admin', body: { batchId: 'ok' }, headers: { 'x-import-password': 'imp' } });
    await new Promise(r => setTimeout(r, 50));
    assert.ok(s.events.some(e => e.action === 'ehr.fetch'), 'audited: ' + s.events.map(e => e.action).join(','));
  } finally { await s.close(); }
});
