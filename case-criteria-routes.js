'use strict';
// Criteria check, route (tracker row L7). POST /api/case-criteria
//   body { cases: [case key, ...] } or { scope, patientIds }, plus { model: <cohort block tree>, asOf?: "YYYY-MM-DD" }
//   -> { success, asOf, mode, explain, blocks: [{ id, block, label }], cases: [{ patientId, met, blocks: [{ id, block, label, met }], failing }] }
//   400 { success:false, error, code:'BAD_REQUEST', errors:[{ id, message }] } for a model or basket the check refuses (no query is run).
// Rules: one basket (1 to 20 cases, one scope); scoped views only (case-criteria-views.js); the READ-ONLY pool when there is one; every value bound.
// The result holds met / not met and block names only: no record text, no codes, no dates of records. The model's codes are never logged.
// Audit: phi.view (counts only, rule in security.js). Permission: app:access like the other case routes (class 'phi').
// Self-test:  node case-criteria-routes.js --selftest

const CS = require('./case-scope');
const { parseBasketInput } = require('./cases');
const { check } = require('./case-criteria');

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";

function register(app, { pool } = {}) {
  const logErr = (m, e) => { const l = app.locals && app.locals.logger; if (l && l.error) l.error(m, e && e.message); };
  app.post('/api/case-criteria', async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const basket = parseBasketInput(body);
    if (basket.error) return res.status(400).json({ success: false, error: basket.error, code: 'BAD_REQUEST' });
    if (!body.model || typeof body.model !== 'object' || Array.isArray(body.model)) return res.status(400).json({ success: false, error: 'Send the criteria as "model".', code: 'BAD_REQUEST' });
    if (body.asOf !== undefined && typeof body.asOf !== 'string') return res.status(400).json({ success: false, error: 'asOf must be YYYY-MM-DD.', code: 'BAD_REQUEST' });
    try {
      const db = app.locals.readonly && app.locals.readonly.pool ? app.locals.readonly.pool : pool;
      const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
      if (!CS.scopeSuffixes(basket.scope, names).length) return res.status(404).json({ success: false, error: 'That batch or group does not exist.', code: 'SCOPE_NOT_FOUND' });
      const out = await check(db, { scope: basket.scope, suffixes: names, patientIds: basket.patientIds, model: body.model, asOf: body.asOf });
      if (!out.ok) return res.status(400).json({ success: false, error: (out.errors[0] && out.errors[0].message) || 'The criteria are not valid.', code: 'BAD_REQUEST', errors: out.errors });
      res.json(Object.assign({ success: true, scope: basket.scope }, out, { ok: undefined, explain: undefined }));
    } catch (e) { logErr('case criteria failed:', e); res.status(500).json({ success: false, error: 'The criteria check failed.', code: 'INTERNAL' }); }
  });
}

module.exports = { register, SUFFIXES_SQL };

module.exports.selftest = () => {
  const assert = require('assert');
  const routes = {}; register({ locals: {}, post: (p, f) => { routes[p] = f; } }, { pool: { query: async () => ({ rows: [] }) } });
  assert.strictEqual(typeof routes['/api/case-criteria'], 'function');
  console.log('case-criteria-routes selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
