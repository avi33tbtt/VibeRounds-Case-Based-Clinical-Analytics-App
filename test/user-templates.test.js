'use strict';
// Checks for row E4b2: /api/templates/user handlers on a bare express app with a recording stub pool. Not mounted in the server yet.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const { register, parseBody, MAX_PER_USER } = require('../user-templates');

const base = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'templates', 'generic.json'), 'utf8'));
const mine = (key = 'my-review', extra = {}) => ({ template: { ...base, key, title: 'My review', ...extra } });

// rows: what the stub returns for a SELECT / RETURNING; the stub records every query
async function setup(t, { userId = 7, rows = [], failWith = null, email } = {}) {
  const app = express(), log = [], q = [];
  app.use(express.json()); app.locals.logger = { error: (...a) => log.push(a.join(' ')) };
  app.use((req, res, next) => { if (userId !== undefined) req.user = email ? { id: userId, email } : { id: userId }; next(); });
  const pool = { query: async (sql, params) => { q.push({ sql, params }); if (failWith) throw new Error(failWith);
    const r = typeof rows === 'function' ? rows(sql, params) : rows; return { rows: r }; } };
  register(app, { pool });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const call = async (method, url, body) => { const res = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); let json = null; try { json = await res.json(); } catch { /* none */ } return { status: res.status, json }; };
  return { call, q, log };
}
const row = (id, key, body) => ({ id, key, title: 'My review', body: body || { ...base, key, status: 'user' } });

test('parseBody forces status user and refuses code, unknown analytics and oversize bodies', () => {
  assert.strictEqual(parseBody(mine('a-b', { status: 'reviewed' })).template.status, 'user');
  assert.ok(parseBody({}).error && parseBody({ template: [] }).error);
  assert.match(parseBody(mine('a', { steps: [{ analytic: 'nope', params: {}, modes: ['v2'], optional: false }] })).error, /^Invalid template/);
  assert.match(parseBody(mine('a', { narrative: ['x'.repeat(21000)] })).error, /at most 20000/);
});

test('list returns only this owner\'s user templates, filtered in the query', async t => {
  const s = await setup(t, { userId: 7, rows: [row(3, 'my-review')] }), r = await s.call('GET', '/api/templates/user');
  assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.json.templates.map(x => [x.id, x.key, x.status]), [[3, 'my-review', 'user']]);
  assert.match(s.q[0].sql, /origin IN \('user', 'ai'\) AND owner_id IS NOT DISTINCT FROM \$1/); assert.deepStrictEqual(s.q[0].params, [7]);
});

test('create stores owner, column status draft, origin user and body status user; answers 201', async t => {
  const s = await setup(t, { rows: (sql) => /INSERT/.test(sql) ? [row(9, 'my-review')] : [] });
  const r = await s.call('POST', '/api/templates/user', mine('my-review', { status: 'reviewed' }));
  assert.strictEqual(r.status, 201, JSON.stringify(r.json)); assert.strictEqual(r.json.template.id, 9);
  const ins = s.q.find(c => /INSERT/.test(c.sql));
  assert.match(ins.sql, /'draft', \$5, \$4/); assert.strictEqual(ins.params[4], 'user'); assert.strictEqual(ins.params[0], 'my-review'); assert.strictEqual(ins.params[3], 7);
  assert.strictEqual(JSON.parse(ins.params[2]).status, 'user');
});

test('create refuses a bad body, a key already used by this user, and a full list; nothing is inserted', async t => {
  let s = await setup(t); assert.strictEqual((await s.call('POST', '/api/templates/user', { template: { key: 'x' } })).status, 400);
  s = await setup(t, { rows: [{ key: 'my-review' }] }); let r = await s.call('POST', '/api/templates/user', mine());
  assert.strictEqual(r.status, 409); assert.strictEqual(r.json.code, 'KEY_TAKEN');
  s = await setup(t, { rows: Array.from({ length: MAX_PER_USER }, (_, i) => ({ key: 'k' + i })) }); r = await s.call('POST', '/api/templates/user', mine());
  assert.strictEqual(r.status, 409); assert.strictEqual(r.json.code, 'LIMIT');
  assert.ok(![s.q].flat().some(c => /INSERT/.test(c.sql)));
});

