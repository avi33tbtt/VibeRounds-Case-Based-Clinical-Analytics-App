'use strict';
// S34.20b: copy of test/llm-preview.test.js run against llm-prepare-browser.js (the browser preview store). Pure: no model, no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const { createPreviewStore, PreviewError } = require('../llm-prepare-browser');
const { buildPayload, serialize, sha256 } = require('../llm-payload-browser');

const S = 'a'.repeat(64), O = 'b'.repeat(64);
const record = { patient: { id: 'p1', caseKey: 'batch:x/p1', age: 60, gender: 'female' }, conditions: [{ code: '44054006', system: 'http://snomed.info/sct' }] };
const mkBuilt = () => buildPayload({ feature: 'case-summary', mode: 'v2', caseRecord: record });
const clock = (t0 = 1000) => { const c = { t: t0, now: () => c.t }; return c; };
const mine = { userId: 1, sessionHash: S };

test('put returns an unguessable id; take gives back exactly the previewed JSON, once', () => {
  const st = createPreviewStore(), b = mkBuilt(), id = st.put({ ...mine, cases: 1, built: b });
  assert.match(id, /^[0-9a-f]{32}$/); assert.notStrictEqual(id, st.put({ ...mine, cases: 1, built: b }));
  const r = st.take(id, mine);
  assert.ok(r.ok); assert.strictEqual(r.entry.json, serialize(b.payload)); assert.deepStrictEqual(r.entry.payload, b.payload);
  assert.strictEqual(r.entry.payloadHash, b.payloadHash); assert.strictEqual(r.entry.bytes, b.bytes);
  assert.strictEqual(r.entry.feature, 'case-summary'); assert.strictEqual(r.entry.mode, 'v2'); assert.strictEqual(r.entry.cases, 1);
  assert.deepStrictEqual(st.take(id, mine), { ok: false, code: 'PREVIEW_NOT_FOUND' }, 'second take refused');
});

test('another user or another session cannot take it, and cannot destroy it', () => {
  const st = createPreviewStore(), id = st.put({ ...mine, cases: 1, built: mkBuilt() });
  assert.strictEqual(st.take(id, { userId: 2, sessionHash: S }).code, 'PREVIEW_NOT_FOUND');
  assert.strictEqual(st.take(id, { userId: 1, sessionHash: O }).code, 'PREVIEW_NOT_FOUND');
  assert.strictEqual(st.take(id, { userId: null, sessionHash: S }).code, 'PREVIEW_NOT_FOUND');
  assert.strictEqual(st.take(id, undefined).code, 'PREVIEW_NOT_FOUND');
  assert.strictEqual(st.size(), 1); assert.ok(st.take(id, mine).ok);
});

test('a signed-out (null) user is matched only with null, and an unknown or non-text id is not found', () => {
  const st = createPreviewStore(), id = st.put({ userId: null, sessionHash: S, cases: 1, built: mkBuilt() });
  assert.strictEqual(st.take(id, { userId: 1, sessionHash: S }).code, 'PREVIEW_NOT_FOUND');
  assert.ok(st.take(id, { sessionHash: S }).ok, 'missing userId counts as null');
  for (const bad of ['0'.repeat(32), '', undefined, null, 5, {}]) assert.strictEqual(st.take(bad, mine).code, 'PREVIEW_NOT_FOUND');
});

test('expiry: an entry is usable up to the last moment, then refused as expired and dropped', () => {
  const c = clock(), st = createPreviewStore({ ttlMs: 100, now: c.now });
  const a = st.put({ ...mine, cases: 1, built: mkBuilt() }); c.t += 99; assert.ok(st.take(a, mine).ok);
  const b = st.put({ ...mine, cases: 1, built: mkBuilt() }); c.t += 100;
  assert.strictEqual(st.take(b, mine).code, 'PREVIEW_EXPIRED'); assert.strictEqual(st.take(b, mine).code, 'PREVIEW_NOT_FOUND'); assert.strictEqual(st.size(), 0);
});

test('size drops expired entries; a full store drops the oldest, not the newest', () => {
  const c = clock(), st = createPreviewStore({ ttlMs: 100, max: 2, now: c.now });
  const a = st.put({ ...mine, cases: 1, built: mkBuilt() }), b = st.put({ ...mine, cases: 1, built: mkBuilt() }), d = st.put({ ...mine, cases: 1, built: mkBuilt() });
  assert.strictEqual(st.size(), 2); assert.strictEqual(st.take(a, mine).code, 'PREVIEW_NOT_FOUND'); assert.ok(st.take(b, mine).ok); assert.ok(st.take(d, mine).ok);
  st.put({ ...mine, cases: 1, built: mkBuilt() }); c.t += 100; assert.strictEqual(st.size(), 0);
  st.put({ ...mine, cases: 1, built: mkBuilt() }); st.clear(); assert.strictEqual(st.size(), 0);
});

test('an id that is already used is not reused', () => {
  const ids = ['x1', 'x1', 'x2']; const st = createPreviewStore({ randomId: () => ids.shift() });
  assert.strictEqual(st.put({ ...mine, cases: 1, built: mkBuilt() }), 'x1'); assert.strictEqual(st.put({ ...mine, cases: 1, built: mkBuilt() }), 'x2');
});

test('put refuses a payload that does not match its hash or byte count, and bad inputs', () => {
  const st = createPreviewStore(), b = mkBuilt(), ok = { ...mine, cases: 1, built: b };
  const refuse = (o, re) => assert.throws(() => st.put(o), e => e instanceof PreviewError && e.code === 'BAD_PREVIEW' && re.test(e.message));
  refuse({ ...ok, built: { ...b, payloadHash: sha256('other') } }, /payloadHash/);
  refuse({ ...ok, built: { ...b, bytes: b.bytes + 1 } }, /bytes/);
  refuse({ ...ok, built: { ...b, payload: { ...b.payload, extra: 1 } } }, /payloadHash/);
  refuse({ ...ok, sessionHash: 'short' }, /sessionHash/); refuse({ ...ok, userId: '1' }, /userId/);
  refuse({ ...ok, cases: 0 }, /cases/); refuse({ ...ok, cases: 1.5 }, /cases/); refuse({ ...ok, built: null }, /buildPayload/);
  refuse({ ...ok, built: { ...b, categories: 'x' } }, /categories/); refuse({ ...ok, built: { ...b, feature: '' } }, /feature/);
  assert.strictEqual(st.size(), 0, 'nothing was stored');
});

test('the stored copy cannot be changed by editing the object passed in; settings are checked', () => {
  const st = createPreviewStore(), b = mkBuilt(), id = st.put({ ...mine, cases: 1, built: b });
  b.payload.injected = 'x'; b.categories.push('secrets');
  const r = st.take(id, mine); assert.ok(r.ok); assert.ok(!('injected' in r.entry.payload)); assert.ok(!r.entry.categories.includes('secrets'));
  assert.throws(() => createPreviewStore({ ttlMs: 0 }), /ttlMs/); assert.throws(() => createPreviewStore({ max: 0 }), /max/); assert.throws(() => createPreviewStore({ ttlMs: 1.5 }), /ttlMs/);
});

test('static: the module keeps nothing on disk and never logs', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'llm-prepare-browser.js'), 'utf8').split('module.exports.selftest')[0].replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /require\('(fs|node:fs|child_process|http|https|net)'\)|console\.(log|error|warn)\(|process\.env/);
});
