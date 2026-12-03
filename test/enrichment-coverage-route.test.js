'use strict';
// Checks for row G2b3b: GET /api/enrichment/coverage in the real server (basket rules, uncoded strings with candidate codes, audit without strings). Stub pool, no database, no model.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');

const ADMIN = { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'a very long password', IMPORT_PASSWORD: 'imp' }, quiet = { log() {}, warn() {}, error() {} };
function memStore() {
  const users = [], sessions = new Map();
  return { async init() {}, async purgeExpired() {}, async countUsers() { return users.length; }, async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; }, async setPassword() {}, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); }, async findSession(th) { const u = users.find(x => x.id === sessions.get(th)); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
}

const ROWS = [{ patient_id: 'p1', text_key: null, has_src: true, n: 3 }, { patient_id: 'p1', text_key: 'amox 500mg', has_src: false, n: 2 }, { patient_id: 'p2', text_key: 'xyzzy', has_src: false, n: 1 }];
function stubPool({ patients = ['p1', 'p2'], suffixes = ['demo'] } = {}) {
  const log = [], q = async (sql, p) => {
    log.push(sql);
    if (/information_schema/.test(sql)) return { rows: suffixes.map(suffix => ({ suffix })) };
    if (/DISTINCT patient_id FROM p/.test(sql)) return { rows: patients.map(patient_id => ({ patient_id })) };
    if (/GROUP BY 1, 2, 3/.test(sql)) return { rows: ROWS };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: true }] };
    if (/FROM code_enrichment/.test(sql)) return { rows: [] };
    return { rows: [] };
  };
  return { log, query: q, connect: async () => ({ query: q, release() {} }) };
}
async function start(t, o) {
  const pool = stubPool(o), audit = [], app = S.createApp({ pool, env: ADMIN, logger: quiet, authStore: memStore(), auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  await app.locals.auth.ready();
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); t.after(() => new Promise(r => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (path, cookie) => { const r = await fetch(base + path, { headers: cookie ? { cookie } : {} }); let json = null; try { json = await r.json(); } catch { /* none */ } return { status: r.status, json }; };
  const l = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ADMIN.ADMIN_EMAIL, password: ADMIN.ADMIN_PASSWORD }) });
  return { call, pool, audit, cookie: l.headers.get('set-cookie').split(';')[0] };
}
const Q = (cases, domain = 'rx') => `/api/enrichment/coverage?cases=${encodeURIComponent(cases)}&domain=${domain}`;

test('coverage: signed-out is 401 and touches nothing', async t => {
  const s = await start(t), before = s.pool.log.length;
  assert.strictEqual((await s.call(Q('batch:demo/p1'))).status, 401); assert.strictEqual(s.pool.log.length, before);
});

test('coverage lists the uncoded strings of the basket with candidates; no case key or patient id beyond the caller\'s own keys', async t => {
  const s = await start(t), r = await s.call(Q('batch:demo/p1,batch:demo/p2'), s.cookie);
  assert.strictEqual(r.status, 200, JSON.stringify(r.json)); assert.strictEqual(r.json.domain, 'rx');
  assert.deepStrictEqual(r.json.coverage.totals, { cases: 2, records: 6, codedBySource: 3, codedByEnrichment: 0, stillUncoded: 3, uncodedWithoutText: 0 });
  assert.deepStrictEqual(r.json.coverage.strings.map(x => x.text), ['amox 500mg', 'xyzzy']);
  const c = r.json.candidates; assert.strictEqual(c.counts.strings, 2); assert.strictEqual(c.strings.find(x => x.text === 'xyzzy').candidates.length, 0);
  assert.ok(c.strings.find(x => x.text === 'amox 500mg').candidates.length >= 1);
});

test('coverage: bad query is 400, unknown batch 404, missing case 404, immunizations refused', async t => {
  const s = await start(t), get = (q, st) => s.call(q, s.cookie).then(r => { assert.strictEqual(r.status, st, q + ' ' + JSON.stringify(r.json)); return r; });
  await get('/api/enrichment/coverage?domain=rx', 400); await get('/api/enrichment/coverage?cases=batch:demo/p1', 400); await get(Q('', 'rx'), 400);
  await get(Q('batch:demo/p1', 'xx'), 400); await get(Q('batch:demo/p1', 'im'), 400); await get(Q('batch:demo/p1,batch:other/p2'), 400); await get(Q('nonsense'), 400);
  await get(Q(Array.from({ length: 21 }, (_, i) => `batch:demo/p${i}`).join(',')), 400);
  const e = await start(t, { suffixes: ['zzz'] }); assert.strictEqual((await e.call(Q('batch:demo/p1'), e.cookie)).json.code, 'SCOPE_NOT_FOUND');
  const m = await start(t, { patients: ['p1'] }); assert.strictEqual((await m.call(Q('batch:demo/p1,batch:demo/p2'), m.cookie)).json.code, 'CASES_NOT_FOUND');
});

test('coverage is audited as data.view and the audit row holds no record text', async t => {
  const s = await start(t); await s.call(Q('batch:demo/p1'), s.cookie); await new Promise(x => setTimeout(x, 100));
  const rows = s.audit.filter(a => a.action === 'data.view' && /enrichment\/coverage/.test(a.path || '')); assert.ok(rows.length >= 1);
  assert.doesNotMatch(JSON.stringify(rows), /amox|xyzzy/);
});
