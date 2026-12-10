'use strict';
// S3.10c2a: an installed pathway is used by the app only while it is on. Unit level (market-active, loadTemplates) and on the real server (GET /api/templates).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const S = require('../server');
const T = require('../template-routes');
const M = require('../market-install');
const A = require('../market-active');
const { auth } = require('../security');
const { loadMarketplace } = require('../connectome/marketplace/reader');

const quiet = { log() {}, warn() {}, error() {} };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'templates', 'generic.json'), 'utf8'));
const NEW = { ...base, key: 'market-new', title: 'Installed new pathway' };                 // a key the app does not have
const SAME = { ...base, title: 'Generic, Marketplace version' };                           // the built-in key `generic`, other title
const BADA = { ...base, key: 'market-bad', steps: [{ analytic: 'no-such-analytic', params: {}, modes: ['v1'], optional: false }] };   // unknown analytic
const DRAFT = { ...base, key: 'market-draft', status: 'draft' };

function marketplace(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-src-')), files = [];
  for (const c of contents) {
    const p = `fhir/case/pathways/${c.key}.json`, b = Buffer.from(JSON.stringify(c, null, 2));
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), b);
    files.push({ path: p, role: 'template', sha256: sha(b), bytes: b.length });
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ format: 'ccis-market/1', entries: [] }));
  fs.writeFileSync(path.join(dir, 'fhir', 'manifest.json'), JSON.stringify({ format: 'vibe-market-fhir/1', files }));
  return dir;
}
const who = { by: 'Dr A', at: '2026-12-10T08:00:00Z' };
async function installed(contents, ids, on = true) {
  const src = marketplace(contents), data = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-data-')), env = { MARKET_DATA_DIR: data };
  const p = A.paths(env), mp = await loadMarketplace(src);
  let st = M.emptyInstalled();
  for (const id of ids) { st = M.installItem(st, mp, { kind: 'pathway', id }, who, { copiesDir: p.copies }); if (!on) st = M.setOn(st, { kind: 'pathway', id }, false, who); }
  M.saveInstalled(p.file, st);
  return { env, p, st };
}
const keys = () => T.loadTemplates().templates.map(t => t.key);
const titleOf = k => T.loadTemplates().templates.find(t => t.key === k).title;
test.afterEach(() => T.setActive(() => ({ pathways: [], problems: [] })));

test('nothing installed: the built-in templates only', () => {
  T.setActive(() => A.active({ MARKET_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'ma-none-')) }));
  assert.ok(!keys().includes('market-new')); assert.strictEqual(T.loadTemplates().errors.length, 0);
});

test('on: an installed pathway is used; off: it is not; on again: it is; removed: it is not', async () => {
  const { env, p, st } = await installed([NEW], ['market-new']);
  T.setActive(() => A.active(env));
  assert.ok(keys().includes('market-new')); assert.strictEqual(titleOf('market-new'), 'Installed new pathway');
  let s = M.setOn(st, { kind: 'pathway', id: 'market-new' }, false, who); M.saveInstalled(p.file, s);
  assert.ok(!keys().includes('market-new'), 'off: not used');
  s = M.setOn(s, { kind: 'pathway', id: 'market-new' }, true, who); M.saveInstalled(p.file, s);
  assert.ok(keys().includes('market-new'));
  s = M.removeItem(s, { kind: 'pathway', id: 'market-new' }, who); M.saveInstalled(p.file, s);
  assert.ok(!keys().includes('market-new'), 'removed: not used');
});

test('an installed pathway with a built-in key replaces it only while on', async () => {
  const { env, p, st } = await installed([SAME], ['generic']);
  T.setActive(() => A.active(env));
  assert.strictEqual(titleOf('generic'), 'Generic, Marketplace version'); assert.strictEqual(keys().filter(k => k === 'generic').length, 1);
  M.saveInstalled(p.file, M.setOn(st, { kind: 'pathway', id: 'generic' }, false, who));
  assert.strictEqual(titleOf('generic'), base.title, 'off: the built-in is back');
});

