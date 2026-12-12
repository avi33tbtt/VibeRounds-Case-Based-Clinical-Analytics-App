// Checks for row B4d1: synthetic routes. No database needed; the pool is a stub that must never be touched.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');
const { auth } = require('../security');
const { buildDemoPack } = require('../demo-pack');

const quiet = { log() {}, warn() {}, error() {} };
const PW = 'a very long password';
const ENV = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: PW, IMPORT_PASSWORD: 'imp' };
const pool = { query: async () => { throw new Error('database must not be used'); }, connect: async () => { throw new Error('no db'); } };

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

async function setup() {
  const store = memAuth(), events = [];
  const app = S.createApp({ pool, env: ENV, logger: quiet, authStore: store, auditStore: { async init() {}, async append(e) { events.push(e); } }, readonlyPool: pool });
  await app.locals.auth.ready();
  await store.createUser({ email: 'reviewer@example.org', hash: await auth.pure.hashPassword(PW), role: 'reviewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async email => (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie').split(';')[0];
  const cookies = { admin: await login('admin@example.org'), reviewer: await login('reviewer@example.org') };
  const call = async (method, path, actor, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(actor ? { cookie: cookies[actor] } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, json };
  };
  return { call, events, close: () => new Promise(r => srv.close(r)) };
}

test('profiles lists default plus the eight case profiles', async () => {
  const s = await setup();
  try {
    const r = await s.call('GET', '/api/synthetic/profiles', 'admin');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json.profiles, ['default', 'rich-chronic', 'sparse', 'text-only', 'inpatient', 'no-dates', 'dm2-htn', 'ckd', 'dm2', 'htn']);
    assert.strictEqual(r.json.limits.count.max, 200);
    assert.deepStrictEqual(r.json.codings, ['full', 'partial', 'none', 'dx_only']);
  } finally { await s.close(); }
});

test('generate: same seed gives the same bundle, bundle is synthetic-tagged, nothing is written to the database', async t => {
  const s = await setup();
  try {
    const body = { profile: 'sparse', count: 3, seed: 'abc', years: 2 };
    // Records end at "now": hold the clock still so two requests a second apart still compare equal.
    const Real = global.Date, now = Real.now();
    global.Date = class extends Real { constructor(...x) { if (x.length) super(...x); else super(now); } static now() { return now; } };
    t.after(() => { global.Date = Real; });
    const a = await s.call('POST', '/api/synthetic/generate', 'admin', body), b = await s.call('POST', '/api/synthetic/generate', 'admin', body);
    assert.strictEqual(a.status, 200);
    assert.ok(a.json.bundle.entry.length > 0);
    assert.strictEqual(a.json.bundle.meta.tag[0].code, 'synthetic');
    assert.strictEqual(a.json.summary.profile, 'sparse');
    assert.strictEqual(a.json.summary.seed, 'abc');
    assert.strictEqual(a.json.summary.years, 2);
    assert.strictEqual(a.json.bundle.entry.filter(e => e.resource.resourceType === 'Patient').length, 3);
    assert.deepStrictEqual(a.json.bundle, b.json.bundle);
    const d = await s.call('POST', '/api/synthetic/generate', 'admin', {});
    assert.strictEqual(d.status, 200, 'defaults work');
  } finally { await s.close(); }
});

test('generate refuses bad input with 400 (count over 200, years, profile, seed length)', async () => {
  const s = await setup();
  try {
    for (const body of [{ count: 201 }, { count: 0 }, { count: 'x' }, { count: 1.5 }, { years: 21 }, { years: 0 }, { profile: 'nope' }, { profile: '__proto__' }, { seed: 'x'.repeat(61) }]) {
      const r = await s.call('POST', '/api/synthetic/generate', 'admin', body);
      assert.strictEqual(r.status, 400, JSON.stringify(body)); assert.strictEqual(r.json.success, false);
    }
    assert.strictEqual((await s.call('POST', '/api/synthetic/generate', 'admin', { count: 200, years: 1, profile: 'sparse' })).status, 200, 'count 200 is allowed');
  } finally { await s.close(); }
});

