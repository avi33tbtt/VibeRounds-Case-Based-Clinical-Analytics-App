'use strict';
// AI audit route (S34.25a1 / BL7a1, owner answer B). With the model called from the browser, the server can no longer see that case data left the app, so the page tells it.
//   POST /api/ai/audit  (signed in, permission app:access)
//     { event: 'consent', disclaimerVersion }
//     { event: 'data_release', feature, mode, cases, model, categories, bytes, payloadHash, disclaimerVersion }   never the data itself
//   -> { success: true } once the audit row is written (actions ai.consent, ai.data_release); 400 BAD_REQUEST on a bad body; 503 AUDIT_FAILED when the row could not be written,
//      and the page then sends nothing. The details are checked field by field: unknown fields are dropped, text is clipped, nothing free-form is kept.
// Self-test:  node ai-audit-route.js --selftest

const express = require('express');

const FEATURES = ['case-summary', 'case-ask', 'insights', 'next-steps', 'explorer', 'query', 'recommend', 'enrichment'];
const MODES = ['v1', 'v2', 'v3', 'v4', 'v5'];   // v3 and v5: insights and next steps on an enriched result
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, n) => typeof v === 'string' && v.length >= 1 && v.length <= n && !/[\u0000-\u001f\u007f]/.test(v);
const count = v => Number.isInteger(v) && v >= 0 && v <= 1e9;

function check(b) {
  if (!isObj(b)) return { error: 'Request body must be a JSON object.' };
  if (!text(b.disclaimerVersion, 20)) return { error: 'disclaimerVersion must be a short text.' };
  if (b.event === 'consent') return { action: 'ai.consent', details: { disclaimerVersion: b.disclaimerVersion } };
  if (b.event !== 'data_release') return { error: 'event must be consent or data_release.' };
  if (!FEATURES.includes(b.feature)) return { error: 'feature must be one of ' + FEATURES.join(', ') + '.' };
  if (!MODES.includes(b.mode)) return { error: 'mode must be v1 to v5.' };
  if (!count(b.cases) || !count(b.bytes)) return { error: 'cases and bytes must be whole numbers.' };
  if (!text(b.model, 100) || !/^[A-Za-z0-9._:/-]+$/.test(b.model)) return { error: 'model must be a model name.' };
  if (typeof b.payloadHash !== 'string' || !/^[0-9a-f]{64}$/.test(b.payloadHash)) return { error: 'payloadHash must be a SHA-256 in lower-case hex.' };
  if (!Array.isArray(b.categories) || b.categories.length > 20 || !b.categories.every(c => text(c, 40))) return { error: 'categories must be a short list of short texts.' };
  return { action: 'ai.data_release', details: { feature: b.feature, mode: b.mode, cases: b.cases, model: b.model, categories: b.categories.slice(), bytes: b.bytes, payloadHash: b.payloadHash, disclaimerVersion: b.disclaimerVersion } };
}

function register(app, { getAudit } = {}) {
  app.post('/api/ai/audit', express.json({ limit: '8kb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const c = check(req.body);
    if (c.error) return res.status(400).json({ success: false, code: 'BAD_REQUEST', error: c.error });
    const audit = typeof getAudit === 'function' ? getAudit() : null;
    if (!audit || typeof audit.recordStrict !== 'function' || (typeof audit.isReady === 'function' && !audit.isReady())) return res.status(503).json({ success: false, code: 'AUDIT_FAILED', error: 'The audit log is not available, so nothing was sent.' });
    try { await audit.recordStrict({ req, action: c.action, category: 'external', outcome: 'success', status: 200, details: c.details }); }
    catch { return res.status(503).json({ success: false, code: 'AUDIT_FAILED', error: 'The audit entry could not be written, so nothing was sent.' }); }
    res.json({ success: true });
  });
}

module.exports = { register, check, FEATURES };

module.exports.selftest = () => {
  const assert = require('assert'), hash = 'a'.repeat(64);
  const ok = { event: 'data_release', feature: 'insights', mode: 'v2', cases: 3, model: 'gpt-4o-mini', categories: ['labs'], bytes: 900, payloadHash: hash, disclaimerVersion: 'DISC-1', extra: 'dropped', payload: 'never' };
  const r = check(ok); assert.strictEqual(r.action, 'ai.data_release'); assert.ok(!('extra' in r.details) && !('payload' in r.details));
  assert.strictEqual(check({ event: 'consent', disclaimerVersion: 'DISC-1', x: 1 }).action, 'ai.consent');
  for (const bad of [null, [], {}, { event: 'x', disclaimerVersion: 'D' }, { ...ok, feature: 'nope' }, { ...ok, mode: 'v6' }, { ...ok, cases: -1 }, { ...ok, bytes: 1.5 }, { ...ok, model: 'a b' }, { ...ok, payloadHash: 'zz' }, { ...ok, categories: 'x' }, { ...ok, disclaimerVersion: '' }]) assert.ok(check(bad).error);
  console.log('ai-audit-route selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
