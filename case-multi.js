'use strict';
// Multi-case results (tracker row H1a). Pure: no database, no route, no model.
// splitByCase(result, keys, readiness) -> { mode, cases: [{ alias, key, ready, readiness, sections, notes }], shared: { sections, notes }, differences }
//   result     one Result of a basket run (case-analytics.js). keys: the basket's case keys ("batch:x/p1"), in basket order; they give the aliases CASE-1, CASE-2, ...
//   readiness  per case data fit, as the readiness route builds it: [{ key, found, v1, v2, v3, v4, v5 }]. A case with no entry is unknown (null).
//   sections   of a case: every table with a `Case` column, cut to that case's rows, the Case value replaced by the alias (an empty table stays, so cases line up).
//   shared     tables without a `Case` column and other section kinds, as they are, and the notes that do not start with "<patient id>: ".
//   differences  per mode, only where cases disagree: { mode, ready: [aliases], notReady: [aliases] }. Unknown cases are in neither list.
// An alias is a label for lining cases up. It is NOT de-identification: `key` and other cells or shared text may still identify a case.
// register(app, { pool, engine }) (row H1b; mounted in server.js and audited as case.run_multi, row H1c):
//   POST /api/case-analytics/multi  { id, cases: ["batch:x/p1", ...], mode?, args?, context? }  ->  { success, result }   result = splitByCase(...)
//   Basket rules as `run`. One engine run over the whole basket (read only, no model), then the data fit of each case from the read-only pool.
//   POST /api/case-analytics/compare-cases (row H2b1): see `register`; exactly two cases, returns the differences of CASE-1 and CASE-2.
// Self-test:  node case-multi.js --selftest
const { MODES, EngineError } = require('./case-analytics');
const { diffCases } = require('./case-diff');

const idOf = key => String(key).slice(String(key).lastIndexOf('/') + 1);

function splitByCase(result, keys, readiness = []) {
  if (!result || !Array.isArray(result.sections) || !Array.isArray(result.notes)) throw new Error('splitByCase needs a Result.');
  if (!Array.isArray(keys) || !keys.length || keys.some(k => typeof k !== 'string' || !idOf(k))) throw new Error('keys must be a non-empty list of case keys.');
  if (!Array.isArray(readiness)) throw new Error('readiness must be a list.');
  const ids = keys.map(idOf);
  if (new Set(ids).size !== ids.length) throw new Error('keys repeat a patient.');
  const fit = new Map(readiness.map(r => [r.key, r]));
  const cases = keys.map((key, n) => {
    const f = fit.get(key), modes = f ? Object.fromEntries(MODES.map(m => [m, f.found !== false && f[m] === true])) : null;
    return { alias: `CASE-${n + 1}`, key, ready: modes ? modes[result.mode] : null, readiness: modes, sections: [], notes: [] };
  });
  const byId = new Map(ids.map((id, n) => [id, cases[n]])), shared = { sections: [], notes: [] };
  for (const s of result.sections) {
    const at = s.kind === 'table' ? s.cols.indexOf('Case') : -1;
    if (at < 0) { shared.sections.push(s); continue; }
    const rows = new Map(ids.map(id => [id, []]));
    for (const row of s.rows) {
      const list = rows.get(String(row[at]));
      if (!list) throw new Error(`Section "${s.id}" has a row for a case that is not in the basket.`);
      list.push(row.map((v, i) => (i === at ? byId.get(String(row[at])).alias : v)));
    }
    for (const id of ids) byId.get(id).sections.push({ ...s, cols: s.cols.slice(), rows: rows.get(id) });
  }
  for (const note of result.notes) {
    const id = ids.find(x => note.startsWith(`${x}: `));
    if (id === undefined) shared.notes.push(note); else byId.get(id).notes.push(`${byId.get(id).alias}: ${note.slice(id.length + 2)}`);
  }
  const differences = [];
  for (const mode of MODES) {
    const ready = [], notReady = [];
    for (const c of cases) if (c.readiness) (c.readiness[mode] ? ready : notReady).push(c.alias);
    if (ready.length && notReady.length) differences.push({ mode, ready, notReady });
  }
  return { mode: result.mode, cases, shared, differences };
}

