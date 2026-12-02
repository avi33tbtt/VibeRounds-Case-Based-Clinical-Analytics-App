'use strict';
// Checks for row C2a: GET /api/explorer/patients. No PostgreSQL: the read-only pool is a recording stub.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const S = require('../server');
const { auth } = require('../security');

const quiet = { log() {}, warn() {}, error() {} };
const PW = 'a very long password';
const ENV = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: PW, IMPORT_PASSWORD: 'imp' };
const SUFFIX_Q = /information_schema\.tables/;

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

async function setup({ suffixes = ['demo', 'demo_2', 'other'], rows = [], fail = false } = {}) {
  const store = memAuth(), events = [], calls = [];
  const never = { query: async () => { throw new Error('the main pool must not be used'); }, connect: async () => { throw new Error('no db'); } };
  const ro = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (fail) throw new Error('boom: secret detail');
    return SUFFIX_Q.test(sql) ? { rows: suffixes.map(suffix => ({ suffix })) } : { rows };
  } };
  const app = S.createApp({ pool: never, env: ENV, logger: quiet, authStore: store, auditStore: { async init() {}, async append(e) { events.push(e); } }, readonlyPool: ro });
  await app.locals.auth.ready();
  await store.createUser({ email: 'noperm@example.org', hash: await auth.pure.hashPassword(PW), role: 'viewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async email => (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie').split(';')[0];
  const cookies = { admin: await login('admin@example.org'), viewer: await login('noperm@example.org') };
  const get = async (p, actor = 'admin') => { const res = await fetch(base + p, { headers: actor ? { cookie: cookies[actor] } : {} }); let json = null; try { json = await res.json(); } catch (e) { /* none */ } return { status: res.status, json }; };
  return { get, calls, events, close: () => new Promise(r => srv.close(r)) };
}

test('selftest passes when run as a program', () => {
  assert.match(execFileSync(process.execPath, [path.join(__dirname, '..', 'explorer.js'), '--selftest'], { encoding: 'utf8' }), /all checks passed/);
});

test('list: reads through the read-only pool, returns basic columns and case keys, no birth date', async () => {
  const rows = [{ patient_id: 'p1', gender: 'female', age_years: 41, batch: 'demo', in_multiple_batches: false, total: '2' }, { patient_id: 'p 2', gender: null, age_years: null, batch: 'demo', in_multiple_batches: true, total: '2' }];
  const s = await setup({ rows });
  try {
    const r = await s.get('/api/explorer/patients?batchId=demo');
    assert.strictEqual(r.status, 200); assert.strictEqual(r.json.scope, 'batch:demo'); assert.deepStrictEqual(r.json.batches, ['demo']); assert.strictEqual(r.json.total, 2);
    assert.strictEqual(r.json.patients[0].caseKey, 'batch:demo/p1'); assert.strictEqual(r.json.patients[0].ageYears, 41);
    assert.strictEqual(r.json.patients[1].caseKey, null); assert.strictEqual(r.json.patients[1].basketable, false);
    assert.ok(!JSON.stringify(r.json).match(/birth|json_content/i));
    assert.deepStrictEqual(Object.keys(r.json.patients[0]).sort(), ['ageYears', 'basketable', 'batch', 'caseKey', 'codedPct', 'counts', 'dateRange', 'datedPct', 'gender', 'inMultipleBatches', 'modeFit', 'narrativePct', 'patientId']);
    const g = await s.get('/api/explorer/patients?batchGroup=demo'); assert.deepStrictEqual(g.json.batches, ['demo', 'demo_2']);
    assert.ok(s.calls.at(-1).sql.includes('"fhir_patient_demo_2"') && !s.calls.at(-1).sql.includes('other'));
  } finally { await s.close(); }
});

test('filters and paging go in as bound parameters; hostile text never reaches the SQL', async () => {
  const s = await setup();
  try {
    const evil = encodeURIComponent("x'; DROP TABLE fhir_patient_demo;--");
    const r = await s.get(`/api/explorer/patients?batchId=demo&q=${evil}&gender=MALE&ageMin=18&ageMax=65&limit=7&offset=14`);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.json.total, 0); assert.deepStrictEqual(r.json.patients, []);
    const c = s.calls.at(-1); assert.ok(!/DROP|MALE|male/i.test(c.sql));
    assert.deepStrictEqual(c.params, ["%x'; DROP TABLE fhir\\_patient\\_demo;--%", 'male', 18, 65, 7, 14]);
  } finally { await s.close(); }
});

