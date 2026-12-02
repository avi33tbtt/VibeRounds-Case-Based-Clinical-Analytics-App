'use strict';
// Checks for row C4a: /api/cases (validation, permission, owner scoping, audit). No PostgreSQL: both pools are recording stubs.
// The real-database round trip is in test/cases-db.test.js.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const S = require('../server');
const { auth } = require('../security');

const quiet = { log() {}, warn() {}, error() {} };
const PW = 'a very long password';
const ENV = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: PW, IMPORT_PASSWORD: 'imp' };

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

// main: the case_sets pool (records every query); ro: the read-only pool (answers the suffix list and the patient lookup)
async function setup({ have = ['p1', 'p2'], suffixes = ['demo', 'demo_2'], mainRows = [], failMain = false, count = 0 } = {}) {
  const store = memAuth(), events = [], main = [], ro = [];
  const mainPool = { query: async (sql, params) => { main.push({ sql, params }); if (failMain) throw new Error('secret detail: password=hunter2'); if (/COUNT\(\*\)/.test(sql)) return { rows: [{ n: count }] }; return { rows: mainRows }; }, connect: async () => { throw new Error('no db'); } };
  const roPool = { query: async (sql, params) => { ro.push({ sql, params }); if (/information_schema/.test(sql)) return { rows: suffixes.map(suffix => ({ suffix })) }; return { rows: have.filter(id => params[0].includes(id)).map(patient_id => ({ patient_id })) }; } };
  const app = S.createApp({ pool: mainPool, env: ENV, logger: quiet, authStore: store, auditStore: { async init() {}, async append(e) { events.push(e); } }, readonlyPool: roPool });
  await app.locals.auth.ready();
  const hash = await auth.pure.hashPassword(PW);
  await store.createUser({ email: 'noperm@example.org', hash, role: 'viewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async email => (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie').split(';')[0];
  const cookies = { admin: await login('admin@example.org'), viewer: await login('noperm@example.org') };
  const call = async (method, p, body, actor = 'admin') => {
    const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(actor ? { cookie: cookies[actor] } : {}) }, body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch (e) { /* none */ } return { status: res.status, json };
  };
  return { call, main, ro, events, close: () => new Promise(r => srv.close(r)) };
}
const inserts = s => s.main.filter(c => /INSERT|UPDATE|DELETE/.test(c.sql));

test('selftest passes when run as a program', () => {
  assert.match(execFileSync(process.execPath, [path.join(__dirname, '..', 'cases.js'), '--selftest'], { encoding: 'utf8' }), /all checks passed/);
});

test('every case route needs sign-in and app access, and never reaches a pool without it', async () => {
  const s = await setup();
  try {
    for (const [m, p] of [['GET', '/api/cases'], ['POST', '/api/cases'], ['GET', '/api/cases/1'], ['PUT', '/api/cases/1'], ['DELETE', '/api/cases/1']]) {
      assert.strictEqual((await s.call(m, p, {}, null)).status, 401, `${m} ${p} anonymous`);
      assert.strictEqual((await s.call(m, p, {}, 'viewer')).status, 403, `${m} ${p} no permission`);
    }
    assert.strictEqual(s.main.length + s.ro.length, 0);
  } finally { await s.close(); }
});

test('bad input is refused with 400 before any database work', async () => {
  const s = await setup();
  try {
    const ok = { name: 'A', keys: ['batch:demo/p1'] };
    const bad = [['POST', '/api/cases', { ...ok, name: '' }], ['POST', '/api/cases', { keys: ok.keys }], ['POST', '/api/cases', { ...ok, context: { mode: 'v9' } }], ['POST', '/api/cases', { ...ok, context: 'x' }],
      ['POST', '/api/cases', { name: 'A' }], ['POST', '/api/cases', { name: 'A', keys: [] }], ['POST', '/api/cases', { name: 'A', keys: ['batch:demo/p1', 'group:demo/p2'] }],
      ['POST', '/api/cases', { name: 'A', keys: Array.from({ length: 21 }, (_, i) => 'batch:demo/p' + i) }], ['POST', '/api/cases', [1, 2]], ['POST', '/api/cases', { name: 'A', keys: ["batch:demo/p1'; DROP TABLE case_sets;--"] }],
      ['PUT', '/api/cases/1', {}], ['PUT', '/api/cases/abc', { name: 'x' }], ['PUT', '/api/cases/0', { name: 'x' }], ['PUT', '/api/cases/1', { name: ' ' }], ['PUT', '/api/cases/1', { keys: [] }], ['PUT', '/api/cases/1', { context: { zzz: 1 } }],
      ['GET', '/api/cases/1e3'], ['GET', '/api/cases/-5'], ['DELETE', '/api/cases/x']];
    for (const [m, p, b] of bad) { const r = await s.call(m, p, b); assert.strictEqual(r.status, 400, `${m} ${p} ${JSON.stringify(b)} -> ${r.status}`); assert.strictEqual(r.json.success, false); }
    assert.strictEqual(s.main.length + s.ro.length, 0, 'no query was made');
  } finally { await s.close(); }
});

