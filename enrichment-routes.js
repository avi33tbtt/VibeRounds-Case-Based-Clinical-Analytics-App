'use strict';
// Code enrichment, review routes (tracker row G2b2). A PERSON decides on stored proposals; the model is not involved and no patient data is read.
//   PUT  /api/enrichment/:domain/decision   body { text, decision: "approve"|"edit"|"reject", system?, code?, display?, assertion? }
//        The string goes in the BODY, not the URL: the audit log keeps the request path, and record text must not land in it. The path still matches the existing
//        audit rule `enrichment.review` (target = domain).
//        -> { success, row }                                   (`reviewOne` in enrichment-review.js)
//   POST /api/enrichment/bulk-approve   body { domain, minConfidence (0.5 to 1), texts?: [...] }
//        -> { success, domain, minConfidence, approved }       (`bulkApprove`: only proposed, confirmed rows that have a code at or above the confidence)
// Both need a signed-in user (the e-mail is stored as `reviewed_by` with the time; without one: 401, fail closed). Permission app:access (as the other case routes);
// audited by the rules `enrichment.review` and `enrichment.bulk_approve` in security.js, which keep the route and the domain, never the string or the code.
// Errors: 400 BAD_REQUEST, 401 AUTH_REQUIRED, 404 NOT_FOUND, 409 NO_CODE, 500 INTERNAL (database text never leaves).
// Row G2b3 adds the list routes the page reads. Self-test:  node enrichment-routes.js --selftest

const express = require('express');
const { EngineError } = require('./case-analytics');
const { reviewOne, bulkApprove } = require('./enrichment-review');

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const emailOf = req => (req.user && typeof req.user.email === 'string' ? req.user.email.trim().slice(0, 60) : '');

function register(app, { pool } = {}) {
  const json = express.json({ limit: '100kb' });
  const parse = (req, res, next) => json(req, res, err => err ? res.status(400).json({ success: false, code: 'BAD_REQUEST', error: 'The request body is not valid JSON.' }) : next());
  const fail = (res, err) => {
    if (err instanceof EngineError) return res.status(err.status).json({ success: false, code: err.code, error: err.message });
    const l = app.locals && app.locals.logger || console; if (l.error) l.error('Enrichment review failed:', err && err.message);
    res.status(500).json({ success: false, code: 'INTERNAL', error: 'The review failed.' });
  };
  const gate = (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!emailOf(req)) { res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Sign in to review proposals.' }); return null; }
    if (!isObj(req.body)) { res.status(400).json({ success: false, code: 'BAD_REQUEST', error: 'Request body must be a JSON object.' }); return null; }
    return emailOf(req);
  };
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