function register(app, { pool, engine } = {}) {
  // Both routes: the same request rules and ONE engine run over the basket, then the data fit of each case. `own(res, split)` sends the reply.
  const handler = (needTwo, reply) => async (req, res) => {
    const { parseBasketInput, parseContext, dataFit, scopeSuffixesNow } = require('./cases');
    const bad = m => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
    const b = req.body;
    if (b === null || typeof b !== 'object' || Array.isArray(b)) return bad('Send a JSON object.');
    if (typeof b.id !== 'string' || !b.id) return bad('id (the analytic id) is required.');
    if (!Array.isArray(b.cases)) return bad('cases must be a list of case keys.');
    if (needTwo && b.cases.length !== 2) return bad('cases must hold exactly two case keys.');
    const basket = parseBasketInput({ keys: b.cases }); if (basket.error) return bad(basket.error);
    if (needTwo && basket.patientIds.length !== 2) return bad('Choose two different cases.');
    let ctx = {};
    if (b.context !== undefined && b.context !== null) { const c = parseContext(b.context); if (c.error) return bad(c.error); ctx = c.context; }
    try {
      const eng = engine || app.locals.caseAnalytics;
      const result = await eng.run({ analyticId: b.id, scope: basket.scope, patientIds: basket.patientIds, mode: b.mode !== undefined ? b.mode : ctx.mode, asOf: ctx.asOf, params: b.args, requireCases: true });
      const db = (app.locals.readonly && app.locals.readonly.pool) || pool;
      const fit = await dataFit(db, await scopeSuffixesNow(db, basket.scope), basket.scope, basket.patientIds);
      reply(res, splitByCase(result, fit.map(f => f.key), fit));
    } catch (e) {
      if (e instanceof EngineError) return res.status(e.status).json({ success: false, error: e.message, code: e.code });
      if (e && e.name === 'DiffError') return res.status(422).json({ success: false, error: e.message, code: 'NOT_COMPARABLE' });
      const l = app.locals.logger || console; if (l.error) l.error('multi-case run failed:', e && e.message);
      res.status(500).json({ success: false, error: 'The multi-case run failed.', code: 'INTERNAL' });
    }
  };
  app.post('/api/case-analytics/multi', handler(false, (res, split) => res.json({ success: true, result: split })));
  // Row H2b1: exactly two cases; the same run, then the row-by-row differences of CASE-1 and CASE-2 (case-diff.js). Read only, no model.
  //   POST /api/case-analytics/compare-cases  { id, cases: [keyA, keyB], mode?, args?, context? }
  //   -> { success, result: { mode, a: 'CASE-1', b: 'CASE-2', tables: [{ id, title, cols, keyCols, onlyA, onlyB, changed, same }], notes, differences } }
  //   `differences` is the readiness difference of the split (modes where one case fits and the other does not). 422 NOT_COMPARABLE when the two tables cannot be lined up.
  app.post('/api/case-analytics/compare-cases', handler(true, (res, split) => {
    let d; try { d = diffCases(split, 'CASE-1', 'CASE-2'); } catch (e) { const x = new Error(e.message); x.name = 'DiffError'; throw x; }
    res.json({ success: true, result: { ...d, differences: split.differences } });
  }));
}

module.exports = { splitByCase, register };

module.exports.selftest = () => {
  const assert = require('assert');
  const r = splitByCase({ mode: 'v2', notes: [], sections: [{ id: 's', title: 's', kind: 'table', cols: ['Case', 'N'], rows: [['p2', 2], ['p1', 1]] }] }, ['batch:d/p1', 'batch:d/p2']);
  assert.deepStrictEqual(r.cases.map(c => c.sections[0].rows), [[['CASE-1', 1]], [['CASE-2', 2]]]);
  console.log('case-multi.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
