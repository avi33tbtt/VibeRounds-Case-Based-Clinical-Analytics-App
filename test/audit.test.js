// Checks for row B2b: audit wiring. In-memory audit store with the real hash chain; no database needed.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');
const { audit } = require('../security');
const { hashRow, GENESIS, verifyChain } = audit.pure;

const quiet = { log() {}, warn() {}, error() {} };
const ADMIN = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'a very long password', IMPORT_PASSWORD: 'imp' };

function memAudit() {
  const rows = [];
  return { rows,
    async init() {},
    async append(r) { const prev = rows.length ? rows[rows.length - 1].row_hash : GENESIS; rows.push(Object.assign({ id: rows.length + 1, prev_hash: prev, row_hash: hashRow(prev, r) }, JSON.parse(JSON.stringify(r)))); },
    async list(f, limit) { return rows.filter(r => !f.action || r.action.startsWith(f.action)).sort((a, b) => b.id - a.id).slice(0, limit).map(r => JSON.parse(JSON.stringify(r))); },
    async facets() { return { actions: [], actors: [] }; },
    async chain(after, limit) { return rows.filter(r => r.id > after).slice(0, limit).map(r => JSON.parse(JSON.stringify(r))); } };
}
function memAuth() {
  const users = [], sessions = new Map();
  return { async init() {}, async purgeExpired() {}, async countUsers() { return users.length; },
    async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; },
    async setPassword(id, hash) { users.find(u => u.id === id).password_hash = hash; }, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); },
    async findSession(th) { const id = sessions.get(th); const u = users.find(x => x.id === id); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); },
    async deleteUserSessions(id, except) { for (const [k, v] of sessions) if (v === id && k !== except) sessions.delete(k); } };
}
const pool = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('no db'); } };

async function serve() {
  const store = memAudit();
  const app = S.createApp({ pool, env: ADMIN, logger: quiet, authStore: memAuth(), auditStore: store });
  await app.locals.audit.ready(); await app.locals.auth.ready();
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, { body, cookie, headers = {} } = {}) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, json, res };
  };
  return { store, app, call, close: () => new Promise(r => srv.close(r)) };
}

test('case, phi and llm routes classify to the planned audit actions', () => {
  const c = (m, p) => audit.pure.classify(m, p);
  assert.strictEqual(c('GET', '/api/explorer/patients').action, 'phi.list');
  assert.strictEqual(c('GET', '/api/explorer/patient').action, 'phi.view');
  assert.strictEqual(c('GET', '/api/cases').category, 'phi');
  assert.deepStrictEqual(['POST /api/cases', 'PUT /api/cases/3', 'DELETE /api/cases/3'].map(x => c(...x.split(' ')).action), ['case.create', 'case.update', 'case.delete']);
  assert.strictEqual(c('POST', '/api/case-analytics/run').action, 'case.run');
  assert.strictEqual(c('POST', '/api/templates/run').action, 'case.template_run');
  assert.strictEqual(c('POST', '/api/case-file/check').action, 'case.file_check');
  assert.strictEqual(c('POST', '/api/report').action, 'case.report_build');
  assert.strictEqual(c('POST', '/api/report/case-set').action, 'case.report_build');
  assert.strictEqual(c('POST', '/api/llm/consent').action, 'llm.consent');
  assert.strictEqual(c('GET', '/api/llm/status').action, 'data.view');   // F2a2
  assert.strictEqual(c('GET', '/api/enrichment/proposals').action, 'data.view');   // G2b3a
  assert.strictEqual(c('POST', '/api/query/run').action, 'case.query_run');   // S34.22b
  assert.strictEqual(c('POST', '/api/llm/case/preview').action, 'llm.preview');
  for (const p of ['/api/llm/case/ask', '/api/llm/case/summary', '/api/llm/insights', '/api/llm/next-steps', '/api/llm/explore/continue']) assert.ok(c('POST', p).ignore, p + ' is recorded by llm.js, not by the request rule');
  assert.deepStrictEqual(['start', 'stop', 'review'].map(x => c('POST', '/api/llm/explore/' + x).action), ['llm.explore_start', 'llm.explore_stop', 'llm.explore_review']);   // F6a3, F6a5: own rules
});

test('rows are written for sign-in, refusals, schema init and deletes, and the chain verifies', async () => {
  const s = await serve();
  try {
    assert.strictEqual((await s.call('GET', '/api/db-info')).status, 401);
    const l = await s.call('POST', '/api/auth/login', { body: { email: 'admin@example.org', password: ADMIN.ADMIN_PASSWORD } });
    const cookie = l.res.headers.get('set-cookie').split(';')[0];
    const h = { 'x-import-password': 'imp' };
    assert.strictEqual((await s.call('DELETE', '/api/batches/nobatch', { cookie, headers: h })).status !== 401, true);
    await s.call('POST', '/api/init-schema', { cookie, headers: h, body: {} });
    await s.call('GET', '/api/cases', { cookie });                       // route not built yet (404) but unknown reads are not hidden
    await s.app.locals.audit.flush();
    const actions = s.store.rows.map(r => r.action);
    for (const a of ['server.start', 'access.unauthenticated', 'login.success', 'batch.delete', 'schema.init']) assert.ok(actions.includes(a), 'missing ' + a + ' in ' + actions.join(','));
    const del = s.store.rows.find(r => r.action === 'batch.delete');
    assert.strictEqual(del.actor_email, 'admin@example.org'); assert.strictEqual(del.details.target, 'nobatch');
    assert.ok(s.store.rows.some(r => r.action === 'phi.case_list'), 'case list read is audited as a PHI read');
    const v = await verifyChain(s.store);
    assert.strictEqual(v.ok, true); assert.ok(v.checked >= 5);
    const ver = await s.call('GET', '/api/audit/verify', { cookie });
    assert.strictEqual(ver.status, 200); assert.strictEqual(ver.json.ok, true);
    assert.strictEqual((await s.call('GET', '/api/audit/verify')).status, 401, 'audit viewer needs sign-in');
    // tampering is detected
    s.store.rows[1].action = 'tampered';
    assert.strictEqual((await verifyChain(s.store)).ok, false);
  } finally { await s.close(); }
});

test('request bodies, passwords and patient ids in bodies never reach the audit log', async () => {
  const s = await serve();
  try {
    const l = await s.call('POST', '/api/auth/login', { body: { email: 'admin@example.org', password: ADMIN.ADMIN_PASSWORD } });
    const cookie = l.res.headers.get('set-cookie').split(';')[0];
    await s.call('POST', '/api/case-analytics/run', { cookie, body: { id: 'snapshot', mode: 'v2', cases: ['PATIENT-SECRET-1', 'PATIENT-SECRET-2'], args: { x: 1 } } });
    await s.app.locals.audit.flush();
    const text = JSON.stringify(s.store.rows);
    assert.ok(!text.includes('PATIENT-SECRET'), 'patient ids in a body must not be stored');
    assert.ok(!text.includes(ADMIN.ADMIN_PASSWORD), 'no password stored');
    const run = s.store.rows.find(r => r.action === 'case.run');
    assert.ok(run && run.details.cases === 2 && run.details.analytic === 'snapshot');
  } finally { await s.close(); }
});
