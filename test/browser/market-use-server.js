'use strict';
if (process.env.NODE_TEST_CONTEXT) process.exit(0);   // `node --test` also starts this helper server, which never ends; only the .check.py scripts run it
// Starts the real app (in-memory sign-in, fake pool, a Marketplace in a temp folder offering one valid pathway) for test/browser/market-use.check.py. Prints one JSON line.
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const S = require('../../server');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'templates', 'generic.json'), 'utf8'));
const FILES = { 'fhir/case/pathways/market-new.json': { ...base, key: 'market-new', title: 'Installed new pathway', status: 'starter' } };
const src = fs.mkdtempSync(path.join(os.tmpdir(), 'use-src-')), data = fs.mkdtempSync(path.join(os.tmpdir(), 'use-data-')), files = [];
for (const [p, c] of Object.entries(FILES)) { const b = Buffer.from(JSON.stringify(c, null, 2)); fs.mkdirSync(path.dirname(path.join(src, p)), { recursive: true }); fs.writeFileSync(path.join(src, p), b); files.push({ path: p, role: 'template', sha256: sha(b), bytes: b.length }); }
fs.writeFileSync(path.join(src, 'index.json'), JSON.stringify({ format: 'ccis-market/1', entries: [] }));
fs.writeFileSync(path.join(src, 'fhir', 'manifest.json'), JSON.stringify({ format: 'vibe-market-fhir/1', files }));
const users = [], sessions = new Map();
const store = { async init() {}, async purgeExpired() {}, async countUsers() { return users.length; }, async findByEmail(e) { return users.find(u => u.email === e) || null; },
  async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; }, async setPassword() {}, async touchLogin() {},
  async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); }, async findSession(th) { const u = users.find(x => x.id === sessions.get(th)); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
  async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
(async () => {
  const env = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'a very long password', IMPORT_PASSWORD: 'imp', MARKET_DATA_DIR: data, MARKETPLACE_DIR: src };
  const app = S.createApp({ pool: { query: async () => ({ rows: [] }) }, env, logger: { log() {}, warn() {}, error() {} }, authStore: store, auditStore: { async init() {}, async append() {} } });
  await app.locals.auth.ready();
  app.listen(0, '127.0.0.1', function () { console.log(JSON.stringify({ port: this.address().port, data, src })); });
})();
