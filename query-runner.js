'use strict';
// Query tier, part 3 (tracker row F3b2): runs ONE checked SELECT over the case-scoped views on the read-only connection. No model, no route.
//   runQuery({ getPool, scope, patientIds, mode, sql, maxRows = 500, timeoutMs = 60000, now, newRunId })
//     -> { result, rowCount, truncated }   result is a validated Result (provider 'case-query', one `table` section, egress none)
//   Throws EngineError (status, code): BAD_QUERY 400 (the validator's words), BAD_REQUEST 400, SCOPE_NOT_FOUND 404, CASES_NOT_FOUND 404, TIMEOUT 504,
//   QUERY_FAILED 400 (database refused the text; only the SQLSTATE is given, never database text, which could hold record values), INTERNAL 500.
// What it does, in order: re-checks the SQL with `checkQuery` (whatever the caller says, the text is never trusted); builds the scoped views for the chosen
// patients with `{ aliases: QUERY_ALIASES, text: true }`; BEGIN READ ONLY; statement_timeout from the remaining time; every chosen patient must exist;
// runs `SELECT * FROM (<sql>) AS q LIMIT $2` (the query may start with WITH; $1 is the patient id list, so the SQL itself may not use `$`); always ROLLBACK.
// Cells are made JSON-safe: dates as YYYY-MM-DD, other times as ISO, objects as JSON text, long text cut at 500 characters. Output columns need distinct names.
// Self-test:  node query-runner.js --selftest

const crypto = require('crypto');
const CS = require('./case-scope');
const { EngineError, validateResult } = require('./case-analytics');
const { checkQuery, QUERY_ALIASES, VIEW_OPTIONS } = require('./query-guard');

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/, MAX_CELL = 500;
const SUFFIX_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";
const pad = n => String(n).padStart(2, '0');

function cell(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    return v.getHours() === 0 && v.getMinutes() === 0 && v.getSeconds() === 0 && v.getMilliseconds() === 0 ? `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}` : v.toISOString();   // pg reads a DATE as local midnight
  }
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'bigint') return v.toString();
  if (Buffer.isBuffer(v)) return '[binary]';
  const t = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return t.length > MAX_CELL ? t.slice(0, MAX_CELL) + '...' : t;
}