test('bad input is 400 before any database call; unknown batch is 404; a database error is 500 with no detail', async () => {
  const s = await setup();
  try {
    for (const q of ['', '?batchId=a&batchGroup=b', '?batchId=demo&limit=999', '?batchId=demo&gender=zzz', '?batchId=demo&ageMin=50&ageMax=40', '?batchId=demo&q=1&q=2', '?batchId=___']) {
      const r = await s.get('/api/explorer/patients' + q); assert.strictEqual(r.status, 400, q);
    }
    assert.strictEqual(s.calls.length, 0, 'no database call for refused input');
    assert.strictEqual((await s.get('/api/explorer/patients?batchId=nope')).status, 404);
    assert.strictEqual((await s.get('/api/explorer/patients?batchGroup=zzz')).status, 404);
  } finally { await s.close(); }
  const f = await setup({ fail: true });
  try { const r = await f.get('/api/explorer/patients?batchId=demo'); assert.strictEqual(r.status, 500); assert.ok(!/boom|secret/.test(JSON.stringify(r.json))); } finally { await f.close(); }
});

test('sign-in and permission are required, and every read is audited as phi.list with the query', async () => {
  const s = await setup();
  try {
    assert.strictEqual((await s.get('/api/explorer/patients?batchId=demo', null)).status, 401);
    assert.strictEqual((await s.get('/api/explorer/patients?batchId=demo', 'viewer')).status, 403);
    assert.strictEqual(s.calls.length, 0);
    await s.get('/api/explorer/patients?batchId=demo&q=p1');
    const all = s.events.filter(e => e.action === 'phi.list'), ok = all.filter(e => e.outcome === 'success');
    assert.strictEqual(ok.length, 1, 'one successful read, one audit row'); assert.match(JSON.stringify(ok[0]), /p1/); assert.strictEqual(ok[0].status, 200);
    assert.ok(all.filter(e => e !== ok[0]).every(e => e.outcome !== 'success' && e.status >= 400), 'refused attempts are never recorded as successful reads');
  } finally { await s.close(); }
});

test('a table whose batch name breaks the suffix rule is ignored, not queried and not a server error', async () => {
  const s = await setup({ suffixes: ['demo', 'demo_' + '1'.repeat(40)] });
  try {
    const r = await s.get('/api/explorer/patients?batchGroup=demo');
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.json.batches, ['demo']);
    assert.ok(!s.calls.at(-1).sql.includes('1111'));
  } finally { await s.close(); }
});

test('richness filters and sort: concept, hasDates, hasCodes, sort go in as parameters or fixed words; bad values are 400', async () => {
  const s = await setup();
  try {
    const r = await s.get('/api/explorer/patients?batchId=demo&concept=' + encodeURIComponent("E11'; DROP--") + '&hasDates=true&hasCodes=false&sort=richness');
    assert.strictEqual(r.status, 200);
    const c = s.calls.at(-1);
    assert.ok(!/DROP|E11/i.test(c.sql)); assert.deepStrictEqual(c.params.slice(0, 2), ["e11'; drop--", "%E11'; DROP--%"]);
    assert.match(c.sql, /WHERE dated > 0 AND coded = 0 AND concept_hit ORDER BY n_records DESC/);
    await s.get('/api/explorer/patients?batchId=demo'); assert.ok(!/concept_hit ORDER|ILIKE \$\d+ ESCAPE '\\' OR/.test(s.calls.at(-1).sql), 'no concept work without a concept');
    const before = s.calls.length;
    for (const q of ['hasDates=maybe', 'hasCodes=1', 'sort=name', 'sort=id;DROP', 'concept=' + 'x'.repeat(65)]) assert.strictEqual((await s.get('/api/explorer/patients?batchId=demo&' + q)).status, 400, q);
    assert.strictEqual(s.calls.length, before, 'no database call for refused input');
  } finally { await s.close(); }
});
