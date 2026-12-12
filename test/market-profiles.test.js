'use strict';
// S3.10c2b: an installed profile is used by the app only while it is on (disease-profile.js loadProfiles, case-summary.js glanceSections, GET /api/templates errors).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const S = require('../server');
const P = require('../disease-profile');
const T = require('../template-routes');
const M = require('../market-install');
const A = require('../market-active');
const Sum = require('../case-summary');
const { loadMarketplace } = require('../connectome/marketplace/reader');

const quiet = { log() {}, warn() {}, error() {} };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const rd = f => JSON.parse(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
const htn = rd('profiles/htn.json'), htnT = rd('templates/htn-comprehensive.json');
const PATH = { ...htnT, key: 'htn-market-path', title: 'Installed hypertension pathway' };            // a template key the app does not have
const NEW = { ...htn, key: 'htn-market', title: 'Hypertension, installed', template: 'htn-market-path' };
const SAME = { ...htn, title: 'Hypertension, Marketplace version' };                                    // the built-in key `htn`
const RIVAL = { ...htn, key: 'htn-second', title: 'A second profile for the same template' };         // template already has `htn`
const BAD = { ...htn, key: 'htn-bad', template: 'htn-market-path', threshold: 7 };                       // a field that is not allowed (CD-8)
const NOTPL = { ...htn, key: 'htn-lost', template: 'no-such-template' };

const who = { by: 'Dr A', at: '2026-12-10T08:00:00Z' };
function marketplace(items) {   // items: [{ kind: 'pathway' | 'profile', content }]
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-src-')), files = [];
  for (const { kind, content } of items) {
    const p = `fhir/case/${kind === 'pathway' ? 'pathways' : 'profiles'}/${content.key}.json`, b = Buffer.from(JSON.stringify(content, null, 2));
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), b);
    files.push({ path: p, role: kind === 'pathway' ? 'template' : 'profile', sha256: sha(b), bytes: b.length });
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ format: 'ccis-market/1', entries: [] }));
  fs.mkdirSync(path.join(dir, 'fhir'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'fhir', 'manifest.json'), JSON.stringify({ format: 'vibe-market-fhir/1', files }));
  return dir;
}
async function installed(items) {
  const src = marketplace(items), data = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-data-')), env = { MARKET_DATA_DIR: data };
  const p = A.paths(env), mp = await loadMarketplace(src);
  let st = M.emptyInstalled();
  for (const { kind, content } of items) st = M.installItem(st, mp, { kind, id: content.key }, who, { copiesDir: p.copies });
  M.saveInstalled(p.file, st);
  return { env, p, st, src };
}
const keys = () => P.loadProfiles().map(x => x.key);
const titleOf = k => P.loadProfiles().find(x => x.key === k).title;
const point = env => { P.setActive(() => A.active(env)); T.setActive(() => A.active(env)); };
test.afterEach(() => { P.setActive(() => ({ pathways: [], profiles: [], problems: [] })); T.setActive(() => ({ pathways: [], problems: [] })); });

test('nothing installed: the built-in profiles only', () => {
  point({ MARKET_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'mp-none-')) });
  assert.deepStrictEqual(keys(), ['ckd', 'dm2-htn', 'dm2', 'htn']); assert.deepStrictEqual(P.loadProfilesChecked().errors, []);
});

test('on: an installed profile is used; off: it is not; on again: it is; removed: it is not', async () => {
  const { env, p, st } = await installed([{ kind: 'pathway', content: PATH }, { kind: 'profile', content: NEW }]);
  point(env);
  assert.ok(keys().includes('htn-market')); assert.strictEqual(titleOf('htn-market'), 'Hypertension, installed');
  let s = M.setOn(st, { kind: 'profile', id: 'htn-market' }, false, who); M.saveInstalled(p.file, s);
  assert.ok(!keys().includes('htn-market'), 'off: not used');
  s = M.setOn(s, { kind: 'profile', id: 'htn-market' }, true, who); M.saveInstalled(p.file, s);
  assert.ok(keys().includes('htn-market'));
  s = M.removeItem(s, { kind: 'profile', id: 'htn-market' }, who); M.saveInstalled(p.file, s);
  assert.ok(!keys().includes('htn-market'), 'removed: not used'); assert.deepStrictEqual(P.loadProfilesChecked().errors, []);
});

test('an installed profile with a built-in key replaces it only while on', async () => {
  const { env, p, st } = await installed([{ kind: 'profile', content: SAME }]);
  point(env);
  assert.strictEqual(titleOf('htn'), 'Hypertension, Marketplace version'); assert.strictEqual(keys().filter(k => k === 'htn').length, 1);
  M.saveInstalled(p.file, M.setOn(st, { kind: 'profile', id: 'htn' }, false, who));
  assert.strictEqual(titleOf('htn'), htn.title, 'off: the built-in is back');
});

