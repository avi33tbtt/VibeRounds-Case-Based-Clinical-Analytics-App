'use strict';
// Drill-down (tracker row IR6a1; docs/REPORT-V2.md section 6). Opens references { resource, id } as source records. Not mounted yet (row IR6a2 mounts it,
// with the audit rule, the pin and the permission matrix).
//   drill(db, { scope, patientIds, mode, asOf, refs })  -> { mode, asOf, cols, rows, requested, found, notes }
//   register(app, { pool })  POST /api/case-drill  { cases: ["batch:x/p1", ...], mode?, refs: [{ resource, id }], context? }  ->  { success, result }
// Rules: read only (one READ ONLY transaction, always rolled back, on the read-only pool when there is one); case-scoped views only, so a reference
// outside the basket finds nothing (it is counted as "not found in these cases", never explained further); at most 200 distinct references and 500 rows.
// Mode is respected: V1 reads text only, so only case, record type and record id come back; V2 adds code, system, value and unit but NO date; V4 adds the date
// (records after the as-of date are left out and counted). V3 and V5 are refused: a drill shows source records, not enriched ones. A value is cut to 100 characters.
// The case shown is the alias CASE-n (basket order), never the patient id. An alias is a label, not de-identification.
// Self-test:  node case-drill.js --selftest
const CS = require('./case-scope');
const { parseMode, EngineError } = require('./case-analytics');

const MAX_REFS = 200, MAX_ROWS = 500, MAX_VALUE = 100, TIMEOUT_MS = 15000;
const ID_RE = /^[A-Za-z0-9.-]{1,64}$/;
// FHIR resource name -> scoped view and the columns this drill reads (code, system, value, unit, date are the view's own column names; null = none)
const R = {
  Condition:          { view: 'dx', code: 'code', system: 'code_system', value: null, unit: null, date: 'onset_date' },
  Observation:        { view: 'ob', code: 'code', system: 'code_system', value: 'value', unit: 'unit', date: 'effective_date' },
  MedicationRequest:  { view: 'rx', code: 'medication_code', system: null, value: null, unit: null, date: 'prescribed_date' },
  MedicationStatement: { view: 'rx', code: 'medication_code', system: null, value: null, unit: null, date: 'prescribed_date' },
  Procedure:          { view: 'pr', code: 'code', system: null, value: null, unit: null, date: 'performed_date' },
  Encounter:          { view: 'en', code: 'encounter_type', system: null, value: null, unit: null, date: 'start_date' },
  AllergyIntolerance: { view: 'al', code: 'substance', system: null, value: null, unit: null, date: null },
  Immunization:       { view: 'im', code: 'vaccine_code', system: null, value: null, unit: null, date: 'occurrence_date' },
};
const RESOURCES = Object.keys(R);
const real = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && new Date(v.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) === v.slice(0, 10);
const day = v => (v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined ? null : String(v).slice(0, 10));
const cut = v => (v === null || v === undefined ? null : String(v).slice(0, MAX_VALUE));

// Checks the references. Returns { refs } (de-duplicated, in order) or { error }.
function parseRefs(list) {
  if (!Array.isArray(list) || !list.length) return { error: 'refs must be a non-empty list of { resource, id }.' };
  if (list.length > MAX_REFS * 5) return { error: `refs holds at most ${MAX_REFS} references.` };   // a hard bound on the raw list; the real cap is on the distinct references below
  const seen = new Set(), refs = [];
  for (const r of list) {
    if (r === null || typeof r !== 'object' || Array.isArray(r) || Object.keys(r).some(k => k !== 'resource' && k !== 'id')) return { error: 'Each reference is { resource, id } and nothing else.' };
    if (!RESOURCES.includes(r.resource)) return { error: `resource must be one of ${RESOURCES.join(', ')}.` };
    if (typeof r.id !== 'string' || !ID_RE.test(r.id)) return { error: 'id must be a FHIR id: letters, digits, "-" and "." only, 1 to 64 characters.' };
    const k = r.resource + '/' + r.id; if (!seen.has(k)) { seen.add(k); refs.push({ resource: r.resource, id: r.id }); }
  }
  if (refs.length > MAX_REFS) return { error: `refs holds at most ${MAX_REFS} distinct references.` };
  return { refs };
}

