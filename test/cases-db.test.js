'use strict';
// Row C4a on a REAL database. Runs only when TEST_DATABASE_URL points at a SCRATCH database (it creates and drops fhir_* and case tables):
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/case_test node --test test/cases-db.test.js
// Imports the demo pack through the real import route, then walks create / read / update / delete as two different users.
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const S = require('../server');
const { auth } = require('../security');
const { buildDemoPack } = require('../demo-pack');

const DB = process.env.TEST_DATABASE_URL, PW = 'a very long password', quiet = { log() {}, warn() {}, error() {} };
const skip = DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)';
const wipe = async pool => { const r = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','provider_registry','code_enrichment','app_settings'))"); for (const x of r.rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`); };
function memAuth() {
  const users = [], sessions = new Map();
  return { users, async init() {}, async purgeExpired() {}, async countUsers() { return users.length; }, async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; }, async setPassword() {}, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); }, async findSession(th) { const u = users.find(x => x.id === sessions.get(th)); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
}

test('case sets: full round trip on PostgreSQL, owner isolation, orphans, constraints', { skip }, async () => {
  const pool = new Pool({ connectionString: DB });
  await wipe(pool);
  const store = memAuth();
  const app = S.createApp({ pool, env: { ADMIN_EMAIL: 'a@example.org', ADMIN_PASSWORD: PW, IMPORT_PASSWORD: 'imp' }, logger: quiet, authStore: store, auditStore: { async init() {}, async append() {} } });
  await app.locals.auth.ready();
  await store.createUser({ email: 'b@example.org', hash: await auth.pure.hashPassword(PW), role: 'reviewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async email => (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie').split(';')[0];
  const ck = { a: await login('a@example.org'), b: await login('b@example.org') };
  const call = async (who, method, p, body) => { const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-import-password': 'imp', cookie: ck[who] }, body: body && JSON.stringify(body) }); let json = null; try { json = await res.json(); } catch (e) { /* none */ } return { status: res.status, json }; };
  try {
    assert.strictEqual((await call('a', 'POST', '/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    const imp = await call('a', 'POST', '/api/import-fhir', { attested: true, batchId: 'cdb', bundle: pack.bundle }); assert.strictEqual(imp.status, 200, JSON.stringify(imp.json));
    const keys = ids.slice(0, 3).map(id => `batch:cdb/${id}`);

    const made = await call('a', 'POST', '/api/cases', { name: ' Review one ', keys, context: { reason: 'checkup', mode: 'v4', asOf: '2026-01-01' } });
    assert.strictEqual(made.status, 201, JSON.stringify(made.json)); const id = made.json.case.id;
    assert.deepStrictEqual(made.json.case.keys, keys); assert.strictEqual(made.json.case.name, 'Review one'); assert.deepStrictEqual(made.json.case.context, { reason: 'checkup', mode: 'v4', asOf: '2026-01-01' });

    const row = (await pool.query('SELECT owner_id, batch_scope, patient_ids FROM case_sets WHERE id = $1', [id])).rows[0];
    assert.strictEqual(row.owner_id, 1); assert.strictEqual(row.batch_scope, 'batch:cdb'); assert.deepStrictEqual(row.patient_ids, ids.slice(0, 3));

    const list = await call('a', 'GET', '/api/cases'); assert.deepStrictEqual(list.json.cases.map(c => [c.id, c.patientCount]), [[id, 3]]); assert.ok(!JSON.stringify(list.json).includes(ids[0]));
    const one = await call('a', 'GET', `/api/cases/${id}`); assert.strictEqual(one.status, 200); assert.deepStrictEqual(one.json.case.orphans, []); assert.strictEqual(one.json.scopeExists, true);

    // another user sees nothing and can change nothing
    assert.deepStrictEqual((await call('b', 'GET', '/api/cases')).json.cases, []);
    for (const [m, b] of [['GET'], ['PUT', { name: 'stolen' }], ['DELETE']]) assert.strictEqual((await call('b', m, `/api/cases/${id}`, b)).status, 404, m);
    assert.strictEqual((await pool.query('SELECT name FROM case_sets WHERE id = $1', [id])).rows[0].name, 'Review one');

    // update: name only keeps basket and context; context null clears; keys replace the basket
    const u1 = await call('a', 'PUT', `/api/cases/${id}`, { name: 'Renamed' }); assert.strictEqual(u1.status, 200); assert.strictEqual(u1.json.case.name, 'Renamed'); assert.deepStrictEqual(u1.json.case.keys, keys); assert.strictEqual(u1.json.case.context.mode, 'v4');
    const u2 = await call('a', 'PUT', `/api/cases/${id}`, { context: null }); assert.strictEqual(u2.json.case.context, null); assert.strictEqual(u2.json.case.name, 'Renamed');
    const u3 = await call('a', 'PUT', `/api/cases/${id}`, { keys: [keys[2]] }); assert.deepStrictEqual(u3.json.case.keys, [keys[2]]);
    assert.strictEqual((await call('a', 'PUT', `/api/cases/${id}`, { keys: ['batch:cdb/nobody'] })).status, 400);
    assert.strictEqual((await call('a', 'PUT', `/api/cases/${id}`, { keys: ['batch:nowhere/' + ids[0]] })).status, 404);
    assert.deepStrictEqual((await call('a', 'GET', `/api/cases/${id}`)).json.case.keys, [keys[2]], 'refused updates changed nothing');

    // a patient that disappears after saving is reported as an orphan, not an error
    await call('a', 'PUT', `/api/cases/${id}`, { keys });
    await pool.query('DELETE FROM fhir_patient_cdb WHERE patient_id = $1', [ids[1]]);
    assert.deepStrictEqual((await call('a', 'GET', `/api/cases/${id}`)).json.case.orphans, [ids[1]]);

    // 20 is the limit, and the table's own checks hold even if the API were bypassed
    await assert.rejects(pool.query("INSERT INTO case_sets (name, batch_scope, patient_ids) VALUES ('x', 'batch:cdb', $1)", [Array.from({ length: 21 }, (_, i) => 'p' + i)]));
    await assert.rejects(pool.query("INSERT INTO case_sets (name, batch_scope, patient_ids) VALUES ('x', 'nope', ARRAY['p1'])"));

    assert.strictEqual((await call('a', 'DELETE', `/api/cases/${id}`)).status, 200);
    assert.strictEqual((await call('a', 'GET', `/api/cases/${id}`)).status, 404);
    assert.strictEqual((await call('a', 'DELETE', `/api/cases/${id}`)).status, 404);
  } finally { await new Promise(r => srv.close(r)); await wipe(pool); await pool.end(); }
});
