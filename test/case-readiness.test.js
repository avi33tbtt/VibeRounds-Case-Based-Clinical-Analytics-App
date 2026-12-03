'use strict';
// Checks for row C5b: GET /api/cases/:id/readiness. No PostgreSQL for the logic: both pools are recording stubs. One real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');
const { auth } = require('../security');
const { buildReadiness } = require('../cases');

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
// one explorer list row (the shape buildListSql returns); `o` overrides
const row = (patient_id, o = {}) => ({ patient_id, gender: 'female', age_years: 40, batch: 'demo', in_multiple_batches: false, n_dx: 1, n_ob: 0, n_rx: 0, n_en: 0, n_al: 0, n_pr: 0, n_im: 0,
  codable: 1, coded: 1, datable: 1, dated: 1, n_records: 1, texted: 1, coded_dated: 1, first_date: '2020-01-01', last_date: '2020-02-01', total: 1, ...o });
const FULL = row('p1'), TEXT = row('p2', { coded: 0, dated: 0, coded_dated: 0 }), NODATES = row('p3', { dated: 0, coded_dated: 0, texted: 0 });
const SET = { id: 7, name: 'Review', batch_scope: 'batch:demo', patient_ids: ['p1', 'p2', 'p3', 'ghost'], context: null, created_at: new Date(), updated_at: new Date() };

async function setup({ sets = [SET], list = [FULL, TEXT, NODATES], suffixes = ['demo'], failMain = false } = {}) {
  const store = memAuth(), events = [], main = [], ro = [];
  const mainPool = { query: async (sql, params) => { main.push({ sql, params }); if (failMain) throw new Error('secret detail: password=hunter2'); return { rows: sets }; }, connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) };
  const roPool = { query: async (sql, params) => { ro.push({ sql, params }); if (/information_schema/.test(sql)) return { rows: suffixes.map(suffix => ({ suffix })) }; return { rows: list }; } };
  const app = S.createApp({ pool: mainPool, env: ENV, logger: quiet, authStore: store, auditStore: { async init() {}, async append(e) { events.push(e); } }, readonlyPool: roPool });
  await app.locals.auth.ready();
  await store.createUser({ email: 'noperm@example.org', hash: await auth.pure.hashPassword(PW), role: 'viewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async email => (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie').split(';')[0];
  const cookies = { admin: await login('admin@example.org'), viewer: await login('noperm@example.org') };
  const get = async (p, actor = 'admin') => { const res = await fetch(base + p, { headers: actor ? { cookie: cookies[actor] } : {} }); let json = null; try { json = await res.json(); } catch (e) { /* none */ } return { status: res.status, json }; };
  return { app, get, main, ro, events, close: () => new Promise(r => srv.close(r)) };
}
const extra = { id: 'all', title: 'All modes', v1: async () => ({}), v3: async () => ({}), v4: async () => ({}) };

test('the route needs sign-in and app access, and reaches no pool without it', async () => {
  const s = await setup(); try {
    assert.strictEqual((await s.get('/api/cases/7/readiness', null)).status, 401);
    assert.strictEqual((await s.get('/api/cases/7/readiness', 'viewer')).status, 403);
    assert.strictEqual(s.main.length + s.ro.length, 0);
  } finally { await s.close(); }
});