async function drill(db, { scope, patientIds, mode, asOf = null, refs }) {
  const m = parseMode(mode, true);
  if (m.error || m.enriched) throw new EngineError(400, 'BAD_MODE', 'Drill-down shows source records. It is offered in V1, V2 and V4.');
  const p = parseRefs(refs); if (p.error) throw new EngineError(400, 'BAD_REQUEST', p.error);
  if (asOf !== null && asOf !== undefined && !real(asOf)) throw new EngineError(400, 'BAD_REQUEST', 'asOf must be a real YYYY-MM-DD date.');
  const V1 = m.mode === 'v1', V4 = m.mode === 'v4', alias = new Map(patientIds.map((id, i) => [id, `CASE-${i + 1}`]));
  const client = await db.connect(); let rows = [], after = 0, undated = 0, capped = false;
  try {
    const { scopeSuffixesNow } = require('./cases');
    const suffixes = await scopeSuffixesNow(client, scope);
    if (!suffixes.length) throw new EngineError(404, 'SCOPE_NOT_FOUND', 'That batch or group does not exist.');
    const byView = new Map(); for (const r of p.refs) { const d = R[r.resource]; if (!byView.has(d.view)) byView.set(d.view, []); byView.get(d.view).push(r); }
    await client.query('BEGIN READ ONLY');
    for (const [view, list] of byView) {
      let v; try { v = CS.buildScopedViews(scope, suffixes, patientIds, { aliases: [view] }); } catch (e) { throw new EngineError(400, 'BAD_REQUEST', e.message); }
      const defs = [...new Set(list.map(r => R[r.resource]))];
      const col = k => [...new Set(defs.map(d => d[k]).filter(Boolean))];
      const cols = ['fhir_resource_id', 'patient_id', ...(V1 ? [] : [...col('code'), ...col('system'), ...col('value'), ...col('unit')]), ...(V4 ? col('date') : [])];
      await client.query(`SET LOCAL statement_timeout = ${TIMEOUT_MS}`);
      const got = (await client.query(`${v.with} SELECT ${[...new Set(cols)].join(', ')} FROM ${view} WHERE fhir_resource_id = ANY($2::text[]) ORDER BY patient_id, fhir_resource_id LIMIT ${MAX_ROWS + 1}`, [v.params[0], [...new Set(list.map(r => r.id))]])).rows;
      for (const g of got) {
        const who = alias.get(g.patient_id); if (!who) continue;
        const rs = list.filter(r => r.id === g.fhir_resource_id); if (!rs.length) continue;
        const d = R[rs[0].resource];
        let date = null;
        if (V4 && d.date) { date = real(day(g[d.date])) ? day(g[d.date]) : null; if (date === null) undated++; else if (asOf && date > asOf) { after++; continue; } }
        rows.push([who, rs[0].resource, g.fhir_resource_id, ...(V1 ? [] : [cut(g[d.code]), d.system ? cut(g[d.system]) : null, d.value ? cut(g[d.value]) : null, d.unit ? cut(g[d.unit]) : null]), ...(V4 ? [date] : [])]);
      }
    }
  } finally { try { await client.query('ROLLBACK'); } catch (e) { /* connection already closed */ } client.release(); }
  const order = new Map([...alias.values()].map((a, i) => [a, i]));
  rows.sort((a, b) => order.get(a[0]) - order.get(b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  if (rows.length > MAX_ROWS) { rows = rows.slice(0, MAX_ROWS); capped = true; }
  const found = new Set(rows.map(r => r[1] + '/' + r[2]));
  const notes = [`${m.mode.toUpperCase()} source records.${V1 ? ' V1 reads text only: only the case, the record type and the record id are shown.' : V4 ? '' : ' V2 has no dates: none is shown.'}`];
  const missing = p.refs.filter(r => !found.has(r.resource + '/' + r.id)).length - after;
  if (missing > 0) notes.push(`${missing} reference(s) were not found in these cases.`);
  if (after) notes.push(`${after} record(s) dated after the as-of date are left out.`);
  if (undated) notes.push(`${undated} record(s) have no real date.`);
  if (capped) notes.push(`Only the first ${MAX_ROWS} rows are shown.`);
  return { mode: m.mode, asOf: V4 ? (asOf || null) : null, cols: ['Case', 'Record type', 'Record id', ...(V1 ? [] : ['Code', 'System', 'Value', 'Unit']), ...(V4 ? ['Date'] : [])], rows, requested: p.refs.length, found: found.size, notes };
}

function register(app, { pool } = {}) {
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
  app.post('/api/case-drill', async (req, res) => {
    const { parseBasketInput, parseContext } = require('./cases');
    const b = req.body;
    if (b === null || typeof b !== 'object' || Array.isArray(b)) return bad(res, 'Send a JSON object.');
    if (!Array.isArray(b.cases)) return bad(res, 'cases must be a list of case keys.');
    const basket = parseBasketInput({ keys: b.cases }); if (basket.error) return bad(res, basket.error);
    let ctx = {}; if (b.context !== undefined && b.context !== null) { const c = parseContext(b.context); if (c.error) return bad(res, c.error); ctx = c.context || {}; }
    try {
      const db = (app.locals.readonly && app.locals.readonly.pool) || pool;
      const result = await drill(db, { scope: basket.scope, patientIds: basket.patientIds, mode: b.mode !== undefined ? b.mode : ctx.mode, asOf: ctx.asOf || null, refs: b.refs });
      res.json({ success: true, result });
    } catch (e) {
      if (e instanceof EngineError) return res.status(e.status).json({ success: false, error: e.message, code: e.code });
      const l = app.locals.logger || console; if (l.error) l.error('drill-down failed:', e && e.message);
      res.status(500).json({ success: false, error: 'The drill-down failed.', code: 'INTERNAL' });
    }
  });
}

module.exports = { RESOURCES, MAX_REFS, MAX_ROWS, parseRefs, drill, register };

module.exports.selftest = async () => {
  const assert = require('assert');
  assert.deepStrictEqual(parseRefs([{ resource: 'Condition', id: 'a' }, { resource: 'Condition', id: 'a' }]).refs.length, 1);
  for (const bad of [[], 'x', [{ resource: 'Nope', id: 'a' }], [{ resource: 'Condition', id: 'a/b' }], [{ resource: 'Condition', id: 'a', extra: 1 }]]) assert.ok(parseRefs(bad).error);
  assert.ok(parseRefs(Array.from({ length: MAX_REFS + 1 }, (_, i) => ({ resource: 'Condition', id: 'x' + i }))).error);
  console.log('case-drill.js selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