test('create: patient lookup uses the read-only pool, case_sets uses the main pool, owner id and values are bound parameters', async () => {
  const row = { id: 7, name: 'Review', batch_scope: 'group:demo', patient_ids: ['p1', 'p2'], context: { mode: 'v2' }, created_at: new Date(0), updated_at: new Date(0) };
  const s = await setup({ mainRows: [row] });
  try {
    const r = await s.call('POST', '/api/cases', { name: ' Review ', keys: ['group:demo/p1', 'group:demo/p2', 'group:demo/p1'], context: { mode: 'v2' } });
    assert.strictEqual(r.status, 201, JSON.stringify(r.json)); assert.strictEqual(r.json.case.id, 7); assert.deepStrictEqual(r.json.case.keys, ['group:demo/p1', 'group:demo/p2']);
    const look = s.ro.find(c => /DISTINCT patient_id/.test(c.sql));
    assert.ok(look.sql.includes('"fhir_patient_demo"') && look.sql.includes('"fhir_patient_demo_2"') && !look.sql.includes('p1'), 'group covers both batches; ids are not in the text');
    assert.deepStrictEqual(look.params, [['p1', 'p2']]);
    assert.ok(!s.main.some(c => /fhir_patient_|information_schema/.test(c.sql)), 'main pool never reads patient tables');
    const ins = inserts(s); assert.strictEqual(ins.length, 1); assert.ok(!/Review|p1/.test(ins[0].sql), 'values are not pasted into the SQL');
    assert.deepStrictEqual(ins[0].params.slice(0, 4), ['Review', 1, 'group:demo', ['p1', 'p2']]);   // owner 1 = the admin user of this setup
    assert.strictEqual(ins[0].params[4], '{"mode":"v2"}');
  } finally { await s.close(); }
});

test('create: a missing patient id or a missing scope stops before the insert', async () => {
  const s = await setup({ have: ['p1'] });
  try {
    const r = await s.call('POST', '/api/cases', { name: 'A', keys: ['batch:demo/p1', 'batch:demo/zz'] });
    assert.strictEqual(r.status, 400); assert.match(r.json.error, /1 patient id\(s\) not found in batch:demo: zz/);
    const n = await s.call('POST', '/api/cases', { name: 'A', keys: ['batch:nope/p1'] }); assert.strictEqual(n.status, 404);
    assert.strictEqual(inserts(s).length, 0);
  } finally { await s.close(); }
});

test('read, update and delete carry the owner id, and another owner gets 404', async () => {
  const s = await setup();    // main pool answers every case_sets query with no rows: "not yours or not there"
  try {
    for (const [m, p, b] of [['GET', '/api/cases/5'], ['PUT', '/api/cases/5', { name: 'x' }], ['DELETE', '/api/cases/5']]) { const r = await s.call(m, p, b); assert.strictEqual(r.status, 404, `${m}`); }
    const q = s.main.filter(c => /case_sets/.test(c.sql)); assert.strictEqual(q.length, 3);
    for (const c of q) { assert.match(c.sql, /owner_id IS NOT DISTINCT FROM \$\d/); assert.strictEqual(c.params[0], 5); assert.strictEqual(c.params[1], 1); }
    assert.strictEqual(inserts(s).length, 1, 'only the DELETE statement ran; the PUT stopped at the ownership check');
  } finally { await s.close(); }
});

test('list is scoped to the owner and does not carry patient ids; a database error gives a generic message', async () => {
  const row = { id: 1, name: 'A', batch_scope: 'batch:demo', patient_ids: ['p1', 'p2'], created_at: new Date(0), updated_at: new Date(0) };
  const s = await setup({ mainRows: [row] });
  try {
    const r = await s.call('GET', '/api/cases'); assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json.cases, [{ id: 1, name: 'A', scope: 'batch:demo', patientCount: 2, createdAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z' }]);
    assert.deepStrictEqual(s.main[0].params, [1]);
  } finally { await s.close(); }
  const e = await setup({ failMain: true });
  try {
    const r = await e.call('GET', '/api/cases'); assert.strictEqual(r.status, 500); assert.ok(!JSON.stringify(r.json).includes('hunter2'), 'no database detail leaks');
    const c = await e.call('DELETE', '/api/cases/4'); assert.strictEqual(c.status, 500); assert.ok(!JSON.stringify(c.json).includes('hunter2'));
  } finally { await e.close(); }
});

test('audit: list is a PHI read, create and delete are case actions', async () => {
  const s = await setup({ mainRows: [{ id: 3, name: 'A', batch_scope: 'batch:demo', patient_ids: ['p1'], context: null, created_at: new Date(0), updated_at: new Date(0) }] });
  try {
    await s.call('GET', '/api/cases'); await s.call('POST', '/api/cases', { name: 'A', keys: ['batch:demo/p1'] }); await s.call('DELETE', '/api/cases/3');
    const acts = s.events.map(e => e.action); for (const a of ['phi.case_list', 'case.create', 'case.delete']) assert.ok(acts.includes(a), a + ' in ' + acts.join(','));
  } finally { await s.close(); }
});

test('a user can keep at most 200 case sets: the 201st is refused with 409 and nothing is inserted', async () => {
  const full = await setup({ count: 200 });
  try { const r = await full.call('POST', '/api/cases', { name: 'A', keys: ['batch:demo/p1'] }); assert.strictEqual(r.status, 409); assert.strictEqual(inserts(full).length, 0); } finally { await full.close(); }
  const ok = await setup({ count: 199, mainRows: [{ id: 1, name: 'A', batch_scope: 'batch:demo', patient_ids: ['p1'], context: null, created_at: new Date(0), updated_at: new Date(0) }] });
  try { assert.strictEqual((await ok.call('POST', '/api/cases', { name: 'A', keys: ['batch:demo/p1'] })).status, 201); } finally { await ok.close(); }
});