test('update keeps the key, checks the owner, and answers 404 for another user\'s or a missing id', async t => {
  let s = await setup(t, { rows: (sql) => /^UPDATE/.test(sql) ? [row(4, 'my-review')] : [{ key: 'my-review' }] });
  let r = await s.call('PUT', '/api/templates/user/4', mine());
  assert.strictEqual(r.status, 200, JSON.stringify(r.json)); const up = s.q.find(c => /^UPDATE/.test(c.sql)); assert.deepStrictEqual(up.params.slice(2), [4, 7]);
  assert.match(up.sql, /owner_id IS NOT DISTINCT FROM \$4/);
  s = await setup(t, { rows: [] }); r = await s.call('PUT', '/api/templates/user/4', mine()); assert.strictEqual(r.status, 404);
  assert.ok(!s.q.some(c => /^UPDATE/.test(c.sql)));
  s = await setup(t, { rows: [{ key: 'other-key' }] }); r = await s.call('PUT', '/api/templates/user/4', mine());
  assert.strictEqual(r.status, 400); assert.match(r.json.error, /key of a saved template cannot change/);
  s = await setup(t); assert.strictEqual((await s.call('PUT', '/api/templates/user/abc', mine())).status, 400);
});

test('a database error gives a generic 500 and the detail only goes to the log', async t => {
  const s = await setup(t, { failWith: 'secret detail: password=hunter2' }), r = await s.call('GET', '/api/templates/user');
  assert.strictEqual(r.status, 500); assert.doesNotMatch(JSON.stringify(r.json), /hunter2/); assert.match(s.log.join(' '), /hunter2/);
});

test('without a user id the owner is null, so rows are matched with IS NOT DISTINCT FROM', async t => {
  const s = await setup(t, { userId: null, rows: [] }); await s.call('GET', '/api/templates/user');
  assert.deepStrictEqual(s.q[0].params, [null]);
});

// ---- E4b3: schema and mounting ----
const S = require('../server');
const quiet = { log() {}, warn() {}, error() {} };

test('schema: owner_id column, no global key constraint, key unique per owner', () => {
  assert.match(S.SCHEMA_SQL, /ALTER TABLE case_templates ADD COLUMN IF NOT EXISTS owner_id INTEGER;/);
  assert.match(S.SCHEMA_SQL, /ALTER TABLE case_templates DROP CONSTRAINT IF EXISTS case_templates_key_key;/);
  assert.match(S.SCHEMA_SQL, /CREATE UNIQUE INDEX IF NOT EXISTS case_templates_owner_key ON case_templates \(COALESCE\(owner_id, 0\), key\);/);
});

