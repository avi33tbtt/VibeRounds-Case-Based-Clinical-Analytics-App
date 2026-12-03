'use strict';
// Checks for row G2b1: enrichment-review.js (a person approves, edits or rejects a stored proposal; bulk approve). Stub pool (an in-memory code_enrichment); no database.
const test = require('node:test');
const assert = require('node:assert');
const { EngineError } = require('../case-analytics');
const R = require('../enrichment-review');

const row = (text_key, o = {}) => ({ domain: 'dx', text_key, status: 'proposed', assertion: 'confirmed', system: 'http://snomed.info/sct', code: '44054006', display: 'Diabetes mellitus type 2', confidence: 0.9, reviewed_by: null, reviewed_at: null, bulk_approved: false, ...o });
function pool(rows, { fail = false } = {}) {
  const t = new Map(rows.map(r => [`${r.domain}|${r.text_key}`, r])), log = [];
  const stamp = (r, who) => { r.reviewed_by = who; r.reviewed_at = new Date('2026-12-03T00:00:00Z'); };
  return { t, log, async query(q, p) {
    log.push({ q, p }); if (fail) throw new Error('secret db text');
    if (/^SELECT 1 FROM code_enrichment/.test(q)) return { rows: t.has(`${p[0]}|${p[1]}`) ? [{ '?column?': 1 }] : [] };
    if (/^UPDATE code_enrichment SET status = 'edited'/.test(q)) { const r = t.get(`${p[0]}|${p[1]}`); if (!r) return { rows: [] }; Object.assign(r, { status: 'edited', system: p[2], code: p[3], display: p[4], assertion: p[5] || r.assertion, bulk_approved: false }); stamp(r, p[6]); return { rows: [{ ...r }] }; }
    if (/^UPDATE code_enrichment SET status = 'approved', reviewed_by/.test(q)) { const r = t.get(`${p[0]}|${p[1]}`); if (!r || r.code === null || r.system === null) return { rows: [] }; Object.assign(r, { status: 'approved', bulk_approved: false }); stamp(r, p[2]); return { rows: [{ ...r }] }; }
    if (/^UPDATE code_enrichment SET status = 'rejected'/.test(q)) { const r = t.get(`${p[0]}|${p[1]}`); if (!r) return { rows: [] }; Object.assign(r, { status: 'rejected', bulk_approved: false }); stamp(r, p[2]); return { rows: [{ ...r }] }; }
    if (/^UPDATE code_enrichment SET status = 'approved', bulk_approved = TRUE/.test(q)) {
      const out = []; for (const r of t.values()) if (r.domain === p[0] && r.status === 'proposed' && r.code !== null && r.system !== null && r.assertion === 'confirmed' && r.confidence >= p[1] && (!p[3] || p[3].includes(r.text_key))) { Object.assign(r, { status: 'approved', bulk_approved: true }); stamp(r, p[2]); out.push({ text_key: r.text_key }); }
      return { rows: out };
    }
    throw new Error('unexpected sql: ' + q.slice(0, 60));
  } };
}
const rej = (pr, code) => assert.rejects(pr, e => e instanceof EngineError && e.status === code, `expected ${code}`);
const base = { domain: 'dx', reviewer: 'dr@example.org' };

test('approve: stored code and system are kept, status approved, reviewer and time stored, text key normalised', async () => {
  const db = pool([row('sugar diabetes')]), r = await R.reviewOne({ pool: db, ...base, text: '  Sugar   Diabetes ', decision: 'approve' });
  assert.deepStrictEqual([r.status, r.code, r.system, r.reviewedBy, r.text], ['approved', '44054006', 'http://snomed.info/sct', 'dr@example.org', 'sugar diabetes']); assert.ok(r.reviewedAt);
  assert.strictEqual(db.t.get('dx|sugar diabetes').bulk_approved, false);
});

test('approve of a proposal without a code is 409 NO_CODE and nothing changes; an unknown string is 404', async () => {
  const db = pool([row('zzz', { code: null, system: null, display: null, confidence: null })]);
  await rej(R.reviewOne({ pool: db, ...base, text: 'zzz', decision: 'approve' }), 409); assert.strictEqual(db.t.get('dx|zzz').status, 'proposed');
  await rej(R.reviewOne({ pool: db, ...base, text: 'nope', decision: 'approve' }), 404); await rej(R.reviewOne({ pool: db, ...base, text: 'nope', decision: 'reject' }), 404);
  await rej(R.reviewOne({ pool: db, ...base, text: 'nope', decision: 'edit', system: 'S', code: '1' }), 404);
});

test('edit: the person gives system and code; display is empty unless given; assertion stays unless given; works on a proposal without a code', async () => {
  const db = pool([row('htn'), row('zzz', { code: null, system: null, display: null })]);
  const a = await R.reviewOne({ pool: db, ...base, text: 'htn', decision: 'edit', system: ' http://snomed.info/sct ', code: 38341003 });
  assert.deepStrictEqual([a.status, a.system, a.code, a.display, a.assertion], ['edited', 'http://snomed.info/sct', '38341003', null, 'confirmed']);
  const b = await R.reviewOne({ pool: db, ...base, text: 'zzz', decision: 'edit', system: 'S', code: 'X1', display: 'Thing', assertion: 'suspected' }); assert.deepStrictEqual([b.status, b.display, b.assertion], ['edited', 'Thing', 'suspected']);
});

