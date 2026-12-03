'use strict';
// Checks for row G2b2: PUT /api/enrichment/:domain/:key and POST /api/enrichment/bulk-approve in the real server (sign-in, stored decision, audit without strings or codes).
// In-memory auth store and an in-memory code_enrichment behind a stub pool: no database, no model.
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
const row = (text_key, o = {}) => ({ domain: 'dx', text_key, status: 'proposed', assertion: 'confirmed', system: 'http://snomed.info/sct', code: '44054006', display: 'Diabetes mellitus type 2', confidence: 0.9, ...o });
function stubPool(rows) {
  const t = new Map(rows.map(r => [`${r.domain}|${r.text_key}`, r])), p = { t, touched: 0, async query(q, a) {
    p.touched++;
    if (/^SELECT domain, text_key, status/.test(q)) { const [d, st, lim, off] = a; return { rows: [...t.values()].filter(r => (d === null || r.domain === d) && (st === null || r.status === st)).slice(off, off + lim).map(r => ({ ...r, prompt_version: 'enrich-v1', model: 'm/x', bulk_approved: false })) }; }
    if (/^SELECT status, count/.test(q)) { const n = {}; for (const r of t.values()) if (a[0] === null || r.domain === a[0]) n[r.status] = (n[r.status] || 0) + 1; return { rows: Object.entries(n).map(([status, c]) => ({ status, n: c })) }; }
    if (/^SELECT 1 FROM code_enrichment/.test(q)) return { rows: t.has(`${a[0]}|${a[1]}`) ? [{ x: 1 }] : [] };
    const stamp = (r, who) => { r.reviewed_by = who; r.reviewed_at = new Date(); };
    if (/^UPDATE code_enrichment SET status = 'edited'/.test(q)) { const r = t.get(`${a[0]}|${a[1]}`); if (!r) return { rows: [] }; Object.assign(r, { status: 'edited', system: a[2], code: a[3], display: a[4] }); stamp(r, a[6]); return { rows: [{ ...r }] }; }
    if (/^UPDATE code_enrichment SET status = 'approved', reviewed_by/.test(q)) { const r = t.get(`${a[0]}|${a[1]}`); if (!r || !r.code) return { rows: [] }; r.status = 'approved'; stamp(r, a[2]); return { rows: [{ ...r }] }; }
    if (/^UPDATE code_enrichment SET status = 'rejected'/.test(q)) { const r = t.get(`${a[0]}|${a[1]}`); if (!r) return { rows: [] }; r.status = 'rejected'; stamp(r, a[2]); return { rows: [{ ...r }] }; }
    if (/^UPDATE code_enrichment SET status = 'approved', bulk_approved = TRUE/.test(q)) { const out = []; for (const r of t.values()) if (r.domain === a[0] && r.status === 'proposed' && r.code && r.assertion === 'confirmed' && r.confidence >= a[1]) { r.status = 'approved'; stamp(r, a[2]); out.push({ text_key: r.text_key }); } return { rows: out }; }
    throw new Error('unexpected sql');
  } };
  return p;
}
async function start(t, rows) {
  const pool = stubPool(rows), audit = [], app = S.createApp({ pool, env: ADMIN, logger: quiet, authStore: memStore(), auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  await app.locals.auth.ready();
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); t.after(() => new Promise(r => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body, cookie, raw) => { const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body) }); let json = null; try { json = await r.json(); } catch { /* none */ } return { status: r.status, json, res: r }; };
  const l = await call('POST', '/api/auth/login', { email: ADMIN.ADMIN_EMAIL, password: ADMIN.ADMIN_PASSWORD });
  return { call, pool, audit, cookie: l.res.headers.get('set-cookie').split(';')[0] };
}

test('signed-out requests are 401 and touch nothing', async t => {
  const s = await start(t, [row('a')]), before = s.pool.touched;
  assert.strictEqual((await s.call('PUT', '/api/enrichment/dx/decision', { text: 'a', decision: 'reject' })).status, 401); assert.strictEqual((await s.call('POST', '/api/enrichment/bulk-approve', { domain: 'dx', minConfidence: 0.9 })).status, 401);
  assert.strictEqual(s.pool.touched, before); assert.strictEqual(s.pool.t.get('dx|a').status, 'proposed');
});

test('approve, edit, reject by a signed-in user store the decision with the e-mail; the string is sent in the body', async t => {
  const s = await start(t, [row('sugar diabetes'), row('htn'), row('zzz', { code: null, system: null })]);
  const a = await s.call('PUT', '/api/enrichment/dx/decision', { text: '  Sugar Diabetes ', decision: 'approve' }, s.cookie); assert.strictEqual(a.status, 200, JSON.stringify(a.json));
  assert.deepStrictEqual([a.json.row.status, a.json.row.reviewedBy, a.json.row.text], ['approved', 'admin@example.org', 'sugar diabetes']);
  const e = await s.call('PUT', '/api/enrichment/dx/decision', { text: 'htn', decision: 'edit', system: 'S', code: '38341003', display: 'Hypertensive disorder' }, s.cookie); assert.deepStrictEqual([e.status, e.json.row.status, e.json.row.code], [200, 'edited', '38341003']);
  assert.strictEqual((await s.call('PUT', '/api/enrichment/dx/decision', { text: 'zzz', decision: 'reject' }, s.cookie)).json.row.status, 'rejected');
});

