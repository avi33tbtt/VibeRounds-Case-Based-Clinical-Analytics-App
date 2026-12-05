'use strict';
// Preview store (tracker row F2c1): holds what a person was SHOWN in "Preview what will be sent" until it is sent, so Send can only ever send exactly that.
//   createPreviewStore({ ttlMs = 600000, max = 200, now, randomId })  -> { put, take, size, clear }
//   put({ userId, sessionHash, cases, built })  built = the result of llm.js buildPayload; returns the preview id (32 hex, unguessable).
//   (D10a) `built.refs` (source references per payload row, from buildPayload) is kept in the entry next to the payload: not in the JSON, the hash or the preview.
//   take(id, { userId, sessionHash })           -> { ok: true, entry } once only, or { ok: false, code } with code PREVIEW_NOT_FOUND or PREVIEW_EXPIRED.
// Rules: single use (a taken entry is gone); another user or session gets PREVIEW_NOT_FOUND and the entry stays; an expired entry is dropped;
// the oldest entry goes when the store is full. The store keeps the exact JSON text that was previewed and checks its SHA-256 and byte count on the
// way in and again on the way out, so a changed payload is refused. In memory only: nothing is written to disk, and the payload is never logged.
// Self-test:  node llm-preview.js --selftest

const crypto = require('crypto');
const { serialize, sha256 } = require('./llm');

class PreviewError extends Error { constructor(m) { super(m); this.name = 'PreviewError'; this.code = 'BAD_PREVIEW'; } }
const bad = m => new PreviewError(m);
const HEX64 = /^[0-9a-f]{64}$/;
const sameOwner = (e, o) => !!o && e.userId === (o.userId === undefined ? null : o.userId) && e.sessionHash === o.sessionHash;

function createPreviewStore({ ttlMs = 600000, max = 200, now = Date.now, randomId = () => crypto.randomBytes(16).toString('hex') } = {}) {
  if (!Number.isInteger(ttlMs) || ttlMs < 1) throw bad('ttlMs must be a positive whole number');
  if (!Number.isInteger(max) || max < 1) throw bad('max must be a positive whole number');
  const map = new Map();   // insertion order = oldest first
  const sweep = () => { const t = now(); for (const [id, e] of map) if (e.expiresAt <= t) map.delete(id); };

  function put({ userId = null, sessionHash, cases, built } = {}) {
    if (userId !== null && !Number.isInteger(userId)) throw bad('userId must be a whole number or null');
    if (typeof sessionHash !== 'string' || !HEX64.test(sessionHash)) throw bad('sessionHash must be 64 hex characters');
    if (!Number.isInteger(cases) || cases < 1) throw bad('cases must be a whole number of at least 1');
    if (!built || typeof built !== 'object' || !built.payload || typeof built.payload !== 'object') throw bad('built must be the result of buildPayload');
    for (const k of ['feature', 'mode']) if (typeof built[k] !== 'string' || !built[k]) throw bad(k + ' is missing');
    if (!Array.isArray(built.categories) || !built.categories.every(c => typeof c === 'string')) throw bad('categories must be a list of text');
    const json = serialize(built.payload);
    if (!HEX64.test(built.payloadHash || '') || sha256(json) !== built.payloadHash) throw bad('payloadHash does not match the payload');
    if (Buffer.byteLength(json, 'utf8') !== built.bytes) throw bad('bytes does not match the payload');
    if (built.refs !== undefined && (built.refs === null || typeof built.refs !== 'object' || Array.isArray(built.refs))) throw bad('refs must be an object');
    sweep();
    while (map.size >= max) map.delete(map.keys().next().value);
    let id = randomId(); while (map.has(id)) id = randomId();
    map.set(id, { userId, sessionHash, cases, feature: built.feature, mode: built.mode, categories: [...built.categories], bytes: built.bytes, payloadHash: built.payloadHash, json, refs: built.refs ? JSON.parse(JSON.stringify(built.refs)) : null, createdAt: now(), expiresAt: now() + ttlMs });
    return id;
  }

  function take(id, owner) {
    const e = typeof id === 'string' ? map.get(id) : undefined;
    if (!e || !sameOwner(e, owner)) return { ok: false, code: 'PREVIEW_NOT_FOUND' };
    map.delete(id);
    if (e.expiresAt <= now()) return { ok: false, code: 'PREVIEW_EXPIRED' };
    if (sha256(e.json) !== e.payloadHash) return { ok: false, code: 'PREVIEW_NOT_FOUND' };   // changed since it was shown: refuse
    const { json, ...rest } = e;
    return { ok: true, entry: { ...rest, json, payload: JSON.parse(json) } };
  }
  return { put, take, size: () => { sweep(); return map.size; }, clear: () => map.clear() };
}

module.exports = { createPreviewStore, PreviewError };

module.exports.selftest = () => {
  const assert = require('assert'), { buildPayload } = require('./llm');
  let t = 1000; const now = () => t, S = 'a'.repeat(64), O = 'b'.repeat(64);
  const built = buildPayload({ feature: 'case-summary', mode: 'v2', caseRecord: { patient: { id: 'p1', caseKey: 'batch:x/p1', age: 60, gender: 'female' }, conditions: [{ code: '44054006', system: 'http://snomed.info/sct' }] } });
  const st = createPreviewStore({ ttlMs: 100, max: 2, now });
  const id = st.put({ userId: 1, sessionHash: S, cases: 1, built }); assert.match(id, /^[0-9a-f]{32}$/);
  assert.deepStrictEqual(st.take(id, { userId: 2, sessionHash: S }), { ok: false, code: 'PREVIEW_NOT_FOUND' });
  assert.deepStrictEqual(st.take(id, { userId: 1, sessionHash: O }), { ok: false, code: 'PREVIEW_NOT_FOUND' }); assert.strictEqual(st.size(), 1);
  const r = st.take(id, { userId: 1, sessionHash: S }); assert.ok(r.ok); assert.strictEqual(r.entry.json, serialize(built.payload)); assert.strictEqual(r.entry.payloadHash, built.payloadHash);
  assert.strictEqual(st.take(id, { userId: 1, sessionHash: S }).code, 'PREVIEW_NOT_FOUND');
  const id2 = st.put({ userId: null, sessionHash: S, cases: 1, built }); t += 100; assert.strictEqual(st.take(id2, { userId: null, sessionHash: S }).code, 'PREVIEW_EXPIRED');
  assert.throws(() => st.put({ userId: 1, sessionHash: S, cases: 1, built: { ...built, payloadHash: 'c'.repeat(64) } }), /does not match/);
  console.log('llm-preview selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) { try { module.exports.selftest(); } catch (e) { console.error(e); process.exit(1); } }
