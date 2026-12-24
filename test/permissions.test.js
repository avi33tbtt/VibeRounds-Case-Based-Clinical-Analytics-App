// Checks for row B2d: permission matrix. Every route the app registers is listed in POLICY below, and each is called as
// four actors: anonymous, a signed-in user whose role has no permissions ("viewer"), a reviewer, and an admin.
// A NEW route that is not in POLICY fails the test, so no route can ship without a decision. No database needed.
process.env.EHR_BASE_URL = 'http://127.0.0.1:9';   // the EHR test route is called with an empty body: keep any outbound attempt on a closed loopback port
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');
const { auth } = require('../security');

const quiet = { log() {}, warn() {}, error() {} };
const PW = 'a very long password';
const ENV = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: PW, IMPORT_PASSWORD: 'imp' };

// public: no sign-in needed | me: own 401 | app (includes change-password): needs app:access | app: needs app:access | admin: needs '*' | page: html page, redirects when anonymous
const POLICY = {
  'GET /login': 'public', 'GET /llm-browser.js': 'public', 'GET /patterns': 'page', 'GET /llm-payload-browser.js': 'public', 'GET /llm-prepare-browser.js': 'public', 'GET /llm-explore-browser.js': 'public', 'GET /enrichment-propose-browser.js': 'public', 'GET /llm-recommend-browser.js': 'public', 'GET /llm-nextsteps-browser.js': 'public', 'GET /ai-consent-browser.js': 'public', 'GET /ai-audit-browser.js': 'public', 'GET /llm-evidence-browser.js': 'public', 'GET /result-check-browser.js': 'public', 'GET /llm-case-load-browser.js': 'public', 'GET /llm-case-browser.js': 'public', 'GET /llm-query-browser.js': 'public', 'GET /output-key-insights.js': 'public', 'GET /import-core.js': 'public', 'GET /import-ui.js': 'public', 'GET /case-file-ui.js': 'public', 'GET /market-ui.js': 'public', 'GET /market-forms-ui.js': 'public', 'GET /case-forms-ui.js': 'public', 'GET /patient-graph.js': 'public', 'GET /patient-graph-view.js': 'public', 'GET /section-fold.js': 'public', 'GET /insight-prompt.js': 'public', 'GET /terminology-data.js': 'public', 'POST /api/auth/login': 'public', 'POST /api/auth/logout': 'public', 'GET /api/auth/me': 'me',
  'POST /api/auth/change-password': 'app',
  'GET /api/audit': 'admin', 'GET /api/audit/facets': 'admin', 'GET /api/audit/verify': 'admin', 'GET /api/audit/export.csv': 'admin',
  'POST /api/ai/audit': 'app',
  'GET /api/db-info': 'app', 'GET /api/db-overview': 'app', 'GET /api/explorer/patients': 'app', 'GET /api/explorer/patient': 'app', 'GET /api/populations/:value/case-sets': 'app',
  'GET /api/templates': 'app', 'POST /api/templates/suggest': 'app', 'POST /api/case-file/check': 'app', 'GET /api/market/items': 'admin', 'GET /api/market/forms': 'admin', 'GET /api/market/forms/file': 'admin', 'POST /api/market/forms/install': 'admin', 'POST /api/market/forms/on': 'admin', 'POST /api/market/forms/off': 'admin', 'POST /api/market/forms/remove': 'admin', 'POST /api/market/sync': 'admin', 'POST /api/market/install': 'admin', 'POST /api/market/on': 'admin', 'POST /api/market/off': 'admin', 'POST /api/market/remove': 'admin', 'POST /api/market/disease/install': 'admin', 'POST /api/market/disease/on': 'admin', 'POST /api/market/disease/off': 'admin', 'POST /api/market/disease/remove': 'admin', 'POST /api/templates/run': 'app', 'GET /api/forms': 'app', 'POST /api/forms/fill': 'app', 'POST /api/report': 'app', 'POST /api/report/case-set': 'app', 'POST /api/enrichment/propose/prepare': 'app', 'POST /api/enrichment/propose/store': 'app', 'PUT /api/enrichment/:domain/decision': 'app', 'POST /api/enrichment/bulk-approve': 'app', 'GET /api/enrichment/proposals': 'app', 'GET /api/enrichment/coverage': 'app', 'POST /api/query/run': 'app', 'GET /api/templates/user': 'app', 'POST /api/templates/user': 'app', 'PUT /api/templates/user/:id': 'app', 'GET /api/case-analytics/catalog': 'app', 'POST /api/case-analytics/run': 'app', 'POST /api/case-analytics/compare': 'app', 'POST /api/case-analytics/multi': 'app', 'POST /api/case-analytics/compare-cases': 'app', 'POST /api/case-drill': 'app', 'GET /api/cases': 'app', 'POST /api/cases': 'app', 'POST /api/cases/handoff': 'app', 'GET /api/cases/:id': 'app', 'GET /api/cases/:id/readiness': 'app', 'PUT /api/cases/:id': 'app', 'DELETE /api/cases/:id': 'app', 'GET /api/lab-ranges': 'app', 'POST /api/lab-ranges': 'app', 'DELETE /api/lab-ranges/:id': 'app', 'POST /api/lab-ranges/settings': 'app', 'GET /api/lab-ranges/export.csv': 'app', 'POST /api/lab-ranges/import': 'app', 'GET /api/lab-units': 'app', 'GET /api/saved-outputs': 'app', 'POST /api/saved-outputs': 'app', 'GET /api/saved-outputs/:id': 'app', 'PUT /api/saved-outputs/:id': 'app', 'DELETE /api/saved-outputs/:id': 'app',
  'POST /api/case-vs-cohort': 'app', 'POST /api/case-similar': 'app', 'POST /api/case-expected': 'app', 'POST /api/case-patterns': 'app', 'POST /api/case-run-all': 'app', 'POST /api/case-criteria': 'app', 'POST /api/case-flags': 'app', 'POST /api/case-evidence': 'app', 'POST /api/case-suggestions': 'app', 'POST /api/case-suggestions/decide': 'app', 'GET /api/case-checks': 'app', 'POST /api/case-checks': 'app', 'GET /api/case-checks/:id': 'app', 'PUT /api/case-checks/:id': 'app', 'DELETE /api/case-checks/:id': 'app',
  'POST /api/init-schema': 'admin', 'POST /api/import-fhir': 'admin',
  'GET /api/ehr/info': 'app', 'POST /api/ehr/test': 'admin', 'POST /api/ehr/fetch': 'admin', 'GET /api/ehr/jobs/:id': 'app', 'POST /api/ehr/jobs/:id/cancel': 'admin',
  'GET /api/synthetic/profiles': 'admin', 'POST /api/synthetic/generate': 'admin', 'POST /api/synthetic/demo-pack': 'admin',
  'DELETE /api/batches/:batchId': 'admin', 'DELETE /api/batch-groups/:baseName': 'admin',
  'GET /': 'page', 'GET /index.html': 'page'
};

