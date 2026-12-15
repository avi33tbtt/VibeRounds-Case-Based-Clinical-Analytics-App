// Checks for row B2a: the sign-in gate is mounted in createApp(). No database needed (in-memory auth store, fake pool).
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');

const quiet = { log() {}, warn() {}, error() {} };
const ADMIN = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'a very long password' };

function memStore() {
  const users = [], sessions = new Map();
  return {
    async init() {}, async purgeExpired() {}, async countUsers() { return users.length; },
    async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; },
    async setPassword(id, hash) { users.find(u => u.id === id).password_hash = hash; }, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); },
    async findSession(th) { const id = sessions.get(th); const u = users.find(x => x.id === id); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); },
    async deleteUserSessions(id, except) { for (const [k, v] of sessions) if (v === id && k !== except) sessions.delete(k); }
  };
}
let touched = 0;
const pool = { query: async () => { touched++; return { rows: [{ v: 'PG', db: 'd', usr: 'u', table_name: 't' }] }; } };

async function serve(env) {
  const app = S.createApp({ pool, env, logger: quiet, authStore: memStore(), auditStore: { async init() {}, async append() {} } });
  await app.locals.auth.ready();
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, { body, cookie, headers = {} } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, json, res };
  };
  return { base, call, close: () => new Promise(r => srv.close(r)) };
}

test('anonymous requests are refused before any route or database work', async () => {
  const s = await serve({ ...ADMIN, IMPORT_PASSWORD: 'imp' });
  touched = 0;
  try {
    for (const [m, p] of [['GET', '/api/db-info'], ['POST', '/api/init-schema'], ['POST', '/api/import-fhir'], ['DELETE', '/api/batches/x'], ['GET', '/api/db-overview']]) {
      const r = await s.call(m, p, m === 'POST' ? { body: {} } : {});
      assert.strictEqual(r.status, 401, `${m} ${p}`); assert.strictEqual(r.json.code, 'AUTH_REQUIRED');
    }
    assert.strictEqual((await s.call('GET', '/api/auth/me')).status, 401);
    assert.strictEqual(touched, 0, 'database untouched');
  } finally { await s.close(); }
});

test('after sign-in routes work, and the import password still applies on top', async () => {
  const s = await serve({ ...ADMIN, IMPORT_PASSWORD: 'imp' });
  try {
    assert.strictEqual((await s.call('POST', '/api/auth/login', { body: { email: 'admin@example.org', password: 'wrong wrong wrong' } })).status, 401);
    const l = await s.call('POST', '/api/auth/login', { body: { email: 'admin@example.org', password: ADMIN.ADMIN_PASSWORD } });
    assert.strictEqual(l.status, 200);
    const cookie = l.res.headers.get('set-cookie').split(';')[0];
    const r = await s.call('GET', '/api/db-info', { cookie });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.json.database.version, 'PG');
    assert.strictEqual((await s.call('POST', '/api/init-schema', { cookie, body: {} })).status, 401, 'signed in but no import password');
    assert.strictEqual((await s.call('POST', '/api/auth/logout', { cookie })).status, 200);
    assert.strictEqual((await s.call('GET', '/api/db-info', { cookie })).status, 401, 'session dead after logout');
  } finally { await s.close(); }
});

test('AUTH_DISABLED is ignored in production and works only as a dev escape hatch', async () => {
  const prod = await serve({ ...ADMIN, AUTH_DISABLED: 'true', NODE_ENV: 'production' });
  try { assert.strictEqual((await prod.call('GET', '/api/db-info')).status, 401); } finally { await prod.close(); }
  const dev = await serve({ ...ADMIN, AUTH_DISABLED: 'true' });
  try { assert.strictEqual((await dev.call('GET', '/api/db-info')).status, 200); } finally { await dev.close(); }
});

test('CP8a: /patterns redirects to sign-in when anonymous, is served after sign-in with no-store; /login stays public', async () => {
  const s = await serve({ ...ADMIN, IMPORT_PASSWORD: 'imp' });
  try {
    const anon = await fetch(s.base + '/patterns', { redirect: 'manual' });
    assert.strictEqual(anon.status, 302);
    assert.strictEqual(anon.headers.get('location'), '/login?next=/patterns');
    assert.strictEqual((await fetch(s.base + '/login', { redirect: 'manual' })).status, 200);
    const l = await s.call('POST', '/api/auth/login', { body: { email: 'admin@example.org', password: ADMIN.ADMIN_PASSWORD } });
    const cookie = String(l.res.headers.get('set-cookie')).split(';')[0];
    const ok = await fetch(s.base + '/patterns', { headers: { cookie }, redirect: 'manual' });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.headers.get('cache-control'), 'no-store');
    assert.ok((await ok.text()).includes('Case patterns'));
  } finally { await s.close(); }
});