test('per mode and analytic: offered, how many cases fit, and why not; orphans are listed and not counted', async () => {
  const s = await setup(); s.app.locals.caseAnalytics.register(extra); try {
    const r = await s.get('/api/cases/7/readiness'); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    const j = r.json, snap = m => j.modes[m].find(a => a.id === 'case-snapshot'), all = m => j.modes[m].find(a => a.id === 'all');
    assert.deepStrictEqual([j.caseSetId, j.scope, j.defaultMode, j.orphans], [7, 'batch:demo', 'v2', ['batch:demo/ghost']]);
    assert.deepStrictEqual(j.cases.map(c => [c.key, c.found, c.v1, c.v2, c.v4]), [['batch:demo/p1', true, true, true, true], ['batch:demo/p2', true, true, false, false], ['batch:demo/p3', true, false, true, false], ['batch:demo/ghost', false, false, false, false]]);
    assert.deepStrictEqual(Object.keys(j.modes), ['v1', 'v2', 'v3', 'v4', 'v5']);
    assert.deepStrictEqual(j.cases.map(c => [c.v3, c.v5]), [[true, true], [true, false], [true, false], [false, false]], 'V3 fits text or codes; V5 needs coded dated records');
    assert.deepStrictEqual([snap('v3').offered, snap('v5').offered, all('v3').offered], [false, false, false]);
    assert.match(snap('v3').reasons[0], /not offered in V3/);
    assert.deepStrictEqual(snap('v2'), { id: 'case-snapshot', title: 'Case snapshot', offered: true, ok: false, ready: 2, total: 3, missing: ['batch:demo/p2'], reasons: ['1 of 3 case(s) have no coded records, so V2 cannot run for them.'] });
    assert.deepStrictEqual([snap('v1').offered, snap('v1').ok, snap('v1').ready, snap('v1').total, snap('v4').offered], [true, false, 2, 3, true]);
    assert.deepStrictEqual(snap('v1').reasons, ['1 of 3 case(s) have no narrative text, so V1 cannot run for them.']);
    assert.deepStrictEqual([snap('v4').ok, snap('v4').ready, snap('v4').total], [false, 1, 3]);
    assert.deepStrictEqual(all('v1').reasons, ['1 of 3 case(s) have no narrative text, so V1 cannot run for them.']);
    assert.deepStrictEqual(all('v4').reasons, ['1 of 3 case(s) have no coded records, so V4 cannot run for them.', '1 of 3 case(s) have codes but no dates, so V4 cannot run for them.']);
    assert.deepStrictEqual(all('v4').missing, ['batch:demo/p2', 'batch:demo/p3']);
  } finally { await s.close(); }
});

test('an analytic is ok when every case that exists fits', async () => {
  const s = await setup({ sets: [{ ...SET, patient_ids: ['p1'] }], list: [FULL] }); try {
    const j = (await s.get('/api/cases/7/readiness')).json;
    assert.deepStrictEqual([j.modes.v2[0].ok, j.modes.v2[0].ready, j.modes.v2[0].reasons, j.orphans], [true, 1, [], []]);
  } finally { await s.close(); }
});

test('the list query runs on the read-only pool with ids bound; case_sets is read owner-scoped and nothing is written', async () => {
  const s = await setup({ sets: [{ ...SET, patient_ids: ["p1'; DROP TABLE x;--"] }], list: [] }); try {
    await s.get('/api/cases/7/readiness');
    const list = s.ro.find(q => /COUNT\(\*\) OVER \(\) AS total/.test(q.sql));
    assert.ok(list && /patient_id = ANY\(\$\d+::text\[\]\)/.test(list.sql)); assert.ok(!/DROP|p1/.test(list.sql), 'nothing from the set is pasted into the SQL');
    assert.ok(list.params.some(p => Array.isArray(p) && p[0] === "p1'; DROP TABLE x;--"));
    assert.ok(!s.main.some(q => /fhir_/.test(q.sql)), 'patient tables are never read through the main pool');
    const mine = s.main.filter(q => /FROM case_sets/.test(q.sql)); assert.strictEqual(mine.length, 1);
    assert.deepStrictEqual([mine[0].sql, mine[0].params], ['SELECT * FROM case_sets WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2', [7, 1]], 'only the caller\'s own set is read');
    assert.ok(!s.main.some(q => /INSERT|UPDATE|DELETE/.test(q.sql) && /case_sets/.test(q.sql)));
  } finally { await s.close(); }
});

test('no such set, bad id, missing scope and a failing database give clean errors', async () => {
  let s = await setup({ sets: [] }); try {
    assert.strictEqual((await s.get('/api/cases/7/readiness')).status, 404);
    for (const id of ['abc', '0', '-1', '1e3']) assert.strictEqual((await s.get(`/api/cases/${id}/readiness`)).status, 400, id);
    assert.ok(!s.ro.some(q => /OVER \(\)/.test(q.sql)), 'nothing was read for them');
  } finally { await s.close(); }
  s = await setup({ suffixes: ['other'] }); try { const r = await s.get('/api/cases/7/readiness'); assert.deepStrictEqual([r.status, r.json.code], [404, 'SCOPE_NOT_FOUND']); } finally { await s.close(); }
  s = await setup({ failMain: true }); try { const r = await s.get('/api/cases/7/readiness'); assert.strictEqual(r.status, 500); assert.ok(!/hunter2|secret/.test(JSON.stringify(r.json))); } finally { await s.close(); }
});