test('the report summary follows the switch: used while on, nothing for that template when off', async () => {
  const { env, p, st } = await installed([{ kind: 'pathway', content: PATH }, { kind: 'profile', content: NEW }]);
  point(env);
  const step = { analytic: 'htn-bp-control', status: 'done', result: { sections: [{ id: 'overview', kind: 'table', cols: ['Case', 'Latest day', 'Latest systolic', 'Latest diastolic'], rows: [['c1', '2024-01-01', 140, 90]] }] } };
  const run = () => Sum.glanceSections([step], { mode: 'v4', cases: ['c1'], template: 'htn-market-path' });
  assert.deepStrictEqual(run()[0].rows[0], ['c1', 'Blood pressure (mmHg)', '140/90', '2024-01-01', Sum.FOUND]);
  M.saveInstalled(p.file, M.setOn(st, { kind: 'profile', id: 'htn-market' }, false, who));
  assert.deepStrictEqual(run(), [], 'off: no profile for that template');
  assert.strictEqual(Sum.glanceSections([step], { mode: 'v4', cases: ['c1'], template: 'htn-comprehensive' })[0].rows.length, 4, 'built-in report unchanged');
});

test('an altered copy is left out and said; the others and the built-ins still work', async () => {
  const { env, p } = await installed([{ kind: 'pathway', content: PATH }, { kind: 'profile', content: NEW }, { kind: 'profile', content: SAME }]);
  point(env);
  const f = path.join(p.copies, 'profile', fs.readdirSync(path.join(p.copies, 'profile')).find(n => n.startsWith('htn-market.')));
  fs.appendFileSync(f, ' ');
  const r = P.loadProfilesChecked();
  assert.ok(!r.profiles.some(x => x.key === 'htn-market'));
  assert.ok(r.errors.some(e => e.file === 'marketplace:htn-market' && /checksum/.test(e.error)));
  assert.strictEqual(r.profiles.find(x => x.key === 'htn').title, 'Hypertension, Marketplace version');
  assert.ok(r.profiles.some(x => x.key === 'dm2'));
});

test('an invalid profile, a second profile for a template and an unknown template are reported and left out', async () => {
  const { env } = await installed([{ kind: 'pathway', content: PATH }, { kind: 'profile', content: BAD }, { kind: 'profile', content: RIVAL }, { kind: 'profile', content: NOTPL }]);
  point(env);
  const r = P.loadProfilesChecked();
  assert.deepStrictEqual(r.profiles.map(x => x.key), ['ckd', 'dm2-htn', 'dm2', 'htn']);
  assert.deepStrictEqual(r.errors.map(e => e.file).sort(), ['marketplace:htn-bad', 'marketplace:htn-lost', 'marketplace:htn-second']);
  assert.match(r.errors.find(e => e.file === 'marketplace:htn-second').error, /already has the profile htn/);
});

test('a profile for an installed pathway needs that pathway to be on', async () => {
  const { env, p, st } = await installed([{ kind: 'pathway', content: PATH }, { kind: 'profile', content: NEW }]);
  point(env); assert.ok(keys().includes('htn-market'));
  M.saveInstalled(p.file, M.setOn(st, { kind: 'pathway', id: 'htn-market-path' }, false, who));
  assert.ok(!keys().includes('htn-market')); assert.ok(P.loadProfilesChecked().errors.some(e => e.file === 'marketplace:htn-market'));
});

test('a damaged installed list uses nothing and says so', async () => {
  const { env, p } = await installed([{ kind: 'profile', content: SAME }]);
  fs.writeFileSync(p.file, '{not json'); point(env);
  assert.strictEqual(titleOf('htn'), htn.title); assert.match(P.loadProfilesChecked().errors[0].error, /damaged/);
});

test('real server: an installed profile is used only while on, and a left-out one is said in GET /api/templates', async t => {
  const src = marketplace([{ kind: 'pathway', content: PATH }, { kind: 'profile', content: SAME }]), data = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-srv-')), users = [], sessions = new Map();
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
  const call = async (m, p2, body) => (await fetch(b + p2, { method: m, headers: { 'content-type': 'application/json', cookie }, body: m === 'GET' ? undefined : JSON.stringify(body || {}) })).json();
  await call('POST', '/api/market/sync');
  await call('POST', '/api/market/install', { kind: 'profile', id: 'htn' });
  assert.strictEqual(titleOf('htn'), 'Hypertension, Marketplace version', 'on: used');
  await call('POST', '/api/market/off', { kind: 'profile', id: 'htn' });
  assert.strictEqual(titleOf('htn'), htn.title, 'off: built-in back');
  await call('POST', '/api/market/on', { kind: 'profile', id: 'htn' });
  assert.strictEqual(titleOf('htn'), 'Hypertension, Marketplace version');
  const f = path.join(data, 'copies', 'profile', fs.readdirSync(path.join(data, 'copies', 'profile'))[0]); fs.appendFileSync(f, ' ');
  const list = await call('GET', '/api/templates');
  assert.ok(list.errors.some(e => e.file === 'marketplace:htn' && /checksum/.test(e.error)), 'said in the template list errors');
  assert.strictEqual(titleOf('htn'), htn.title, 'altered copy left out');
  await call('POST', '/api/market/remove', { kind: 'profile', id: 'htn' });
  assert.strictEqual(titleOf('htn'), htn.title); assert.ok(!(await call('GET', '/api/templates')).errors.some(e => e.file === 'marketplace:htn'));
});