test('errors: unknown string 404, no code 409, bad decision, bad domain and bad bodies 400', async t => {
  const s = await start(t, [row('zzz', { code: null, system: null })]), put = (k, b, d = 'dx') => s.call('PUT', `/api/enrichment/${d}/decision`, { text: k, ...b }, s.cookie);
  assert.strictEqual((await put('nope', { decision: 'approve' })).status, 404); const c = await put('zzz', { decision: 'approve' }); assert.deepStrictEqual([c.status, c.json.code], [409, 'NO_CODE']);
  assert.strictEqual((await put('zzz', { decision: 'delete' })).status, 400); assert.strictEqual((await put('zzz', { decision: 'edit', system: 'S' })).status, 400); assert.strictEqual((await put('zzz', {}, 'xx')).status, 400);
  assert.strictEqual((await s.call('PUT', '/api/enrichment/dx/decision', undefined, s.cookie, '{not json')).status, 400); assert.strictEqual((await s.call('PUT', '/api/enrichment/dx/decision', [], s.cookie)).status, 400);
  assert.strictEqual((await s.call('POST', '/api/enrichment/bulk-approve', { domain: 'dx', minConfidence: 0.1 }, s.cookie)).status, 400);
});

test('bulk approve changes only confident, confirmed proposals with a code and says how many', async t => {
  const s = await start(t, [row('a', { confidence: 0.95 }), row('b', { confidence: 0.6 }), row('c', { assertion: 'negated', confidence: 1 })]);
  const r = await s.call('POST', '/api/enrichment/bulk-approve', { domain: 'dx', minConfidence: 0.9 }, s.cookie);
  assert.deepStrictEqual([r.status, r.json.approved, r.json.minConfidence], [200, 1, 0.9]); assert.deepStrictEqual(['a', 'b', 'c'].map(k => s.pool.t.get('dx|' + k).status), ['approved', 'proposed', 'proposed']);
});

test('audit rows are enrichment.review and enrichment.bulk_approve and hold neither the string nor the code (not even in the path)', async t => {
  const s = await start(t, [row('secret string xyz'), row('other')]);
  await s.call('PUT', '/api/enrichment/dx/decision', { text: 'secret string xyz', decision: 'edit', system: 'SYS-77', code: 'CODE-77' }, s.cookie); await s.call('POST', '/api/enrichment/bulk-approve', { domain: 'dx', minConfidence: 0.5, texts: ['other'] }, s.cookie);
  await new Promise(x => setTimeout(x, 100));
  const rows = s.audit.filter(a => /^enrichment\./.test(a.action)); assert.deepStrictEqual(rows.map(a => a.action).sort(), ['enrichment.bulk_approve', 'enrichment.review']);
  assert.doesNotMatch(JSON.stringify(rows), /secret|SYS-77|CODE-77|44054006/); assert.ok(rows.every(a => !/%20/.test(a.path || '')));
});

test('proposals list: signed-in only, filters, counts, paging, bad query is 400, and the audit row is data.view without strings', async t => {
  const s = await start(t, [row('a'), row('b', { status: 'approved' }), row('c', { domain: 'rx', status: 'rejected' }), row('d', { status: 'proposed', code: null, system: null, confidence: null })]), get = q => s.call('GET', '/api/enrichment/proposals' + q, undefined, s.cookie);
  assert.strictEqual((await s.call('GET', '/api/enrichment/proposals')).status, 401);
  const all = await get(''); assert.strictEqual(all.status, 200, JSON.stringify(all.json)); assert.deepStrictEqual([all.json.rows.length, all.json.total, all.json.limit, all.json.offset], [4, 4, 50, 0]); assert.deepStrictEqual(all.json.counts, { proposed: 2, approved: 1, edited: 0, rejected: 1 });
  const dx = await get('?domain=dx'); assert.deepStrictEqual([dx.json.rows.length, dx.json.counts.rejected, dx.json.total], [3, 0, 3]);
  const pr = await get('?domain=dx&status=proposed'); assert.deepStrictEqual([pr.json.rows.map(r => r.text), pr.json.total], [['a', 'd'], 2]); assert.deepStrictEqual(Object.keys(pr.json.rows[0]).sort(), ['assertion', 'bulkApproved', 'code', 'confidence', 'display', 'domain', 'model', 'promptVersion', 'reviewedAt', 'reviewedBy', 'status', 'system', 'text']);
  assert.deepStrictEqual((await get('?limit=1&offset=1')).json.rows.map(r => r.text), ['b']);
  for (const q of ['?domain=xx', '?status=done', '?limit=0', '?limit=201', '?limit=abc', '?offset=-1', '?domain=__proto__']) assert.strictEqual((await get(q)).status, 400, q);
  await new Promise(x => setTimeout(x, 100)); const rows = s.audit.filter(a => a.action === 'data.view' && /proposals/.test(a.path || '')); assert.ok(rows.length >= 1);
});
