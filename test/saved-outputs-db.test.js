'use strict';
// TASKS.md F1 to F3 on a REAL database. Runs only when TEST_DATABASE_URL points at a SCRATCH database (it creates and drops fhir_* and case tables):
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/case_test node --test test/saved-outputs-db.test.js
// Runs a real analytic on the demo pack, then walks save / list / open / rename / replace / delete as two different users.
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const S = require('../server');
const { auth } = require('../security');
const { buildDemoPack } = require('../demo-pack');

const DB = process.env.TEST_DATABASE_URL, PW = 'a very long password', quiet = { log() {}, warn() {}, error() {} };
const skip = DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)';
const wipe = async pool => { const r = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','saved_outputs','case_templates','llm_consent','provider_registry','code_enrichment','import_sources','app_settings'))"); for (const x of r.rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`); };
function memAuth() {
  const users = [], sessions = new Map();
  return { users, async init() {}, async purgeExpired() {}, async countUsers() { return users.length; }, async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; }, async setPassword() {}, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); }, async findSession(th) { const u = users.find(x => x.id === sessions.get(th)); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
}

test('saved outputs: full round trip on PostgreSQL, owner isolation, validation, limits, audit', { skip }, async () => {
  const pool = new Pool({ connectionString: DB });
  await wipe(pool);
  const store = memAuth(), events = [];
  const app = S.createApp({ pool, env: { ADMIN_EMAIL: 'a@example.org', ADMIN_PASSWORD: PW, IMPORT_PASSWORD: 'imp' }, logger: quiet, authStore: store, auditStore: { async init() {}, async append(e) { events.push(e); } } });
  await app.locals.auth.ready();
  await store.createUser({ email: 'b@example.org', hash: await auth.pure.hashPassword(PW), role: 'reviewer' });
  await store.createUser({ email: 'v@example.org', hash: await auth.pure.hashPassword(PW), role: 'viewer' });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const login = async email => (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) })).headers.get('set-cookie').split(';')[0];
  const ck = { a: await login('a@example.org'), b: await login('b@example.org'), v: await login('v@example.org') };
  const call = async (who, method, p, body) => { const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-import-password': 'imp', ...(who ? { cookie: ck[who] } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); let json = null; try { json = await res.json(); } catch (e) { /* no body */ } return { status: res.status, json }; };
  try {
    assert.strictEqual((await call('a', 'POST', '/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('a', 'POST', '/api/import-fhir', { attested: true, batchId: 'sod', bundle: pack.bundle })).status, 200);
    const run = await call('a', 'POST', '/api/case-analytics/run', { id: 'case-snapshot', cases: ids.slice(0, 2).map(i => 'batch:sod/' + i), mode: 'v2' });
    assert.strictEqual(run.status, 200, JSON.stringify(run.json)); const result = run.json.result;

    // the table is not readable by the read-only role's list of sensitive tables, and has its own checks
    await assert.rejects(pool.query("INSERT INTO saved_outputs (name, run_id, provider, mode, case_count, section_count, size_bytes, body) VALUES ('x', 'r', 'p', 'v2', 1, 1, 1, NULL)"));

    // save: the file exactly as Download JSON writes it (with AI notes), a version stamp is added by the server
    const file = { ...result, insights: { sections: { [result.sections[0].id]: { text: 'A note.', model: 'm1', at: '2026-12-06 10:00 UTC', junk: 1 } }, overall: null } };
    const made = await call('a', 'POST', '/api/saved-outputs', { name: ' Review one ', output: file });
    assert.strictEqual(made.status, 201, JSON.stringify(made.json)); const id = made.json.saved.id;
    assert.strictEqual(made.json.saved.name, 'Review one'); assert.strictEqual(made.json.saved.hasInsights, true); assert.strictEqual(made.json.saved.mode, 'v2'); assert.strictEqual(made.json.saved.caseCount, 2); assert.strictEqual(made.json.saved.sectionCount, result.sections.length);
    assert.ok(!('output' in made.json) && !('body' in made.json.saved), 'create does not echo the content');

    // list: summaries only, never the content or patient ids
    const list = await call('a', 'GET', '/api/saved-outputs'); assert.strictEqual(list.status, 200); assert.deepStrictEqual(list.json.outputs.map(o => o.id), [id]);
    assert.ok(!JSON.stringify(list.json).includes(ids[0]) && !JSON.stringify(list.json).includes('A note.'));

    // open: the same format, the version stamp, the notes cut to known fields, the Result unchanged
    const one = await call('a', 'GET', `/api/saved-outputs/${id}`); assert.strictEqual(one.status, 200);
    const { insights, outputVersion, ...plain } = one.json.output;
    assert.strictEqual(outputVersion, 1); assert.deepStrictEqual(plain, JSON.parse(JSON.stringify(result))); assert.deepStrictEqual(insights, { sections: { [result.sections[0].id]: { text: 'A note.', model: 'm1', at: '2026-12-06 10:00 UTC' } }, overall: null });

    // a file that carries outputVersion 1 is accepted like one without; other versions and broken results are refused and nothing is stored
    assert.strictEqual((await call('a', 'POST', '/api/saved-outputs', { name: 'v1', output: { ...result, outputVersion: 1 } })).status, 201);
    for (const [out, re] of [[{ ...result, outputVersion: 2 }, /outputVersion/], [{ ...result, mode: 'v9' }, /not a valid result/], [[1], /must be an object/]]) {
      const r = await call('a', 'POST', '/api/saved-outputs', { name: 'bad', output: out }); assert.strictEqual(r.status, 400); assert.match(r.json.error, re);
    }
    for (const body of [{ output: result }, { name: '   ', output: result }, { name: 'x'.repeat(256), output: result }, { name: 'ok' }, [], 'x']) assert.strictEqual((await call('a', 'POST', '/api/saved-outputs', body)).status, 400, JSON.stringify(body).slice(0, 60));
    assert.strictEqual((await pool.query('SELECT COUNT(*)::int AS n FROM saved_outputs')).rows[0].n, 2);

    // size limit: over 5 MB is refused with a clear message
    const huge = await call('a', 'POST', '/api/saved-outputs', { name: 'huge', output: { ...result, sections: [{ id: 'h', title: 'H', kind: 'text', text: 'x'.repeat(5 * 1024 * 1024) }] } });
    assert.strictEqual(huge.status, 400); assert.match(huge.json.error, /too large/);

    // another user sees nothing and can change nothing; the answer is 404, never 403
    assert.deepStrictEqual((await call('b', 'GET', '/api/saved-outputs')).json.outputs, []);
    for (const [m, b] of [['GET'], ['PUT', { name: 'stolen' }], ['DELETE']]) assert.strictEqual((await call('b', m, `/api/saved-outputs/${id}`, b)).status, 404, m);
    assert.strictEqual((await pool.query('SELECT name FROM saved_outputs WHERE id = $1', [id])).rows[0].name, 'Review one');
    // a signed-in user without the app permission and an anonymous caller are refused
    assert.strictEqual((await call('v', 'GET', '/api/saved-outputs')).status, 403); assert.strictEqual((await call(null, 'GET', '/api/saved-outputs')).status, 401);

    // rename keeps the content; replacing the content updates the counts and the notes flag; a bad replacement changes nothing
    const ren = await call('a', 'PUT', `/api/saved-outputs/${id}`, { name: 'Renamed' }); assert.strictEqual(ren.status, 200); assert.strictEqual(ren.json.saved.name, 'Renamed'); assert.strictEqual(ren.json.saved.hasInsights, true);
    assert.strictEqual((await call('a', 'GET', `/api/saved-outputs/${id}`)).json.output.insights.sections[result.sections[0].id].text, 'A note.');
    const rep = await call('a', 'PUT', `/api/saved-outputs/${id}`, { output: result }); assert.strictEqual(rep.status, 200); assert.strictEqual(rep.json.saved.hasInsights, false); assert.strictEqual(rep.json.saved.name, 'Renamed');
    assert.strictEqual((await call('a', 'GET', `/api/saved-outputs/${id}`)).json.output.insights, undefined);
    assert.strictEqual((await call('a', 'PUT', `/api/saved-outputs/${id}`, { output: { ...result, mode: 'v9' } })).status, 400);
    assert.strictEqual((await call('a', 'PUT', `/api/saved-outputs/${id}`, {})).status, 400);
    assert.strictEqual((await call('a', 'PUT', '/api/saved-outputs/0', { name: 'x' })).status, 400); assert.strictEqual((await call('a', 'PUT', '/api/saved-outputs/9999', { name: 'x' })).status, 404);
    assert.strictEqual((await call('a', 'GET', `/api/saved-outputs/${id}`)).json.saved.name, 'Renamed');

    // per-user limit
    await pool.query("INSERT INTO saved_outputs (owner_id, name, run_id, provider, mode, case_count, section_count, size_bytes, body) SELECT 1, 'f' || g, 'r', 'p', 'v2', 1, 1, 1, '{}'::jsonb FROM generate_series(1, 98) g");
    const over = await call('a', 'POST', '/api/saved-outputs', { name: 'one too many', output: result }); assert.strictEqual(over.status, 409); assert.match(over.json.error, /at most 100/);
    assert.strictEqual((await call('b', 'POST', '/api/saved-outputs', { name: 'b first', output: result })).status, 201, 'the limit is per user');

    // delete
    assert.strictEqual((await call('a', 'DELETE', `/api/saved-outputs/${id}`)).status, 200);
    assert.strictEqual((await call('a', 'GET', `/api/saved-outputs/${id}`)).status, 404); assert.strictEqual((await call('a', 'DELETE', `/api/saved-outputs/${id}`)).status, 404);

    // the audit log records the actions, never the content
    const acts = events.map(e => e.action); for (const a of ['phi.output_list', 'output.save', 'phi.output_view', 'output.update', 'output.delete']) assert.ok(acts.includes(a), a + ' in ' + [...new Set(acts)].join(','));
    assert.ok(!JSON.stringify(events).includes('A note.') && !JSON.stringify(events).includes(ids[0]), 'no content or patient id in the audit log');
  } finally { await new Promise(r => srv.close(r)); await wipe(pool); await pool.end(); }
});