test('reject keeps the row and its code but marks it rejected; a decided row can be decided again', async () => {
  const db = pool([row('htn')]); const a = await R.reviewOne({ pool: db, ...base, text: 'htn', decision: 'reject' }); assert.deepStrictEqual([a.status, a.code], ['rejected', '44054006']);
  const b = await R.reviewOne({ pool: db, ...base, text: 'htn', decision: 'approve' }); assert.strictEqual(b.status, 'approved');
});

test('input checks: pool, domain, decision, text, reviewer, edit fields and assertion', async () => {
  const db = pool([row('a')]), ok = { pool: db, ...base, text: 'a', decision: 'approve' };
  await rej(R.reviewOne({ ...ok, pool: null }), 500); await rej(R.reviewOne({ ...ok, domain: 'xx' }), 400); await rej(R.reviewOne({ ...ok, domain: undefined }), 400); await rej(R.reviewOne({ ...ok, decision: 'delete' }), 400);
  await rej(R.reviewOne({ ...ok, text: '   ' }), 400); await rej(R.reviewOne({ ...ok, text: 5 }), 400); await rej(R.reviewOne({ ...ok, text: 'x'.repeat(501) }), 400);
  await rej(R.reviewOne({ ...ok, reviewer: '' }), 400); await rej(R.reviewOne({ ...ok, reviewer: 'x'.repeat(61) }), 400); await rej(R.reviewOne({ ...ok, reviewer: undefined }), 400);
  const ed = { ...ok, decision: 'edit', system: 'S', code: '1' };
  await rej(R.reviewOne({ ...ed, system: '' }), 400); await rej(R.reviewOne({ ...ed, code: undefined }), 400); await rej(R.reviewOne({ ...ed, code: 'c'.repeat(101) }), 400); await rej(R.reviewOne({ ...ed, system: 's'.repeat(201) }), 400);
  await rej(R.reviewOne({ ...ed, display: 'd'.repeat(501) }), 400); await rej(R.reviewOne({ ...ed, assertion: 'maybe' }), 400);
  assert.strictEqual(db.log.length, 0, 'bad input never reaches the database');
});

test('bulk approve: only proposed rows with a code, confirmed, at or above the confidence; decided and doubtful ones stay', async () => {
  const db = pool([row('hi', { confidence: 0.95 }), row('edge', { confidence: 0.8 }), row('low', { confidence: 0.79 }), row('susp', { assertion: 'suspected', confidence: 1 }), row('nocode', { code: null, system: null, confidence: null }), row('done', { status: 'rejected', confidence: 1 }), row('ed', { status: 'edited', confidence: 1 }), row('other', { domain: 'rx', confidence: 1 })]);
  const r = await R.bulkApprove({ pool: db, domain: 'dx', minConfidence: 0.8, reviewer: 'dr@example.org' });
  assert.deepStrictEqual(r, { domain: 'dx', minConfidence: 0.8, approved: 2 });
  assert.deepStrictEqual(['hi', 'edge'].map(k => [db.t.get('dx|' + k).status, db.t.get('dx|' + k).bulk_approved, db.t.get('dx|' + k).reviewed_by]), [['approved', true, 'dr@example.org'], ['approved', true, 'dr@example.org']]);
  assert.deepStrictEqual(['low', 'susp', 'nocode', 'done', 'ed'].map(k => db.t.get('dx|' + k).status), ['proposed', 'proposed', 'proposed', 'rejected', 'edited']); assert.strictEqual(db.t.get('rx|other').status, 'proposed');
});

test('bulk approve with texts touches only those strings; one person decision clears bulk_approved', async () => {
  const db = pool([row('a', { confidence: 1 }), row('b', { confidence: 1 })]);
  assert.strictEqual((await R.bulkApprove({ pool: db, domain: 'dx', minConfidence: 0.5, texts: [' A ', 'A', 'zzz'], reviewer: 'x' })).approved, 1); assert.strictEqual(db.t.get('dx|b').status, 'proposed');
  assert.strictEqual(db.t.get('dx|a').bulk_approved, true); await R.reviewOne({ pool: db, ...base, text: 'a', decision: 'approve' }); assert.strictEqual(db.t.get('dx|a').bulk_approved, false);
});

test('bulk approve input checks and database failure give safe errors', async () => {
  const db = pool([row('a')]), ok = { pool: db, domain: 'dx', minConfidence: 0.9, reviewer: 'x' };
  for (const o of [{ minConfidence: 0.49 }, { minConfidence: 1.01 }, { minConfidence: '0.9' }, { minConfidence: NaN }, { minConfidence: undefined }, { texts: [] }, { texts: 'a' }, { texts: [5] }, { texts: ['  '] }, { texts: Array.from({ length: 501 }, (_, n) => 's' + n) }, { domain: 'xx' }, { reviewer: '' }]) await rej(R.bulkApprove({ ...ok, ...o }), 400);
  assert.strictEqual(db.log.length, 0);
  const bad = pool([row('a')], { fail: true });
  await assert.rejects(R.bulkApprove({ ...ok, pool: bad }), e => e instanceof EngineError && e.status === 500 && !/secret/.test(e.message));
  await assert.rejects(R.reviewOne({ pool: bad, ...base, text: 'a', decision: 'approve' }), e => e instanceof EngineError && e.status === 500 && !/secret/.test(e.message));
  for (const l of bad.log) assert.ok(Array.isArray(l.p) && !/'a'/.test(l.q), 'values are bound');
});