test('an altered copy is left out and said; the other items and the built-ins still work', async () => {
  const { env, p } = await installed([NEW, SAME], ['market-new', 'generic']);
  T.setActive(() => A.active(env));
  const f = path.join(p.copies, 'pathway', fs.readdirSync(path.join(p.copies, 'pathway')).find(n => n.startsWith('market-new.')));
  fs.appendFileSync(f, ' ');
  const r = T.loadTemplates();
  assert.ok(!r.templates.some(t => t.key === 'market-new'));
  assert.ok(r.errors.some(e => e.file === 'marketplace:market-new' && /checksum/.test(e.error)));
  assert.strictEqual(r.templates.find(t => t.key === 'generic').title, 'Generic, Marketplace version');
});

test('an invalid or draft installed pathway is reported and left out; built-ins are unaffected', async () => {
  const { env } = await installed([BADA, DRAFT], ['market-bad', 'market-draft']);
  T.setActive(() => A.active(env));
  const r = T.loadTemplates();
  assert.ok(!r.templates.some(t => /^market-/.test(t.key)));
  assert.deepStrictEqual(r.errors.map(e => e.file).sort(), ['marketplace:market-bad', 'marketplace:market-draft']);
  assert.ok(r.templates.some(t => t.key === 'generic'));
});

test('a damaged installed list uses nothing and says so', async () => {
  const { env, p } = await installed([NEW], ['market-new']);
  fs.writeFileSync(p.file, '{not json');
  const a = A.active(env); assert.deepStrictEqual(a.pathways, []); assert.match(a.problems[0].error, /damaged/);
});

test('a custom folder is not touched by installed items', async () => {
  const { env } = await installed([NEW], ['market-new']); T.setActive(() => A.active(env));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-dir-')); fs.copyFileSync(path.join(__dirname, '..', 'templates', 'generic.json'), path.join(dir, 'generic.json'));
  assert.deepStrictEqual(T.loadTemplates(dir).templates.map(t => t.key), ['generic']);
});

test('real server: GET /api/templates lists an installed pathway only while it is on', async t => {
  const src = marketplace([NEW]), data = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-srv-')), users = [], sessions = new Map();
  const store = { async init() {}, async purgeExpired() {}, async countUsers() { return users.length; }, async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; }, async setPassword() {}, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); }, async findSession(th) { const u = users.find(x => x.id === sessions.get(th)); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
  const env = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'a very long password', IMPORT_PASSWORD: 'imp', MARKET_DATA_DIR: data, MARKETPLACE_DIR: src };
  const app = S.createApp({ pool: { query: async () => ({ rows: [] }) }, env, logger: quiet, authStore: store, auditStore: { async init() {}, async append() {} } });
  await app.locals.auth.ready();
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); t.after(() => new Promise(r => srv.close(r)));
  const b = `http://127.0.0.1:${srv.address().port}`;
  const login = await fetch(b + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.org', password: 'a very long password' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const call = async (m, p, body) => (await fetch(b + p, { method: m, headers: { 'content-type': 'application/json', cookie }, body: m === 'GET' ? undefined : JSON.stringify(body || {}) })).json();
  const listed = async () => (await call('GET', '/api/templates')).templates.map(x => x.key);
  await call('POST', '/api/market/sync');
  assert.ok(!(await listed()).includes('market-new'), 'synced is not installed');
  await call('POST', '/api/market/install', { kind: 'pathway', id: 'market-new' });
  assert.ok((await listed()).includes('market-new'), 'on');
  await call('POST', '/api/market/off', { kind: 'pathway', id: 'market-new' });
  assert.ok(!(await listed()).includes('market-new'), 'off');
  await call('POST', '/api/market/on', { kind: 'pathway', id: 'market-new' });
  assert.ok((await listed()).includes('market-new'), 'on again');
  await call('POST', '/api/market/remove', { kind: 'pathway', id: 'market-new' });
  assert.ok(!(await listed()).includes('market-new'), 'removed');
});
