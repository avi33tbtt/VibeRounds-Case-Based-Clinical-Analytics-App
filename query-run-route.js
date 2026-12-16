'use strict';
// Guarded query run route (rows F3b4, S34.22b; moved out of llm-routes.js in S34.25a4a). The page writes the SQL with the person's own model; this route calls no model.
//   POST /api/query/run  (signed in)  { cases: ["batch:x/p1", ...], mode, sql } -> { success, result, rowCount, truncated }
//   query-runner.js checks the SQL again and runs it read-only on the basket. Audited as case.query_run (security.js).
const { parseBasketInput } = require('./cases');
const { runQuery } = require('./query-runner');
const { EngineError } = require('./case-analytics');

function register(app, { pool, logger = console } = {}) {
  app.post('/api/query/run', async (req, res) => {
    const b = req.body, no = (status, code, error) => res.status(status).json({ success: false, code, error });
    if (!b || typeof b !== 'object' || Array.isArray(b)) return no(400, 'BAD_REQUEST', 'Request body must be a JSON object.');
    if (!Array.isArray(b.cases)) return no(400, 'BAD_REQUEST', 'cases must be a list of case keys.');
    const basket = parseBasketInput({ keys: b.cases });
    if (basket.error) return no(400, 'BAD_REQUEST', basket.error);
    try {
      const out = await runQuery({ getPool: () => (app.locals.readonly && app.locals.readonly.pool) || pool, scope: basket.scope, patientIds: basket.patientIds, mode: b.mode, sql: b.sql });
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, result: out.result, rowCount: out.rowCount, truncated: out.truncated });
    } catch (err) {
      if (err instanceof EngineError) return no(err.status, err.code, err.message);
      logger.error('Query run failed:', err && err.message || '');
      no(500, 'INTERNAL', 'The query failed.');
    }
  });
}

module.exports = { register };
