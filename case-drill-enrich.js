'use strict';
// D11b: "Where did this enriched value come from?" Reached through POST /api/case-drill with { enriched: true, mode: "v3" | "v5", refs } (case-drill.js register).
//   drillEnriched(db, { scope, patientIds, mode, asOf, refs }) -> { mode, asOf, enrichment: true, cols, rows, labels, requested, found, notes }
// A reference is answered ONLY when the server finds, in the enriched view of this basket, a record with NO source code that an approved or edited, confirmed
// decision with a system and a code gives a code to (the same rule as case-enrich.js `USABLE`). A source-coded record, a record whose decision is proposed, rejected,
// suspected or negated, and a record outside the basket all find nothing: they are counted as "not found as enriched" and never explained further. The request needs no
// marker of its own to be trusted: the marker is what the server checks. Immunizations are not covered (no text column).
// Shown per record: case alias (CASE-n, never the patient id), record type, record id, the original text (the record's own name text, cut to 100 characters),
// the approved system, code and name, the decision's status, who approved it and when (code_enrichment.reviewed_by / reviewed_at), and in V5 the record's own date.
// Never shown: a name, birth date, address or identifier of a patient, a narrative, a confidence, a model or a prompt. Read only: one READ ONLY transaction, always rolled back.
// V3 reads no date. V5 shows the record's own source date, cut at the as-of date as in V4. An alias is a label, not de-identification.
// Self-test:  node case-drill-enrich.js --selftest
const CS = require('./case-scope');
const { parseMode, EngineError } = require('./case-analytics');
const { DOMAINS, normSql } = require('./enrichment');
const CE = require('./case-enrich');