function memAuth() {
  const users = [], sessions = new Map();
  return { users, async init() {}, async purgeExpired() {}, async countUsers() { return users.length; },
    async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; },
    async setPassword(id, hash) { users.find(u => u.id === id).password_hash = hash; }, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); },
    async findSession(th) { const id = sessions.get(th); const u = users.find(x => x.id === id); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); },
    async deleteUserSessions(id, except) { for (const [k, v] of sessions) if (v === id && k !== except) sessions.delete(k); } };
}
const pool = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('no db'); } };

function routesOf(app) {
  const out = [];
  for (const l of (app.router || app._router).stack) {
    if (!l.route) continue;
    for (const p of [].concat(l.route.path)) for (const m of Object.keys(l.route.methods)) out.push(`${m.toUpperCase()} ${p}`);
  }
  return out;
}

async function setup() {
  const store = memAuth();
  const app = S.createApp({ pool, env: ENV, logger: quiet, authStore: store, auditStore: { async init() {}, async append() {} }, readonlyPool: pool });
  await app.locals.auth.ready();
  const hash = await auth.pure.hashPassword(PW);
  await store.createUser({ email: 'viewer@example.org', hash, role: 'viewer' });         // not in ROLES: no permissions at all
  await store.createUser({ email: 'reviewer@example.org', hash, role: 'reviewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const send = async (method, path, cookie) => {
    const res = await fetch(base + path, { method, redirect: 'manual', headers: { 'content-type': 'application/json', 'x-import-password': 'imp', ...(cookie ? { cookie } : {}) }, body: ['POST', 'PUT'].includes(method) ? '{}' : undefined });
    let json = null; try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, code: json && json.code, location: res.headers.get('location') };
  };
  const login = async email => {
    const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) });
    assert.strictEqual(res.status, 200, 'login ' + email); return res.headers.get('set-cookie').split(';')[0];
  };
  const cookies = { anon: null, viewer: await login('viewer@example.org'), reviewer: await login('reviewer@example.org'), admin: await login('admin@example.org') };
  return { app, send, cookies, close: () => new Promise(r => srv.close(r)) };
}