test('a set whose cases are all gone says so; a patient in two batches of a group fits if either copy fits', async () => {
  let s = await setup({ list: [] }); try {
    const j = (await s.get('/api/cases/7/readiness')).json;
    assert.deepStrictEqual([j.orphans.length, j.modes.v2[0].ok, j.modes.v2[0].total, j.modes.v2[0].reasons], [4, false, 0, ['No case in this set exists in the data now.']]);
  } finally { await s.close(); }
  const dup = (id, fits) => [row(id, { batch: fits ? 'demo' : 'demo_2', in_multiple_batches: true }), row(id, { batch: fits ? 'demo_2' : 'demo', coded: 0, coded_dated: 0, in_multiple_batches: true })];
  s = await setup({ sets: [{ ...SET, batch_scope: 'group:demo', patient_ids: ['p1', 'p2'] }], suffixes: ['demo', 'demo_2'], list: [...dup('p1', true), ...dup('p2', true).reverse()] }); try {   // p1: fitting copy first; p2: fitting copy last
    const j = (await s.get('/api/cases/7/readiness')).json; assert.deepStrictEqual([j.cases.length, j.cases.map(c => c.v2), j.modes.v2[0].ok], [2, [true, true], true]);
  } finally { await s.close(); }
});

test('the call is audited as case.readiness without patient ids', async () => {
  const s = await setup(); try {
    await s.get('/api/cases/7/readiness'); const e = s.events.filter(x => x.action === 'case.readiness');
    assert.strictEqual(e.length, 1); assert.ok(!/p1|p2|ghost/.test(JSON.stringify(e[0])));
  } finally { await s.close(); }
});

test('buildReadiness: grouping of reasons, orphans, unknown mode', () => {
  const an = [{ id: 'a', title: 'A', modes: ['v2', 'v4'] }];
  const cs = n => Array.from({ length: n }, (_, i) => ({ key: 'k' + i, found: true, v1: false, v2: false, v4: false }));
  assert.deepStrictEqual(buildReadiness(an, ['v2'], cs(3)).v2[0].reasons, ['3 of 3 case(s) have no coded records, so V2 cannot run for them.']);
  assert.deepStrictEqual(buildReadiness(an, ['v4'], [{ key: 'x', found: true, v1: false, v2: true, v4: false }]).v4[0].reasons, ['1 of 1 case(s) have codes but no dates, so V4 cannot run for them.']);
  assert.strictEqual(buildReadiness([{ id: 'a', title: 'A', modes: [] }], ['v2'], cs(1)).v2[0].reasons[0], 'A is not offered in V2; it offers no mode yet.');
  assert.match(buildReadiness([{ id: 'a', title: 'A', modes: ['v9'] }], ['v9'], cs(1)).v9[0].reasons[0], /not offered/);
  const en = [{ id: 'a', title: 'A', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }], c1 = { key: 'x', found: true, v1: false, v2: false, v4: false, v3: false, v5: false };
  assert.deepStrictEqual(buildReadiness(en, ['v3', 'v5'], [c1]).v3[0].reasons, ['1 of 1 case(s) have neither coded records nor narrative text, so V3 cannot run for them.']);
  assert.deepStrictEqual(buildReadiness(en, ['v5'], [{ ...c1, v2: true }]).v5[0].reasons, ['1 of 1 case(s) have codes but no dates, so V5 cannot run for them.']);
  assert.strictEqual(buildReadiness(en, ['v3', 'v5'], [{ ...c1, v3: true, v5: true }]).v5[0].ok, true);
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the six demo cases are classified by what their data holds', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = async (method, path, body) => { const res = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  try {
    assert.strictEqual((await call('POST', '/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), keys = pack.cases.map(c => `batch:dbx/${c.patientId}`);
    assert.strictEqual((await call('POST', '/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const made = await call('POST', '/api/cases', { name: 'Demo pack', keys }); assert.strictEqual(made.status, 201, JSON.stringify(made.json));
    const r = await call('GET', `/api/cases/${made.json.case.id}/readiness`); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    const by = Object.fromEntries(r.json.cases.map(c => [c.key.split('/')[1], c])), pick = re => by[Object.keys(by).find(k => re.test(k))];
    assert.deepStrictEqual(r.json.orphans, []);
    assert.ok(pick(/default/).v1 && pick(/default/).v2 && pick(/default/).v4, 'default case fits every mode');
    assert.ok(pick(/textonly/).v1 && !pick(/textonly/).v2 && !pick(/textonly/).v4, 'text-only case: text but no codes');
    assert.ok(pick(/nodates/).v2 && !pick(/nodates/).v4, 'no-dates case: codes but no dates');
    const v2 = r.json.modes.v2[0]; assert.deepStrictEqual([v2.id, v2.ok, v2.ready, v2.total, v2.missing.length], ['case-snapshot', false, 5, 6, 1]);
    assert.match(v2.reasons[0], /^1 of 6 case\(s\) have no coded records/);
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