test('generate: coding option is applied, echoed in the summary, and bad values get 400', async () => {
  const s = await setup();
  try {
    const gen = body => s.call('POST', '/api/synthetic/generate', 'admin', { count: 8, years: 3, seed: 'cod', ...body });
    const full = await gen({ coding: 'full' }), none = await gen({ coding: 'none' }), dx = await gen({ coding: 'dx_only' }), part = await gen({ coding: 'partial' });
    for (const r of [full, none, dx, part]) assert.strictEqual(r.status, 200);
    assert.strictEqual(none.json.summary.coding, 'none');
    assert.strictEqual(full.json.summary.uncoded, undefined, 'full: nothing uncoded');
    assert.strictEqual(none.json.summary.uncoded.share_pct, 100, 'none: every coded record loses its code');
    assert.strictEqual(dx.json.summary.uncoded.uncoded.dx, 0, 'dx_only keeps diagnoses coded');
    assert.ok(dx.json.summary.uncoded.uncoded.rx > 0, 'dx_only strips drugs');
    assert.ok(part.json.summary.uncoded.share_pct > 0 && part.json.summary.uncoded.share_pct < 100, 'partial: some');
    assert.strictEqual((await gen({})).json.summary.coding, undefined, 'no coding unless asked');
    assert.strictEqual((await gen({ coding: '' })).status, 200, 'empty means not asked');
    for (const bad of ['banana', 'FULL ', 5, {}, '__proto__']) assert.strictEqual((await gen({ coding: bad })).status, 400, JSON.stringify(bad));
  } finally { await s.close(); }
});

test('demo-pack returns buildDemoPack() unchanged', async () => {
  const s = await setup();
  try {
    const r = await s.call('POST', '/api/synthetic/demo-pack', 'admin', {});
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json.bundle, buildDemoPack().bundle);
    assert.deepStrictEqual(r.json.cases, buildDemoPack().cases);
    assert.strictEqual(r.json.cases.length, 6);
  } finally { await s.close(); }
});

test('demo-pack: includeDm2Htn true adds the 7th case; any other value leaves the six', async () => {
  const s = await setup();
  try {
    const on = await s.call('POST', '/api/synthetic/demo-pack', 'admin', { includeDm2Htn: true });
    assert.strictEqual(on.status, 200); assert.strictEqual(on.json.cases.length, 7);
    assert.deepStrictEqual(on.json.bundle, buildDemoPack({ includeDm2Htn: true }).bundle);
    assert.deepStrictEqual(on.json.cases, buildDemoPack({ includeDm2Htn: true }).cases);
    for (const v of ['true', 1, 'yes', false]) assert.strictEqual((await s.call('POST', '/api/synthetic/demo-pack', 'admin', { includeDm2Htn: v })).json.cases.length, 6, String(v));
  } finally { await s.close(); }
});

test('permission and audit: reviewer and anonymous are refused; admin calls are audited', async () => {
  const s = await setup();
  try {
    for (const [m, p] of [['GET', '/api/synthetic/profiles'], ['POST', '/api/synthetic/generate'], ['POST', '/api/synthetic/demo-pack']]) {
      assert.strictEqual((await s.call(m, p, 'reviewer', m === 'POST' ? {} : undefined)).status, 403, 'reviewer ' + p);
      assert.strictEqual((await s.call(m, p, null, m === 'POST' ? {} : undefined)).status, 401, 'anon ' + p);
    }
    assert.strictEqual(auth.pure.requiredPermission('GET', '/api/synthetic/profiles'), 'data:import');
    assert.strictEqual(auth.pure.requiredPermission('POST', '/api/synthetic/demo-pack'), 'data:import');
    s.events.length = 0;
    await s.call('POST', '/api/synthetic/generate', 'admin', { count: 1 });
    await s.call('POST', '/api/synthetic/demo-pack', 'admin', {});
    await new Promise(r => setTimeout(r, 50));
    const acts = s.events.map(e => e.action);
    assert.ok(acts.includes('synthetic.generate') && acts.includes('synthetic.demo_pack'), 'audited: ' + acts.join(','));
  } finally { await s.close(); }
});
