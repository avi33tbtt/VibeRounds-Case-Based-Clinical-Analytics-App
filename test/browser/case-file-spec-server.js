'use strict';
if (process.env.NODE_TEST_CONTEXT) process.exit(0);   // `node --test` also starts this helper server, which never ends; only the .check.py scripts run it
// Starts the real app (in-memory sign-in, fake pool) for test/browser/case-file-spec.check.py. Argument: demo | nodemo (SLICES_DEMO). Prints one JSON line.
const S = require('../../server');
const demo = process.argv[2] === 'demo';
const users = [], sessions = new Map();
const store = { async init() {}, async purgeExpired() {}, async countUsers() { return users.length; }, async findByEmail(e) { return users.find(u => u.email === e) || null; },
  async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; }, async setPassword() {}, async touchLogin() {},
  async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); }, async findSession(th) { const u = users.find(x => x.id === sessions.get(th)); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
  async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
(async () => {
  const env = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'a very long password', IMPORT_PASSWORD: 'imp', ...(demo ? { SLICES_DEMO: 'true' } : {}) };
  const app = S.createApp({ pool: { query: async () => ({ rows: [] }) }, env, logger: { log() {}, warn() {}, error() {} }, authStore: store, auditStore: { async init() {}, async append() {} } });
  await app.locals.auth.ready();
  app.listen(0, '127.0.0.1', function () { console.log(JSON.stringify({ port: this.address().port })); });
})();
