'use strict';
// S3.10b: /api/market/* on the real server (in-memory auth store, fake pool, a small Marketplace in a temp folder; no network, no database).
// Admin only; nothing installs on its own; a tampered file is refused and the installed list does not change; audit has the action only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const S = require('../server');
const { auth } = require('../security');

const quiet = { log() {}, warn() {}, error() {} };
const PW = 'a very long password';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const FILES = { 'fhir/case/pathways/dm2-comprehensive.json': { key: 'dm2-comprehensive', title: 'Type 2 diabetes comprehensive review', status: 'starter', steps: [] },
  'fhir/case/profiles/dm2.json': { key: 'dm2', title: 'DM2 profile', status: 'draft', version: '0.3.0' } };

function makeMarketplace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-src-')), files = [];
  for (const [p, c] of Object.entries(FILES)) {
    const b = Buffer.from(JSON.stringify(c, null, 2)); fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), b);
    files.push({ path: p, role: p.includes('/pathways/') ? 'template' : 'profile', sha256: sha(b), bytes: b.length });
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ format: 'ccis-market/1', entries: [] }));
  fs.writeFileSync(path.join(dir, 'fhir', 'manifest.json'), JSON.stringify({ format: 'vibe-market-fhir/1', files }));
  return dir;
}
function memStore() {
  const users = [], sessions = new Map();
  return { async init() {}, async purgeExpired() {}, async countUsers() { return users.length; },
    async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; },
    async setPassword(id, hash) { users.find(u => u.id === id).password_hash = hash; }, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); },
    async findSession(th) { const id = sessions.get(th); const u = users.find(x => x.id === id); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
}
async function serve(t) {
  const src = makeMarketplace(), data = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-data-')), audit = [], store = memStore();
  const env = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: PW, IMPORT_PASSWORD: 'imp', MARKET_DATA_DIR: data, MARKETPLACE_DIR: src };
  const app = S.createApp({ pool: { query: async () => ({ rows: [] }) }, env, logger: quiet, authStore: store, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  await app.locals.auth.ready();
  await store.createUser({ email: 'rev@example.org', hash: await auth.pure.hashPassword(PW), role: 'reviewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async email => { const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) }); return r.headers.get('set-cookie').split(';')[0]; };
  const cookies = { admin: await login('admin@example.org'), rev: await login('rev@example.org') };
  const call = async (method, p, cookie, body) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) }); let j = null; try { j = await r.json(); } catch (e) { /* none */ } return { status: r.status, json: j }; };
  const installedFile = path.join(data, 'installed.json');
  return { src, data, audit, cookies, call, installedFile, flush: () => app.locals.audit && app.locals.audit.flush ? app.locals.audit.flush() : new Promise(r => setTimeout(r, 30)) };
}
const ROUTES = [['GET', '/api/market/items'], ['POST', '/api/market/sync'], ['POST', '/api/market/install'], ['POST', '/api/market/on'], ['POST', '/api/market/off'], ['POST', '/api/market/remove']];
const DM2 = { kind: 'profile', id: 'dm2' };

test('not signed in: 401; signed in but not admin: 403; nothing is written', async t => {
  const s = await serve(t);
  for (const [m, p] of ROUTES) {
    assert.strictEqual((await s.call(m, p, null, DM2)).status, 401, `${m} ${p} anonymous`);
    assert.strictEqual((await s.call(m, p, s.cookies.rev, DM2)).status, 403, `${m} ${p} reviewer`);
  }
  assert.ok(!fs.existsSync(s.installedFile) && !fs.existsSync(path.join(s.data, 'cache')), 'no list, no snapshot');
});

test('nothing installs by itself: before a sync there is no copy; after a sync the items are offered, none installed', async t => {
  const s = await serve(t);
  let r = await s.call('GET', '/api/market/items', s.cookies.admin);
  assert.strictEqual(r.status, 409); assert.strictEqual(r.json.code, 'MARKET_NOT_SYNCED'); assert.deepStrictEqual(r.json.installed, []);
  r = await s.call('POST', '/api/market/sync', s.cookies.admin);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.status, 'first');
  assert.deepStrictEqual(r.json.offered.map(o => `${o.kind}:${o.id}:${o.installed}:${o.draft}`), ['pathway:dm2-comprehensive:false:true', 'profile:dm2:false:true']);
  assert.deepStrictEqual(r.json.installed, []);
  r = await s.call('GET', '/api/market/items', s.cookies.admin);
  assert.strictEqual(r.status, 200); assert.ok(r.json.offered.every(o => o.installed === false));
  assert.ok(!fs.existsSync(s.installedFile), 'the list was never written');
});