test('mounted in the real server: save and list reach the pool, and the save is audited without the template body', async t => {
  const audit = [], q = [];
  const pool = { query: async (sql, params) => { q.push({ sql, params }); return { rows: /INSERT/.test(sql) ? [{ id: 5, key: 'my-review', title: 'secrettitle', body: {} }] : [] }; }, connect: async () => { throw new Error('no db'); } };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}/api/templates/user`, hdr = { 'content-type': 'application/json' };
  const res = await fetch(base, { method: 'POST', headers: hdr, body: JSON.stringify(mine('my-review', { title: 'secrettitle' })) });
  assert.strictEqual(res.status, 201, JSON.stringify(await res.json()));
  assert.strictEqual((await fetch(base)).status, 200);
  await new Promise(r => setTimeout(r, 100));
  assert.ok(q.some(c => /INSERT INTO case_templates/.test(c.sql)));
  assert.ok(audit.some(a => a.action === 'template.save'), JSON.stringify(audit.map(a => a.action)));
  assert.doesNotMatch(JSON.stringify(audit), /secrettitle/);
});

// ---- F7b: AI-drafted templates are saved as draft and run only after a person reviews them ----
const aiRow = (id, key, over = {}) => ({ id, key, title: 'AI draft', origin: 'ai', status: 'draft', reviewed_by: null, reviewed_at: null, body: { ...base, key, status: 'draft' }, ...over });

test('F7b: source ai saves origin ai, status draft in column and body, even when the body says reviewed', async t => {
  const s = await setup(t, { rows: sql => /^SELECT key/.test(sql) ? [] : [aiRow(5, 'ai-1')] });
  const r = await s.call('POST', '/api/templates/user', { ...mine('ai-1', { status: 'reviewed' }), source: 'ai' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.json)); assert.strictEqual(r.json.template.status, 'draft'); assert.strictEqual(r.json.template.origin, 'ai');
  const ins = s.q.find(x => /INSERT/.test(x.sql)); assert.strictEqual(ins.params[4], 'ai'); assert.strictEqual(JSON.parse(ins.params[2]).status, 'draft');
  for (const bad of [{ source: 'human' }, { source: 'ai', review: true }, { review: 'yes' }]) assert.strictEqual((await s.call('POST', '/api/templates/user', { ...mine('ai-2'), ...bad })).status, 400);
});

test('F7b: review on an AI draft stores reviewed with who and when; a plain save puts it back to draft', async t => {
  const calls = [], s = await setup(t, { rows: sql => /^SELECT key/.test(sql) ? [{ key: 'ai-1', origin: 'ai' }] : [aiRow(5, 'ai-1', /reviewed_at = NOW/.test(sql) ? { status: 'reviewed', reviewed_by: 'a@b.test', reviewed_at: '2026-12-03T10:00:00Z' } : {})] });
  s.q.length = 0; calls.push(s);
  const noMail = await s.call('PUT', '/api/templates/user/5', { ...mine('ai-1'), review: true });
  assert.strictEqual(noMail.status, 400); assert.ok(!s.q.some(x => /UPDATE/.test(x.sql)), 'no reviewer known, nothing written');
  const s2 = await setup(t, { rows: sql => /^SELECT key/.test(sql) ? [{ key: 'ai-1', origin: 'ai' }] : [aiRow(5, 'ai-1', /reviewed_at = NOW/.test(sql) ? { status: 'reviewed', reviewed_by: 'a@b.test', reviewed_at: '2026-12-03T10:00:00Z' } : {})], email: 'a@b.test' });
  const ok = await s2.call('PUT', '/api/templates/user/5', { ...mine('ai-1'), review: true });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.json)); assert.deepStrictEqual([ok.json.template.status, ok.json.template.reviewedBy], ['reviewed', 'a@b.test']);
  const up = s2.q.find(x => /UPDATE/.test(x.sql)); assert.strictEqual(up.params[4], 'reviewed'); assert.strictEqual(up.params[5], 'a@b.test'); assert.strictEqual(JSON.parse(up.params[1]).status, 'reviewed');
  const plain = await s2.call('PUT', '/api/templates/user/5', mine('ai-1', { status: 'reviewed' }));
  assert.strictEqual(plain.json.template.status, 'draft'); const up2 = s2.q.filter(x => /UPDATE/.test(x.sql)).pop();
  assert.strictEqual(up2.params[4], 'draft'); assert.strictEqual(up2.params[5], null); assert.match(up2.sql, /reviewed_at = NULL/); assert.strictEqual(JSON.parse(up2.params[1]).status, 'draft');
});

test('F7b: a person\'s own template cannot be "reviewed", and source cannot be sent on update', async t => {
  const s = await setup(t, { email: 'a@b.test', rows: sql => /^SELECT key/.test(sql) ? [{ key: 'my-review', origin: 'user' }] : [row(3, 'my-review')] });
  assert.strictEqual((await s.call('PUT', '/api/templates/user/3', { ...mine(), review: true })).status, 400);
  assert.strictEqual((await s.call('PUT', '/api/templates/user/3', { ...mine(), source: 'ai' })).status, 400);
  assert.ok(!s.q.some(x => /UPDATE/.test(x.sql)));
});

test('F7b: a row that says reviewed without a name and time is still a draft', async t => {
  const s = await setup(t, { rows: [aiRow(5, 'ai-1', { status: 'reviewed' })] }), r = await s.call('GET', '/api/templates/user');
  assert.strictEqual(r.json.templates[0].status, 'draft'); assert.strictEqual(r.json.templates[0].reviewedBy, null);
});
