'use strict';
// Drill-down (tracker row IR6a1; docs/REPORT-V2.md section 6). Opens references { resource, id } as source records. Not mounted yet (row IR6a2 mounts it,
// with the audit rule, the pin and the permission matrix).
//   drill(db, { scope, patientIds, mode, asOf, refs })  -> { mode, asOf, cols, rows, info, infoLabels, requested, found, notes }
// D06: `info[i]` describes rows[i]: { display (code name from the demo dictionaries; none in V1), batch, source (file base name, FHIR server host or "demo generator"; "not recorded"
// for an import made before D05), importedAt (V4 only; when the record was loaded here, NOT a clinical date) }. Text only; never a patient name, address or identifier.
//   register(app, { pool })  POST /api/case-drill  { cases: ["batch:x/p1", ...], mode?, refs: [{ resource, id }], context?, record? }  ->  { success, result }
// D11b: with `enriched: true` and mode v3 / v5 the answer comes from case-drill-enrich.js (enrichment, not source data); without it V3 and V5 stay refused here.
// D07: with `record: true` and exactly one ref the result is one original record (see record() below), through the same route, audit (phi.view) and scope rules.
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
const NAME_DICTS = { Condition: 'CONDITIONS', Observation: 'LABS', MedicationRequest: 'MEDICATIONS', MedicationStatement: 'MEDICATIONS', Procedure: 'PROCEDURES', Immunization: 'IMMUNIZATIONS' };
const displayOf = (resource, code) => {   // the demo dictionary's display name for a code, or null
  const d = NAME_DICTS[resource]; if (!d || code === null || code === undefined) return null;
  const hit = Object.values(require('./terminology')[d] || {}).find(x => x && x.code !== undefined && String(x.code) === String(code));
  return hit && hit.display ? String(hit.display) : null;
};
const NOT_RECORDED = 'not recorded';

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
  const client = await db.connect(); let rows = [], after = 0, undated = 0, capped = false, prov = [], suffixes = [];
  try {
    const { scopeSuffixesNow } = require('./cases');
    suffixes = await scopeSuffixesNow(client, scope);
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
    if (rows.length) {   // D06: where the records came from (table import_sources; a database made before D05 may not have it)
      await client.query('SAVEPOINT prov');
      try {
        prov = (await client.query('SELECT batch, resource_type, resource_id, source_label, imported_at FROM import_sources WHERE batch = ANY($1::text[]) AND resource_id = ANY($2::text[])', [suffixes, [...new Set(rows.map(r => r[2]))]])).rows || [];
        await client.query('RELEASE SAVEPOINT prov');
      } catch (e) { await client.query('ROLLBACK TO SAVEPOINT prov'); prov = []; }
    }
  } finally { try { await client.query('ROLLBACK'); } catch (e) { /* connection already closed */ } client.release(); }
  const order = new Map([...alias.values()].map((a, i) => [a, i]));
  rows.sort((a, b) => order.get(a[0]) - order.get(b[0]) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
  if (rows.length > MAX_ROWS) { rows = rows.slice(0, MAX_ROWS); capped = true; }
  const found = new Set(rows.map(r => r[1] + '/' + r[2]));
  const hitsOf = new Map(); for (const h of prov) { const k = h.resource_type + '/' + h.resource_id; if (!hitsOf.has(k)) hitsOf.set(k, []); hitsOf.get(k).push(h); }
  const uniq = a => [...new Set(a)].join(', ');
  const info = rows.map(r => {
    const hits = hitsOf.get(r[1] + '/' + r[2]) || [], last = hits.map(h => h.imported_at).filter(Boolean).map(x => (x instanceof Date ? x : new Date(x))).filter(x => !Number.isNaN(x.getTime())).sort((a, b) => b - a)[0];
    return { display: V1 ? null : displayOf(r[1], r[3]), batch: hits.length ? uniq(hits.map(h => h.batch)) : suffixes.length === 1 ? suffixes[0] : NOT_RECORDED,
      source: hits.length ? uniq(hits.map(h => h.source_label)) : NOT_RECORDED, ...(V4 ? { importedAt: last ? last.toISOString() : NOT_RECORDED } : {}) };
  });
  const notes = [`${m.mode.toUpperCase()} source records.${V1 ? ' V1 reads text only: only the case, the record type and the record id are shown.' : V4 ? '' : ' V2 has no dates: none is shown.'}`];
  const missing = p.refs.filter(r => !found.has(r.resource + '/' + r.id)).length - after;
  if (missing > 0) notes.push(`${missing} reference(s) were not found in these cases.`);
  if (after) notes.push(`${after} record(s) dated after the as-of date are left out.`);
  if (undated) notes.push(`${undated} record(s) have no real date.`);
  if (capped) notes.push(`Only the first ${MAX_ROWS} rows are shown.`);
  if (V4) notes.push('Import time is when the record was loaded into this app. It is not a clinical date.');
  return { mode: m.mode, asOf: V4 ? (asOf || null) : null, cols: ['Case', 'Record type', 'Record id', ...(V1 ? [] : ['Code', 'System', 'Value', 'Unit']), ...(V4 ? ['Date'] : [])], rows, info, infoLabels: { display: 'Code name (demo dictionary)', batch: 'Batch', source: 'Source', importedAt: 'Imported (load time, not a clinical date)', notRecorded: '"not recorded": the record was imported before sources were kept' }, requested: p.refs.length, found: found.size, notes };
}

