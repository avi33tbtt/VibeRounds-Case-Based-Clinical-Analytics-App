'use strict';
// Code enrichment, review routes (tracker row G2b2). A PERSON decides on stored proposals; the model is not involved and no patient data is read.
//   PUT  /api/enrichment/:domain/decision   body { text, decision: "approve"|"edit"|"reject", system?, code?, display?, assertion? }
//        The string goes in the BODY, not the URL: the audit log keeps the request path, and record text must not land in it. The path still matches the existing
//        audit rule `enrichment.review` (target = domain).
//        -> { success, row }                                   (`reviewOne` in enrichment-review.js)
//   POST /api/enrichment/bulk-approve   body { domain, minConfidence (0.5 to 1), texts?: [...] }
//        -> { success, domain, minConfidence, approved }       (`bulkApprove`: only proposed, confirmed rows that have a code at or above the confidence)
//   GET  /api/enrichment/proposals?domain=&status=&limit=&offset=   (row G2b3a) stored proposals and decisions, newest change first (limit 1 to 200, default 50)
//        -> { success, rows: [{ domain, text, status, assertion, system, code, display, confidence, model, promptVersion, reviewedBy, reviewedAt, bulkApproved }],
//             counts: { proposed, approved, edited, rejected } (for the domain filter), total (for both filters), limit, offset }. Main pool, strings and codes only; audited as data.view.
//   GET  /api/enrichment/coverage?cases=<key>,<key>&domain=dx|rx|ob|pr|al   (row G2b3b) the uncoded strings of a basket, with candidate codes
//        -> { success, domain, coverage: { cases, totals, strings, stringsTotal, truncated, notes }, candidates: { counts, sources, strings: [{ text, records, cases, enrichment, status, candidates }] } }
//        Basket rules as `POST /api/query/run` (1 to 20 case keys of one batch scope); `coverage()` then `withCandidates()` on the READ-ONLY pool; no model, strings and counts only;
//        audited by the existing `data.view` rule. Errors: 400 BAD_REQUEST, 404 SCOPE_NOT_FOUND / CASES_NOT_FOUND, 504 TIMEOUT, 500 INTERNAL.
//   POST /api/enrichment/propose/prepare  body { domain, strings } -> { counts, results, notes, batches: [{ index, items: [{ i, text, candidates: [{ system, code, display }] }] }] }  (S34.24a2)
//   POST /api/enrichment/propose/store    body { domain, picks: [{ text, code?, assertion?, confidence? }] (1 to 50), model? } -> { counts, results }: every pick is re-checked against the candidates
// The two review routes need a signed-in user (the e-mail is stored as `reviewed_by` with the time; without one: 401, fail closed). Permission app:access (as the other case routes);
// audited by the rules `enrichment.review` and `enrichment.bulk_approve` in security.js, which keep the route and the domain, never the string or the code.
// Errors: 400 BAD_REQUEST, 401 AUTH_REQUIRED, 404 NOT_FOUND, 409 NO_CODE, 500 INTERNAL (database text never leaves).
// Self-test:  node enrichment-routes.js --selftest

const express = require('express');
const { EngineError } = require('./case-analytics');
const { reviewOne, bulkApprove, DOMAINS } = require('./enrichment-review');
const { coverage, withCandidates } = require('./enrichment');
const { parseBasketInput } = require('./cases');
const { candidateBatches, storePicks } = require('./enrichment-propose');

const STATUSES = ['proposed', 'approved', 'edited', 'rejected'];
const COLS = 'domain, text_key, status, assertion, system, code, display, confidence::float8 AS confidence, model, prompt_version, reviewed_by, reviewed_at, bulk_approved';
const one = v => (Array.isArray(v) ? v[v.length - 1] : v);
const intIn = (v, lo, hi, d) => { v = one(v); if (v === undefined || v === '') return d; if (typeof v !== 'string' || !/^\d{1,6}$/.test(v) || Number(v) < lo || Number(v) > hi) return null; return Number(v); };

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const emailOf = req => (req.user && typeof req.user.email === 'string' ? req.user.email.trim().slice(0, 60) : '');