const blockedByGate = r => (r.status === 401 && r.code === 'AUTH_REQUIRED') || (r.status === 403 && r.code === 'FORBIDDEN');

test('every registered route has an entry in POLICY (and POLICY has no stale entries)', async () => {
  const s = await setup();
  try {
    const routes = routesOf(s.app);
    assert.deepStrictEqual(routes.filter(r => !POLICY[r]), [], 'routes with no permission decision: add them to POLICY');
    assert.deepStrictEqual(Object.keys(POLICY).filter(k => !routes.includes(k)), [], 'POLICY entries for routes that no longer exist');
  } finally { await s.close(); }
});

test('permission matrix: route x actor', async () => {
  const s = await setup();
  try {
    const miss = [];
    // logout kills the session it is called with, so it goes last
    const entries = Object.entries(POLICY).sort(([a], [b]) => (a === 'POST /api/auth/logout') - (b === 'POST /api/auth/logout'));
    for (const [key, kind] of entries) {
      const [method, tpl] = key.split(' ');
      const p = tpl.replace(/:[A-Za-z]+/g, 'x');
      for (const actor of ['anon', 'viewer', 'reviewer', 'admin']) {
        const r = await s.send(method, p, s.cookies[actor]);
        let want;                                                                    // expected outcome label
        if (kind === 'public') want = r.status !== 403 && !(r.status === 401 && r.code === 'AUTH_REQUIRED' && actor !== 'anon') ? 'ok' : 'bad';
        else if (kind === 'me') want = actor === 'anon' ? (r.status === 401 ? 'ok' : 'bad') : (r.status === 200 ? 'ok' : 'bad');
        else if (kind === 'page') {
          if (actor === 'anon') want = r.status === 302 && /\/login(?:\?.*)?$/.test(r.location || '') ? 'ok' : 'bad';
          else if (actor === 'viewer') want = r.status === 403 && r.code === 'FORBIDDEN' ? 'ok' : 'bad';
          else want = !blockedByGate(r) && r.status !== 302 ? 'ok' : 'bad';
        } else if (actor === 'anon') want = r.status === 401 && r.code === 'AUTH_REQUIRED' ? 'ok' : 'bad';
        else if (kind === 'signed-in') want = !blockedByGate(r) ? 'ok' : 'bad';
        else if (kind === 'app') want = actor === 'viewer' ? (r.status === 403 && r.code === 'FORBIDDEN' ? 'ok' : 'bad') : (!blockedByGate(r) ? 'ok' : 'bad');
        else if (kind === 'admin') want = actor === 'admin' ? (!blockedByGate(r) ? 'ok' : 'bad') : (r.status === 403 && r.code === 'FORBIDDEN' ? 'ok' : 'bad');
        if (want !== 'ok') miss.push(`${actor} ${key} [${kind}] -> ${r.status} ${r.code || ''}`);
      }
    }
    assert.deepStrictEqual(miss, []);
  } finally { await s.close(); }
});

test('a reviewer cannot import, init the schema or delete batches even with the import password', async () => {
  const s = await setup();
  try {
    for (const [m, p] of [['POST', '/api/import-fhir'], ['POST', '/api/init-schema'], ['DELETE', '/api/batches/demo'], ['DELETE', '/api/batch-groups/demo'], ['POST', '/api/ehr/test'], ['POST', '/api/ehr/fetch'], ['POST', '/api/ehr/jobs/x/cancel'], ['GET', '/api/synthetic/profiles'], ['POST', '/api/synthetic/generate'], ['POST', '/api/synthetic/demo-pack']]) {
      const r = await s.send(m, p, s.cookies.reviewer);
      assert.strictEqual(r.status, 403, `${m} ${p}`); assert.strictEqual(r.code, 'FORBIDDEN');
    }
    assert.strictEqual(auth.pure.requiredPermission('POST', '/api/import-fhir'), 'data:import');
    assert.strictEqual(auth.pure.requiredPermission('DELETE', '/api/batches/demo'), 'data:delete');
    assert.strictEqual(auth.can({ role: 'reviewer' }, 'data:import'), false); assert.strictEqual(auth.can({ role: 'admin' }, 'data:import'), true);
  } finally { await s.close(); }
});