test('install, off, on, remove: who and when recorded; audit holds the action only', async t => {
  const s = await serve(t);
  await s.call('POST', '/api/market/sync', s.cookies.admin);
  let r = await s.call('POST', '/api/market/install', s.cookies.admin, DM2);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.installed.length, 1);
  const i = r.json.installed[0]; assert.strictEqual(i.by, 'admin@example.org'); assert.match(i.at, /Z$/); assert.strictEqual(i.on, true); assert.strictEqual(i.version, '0.3.0'); assert.strictEqual(i.draft, true);
  assert.strictEqual(r.json.offered.find(o => o.id === 'dm2').installed, true);
  r = await s.call('POST', '/api/market/off', s.cookies.admin, DM2); assert.strictEqual(r.json.installed[0].on, false);
  r = await s.call('POST', '/api/market/on', s.cookies.admin, DM2); assert.strictEqual(r.json.installed[0].on, true);
  r = await s.call('POST', '/api/market/remove', s.cookies.admin, DM2); assert.deepStrictEqual(r.json.installed, []);
  const saved = JSON.parse(fs.readFileSync(s.installedFile, 'utf8'));
  assert.deepStrictEqual(saved.history.map(h => h.action), ['install', 'on'.replace('on', 'off'), 'on', 'remove']);
  assert.ok(saved.history.every(h => h.by === 'admin@example.org'));
  await s.flush();
  const acts = s.audit.map(a => a.action).filter(a => /^market\./.test(a));
  assert.deepStrictEqual(acts, ['market.sync', 'market.install', 'market.off', 'market.on', 'market.remove']);
  assert.ok(!JSON.stringify(s.audit.filter(a => /^market\./.test(a))).includes('dm2'), 'the item named in the body is not in the audit');
});

test('refusals in fixed words: bad item, not offered, not installed', async t => {
  const s = await serve(t);
  await s.call('POST', '/api/market/sync', s.cookies.admin);
  let r = await s.call('POST', '/api/market/install', s.cookies.admin, { kind: 'rule', id: 'x' }); assert.strictEqual(r.status, 400); assert.strictEqual(r.json.code, 'BAD_ITEM');
  r = await s.call('POST', '/api/market/install', s.cookies.admin, { kind: 'profile', id: '../x' }); assert.strictEqual(r.status, 400);
  r = await s.call('POST', '/api/market/install', s.cookies.admin, { kind: 'profile', id: 'nope' }); assert.strictEqual(r.status, 404); assert.strictEqual(r.json.code, 'NOT_OFFERED');
  r = await s.call('POST', '/api/market/off', s.cookies.admin, DM2); assert.strictEqual(r.status, 404); assert.strictEqual(r.json.code, 'NOT_INSTALLED');
  assert.ok(!fs.existsSync(s.installedFile));
});

test('a tampered file is refused and the installed list does not change', async t => {
  const s = await serve(t);
  await s.call('POST', '/api/market/sync', s.cookies.admin);
  await s.call('POST', '/api/market/install', s.cookies.admin, DM2);
  const before = fs.readFileSync(s.installedFile, 'utf8');
  // 1. the synced copy is altered on disk: listing and installing both stop, the installed list stays as it was
  const snap = fs.readdirSync(path.join(s.data, 'cache', 'marketplace'))[0];
  fs.appendFileSync(path.join(s.data, 'cache', 'marketplace', snap, 'fhir/case/pathways/dm2-comprehensive.json'), ' ');
  let r = await s.call('GET', '/api/market/items', s.cookies.admin);
  assert.strictEqual(r.status, 409); assert.strictEqual(r.json.code, 'MARKET_UNVERIFIED'); assert.strictEqual(r.json.installed.length, 1);
  assert.ok(!('offered' in r.json), 'nothing from the tampered copy is offered');
  r = await s.call('POST', '/api/market/install', s.cookies.admin, { kind: 'pathway', id: 'dm2-comprehensive' });
  assert.strictEqual(r.status, 409); assert.strictEqual(r.json.code, 'MARKET_UNVERIFIED');
  assert.strictEqual(fs.readFileSync(s.installedFile, 'utf8'), before, 'installed list unchanged');
  assert.ok(!fs.existsSync(path.join(s.data, 'copies', 'pathway')), 'no copy kept for the refused item');
});

