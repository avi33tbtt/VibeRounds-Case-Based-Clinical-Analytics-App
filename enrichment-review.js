'use strict';
// Code enrichment, review store (tracker row G2b1): a PERSON decides on a stored proposal. No model, no route (rows G2b2 and G2b4), nothing is read from patient data.
//   reviewOne({ pool, domain, text, decision, reviewer, system?, code?, display?, assertion? }) -> { domain, text, status, assertion, system, code, display, confidence, reviewedBy, reviewedAt }
//     decision `approve`: the stored row must already have a code and a system (409 NO_CODE otherwise); status `approved`.
//     decision `edit`: the person gives system (1 to 200 characters) and code (1 to 100); display (500) and assertion are optional (assertion else stays as stored; display else empty,
//        because the stored display belonged to the old code); status `edited`.
//     decision `reject`: status `rejected`; any stored code stays on the row but counts nowhere (coverage counts only approved or edited, confirmed, with system and code).
//     Any stored row may be decided again (a person can change their mind); an unknown string is 404 NOT_FOUND. `bulk_approved` is cleared by a person's own decision.
//     `text` is normalised like the cohort `normText` (same key as coverage and proposals). `reviewer` is the signed-in user (1 to 60 characters); it is stored with the time.
//   bulkApprove({ pool, domain, minConfidence, texts?, reviewer }) -> { domain, minConfidence, approved }
//     Approves only rows that are still `proposed`, have a code and a system, assertion `confirmed` and confidence at or above `minConfidence` (0.5 to 1); suspected and negated
//     proposals always need a person's own look. `texts` (optional, up to 500) limits it to those strings. Sets `bulk_approved` so it can be told apart later.
//   Errors are EngineError: BAD_REQUEST 400, NOT_FOUND 404, NO_CODE 409, INTERNAL 500 (database text never leaves). Parameters are always bound.
// Self-test:  node enrichment-review.js --selftest

const { EngineError } = require('./case-analytics');
const { normText } = require('./enrichment');

const DOMAINS = ['dx', 'rx', 'ob', 'pr', 'al', 'im'], ASSERTIONS = ['confirmed', 'suspected', 'negated'], DECISIONS = ['approve', 'edit', 'reject'];
const bad = m => new EngineError(400, 'BAD_REQUEST', m);
const COLS = 'domain, text_key, status, assertion, system, code, display, confidence::float8 AS confidence, reviewed_by, reviewed_at';
const view = r => ({ domain: r.domain, text: r.text_key, status: r.status, assertion: r.assertion, system: r.system, code: r.code, display: r.display, confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence), reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at });
const oneLine = (v, max, what) => { if (typeof v !== 'string') throw bad(`${what} must be text.`); const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(); if (!t || t.length > max) throw bad(`${what} must be 1 to ${max} characters.`); return t; };
function common(pool, domain, reviewer) {
  if (!pool || typeof pool.query !== 'function') throw new EngineError(500, 'INTERNAL', 'The review needs a pool.');
  if (typeof domain !== 'string' || !DOMAINS.includes(domain)) throw bad(`domain must be one of ${DOMAINS.join(', ')}.`);
  return oneLine(reviewer, 60, 'reviewer');
}
const guard = async fn => { try { return await fn(); } catch (e) { if (e instanceof EngineError) throw e; throw new EngineError(500, 'INTERNAL', 'The review failed.'); } };

