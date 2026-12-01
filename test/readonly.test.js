// Checks for row B2c: the read-only connection. The pure checks always run; the database checks run only with
// TEST_DATABASE_URL pointing at a SCRATCH database whose user may create roles (they create and drop the role vibe_readonly).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const S = require('../server');

const quiet = { log() {}, warn() {}, error() {} };
const fakePool = { query: async () => ({ rows: [] }) };

test('resolveReadonly: fails closed when required, warns when not, refuses a read-only URL equal to the owner URL', () => {
  const made = []; const makeRo = env => { made.push(env.DATABASE_READONLY_URL); return { ro: true }; };
  assert.throws(() => S.resolveReadonly({ env: { REQUIRE_READONLY: 'true' }, pool: fakePool, logger: quiet }), /DATABASE_READONLY_URL is not set/);
  assert.throws(() => S.resolveReadonly({ env: { REQUIRE_READONLY: 'TRUE', DATABASE_URL: 'postgres://a@h/d', DATABASE_READONLY_URL: 'postgres://a@h/d' }, pool: fakePool, logger: quiet }), /separate SELECT-only role/);
  const warned = []; const fb = S.resolveReadonly({ env: {}, pool: fakePool, logger: { warn: m => warned.push(m) } });
  assert.strictEqual(fb.pool, fakePool); assert.strictEqual(fb.isolated, false); assert.ok(warned.length === 1);
  const ok = S.resolveReadonly({ env: { REQUIRE_READONLY: 'true', DATABASE_URL: 'postgres://o@h/d', DATABASE_READONLY_URL: 'postgres://ro@h/d' }, pool: fakePool, logger: quiet, makeRo });
  assert.deepStrictEqual(ok, { pool: { ro: true }, isolated: true, required: true }); assert.deepStrictEqual(made, ['postgres://ro@h/d']);
});

test('createApp refuses to start with REQUIRE_READONLY=true and no read-only URL; db-info reports the state', async () => {
  assert.throws(() => S.createApp({ pool: fakePool, env: { REQUIRE_READONLY: 'true' }, logger: quiet }), /REQUIRE_READONLY/);
  const app = S.createApp({ pool: fakePool, env: { AUTH_DISABLED: 'true' }, logger: quiet, auditStore: { async init() {}, async append() {} },
    readonlyPool: { query: async () => ({ rows: [] }) } });
  assert.strictEqual(app.locals.readonly.isolated, true);
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const pool = { query: async () => ({ rows: [{ v: 'PG', db: 'd', usr: 'u', table_name: 't' }] }) };
    const app2 = S.createApp({ pool, env: { AUTH_DISABLED: 'true' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
    const s2 = await new Promise(r => { const s = app2.listen(0, '127.0.0.1', () => r(s)); });
    try {
      const j = await (await fetch(`http://127.0.0.1:${s2.address().port}/api/db-info`)).json();
      assert.deepStrictEqual(j.readonly, { isolated: false, required: false });
    } finally { s2.close(); }
  } finally { srv.close(); }
});

const URL_ = process.env.TEST_DATABASE_URL;
test('database: the vibe_readonly role can read FHIR tables but cannot write or read secrets', { skip: !URL_ && 'set TEST_DATABASE_URL (scratch database, role-creating user)' }, async () => {
  const owner = new Pool({ connectionString: URL_ });
  const made = [];
  let ro;
  try {
    await owner.query('DROP OWNED BY vibe_readonly').catch(() => {}); await owner.query('DROP ROLE IF EXISTS vibe_readonly');
    const me = (await owner.query('SELECT current_user AS u, current_database() AS d')).rows[0];
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db-readonly.sql'), 'utf8')
      .split('\n').filter(l => !l.startsWith('\\set')).join('\n')
      .replace(":'ro_password'", "'testpw'").replace(':"owner_role"', `"${me.u}"`).replace(':"db_name"', `"${me.d}"`);
    // Real order: the admin creates the role first, the app creates its tables afterwards (default privileges then expose them).
    await owner.query('DROP TABLE IF EXISTS llm_consent, case_sets, case_templates, provider_registry CASCADE');
    for (const t of ['users', 'sessions', 'audit_log', 'app_settings']) await owner.query(`DROP TABLE IF EXISTS ${t} CASCADE`);
    await owner.query(sql);                                       // the real file, as the admin would run it
    await owner.query(S.SCHEMA_SQL);
    for (const t of ['users', 'sessions', 'audit_log', 'app_settings']) await owner.query(`CREATE TABLE IF NOT EXISTS ${t} (id int)`);
    made.push('users', 'sessions', 'audit_log', 'app_settings');
    assert.ok((await owner.query("SELECT has_table_privilege('vibe_readonly', 'public.llm_consent', 'SELECT') AS p")).rows[0].p, 'setup: default privileges expose new tables until locked');
    await owner.query('CREATE TABLE fhir_patient_rotest (id text)'); made.push('fhir_patient_rotest');
    await owner.query("INSERT INTO fhir_patient_rotest VALUES ('p1')");
    await S.lockReadonlyRole(owner);                                // what the server does at start-up and after init-schema
    const u = new URL(URL_); u.username = 'vibe_readonly'; u.password = 'testpw';
    ro = new Pool({ connectionString: u.toString() });

    assert.strictEqual((await ro.query('SELECT id FROM fhir_patient_rotest')).rows[0].id, 'p1', 'reads FHIR tables');
    for (const q of ["INSERT INTO fhir_patient_rotest VALUES ('x')", "UPDATE fhir_patient_rotest SET id = 'y'", 'DELETE FROM fhir_patient_rotest', 'TRUNCATE fhir_patient_rotest',
      'DROP TABLE fhir_patient_rotest', 'CREATE TABLE evil (id int)', 'ALTER TABLE fhir_patient_rotest ADD COLUMN z int'])
      await assert.rejects(ro.query(q), /permission denied|read-only/i, q);
    for (const t of ['users', 'sessions', 'audit_log', 'app_settings', 'llm_consent', 'case_sets']) await assert.rejects(ro.query(`SELECT * FROM ${t}`), /permission denied/i, t + ' must be closed');
    assert.deepStrictEqual(await S.checkReadonlyRole(ro), []);
    const bad = await S.checkReadonlyRole(owner);
    assert.ok(bad.length >= 1, 'a superuser or schema-owner connection is flagged');
  } finally {
    if (ro) await ro.end();
    for (const t of made) await owner.query(`DROP TABLE IF EXISTS ${t}`).catch(() => {});
    await owner.query('DROP OWNED BY vibe_readonly').catch(() => {}); await owner.query('DROP ROLE IF EXISTS vibe_readonly').catch(() => {});
    await owner.end();
  }
});