// ---- D07: one original record, shown through an allowlist ----
// record(db, { scope, patientIds, mode, asOf, resource, id }) -> { mode, asOf, case, resource, id, fields: [{ label, value }], notes }
// The record is first found through drill() (so scope, alias, mode and as-of rules are the same), then its json_content is read INSIDE this function and only the
// allowlisted fields below leave it. Never returned: name, address, birth date, identifiers, the patient or any other reference, performer, note, extensions.
// Kinds: name (coded display text and status words: V1, V2, V4), coded (codes, systems, values, units, ranges, interpretation: V2 and V4), date (V4 only),
// free (narrative and free text: V1 only, tags stripped, 400 characters as in explorer.js). A record with nothing to show in the mode says so.
const TABLE = { Condition: 'fhir_diagnosis', Observation: 'fhir_observation', MedicationRequest: 'fhir_medication', MedicationStatement: 'fhir_medication', Procedure: 'fhir_procedure', Encounter: 'fhir_encounter', AllergyIntolerance: 'fhir_allergy', Immunization: 'fhir_immunization' };
const txt = (v, n = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, n) : null);
const arr = v => (Array.isArray(v) ? v : []);
const cc = c => (c && typeof c === 'object' ? c : {});
const dsp = c => { const k = cc(arr(cc(c).coding)[0]); return txt(k.display !== undefined ? k.display : cc(c).text); };
const cod = c => txt(cc(arr(cc(c).coding)[0]).code, 50), sys = c => txt(cc(arr(cc(c).coding)[0]).system, 255);
const strip = h => (typeof h === 'string' ? h.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400) : null);
function specOf(resource, j) {   // [kind, label, value] in display order; empty values are dropped later
  const common = [['name', 'Status', txt(j.status, 50)], ['free', 'Narrative', strip(cc(j.text).div)]];
  const concept = (label, c) => [['name', label, dsp(c)], ['coded', label + ' code', cod(c)], ['coded', label + ' system', sys(c)]];
  switch (resource) {
    case 'Condition': return [...concept('Condition', j.code), ['name', 'Clinical status', cod(cc(j.clinicalStatus))], ['name', 'Verification', cod(cc(j.verificationStatus))], ['name', 'Category', dsp(arr(j.category)[0])], ['name', 'Severity', dsp(j.severity)],
      ['date', 'Onset', txt(j.onsetDateTime, 10)], ['date', 'Abatement', txt(j.abatementDateTime, 10)], ['date', 'Recorded', txt(j.recordedDate, 10)], common[1]];
    case 'Observation': { const q = cc(j.valueQuantity), r = cc(arr(j.referenceRange)[0]);
      return [...common.slice(0, 1), ['name', 'Category', dsp(arr(j.category)[0])], ...concept('Test', j.code), ['coded', 'Value', q.value !== undefined ? txt(q.value) : txt(j.valueInteger) || (j.valueBoolean !== undefined ? String(j.valueBoolean) : dsp(j.valueCodeableConcept))],
        ['coded', 'Unit', txt(q.unit || q.code, 50)], ['coded', 'Range low', txt(cc(r.low).value)], ['coded', 'Range high', txt(cc(r.high).value)], ['coded', 'Interpretation', cod(arr(j.interpretation)[0])],
        ['date', 'Effective', txt(j.effectiveDateTime, 10)], ['date', 'Issued', txt(j.issued, 10)], ['free', 'Text value', txt(j.valueString, 100)], common[1]]; }
    case 'MedicationRequest': case 'MedicationStatement': return [...common.slice(0, 1), ['name', 'Intent', txt(j.intent, 50)], ...concept('Medication', j.medicationCodeableConcept), ['date', 'Authored', txt(j.authoredOn, 10)],
      ['date', 'Effective', txt(j.effectiveDateTime || cc(j.effectivePeriod).start, 10)], ['date', 'Asserted', txt(j.dateAsserted, 10)], ['free', 'Dosage text', txt(cc(arr(j.dosageInstruction)[0]).text, 200)], common[1]];
    case 'Procedure': return [...common.slice(0, 1), ...concept('Procedure', j.code), ['name', 'Outcome', dsp(j.outcome)], ['date', 'Performed', txt(j.performedDateTime || cc(j.performedPeriod).start, 10)], common[1]];
    case 'Encounter': return [...common.slice(0, 1), ['name', 'Class', txt(cc(j.class).display || cc(j.class).code, 100)], ['coded', 'Class code', txt(cc(j.class).code, 50)], ['name', 'Type', dsp(arr(j.type)[0])],
      ['name', 'Reason', dsp(arr(j.reasonCode)[0])], ['date', 'Start', txt(cc(j.period).start, 10)], ['date', 'End', txt(cc(j.period).end, 10)], common[1]];
    case 'AllergyIntolerance': return [['name', 'Clinical status', cod(cc(j.clinicalStatus))], ['name', 'Verification', cod(cc(j.verificationStatus))], ['name', 'Type', txt(j.type, 50)], ['name', 'Category', txt(arr(j.category)[0], 50)],
      ['name', 'Criticality', txt(j.criticality, 50)], ...concept('Substance', j.code), ['name', 'Reaction', dsp(arr(cc(arr(j.reaction)[0]).manifestation)[0])], ['name', 'Reaction severity', txt(cc(arr(j.reaction)[0]).severity, 50)], ['date', 'Recorded', txt(j.recordedDate, 10)], common[1]];
    default: return [...common.slice(0, 1), ...concept('Vaccine', j.vaccineCode), ['date', 'Occurred', txt(j.occurrenceDateTime, 10)], common[1]];
  }
}
async function record(db, { scope, patientIds, mode, asOf = null, resource, id }) {
  const d = await drill(db, { scope, patientIds, mode, asOf, refs: [{ resource, id }] });
  if (!d.rows.length) throw new EngineError(404, 'NOT_FOUND', 'That record was not found in these cases.');
  const who = d.rows[0][0], pid = patientIds[Number(who.slice(5)) - 1], m = d.mode, client = await db.connect();
  let j = null;
  try {
    const { scopeSuffixesNow } = require('./cases');
    await client.query('BEGIN READ ONLY'); await client.query(`SET LOCAL statement_timeout = ${TIMEOUT_MS}`);
    for (const x of await scopeSuffixesNow(client, scope)) {
      if (!/^[a-z0-9_]{1,30}$/.test(x)) continue;
      const got = (await client.query(`SELECT json_content FROM "${TABLE[resource]}_${x}" WHERE fhir_resource_id = $1 AND patient_id = $2 LIMIT 1`, [id, pid])).rows[0];
      if (got) { j = got.json_content; break; }
    }
  } finally { try { await client.query('ROLLBACK'); } catch (e) { /* closed */ } client.release(); }
  if (typeof j === 'string') { try { j = JSON.parse(j); } catch (e) { j = null; } }
  const ok = { v1: ['name', 'free'], v2: ['name', 'coded'], v4: ['name', 'coded', 'date'] }[m];
  const fields = j && typeof j === 'object' ? specOf(resource, j).filter(([k, , v]) => ok.includes(k) && v !== null && v !== undefined && v !== '').map(([, label, value]) => ({ label, value })) : [];
  const notes = [`${m.toUpperCase()} original record, allowlisted fields only: no name, address, birth date, identifier or patient reference is ever shown.`];
  if (!fields.length) notes.push(m === 'v1' ? 'This record holds nothing to show in V1.' : 'This record holds free text only, or nothing coded; V2 and V4 do not show free text.');
  if (m === 'v1') notes.push('Narrative text is cut to 400 characters and may hold free text from the source.');
  return { mode: m, asOf: d.asOf, case: who, resource, id, fields, notes };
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
      if (b.enriched === true) {   // D11b: enriched values (V3 / V5): the server checks that each record really is enriched by an approved decision
        const mode = b.mode !== undefined ? b.mode : ctx.mode;
        return res.json({ success: true, result: await require('./case-drill-enrich').drillEnriched(db, { scope: basket.scope, patientIds: basket.patientIds, mode, asOf: ctx.asOf || null, refs: b.refs }) });
      }
      if (b.record === true) {   // D07: one original record
        if (!Array.isArray(b.refs) || b.refs.length !== 1) return bad(res, 'A record view takes exactly one reference.');
        const p1 = parseRefs(b.refs); if (p1.error) return bad(res, p1.error);
        return res.json({ success: true, result: await record(db, { scope: basket.scope, patientIds: basket.patientIds, mode: b.mode !== undefined ? b.mode : ctx.mode, asOf: ctx.asOf || null, resource: p1.refs[0].resource, id: p1.refs[0].id }) });
      }
      const result = await drill(db, { scope: basket.scope, patientIds: basket.patientIds, mode: b.mode !== undefined ? b.mode : ctx.mode, asOf: ctx.asOf || null, refs: b.refs });
      res.json({ success: true, result });
    } catch (e) {
      if (e instanceof EngineError) return res.status(e.status).json({ success: false, error: e.message, code: e.code });
      const l = app.locals.logger || console; if (l.error) l.error('drill-down failed:', e && e.message);
      res.status(500).json({ success: false, error: 'The drill-down failed.', code: 'INTERNAL' });
    }
  });
}

module.exports = { record, displayOf, RESOURCES, MAX_REFS, MAX_ROWS, parseRefs, drill, register };

module.exports.selftest = async () => {
  const assert = require('assert');
  assert.deepStrictEqual(parseRefs([{ resource: 'Condition', id: 'a' }, { resource: 'Condition', id: 'a' }]).refs.length, 1);
  for (const bad of [[], 'x', [{ resource: 'Nope', id: 'a' }], [{ resource: 'Condition', id: 'a/b' }], [{ resource: 'Condition', id: 'a', extra: 1 }]]) assert.ok(parseRefs(bad).error);
  assert.ok(parseRefs(Array.from({ length: MAX_REFS + 1 }, (_, i) => ({ resource: 'Condition', id: 'x' + i }))).error);
  console.log('case-drill.js selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
