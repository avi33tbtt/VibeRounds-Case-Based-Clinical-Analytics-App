'use strict';
// LLM consent API (tracker row F2a1): status, consent, and the gate every case-data LLM route must pass. Not mounted yet (row F2a2).
//   GET  /api/llm/status    { success, caseDataEnabled, disclaimerVersion, consented, configured }
//                           consented = this user accepted THIS disclaimer version in THIS session; configured = a key and a model exist (never the key itself).
//   POST /api/llm/consent   body { attested: true, version: "DISC-1" } -> status. attested must be exactly true; another version is 409; the master switch off is 403.
//   requireCaseData({ pool, env })   express middleware for every case-data route: 403 LLM_DISABLED (switch off), then 403 LLM_NO_CONSENT. Fails closed:
//                           a database error answers 500, never "allowed". The model is never called here.
// Consent is per session and per disclaimer version (plan section 9.2): a new sign-in, or a new version, asks again. The row holds the user id, the
// version, the time and a hash of the session (never the session token). Nothing from the person's data is read or written.
// Self-test:  node llm-routes.js --selftest

const crypto = require('crypto');
const { caseDataEnabled, getConfig } = require('./llm');
const DISCLAIMER_VERSION = 'DISC-1';
const COOKIE = 'vr_session';   // the session cookie name used by security.js

const sha256 = t => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
function cookieOf(header, name) {
  for (const part of String(header || '').split(';')) { const i = part.indexOf('='); if (i > 0 && part.slice(0, i).trim() === name) { try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return ''; } } }
  return '';
}
// A hash of the session, made so it differs from the session store's own hash of the same token.
const sessionHash = req => sha256('llm-consent:' + cookieOf(req.headers && req.headers.cookie, COOKIE));
const userIdOf = req => (req.user && Number.isInteger(req.user.id) ? req.user.id : null);

async function hasConsent(pool, req) {
  try {
    const r = await pool.query('SELECT 1 FROM llm_consent WHERE user_id IS NOT DISTINCT FROM $1 AND session_hash = $2 AND disclaimer_version = $3 LIMIT 1', [userIdOf(req), sessionHash(req), DISCLAIMER_VERSION]);
    return r.rows.length > 0;
  } catch (err) { if (err.code === '42P01') return false; throw err; }   // table not made yet: nobody has consented
}

function requireCaseData({ pool, env = process.env } = {}) {
  return async (req, res, next) => {
    if (!caseDataEnabled(env)) return res.status(403).json({ success: false, code: 'LLM_DISABLED', error: 'Sending case data to an AI model is switched off on this server.' });
    try {
      if (!(await hasConsent(pool, req))) return res.status(403).json({ success: false, code: 'LLM_NO_CONSENT', error: 'Accept the AI data disclaimer in this session first.', disclaimerVersion: DISCLAIMER_VERSION });
    } catch (err) { return res.status(500).json({ success: false, error: 'The AI consent check failed, so nothing was sent.' }); }
    next();
  };
}

function register(app, { pool, env = process.env } = {}) {
  const logErr = (m, err) => { const l = app.locals && app.locals.logger || console; if (l.error) l.error(m, err.message); };
  async function status(req) {
    const cfg = await getConfig(pool, env).catch(() => ({ apiKey: '', model: '' }));
    return { success: true, caseDataEnabled: caseDataEnabled(env), disclaimerVersion: DISCLAIMER_VERSION, consented: await hasConsent(pool, req), configured: !!(cfg.apiKey && cfg.model) };
  }
  app.get('/api/llm/status', async (req, res) => {
    try { res.set('Cache-Control', 'no-store'); res.json(await status(req)); } catch (err) { logErr('LLM status failed:', err); res.status(500).json({ success: false, error: 'The AI status could not be read.' }); }
  });
  app.post('/api/llm/consent', async (req, res) => {
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ success: false, code: 'BAD_REQUEST', error: 'Request body must be a JSON object.' });
    if (!caseDataEnabled(env)) return res.status(403).json({ success: false, code: 'LLM_DISABLED', error: 'Sending case data to an AI model is switched off on this server.' });
    if (b.attested !== true) return res.status(400).json({ success: false, code: 'ATTESTATION_REQUIRED', error: 'Tick the confirmation box to continue.' });
    if (b.version !== DISCLAIMER_VERSION) return res.status(409).json({ success: false, code: 'DISCLAIMER_VERSION', error: 'The disclaimer has changed: reload and read it again.', disclaimerVersion: DISCLAIMER_VERSION });
    try {
      if (!(await hasConsent(pool, req))) await pool.query('INSERT INTO llm_consent (user_id, disclaimer_version, session_hash) VALUES ($1, $2, $3)', [userIdOf(req), DISCLAIMER_VERSION, sessionHash(req)]);
      res.set('Cache-Control', 'no-store'); res.json(await status(req));
    } catch (err) {
      logErr('LLM consent failed:', err);
      res.status(500).json({ success: false, error: err.code === '42P01' ? 'llm_consent table is missing: run Initialize Schema first' : 'The consent could not be saved.' });
    }
  });
}

module.exports = { register, requireCaseData, hasConsent, sessionHash, DISCLAIMER_VERSION };

module.exports.selftest = async () => {
  const assert = require('assert');
  const rows = [], pool = { async query(sql, p) { if (/^INSERT/.test(sql)) { rows.push(p); return { rows: [] }; } return { rows: rows.some(x => x[0] === p[0] && x[2] === p[1] && x[1] === p[2]) ? [{}] : [] }; } };
  const a = { headers: { cookie: 'vr_session=aaa' }, user: { id: 1 } }, b = { headers: { cookie: 'vr_session=bbb' }, user: { id: 1 } };
  assert.notStrictEqual(sessionHash(a), sessionHash(b)); assert.strictEqual(sessionHash(a), sessionHash({ headers: { cookie: 'x=1; vr_session=aaa' } }));
  assert.ok(!sessionHash(a).includes('aaa')); assert.match(sessionHash(a), /^[0-9a-f]{64}$/);
  assert.strictEqual(await hasConsent(pool, a), false); await pool.query('INSERT', [1, DISCLAIMER_VERSION, sessionHash(a)]);
  console.log('llm-routes selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
