'use strict';
// S3.08b: POST /api/case-file/check on the real server (in-memory auth store, fake pool): the answer, the refusals, and that nothing is written or logged from the file.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const S = require('../server');

const quiet = { log() {}, warn() {}, error() {} };
const ADMIN = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'a very long password' };
const bundle = n => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'emr-bundles', `${n}.json`), 'utf8'));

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

async function serve(t, extraEnv = {}) {
  const queries = [], audit = [];
  const pool = { query: async (q) => { queries.push(String(q && q.text || q)); return { rows: [] }; } };
  const app = S.createApp({ pool, env: { ...ADMIN, IMPORT_PASSWORD: 'imp', ...extraEnv }, logger: quiet, authStore: memStore(), auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  await app.locals.auth.ready();
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const post = (p, body, cookie, raw) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: raw !== undefined ? raw : JSON.stringify(body) });
  const login = await post('/api/auth/login', { email: ADMIN.ADMIN_EMAIL, password: ADMIN.ADMIN_PASSWORD });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  return { post, cookie, queries, audit };
}
const URL = '/api/case-file/check';

test('signed in, one Bundle: the profiles that suit it come back (draft slices need SLICES_DEMO)', async t => {
  const s = await serve(t, { SLICES_DEMO: 'true' });
  const r = await s.post(URL, bundle('pt-dm2htn-c'), s.cookie), j = await r.json();
  assert.strictEqual(r.status, 200); assert.strictEqual(j.success, true);
  assert.deepStrictEqual(j.result.profiles.map(p => `${p.key}:${p.fit}`), ['dm2:complete', 'dm2-htn:complete', 'htn:complete']);
  const f = await (await s.post(URL, bundle('pt-fever-d'), s.cookie)).json();
  assert.strictEqual(f.result.noMatchingProfile, true);
});

test('without SLICES_DEMO the draft slices say nothing', async t => {
  const s = await serve(t);
  const j = await (await s.post(URL, bundle('pt-dm2-a'), s.cookie)).json();
  assert.strictEqual(j.result.noMatchingProfile, true);
});

test('refusals: not signed in, not a Bundle, many patients, bad JSON, too large', async t => {
  const s = await serve(t, { SLICES_DEMO: 'true' });
  assert.strictEqual((await s.post(URL, bundle('pt-dm2-a'))).status, 401);
  const nb = await s.post(URL, { resourceType: 'Patient', id: 'x' }, s.cookie);
  assert.deepStrictEqual([nb.status, (await nb.json()).code], [400, 'NOT_A_BUNDLE']);
  const two = bundle('pt-dm2-a'); two.entry.push({ resource: { resourceType: 'Patient', id: 'second' } });
  const mp = await s.post(URL, two, s.cookie);
  assert.deepStrictEqual([mp.status, (await mp.json()).code], [400, 'MANY_PATIENTS']);
  const bj = await s.post(URL, null, s.cookie, '{not json');
  assert.deepStrictEqual([bj.status, (await bj.json()).code], [400, 'BAD_JSON']);
  const big = bundle('pt-dm2-a'); big.padding = 'x'.repeat(2 * 1024 * 1024 + 10);
  const tl = await s.post(URL, big, s.cookie);
  assert.deepStrictEqual([tl.status, (await tl.json()).code], [413, 'TOO_LARGE']);
});

test('nothing is written and nothing from the file is logged or audited', async t => {
  const s = await serve(t, { SLICES_DEMO: 'true' });
  const b = bundle('pt-dm2htn-c'); b.entry.find(e => e.resource.resourceType === 'Patient').resource.name = [{ family: 'Zzsecretfamily' }];
  const before = s.queries.length;
  await s.post(URL, b, s.cookie);
  await new Promise(r => setTimeout(r, 100));
  assert.ok(!s.queries.slice(before).some(q => /insert|update|delete|create|drop|alter|truncate/i.test(q)), 'no write query');
  assert.ok(s.audit.some(a => a.action === 'case.file_check'));
  assert.doesNotMatch(JSON.stringify(s.audit), /Zzsecretfamily|cond-dm2|obs-/);
});

test('S7.09b4: the answer also says which analytics specs the file can feed (draft only with SLICES_DEMO)', async t => {
  const d = await serve(t, { SLICES_DEMO: 'true' });
  const j = await (await d.post(URL, bundle('pt-dm2htn-c'), d.cookie)).json();
  assert.strictEqual(j.specs.format, 'case-spec-check/1');
  assert.deepStrictEqual(j.specs.specs.map(s => [s.id, s.state, s.draft]), [['dm.hba1c-recency', 'ready', true]]);
  assert.deepStrictEqual(j.result.profiles.map(p => p.key), ['dm2', 'dm2-htn', 'htn']);   // the profile answer is unchanged
  const f = await (await d.post(URL, bundle('pt-fever-d'), d.cookie)).json();
  assert.deepStrictEqual(f.specs.specs.map(s => s.state), ['missing']);
  const n = await serve(t);
  const k = await (await n.post(URL, bundle('pt-dm2htn-c'), n.cookie)).json();
  assert.deepStrictEqual([k.specs.demo, k.specs.specs.map(s => s.state)], [false, ['missing']]);
  const bad = await n.post(URL, { resourceType: 'Patient' }, n.cookie);
  assert.strictEqual(bad.status, 400);
  const text = JSON.stringify(j.specs);
  assert.ok(!/pt-dm2htn-c|Synthetic/.test(text));
});