function register(app, { pool } = {}) {
  const json = express.json({ limit: '100kb' });
  const parse = (req, res, next) => json(req, res, err => err ? res.status(400).json({ success: false, code: 'BAD_REQUEST', error: 'The request body is not valid JSON.' }) : next());
  const fail = (res, err) => {
    if (err instanceof EngineError || (err && err.name === 'LlmError' && Number.isInteger(err.status))) return res.status(err.status === 502 ? 422 : err.status).json({ success: false, code: err.code, error: err.message });
    const l = app.locals && app.locals.logger || console; if (l.error) l.error('Enrichment review failed:', err && err.message);
    res.status(500).json({ success: false, code: 'INTERNAL', error: 'The review failed.' });
  };
  const gate = (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!emailOf(req)) { res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Sign in to review proposals.' }); return null; }
    if (!isObj(req.body)) { res.status(400).json({ success: false, code: 'BAD_REQUEST', error: 'Request body must be a JSON object.' }); return null; }
    return emailOf(req);
  };
  app.get('/api/enrichment/proposals', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const no = (c, m) => res.status(400).json({ success: false, code: 'BAD_REQUEST', error: m });
    const domain = one(req.query.domain) === undefined || one(req.query.domain) === '' ? null : one(req.query.domain), status = one(req.query.status) === undefined || one(req.query.status) === '' ? null : one(req.query.status);
    if (domain !== null && !DOMAINS.includes(domain)) return no(400, `domain must be one of ${DOMAINS.join(', ')}.`);
    if (status !== null && !STATUSES.includes(status)) return no(400, `status must be one of ${STATUSES.join(', ')}.`);
    const limit = intIn(req.query.limit, 1, 200, 50), offset = intIn(req.query.offset, 0, 1000000, 0);
    if (limit === null || offset === null) return no(400, 'limit must be 1 to 200 and offset 0 or more.');
    try {
      const rows = (await pool.query(`SELECT ${COLS} FROM code_enrichment WHERE ($1::text IS NULL OR domain = $1) AND ($2::text IS NULL OR status = $2) ORDER BY updated_at DESC, id DESC LIMIT $3 OFFSET $4`, [domain, status, limit, offset])).rows;
      const by = (await pool.query('SELECT status, count(*)::int AS n FROM code_enrichment WHERE ($1::text IS NULL OR domain = $1) GROUP BY status', [domain])).rows;
      const counts = Object.fromEntries(STATUSES.map(k => [k, 0])); for (const r of by) if (STATUSES.includes(r.status)) counts[r.status] = Number(r.n);
      res.json({ success: true, rows: rows.map(r => ({ domain: r.domain, text: r.text_key, status: r.status, assertion: r.assertion, system: r.system, code: r.code, display: r.display, confidence: r.confidence === null || r.confidence === undefined ? null : Number(r.confidence), model: r.model ?? null, promptVersion: r.prompt_version ?? null, reviewedBy: r.reviewed_by ?? null, reviewedAt: r.reviewed_at ?? null, bulkApproved: !!r.bulk_approved })),
        counts, total: status ? counts[status] : STATUSES.reduce((a, k) => a + counts[k], 0), limit, offset });
    } catch (err) { fail(res, err); }
  });
  app.get('/api/enrichment/coverage', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const no = m => res.status(400).json({ success: false, code: 'BAD_REQUEST', error: m });
    const cs = one(req.query.cases), domain = one(req.query.domain);
    if (typeof cs !== 'string' || !cs) return no('cases must be a comma-separated list of case keys.');
    if (typeof domain !== 'string' || !domain) return no('domain is required.');
    const basket = parseBasketInput({ keys: cs.split(',') });
    if (basket.error) return no(basket.error);
    try {
      const rp = (app.locals.readonly && app.locals.readonly.pool) || pool, cov = await coverage({ getPool: () => rp, scope: basket.scope, patientIds: basket.patientIds, domain });
      const cand = await withCandidates({ pool: rp, coverage: cov });
      res.json({ success: true, domain: cov.domain, coverage: { cases: cov.cases, totals: cov.totals, strings: cov.strings, stringsTotal: cov.stringsTotal, truncated: cov.truncated, notes: cov.notes }, candidates: { counts: cand.counts, sources: cand.sources, strings: cand.strings } });
    } catch (err) { fail(res, err); }
  });
  // Proposals with the model in the page (S34.24a2). Neither route calls a model or sends anything out; both only touch code_enrichment and the reference tables.
  app.post('/api/enrichment/propose/prepare', parse, async (req, res) => {
    res.set('Cache-Control', 'no-store'); if (!isObj(req.body)) return res.status(400).json({ success: false, code: 'BAD_REQUEST', error: 'Request body must be a JSON object.' });
    try { const r = await candidateBatches({ pool, domain: req.body.domain, strings: req.body.strings }); res.json({ success: true, domain: r.domain, counts: r.counts, results: r.results, notes: r.notes, batches: r.parts.map((items, index) => ({ index, items })) }); } catch (err) { fail(res, err); }
  });
  app.post('/api/enrichment/propose/store', parse, async (req, res) => {
    res.set('Cache-Control', 'no-store'); if (!isObj(req.body)) return res.status(400).json({ success: false, code: 'BAD_REQUEST', error: 'Request body must be a JSON object.' });
    try { res.json({ success: true, ai_generated: true, ...(await storePicks({ pool, domain: req.body.domain, picks: req.body.picks, model: req.body.model })) }); } catch (err) { fail(res, err); }
  });
  app.put('/api/enrichment/:domain/decision', parse, async (req, res) => {
    const who = gate(req, res); if (!who) return;
    const b = req.body;
    try { res.json({ success: true, row: await reviewOne({ pool, domain: req.params.domain, text: b.text, decision: b.decision, reviewer: who, system: b.system, code: b.code, display: b.display, assertion: b.assertion }) }); } catch (err) { fail(res, err); }
  });
  app.post('/api/enrichment/bulk-approve', parse, async (req, res) => {
    const who = gate(req, res); if (!who) return;
    const b = req.body;
    try { res.json({ success: true, ...(await bulkApprove({ pool, domain: b.domain, minConfidence: b.minConfidence, texts: b.texts, reviewer: who })) }); } catch (err) { fail(res, err); }
  });
}

module.exports = { register };

module.exports.selftest = async () => {
  const assert = require('assert'), app = express(), calls = [];
  app.use((req, res, next) => { if (req.headers['x-u']) req.user = { email: req.headers['x-u'] }; next(); });
  register(app, { pool: { async query(q, p) { calls.push(p); return { rows: [] }; } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const go = async (m, path, body, u) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: m, headers: { 'content-type': 'application/json', ...(u ? { 'x-u': u } : {}) }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
    assert.strictEqual((await go('PUT', '/api/enrichment/dx/decision', { text: 'abc', decision: 'reject' })).status, 401);
    assert.strictEqual((await go('PUT', '/api/enrichment/dx/decision', { text: 'abc', decision: 'reject' }, 'me@x.org')).status, 404);
    assert.strictEqual((await go('POST', '/api/enrichment/bulk-approve', { domain: 'dx', minConfidence: 0.1 }, 'me@x.org')).status, 400);
  } finally { await new Promise(r => srv.close(r)); }
  console.log('enrichment-routes selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