const MAX_ROWS = 500, MAX_VALUE = 100, TIMEOUT_MS = 15000;
// FHIR resource name -> enrichment domain and the record's own date column in that view (null = none)
const DOM = { Condition: ['dx', 'onset_date'], MedicationRequest: ['rx', 'prescribed_date'], MedicationStatement: ['rx', 'prescribed_date'], Observation: ['ob', 'effective_date'], Procedure: ['pr', 'performed_date'], AllergyIntolerance: ['al', null] };
const real = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && new Date(v.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) === v.slice(0, 10);
const day = v => (v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined ? null : String(v).slice(0, 10));
const cut = v => (v === null || v === undefined ? null : String(v).slice(0, MAX_VALUE));
const iso = v => { if (v === null || v === undefined) return null; const d = v instanceof Date ? v : new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

async function drillEnriched(db, { scope, patientIds, mode, asOf = null, refs }) {
  const { parseRefs } = require('./case-drill');
  const m = parseMode(mode, true);
  if (m.error || !m.enriched) throw new EngineError(400, 'BAD_MODE', 'The enriched drill-down is offered in V3 and V5 only. V1, V2 and V4 show source records.');
  const p = parseRefs(refs); if (p.error) throw new EngineError(400, 'BAD_REQUEST', p.error);
  if (asOf !== null && asOf !== undefined && !real(asOf)) throw new EngineError(400, 'BAD_REQUEST', 'asOf must be a real YYYY-MM-DD date.');
  const V5 = m.mode === 'v5', alias = new Map(patientIds.map((id, i) => [id, `CASE-${i + 1}`]));
  const byDom = new Map(); let noDomain = 0;
  for (const r of p.refs) { const d = DOM[r.resource]; if (!d) { noDomain++; continue; } if (!byDom.has(d[0])) byDom.set(d[0], []); byDom.get(d[0]).push(r); }
  const client = await db.connect(); let rows = [], after = 0, undated = 0, capped = false;
  try {
    const { scopeSuffixesNow } = require('./cases');
    const suffixes = await scopeSuffixesNow(client, scope);
    if (!suffixes.length) throw new EngineError(404, 'SCOPE_NOT_FOUND', 'That batch or group does not exist.');
    await client.query('BEGIN READ ONLY');
    const table = await CE.tablePresent(client);
    for (const [dom, list] of byDom) {
      const D = DOMAINS[dom], dateCol = [...Object.values(DOM)].find(x => x[0] === dom)[1];
      let v; try { v = CS.buildScopedViews(scope, suffixes, patientIds, { aliases: [D.view], text: true }); } catch (e) { throw new EngineError(400, 'BAD_REQUEST', e.message); }
      const withE = CE.withEnrichment(v.with, [dom], { table });
      await client.query(`SET LOCAL statement_timeout = ${TIMEOUT_MS}`);
      const got = (await client.query(`${withE} SELECT fhir_resource_id, patient_id, ${D.name} AS original, enrich_system, enrich_code, enrich_display, ${normSql(D.name)} AS tk${V5 && dateCol ? `, ${dateCol} AS rec_date` : ''} FROM ${dom}_e WHERE fhir_resource_id = ANY($2::text[]) AND enrich_code IS NOT NULL ORDER BY patient_id, fhir_resource_id LIMIT ${MAX_ROWS + 1}`, [v.params[0], [...new Set(list.map(r => r.id))]])).rows;
      let who = new Map();
      if (got.length && table) {
        const dec = (await client.query(`SELECT text_key, status, reviewed_by, reviewed_at FROM ${CE.TABLE} WHERE domain = $1 AND text_key = ANY($2::text[]) AND ${CE.USABLE}`, [dom, [...new Set(got.map(g => g.tk).filter(Boolean))]])).rows;
        who = new Map(dec.map(x => [x.text_key, x]));
      }
      for (const g of got) {
        const a = alias.get(g.patient_id), r = list.find(x => x.id === g.fhir_resource_id); if (!a || !r) continue;
        let date = null;
        if (V5 && dateCol) { date = real(day(g.rec_date)) ? day(g.rec_date) : null; if (date === null) undated++; else if (asOf && date > asOf) { after++; continue; } }
        const d = who.get(g.tk) || {};
        rows.push([a, r.resource, g.fhir_resource_id, cut(g.original), cut(g.enrich_system), cut(g.enrich_code), cut(g.enrich_display), d.status || null, cut(d.reviewed_by), iso(d.reviewed_at), ...(V5 ? [date] : [])]);
      }
    }
  } finally { try { await client.query('ROLLBACK'); } catch (e) { /* connection already closed */ } client.release(); }
  const order = new Map([...alias.values()].map((a, i) => [a, i]));
  rows.sort((a, b) => order.get(a[0]) - order.get(b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  if (rows.length > MAX_ROWS) { rows = rows.slice(0, MAX_ROWS); capped = true; }
  const found = new Set(rows.map(r => r[1] + '/' + r[2])), missing = p.refs.length - found.size - after - noDomain;
  const notes = [`${m.mode.toUpperCase()} ENRICHMENT, not source data: each code below comes from an approved, confirmed decision of the Code review box, given to a record that has no code in the source. The original text is the record's own name; the decision matched on it.`];
  if (missing > 0) notes.push(`${missing} reference(s) were not found as enriched records in these cases (a source-coded record, a decision that is not approved, or a record outside the basket).`);
  if (noDomain) notes.push(`${noDomain} reference(s) are of a record type that enrichment does not cover.`);
  if (after) notes.push(`${after} record(s) dated after the as-of date are left out.`);
  if (undated) notes.push(`${undated} record(s) have no real date.`);
  if (capped) notes.push(`Only the first ${MAX_ROWS} rows are shown.`);
  notes.push(V5 ? 'Dates are the records\' own source dates; enrichment never adds a date.' : 'V3 reads no date.');
  return { mode: m.mode, asOf: V5 ? (asOf || null) : null, enrichment: true,
    cols: ['Case', 'Record type', 'Record id', 'Original text', 'Approved system', 'Approved code', 'Approved name', 'Decision status', 'Approved by', 'Approved at', ...(V5 ? ['Date'] : [])],
    rows, labels: { kind: 'Enrichment, not source data', approvedAt: 'Approved at (time of the decision, not a clinical date)' }, requested: p.refs.length, found: found.size, notes };
}

module.exports = { drillEnriched, DOM };

module.exports.selftest = async () => {
  const assert = require('assert');
  assert.deepStrictEqual(Object.values(DOM).map(x => x[0]).sort(), ['al', 'dx', 'ob', 'pr', 'rx', 'rx']);
  await assert.rejects(() => drillEnriched({}, { scope: 'batch:x', patientIds: ['p1'], mode: 'v2', refs: [{ resource: 'Condition', id: 'a' }] }), e => e.code === 'BAD_MODE');
  await assert.rejects(() => drillEnriched({}, { scope: 'batch:x', patientIds: ['p1'], mode: 'v3', refs: [] }), e => e.code === 'BAD_REQUEST');
  console.log('case-drill-enrich.js selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