async function reviewOne({ pool, domain, text, decision, reviewer, system, code, display, assertion } = {}) {
  const who = common(pool, domain, reviewer);
  if (!DECISIONS.includes(decision)) throw bad(`decision must be one of ${DECISIONS.join(', ')}.`);
  if (typeof text !== 'string' || text.length > 500) throw bad('text must be text of at most 500 characters.');
  const key = normText(text); if (!key) throw bad('text has no usable content.');
  let sql, p;
  if (decision === 'edit') {
    const sys = oneLine(system, 200, 'system'), cd = oneLine(typeof code === 'number' ? String(code) : code, 100, 'code');
    const disp = display === undefined || display === null || display === '' ? null : oneLine(display, 500, 'display');
    if (assertion !== undefined && assertion !== null && !ASSERTIONS.includes(assertion)) throw bad(`assertion must be one of ${ASSERTIONS.join(', ')}.`);
    sql = `UPDATE code_enrichment SET status = 'edited', system = $3, code = $4, display = $5, assertion = COALESCE($6, assertion), reviewed_by = $7, reviewed_at = NOW(), updated_at = NOW(), bulk_approved = FALSE WHERE domain = $1 AND text_key = $2 RETURNING ${COLS}`;
    p = [domain, key, sys, cd, disp, assertion || null, who];
  } else if (decision === 'approve') {
    sql = `UPDATE code_enrichment SET status = 'approved', reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW(), bulk_approved = FALSE WHERE domain = $1 AND text_key = $2 AND code IS NOT NULL AND system IS NOT NULL RETURNING ${COLS}`;
    p = [domain, key, who];
  } else {
    sql = `UPDATE code_enrichment SET status = 'rejected', reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW(), bulk_approved = FALSE WHERE domain = $1 AND text_key = $2 RETURNING ${COLS}`;
    p = [domain, key, who];
  }
  return guard(async () => {
    const r = await pool.query(sql, p);
    if (r.rows.length) return view(r.rows[0]);
    const have = await pool.query('SELECT 1 FROM code_enrichment WHERE domain = $1 AND text_key = $2', [domain, key]);
    if (!have.rows.length) throw new EngineError(404, 'NOT_FOUND', 'No proposal is stored for that string.');
    throw new EngineError(409, 'NO_CODE', 'That proposal has no code or system: choose Edit and give them, or Reject.');
  });
}

async function bulkApprove({ pool, domain, minConfidence, texts, reviewer } = {}) {
  const who = common(pool, domain, reviewer);
  if (typeof minConfidence !== 'number' || !Number.isFinite(minConfidence) || minConfidence < 0.5 || minConfidence > 1) throw bad('minConfidence must be a number from 0.5 to 1.');
  let keys = null;
  if (texts !== undefined && texts !== null) {
    if (!Array.isArray(texts) || !texts.length || texts.length > 500) throw bad('texts must be a list of 1 to 500 strings.');
    keys = [...new Set(texts.map(t => { if (typeof t !== 'string' || t.length > 500) throw bad('Every text must be a string of at most 500 characters.'); return normText(t); }).filter(Boolean))];
    if (!keys.length) throw bad('texts has no usable content.');
  }
  const sql = `UPDATE code_enrichment SET status = 'approved', bulk_approved = TRUE, reviewed_by = $3, reviewed_at = NOW(), updated_at = NOW() WHERE domain = $1 AND status = 'proposed' AND code IS NOT NULL AND system IS NOT NULL AND assertion = 'confirmed' AND confidence >= $2${keys ? ' AND text_key = ANY($4::text[])' : ''} RETURNING text_key`;
  const r = await guard(() => pool.query(sql, keys ? [domain, minConfidence, who, keys] : [domain, minConfidence, who]));
  return { domain, minConfidence, approved: r.rows.length };
}

module.exports = { reviewOne, bulkApprove, DOMAINS };

module.exports.selftest = async () => {
  const assert = require('assert'), rows = new Map([['dx|a', { domain: 'dx', text_key: 'a', status: 'proposed', assertion: 'confirmed', system: 'S', code: '1', display: 'One', confidence: 0.9 }]]);
  const pool = { async query(q, p) {
    if (/^UPDATE code_enrichment SET status = 'approved', reviewed_by/.test(q)) { const r = rows.get(`${p[0]}|${p[1]}`); if (!r || !r.code) return { rows: [] }; Object.assign(r, { status: 'approved', reviewed_by: p[2], reviewed_at: new Date() }); return { rows: [{ ...r }] }; }
    return { rows: rows.has(`${p[0]}|${p[1]}`) ? [{ x: 1 }] : [] };
  } };
  const r = await reviewOne({ pool, domain: 'dx', text: ' A ', decision: 'approve', reviewer: 'me@x.org' });
  assert.deepStrictEqual([r.status, r.code, r.reviewedBy], ['approved', '1', 'me@x.org']);
  await assert.rejects(reviewOne({ pool, domain: 'dx', text: 'zz', decision: 'approve', reviewer: 'me' }), e => e.status === 404);
  await assert.rejects(bulkApprove({ pool, domain: 'dx', minConfidence: 0.2, reviewer: 'me' }), e => e.status === 400);
  console.log('enrichment-review selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