async function runQuery({ getPool, scope, patientIds, mode, sql, maxRows = 500, timeoutMs = 60000, now = Date.now, newRunId = () => crypto.randomUUID() } = {}) {
  if (typeof getPool !== 'function') throw new EngineError(500, 'INTERNAL', 'runQuery needs getPool.');
  if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 5000) throw new EngineError(500, 'INTERNAL', 'maxRows must be 1 to 5000.');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) throw new EngineError(500, 'INTERNAL', 'timeoutMs must be 1 to 600000.');
  const m = typeof mode === 'string' ? mode.toLowerCase() : '', c = checkQuery(sql, m);
  if (!c.ok) throw new EngineError(400, 'BAD_QUERY', c.error);
  if (!CS.parseScope(scope)) throw new EngineError(400, 'BAD_REQUEST', 'Invalid scope.');
  const pool = getPool(), client = await pool.connect();
  let views = null, caught = null;
  try {
    const names = (await client.query(SUFFIX_SQL)).rows.map(x => x.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
    if (!CS.scopeExists(scope, names)) throw new EngineError(404, 'SCOPE_NOT_FOUND', 'That batch or group does not exist.');
    try { views = CS.buildScopedViews(scope, names, patientIds, { aliases: QUERY_ALIASES, text: VIEW_OPTIONS.text }); } catch (e) { throw new EngineError(400, 'BAD_REQUEST', e.message); }
    const deadline = now() + timeoutMs, ids = views.params[0];
    await client.query('BEGIN READ ONLY');
    const timed = async () => { const left = deadline - now(); if (left <= 0) throw new EngineError(504, 'TIMEOUT', 'The query ran out of time.'); await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(left))}`); };
    await timed();
    const have = new Set((await client.query(`${views.with} SELECT DISTINCT patient_id FROM p`, [ids])).rows.map(x => x.patient_id));
    const missing = ids.filter(id => !have.has(id));
    if (missing.length) throw new EngineError(404, 'CASES_NOT_FOUND', `${missing.length} case(s) not found in ${scope}.`);
    await timed();
    let res;
    try { res = await client.query(`${views.with} SELECT * FROM (${c.sql}) AS q LIMIT $2`, [ids, maxRows + 1]); }
    catch (e) {
      if (e && e.code === '57014') throw new EngineError(504, 'TIMEOUT', 'The query ran out of time.');
      if (e && typeof e.code === 'string' && /^(42|22|21|0A)/.test(e.code)) throw new EngineError(400, 'QUERY_FAILED', `The query could not run (database code ${e.code}). Check the column names and the types.`);
      throw e;
    }
    const cols = (Array.isArray(res.fields) && res.fields.length ? res.fields.map(f => f.name) : Object.keys(res.rows[0] || {}));
    if (new Set(cols).size !== cols.length) throw new EngineError(400, 'QUERY_FAILED', 'Give every output column its own name (use AS).');
    const truncated = res.rows.length > maxRows, rows = res.rows.slice(0, maxRows).map(r => cols.map(k => cell(r[k])));
    const notes = [`Custom query, run in mode ${m.toUpperCase()} over the chosen case(s) only, read-only. It was written by a model or a person and is not a reviewed analytic.`];
    if (truncated) notes.push(`Only the first ${maxRows} rows are shown.`);
    const result = { provider: 'case-query', runId: newRunId(), mode: m, scope: { cases: ids.slice(), asOf: null },
      sections: [{ id: 'query-result', title: 'Query result', kind: 'table', cols: cols.length ? cols : ['result'], rows: cols.length ? rows : [] }], notes, evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
    const v = validateResult(result);
    if (!v.ok) throw new EngineError(500, 'INTERNAL', 'The query result was not valid: ' + v.errors.slice(0, 2).join('; '));
    return { result, rowCount: rows.length, truncated };
  } catch (e) {
    caught = e;
    if (e instanceof EngineError) throw e;
    if (e && e.code === '57014') throw new EngineError(504, 'TIMEOUT', 'The query ran out of time.');
    throw new EngineError(500, 'INTERNAL', 'The query failed.');
  } finally {
    try { if (views) await client.query('ROLLBACK'); } catch { /* released below either way */ }
    client.release(caught && !(caught instanceof EngineError && caught.status < 500) ? caught : undefined);
  }
}

module.exports = { runQuery, cell, MAX_CELL };

module.exports.selftest = async () => {
  const assert = require('assert'), log = [];
  const client = { async query(q, p) { log.push(q); if (/information_schema/.test(q)) return { rows: [{ suffix: 'demo' }] }; if (/DISTINCT patient_id FROM p/.test(q)) return { rows: [{ patient_id: 'p1' }] }; if (/FROM \(/.test(q)) return { fields: [{ name: 'n' }], rows: [{ n: 3 }] }; return { rows: [] }; }, release() {} };
  const r = await runQuery({ getPool: () => ({ connect: async () => client }), scope: 'batch:demo', patientIds: ['p1'], mode: 'v2', sql: 'SELECT count(*)::int AS n FROM dx', newRunId: () => 'r1' });
  assert.deepStrictEqual(r.result.sections[0].rows, [[3]]); assert.strictEqual(log[1], 'BEGIN READ ONLY'); assert.strictEqual(log[log.length - 1], 'ROLLBACK');
  await assert.rejects(runQuery({ getPool: () => ({ connect: async () => client }), scope: 'batch:demo', patientIds: ['p1'], mode: 'v2', sql: 'DELETE FROM dx' }), e => e instanceof EngineError && e.code === 'BAD_QUERY');
  assert.strictEqual(cell(new Date(2020, 0, 5)), '2020-01-05');
  console.log('query-runner selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