test('a tampered source is refused at sync; the earlier snapshot stays', async t => {
  const s = await serve(t);
  await s.call('POST', '/api/market/sync', s.cookies.admin);
  const snaps = () => fs.readdirSync(path.join(s.data, 'cache', 'marketplace'));
  const was = snaps();
  fs.appendFileSync(path.join(s.src, 'fhir/case/profiles/dm2.json'), ' ');
  const r = await s.call('POST', '/api/market/sync', s.cookies.admin);
  assert.strictEqual(r.status, 409); assert.strictEqual(r.json.code, 'MARKET_UNVERIFIED');
  assert.deepStrictEqual(snaps(), was); assert.ok(!fs.existsSync(s.installedFile));
});

test('an unreachable Marketplace is said in words and changes nothing', async t => {
  const s = await serve(t);
  fs.rmSync(s.src, { recursive: true });
  const r = await s.call('POST', '/api/market/sync', s.cookies.admin);
  assert.strictEqual(r.status, 502); assert.strictEqual(r.json.code, 'MARKET_UNREACHABLE'); assert.ok(!fs.existsSync(s.installedFile));
});

test('D2: one entry per disease; its switch changes the pathway and the profile together', async t => {
  const s = await serve(t);
  const path2 = 'fhir/case/profiles/dm2.json', bytes = Buffer.from(JSON.stringify({ ...FILES[path2], template: 'dm2-comprehensive' }, null, 2));
  fs.writeFileSync(path.join(s.src, path2), bytes);
  const mf = path.join(s.src, 'fhir/manifest.json'), m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  Object.assign(m.files.find(f => f.path === path2), { sha256: sha(bytes), bytes: bytes.length }); fs.writeFileSync(mf, JSON.stringify(m));
  const post = (name, body = { id: 'dm2' }, cookie = s.cookies.admin) => s.call('POST', '/api/market/disease/' + name, cookie, body);
  const flags = r => r.json.installed.map(i => `${i.kind}:${i.on}`);
  let r = await s.call('POST', '/api/market/sync', s.cookies.admin);
  assert.deepStrictEqual(r.json.diseases.map(d => [d.id, d.pathway, d.installed, d.on]), [['dm2', 'dm2-comprehensive', false, false]]);
  for (const n of ['install', 'on', 'off', 'remove']) assert.strictEqual((await post(n, { id: 'dm2' }, s.cookies.rev)).status, 403, n);
  assert.strictEqual((await post('on')).status, 404, 'not installed yet');
  r = await post('install'); assert.deepStrictEqual(flags(r), ['pathway:true', 'profile:true']); assert.strictEqual(r.json.diseases[0].on, true);
  r = await post('off'); assert.deepStrictEqual(flags(r), ['pathway:false', 'profile:false']);
  r = await post('on'); assert.deepStrictEqual(flags(r), ['pathway:true', 'profile:true']);
  r = await s.call('POST', '/api/market/off', s.cookies.admin, DM2); assert.strictEqual(r.json.diseases[0].partly, true, 'one item switched alone is said');
  r = await post('off'); assert.deepStrictEqual(flags(r), ['pathway:false', 'profile:false']);
  r = await post('remove'); assert.deepStrictEqual(r.json.installed, []);
  assert.strictEqual((await post('install', { id: 'nosuch' })).status, 404);
  assert.strictEqual((await post('install', {})).status, 400);
  await s.flush();
  assert.ok(['market.install', 'market.on', 'market.off', 'market.remove'].every(a => s.audit.some(x => x.action === a)), 'audited under the same actions');
});
