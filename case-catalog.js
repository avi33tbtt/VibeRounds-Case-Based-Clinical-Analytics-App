'use strict';
// Case analytic catalog (tracker row D1c3). The analytics themselves; the engine, routes and cache live in case-analytics.js.
//   - ANALYTICS: the list registered at start. Today: 1 "Case snapshot" in V2 (codes, no record dates) and V4 (codes with record dates, row D1d1).
//     V1 (text, row D1d3) reads the derived text columns of the views (display name, narrative cut to 120 characters); the analytic asks for them
//     with `text: ['v1', 'v2', 'v4']` (V2 and V4 need the allergy code columns, row D3c5; a list of modes, or true for all) and the engine builds its views with {text:true}. V4 (row D1d4) reads only the status column: active, or resolved/ended, as stored for records in the as-of window.
//   - registerAll(engine): puts every analytic into the engine (server.js calls it once, right after case-analytics `register`).
// An analytic is { id, title, version, v1?, v3?, v4? }. V2 runs the `v3` function (internal map in case-analytics.js: V2 -> v3).
// It gets (params, ctx) and reads ONLY through ctx.query(select, values) over the case-scoped views p dx ob rx pr en al im ref
// (one SELECT, no semicolon, values bind from $2). It returns { sections, notes }; the engine wraps that into a Result.
// V2 rules: codes only. No record date is read or shown. Age is whole years (birth date is used inside the query, never returned).
// Names come from the demo dictionary in terminology.js (demo data, CD-8); a code the dictionary does not know shows an empty name.
// V4 rules: V2 plus record dates, cut at the as-of date (a record dated after it is left out and counted; no as-of means no cut). A date is shown
// as stored (YYYY-MM-DD), only for the case's own records. Allergy records have no date column, so they are listed as in V2.
// Self-test:  node case-catalog.js --selftest

const T = require('./terminology');
const { EngineError } = require('./case-analytics');

// Row C4: reference ranges. ctx.labRanges ({ ranges: reviewer ranges, useDemo }) comes from the engine; rangeFor() is the one place that turns a lab row and a
// person into a resolved range (lab-ranges.js: reviewer, source range, source flag, demo default, none; first match wins, per code and unit).
//   row    { code, unit, ref_low?, ref_high?, ref_unit?, flag? }   (the ob columns; flag = the source's own interpretation code)
//   person { sex: 'M' | 'F' | 'male' | 'female' | anything else = unknown, ageYears: whole years or null }
// Sex comes from p.gender. Age is worked out INSIDE the query as whole years (AGE_AT below); a birth date is never selected into a result.
const LR = require('./lab-ranges');
const rangeFor = (row, person, ctx) => {
  const cfg = ctx && ctx.labRanges ? ctx.labRanges : { ranges: [], useDemo: true }, r = row || {}, p = person || {};
  return LR.resolveRange({ code: r.code, unit: r.unit, sex: p.sex !== undefined ? p.sex : p.gender, ageYears: p.ageYears, reviewer: cfg.ranges, sourceLow: r.ref_low, sourceHigh: r.ref_high, sourceUnit: r.ref_unit,
    sourceFlag: r.flag !== undefined ? r.flag : r.abnormal_flag, useDemo: cfg.useDemo, convert: cfg.useConvert === true });
};
// Whole years between the patient's birth date and a date, as SQL (p is the patient view; `date` is a fixed SQL date expression written in this file, never caller text).
// NULL when either date is missing, or when the date is before the birth date.
const AGE_AT = date => `CASE WHEN p.birth_date IS NULL OR ${date} IS NULL OR ${date}::date < p.birth_date::date THEN NULL ELSE date_part('year', age(${date}::date, p.birth_date::date))::int END`;

// How a resolved range and a value become text for the output columns (rows C5 to C7). Never a guess: a result that cannot be judged says why.
const RANGE_NOTE_ORDER = 'Ranges are chosen per result and per unit in this order: a range a reviewer set in the app; the range stored on the result; the flag the source stored; a built-in demo range (shown as "demo default, not clinician reviewed"). If none applies the result is not judged.';
const FLAG_TEXT = { low: 'Low', normal: 'Normal', high: 'High', abnormal: 'Abnormal (source flag)' };
function judgeText(value, range, unit) {
  const j = LR.judge(value, range, unit || undefined);
  if (j !== 'not judged') return FLAG_TEXT[j];
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return 'not judged: no number';
  if (range && range.unitMismatch) return 'not judged: unit differs';
  if (range && range.demographicsMissing) return 'not judged: sex or age needed';
  if (!unit && (!range || range.source === 'no range')) return 'not judged: result has no unit';
  return 'not judged: no range';
}
const srcLabel = r => (!r ? null : (r.source === 'demo default' ? LR.SEED_NOTE : r.source) + (r.convertedFrom ? ` (range in ${r.unit}, result converted from ${r.convertedFrom})` : ''));
const whoLabel = r => (!r || r.source === 'no range' ? null : (r.source === 'source range' || r.source === 'source flag') ? 'as stored with the result' : LR.describe(r));
// Several results can resolve to different ranges (for example the lowest and the highest value): one distinct value is shown as it is, more are joined with " / ".
const joinDistinct = vals => { const u = [...new Set(vals.filter(v => v !== null && v !== undefined))]; return u.length === 0 ? null : u.length === 1 ? u[0] : u.join(' / '); };
const rangeCols = (ranges, flags) => [joinDistinct(ranges.map(r => (r && r.source !== 'source flag' ? r.low : null))), joinDistinct(ranges.map(r => (r && r.source !== 'source flag' ? r.high : null))), joinDistinct(ranges.map(whoLabel)), joinDistinct(ranges.map(srcLabel)), ...flags];

const MAX_ROWS = 2000;                                           // per section; a query asks for one more row so truncation can be told
const hasCode = c => typeof c === 'string' && c.trim() !== '';
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const text = v => (v === null || v === undefined || v === '' ? null : String(v));

const DEMO_NAMES = require('./demo-names').NAMES;                  // row IR9: released names for codes the shared dictionary lacks
function nameMap(kind, extra) {                                   // code -> demo display name, one map per kind (code spaces differ)
  const m = new Map();
  for (const d of Object.values(T[kind] || {})) if (d && d.code && d.display && !m.has(String(d.code))) m.set(String(d.code), d.display);
  for (const [code, d] of Object.entries(extra || {})) if (!m.has(code)) m.set(code, d.name);   // the shared dictionary wins
  return m;
}
const NAMES = { dx: nameMap('CONDITIONS', DEMO_NAMES.dx), rx: nameMap('MEDICATIONS', DEMO_NAMES.rx), al: nameMap('ALLERGENS') };

// D03: source references. A grouped query returns up to 50 record ids (ids only). Rows are tagged with their references, and withDrill()
// turns the tags into `section.drill` (docs/REPORT-V2.md section 6), so sorting or capping the rows keeps each row with its own records.
const IDS = filter => `(array_agg(fhir_resource_id ORDER BY fhir_resource_id)${filter ? ` FILTER (WHERE ${filter})` : ''})[1:50] AS ids`;
const REFS = new WeakMap();
function refsOf(...groups) {                                       // [resource, ids] pairs, taken in turn so that no side of a pair is crowded out
  const out = [], seen = new Set(), longest = Math.max(0, ...groups.map(g => (g[1] || []).length));
  for (let i = 0; i < longest; i++) for (const [resource, ids] of groups) {
    const id = ids && ids[i]; if (!id || out.length >= 50) continue;
    const k = resource + '/' + id; if (!seen.has(k)) { seen.add(k); out.push({ resource, id: String(id) }); }
  }
  return out;
}
const ENR = new WeakMap();   // D11a1: rows that used an approved or edited, confirmed decision; their record references go to `section.enriched`, never to `drill`
const tagEnriched = (row, ...groups) => { ENR.set(row, refsOf(...groups)); return row; };
const tag = (row, ...groups) => { REFS.set(row, refsOf(...groups)); return row; };
const more = (a, b) => (b && b.length ? (a || []).concat(b) : a || []);
const withDrill = sections => sections.map(s => {
  if (s.kind !== 'table') return s;
  let o = s;
  if (o.drill === undefined && o.rows.some(r => (REFS.get(r) || []).length)) o = { ...o, drill: o.rows.map(r => REFS.get(r) || []) };
  if (o.enriched === undefined && o.rows.some(r => (ENR.get(r) || []).length)) o = { ...o, enriched: o.rows.map(r => ((REFS.get(r) || []).length ? [] : ENR.get(r) || [])) };
  return o;
});
const linked = fn => async (params, ctx) => { const out = await fn(params, ctx); return { ...out, sections: withDrill(out.sections) }; };

const SQL = {
  p:  "SELECT patient_id, gender, CASE WHEN birth_date IS NULL THEN NULL ELSE date_part('year', age(COALESCE($2::date, CURRENT_DATE), birth_date))::int END AS age_years FROM p ORDER BY patient_id",
  dx: `SELECT patient_id, code, code_system, COUNT(*)::int AS n, ${IDS()} FROM dx GROUP BY patient_id, code, code_system ORDER BY patient_id, code, code_system LIMIT ${MAX_ROWS + 1}`,
  rx: `SELECT patient_id, medication_code AS code, COUNT(*)::int AS n, ${IDS()} FROM rx GROUP BY patient_id, medication_code ORDER BY patient_id, medication_code LIMIT ${MAX_ROWS + 1}`,
  al: `SELECT patient_id, substance, code, code_system, reaction, severity, COUNT(*)::int AS n, ${IDS()} FROM al GROUP BY patient_id, substance, code, code_system, reaction, severity ORDER BY patient_id, substance, code, code_system, reaction, severity LIMIT ${MAX_ROWS + 1}`
};
// D3c5: the demo allergen name comes from the code (`substance` is display text), for a SNOMED CT code or one with no system.
const allergenName = r => (hasCode(r.code) && (!text(r.code_system) || r.code_system === T.SYSTEMS.snomed) ? NAMES.al.get(String(r.code).trim()) : null) || null;

// V4 queries: per code, records on or before the as-of date, first and last such date, undated records, records after the as-of date.
const inAsOf = c => `($2::date IS NULL OR ${c}::date <= $2::date)`;
const inWin = c => `(${c} IS NULL OR ${inAsOf(c)})`;           // the as-of window for status: dated up to the as-of date, or undated (kept)
const statusCount = (c, list) => `COUNT(*) FILTER (WHERE ${inWin(c)} AND lower(status) IN (${list.map(x => `'${x}'`).join(', ')}))::int`;   // constants only
const datedSql = (sel, from, grp, c, active, ended) => `SELECT patient_id, ${sel}, COUNT(*) FILTER (WHERE ${c} IS NOT NULL AND ${inAsOf(c)})::int AS n_asof, COUNT(*) FILTER (WHERE ${c} IS NULL)::int AS n_undated, COUNT(*) FILTER (WHERE ${c}::date > $2::date)::int AS n_after, ${active ? `${statusCount(c, active)} AS n_active, ${statusCount(c, ended)} AS n_ended, ` : ''}to_char(MIN(${c}::date) FILTER (WHERE ${inAsOf(c)}), 'YYYY-MM-DD') AS first_date, to_char(MAX(${c}::date) FILTER (WHERE ${inAsOf(c)}), 'YYYY-MM-DD') AS last_date${from === 'dx' || from === 'rx' || /^(dx|rx|ob|pr|al)_e\b/.test(from) ? `, ${IDS(`${c} IS NULL OR ${inAsOf(c)}`)}` : ''} FROM ${from} GROUP BY patient_id, ${grp} ORDER BY patient_id, ${grp} LIMIT ${MAX_ROWS + 1}`;
const SQL4 = {
  dx: datedSql('code, code_system', 'dx', 'code, code_system', 'onset_date', ['active', 'recurrence', 'relapse'], ['resolved', 'inactive', 'remission']),
  rx: datedSql('medication_code AS code', 'rx', 'medication_code', 'prescribed_date', ['active'], ['completed', 'stopped', 'cancelled']),
  en: `SELECT patient_id, to_char(MAX(start_date::date) FILTER (WHERE start_date IS NOT NULL AND ${inAsOf('start_date')}), 'YYYY-MM-DD') AS last_date FROM en GROUP BY patient_id ORDER BY patient_id`
};

// The same two queries without the status counts, for analytics that read no status: `status` is a derived text column they do not ask for.
const SQL4N = {
  dx: datedSql('code, code_system', 'dx', 'code, code_system', 'onset_date'),
  rx: datedSql('medication_code AS code', 'rx', 'medication_code', 'prescribed_date')
};

// D3a2: gaps between consecutive prescription dates per drug (dated records on or before the as-of date). $3 is the optional assumed supply (days):
// null means the supply columns are not asked for (off by default); the counts then come back as 0 and are not shown.
SQL4.rxGaps = `SELECT patient_id, code, MIN(gap)::int AS min_gap, MAX(gap)::int AS max_gap, COUNT(*) FILTER (WHERE gap > $3::int)::int AS n_after_supply, COUNT(*) FILTER (WHERE gap < $3::int)::int AS n_overlap FROM (SELECT patient_id, medication_code AS code, (prescribed_date::date - lag(prescribed_date::date) OVER (PARTITION BY patient_id, medication_code ORDER BY prescribed_date::date)) AS gap FROM rx WHERE prescribed_date IS NOT NULL AND ${inAsOf('prescribed_date')}) g GROUP BY patient_id, code ORDER BY patient_id, code LIMIT ${MAX_ROWS + 1}`;

// ---- Analytic 1: Case snapshot, V2 ----
async function snapshotV2(params, ctx) {
  const ids = ctx.cases, order = new Map(ids.map((id, i) => [id, i]));
  const asOf = ctx.asOf || null, notes = [], by = (rows) => rows.slice().sort((a, b) => (order.get(a.patient_id) ?? 1e9) - (order.get(b.patient_id) ?? 1e9) || cmp(String(a.code ?? a.substance ?? ''), String(b.code ?? b.substance ?? '')));
  const pRows = await ctx.query(SQL.p, [asOf]);
  const dxRows = await ctx.query(SQL.dx), rxRows = await ctx.query(SQL.rx), alRows = await ctx.query(SQL.al);

  const pat = new Map(), dup = new Set();
  for (const r of pRows) { if (pat.has(r.patient_id)) dup.add(r.patient_id); else pat.set(r.patient_id, r); }
  const cut = (rows, label) => { if (rows.length > MAX_ROWS) { notes.push(`Only the first ${MAX_ROWS} ${label} rows are listed; more exist.`); return rows.slice(0, MAX_ROWS); } return rows; };
  const dx = by(cut(dxRows, 'problem')), rx = by(cut(rxRows, 'drug')), al = by(cut(alRows, 'allergy'));

  const stat = new Map(ids.map(id => [id, { dx: 0, dxNo: 0, rx: 0, rxNo: 0, al: 0 }]));
  const problems = [], drugs = [], allergies = [];
  for (const r of dx) { const s = stat.get(r.patient_id); if (!s) continue; if (hasCode(r.code)) { s.dx++; problems.push(tag([r.patient_id, String(r.code), text(r.code_system), NAMES.dx.get(String(r.code)) || null, r.n], ['Condition', r.ids])); } else s.dxNo += r.n; }
  for (const r of rx) { const s = stat.get(r.patient_id); if (!s) continue; if (hasCode(r.code)) { s.rx++; drugs.push(tag([r.patient_id, String(r.code), NAMES.rx.get(String(r.code)) || null, r.n], ['MedicationRequest', r.ids])); } else s.rxNo += r.n; }
  for (const r of al) { const s = stat.get(r.patient_id); if (!s) continue; s.al += r.n; allergies.push(tag([r.patient_id, text(r.substance), allergenName(r), text(r.reaction), text(r.severity), r.n], ['AllergyIntolerance', r.ids])); }

  const overview = ids.map(id => {
    const p = pat.get(id), s = stat.get(id);
    if (!p) notes.push(`${id}: not found in this scope.`);
    if (dup.has(id)) notes.push(`${id}: appears in more than one batch of this scope; its records are combined.`);
    if (s.dxNo > 0) notes.push(`${id}: ${s.dxNo} problem record(s) have no code, so V2 cannot list them (V1 reads their text).`);
    if (s.rxNo > 0) notes.push(`${id}: ${s.rxNo} drug record(s) have no code, so V2 cannot list them (V1 reads their text).`);
    const age = p && Number.isInteger(p.age_years) && p.age_years >= 0 ? p.age_years : null;
    return [id, age, p ? text(p.gender) : null, s.dx, s.dxNo, s.rx, s.rxNo, s.al];
  });
  notes.unshift(`V2 uses codes only: no record dates are read. Problem and drug status (active or resolved) is not part of V2. Age is whole years as of ${asOf || 'today'}.`);

  return { sections: [
    { id: 'overview', title: 'Case snapshot', kind: 'table', cols: ['Case', 'Age (years)', 'Sex', 'Coded problems', 'Problem records without a code', 'Coded drugs', 'Drug records without a code', 'Allergy records'], rows: overview },
    { id: 'problems', title: 'Coded problems', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'Records'], rows: problems },
    { id: 'drugs', title: 'Coded drugs', kind: 'table', cols: ['Case', 'Code', 'Name (demo dictionary)', 'Records'], rows: drugs },
    { id: 'allergies', title: 'Allergies', kind: 'table', cols: ['Case', 'Allergen (as stored)', 'Name (demo dictionary)', 'Reaction', 'Severity', 'Records'], rows: allergies }
  ], notes };
}

// ---- Analytic 1: Case snapshot, V1 (text only) ----
// V1 rules: text only. No code is read or shown. A problem or drug is named by its display text, else by the start of its narrative (120 characters,
// marked "narrative"); records with neither are counted, not listed. Allergies are shown as stored. No record date is read. Age and sex as in V2.
const LABEL_SQL = c => `SELECT patient_id, CASE WHEN NULLIF(btrim(display), '') IS NOT NULL THEN lower(left(btrim(display), 200)) ELSE NULLIF(left(btrim(note), 120), '') END AS label, CASE WHEN NULLIF(btrim(display), '') IS NOT NULL THEN 'name' ELSE 'narrative' END AS source, COUNT(*)::int AS n, ${IDS()} FROM ${c} GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 LIMIT ${MAX_ROWS + 1}`;
const SQL1 = { dx: LABEL_SQL('dx'), rx: LABEL_SQL('rx'), al: `SELECT patient_id, substance, reaction, severity, COUNT(*)::int AS n, ${IDS()} FROM al GROUP BY patient_id, substance, reaction, severity ORDER BY patient_id, substance, reaction, severity LIMIT ${MAX_ROWS + 1}`, ob: LABEL_SQL('ob'), en: LABEL_SQL('en'), pr: LABEL_SQL('pr') };

async function snapshotV1(params, ctx) {
  const ids = ctx.cases, order = new Map(ids.map((id, i) => [id, i])), asOf = ctx.asOf || null, notes = [];
  const by = rows => rows.slice().sort((a, b) => (order.get(a.patient_id) ?? 1e9) - (order.get(b.patient_id) ?? 1e9) || cmp(String(a.label ?? a.substance ?? ''), String(b.label ?? b.substance ?? '')));
  const pRows = await ctx.query(SQL.p, [asOf]), dxRows = await ctx.query(SQL1.dx), rxRows = await ctx.query(SQL1.rx), alRows = await ctx.query(SQL1.al);
  const pat = new Map(), dup = new Set();
  for (const r of pRows) { if (pat.has(r.patient_id)) dup.add(r.patient_id); else pat.set(r.patient_id, r); }
  const cut = (rows, label) => { if (rows.length > MAX_ROWS) { notes.push(`Only the first ${MAX_ROWS} ${label} rows are listed; more exist.`); return rows.slice(0, MAX_ROWS); } return rows; };
  const dx = by(cut(dxRows, 'problem')), rx = by(cut(rxRows, 'drug')), al = by(cut(alRows, 'allergy'));
  const stat = new Map(ids.map(id => [id, { dx: 0, dxNo: 0, rx: 0, rxNo: 0, al: 0 }]));
  const problems = [], drugs = [], allergies = [];
  for (const r of dx) { const s = stat.get(r.patient_id); if (!s) continue; if (text(r.label)) { s.dx++; problems.push(tag([r.patient_id, String(r.label), r.source === 'name' ? 'name' : 'narrative', r.n], ['Condition', r.ids])); } else s.dxNo += r.n; }
  for (const r of rx) { const s = stat.get(r.patient_id); if (!s) continue; if (text(r.label)) { s.rx++; drugs.push(tag([r.patient_id, String(r.label), r.source === 'name' ? 'name' : 'narrative', r.n], ['MedicationRequest', r.ids])); } else s.rxNo += r.n; }
  for (const r of al) { const s = stat.get(r.patient_id); if (!s) continue; s.al += r.n; allergies.push(tag([r.patient_id, text(r.substance), text(r.reaction), text(r.severity), r.n], ['AllergyIntolerance', r.ids])); }
  const overview = ids.map(id => {
    const p = pat.get(id), s = stat.get(id);
    if (!p) notes.push(`${id}: not found in this scope.`);
    if (dup.has(id)) notes.push(`${id}: appears in more than one batch of this scope; its records are combined.`);
    if (s.dxNo > 0) notes.push(`${id}: ${s.dxNo} problem record(s) have no text, so V1 cannot list them (V2 reads their codes).`);
    if (s.rxNo > 0) notes.push(`${id}: ${s.rxNo} drug record(s) have no text, so V1 cannot list them (V2 reads their codes).`);
    const age = p && Number.isInteger(p.age_years) && p.age_years >= 0 ? p.age_years : null;
    return [id, age, p ? text(p.gender) : null, s.dx, s.dxNo, s.rx, s.rxNo, s.al];
  });
  notes.unshift(`V1 reads text only: names and narrative as written, no codes and no record dates. Problem and drug names are lower-cased and a narrative is cut to 120 characters. Age is whole years as of ${asOf || 'today'}.`);
  return { sections: [
    { id: 'overview', title: 'Case snapshot', kind: 'table', cols: ['Case', 'Age (years)', 'Sex', 'Problems named in text', 'Problem records without text', 'Drugs named in text', 'Drug records without text', 'Allergy records'], rows: overview },
    { id: 'problems', title: 'Problems named in text', kind: 'table', cols: ['Case', 'Text', 'Read from', 'Records'], rows: problems },
    { id: 'drugs', title: 'Drugs named in text', kind: 'table', cols: ['Case', 'Text', 'Read from', 'Records'], rows: drugs },
    { id: 'allergies', title: 'Allergies (as stored)', kind: 'table', cols: ['Case', 'Allergen', 'Reaction', 'Severity', 'Records'], rows: allergies }
  ], notes };
}

// ---- Analytic 1: Case snapshot, V4 (codes with record dates, cut at the as-of date) ----
async function snapshotV4(params, ctx) {
  const ids = ctx.cases, order = new Map(ids.map((id, i) => [id, i])), asOf = ctx.asOf || null, notes = [];
  const pRows = await ctx.query(SQL.p, [asOf]);
  const dxRows = await ctx.query(SQL4.dx, [asOf]), rxRows = await ctx.query(SQL4.rx, [asOf]), enRows = await ctx.query(SQL4.en, [asOf]), alRows = await ctx.query(SQL.al);
  const by = rows => rows.slice().sort((a, b) => (order.get(a.patient_id) ?? 1e9) - (order.get(b.patient_id) ?? 1e9) || cmp(String(a.code ?? a.substance ?? ''), String(b.code ?? b.substance ?? '')));
  const cut = (rows, label) => { if (rows.length > MAX_ROWS) { notes.push(`Only the first ${MAX_ROWS} ${label} rows are listed; more exist.`); return rows.slice(0, MAX_ROWS); } return rows; };
  const pat = new Map(), dup = new Set();
  for (const r of pRows) { if (pat.has(r.patient_id)) dup.add(r.patient_id); else pat.set(r.patient_id, r); }
  const lastSeen = new Map(); for (const r of enRows) if (r.last_date && (!lastSeen.has(r.patient_id) || r.last_date > lastSeen.get(r.patient_id))) lastSeen.set(r.patient_id, r.last_date);
  const stat = new Map(ids.map(id => [id, { dx: 0, dxNo: 0, rx: 0, rxNo: 0, al: 0, after: 0, undated: 0, goneDx: 0, goneRx: 0 }]));
  const problems = [], drugs = [], allergies = [];
  const stat4 = (r, ended) => (r.n_active > 0 ? 'active' : r.n_ended > 0 ? ended : null);   // active wins when records disagree
  const place = (r, s, kind, list, row) => {                      // one grouped row: counts for the overview, a listed row only if the case has a record up to the as-of date or undated
    s.after += r.n_after; s.undated += r.n_undated;
    const total = r.n_asof + r.n_undated + r.n_after;
    if (!hasCode(r.code)) { s[kind + 'No'] += total; return; }
    if (r.n_asof + r.n_undated === 0) { s[kind === 'dx' ? 'goneDx' : 'goneRx']++; return; }
    s[kind]++; list.push(row);
  };
  for (const r of by(cut(dxRows, 'problem'))) { const s = stat.get(r.patient_id); if (s) place(r, s, 'dx', problems, tag([r.patient_id, String(r.code), text(r.code_system), NAMES.dx.get(String(r.code)) || null, r.n_asof, r.first_date || null, r.last_date || null, r.n_undated, stat4(r, 'resolved')], ['Condition', r.ids])); }
  for (const r of by(cut(rxRows, 'drug'))) { const s = stat.get(r.patient_id); if (s) place(r, s, 'rx', drugs, tag([r.patient_id, String(r.code), NAMES.rx.get(String(r.code)) || null, r.n_asof, r.first_date || null, r.last_date || null, r.n_undated, stat4(r, 'ended')], ['MedicationRequest', r.ids])); }
  for (const r of by(cut(alRows, 'allergy'))) { const s = stat.get(r.patient_id); if (!s) continue; s.al += r.n; allergies.push(tag([r.patient_id, text(r.substance), allergenName(r), text(r.reaction), text(r.severity), r.n], ['AllergyIntolerance', r.ids])); }

  const overview = ids.map(id => {
    const p = pat.get(id), s = stat.get(id);
    if (!p) notes.push(`${id}: not found in this scope.`);
    if (dup.has(id)) notes.push(`${id}: appears in more than one batch of this scope; its records are combined.`);
    if (s.dxNo > 0) notes.push(`${id}: ${s.dxNo} problem record(s) have no code, so V4 cannot list them (V1 reads their text).`);
    if (s.rxNo > 0) notes.push(`${id}: ${s.rxNo} drug record(s) have no code, so V4 cannot list them (V1 reads their text).`);
    if (s.goneDx + s.goneRx > 0) notes.push(`${id}: ${s.goneDx} coded problem(s) and ${s.goneRx} coded drug(s) have records only after ${asOf}, so they are left out.`);
    if (s.undated > 0) notes.push(`${id}: ${s.undated} problem or drug record(s) have no date; they are counted but cannot be placed in time.`);
    const age = p && Number.isInteger(p.age_years) && p.age_years >= 0 ? p.age_years : null;
    return [id, age, p ? text(p.gender) : null, s.dx, s.dxNo, s.rx, s.rxNo, s.al, lastSeen.get(id) || null, s.after, s.undated];
  });
  notes.unshift(asOf
    ? `V4 uses codes and record dates. Records dated after ${asOf} are left out and counted; an undated record is kept and counted apart. Problem and drug status is the status stored in the source for records up to the as-of date (active wins if records disagree); it is not rebuilt as of the date, and no status gives an empty cell. Age is whole years as of ${asOf}. Allergy records carry no date, so they are listed as in V2.`
    : 'V4 uses codes and record dates. No as-of date was given, so no record is left out for being late; an undated record is kept and counted apart. Problem and drug status is the status stored in the source for records up to the as-of date (active wins if records disagree); it is not rebuilt as of the date, and no status gives an empty cell. Age is whole years as of today. Allergy records carry no date, so they are listed as in V2.');

  return { sections: [
    { id: 'overview', title: 'Case snapshot', kind: 'table', cols: ['Case', 'Age (years)', 'Sex', 'Coded problems', 'Problem records without a code', 'Coded drugs', 'Drug records without a code', 'Allergy records', 'Last encounter (on or before as-of)', 'Problem and drug records after as-of (left out)', 'Undated problem and drug records'], rows: overview },
    { id: 'problems', title: 'Coded problems', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'Records (on or before as-of)', 'First recorded', 'Last recorded', 'Undated records', 'Status (as stored)'], rows: problems },
    { id: 'drugs', title: 'Coded drugs', kind: 'table', cols: ['Case', 'Code', 'Name (demo dictionary)', 'Records (on or before as-of)', 'First recorded', 'Last recorded', 'Undated records', 'Status (as stored)'], rows: drugs },
    { id: 'allergies', title: 'Allergies', kind: 'table', cols: ['Case', 'Allergen (as stored)', 'Name (demo dictionary)', 'Reaction', 'Severity', 'Records'], rows: allergies }
  ], notes };
}

// ---- Analytic 2: Problem list and chronology (V1 text, V2 codes, V4 codes with onset order and status) ----
// Same rules as the snapshot per mode: V1 text only, V2 codes only and no date, V4 codes with record dates cut at the as-of date. The V4 table is the
// chronology: ordered by first recorded date (undated codes last). A drawn timeline comes with the output renderer (row D8c).
const days = (a, b) => (a && b ? Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) : null);
const statusOf = (r, ended) => (r.n_active > 0 ? 'active' : r.n_ended > 0 ? ended : null);
const caseOrder = ids => { const o = new Map(ids.map((id, i) => [id, i])); return (a, b) => (o.get(a.patient_id) ?? 1e9) - (o.get(b.patient_id) ?? 1e9); };
const capRows = (rows, notes, what = 'problem') => { if (rows.length > MAX_ROWS) { notes.push(`Only the first ${MAX_ROWS} ${what} rows are listed; more exist.`); return rows.slice(0, MAX_ROWS); } return rows; };
async function patients(ctx, notes) {                               // one row per case id, with the "not found" and "several batches" notes
  const pat = new Map(), dup = new Set();
  for (const r of await ctx.query(SQL.p, [ctx.asOf || null])) { if (pat.has(r.patient_id)) dup.add(r.patient_id); else pat.set(r.patient_id, r); }
  for (const id of ctx.cases) { if (!pat.has(id)) notes.push(`${id}: not found in this scope.`); if (dup.has(id)) notes.push(`${id}: appears in more than one batch of this scope; its records are combined.`); }
  return pat;
}

async function problemsV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { n: 0, no: 0 }])), list = [];
  for (const r of capRows((await ctx.query(SQL1.dx)).slice().sort(cmpCase), notes)) { const t = st.get(r.patient_id); if (!t) continue; if (text(r.label)) { t.n++; list.push({ id: r.patient_id, label: String(r.label), src: r.source === 'name' ? 'name' : 'narrative', n: r.n, ids: r.ids }); } else t.no += r.n; }
  list.sort((a, b) => cmpCase({ patient_id: a.id }, { patient_id: b.id }) || b.n - a.n || cmp(a.label, b.label));
  for (const id of ids) { const t = st.get(id); if (t.no > 0) notes.push(`${id}: ${t.no} problem record(s) have no text, so V1 cannot list them (V2 reads their codes).`); }
  notes.unshift('V1 reads text only: problem names and narrative as written, no codes and no record dates, so there is no order in time. Names are lower-cased and a narrative is cut to 120 characters.');
  return { sections: [
    { id: 'overview', title: 'Problem list', kind: 'table', cols: ['Case', 'Problems named in text', 'Problem records without text'], rows: ids.map(id => [id, st.get(id).n, st.get(id).no]) },
    { id: 'problems', title: 'Problems named in text', kind: 'table', cols: ['Case', 'Text', 'Read from', 'Records'], rows: list.map(x => tag([x.id, x.label, x.src, x.n], ['Condition', x.ids])) }
  ], notes };
}

async function problemsV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { n: 0, no: 0, sys: new Set() }])), list = [];
  for (const r of capRows((await ctx.query(SQL.dx)).slice().sort(cmpCase), notes)) { const t = st.get(r.patient_id); if (!t) continue; if (hasCode(r.code)) { t.n++; t.sys.add(text(r.code_system) || ''); list.push({ id: r.patient_id, code: String(r.code), sys: text(r.code_system), name: NAMES.dx.get(String(r.code)) || null, n: r.n, ids: r.ids }); } else t.no += r.n; }
  list.sort((a, b) => cmpCase({ patient_id: a.id }, { patient_id: b.id }) || b.n - a.n || cmp(a.code, b.code));
  for (const id of ids) { const t = st.get(id); if (t.no > 0) notes.push(`${id}: ${t.no} problem record(s) have no code, so V2 cannot list them (V1 reads their text).`); }
  notes.unshift('V2 uses codes only: no record dates are read, so there is no order in time and no status. Names come from the demo dictionary.');
  return { sections: [
    { id: 'overview', title: 'Problem list', kind: 'table', cols: ['Case', 'Coded problems', 'Problem records without a code', 'Code systems'], rows: ids.map(id => [id, st.get(id).n, st.get(id).no, st.get(id).sys.size]) },
    { id: 'problems', title: 'Coded problems', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'Records'], rows: list.map(x => tag([x.id, x.code, x.sys, x.name, x.n], ['Condition', x.ids])) }
  ], notes };
}

async function problemsV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { n: 0, no: 0, active: 0, ended: 0, none: 0, after: 0, undated: 0, gone: 0 }])), list = [];
  for (const r of capRows((await ctx.query(SQL4.dx, [asOf])).slice().sort(cmpCase), notes)) {
    const t = st.get(r.patient_id); if (!t) continue;
    t.after += r.n_after; t.undated += r.n_undated;
    if (!hasCode(r.code)) { t.no += r.n_asof + r.n_undated + r.n_after; continue; }
    if (r.n_asof + r.n_undated === 0) { t.gone++; continue; }
    const status = statusOf(r, 'resolved'); t.n++; t[status === 'active' ? 'active' : status === 'resolved' ? 'ended' : 'none']++;
    list.push({ id: r.patient_id, code: String(r.code), sys: text(r.code_system), name: NAMES.dx.get(String(r.code)) || null, n: r.n_asof, first: r.first_date || null, last: r.last_date || null, und: r.n_undated, status, ids: r.ids });
  }
  list.sort((a, b) => cmpCase({ patient_id: a.id }, { patient_id: b.id }) || (a.first === null) - (b.first === null) || cmp(a.first || '', b.first || '') || cmp(a.code, b.code));
  const pos = new Map();
  const rows = list.map(x => { const k = x.first === null ? null : (pos.set(x.id, (pos.get(x.id) || 0) + 1), pos.get(x.id)); return tag([x.id, k, x.code, x.sys, x.name, x.first, x.last, x.n, x.und, x.status, days(x.first, asOf)], ['Condition', x.ids]); });
  for (const id of ids) {
    const t = st.get(id);
    if (t.no > 0) notes.push(`${id}: ${t.no} problem record(s) have no code, so V4 cannot list them (V1 reads their text).`);
    if (t.gone > 0) notes.push(`${id}: ${t.gone} coded problem(s) have records only after ${asOf}, so they are left out.`);
    if (t.undated > 0) notes.push(`${id}: ${t.undated} problem record(s) have no date; they are counted but cannot be placed in time.`);
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}: records dated after it are left out and counted; an undated record is kept and counted apart.` : 'V4 uses codes and record dates. No as-of date was given, so no record is left out for being late; an undated record is kept and counted apart.')
    + ' Problems are ordered by first recorded date (undated last); "Order" counts only dated ones. First recorded is the first record in the source, which may be later than the true onset. Status is the status stored in the source (active wins if records disagree), not rebuilt as of the date.'
    + (asOf ? '' : ' Days since first need an as-of date.'));
  return { sections: [
    { id: 'overview', title: 'Problem list', kind: 'table', cols: ['Case', 'Coded problems', 'Active', 'Resolved', 'No status', 'Problem records without a code', 'Records after as-of (left out)', 'Undated problem records'], rows: ids.map(id => { const t = st.get(id); return [id, t.n, t.active, t.ended, t.none, t.no, t.after, t.undated]; }) },
    { id: 'chronology', title: 'Problems by first recorded date', kind: 'table', cols: ['Case', 'Order', 'Code', 'System', 'Name (demo dictionary)', 'First recorded', 'Last recorded', 'Records (on or before as-of)', 'Undated records', 'Status (as stored)', 'Days from first record to as-of'], rows }
  ], notes };
}

// ---- G3a3: Problem list V3 and V5 = V2 and V4 plus problems coded by APPROVED ENRICHMENT (separate layer, case-enrich.js) ----
// The source-coded tables are exactly those of V2 and V4 (they read `dx`, never `dx_e`). A problem record with NO source code and an approved, confirmed
// enrichment decision is listed in its own table, marked as enriched; the code and the name come from the decision, never from the source. Enrichment never
// makes a date: V3 reads no date; V5 shows the record's own source dates (cut at the as-of date, as V4). Source code always wins (the lookup is empty for a coded record).
const SQL_DXE3 = `SELECT patient_id, enrich_code AS code, enrich_system AS code_system, enrich_display AS display, COUNT(*)::int AS n, ${IDS()} FROM dx_e WHERE enrich_code IS NOT NULL GROUP BY patient_id, enrich_code, enrich_system, enrich_display ORDER BY patient_id, enrich_code, enrich_system LIMIT ${MAX_ROWS + 1}`;
const SQL_DXE4 = datedSql('enrich_code AS code, enrich_system AS code_system, enrich_display AS display', 'dx_e WHERE enrich_code IS NOT NULL', 'enrich_code, enrich_system, enrich_display', 'onset_date');
const withExtra = (sec, col, per) => ({ ...sec, cols: [...sec.cols, col], rows: sec.rows.map(r => [...r, per.get(r[0]) || 0]) });
const ENR_WORDS = 'ENRICHED: a code from an approved, confirmed decision of the Code review box, given to a problem record that has no code in the source. It is not source data and is kept apart from the source-coded table.';

async function problemsV3(params, ctx) {
  const out = await problemsV2(params, ctx), ids = ctx.cases, notes = out.notes.slice(), cmpCase = caseOrder(ids), per = new Map(ids.map(id => [id, 0])), list = [];
  for (const r of capRows((await ctx.query(SQL_DXE3)).slice().sort(cmpCase), notes, 'enriched problem')) { if (!per.has(r.patient_id) || !hasCode(r.code)) continue; per.set(r.patient_id, per.get(r.patient_id) + r.n); list.push(r); }
  list.sort((a, b) => cmpCase(a, b) || b.n - a.n || cmp(String(a.code), String(b.code)));
  for (const id of ids) if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} problem record(s) without a source code were coded by approved enrichment; they are listed apart and are not in the source-coded counts.`);
  notes.unshift(`V3 is V2 (source codes, unchanged) plus a separate table of problems coded by enrichment. ${ENR_WORDS} No record dates are read, so there is no order in time. The name is the one on the decision.`);
  return { sections: [withExtra(out.sections[0], 'Problem records coded by enrichment', per), out.sections[1],
    { id: 'enriched', title: 'Problems coded by enrichment (not in the source)', kind: 'table', cols: ['Case', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'Records', 'Source of the code'], rows: list.map(x => tagEnriched([x.patient_id, String(x.code), text(x.code_system), text(x.display), x.n, 'enriched'], ['Condition', x.ids])) }], notes };
}

async function problemsV5(params, ctx) {
  const out = await problemsV4(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), cmpCase = caseOrder(ids), per = new Map(ids.map(id => [id, 0])), list = [];
  const gone = new Map(ids.map(id => [id, 0]));
  for (const r of capRows((await ctx.query(SQL_DXE4, [asOf])).slice().sort(cmpCase), notes, 'enriched problem')) {
    if (!per.has(r.patient_id) || !hasCode(r.code)) continue;
    if (r.n_asof + r.n_undated === 0) { gone.set(r.patient_id, gone.get(r.patient_id) + 1); continue; }
    per.set(r.patient_id, per.get(r.patient_id) + 1); list.push(r);
  }
  list.sort((a, b) => cmpCase(a, b) || (a.first_date === null) - (b.first_date === null) || cmp(a.first_date || '', b.first_date || '') || cmp(String(a.code), String(b.code)));
  for (const id of ids) {
    if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} problem code(s) came from approved enrichment (records without a source code); they are listed apart.`);
    if (gone.get(id) > 0) notes.push(`${id}: ${gone.get(id)} enriched problem code(s) have records only after ${asOf}, so they are left out.`);
  }
  notes.unshift(`V5 is V4 (source codes, unchanged) plus a separate table of problems coded by enrichment. ${ENR_WORDS} The dates are the records' own source dates (cut at the as-of date as in V4); enrichment never adds a date, and an undated record stays undated.`);
  return { sections: [withExtra(out.sections[0], 'Enriched problem codes', per), out.sections[1],
    { id: 'enriched', title: 'Problems coded by enrichment (not in the source), by first recorded date', kind: 'table', cols: ['Case', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'First recorded', 'Last recorded', 'Records (on or before as-of)', 'Undated records', 'Source of the code'], rows: list.map(x => tagEnriched([x.patient_id, String(x.code), text(x.code_system), text(x.display), x.first_date || null, x.last_date || null, x.n_asof, x.n_undated, 'enriched'], ['Condition', x.ids])) }], notes };
}
const problemsMid = (p, ctx) => (ctx.mode === 'v3' ? problemsV3 : problemsV2)(p, ctx);     // the engine runs this function for V2 and V3
const problemsDated = (p, ctx) => (ctx.mode === 'v5' ? problemsV5 : problemsV4)(p, ctx);   // and this one for V4 and V5

// ---- Analytic 9: Comorbidity and burden (V1 text, V2 codes, V4 codes with accrual order and gaps) ----
// "Chronic" comes from the `chronic` flag in the demo dictionary (terminology.js), not from a reviewed list (CD-8). Burden is a plain count of distinct
// chronic conditions and of pairs of them, not a validated score. V1 matches the dictionary words in problem text (a simple negation check leaves out
// "no diabetes"); V2 matches SNOMED codes; V4 adds first recorded dates (cut at the as-of date), the order the conditions appeared in and the days between them.
const CHRONIC = new Map();                                       // SNOMED code -> { key, display, terms }
for (const [key, d] of Object.entries(T.CONDITIONS)) if (d && d.chronic === true && d.code) CHRONIC.set(String(d.code), { key, display: d.display, terms: Array.isArray(d.terms) ? d.terms : [] });
const chronicOf = (code, sys) => (hasCode(code) && (!text(sys) || sys === T.SYSTEMS.snomed) ? CHRONIC.get(String(code)) || null : null);
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRes = list => [...list].filter(c => c.terms.length).map(c => ({ c, re: new RegExp('\\b(?:' + c.terms.map(reEsc).join('|') + ')\\b', 'gi') }));
const CH_RE = wordRes(CHRONIC.values());
const NEG_BEFORE = /\b(?:no|not|denies|denied|without|negative for|ruled out|free of)\b[^.;,]{0,25}$/i;
const chronicMentions = label => mentionsOf(label, CH_RE);
function mentionsOf(label, res) {                                // [{ c, neg }]: neg is true when every mention has a negation word just before it
  const s = String(label).toLowerCase(), out = [];
  for (const { c, re } of res) { re.lastIndex = 0; let m, pos = false, neg = false; while ((m = re.exec(s))) { if (NEG_BEFORE.test(s.slice(0, m.index).split(/\bbut\b|\bhowever\b|\balthough\b|\bexcept\b/).pop())) neg = true; else pos = true; } if (pos || neg) out.push({ c, neg: !pos }); }
  return out;
}
const COMORBID_NOTE = 'Which problems count as chronic comes from the demo dictionary (a chronic flag), not from a clinician-reviewed list; a problem outside it is counted apart, which does not mean it is not chronic. Burden is a plain count of distinct chronic conditions and of pairs of them, not a validated score.';
const nPairs = n => (n > 1 ? (n * (n - 1)) / 2 : 0);
function pairRows(id, names, out, src) { for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) { const row = [id, names[i], names[j]]; out.push(src ? tag(row, ['Condition', src.get(names[i])], ['Condition', src.get(names[j])]) : row); } }   // D03c: a pair lists the records of both conditions
const capPairs = (rows, notes) => { if (rows.length > MAX_ROWS) { notes.push(`Only the first ${MAX_ROWS} pair rows are listed; more exist.`); return rows.slice(0, MAX_ROWS); } return rows; };

async function comorbidV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { ch: new Map(), neg: 0, other: 0, no: 0 }]));
  for (const r of capRows((await ctx.query(SQL1.dx)).slice().sort(cmpCase), notes)) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!text(r.label)) { t.no += r.n; continue; }
    const ms = chronicMentions(r.label);
    if (!ms.length) { t.other += r.n; continue; }
    if (ms.every(m => m.neg)) { t.neg += r.n; continue; }
    for (const m of ms) if (!m.neg) t.ch.set(m.c.key, { c: m.c, n: ((t.ch.get(m.c.key) || {}).n || 0) + r.n, ids: more((t.ch.get(m.c.key) || {}).ids, r.ids) });
  }
  const conds = [], pairs = [];
  for (const id of ids) {
    const t = st.get(id), l = [...t.ch.values()].sort((a, b) => b.n - a.n || cmp(a.c.display, b.c.display));
    for (const e of l) conds.push(tag([id, e.c.display, e.n], ['Condition', e.ids]));
    pairRows(id, l.map(e => e.c.display).sort(cmp), pairs, new Map(l.map(e => [e.c.display, e.ids])));
    if (t.neg > 0) notes.push(`${id}: ${t.neg} problem record(s) mention a chronic condition only after a negation word (such as "no" or "denies"), so they are left out.`);
    if (t.no > 0) notes.push(`${id}: ${t.no} problem record(s) have no text, so V1 cannot read them (V2 reads their codes).`);
  }
  notes.unshift('V1 reads text only: problem names and narrative (cut to 120 characters) are searched for the demo dictionary words of each chronic condition, with a simple check for a negation word just before the match. No codes and no record dates, so there is no order in time. A related word can match (for example another kind of diabetes). ' + COMORBID_NOTE);
  return { sections: [
    { id: 'overview', title: 'Comorbidity and burden', kind: 'table', cols: ['Case', 'Chronic conditions named in text', 'Pairs', 'Problem records with other text', 'Records with a negated mention (left out)', 'Problem records without text'], rows: ids.map(id => { const t = st.get(id); return [id, t.ch.size, nPairs(t.ch.size), t.other, t.neg, t.no]; }) },
    { id: 'conditions', title: 'Chronic conditions named in text', kind: 'table', cols: ['Case', 'Condition (demo dictionary)', 'Records'], rows: conds },
    { id: 'pairs', title: 'Pairs of chronic conditions', kind: 'table', cols: ['Case', 'Condition A', 'Condition B'], rows: capPairs(pairs, notes) }
  ], notes };
}

async function comorbidV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { ch: new Map(), other: new Set(), no: 0 }]));
  for (const r of capRows((await ctx.query(SQL.dx)).slice().sort(cmpCase), notes)) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const c = chronicOf(r.code, r.code_system);
    if (c) { const e = t.ch.get(c.key) || { c, code: String(r.code), n: 0 }; e.n += r.n; e.ids = more(e.ids, r.ids); t.ch.set(c.key, e); } else t.other.add(String(r.code) + '|' + (text(r.code_system) || ''));
  }
  const conds = [], pairs = [];
  for (const id of ids) {
    const t = st.get(id), l = [...t.ch.values()].sort((a, b) => b.n - a.n || cmp(a.code, b.code));
    for (const e of l) conds.push(tag([id, e.code, e.c.display, e.n], ['Condition', e.ids]));
    pairRows(id, l.map(e => e.c.display).sort(cmp), pairs, new Map(l.map(e => [e.c.display, e.ids])));
    if (t.no > 0) notes.push(`${id}: ${t.no} problem record(s) have no code, so V2 cannot read them (V1 reads their text).`);
  }
  notes.unshift('V2 uses codes only: SNOMED codes are matched to the demo chronic list, no record dates are read, so there is no order in time and no status. A code from another code system is not matched. ' + COMORBID_NOTE);
  return { sections: [
    { id: 'overview', title: 'Comorbidity and burden', kind: 'table', cols: ['Case', 'Chronic conditions (coded)', 'Pairs', 'Other coded problems (not in the demo chronic list)', 'Problem records without a code'], rows: ids.map(id => { const t = st.get(id); return [id, t.ch.size, nPairs(t.ch.size), t.other.size, t.no]; }) },
    { id: 'conditions', title: 'Chronic conditions (coded)', kind: 'table', cols: ['Case', 'Code', 'Condition (demo dictionary)', 'Records'], rows: conds },
    { id: 'pairs', title: 'Pairs of chronic conditions', kind: 'table', cols: ['Case', 'Condition A', 'Condition B'], rows: capPairs(pairs, notes) }
  ], notes };
}

async function comorbidV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { ch: new Map(), other: new Set(), no: 0, after: 0, undated: 0, gone: 0 }]));
  for (const r of capRows((await ctx.query(SQL4.dx, [asOf])).slice().sort(cmpCase), notes)) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n_asof + r.n_undated + r.n_after; continue; }
    const c = chronicOf(r.code, r.code_system);
    if (!c) { if (r.n_asof + r.n_undated > 0) t.other.add(String(r.code) + '|' + (text(r.code_system) || '')); continue; }
    t.after += r.n_after; t.undated += r.n_undated;
    if (r.n_asof + r.n_undated === 0) { t.gone++; continue; }
    const e = t.ch.get(c.key) || { c, code: String(r.code), n: 0, und: 0, first: null, last: null, act: 0, end: 0 };
    e.n += r.n_asof; e.und += r.n_undated; e.act += r.n_active; e.end += r.n_ended; e.ids = more(e.ids, r.ids);
    if (r.first_date && (e.first === null || r.first_date < e.first)) e.first = r.first_date;
    if (r.last_date && (e.last === null || r.last_date > e.last)) e.last = r.last_date;
    t.ch.set(c.key, e);
  }
  const rows = [], ov = [];
  for (const id of ids) {
    const t = st.get(id), l = [...t.ch.values()].sort((a, b) => (a.first === null) - (b.first === null) || cmp(a.first || '', b.first || '') || cmp(a.code, b.code));
    let k = 0, prev = null, cnt = { active: 0, resolved: 0, none: 0 };
    for (const e of l) {
      const status = statusOf({ n_active: e.act, n_ended: e.end }, 'resolved'); cnt[status || 'none']++;
      const dated = e.first !== null;
      rows.push(tag([id, dated ? ++k : null, e.code, e.c.display, e.first, e.last, e.n, e.und, status, dated && prev !== null ? days(prev, e.first) : null], ['Condition', e.ids]));
      if (dated) prev = e.first;
    }
    const dts = l.filter(e => e.first !== null);
    ov.push([id, l.length, nPairs(l.length), cnt.active, cnt.resolved, cnt.none, dts.length ? days(dts[0].first, dts[dts.length - 1].first) : null, t.other.size, t.no, t.after, t.undated]);
    if (t.no > 0) notes.push(`${id}: ${t.no} problem record(s) have no code, so V4 cannot read them (V1 reads their text).`);
    if (t.gone > 0) notes.push(`${id}: ${t.gone} chronic condition(s) have records only after ${asOf}, so they are left out.`);
    if (t.undated > 0) notes.push(`${id}: ${t.undated} chronic problem record(s) have no date; they are counted but cannot be placed in the order.`);
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}: records dated after it are left out and counted; an undated record is kept and counted apart.` : 'V4 uses codes and record dates. No as-of date was given, so no record is left out for being late; an undated record is kept and counted apart.')
    + ' Conditions are in the order of their first recorded date (undated last); the gap is the days since the previous dated condition first appeared. First recorded may be later than the true onset. Status is the status stored in the source (active wins if records disagree), not rebuilt as of the date. ' + COMORBID_NOTE);
  return { sections: [
    { id: 'overview', title: 'Comorbidity and burden', kind: 'table', cols: ['Case', 'Chronic conditions', 'Pairs', 'Active', 'Resolved', 'No status', 'Days from first to last diagnosis', 'Other coded problems (not in the demo chronic list)', 'Problem records without a code', 'Chronic records after as-of (left out)', 'Undated chronic records'], rows: ov },
    { id: 'accrual', title: 'Chronic conditions in order of first record', kind: 'table', cols: ['Case', 'Order', 'Code', 'Condition (demo dictionary)', 'First recorded', 'Last recorded', 'Records (on or before as-of)', 'Undated records', 'Status (as stored)', 'Days since previous condition'], rows: capRows(rows, notes) }
  ], notes };
}

// ---- G3b1: Comorbidity V3 and V5 = V2 and V4 plus chronic conditions found only through APPROVED ENRICHMENT (separate layer, as problem-list) ----
// The source tables are those of V2 and V4. The `enriched` section lists chronic conditions (same demo list, CD-8) that an enriched code gives to problem records
// with no source code; it is marked as enriched. The overview gains three labelled columns: conditions added by enrichment (not already in the source),
// the chronic total with enrichment, and the pairs with enrichment. Burden stays a plain count. V3 reads no date; V5 shows the records' own dates.
async function enrichedChronic(ctx, notes, sql, params, dated) {
  const ids = ctx.cases, cmpCase = caseOrder(ids), by = new Map(ids.map(id => [id, new Map()])), gone = new Map(ids.map(id => [id, 0]));
  for (const r of capRows((await ctx.query(sql, params)).slice().sort(cmpCase), notes, 'enriched problem')) {
    const m = by.get(r.patient_id); if (!m) continue;
    const c = chronicOf(r.code, r.code_system); if (!c) continue;
    const n = dated ? r.n_asof : r.n, und = dated ? r.n_undated : 0;
    if (n + und === 0) { gone.set(r.patient_id, gone.get(r.patient_id) + 1); continue; }
    const e = m.get(c.key) || { c, code: String(r.code), n: 0, und: 0, first: null, last: null, ids: [] };
    e.ids = more(e.ids, r.ids); e.n += n; e.und += und; if (dated) { if (r.first_date && (e.first === null || r.first_date < e.first)) e.first = r.first_date; if (r.last_date && (e.last === null || r.last_date > e.last)) e.last = r.last_date; }
    m.set(c.key, e);
  }
  return { by, gone };
}
function withEnrichedBurden(out, ids, srcNames, by, notes) {
  const ov = out.sections[0], extra = new Map();
  for (const id of ids) {
    const src = srcNames.get(id) || new Set(), enr = [...by.get(id).values()].map(e => e.c.display), added = enr.filter(d => !src.has(d)), total = new Set([...src, ...enr]).size;
    extra.set(id, [added.length, total, nPairs(total)]);
    if (enr.length) notes.push(`${id}: ${added.length} chronic condition(s) are known only through approved enrichment; the total with enrichment is ${total}.`);
  }
  return { ...ov, cols: [...ov.cols, 'Chronic conditions added by enrichment', 'Chronic conditions with enrichment', 'Pairs with enrichment'], rows: ov.rows.map(r => [...r, ...(extra.get(r[0]) || [0, 0, 0])]) };
}
async function comorbidV3(params, ctx) {
  const out = await comorbidV2(params, ctx), ids = ctx.cases, notes = out.notes.slice(), src = new Map(ids.map(id => [id, new Set()]));
  for (const r of out.sections[1].rows) if (src.has(r[0])) src.get(r[0]).add(r[2]);
  const { by } = await enrichedChronic(ctx, notes, SQL_DXE3, [], false), rows = [];
  for (const id of ids) for (const e of [...by.get(id).values()].sort((a, b) => b.n - a.n || cmp(a.code, b.code))) rows.push(tagEnriched([id, e.code, e.c.display, e.n, 'enriched'], ['Condition', e.ids]));
  notes.unshift(`V3 is V2 (source codes, unchanged) plus a separate table of chronic conditions that approved enrichment found. ${ENR_WORDS} No record dates are read.`);
  return { sections: [withEnrichedBurden(out, ids, src, by, notes), out.sections[1], out.sections[2],
    { id: 'enriched', title: 'Chronic conditions found through enrichment (not in the source)', kind: 'table', cols: ['Case', 'Code (enriched)', 'Condition (demo dictionary)', 'Records', 'Source of the code'], rows }], notes };
}
async function comorbidV5(params, ctx) {
  const out = await comorbidV4(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), src = new Map(ids.map(id => [id, new Set()]));
  for (const r of out.sections[1].rows) if (src.has(r[0])) src.get(r[0]).add(r[3]);
  const { by, gone } = await enrichedChronic(ctx, notes, SQL_DXE4, [asOf], true), rows = [];
  for (const id of ids) {
    const l = [...by.get(id).values()].sort((a, b) => (a.first === null) - (b.first === null) || cmp(a.first || '', b.first || '') || cmp(a.code, b.code));
    for (const e of l) rows.push(tagEnriched([id, e.code, e.c.display, e.first, e.last, e.n, e.und, 'enriched'], ['Condition', e.ids]));
    if (gone.get(id) > 0) notes.push(`${id}: ${gone.get(id)} enriched chronic code(s) have records only after ${asOf}, so they are left out.`);
  }
  notes.unshift(`V5 is V4 (source codes, unchanged) plus a separate table of chronic conditions that approved enrichment found. ${ENR_WORDS} The dates are the records' own source dates (cut at the as-of date as in V4); enrichment never adds a date.`);
  return { sections: [withEnrichedBurden(out, ids, src, by, notes), out.sections[1],
    { id: 'enriched', title: 'Chronic conditions found through enrichment (not in the source), by first recorded date', kind: 'table', cols: ['Case', 'Code (enriched)', 'Condition (demo dictionary)', 'First recorded', 'Last recorded', 'Records (on or before as-of)', 'Undated records', 'Source of the code'], rows }], notes };
}
const comorbMid = (p, ctx) => (ctx.mode === 'v3' ? comorbidV3 : comorbidV2)(p, ctx);
const comorbDated = (p, ctx) => (ctx.mode === 'v5' ? comorbidV5 : comorbidV4)(p, ctx);

// ---- Analytic 3: Medication history (V1 text, V2 codes; V4 follows in row D3a2) ----
// A medication record has one date only (prescribed_date) and no stop date, so there are no episodes, overlaps or durations here, and the demo dictionary
// has no drug class, so none is shown (CD-8). V1 searches drug text for the demo dictionary words (simple negation as in analytic 9); V2 lists codes.
const MEDS = new Map();                                          // RxNorm code -> { key, display, terms }
for (const [key, d] of Object.entries(T.MEDICATIONS)) if (d && d.code) MEDS.set(String(d.code), { key, display: d.display, terms: Array.isArray(d.terms) ? d.terms : [] });
const MED_RE = wordRes(MEDS.values());

async function medsV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { dr: new Map(), neg: 0, no: 0, other: 0 }])), other = [];
  for (const r of capRows((await ctx.query(SQL1.rx)).slice().sort(cmpCase), notes, 'drug')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!text(r.label)) { t.no += r.n; continue; }
    const ms = mentionsOf(r.label, MED_RE);
    if (!ms.length) { t.other += r.n; other.push(tag([r.patient_id, String(r.label), r.source === 'name' ? 'name' : 'narrative', r.n], ['MedicationRequest', r.ids])); continue; }
    if (ms.every(m => m.neg)) { t.neg += r.n; continue; }
    for (const m of ms) if (!m.neg) { const was = t.dr.get(m.c.key) || {}; t.dr.set(m.c.key, { c: m.c, n: (was.n || 0) + r.n, ids: more(was.ids, r.ids) }); }
  }
  const drugs = [];
  for (const id of ids) {
    const t = st.get(id);
    for (const e of [...t.dr.values()].sort((a, b) => b.n - a.n || cmp(a.c.display, b.c.display))) drugs.push(tag([id, e.c.display, e.n], ['MedicationRequest', e.ids]));
    if (t.neg > 0) notes.push(`${id}: ${t.neg} drug record(s) mention a drug only after a negation word (such as "no" or "denies"), so they are left out.`);
    if (t.no > 0) notes.push(`${id}: ${t.no} drug record(s) have no text, so V1 cannot read them (V2 reads their codes).`);
  }
  other.sort((a, b) => cmpCase({ patient_id: a[0] }, { patient_id: b[0] }) || b[3] - a[3] || cmp(a[1], b[1]));
  notes.unshift('V1 reads text only: drug names and narrative (cut to 120 characters) are searched for the demo dictionary words of each drug, with a simple check for a negation word just before the match. Other text is listed as written. No codes and no dates, so there is no order in time, no start or stop and no drug class. Names and words come from demo data, not a reviewed list.');
  return { sections: [
    { id: 'overview', title: 'Medication history', kind: 'table', cols: ['Case', 'Drugs named in text', 'Drug records with other text', 'Records with a negated mention (left out)', 'Drug records without text'], rows: ids.map(id => { const t = st.get(id); return [id, t.dr.size, t.other, t.neg, t.no]; }) },
    { id: 'drugs', title: 'Drugs named in text', kind: 'table', cols: ['Case', 'Drug (demo dictionary)', 'Records'], rows: drugs },
    { id: 'other', title: 'Other drug text (not in the demo dictionary)', kind: 'table', cols: ['Case', 'Text', 'Read from', 'Records'], rows: other }
  ], notes };
}

async function medsV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { n: 0, known: 0, no: 0 }])), list = [];
  for (const r of capRows((await ctx.query(SQL.rx)).slice().sort(cmpCase), notes, 'drug')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const name = NAMES.rx.get(String(r.code)) || null; t.n++; if (name) t.known++;
    list.push({ id: r.patient_id, code: String(r.code), name, n: r.n, ids: r.ids });
  }
  list.sort((a, b) => cmpCase({ patient_id: a.id }, { patient_id: b.id }) || b.n - a.n || cmp(a.code, b.code));
  for (const id of ids) { const t = st.get(id); if (t.no > 0) notes.push(`${id}: ${t.no} drug record(s) have no code, so V2 cannot list them (V1 reads their text).`); }
  notes.unshift('V2 uses codes only: no record dates are read, so there is no order in time, no start or stop and no gaps. There is no drug class: the demo dictionary has none. Names come from the demo dictionary; a code it does not know shows an empty name.');
  return { sections: [
    { id: 'overview', title: 'Medication history', kind: 'table', cols: ['Case', 'Coded drugs', 'Of which named in the demo dictionary', 'Drug records without a code'], rows: ids.map(id => { const t = st.get(id); return [id, t.n, t.known, t.no]; }) },
    { id: 'drugs', title: 'Coded drugs', kind: 'table', cols: ['Case', 'Code', 'Name (demo dictionary)', 'Records'], rows: list.map(x => tag([x.id, x.code, x.name, x.n], ['MedicationRequest', x.ids])) }
  ], notes };
}

// D3a2: V4 from prescription dates only. A medication record has one date (`prescribed_date`): no stop date, period or days supply, and no drug class in the
// demo dictionary. So V4 lists, per coded drug, first and last prescribed, records, the shortest and longest gap between consecutive records and the
// stored status. Start/stop episodes are OFF by default; only when the caller passes params.supplyDays (a whole number from 1 to 365, an assumption) a
// separate section treats each record as covering that many days from its date. Stop dates are not in the data.
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
function supplyOf(params) {
  const v = params && params.supplyDays; if (v === undefined || v === null) return null;
  if (!Number.isInteger(v) || v < 1 || v > 365) throw new EngineError(400, 'BAD_REQUEST', 'supplyDays must be a whole number from 1 to 365 (or left out).');
  return v;
}
async function medsV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids), sup = supplyOf(params); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { n: 0, no: 0, after: 0, undated: 0, gone: 0 }])), list = [], key = (id, c) => id + '\u0000' + c;
  for (const r of capRows((await ctx.query(SQL4.rx, [asOf])).slice().sort(cmpCase), notes, 'drug')) {
    const t = st.get(r.patient_id); if (!t) continue;
    t.after += r.n_after; t.undated += r.n_undated;
    if (!hasCode(r.code)) { t.no += r.n_asof + r.n_undated + r.n_after; continue; }
    if (r.n_asof + r.n_undated === 0) { t.gone++; continue; }
    t.n++; list.push({ id: r.patient_id, code: String(r.code), name: NAMES.rx.get(String(r.code)) || null, n: r.n_asof, und: r.n_undated, first: r.first_date || null, last: r.last_date || null, status: statusOf(r, 'ended'), ids: r.ids });
  }
  const gaps = new Map(); for (const r of (await ctx.query(SQL4.rxGaps, [asOf, sup])).slice(0, MAX_ROWS)) gaps.set(key(r.patient_id, String(r.code)), r);
  list.sort((a, b) => cmpCase({ patient_id: a.id }, { patient_id: b.id }) || (a.first === null) - (b.first === null) || cmp(a.first || '', b.first || '') || cmp(a.code, b.code));
  const pos = new Map(), supply = [];
  const rows = list.map(x => {
    const k = x.first === null ? null : (pos.set(x.id, (pos.get(x.id) || 0) + 1), pos.get(x.id)), g = gaps.get(key(x.id, x.code)) || {};
    if (sup !== null && x.last !== null) { const end = addDays(x.last, sup); supply.push(tag([x.id, x.code, x.name, sup, 1 + (g.n_after_supply || 0), g.n_overlap || 0, end, asOf ? end >= asOf : null], ['MedicationRequest', x.ids])); }
    return tag([x.id, k, x.code, x.name, x.first, x.last, x.n, x.und, x.status, g.min_gap ?? null, g.max_gap ?? null, days(x.last, asOf)], ['MedicationRequest', x.ids]);
  });
  for (const id of ids) {
    const t = st.get(id);
    if (t.no > 0) notes.push(`${id}: ${t.no} drug record(s) have no code, so V4 cannot list them (V1 reads their text).`);
    if (t.gone > 0) notes.push(`${id}: ${t.gone} coded drug(s) have records only after ${asOf}, so they are left out.`);
    if (t.undated > 0) notes.push(`${id}: ${t.undated} drug record(s) have no date; they are counted but cannot be placed in time.`);
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}: records dated after it are left out and counted; an undated record is kept and counted apart.` : 'V4 uses codes and record dates. No as-of date was given, so no record is left out for being late; an undated record is kept and counted apart.')
    + ' A drug record has one date, the prescribed date: the source has no stop date, period or days supply, so start/stop episodes and overlaps are not read from it, and there is no drug class (the demo dictionary has none). A gap is the days between two consecutive records of the same drug (0 means the same day). Status is the status stored in the source (active wins if records disagree), not rebuilt as of the date. Drugs are ordered by first prescribed date (undated last).'
    + (asOf ? '' : ' Days since last prescribed need an as-of date.')
    + (sup === null ? ' Assumed supply length is off (no params.supplyDays), so no episodes are shown.' : ` ASSUMPTION, not data: each record is taken to cover ${sup} day(s) from its date. A new episode starts when the next record is more than ${sup} day(s) after the previous one; a record made less than ${sup} day(s) after the previous one counts as renewed early. The assumed end is the last prescribed date plus ${sup} day(s)${asOf ? '; covered means that end is on or after the as-of date' : '; covered needs an as-of date'}. It says nothing about what the person took.`));
  const sections = [
    { id: 'overview', title: 'Medication history', kind: 'table', cols: ['Case', 'Coded drugs', 'Drug records without a code', 'Records after as-of (left out)', 'Undated drug records'], rows: ids.map(id => { const t = st.get(id); return [id, t.n, t.no, t.after, t.undated]; }) },
    { id: 'drugs', title: 'Coded drugs by first prescribed date', kind: 'table', cols: ['Case', 'Order', 'Code', 'Name (demo dictionary)', 'First prescribed', 'Last prescribed', 'Records (on or before as-of)', 'Undated records', 'Status (as stored)', 'Shortest gap between records (days)', 'Longest gap between records (days)', 'Days from last prescribed to as-of'], rows }
  ];
  if (sup !== null) sections.push({ id: 'supply', title: `Assumed supply of ${sup} day(s) per record (an assumption, not data)`, kind: 'table', cols: ['Case', 'Code', 'Name (demo dictionary)', 'Assumed supply per record (days)', 'Episodes', 'Records renewed early', 'Assumed end of last supply', 'Covered at as-of (assumed)'], rows: supply });
  return { sections, notes };
}

// ---- G3b2: Medication history V3 and V5 = V2 and V4 plus drugs coded by APPROVED ENRICHMENT (separate layer, as problem-list) ----
// The source-coded tables are those of V2 and V4 (they read `rx`, never `rx_e`). A drug record with NO source code and an approved, confirmed decision is listed
// in the `enriched` section, marked as enriched. V3 reads no date; V5 shows the record's own prescribed dates (cut at the as-of date). No status, gaps or
// assumed supply are worked out for enriched drugs, and no drug class is shown (CD-8).
const SQL_RXE3 = `SELECT patient_id, enrich_code AS code, enrich_system AS code_system, enrich_display AS display, COUNT(*)::int AS n, ${IDS()} FROM rx_e WHERE enrich_code IS NOT NULL GROUP BY patient_id, enrich_code, enrich_system, enrich_display ORDER BY patient_id, enrich_code, enrich_system LIMIT ${MAX_ROWS + 1}`;
const SQL_RXE5 = datedSql('enrich_code AS code, enrich_system AS code_system, enrich_display AS display', 'rx_e WHERE enrich_code IS NOT NULL', 'enrich_code, enrich_system, enrich_display', 'prescribed_date');
const ENR_RX_WORDS = 'ENRICHED: a code from an approved, confirmed decision of the Code review box, given to a drug record that has no code in the source. It is not source data and is kept apart from the source-coded table.';

async function medsV3(params, ctx) {
  const out = await medsV2(params, ctx), ids = ctx.cases, notes = out.notes.slice(), cmpCase = caseOrder(ids), per = new Map(ids.map(id => [id, 0])), list = [];
  for (const r of capRows((await ctx.query(SQL_RXE3)).slice().sort(cmpCase), notes, 'enriched drug')) { if (!per.has(r.patient_id) || !hasCode(r.code)) continue; per.set(r.patient_id, per.get(r.patient_id) + r.n); list.push(r); }
  list.sort((a, b) => cmpCase(a, b) || b.n - a.n || cmp(String(a.code), String(b.code)));
  for (const id of ids) if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} drug record(s) without a source code were coded by approved enrichment; they are listed apart and are not in the source-coded counts.`);
  notes.unshift(`V3 is V2 (source codes, unchanged) plus a separate table of drugs coded by enrichment. ${ENR_RX_WORDS} No record dates are read, so there is no order in time. The name is the one on the decision.`);
  return { sections: [withExtra(out.sections[0], 'Drug records coded by enrichment', per), out.sections[1],
    { id: 'enriched', title: 'Drugs coded by enrichment (not in the source)', kind: 'table', cols: ['Case', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'Records', 'Source of the code'], rows: list.map(x => tagEnriched([x.patient_id, String(x.code), text(x.code_system), text(x.display), x.n, 'enriched'], ['MedicationRequest', x.ids])) }], notes };
}

async function medsV5(params, ctx) {
  const out = await medsV4(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), cmpCase = caseOrder(ids), per = new Map(ids.map(id => [id, 0])), list = [];
  const gone = new Map(ids.map(id => [id, 0]));
  for (const r of capRows((await ctx.query(SQL_RXE5, [asOf])).slice().sort(cmpCase), notes, 'enriched drug')) {
    if (!per.has(r.patient_id) || !hasCode(r.code)) continue;
    if (r.n_asof + r.n_undated === 0) { gone.set(r.patient_id, gone.get(r.patient_id) + 1); continue; }
    per.set(r.patient_id, per.get(r.patient_id) + 1); list.push(r);
  }
  list.sort((a, b) => cmpCase(a, b) || (a.first_date === null) - (b.first_date === null) || cmp(a.first_date || '', b.first_date || '') || cmp(String(a.code), String(b.code)));
  for (const id of ids) {
    if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} drug code(s) came from approved enrichment (records without a source code); they are listed apart.`);
    if (gone.get(id) > 0) notes.push(`${id}: ${gone.get(id)} enriched drug code(s) have records only after ${asOf}, so they are left out.`);
  }
  notes.unshift(`V5 is V4 (source codes, unchanged) plus a separate table of drugs coded by enrichment. ${ENR_RX_WORDS} The dates are the records' own prescribed dates as stored (cut at the as-of date as in V4); enrichment never adds a date, and an undated record stays undated. No status, gaps or assumed supply are worked out for enriched drugs.`);
  return { sections: [withExtra(out.sections[0], 'Enriched drug codes', per), ...out.sections.slice(1),
    { id: 'enriched', title: 'Drugs coded by enrichment (not in the source), by first prescribed date', kind: 'table', cols: ['Case', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'First prescribed', 'Last prescribed', 'Records (on or before as-of)', 'Undated records', 'Source of the code'], rows: list.map(x => tagEnriched([x.patient_id, String(x.code), text(x.code_system), text(x.display), x.first_date || null, x.last_date || null, x.n_asof, x.n_undated, 'enriched'], ['MedicationRequest', x.ids])) }], notes };
}
const medsMid = (p, ctx) => (ctx.mode === 'v3' ? medsV3 : medsV2)(p, ctx);
const medsDated = (p, ctx) => (ctx.mode === 'v5' ? medsV5 : medsV4)(p, ctx);

// D3b1: analytic 7 "Medication safety", V1 and V2. Polypharmacy is a plain count of distinct drugs. Risky pairs come from T.RISKY_PAIRS (demo text, CD-8). A medication
// record has one date and no stop date, so "both drugs recorded" never means "taken together"; V4 (D3b2) and allergy conflicts (D3b3) come later.
const PAIRS = T.RISKY_PAIRS.filter(p => T.MEDICATIONS[p.a] && T.MEDICATIONS[p.b]).map(p => ({ ak: p.a, bk: p.b, a: T.MEDICATIONS[p.a], b: T.MEDICATIONS[p.b], note: p.note }));
const pairsOf = keys => PAIRS.filter(p => keys.has(p.ak) && keys.has(p.bk));
const SAFETY_NOTE = 'The risky pairs are a short demo list from the demo dictionary, not a reviewed interaction reference: a pair that is not on it is not a statement of safety, and notes on a pair are demo text, not advice. A pair is listed when both drugs appear in the records; without stop dates this does not show they were taken at the same time. Drug classes are not in the demo dictionary. Polypharmacy is a plain count of distinct drugs, with no threshold.';

// D3b3: allergy vs drug conflicts from the demo mapping T.ALLERGY_DRUGS. Coded records only; the al view's code and recorded date need the `text` option.
const CONFLICTS = T.ALLERGY_DRUGS.filter(m => T.ALLERGENS[m.allergen] && T.MEDICATIONS[m.drug]).map(m => ({ al: T.ALLERGENS[m.allergen], dk: m.drug, drug: T.MEDICATIONS[m.drug], note: m.note }));
const allergenIs = (r, c) => hasCode(r.code) && String(r.code).trim() === c.al.code && (!text(r.code_system) || r.code_system === T.SYSTEMS.snomed);
const CONFLICT_NOTE = ` Allergy conflicts use a very short demo mapping (${CONFLICTS.map(c => `${c.al.display} to ${c.drug.display}`).join('; ')}), not a reviewed allergy or cross-reactivity reference: no conflict listed is not a statement that a drug is safe. Only coded records are matched (a SNOMED CT allergen code or one with no system), and the status of an allergy record is not read.`;

async function safetyV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { keys: new Set(), src: new Map(), neg: 0, no: 0, other: 0 }]));
  for (const r of capRows((await ctx.query(SQL1.rx)).slice().sort(cmpCase), notes, 'drug')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!text(r.label)) { t.no += r.n; continue; }
    const ms = mentionsOf(r.label, MED_RE);
    if (!ms.length) { t.other += r.n; continue; }
    if (ms.every(m => m.neg)) { t.neg += r.n; continue; }
    for (const m of ms) if (!m.neg) { t.keys.add(m.c.key); t.src.set(m.c.key, more(t.src.get(m.c.key), r.ids)); }
  }
  const overview = [], pairs = [];
  for (const id of ids) {
    const t = st.get(id), ps = pairsOf(t.keys);
    overview.push([id, t.keys.size, ps.length, t.other, t.neg, t.no]);
    for (const p of ps) pairs.push(tag([id, p.a.display, p.b.display, p.note], ['MedicationRequest', t.src.get(p.ak)], ['MedicationRequest', t.src.get(p.bk)]));
    if (t.neg > 0) notes.push(`${id}: ${t.neg} drug record(s) mention a drug only after a negation word (such as "no" or "denies"), so they are left out.`);
    if (t.no > 0) notes.push(`${id}: ${t.no} drug record(s) have no text, so V1 cannot read them (V2 reads their codes).`);
  }
  notes.unshift('V1 reads text only: drug names and narrative (cut to 120 characters) are searched for the demo dictionary words of each drug, with a simple check for a negation word just before the match. Text naming no drug of the demo dictionary is not counted as a drug. Allergy conflicts are not offered in V1. ' + SAFETY_NOTE);
  return { sections: [
    { id: 'overview', title: 'Medication safety', kind: 'table', cols: ['Case', 'Distinct drugs named in text', 'Risky pairs found', 'Drug records with other text (not counted)', 'Records with a negated mention (left out)', 'Drug records without text'], rows: overview },
    { id: 'pairs', title: 'Risky pairs (demo list)', kind: 'table', cols: ['Case', 'Drug A', 'Drug B', 'Note (demo text)'], rows: pairs }
  ], notes };
}

async function safetyV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { codes: new Set(), keys: new Set(), src: new Map(), no: 0 }]));
  for (const r of capRows((await ctx.query(SQL.rx)).slice().sort(cmpCase), notes, 'drug')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const code = String(r.code).trim(); t.codes.add(code); const m = MEDS.get(code); if (m) { t.keys.add(m.key); t.src.set(m.key, more(t.src.get(m.key), r.ids)); }
  }
  const alRows = capRows(await ctx.query(SQL_AL2), notes, 'allergy');
  const overview = [], pairs = [], conflicts = [];
  for (const id of ids) {
    const t = st.get(id), ps = pairsOf(t.keys), mine = alRows.filter(r => r.patient_id === id), uncoded = mine.reduce((a, r) => a + (hasCode(r.code) ? 0 : r.n), 0);
    for (const c of CONFLICTS) if (t.keys.has(c.dk) && mine.some(r => allergenIs(r, c))) conflicts.push(tag([id, c.al.display, c.al.code, c.drug.display, c.drug.code, c.note], ['AllergyIntolerance', mine.filter(r => allergenIs(r, c)).flatMap(r => r.ids || [])], ['MedicationRequest', t.src.get(c.dk)]));
    if (uncoded > 0) notes.push(`${id}: ${uncoded} allergy record(s) have no code, so they cannot be checked for conflicts.`);
    overview.push([id, t.codes.size, t.keys.size, ps.length, t.no]);
    for (const p of ps) pairs.push(tag([id, p.a.display, p.a.code, p.b.display, p.b.code, p.note], ['MedicationRequest', t.src.get(p.ak)], ['MedicationRequest', t.src.get(p.bk)]));
    if (t.no > 0) notes.push(`${id}: ${t.no} drug record(s) have no code, so V2 cannot read them (V1 reads their text).`);
  }
  notes.unshift('V2 uses codes only: no record dates and no text are read. A code the demo dictionary does not know counts as a drug but cannot be matched to a pair. ' + SAFETY_NOTE + CONFLICT_NOTE);
  return { sections: [
    { id: 'overview', title: 'Medication safety', kind: 'table', cols: ['Case', 'Distinct coded drugs', 'Of which in the demo dictionary', 'Risky pairs found', 'Drug records without a code'], rows: overview },
    { id: 'pairs', title: 'Risky pairs (demo list)', kind: 'table', cols: ['Case', 'Drug A', 'Code A', 'Drug B', 'Code B', 'Note (demo text)'], rows: pairs },
    { id: 'conflicts', title: 'Allergy and drug conflicts (demo mapping)', kind: 'table', cols: ['Case', 'Allergen', 'Allergen code', 'Drug', 'Drug code', 'Note (demo text)'], rows: conflicts }
  ], notes };
}

// D3b2a: V4 from prescribed dates only. No stop dates, so no overlap is claimed: a pair is listed when both drugs have a dated record on or before the
// as-of date, with the first and last prescribed date of each and the days between their first records. Polypharmacy is the count of distinct coded drugs
// with such a record. Assumed supply overlap is a separate row (D3b2b).
async function safetyV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids), sup = supplyOf(params); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { drugs: new Map(), no: 0, after: 0, undated: 0, gone: 0 }]));
  for (const r of capRows((await ctx.query(SQL4.rx, [asOf])).slice().sort(cmpCase), notes, 'drug')) {
    const t = st.get(r.patient_id); if (!t) continue;
    t.after += r.n_after; t.undated += r.n_undated;
    if (!hasCode(r.code)) { t.no += r.n_asof + r.n_undated + r.n_after; continue; }
    if (r.n_asof + r.n_undated === 0) { t.gone++; continue; }
    const code = String(r.code).trim(), m = MEDS.get(code), k = m ? m.key : 'code:' + code;
    const d = t.drugs.get(k) || { key: m ? m.key : null, dated: 0, first: null, last: null };
    d.ids = more(d.ids, r.ids);
    d.dated += r.n_asof; if (r.first_date && (d.first === null || r.first_date < d.first)) d.first = r.first_date; if (r.last_date && (d.last === null || r.last_date > d.last)) d.last = r.last_date;
    t.drugs.set(k, d);
  }
  const alRows = capRows(await ctx.query(SQL_AL4), notes, 'allergy');
  const overview = [], pairs = [], overlap = [], conflicts = [];
  for (const id of ids) {
    const mine = alRows.filter(r => r.patient_id === id), uncoded = mine.reduce((a, r) => a + (hasCode(r.code) ? 0 : r.n), 0);
    if (uncoded > 0) notes.push(`${id}: ${uncoded} allergy record(s) have no code, so they cannot be checked for conflicts.`);
    for (const c of CONFLICTS) {
      const d = st.get(id).drugs.get(c.dk), hits = mine.filter(r => allergenIs(r, c));
      if (!d || !hits.length) continue;
      const dates = hits.map(r => realDate(r.recorded_date)), known = dates.filter(x => x !== null && (asOf === null || x <= asOf)).sort(cmp);
      if (!known.length && !dates.includes(null)) { notes.push(`${id}: the ${c.al.display} allergy is recorded only after ${asOf}, so its conflict with ${c.drug.display} is left out.`); continue; }
      const at = known[0] || null;
      const relation = !at || !d.first ? 'cannot be placed in time (a date is missing)' : d.first > at ? 'first prescribed after the allergy was recorded' : d.last > at ? 'first prescribed on or before the allergy record, and again after it' : 'dated prescriptions all on or before the allergy record';
      const used = hits.filter(r => { const x = realDate(r.recorded_date); return x === null || asOf === null || x <= asOf; }).flatMap(r => r.ids || []);
      conflicts.push(tag([id, c.al.display, c.drug.display, at, d.first, d.last, days(at, d.first), relation, c.note], ['AllergyIntolerance', used], ['MedicationRequest', d.ids]));
    }
    const t = st.get(id), dated = [...t.drugs.values()].filter(d => d.dated > 0), keys = new Set([...t.drugs.values()].filter(d => d.key).map(d => d.key));
    const both = pairsOf(keys); let withUndated = 0;
    for (const p of both) {
      const a = t.drugs.get(p.ak), b = t.drugs.get(p.bk);
      if (a.dated === 0 || b.dated === 0) { withUndated++; continue; }
      if (sup !== null && a.last && b.last) {                                       // ASSUMPTION: each drug covered from its first record to its last record + sup days, cut at as-of
        let ea = addDays(a.last, sup), eb = addDays(b.last, sup); if (asOf && ea > asOf) ea = asOf; if (asOf && eb > asOf) eb = asOf;
        const from = a.first > b.first ? a.first : b.first, to = ea < eb ? ea : eb;
        overlap.push(tag([id, p.a.display, p.b.display, ea, eb, Math.max(0, days(from, to))], ['MedicationRequest', a.ids], ['MedicationRequest', b.ids]));
      }
      pairs.push(tag([id, p.a.display, p.b.display, a.first, a.last, b.first, b.last, days(a.first, b.first) === null ? null : Math.abs(days(a.first, b.first)), p.note], ['MedicationRequest', a.ids], ['MedicationRequest', b.ids]));
    }
    overview.push([id, dated.length, both.length - withUndated, withUndated, t.after, t.undated, t.no]);
    if (t.no > 0) notes.push(`${id}: ${t.no} drug record(s) have no code, so V4 cannot read them (V1 reads their text).`);
    if (t.gone > 0) notes.push(`${id}: ${t.gone} coded drug(s) have records only after ${asOf}, so they are left out.`);
    if (t.undated > 0) notes.push(`${id}: ${t.undated} drug record(s) have no date; they are counted but cannot be placed in time.`);
  }
  overlap.sort((a, b) => cmpCase({ patient_id: a[0] }, { patient_id: b[0] }) || cmp(a[1], b[1]) || cmp(a[2], b[2]));
  pairs.sort((a, b) => cmpCase({ patient_id: a[0] }, { patient_id: b[0] }) || cmp(a[3] || '', b[3] || '') || cmp(a[1], b[1]));
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}: records dated after it are left out and counted; an undated record is kept and counted apart.` : 'V4 uses codes and record dates. No as-of date was given, so no record is left out for being late.')
    + ' A drug record has one date, the prescribed date: the source has no stop date, period or days supply, so no overlap is claimed; "days between first records" is only the distance between two first prescribed dates. A drug counts toward polypharmacy when it has a dated record on or before the as-of date; a pair with a drug that has only undated records is counted apart and not listed. ' + (sup === null ? ' Assumed supply is off (no params.supplyDays), so no overlap days are shown. ' : ` ASSUMPTION, not data: each record is taken to cover ${sup} day(s) from its date, and a drug is taken as covered from its first record to its last record plus ${sup} day(s)${asOf ? `, cut at ${asOf}` : ''}. Assumed overlap days are therefore an upper bound that ignores gaps inside a drug's period; they are not observed co-use. `) + SAFETY_NOTE + CONFLICT_NOTE + ' In V4 the earliest recorded date of the allergy is compared with the prescribed dates; an undated record of either side cannot show which came first, and a prescription after the record is not by itself proof of harm or error.');
  const sections = [
    { id: 'overview', title: 'Medication safety', kind: 'table', cols: ['Case', 'Distinct coded drugs (dated, on or before as-of)', 'Risky pairs listed', 'Risky pairs with a drug that has only undated records (not listed)', 'Records after as-of (left out)', 'Undated drug records', 'Drug records without a code'], rows: overview },
    { id: 'pairs', title: 'Risky pairs (demo list) by first prescribed date', kind: 'table', cols: ['Case', 'Drug A', 'Drug B', 'A first prescribed', 'A last prescribed', 'B first prescribed', 'B last prescribed', 'Days between first records', 'Note (demo text)'], rows: pairs }
  ];
  if (sup !== null) sections.push({ id: 'overlap', title: `Assumed overlap of risky pairs at ${sup} day(s) supply per record (an assumption, not data)`, kind: 'table', cols: ['Case', 'Drug A', 'Drug B', 'A assumed covered until', 'B assumed covered until', 'Assumed overlap days (at most)'], rows: overlap });
  sections.push({ id: 'conflicts', title: 'Allergy and drug conflicts by date (demo mapping)', kind: 'table', cols: ['Case', 'Allergen', 'Drug', 'Allergy first recorded', 'Drug first prescribed', 'Drug last prescribed', 'Days from allergy record to first prescription', 'Relation', 'Note (demo text)'], rows: conflicts });
  return { sections, notes };
}

// ---- G3b5: Medication safety V3 and V5 = V2 and V4 plus findings that exist ONLY WITH APPROVED ENRICHMENT (domains rx and al) ----
// Source tables are those of V2 and V4. Source and enriched codes are then matched together, and a pair or conflict the source codes alone do not give is
// listed apart, with the side(s) that depend on enrichment. An enriched drug counts only with an RxNorm system on the decision. Dates are always the records' own.
function drugSide(rows, enriched, dated) {                         // per case: Map(demo drug key -> { first, last }) of drugs usable in this mode
  const out = new Map();
  for (const r of rows) {
    if (!hasCode(r.code) || (enriched && r.code_system !== T.SYSTEMS.rxnorm)) continue;
    const m = MEDS.get(String(r.code).trim()); if (!m || (dated && r.n_asof + r.n_undated === 0)) continue;
    const c = out.get(r.patient_id) || new Map(), d = c.get(m.key) || { n: 0, first: null, last: null, ids: [] };
    d.ids = more(d.ids, r.ids); d.n += dated ? r.n_asof : r.n; if (dated && r.first_date && (d.first === null || r.first_date < d.first)) d.first = r.first_date; if (dated && r.last_date && (d.last === null || r.last_date > d.last)) d.last = r.last_date;
    c.set(m.key, d); out.set(r.patient_id, c);
  }
  return out;
}
function mergeDrugs(a = new Map(), b = new Map()) {
  const out = new Map([...a].map(([k, d]) => [k, { ...d }]));
  for (const [k, d] of b) { const e = out.get(k); if (!e) { out.set(k, { ...d }); continue; } e.n += d.n; e.ids = more(e.ids, d.ids); if (d.first && (!e.first || d.first < e.first)) e.first = d.first; if (d.last && (!e.last || d.last > e.last)) e.last = d.last; }
  return out;
}
function allergyHit(rows, c, asOf, dated) {                        // null when this allergy is not usable; else { at: earliest usable recorded date or null }
  const hits = rows.filter(r => allergenIs(r, c)); if (!hits.length) return null;
  if (!dated) return { at: null };
  const dates = hits.map(r => realDate(r.recorded_date)), known = dates.filter(x => x !== null && (asOf === null || x <= asOf)).sort(cmp);
  return known.length || dates.includes(null) ? { at: known[0] || null } : null;
}
const dependsOn = parts => parts.filter(p => p[0]).map(p => p[1]).join(' and ');

async function safetyEnriched(params, ctx, dated) {
  const out = await (dated ? safetyV4 : safetyV2)(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), cmpCase = caseOrder(ids);
  const read = async (sql, p, label) => capRows((await ctx.query(sql, p)).slice().sort(cmpCase), notes, label);
  const dateP = dated ? [asOf] : undefined;
  const src = drugSide(await read(dated ? SQL4.rx : SQL.rx, dateP, 'drug'), false, dated), enr = drugSide(await read(dated ? SQL_RXE5 : SQL_RXE3, dateP, 'enriched drug'), true, dated);
  const srcAl = await read(dated ? SQL_AL4 : SQL_AL2, undefined, 'allergy'), enrAl = await read(dated ? SQL_ALE5 : SQL_ALE3, undefined, 'enriched allergy');
  const per = new Map(), pairs = [], conflicts = [];
  for (const id of ids) {
    const s = src.get(id) || new Map(), e = enr.get(id) || new Map(), all = mergeDrugs(s, e), mine = srcAl.filter(r => r.patient_id === id), extra = enrAl.filter(r => r.patient_id === id);
    const usable = (m, k) => m.has(k) && (!dated || m.get(k).n > 0);   // a V5 pair needs a dated record of each drug, as in V4
    let np = 0, nc = 0;
    for (const p of pairsOf(new Set(all.keys()))) {
      if (!usable(all, p.ak) || !usable(all, p.bk) || (usable(s, p.ak) && usable(s, p.bk))) continue;
      const dep = dependsOn([[!usable(s, p.ak), 'drug A'], [!usable(s, p.bk), 'drug B']]), a = all.get(p.ak), b = all.get(p.bk); np++;
      const row = dated ? [id, p.a.display, p.b.display, a.first, a.last, b.first, b.last, dep, p.note] : [id, p.a.display, p.b.display, dep, p.note];   // D11a3: only the sides that depend on enrichment link their records
      pairs.push(tagEnriched(row, ...[[!usable(s, p.ak), e.get(p.ak)], [!usable(s, p.bk), e.get(p.bk)]].filter(x => x[0] && x[1]).map(x => ['MedicationRequest', x[1].ids])));
    }
    for (const c of CONFLICTS) {
      const d = all.get(c.dk), hit = allergyHit([...mine, ...extra], c, asOf, dated); if (!d || !hit) continue;
      const own = allergyHit(mine, c, asOf, dated); if (s.has(c.dk) && own) continue;
      const dep = dependsOn([[!s.has(c.dk), 'the drug'], [!own, 'the allergy']]); nc++;
      const crow = dated ? [id, c.al.display, c.drug.display, hit.at, d.first, d.last, dep, c.note] : [id, c.al.display, c.drug.display, dep, c.note];
      conflicts.push(tagEnriched(crow, ...(!s.has(c.dk) && e.get(c.dk) ? [['MedicationRequest', e.get(c.dk).ids]] : []), ...(!own ? [['AllergyIntolerance', extra.filter(r => allergenIs(r, c)).flatMap(r => r.ids || [])]] : [])));
    }
    per.set(id, [np, nc]);
    if (np + nc > 0) notes.push(`${id}: ${np} risky pair(s) and ${nc} allergy conflict(s) depend on approved enrichment; they are listed apart from the source-coded findings.`);
  }
  const m = dated ? 'V5' : 'V3', base = dated ? 'V4' : 'V2';
  notes.unshift(`${m} is ${base} (source codes, unchanged) plus separate tables of findings that DEPEND ON ENRICHMENT: a code from an approved, confirmed decision of the Code review box, given to a drug or allergy record with no source code. They are not source findings; "Depends on enrichment" names the side that does. ${dated ? 'Dates are the records\' own (cut at the as-of date); enrichment never adds a date. No relation in time and no assumed overlap are worked out for these findings. ' : 'No record dates are read. '}The demo lists and their limits are the same as for the source findings, and no finding listed is not a statement of safety.`);
  const ov = out.sections[0];
  return { sections: [{ ...ov, cols: [...ov.cols, 'Risky pairs that depend on enrichment', 'Conflicts that depend on enrichment'], rows: ov.rows.map(r => [...r, ...(per.get(r[0]) || [0, 0])]) }, ...out.sections.slice(1),
    { id: 'enriched-pairs', title: 'Risky pairs that depend on enrichment (demo list)', kind: 'table', cols: dated ? ['Case', 'Drug A', 'Drug B', 'A first prescribed', 'A last prescribed', 'B first prescribed', 'B last prescribed', 'Depends on enrichment', 'Note (demo text)'] : ['Case', 'Drug A', 'Drug B', 'Depends on enrichment', 'Note (demo text)'], rows: pairs },
    { id: 'enriched-conflicts', title: 'Allergy and drug conflicts that depend on enrichment (demo mapping)', kind: 'table', cols: dated ? ['Case', 'Allergen', 'Drug', 'Allergy first recorded', 'Drug first prescribed', 'Drug last prescribed', 'Depends on enrichment', 'Note (demo text)'] : ['Case', 'Allergen', 'Drug', 'Depends on enrichment', 'Note (demo text)'], rows: conflicts }], notes };
}
const safetyV3 = (p, ctx) => safetyEnriched(p, ctx, false), safetyV5 = (p, ctx) => safetyEnriched(p, ctx, true);
const safetyMid = (p, ctx) => (ctx.mode === 'v3' ? safetyV3 : safetyV2)(p, ctx);
const safetyDated = (p, ctx) => (ctx.mode === 'v5' ? safetyV5 : safetyV4)(p, ctx);

// D3c2: analytic 8 "Allergy profile", V1. The demo dictionary words of each allergen are searched in `substance` (the stored display text), with the
// same simple negation check as analytic 9. Reaction and severity are shown as stored. No codes, no dates and no new view columns.
const AL_RE = wordRes(Object.entries(T.ALLERGENS).map(([key, d]) => ({ key, display: d.display, terms: Array.isArray(d.terms) ? d.terms : [] })));

async function allergyV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { named: new Map(), other: [], nOther: 0, neg: 0, no: 0 }]));
  for (const r of capRows((await ctx.query(SQL1.al)).slice().sort(cmpCase), notes, 'allergy')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!text(r.substance) || !String(r.substance).trim()) { t.no += r.n; continue; }
    const reaction = text(r.reaction), severity = text(r.severity), ms = mentionsOf(r.substance, AL_RE);
    if (!ms.length) { t.nOther += r.n; t.other.push(tag([r.patient_id, String(r.substance), reaction, severity, r.n], ['AllergyIntolerance', r.ids])); continue; }
    if (ms.every(m => m.neg)) { t.neg += r.n; continue; }
    for (const m of ms) if (!m.neg) {
      const k = JSON.stringify([m.c.key, reaction, severity]), e = t.named.get(k) || { key: m.c.key, name: m.c.display, reaction, severity, n: 0 };
      e.n += r.n; e.ids = more(e.ids, r.ids); t.named.set(k, e);
    }
  }
  const overview = [], named = [], other = [];
  for (const id of ids) {
    const t = st.get(id);
    overview.push([id, new Set([...t.named.values()].map(e => e.key)).size, t.nOther, t.neg, t.no]);
    for (const e of [...t.named.values()].sort((a, b) => cmp(a.name, b.name) || cmp(String(a.reaction ?? ''), String(b.reaction ?? '')) || cmp(String(a.severity ?? ''), String(b.severity ?? '')))) named.push(tag([id, e.name, e.reaction, e.severity, e.n], ['AllergyIntolerance', e.ids]));
    other.push(...t.other.sort((a, b) => cmp(a[1], b[1])));
    if (t.neg > 0) notes.push(`${id}: ${t.neg} allergy record(s) mention an allergen only after a negation word (such as "no" or "denies"), so they are left out.`);
    if (t.no > 0) notes.push(`${id}: ${t.no} allergy record(s) have no substance text, so V1 cannot read them.`);
  }
  notes.unshift('V1 reads text only: the stored substance text is searched for the demo dictionary words of each allergen (whole words), with a simple check for a negation word just before the match. Reaction and severity are shown as stored and are not interpreted. Other substance text is listed as written. No codes and no dates. An empty list is not a statement that there is no allergy. Allergy conflicts with drugs are not offered here. Names and words come from demo data, not a reviewed list.');
  return { sections: [
    { id: 'overview', title: 'Allergy profile', kind: 'table', cols: ['Case', 'Allergens named in text', 'Allergy records with other text', 'Records with a negated mention (left out)', 'Allergy records without text'], rows: overview },
    { id: 'allergens', title: 'Allergens named in text', kind: 'table', cols: ['Case', 'Allergen (demo dictionary)', 'Reaction (as stored)', 'Severity (as stored)', 'Records'], rows: named },
    { id: 'other', title: 'Other allergy text (not in the demo dictionary)', kind: 'table', cols: ['Case', 'Text (as stored)', 'Reaction (as stored)', 'Severity (as stored)', 'Records'], rows: other }
  ], notes };
}

// D3c3: allergy profile V2. Allergen codes from the derived `code` and `code_system` columns of the al view (row D3c1, so the analytic asks for them with
// `text: ['v2']`). A demo name is given only for a SNOMED CT code (or one with no system). `substance` is not read, and no date.
const SQL_AL2 = `SELECT patient_id, code, code_system, reaction, severity, COUNT(*)::int AS n, ${IDS()} FROM al GROUP BY patient_id, code, code_system, reaction, severity ORDER BY patient_id, code, code_system, reaction, severity LIMIT ${MAX_ROWS + 1}`;

async function allergyV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { codes: new Map(), no: 0 }])), listed = [];
  const rows = capRows((await ctx.query(SQL_AL2)).slice().sort((a, b) => cmpCase(a, b) || cmp(String(a.code ?? ''), String(b.code ?? '')) || cmp(String(a.code_system ?? ''), String(b.code_system ?? '')) || cmp(String(a.reaction ?? ''), String(b.reaction ?? '')) || cmp(String(a.severity ?? ''), String(b.severity ?? ''))), notes, 'allergy');
  for (const r of rows) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const sys = text(r.code_system), name = (!sys || sys === T.SYSTEMS.snomed ? NAMES.al.get(String(r.code)) : null) || null;
    t.codes.set(JSON.stringify([String(r.code), sys]), name !== null);
    listed.push(tag([r.patient_id, String(r.code), sys, name, text(r.reaction), text(r.severity), r.n], ['AllergyIntolerance', r.ids]));
  }
  for (const id of ids) { const t = st.get(id); if (t.no > 0) notes.push(`${id}: ${t.no} allergy record(s) have no code, so V2 cannot list them (V1 reads their text).`); }
  notes.unshift('V2 uses codes only: the first code of each allergy record, with its code system. Names come from the demo dictionary, not a reviewed list; a code it does not know shows an empty name. Reaction and severity are shown as stored and are not interpreted. No substance text is read and no dates. An empty list is not a statement that there is no allergy. Allergy conflicts with drugs are not offered here.');
  return { sections: [
    { id: 'overview', title: 'Allergy profile', kind: 'table', cols: ['Case', 'Coded allergens', 'Of which named in the demo dictionary', 'Allergy records without a code'], rows: ids.map(id => { const t = st.get(id); return [id, t.codes.size, [...t.codes.values()].filter(Boolean).length, t.no]; }) },
    { id: 'allergens', title: 'Coded allergens', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'Reaction (as stored)', 'Severity (as stored)', 'Records'], rows: listed }
  ], notes };
}

// D3c4: allergy profile V4. `recorded_date` (row D3c1) is TEXT shaped like YYYY-MM-DD, so it is never cast in SQL: rows are grouped by it and the as-of cut is made
// here. A value that is not a real calendar date counts as undated. Nothing is related to prescriptions (row D3b3).
const SQL_AL4 = `SELECT patient_id, code, code_system, recorded_date, reaction, severity, COUNT(*)::int AS n, ${IDS()} FROM al GROUP BY patient_id, code, code_system, recorded_date, reaction, severity ORDER BY patient_id, code, code_system, recorded_date, reaction, severity LIMIT ${MAX_ROWS + 1}`;
const realDate = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && addDays(v, 0) === v ? v : null);

async function allergyV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { codes: new Map(), no: 0, after: 0, undated: 0, late: new Set() }]));
  for (const r of capRows((await ctx.query(SQL_AL4)).slice().sort(cmpCase), notes, 'allergy')) {
    const t = st.get(r.patient_id); if (!t) continue;
    const d = realDate(r.recorded_date), after = d !== null && asOf !== null && d > asOf;
    if (after) t.after += r.n; else if (d === null) t.undated += r.n;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const sys = text(r.code_system), key = JSON.stringify([String(r.code), sys]);
    if (after) { t.late.add(key); continue; }
    const e = t.codes.get(key) || { code: String(r.code), sys, n: 0, und: 0, first: null, last: null, reactions: new Set(), severities: new Set() };
    e.ids = more(e.ids, r.ids);
    if (d === null) e.und += r.n;
    else { e.n += r.n; if (e.first === null || d < e.first) e.first = d; if (e.last === null || d > e.last) e.last = d; }
    if (text(r.reaction)) e.reactions.add(String(r.reaction));
    if (text(r.severity)) e.severities.add(String(r.severity));
    t.codes.set(key, e);
  }
  const overview = [], rows = [], joined = s => [...s].sort(cmp).join('; ') || null;
  for (const id of ids) {
    const t = st.get(id), list = [...t.codes.values()].sort((a, b) => (a.first === null) - (b.first === null) || cmp(a.first || '', b.first || '') || cmp(a.code, b.code) || cmp(a.sys || '', b.sys || ''));
    let order = 0, prev = null;
    for (const e of list) {
      const name = (!e.sys || e.sys === T.SYSTEMS.snomed ? NAMES.al.get(e.code) : null) || null, dated = e.first !== null;
      rows.push(tag([id, dated ? ++order : null, e.code, e.sys, name, e.first, e.last, e.n, e.und, joined(e.reactions), joined(e.severities), days(prev, e.first), days(e.first, asOf)], ['AllergyIntolerance', e.ids]));
      if (dated) prev = e.first;
    }
    overview.push([id, list.length, t.no, t.after, t.undated]);
    const gone = [...t.late].filter(k => !t.codes.has(k)).length;
    if (t.no > 0) notes.push(`${id}: ${t.no} allergy record(s) have no code, so V4 cannot list them (V1 reads their text).`);
    if (gone > 0) notes.push(`${id}: ${gone} coded allergen(s) have records only after ${asOf}, so they are left out.`);
    if (t.undated > 0) notes.push(`${id}: ${t.undated} allergy record(s) have no usable recorded date; they are counted but cannot be placed in time.`);
  }
  notes.unshift((asOf ? `V4 uses codes and recorded dates, cut at ${asOf}: records dated after it are left out and counted; an undated record is kept and counted apart.` : 'V4 uses codes and recorded dates. No as-of date was given, so no record is left out for being late; an undated record is kept and counted apart.')
    + ' Allergens are ordered by first recorded date (undated last); "Order" counts only dated ones. A recorded date is when the record was made, which may be later than when the allergy began. Reaction and severity are all values stored on the listed records, not interpreted. The relation to later prescriptions is not shown here (see Medication safety). An empty list is not a statement that there is no allergy. Names come from demo data, not a reviewed list.'
    + (asOf ? '' : ' Days to as-of need an as-of date.'));
  return { sections: [
    { id: 'overview', title: 'Allergy profile', kind: 'table', cols: ['Case', 'Coded allergens', 'Allergy records without a code', 'Records after as-of (left out)', 'Records without a usable date'], rows: overview },
    { id: 'chronology', title: 'Allergens by first recorded date', kind: 'table', cols: ['Case', 'Order', 'Code', 'System', 'Name (demo dictionary)', 'First recorded', 'Last recorded', 'Records (dated, on or before as-of)', 'Undated records', 'Reactions (as stored)', 'Severities (as stored)', 'Days since previous allergen', 'Days from first record to as-of'], rows: capRows(rows, notes, 'allergy') }
  ], notes };
}

// ---- G3b4: Allergy profile V3 and V5 = V2 and V4 plus allergens coded by APPROVED ENRICHMENT (separate layer, as problem-list) ----
// The source-coded tables are those of V2 and V4 (they read `al`, never `al_e`). An allergy record with NO source code and an approved, confirmed decision is
// listed in the `enriched` section. V3 reads no date. V5 shows the record's own recorded dates; as in V4 the date is text, never cast in SQL, and cut here.
const SQL_ALE3 = `SELECT patient_id, enrich_code AS code, enrich_system AS code_system, enrich_display AS display, COUNT(*)::int AS n, ${IDS()} FROM al_e WHERE enrich_code IS NOT NULL GROUP BY patient_id, enrich_code, enrich_system, enrich_display ORDER BY patient_id, enrich_code, enrich_system LIMIT ${MAX_ROWS + 1}`;
const SQL_ALE5 = `SELECT patient_id, enrich_code AS code, enrich_system AS code_system, enrich_display AS display, recorded_date, COUNT(*)::int AS n, ${IDS()} FROM al_e WHERE enrich_code IS NOT NULL GROUP BY patient_id, enrich_code, enrich_system, enrich_display, recorded_date ORDER BY patient_id, enrich_code, enrich_system, recorded_date LIMIT ${MAX_ROWS + 1}`;
const ENR_AL_WORDS = 'ENRICHED: a code from an approved, confirmed decision of the Code review box, given to an allergy record that has no code in the source. It is not source data and is kept apart from the source-coded table. An empty list is not a statement that there is no allergy.';

async function allergyV3(params, ctx) {
  const out = await allergyV2(params, ctx), ids = ctx.cases, notes = out.notes.slice(), cmpCase = caseOrder(ids), per = new Map(ids.map(id => [id, 0])), list = [];
  for (const r of capRows((await ctx.query(SQL_ALE3)).slice().sort(cmpCase), notes, 'enriched allergy')) { if (!per.has(r.patient_id) || !hasCode(r.code)) continue; per.set(r.patient_id, per.get(r.patient_id) + r.n); list.push(r); }
  list.sort((a, b) => cmpCase(a, b) || b.n - a.n || cmp(String(a.code), String(b.code)));
  for (const id of ids) if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} allergy record(s) without a source code were coded by approved enrichment; they are listed apart and are not in the source-coded counts.`);
  notes.unshift(`V3 is V2 (source codes, unchanged) plus a separate table of allergens coded by enrichment. ${ENR_AL_WORDS} No record dates are read. The name is the one on the decision.`);
  return { sections: [withExtra(out.sections[0], 'Allergy records coded by enrichment', per), ...out.sections.slice(1),
    { id: 'enriched', title: 'Allergens coded by enrichment (not in the source)', kind: 'table', cols: ['Case', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'Records', 'Source of the code'], rows: list.map(x => tagEnriched([x.patient_id, String(x.code), text(x.code_system), text(x.display), x.n, 'enriched'], ['AllergyIntolerance', x.ids])) }], notes };
}

async function allergyV5(params, ctx) {
  const out = await allergyV4(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), cmpCase = caseOrder(ids), by = new Map(ids.map(id => [id, new Map()]));
  for (const r of capRows((await ctx.query(SQL_ALE5)).slice().sort(cmpCase), notes, 'enriched allergy')) {
    const m = by.get(r.patient_id); if (!m || !hasCode(r.code)) continue;
    const key = JSON.stringify([String(r.code), text(r.code_system), text(r.display)]), d = realDate(r.recorded_date);
    const e = m.get(key) || { code: String(r.code), sys: text(r.code_system), display: text(r.display), n: 0, und: 0, first: null, last: null, ids: [] };
    m.set(key, e);
    if (d === null) { e.und += r.n; e.ids = more(e.ids, r.ids); }
    else if (asOf === null || d <= asOf) { e.n += r.n; e.ids = more(e.ids, r.ids); if (e.first === null || d < e.first) e.first = d; if (e.last === null || d > e.last) e.last = d; }
  }
  const per = new Map(), rows = [];
  for (const id of ids) {
    const all = [...by.get(id).values()], list = all.filter(e => e.n + e.und > 0).sort((a, b) => (a.first === null) - (b.first === null) || cmp(a.first || '', b.first || '') || cmp(a.code, b.code));
    per.set(id, list.length);
    for (const e of list) rows.push(tagEnriched([id, e.code, e.sys, e.display, e.first, e.last, e.n, e.und, 'enriched'], ['AllergyIntolerance', e.ids]));
    if (list.length > 0) notes.push(`${id}: ${list.length} allergen code(s) came from approved enrichment (records without a source code); they are listed apart.`);
    if (all.length > list.length) notes.push(`${id}: ${all.length - list.length} enriched allergen code(s) have records only after ${asOf}, so they are left out.`);
  }
  notes.unshift(`V5 is V4 (source codes, unchanged) plus a separate table of allergens coded by enrichment. ${ENR_AL_WORDS} The dates are the records' own recorded dates (cut at the as-of date as in V4); enrichment never adds a date, and a record without a usable date stays undated.`);
  return { sections: [withExtra(out.sections[0], 'Enriched allergen codes', per), ...out.sections.slice(1),
    { id: 'enriched', title: 'Allergens coded by enrichment (not in the source), by first recorded date', kind: 'table', cols: ['Case', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'First recorded', 'Last recorded', 'Records (dated, on or before as-of)', 'Undated records', 'Source of the code'], rows }], notes };
}
const allergyMid = (p, ctx) => (ctx.mode === 'v3' ? allergyV3 : allergyV2)(p, ctx);
const allergyDated = (p, ctx) => (ctx.mode === 'v5' ? allergyV5 : allergyV4)(p, ctx);

// D4a1: analytic 4 "Lab and vital trends", V2 only so far. Per test code, code system and unit: record counts and the lowest and highest stored number. Units are
// never converted or merged. No dates (so no "last" value: that is V4, row D4a2) and no abnormal flag (row D4a5). A demo name only for a LOINC code or one with no system.
const LAB_NAMES = nameMap('LABS', DEMO_NAMES.ob);
const SQL_OB2 = `SELECT patient_id, code, code_system, unit, COUNT(*)::int AS n, COUNT(value)::int AS n_num, MIN(value)::float8 AS lo, MAX(value)::float8 AS hi, ${IDS()} FROM ob GROUP BY patient_id, code, code_system, unit ORDER BY patient_id, code, code_system, unit LIMIT ${MAX_ROWS + 1}`;

// D4a5: the abnormal flag exactly as the SOURCE stored it (first interpretation code, view column abnormal_flag, text option). Never computed from a value, range or threshold;
// a record without a stored flag has none. Separate queries, so the V2 and V4 counts above keep their meaning.
const SQL_OB2F = `SELECT patient_id, code, code_system, unit, btrim(abnormal_flag) AS flag, COUNT(*)::int AS n FROM ob WHERE NULLIF(btrim(abnormal_flag), '') IS NOT NULL GROUP BY patient_id, code, code_system, unit, btrim(abnormal_flag) ORDER BY patient_id, code, code_system, unit, btrim(abnormal_flag) LIMIT ${MAX_ROWS + 1}`;
const SQL_OB4F = `SELECT patient_id, code, code_system, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, btrim(abnormal_flag) AS flag, COUNT(*)::int AS n FROM ob WHERE value IS NOT NULL AND effective_date IS NOT NULL AND NULLIF(btrim(abnormal_flag), '') IS NOT NULL GROUP BY patient_id, code, code_system, unit, effective_date::date, btrim(abnormal_flag) ORDER BY patient_id, code, code_system, unit, effective_date::date, btrim(abnormal_flag) LIMIT ${MAX_ROWS + 1}`;
// C5: the result with the lowest and the one with the highest stored number of each test (ties: the first record id), with the range and flag the SOURCE stored on it.
// No date is read (V2). A row can be both the lowest and the highest (one result).
const SQL_OB2R = `SELECT patient_id, code, code_system, unit, value::float8 AS v, rn_lo, rn_hi, ref_low::float8 AS ref_low, ref_high::float8 AS ref_high, ref_unit, btrim(abnormal_flag) AS flag FROM (SELECT patient_id, code, code_system, unit, value, ref_low, ref_high, ref_unit, abnormal_flag, ROW_NUMBER() OVER (PARTITION BY patient_id, code, code_system, unit ORDER BY value ASC, fhir_resource_id) AS rn_lo, ROW_NUMBER() OVER (PARTITION BY patient_id, code, code_system, unit ORDER BY value DESC, fhir_resource_id) AS rn_hi FROM ob WHERE value IS NOT NULL AND NULLIF(btrim(code), '') IS NOT NULL) x WHERE rn_lo = 1 OR rn_hi = 1 ORDER BY patient_id, code, code_system, unit, rn_lo LIMIT ${2 * MAX_ROWS + 2}`;
const flagKey = (id, c, sys, unit) => JSON.stringify([id, String(c), text(sys), text(unit)]);
const flagText = m => (m && m.size ? [...m.entries()].sort((a, b) => cmp(a[0], b[0])).map(([f, n]) => (n > 1 ? `${f} (x${n})` : f)).join('; ') : null);
const flagTotal = m => (m ? [...m.values()].reduce((a, n) => a + n, 0) : 0);

async function labsV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids), pat = await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { tests: 0, codes: new Set(), num: 0, nonNum: 0, no: 0 }])), listed = [], fl = new Map(), ext = new Map();
  for (const r of (await ctx.query(SQL_OB2R)).slice(0, 2 * MAX_ROWS + 2)) { if (!st.has(r.patient_id) || !hasCode(r.code)) continue; const k = flagKey(r.patient_id, r.code, r.code_system, r.unit), e = ext.get(k) || {}; if (Number(r.rn_lo) === 1) e.lo = r; if (Number(r.rn_hi) === 1) e.hi = r; ext.set(k, e); }
  for (const r of capRows((await ctx.query(SQL_OB2F)).slice().sort(cmpCase), notes, 'lab and vital flag')) { if (!st.has(r.patient_id) || !hasCode(r.code)) continue; const k = flagKey(r.patient_id, r.code, r.code_system, r.unit), m = fl.get(k) || new Map(); m.set(String(r.flag), (m.get(String(r.flag)) || 0) + r.n); fl.set(k, m); }
  const rows = capRows((await ctx.query(SQL_OB2)).slice().sort((a, b) => cmpCase(a, b) || cmp(String(a.code ?? ''), String(b.code ?? '')) || cmp(String(a.code_system ?? ''), String(b.code_system ?? '')) || cmp(String(a.unit ?? ''), String(b.unit ?? ''))), notes, 'lab and vital');
  for (const r of rows) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const sys = text(r.code_system), name = (!sys || sys === T.SYSTEMS.loinc ? LAB_NAMES.get(String(r.code)) : null) || null;
    t.tests++; t.codes.add(JSON.stringify([String(r.code), sys])); t.num += r.n_num; t.nonNum += r.n - r.n_num;
    const e = ext.get(flagKey(r.patient_id, r.code, r.code_system, r.unit)) || {}, who = { sex: pat.get(r.patient_id) ? pat.get(r.patient_id).gender : null, ageYears: null };   // V2 has no dates, so the age is not known
    const judged = x => { if (!x) return { range: null, flag: 'not judged: no number' }; const range = rangeFor({ code: r.code, unit: text(r.unit) || '', ref_low: x.ref_low, ref_high: x.ref_high, ref_unit: x.ref_unit, flag: x.flag }, who, ctx); return { range, flag: judgeText(x.v, range, text(r.unit)) }; };
    const lo = judged(e.lo), hi = judged(e.hi), both = [lo.range, hi.range].filter(Boolean);
    listed.push(tag([r.patient_id, String(r.code), sys, name, text(r.unit), r.n, r.n_num, r.n_num > 0 ? Number(r.lo) : null, r.n_num > 0 ? Number(r.hi) : null, flagTotal(fl.get(flagKey(r.patient_id, r.code, r.code_system, r.unit))), flagText(fl.get(flagKey(r.patient_id, r.code, r.code_system, r.unit))), ...rangeCols(both, [lo.flag, hi.flag])], ['Observation', r.ids]));
  }
  for (const id of ids) {
    const t = st.get(id);
    if (t.no > 0) notes.push(`${id}: ${t.no} lab or vital record(s) have no code, so V2 cannot list them.`);
    if (t.nonNum > 0) notes.push(`${id}: ${t.nonNum} coded record(s) have no stored number; they are counted but are not part of the lowest or highest value.`);
  }
  notes.unshift('V2 uses codes only: no record dates and no text, so there is no "last" value and no trend. Each row is one test code, code system and unit; units are shown as stored and never converted or combined. Only the single value of a record is read (values held in components are not). The lowest and the highest value of each test are judged against a reference range (columns "Flag (lowest)" and "Flag (highest)"). V2 has no record dates, so the age is not known: only a range for everyone, or for one sex when the case\'s sex is known, can apply; a range limited to an age band is not used. ' + RANGE_NOTE_ORDER + ' No goal is applied. Names come from the demo dictionary; a code it does not know shows an empty name. The "flags as stored" columns show only a flag the source itself stored; none is worked out there, and a record without a stored flag has none.');
  return { sections: [
    { id: 'overview', title: 'Lab and vital trends', kind: 'table', cols: ['Case', 'Test code and unit rows', 'Distinct test codes', 'Coded records with a number', 'Coded records without a number', 'Records without a code'], rows: ids.map(id => { const t = st.get(id); return [id, t.tests, t.codes.size, t.num, t.nonNum, t.no]; }) },
    { id: 'tests', title: 'Tests by code and unit', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'Unit (as stored)', 'Records', 'Numeric values', 'Lowest', 'Highest', 'Records with a source flag', 'Flags as stored (records)', 'Ref low', 'Ref high', 'Applies to', 'Range source', 'Flag (lowest)', 'Flag (highest)'], rows: listed }
  ], notes };
}

// D4a2: Lab and vital trends V4. Per case, test code, code system and unit: the numeric values with a real record date on or before the as-of date, one value per day
// (the mean when a day has several), first and last day, change, and least-squares slope per year. Records after as-of, without a date, without a number or without a code
// are counted, never used. Units are never converted. No reference range, goal or abnormal flag (D4a5, D4b). The as-of cut and all arithmetic are done in JS.
const SQL_OB4 = `SELECT patient_id, code, code_system, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, ${IDS()} FROM ob GROUP BY patient_id, code, code_system, unit, effective_date::date, value ORDER BY patient_id, code, code_system, unit, effective_date::date, value LIMIT ${MAX_ROWS + 1}`;
// C6/C7: the records of the LAST day of each test (the latest real record date on or before the as-of date, numeric values only: the same day V4 calls \"last\"), with the range and flag the SOURCE
// stored on each record and the patient's age in whole years ON THAT DAY, worked out inside the query (AGE_AT): the birth date is used there and never selected. One row per distinct
// value on that day. Values bind from $2 (the as-of date, null = none); `codes` is a fixed SQL condition written in this file; `all` returns every distinct dated numeric result
// instead of only the last day (what-changed picks its two days in JS, so the since date is never sent to the database).
// The patient view is read through one row per patient so a patient in two batches is not counted twice.
const lastDaySql = ({ all = false, codes = null } = {}) => `SELECT ${all ? 'DISTINCT ' : ''}x.patient_id, x.code, x.code_system, x.unit, x.d, x.v, x.ref_low, x.ref_high, x.ref_unit, x.flag, ${AGE_AT('x.dd')} AS age_years FROM (SELECT o.patient_id, o.code, o.code_system, o.unit, o.effective_date::date AS dd, to_char(o.effective_date::date, 'YYYY-MM-DD') AS d, o.value::float8 AS v, o.ref_low::float8 AS ref_low, o.ref_high::float8 AS ref_high, o.ref_unit, btrim(o.abnormal_flag) AS flag, ${all ? '1' : 'DENSE_RANK() OVER (PARTITION BY o.patient_id, o.code, o.code_system, o.unit ORDER BY o.effective_date::date DESC)'} AS rk FROM ob o WHERE o.value IS NOT NULL AND o.effective_date IS NOT NULL AND NULLIF(btrim(o.code), '') IS NOT NULL${codes ? ` AND o.${codes}` : ''} AND ($2::date IS NULL OR o.effective_date::date <= $2::date)${''}) x LEFT JOIN (SELECT DISTINCT ON (patient_id) patient_id, birth_date FROM p ORDER BY patient_id, fhir_resource_id) p ON p.patient_id = x.patient_id WHERE x.rk = 1 ORDER BY x.patient_id, x.code, x.code_system, x.unit, x.d, x.v LIMIT ${2 * MAX_ROWS + 2}`;
const SQL_OB4R = lastDaySql();
// Judge the records of one test's last day, each on its own value against the range that fits the sex and the age on that day. -> { ranges, flag, out }
// flag: the distinct flags joined with \" / \"; out: 'Yes' when any is Low, High or Abnormal, 'No' when all are Normal, null when it could not be judged.
function judgeDay(recs, code, unit, sex, ctx) {
  if (!recs || !recs.length) return { ranges: [], flag: 'not judged: no number', out: null };
  const items = recs.map(r => {
    const range = rangeFor({ code, unit: unit || '', ref_low: r.ref_low, ref_high: r.ref_high, ref_unit: r.ref_unit, flag: r.flag }, { sex, ageYears: r.age_years === null || r.age_years === undefined ? null : Number(r.age_years) }, ctx);
    return { range, flag: judgeText(r.v, range, unit) };
  });
  return { ranges: items.map(x => x.range), flag: joinDistinct([...new Set(items.map(x => x.flag))]), out: items.some(x => /^(Low|High|Abnormal)/.test(x.flag)) ? 'Yes' : items.every(x => x.flag === 'Normal') ? 'No' : null };
}
const byTest = rows => { const m = new Map(); for (const r of rows) { if (!hasCode(r.code)) continue; const k = flagKey(r.patient_id, r.code, r.code_system, r.unit), a = m.get(k) || []; a.push(r); m.set(k, a); } return m; };
const round4 = x => Math.round(x * 1e4) / 1e4;
function slopePerYear(pts) {                                      // pts: [{ day (number of days from the first day), v }], at least two different days
  const n = pts.length, mx = pts.reduce((a, p) => a + p.day, 0) / n, my = pts.reduce((a, p) => a + p.v, 0) / n;
  let sxy = 0, sxx = 0; for (const p of pts) { sxy += (p.day - mx) * (p.v - my); sxx += (p.day - mx) ** 2; }
  return sxx > 0 ? round4(sxy / sxx * 365.25) + 0 : null;       // + 0 turns -0 into 0
}

async function labsV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids), pat = await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { tests: new Map(), no: 0, after: 0, undated: 0, nonNum: 0, used: 0, gone: 0 }]));
  for (const r of capRows((await ctx.query(SQL_OB4)).slice().sort(cmpCase), notes, 'lab and vital record')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const sys = text(r.code_system), unit = text(r.unit), key = JSON.stringify([String(r.code), sys, unit]), d = realDate(r.d);
    const e = t.tests.get(key) || { code: String(r.code), sys, unit, days: new Map(), after: 0, undated: 0, nonNum: 0 };
    t.tests.set(key, e);
    if (d !== null && asOf !== null && d > asOf) { e.after += r.n; t.after += r.n; }
    else if (d === null) { e.undated += r.n; t.undated += r.n; e.other = more(e.other, r.ids); }
    else if (r.v === null || r.v === undefined || !Number.isFinite(Number(r.v))) { e.nonNum += r.n; t.nonNum += r.n; e.other = more(e.other, r.ids); }
    else { const x = e.days.get(d) || { sum: 0, n: 0, vals: new Set() }; x.ids = more(x.ids, r.ids); x.sum += Number(r.v) * r.n; x.n += r.n; x.vals.add(Number(r.v)); e.days.set(d, x); t.used += r.n; }
  }
  const fm = new Map();
  for (const r of capRows((await ctx.query(SQL_OB4F)).slice().sort(cmpCase), notes, 'lab and vital flag')) {
    const d = realDate(r.d); if (!st.has(r.patient_id) || !hasCode(r.code) || d === null || (asOf !== null && d > asOf)) continue;
    const k = flagKey(r.patient_id, r.code, r.code_system, r.unit), m = fm.get(k) || new Map(), dm = m.get(d) || new Map(); dm.set(String(r.flag), (dm.get(String(r.flag)) || 0) + r.n); m.set(d, dm); fm.set(k, m);
  }
  const lastRows = new Map();                                      // C6: the records of each test's last day, with the age on that day
  for (const r of (await ctx.query(SQL_OB4R, [asOf])).slice(0, 2 * MAX_ROWS + 2)) {
    if (!st.has(r.patient_id) || !hasCode(r.code)) continue;
    const k = flagKey(r.patient_id, r.code, r.code_system, r.unit), a = lastRows.get(k) || []; a.push(r); lastRows.set(k, a);
  }
  const lastRange = (id, e, l) => {
    const recs = l ? (lastRows.get(flagKey(id, e.code, e.sys, e.unit)) || []).filter(r => r.d === l.d) : [];
    if (!recs.length && !l) return [null, null, null, null, 'not judged: no dated number', null];
    const j = judgeDay(recs, e.code, e.unit, pat.get(id) ? pat.get(id).gender : null, ctx);
    return [...rangeCols(j.ranges, [j.flag]), j.out];
  };
  const overview = [], tests = [], series = [];
  for (const id of ids) {
    const t = st.get(id); let withTrend = 0;
    const list = [...t.tests.values()].sort((a, b) => cmp(a.code, b.code) || cmp(a.sys || '', b.sys || '') || cmp(a.unit || '', b.unit || ''));
    for (const e of list) {
      if (e.days.size === 0 && e.undated === 0 && e.nonNum === 0) { t.gone++; continue; }
      const sys = e.sys, name = (!sys || sys === T.SYSTEMS.loinc ? LAB_NAMES.get(e.code) : null) || null;
      const ds = [...e.days.keys()].sort(), pts = ds.map(d => ({ d, day: days(ds[0], d), v: round4(e.days.get(d).sum / e.days.get(d).n), n: e.days.get(d).n, ids: e.days.get(d).ids, many: e.days.get(d).vals.size > 1 }));
      const f = pts[0] || null, l = pts[pts.length - 1] || null, trend = pts.length >= 2;
      const fk = fm.get(flagKey(id, e.code, e.sys, e.unit)), flagged = fk ? [...fk.entries()].filter(([d]) => e.days.has(d)).reduce((a, [, dm]) => a + flagTotal(dm), 0) : 0, lastFlag = l && fk && fk.get(l.d) ? flagText(fk.get(l.d)) : null;
      if (trend) withTrend++;
      tests.push(tag([id, e.code, sys, name, e.unit, pts.reduce((a, p) => a + p.n, 0), pts.length, f ? f.d : null, f ? f.v : null, l ? l.d : null, l ? l.v : null,
        trend ? round4(l.v - f.v) + 0 : null, trend ? l.day : null, trend ? slopePerYear(pts) : null, pts.filter(p => p.many).length, e.nonNum, e.undated, e.after, flagged, lastFlag, ...lastRange(id, e, l)], ['Observation', pts.length ? pts.slice().reverse().flatMap(p => p.ids || []) : e.other]));
      for (const p of pts) series.push(tag([id, e.code, sys, e.unit, p.d, p.v, p.n], ['Observation', p.ids]));
    }
    overview.push([id, list.length - t.gone, withTrend, t.used, t.after, t.undated, t.nonNum, t.no]);
    if (t.gone > 0) notes.push(`${id}: ${t.gone} test code(s) have records only after ${asOf}, so they are left out.`);
    if (t.no > 0) notes.push(`${id}: ${t.no} lab or vital record(s) have no code, so V4 cannot list them.`);
  }
  notes.unshift((asOf ? `V4 uses codes, numbers and record dates, cut at ${asOf}: records dated after it are left out and counted.` : 'V4 uses codes, numbers and record dates. No as-of date was given, so no record is left out for being late.')
    + ' Records without a usable date or without a stored number are counted but not used. Each row is one test code, code system and unit; units are shown as stored and never converted or combined. A day with several values is shown as their mean (the count of such days is listed). A trend needs numeric values on at least two different days. Change is last minus first day value; slope is a least-squares line over the day values, per year. The trend, change and slope describe the stored numbers only; no goal is applied and no judgement of control is made. The records of the last day are judged against a reference range (columns "Flag (last day)" and "Last value outside range"), using the case\'s sex and its age in whole years on that day (a birth date is never shown). A day with several different values is judged value by value and the flags are joined with " / ". "Last value outside range" is Yes when any of them is Low, High or Abnormal, No when all are Normal, and empty when it could not be judged. ' + RANGE_NOTE_ORDER + ' Only the single value of a record is read (values held in components are not). Names come from the demo dictionary; a code it does not know shows an empty name. The columns "Records used with a source flag" and "Flag on the last day (as stored)" show only a flag the source itself stored; none is worked out there, and a record without a stored flag has none.');
  return { sections: [
    { id: 'overview', title: 'Lab and vital trends', kind: 'table', cols: ['Case', 'Test code and unit rows', 'Rows with a trend (2 or more days)', 'Numeric records used', 'Records after as-of (left out)', 'Records without a usable date', 'Dated records without a number', 'Records without a code'], rows: overview },
    { id: 'tests', title: 'Trend by test code and unit', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'Unit (as stored)', 'Numeric records used', 'Days with a value', 'First day', 'First value', 'Last day', 'Last value', 'Change (last minus first)', 'Days first to last', 'Slope per year', 'Days with several values', 'Dated records without a number', 'Records without a usable date', 'Records after as-of (left out)', 'Records used with a source flag', 'Flag on the last day (as stored)', 'Ref low', 'Ref high', 'Applies to', 'Range source', 'Flag (last day)', 'Last value outside range'], rows: tests },
    { id: 'series', title: 'Values by day', kind: 'table', cols: ['Case', 'Code', 'System', 'Unit (as stored)', 'Day', 'Value (mean of the day)', 'Records that day'], rows: series }
  ], notes };
}

// D4a4: Lab and vital trends V1 (text only). Test names (observation display, else the narrative cut to 120 characters) are searched for the demo dictionary words of each
// test, with the simple negation check used elsewhere. A number counts only when it is written straight after the test word (an optional unit as written); it is shown
// as written, never converted. No code, no date (so no order in time or trend), no reference range and no abnormal flag (D4a5) are read.
const LAB_RE = wordRes(Object.values(T.LABS));
const WRITTEN_VALUE = /^[\s:=-]*(?:(?:is|was|of|at|=)\s+)*(\d{1,4}(?:\.\d{1,3})?)(?![\d/-]|\.\d)(?!\s*(?:days?|weeks?|months?|years?|hours?|times)\b)(?:\s*(%|mg\/dl|mmol\/l|mmhg|mm\[hg\]|kg\/m2|kg|bpm|\/min|ml\/min))?/;
function labMentions(label) {                                     // [{ c, neg, vals }]: vals are the numbers written right after a non-negated mention, as written
  const s = String(label).toLowerCase(), out = [];
  for (const { c, re } of LAB_RE) {
    re.lastIndex = 0; let m, pos = false, neg = false; const vals = [];
    while ((m = re.exec(s))) {
      if (NEG_BEFORE.test(s.slice(0, m.index).split(/\bbut\b|\bhowever\b|\balthough\b|\bexcept\b/).pop())) neg = true;
      else { pos = true; const w = WRITTEN_VALUE.exec(s.slice(m.index + m[0].length)); if (w) vals.push(w[2] ? `${w[1]} ${w[2]}` : w[1]); }
    }
    if (pos || neg) out.push({ c, neg: !pos, vals });
  }
  return out;
}

async function labsV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { tests: new Map(), named: 0, neg: 0, no: 0, other: 0, written: 0 }])), other = [];
  for (const r of capRows((await ctx.query(SQL1.ob)).slice().sort(cmpCase), notes, 'lab and vital')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!text(r.label)) { t.no += r.n; continue; }
    const ms = labMentions(r.label);
    if (!ms.length) { t.other += r.n; other.push(tag([r.patient_id, String(r.label), r.source === 'name' ? 'name' : 'narrative', r.n], ['Observation', r.ids])); continue; }
    if (ms.every(m => m.neg)) { t.neg += r.n; continue; }
    t.named += r.n;
    for (const m of ms) {
      if (m.neg) continue;
      const e = t.tests.get(m.c.display) || { c: m.c, n: 0, vals: new Map() }; e.n += r.n; e.ids = more(e.ids, r.ids); t.tests.set(m.c.display, e);
      for (const v of m.vals) { e.vals.set(v, (e.vals.get(v) || 0) + r.n); t.written += r.n; }
    }
  }
  const tests = [];
  for (const id of ids) {
    const t = st.get(id);
    for (const e of [...t.tests.values()].sort((a, b) => b.n - a.n || cmp(a.c.display, b.c.display))) {
      const vs = [...e.vals.entries()].sort((a, b) => cmp(a[0], b[0])), shown = vs.slice(0, 10).map(([v, n]) => (n > 1 ? `${v} (x${n})` : v)).join('; ') + (vs.length > 10 ? '; ...' : '');
      tests.push(tag([id, e.c.display, e.n, vs.reduce((a, [, n]) => a + n, 0), vs.length ? shown : null], ['Observation', e.ids]));
    }
    if (t.neg > 0) notes.push(`${id}: ${t.neg} lab or vital record(s) mention a test only after a negation word (such as "no" or "without"), so they are left out.`);
    if (t.no > 0) notes.push(`${id}: ${t.no} lab or vital record(s) have no text, so V1 cannot read them (V2 reads their codes).`);
  }
  other.sort((a, b) => cmpCase({ patient_id: a[0] }, { patient_id: b[0] }) || b[3] - a[3] || cmp(a[1], b[1]));
  notes.unshift('V1 reads text only: test names and narrative (cut to 120 characters) are searched for the demo dictionary words of each test, with a simple check for a negation word just before the match. A number is taken only when it is written straight after the test word (a unit is kept only if written); it is shown as written, never converted. V1 reads text only: there is no test code, no unit as stored, no record date and no stored range or flag, so NO reference range is applied and no result is marked Low, High or Normal here (V2 and V4 do that, from codes and units). There is also no order in time, no "last" value and no trend. Other text is listed as written. Words come from demo data, not a reviewed list.');
  return { sections: [
    { id: 'overview', title: 'Lab and vital trends', kind: 'table', cols: ['Case', 'Tests named in text', 'Records naming a test', 'Numbers written in text', 'Records with other text', 'Records with a negated mention (left out)', 'Records without text'], rows: ids.map(id => { const t = st.get(id); return [id, t.tests.size, t.named, t.written, t.other, t.neg, t.no]; }) },
    { id: 'tests', title: 'Tests named in text', kind: 'table', cols: ['Case', 'Test (demo dictionary)', 'Records', 'Numbers written in text', 'Written numbers (as written, no time order)'], rows: tests },
    { id: 'other', title: 'Other lab text (not in the demo dictionary)', kind: 'table', cols: ['Case', 'Text', 'Read from', 'Records'], rows: other }
  ], notes };
}

// ---- G3b3: Lab and vital trends V3 and V5 = V2 and V4 plus observations coded by APPROVED ENRICHMENT (separate layer, as problem-list) ----
// The source-coded tables are those of V2 and V4 (they read `ob`, never `ob_e`). An observation with NO source code and an approved, confirmed decision is listed
// in the `enriched` section by code and name only: no value, unit, flag or trend is read or invented for it. V3 reads no date; V5 shows the record's own
// observation dates (cut at the as-of date).
const SQL_OBE3 = `SELECT patient_id, enrich_code AS code, enrich_system AS code_system, enrich_display AS display, COUNT(*)::int AS n, ${IDS()} FROM ob_e WHERE enrich_code IS NOT NULL GROUP BY patient_id, enrich_code, enrich_system, enrich_display ORDER BY patient_id, enrich_code, enrich_system LIMIT ${MAX_ROWS + 1}`;
const SQL_OBE5 = datedSql('enrich_code AS code, enrich_system AS code_system, enrich_display AS display', 'ob_e WHERE enrich_code IS NOT NULL', 'enrich_code, enrich_system, enrich_display', 'effective_date');
const ENR_OB_WORDS = 'ENRICHED: a code from an approved, confirmed decision of the Code review box, given to a lab or vital record that has no code in the source. It is not source data and is kept apart from the source-coded tables. Only the code and name are listed: no value, unit or flag.';

async function labsV3(params, ctx) {
  const out = await labsV2(params, ctx), ids = ctx.cases, notes = out.notes.slice(), cmpCase = caseOrder(ids), per = new Map(ids.map(id => [id, 0])), list = [];
  for (const r of capRows((await ctx.query(SQL_OBE3)).slice().sort(cmpCase), notes, 'enriched lab and vital')) { if (!per.has(r.patient_id) || !hasCode(r.code)) continue; per.set(r.patient_id, per.get(r.patient_id) + r.n); list.push(r); }
  list.sort((a, b) => cmpCase(a, b) || b.n - a.n || cmp(String(a.code), String(b.code)));
  for (const id of ids) if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} lab or vital record(s) without a source code were coded by approved enrichment; they are listed apart and are not in the source-coded counts.`);
  notes.unshift(`V3 is V2 (source codes, unchanged) plus a separate table of lab and vital tests coded by enrichment. ${ENR_OB_WORDS} No record dates are read, so there is no order in time. The name is the one on the decision.`);
  return { sections: [withExtra(out.sections[0], 'Records coded by enrichment', per), ...out.sections.slice(1),
    { id: 'enriched', title: 'Tests coded by enrichment (not in the source)', kind: 'table', cols: ['Case', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'Records', 'Source of the code'], rows: list.map(x => tagEnriched([x.patient_id, String(x.code), text(x.code_system), text(x.display), x.n, 'enriched'], ['Observation', x.ids])) }], notes };
}

async function labsV5(params, ctx) {
  const out = await labsV4(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), cmpCase = caseOrder(ids), per = new Map(ids.map(id => [id, 0])), list = [];
  const gone = new Map(ids.map(id => [id, 0]));
  for (const r of capRows((await ctx.query(SQL_OBE5, [asOf])).slice().sort(cmpCase), notes, 'enriched lab and vital')) {
    if (!per.has(r.patient_id) || !hasCode(r.code)) continue;
    if (r.n_asof + r.n_undated === 0) { gone.set(r.patient_id, gone.get(r.patient_id) + 1); continue; }
    per.set(r.patient_id, per.get(r.patient_id) + 1); list.push(r);
  }
  list.sort((a, b) => cmpCase(a, b) || (a.first_date === null) - (b.first_date === null) || cmp(a.first_date || '', b.first_date || '') || cmp(String(a.code), String(b.code)));
  for (const id of ids) {
    if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} test code(s) came from approved enrichment (records without a source code); they are listed apart.`);
    if (gone.get(id) > 0) notes.push(`${id}: ${gone.get(id)} enriched test code(s) have records only after ${asOf}, so they are left out.`);
  }
  notes.unshift(`V5 is V4 (source codes, unchanged) plus a separate table of lab and vital tests coded by enrichment. ${ENR_OB_WORDS} The dates are the records' own observation dates (cut at the as-of date as in V4); enrichment never adds a date, and an undated record stays undated. No trend is worked out for enriched tests.`);
  return { sections: [withExtra(out.sections[0], 'Enriched test codes', per), ...out.sections.slice(1),
    { id: 'enriched', title: 'Tests coded by enrichment (not in the source), by first observation date', kind: 'table', cols: ['Case', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'First observed', 'Last observed', 'Records (on or before as-of)', 'Undated records', 'Source of the code'], rows: list.map(x => tagEnriched([x.patient_id, String(x.code), text(x.code_system), text(x.display), x.first_date || null, x.last_date || null, x.n_asof, x.n_undated, 'enriched'], ['Observation', x.ids])) }], notes };
}
const labsMid = (p, ctx) => (ctx.mode === 'v3' ? labsV3 : labsV2)(p, ctx);
const labsDated = (p, ctx) => (ctx.mode === 'v5' ? labsV5 : labsV4)(p, ctx);

// ---- Analytic 5: Chronic disease control (D4b) ----
// Measures come from the demo dictionary (CONTROL_MEASURES: a condition, a lab, a goal and a "poor" limit). Per CD-8 the goals are DEMO content and are OFF by default:
// without `params.demoThresholds: true` no value is compared with any goal and no control status is given. A value is read only when its unit is the dictionary unit
// (never converted); other units are counted. V1 text, V2 codes without dates, V4 codes with dates (last value, months since last test, days meeting the goal).
const MEASURES = Object.entries(T.CONTROL_MEASURES).filter(([, m]) => T.CONDITIONS[m.condition] && T.LABS[m.lab] && /^[0-9-]+$/.test(T.LABS[m.lab].code)).map(([key, m]) => ({ key, label: m.label, cond: T.CONDITIONS[m.condition], lab: T.LABS[m.lab], goal: m.goalBelow, poor: m.poorAtOrAbove }));
const CTL_IN = `code IN (${[...new Set(MEASURES.map(m => m.lab.code))].map(c => `'${c}'`).join(', ')})`;      // dictionary constants only (digits and hyphen, checked above)
const CTL_GRP = 'patient_id, code, code_system, unit';
const SQL_CTL2 = `SELECT ${CTL_GRP}, value::float8 AS v, COUNT(*)::int AS n, ${IDS()} FROM ob WHERE value IS NOT NULL AND ${CTL_IN} GROUP BY ${CTL_GRP}, value ORDER BY ${CTL_GRP}, value LIMIT ${MAX_ROWS + 1}`;
const SQL_CTL4R = lastDaySql({ codes: CTL_IN });                    // C7: the last day's records of the control measures, with range, flag and age on that day
const SQL_CTL4 = `SELECT ${CTL_GRP}, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, ${IDS()} FROM ob WHERE value IS NOT NULL AND ${CTL_IN} GROUP BY ${CTL_GRP}, effective_date::date, value ORDER BY ${CTL_GRP}, effective_date::date, value LIMIT ${MAX_ROWS + 1}`;
const COND_RE = wordRes(MEASURES.map(m => ({ key: m.key, display: m.cond.display, terms: Array.isArray(m.cond.terms) ? m.cond.terms : [] })));
const ck = (id, key) => id + '\u0000' + key;
function thrOf(params) {
  const v = params && params.demoThresholds; if (v === undefined || v === null || v === false) return false; if (v === true) return true;
  throw new EngineError(400, 'BAD_REQUEST', 'demoThresholds must be true or false (or left out).');
}
const band = (v, m) => (v >= m.poor ? 'poor' : v >= m.goal ? 'goal not met' : 'goal met');
const normU = u => String(u ?? '').toLowerCase().replace(/[^a-z0-9/%]/g, '');
const unitIs = (u, m) => text(u) !== null && normU(u) === normU(m.lab.unit);
const loincOk = sys => !text(sys) || sys === T.SYSTEMS.loinc;
const labOf = (r, m) => hasCode(r.code) && String(r.code).trim() === m.lab.code && loincOk(r.code_system);
const condOf = (r, m) => hasCode(r.code) && String(r.code).trim() === m.cond.code && (!text(r.code_system) || r.code_system === T.SYSTEMS.snomed);
const bands = () => ({ 'goal met': 0, 'goal not met': 0, poor: 0 });
const thrCols = on => (on ? ['Goal met (records)', 'Goal not met (records)', 'Poor (records)'] : []);
const thrVals = (on, b) => (on ? [b['goal met'], b['goal not met'], b.poor] : []);
const stateOf = (c, r) => (c && r ? 'condition and result' : c ? 'condition, no result' : r ? 'result, no condition' : null);
const CTL_NOTE = ' Measures, goals and wording are a very short demo list (CD-8), not a clinician-reviewed quality measure; a condition or test outside it is not read, which says nothing about control. Only the single value of a record is read, and only in the dictionary unit (other units are counted, never converted). Control is never judged from one number alone.';
function thrNote(on) {
  return on ? ` DEMO thresholds are ON (you asked for them): ${MEASURES.map(m => `${m.label.replace(/^[^:]*: /, '')} (goal met below ${m.goal}, poor at or above ${m.poor})`).join('; ')}. They are demo values, not reviewed.`
    : ' Demo thresholds are OFF (CD-8): no value is compared with a goal and no control status is given. To switch the demo goals on, run with the demo thresholds setting on.';
}
const overviewOf = (ids, tally, extra) => ids.map(id => { const t = tally.get(id); return [id, t.both, t.condOnly, t.resOnly, ...extra(id)]; });
const newTally = ids => new Map(ids.map(id => [id, { both: 0, condOnly: 0, resOnly: 0, other: 0, after: 0, undated: 0 }]));
const tallyState = (t, s) => { if (s === 'condition and result') t.both++; else if (s === 'condition, no result') t.condOnly++; else t.resOnly++; };

async function controlV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids), on = thrOf(params), tally = newTally(ids), dx = new Map(), dxi = new Map(), res = new Map(); await patients(ctx, notes);
  for (const r of capRows((await ctx.query(SQL.dx)).slice().sort(cmpCase), notes, 'problem')) { if (!tally.has(r.patient_id)) continue; for (const m of MEASURES) if (condOf(r, m)) { dx.set(ck(r.patient_id, m.key), (dx.get(ck(r.patient_id, m.key)) || 0) + r.n); dxi.set(ck(r.patient_id, m.key), more(dxi.get(ck(r.patient_id, m.key)), r.ids)); } }
  for (const r of capRows((await ctx.query(SQL_CTL2)).slice().sort(cmpCase), notes, 'lab and vital')) {
    if (!tally.has(r.patient_id)) continue;
    for (const m of MEASURES) {
      if (!labOf(r, m)) continue;
      const e = res.get(ck(r.patient_id, m.key)) || { n: 0, other: 0, lo: null, hi: null, b: bands() }; res.set(ck(r.patient_id, m.key), e); e.ids = more(e.ids, r.ids);
      if (!unitIs(r.unit, m)) { e.other += r.n; continue; }
      const v = Number(r.v); e.n += r.n; e.lo = e.lo === null || v < e.lo ? v : e.lo; e.hi = e.hi === null || v > e.hi ? v : e.hi; e.b[band(v, m)] += r.n;
    }
  }
  const rows = [];
  for (const id of ids) for (const m of MEASURES) {
    const c = dx.get(ck(id, m.key)) || 0, e = res.get(ck(id, m.key)) || { n: 0, other: 0, lo: null, hi: null, b: bands() }, t = tally.get(id); t.other += e.other;
    const s = stateOf(c > 0, e.n > 0); if (!s) continue; tallyState(t, s);
    rows.push(tag([id, m.label, c, e.n, e.lo, e.hi, ...thrVals(on, e.b), e.other, s], ['Condition', dxi.get(ck(id, m.key))], ['Observation', e.ids]));
  }
  for (const id of ids) if (tally.get(id).other > 0) notes.push(`${id}: ${tally.get(id).other} result record(s) are in another unit or have none, so they are counted but not read.`);
  notes.unshift('V2 uses codes only: no record dates and no text, so there is no "last" result, no trend and no months since the last test; each row shows how many coded results exist and their lowest and highest.' + CTL_NOTE + thrNote(on));
  return { sections: [
    { id: 'overview', title: 'Chronic disease control', kind: 'table', cols: ['Case', 'Measures with condition and result', 'Measures with condition, no result', 'Measures with result, no condition', 'Result records in another unit or none (not read)'], rows: overviewOf(ids, tally, id => [tally.get(id).other]) },
    { id: 'measures', title: 'Control measures (demo list)', kind: 'table', cols: ['Case', 'Measure', 'Condition records (coded)', 'Result records (numeric, dictionary unit)', 'Lowest', 'Highest', ...thrCols(on), 'Result records in another unit or none (not read)', 'State'], rows }
  ], notes };
}

async function controlV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids), on = thrOf(params), tally = newTally(ids), dx = new Map(), res = new Map(), pat = await patients(ctx, notes);
  for (const r of capRows((await ctx.query(SQL4N.dx, [asOf])).slice().sort(cmpCase), notes, 'problem')) {
    if (!tally.has(r.patient_id)) continue;
    for (const m of MEASURES) if (condOf(r, m)) { const e = dx.get(ck(r.patient_id, m.key)) || { n: 0, undated: 0, first: null }; e.ids = more(e.ids, r.ids); e.n += r.n_asof; e.undated += r.n_undated; if (r.first_date && (e.first === null || r.first_date < e.first)) e.first = r.first_date; dx.set(ck(r.patient_id, m.key), e); }
  }
  for (const r of capRows((await ctx.query(SQL_CTL4)).slice().sort(cmpCase), notes, 'lab and vital')) {
    const t = tally.get(r.patient_id); if (!t) continue;
    for (const m of MEASURES) {
      if (!labOf(r, m)) continue;
      const e = res.get(ck(r.patient_id, m.key)) || { days: new Map(), after: 0, undated: 0, other: 0 }; res.set(ck(r.patient_id, m.key), e); e.ids = more(e.ids, r.ids);
      const d = realDate(r.d);
      if (!unitIs(r.unit, m)) e.other += r.n;
      else if (d === null) e.undated += r.n;
      else if (asOf !== null && d > asOf) e.after += r.n;
      else { const x = e.days.get(d) || { sum: 0, n: 0 }; x.sum += Number(r.v) * r.n; x.n += r.n; e.days.set(d, x); }
    }
  }
  const lastRows = byTest((await ctx.query(SQL_CTL4R, [asOf])).slice(0, 2 * MAX_ROWS + 2));   // C7
  // Reference-range columns for the measure's last result day: the records of that day in the measure's own unit, each judged against the range for the case's sex and its age on that day.
  const rangeOfMeasure = (id, m, l) => {
    if (!l) return [null, null, null, null, null];
    const recs = [...lastRows.entries()].filter(([k]) => JSON.parse(k)[0] === id).flatMap(([, a]) => a).filter(r => labOf(r, m) && unitIs(r.unit, m) && r.d === l.d);
    const j = judgeDay(recs, m.lab.code, m.lab.unit, pat.get(id) ? pat.get(id).gender : null, ctx);
    return rangeCols(j.ranges, [j.flag]);
  };
  const rows = [];
  for (const id of ids) {
    const t = tally.get(id);
    for (const m of MEASURES) {
      const c = dx.get(ck(id, m.key)) || { n: 0, undated: 0, first: null }, e = res.get(ck(id, m.key)) || { days: new Map(), after: 0, undated: 0, other: 0 };
      t.other += e.other; t.after += e.after; t.undated += e.undated;
      const s = stateOf(c.n + c.undated > 0, e.days.size > 0); if (!s) continue; tallyState(t, s);
      const ds = [...e.days.keys()].sort(), pts = ds.map(d => ({ d, v: round4(e.days.get(d).sum / e.days.get(d).n) })), f = pts[0] || null, l = pts[pts.length - 1] || null;
      const months = l && asOf !== null ? Math.round(days(l.d, asOf) / 30.4375 * 10) / 10 : null;
      rows.push(tag([id, m.label, c.n, c.first, c.undated, pts.length, f ? f.d : null, l ? l.d : null, l ? l.v : null, months,
        ...(on ? [l ? band(l.v, m) : null, pts.filter(p => band(p.v, m) === 'goal met').length] : []), e.after, e.undated, e.other, s, ...rangeOfMeasure(id, m, l)], ['Condition', c.ids], ['Observation', e.ids]));
    }
  }
  for (const id of ids) { const t = tally.get(id); if (t.other > 0) notes.push(`${id}: ${t.other} result record(s) are in another unit or have none, so they are counted but not read.`); }
  notes.unshift((asOf ? `V4 uses codes, numbers and record dates, cut at ${asOf}: results dated after it are left out and counted.` : 'V4 uses codes, numbers and record dates. No as-of date was given, so no result is left out for being late and months since the last test cannot be given.')
    + ' Results without a usable date are counted, not used. A day with several values is shown as their mean. Months since the last test is the days from the last result day to the as-of date divided by 30.4375, not a care rule.' + (on ? ' Days meeting the goal is a plain count of result days, not time-weighted time in range.' : '') + CTL_NOTE + thrNote(on) + ' The last five columns judge the records of the last result day against a REFERENCE range (Low, Normal or High, for the case\'s sex and its age in whole years on that day); this is separate from the demo goal and does not change the control state. ' + RANGE_NOTE_ORDER + ' V1, V2 and V3 of this analytic show no reference range.');
  return { sections: [
    { id: 'overview', title: 'Chronic disease control', kind: 'table', cols: ['Case', 'Measures with condition and result', 'Measures with condition, no result', 'Measures with result, no condition', 'Result records after as-of (left out)', 'Result records without a usable date', 'Result records in another unit or none (not read)'], rows: overviewOf(ids, tally, id => [tally.get(id).after, tally.get(id).undated, tally.get(id).other]) },
    { id: 'measures', title: 'Control measures (demo list) as of the date', kind: 'table', cols: ['Case', 'Measure', 'Condition records (on or before as-of)', 'Condition first recorded', 'Condition records without a date', 'Result days', 'First result day', 'Last result day', 'Last value', 'Months from last test to as-of', ...(on ? ['Last value against the demo goal', 'Result days that meet the demo goal'] : []), 'Result records after as-of (left out)', 'Result records without a usable date', 'Result records in another unit or none (not read)', 'State', 'Ref low', 'Ref high', 'Applies to', 'Range source', 'Flag (last value, reference range)'], rows }
  ], notes };
}

// ---- G3b8: Chronic disease control V3 and V5 = V2 and V4 plus measures reached through APPROVED ENRICHMENT (domains dx and ob) ----
// Source tables are those of V2 and V4. The `enriched` section covers a measure when a condition (SNOMED CT decision) or a result (LOINC decision) with no source
// code matches it. For an enriched result only the CODE comes from the decision; value, unit and date are the record's own and the value is read only in the
// dictionary unit. No goal is ever applied in this section, even with params.demoThresholds (CD-8).
const OBE_SEL = 'patient_id, enrich_code AS code, enrich_system AS code_system, unit';
const OBE_GRP = 'patient_id, enrich_code, enrich_system, unit';
const SQL_CTLE3 = `SELECT ${OBE_SEL}, value::float8 AS v, COUNT(*)::int AS n, ${IDS()} FROM ob_e WHERE value IS NOT NULL AND enrich_code IS NOT NULL GROUP BY ${OBE_GRP}, value ORDER BY ${OBE_GRP}, value LIMIT ${MAX_ROWS + 1}`;
const SQL_CTLE5 = `SELECT ${OBE_SEL}, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, ${IDS()} FROM ob_e WHERE value IS NOT NULL AND enrich_code IS NOT NULL GROUP BY ${OBE_GRP}, effective_date::date, value ORDER BY ${OBE_GRP}, effective_date::date, value LIMIT ${MAX_ROWS + 1}`;
const strictCond = (r, m) => r.code_system === T.SYSTEMS.snomed && condOf(r, m);
const strictLab = (r, m) => r.code_system === T.SYSTEMS.loinc && labOf(r, m);

async function controlEnriched(params, ctx, dated) {
  const out = await (dated ? controlV4 : controlV2)(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), cmpCase = caseOrder(ids), dx = new Map(), res = new Map();
  for (const r of capRows((await ctx.query(dated ? SQL_DXE4 : SQL_DXE3, dated ? [asOf] : undefined)).slice().sort(cmpCase), notes, 'enriched problem')) {
    for (const m of MEASURES) if (strictCond(r, m)) {
      const e = dx.get(ck(r.patient_id, m.key)) || { n: 0, undated: 0, first: null, ids: [] }; dx.set(ck(r.patient_id, m.key), e); e.ids = more(e.ids, r.ids);
      if (!dated) e.n += r.n; else { e.n += r.n_asof; e.undated += r.n_undated; if (r.first_date && (e.first === null || r.first_date < e.first)) e.first = r.first_date; }
    }
  }
  for (const r of capRows((await ctx.query(dated ? SQL_CTLE5 : SQL_CTLE3)).slice().sort(cmpCase), notes, 'enriched lab and vital')) {
    for (const m of MEASURES) if (strictLab(r, m)) {
      const e = res.get(ck(r.patient_id, m.key)) || { n: 0, lo: null, hi: null, days: new Map(), after: 0, undated: 0, other: 0, ids: [] }; res.set(ck(r.patient_id, m.key), e);
      const v = Number(r.v), d = dated ? realDate(r.d) : null;
      if (!unitIs(r.unit, m)) e.other += r.n;
      else if (!dated) { e.ids = more(e.ids, r.ids); e.n += r.n; e.lo = e.lo === null || v < e.lo ? v : e.lo; e.hi = e.hi === null || v > e.hi ? v : e.hi; }
      else if (d === null) e.undated += r.n;
      else if (asOf !== null && d > asOf) e.after += r.n;
      else { e.ids = more(e.ids, r.ids); const x = e.days.get(d) || { sum: 0, n: 0 }; x.sum += v * r.n; x.n += r.n; e.days.set(d, x); }
    }
  }
  const rows = [], per = new Map(ids.map(id => [id, 0]));
  for (const id of ids) for (const m of MEASURES) {
    const c = dx.get(ck(id, m.key)), e = res.get(ck(id, m.key)); if (!c && !e) continue;
    const src = out.sections[1].rows.find(x => x[0] === id && x[1] === m.label);
    const srcCond = !!src && (dated ? src[2] + src[4] > 0 : src[2] > 0), srcRes = !!src && (dated ? src[5] > 0 : src[3] > 0);
    const eCond = !!c && c.n + c.undated > 0, eRes = !!e && (dated ? e.days.size > 0 : e.n > 0);
    const state = stateOf(srcCond || eCond, srcRes || eRes), differs = state !== stateOf(srcCond, srcRes);
    if (differs) per.set(id, per.get(id) + 1);
    const shown = state === null ? null : differs ? `${state} (depends on enrichment)` : state;
    const x = c || { n: 0, undated: 0, first: null, ids: [] }, y = e || { n: 0, lo: null, hi: null, days: new Map(), after: 0, undated: 0, other: 0, ids: [] };
    const tg = row => { rows.push(tagEnriched(row, ['Condition', x.ids], ['Observation', y.ids])); };
    if (!dated) { tg([id, m.label, x.n, y.n, y.lo, y.hi, y.other, shown, 'enriched']); continue; }
    const ds = [...y.days.keys()].sort(), last = ds[ds.length - 1] || null, value = last ? round4(y.days.get(last).sum / y.days.get(last).n) : null;
    tg([id, m.label, x.n, x.first, x.undated, ds.length, ds[0] || null, last, value, last && asOf !== null ? Math.round(days(last, asOf) / 30.4375 * 10) / 10 : null, y.after, y.undated, y.other, shown, 'enriched']);
  }
  for (const id of ids) if (per.get(id) > 0) notes.push(`${id}: the state of ${per.get(id)} measure(s) differs once approved enrichment is included; the source-coded tables are unchanged.`);
  const mode = dated ? 'V5' : 'V3', base = dated ? 'V4' : 'V2';
  notes.unshift(`${mode} is ${base} (source codes, unchanged) plus a separate table of measures reached through enrichment. ENRICHED: a code from an approved, confirmed decision of the Code review box (SNOMED CT for a condition, LOINC for a result), given to a record that has no code in the source. It is not source data. A result's value, unit${dated ? ' and date' : ''} are the record's own; enrichment adds only the code. ${dated ? '' : 'No record dates are read. '}No goal is applied to the enriched table: demo thresholds stay off there (CD-8).`);
  const ov = out.sections[0], cols = dated
    ? ['Case', 'Measure', 'Enriched condition records (on or before as-of)', 'Enriched condition first recorded', 'Enriched condition records without a date', 'Enriched result days', 'First enriched result day', 'Last enriched result day', 'Last enriched value', 'Months from last enriched result to as-of', 'Enriched results after as-of (left out)', 'Enriched results without a usable date', 'Enriched results in another unit or none (not read)', 'State (source and enriched)', 'Source of the code']
    : ['Case', 'Measure', 'Condition records (enriched)', 'Result records (enriched, dictionary unit)', 'Lowest (enriched)', 'Highest (enriched)', 'Enriched results in another unit or none (not read)', 'State (source and enriched)', 'Source of the code'];
  return { sections: [{ ...ov, cols: [...ov.cols, 'Measures whose state differs with enrichment'], rows: ov.rows.map(r => [...r, per.get(r[0]) || 0]) }, ...out.sections.slice(1),
    { id: 'enriched', title: 'Control measures reached through enrichment (not in the source)', kind: 'table', cols, rows }], notes };
}
const controlV3 = (p, ctx) => controlEnriched(p, ctx, false), controlV5 = (p, ctx) => controlEnriched(p, ctx, true);
const controlMid = (p, ctx) => (ctx.mode === 'v3' ? controlV3 : controlV2)(p, ctx);
const controlDated = (p, ctx) => (ctx.mode === 'v5' ? controlV5 : controlV4)(p, ctx);

async function controlV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids), on = thrOf(params), tally = newTally(ids), cd = new Map(), cdi = new Map(), lb = new Map(); await patients(ctx, notes);
  for (const r of capRows((await ctx.query(SQL1.dx)).slice().sort(cmpCase), notes, 'problem')) {
    if (!tally.has(r.patient_id) || !text(r.label)) continue;
    for (const x of mentionsOf(r.label, COND_RE)) if (!x.neg) { cd.set(ck(r.patient_id, x.c.key), (cd.get(ck(r.patient_id, x.c.key)) || 0) + r.n); cdi.set(ck(r.patient_id, x.c.key), more(cdi.get(ck(r.patient_id, x.c.key)), r.ids)); }
  }
  for (const r of capRows((await ctx.query(SQL1.ob)).slice().sort(cmpCase), notes, 'lab and vital')) {
    if (!tally.has(r.patient_id) || !text(r.label)) continue;
    for (const x of labMentions(r.label)) for (const m of MEASURES) {
      if (x.c !== m.lab || x.neg) continue;
      const e = lb.get(ck(r.patient_id, m.key)) || { n: 0, vals: new Map(), b: bands(), other: 0 }; lb.set(ck(r.patient_id, m.key), e); e.n += r.n; e.ids = more(e.ids, r.ids);
      for (const w of x.vals) {
        e.vals.set(w, (e.vals.get(w) || 0) + r.n); const [num, u] = w.split(' ');
        if (u !== undefined && normU(u) !== normU(m.lab.unit)) e.other += r.n; else e.b[band(Number(num), m)] += r.n;
      }
    }
  }
  const rows = [];
  for (const id of ids) for (const m of MEASURES) {
    const c = cd.get(ck(id, m.key)) || 0, e = lb.get(ck(id, m.key)) || { n: 0, vals: new Map(), b: bands(), other: 0 }, t = tally.get(id);
    const s = stateOf(c > 0, e.n > 0); if (!s) continue; tallyState(t, s); t.other += e.other;
    const vs = [...e.vals.entries()].sort((a, b) => cmp(a[0], b[0])), shown = vs.slice(0, 10).map(([v, n]) => (n > 1 ? `${v} (x${n})` : v)).join('; ') + (vs.length > 10 ? '; ...' : '');
    rows.push(tag([id, m.label, c, e.n, vs.reduce((a, [, n]) => a + n, 0), vs.length ? shown : null, ...thrVals(on, e.b), e.other, s], ['Condition', cdi.get(ck(id, m.key))], ['Observation', e.ids]));
  }
  for (const id of ids) if (tally.get(id).other > 0) notes.push(`${id}: ${tally.get(id).other} written number(s) carry another unit, so they are counted but not compared.`);
  notes.unshift('V1 reads text only: the condition and the test are found by the demo dictionary words (a record with a negation word just before the word is left out); a number counts only when written straight after the test word and is shown as written. No codes, no dates: no "last" result, no order, no months since the last test. A written number with no unit is read in the dictionary unit, which is an assumption.' + CTL_NOTE + thrNote(on));
  return { sections: [
    { id: 'overview', title: 'Chronic disease control', kind: 'table', cols: ['Case', 'Measures with condition and result', 'Measures with condition, no result', 'Measures with result, no condition', 'Written numbers in another unit (not compared)'], rows: overviewOf(ids, tally, id => [tally.get(id).other]) },
    { id: 'measures', title: 'Control measures (demo list) named in text', kind: 'table', cols: ['Case', 'Measure', 'Condition records naming it', 'Test records naming it', 'Numbers written in text', 'Written numbers (as written, no time order)', ...thrCols(on), 'Written numbers in another unit (not compared)', 'State'], rows }
  ], notes };
}

// ---- Analytic 6: Encounter history (D5a1: V2; V4 in D5a2 and D5a3; V1 in D5a5) ----
// V2 reads the class code of each encounter exactly as stored (for example AMB, EMER, IMP). The demo dictionary has no class names, so none are invented (CD-8).
// No dates are read, so there is no length of stay, no order and no readmission here; those need V4.
const SQL_EN2 = `SELECT patient_id, NULLIF(btrim(encounter_type), '') AS cls, COUNT(*)::int AS n, ${IDS()} FROM en GROUP BY patient_id, NULLIF(btrim(encounter_type), '') ORDER BY patient_id, NULLIF(btrim(encounter_type), '') LIMIT ${MAX_ROWS + 1}`;

async function encountersV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { n: 0, no: 0, cls: new Set() }])), list = [];
  for (const r of capRows((await ctx.query(SQL_EN2)).slice().sort((a, b) => cmpCase(a, b) || cmp(String(a.cls ?? ''), String(b.cls ?? ''))), notes, 'encounter')) {
    const t = st.get(r.patient_id); if (!t) continue;
    t.n += r.n;
    if (!text(r.cls)) { t.no += r.n; continue; }
    t.cls.add(String(r.cls)); list.push(tag([r.patient_id, String(r.cls), r.n], ['Encounter', r.ids]));
  }
  for (const id of ids) { const t = st.get(id); if (t.no > 0) notes.push(`${id}: ${t.no} encounter record(s) have no class code, so V2 counts them but cannot list a class for them.`); }
  notes.unshift('V2 uses the encounter class code only, exactly as stored (such as AMB, EMER or IMP); the demo dictionary has no class names, so none are given and a code is not interpreted. No record dates are read, so there is no length of stay, no order in time, no emergency visit or admission timeline and no readmission flag (V4 reads dates). Text is not read.');
  return { sections: [
    { id: 'overview', title: 'Encounter history', kind: 'table', cols: ['Case', 'Encounter records', 'Distinct class codes', 'Records without a class code'], rows: ids.map(id => { const t = st.get(id); return [id, t.n, t.cls.size, t.no]; }) },
    { id: 'classes', title: 'Encounters by class code (as stored)', kind: 'table', cols: ['Case', 'Class code (as stored)', 'Records'], rows: list }
  ], notes };
}

// D5a5: Encounter history V1. Text only: the visit type text (`display`, else the narrative cut to 120 characters) is searched for a few DEMO words per visit type
// (emergency, admission, office visit), whole words, with the same simple negation check as the other V1 analytics. The words live here, not in the shared dictionary, and
// are demo data, not a reviewed list (CD-8). No class code, no date, no length of stay, no order and no readmission: those need V2 or V4.
const VISIT_TYPES = [
  { key: 'emergency', display: 'Emergency visit', terms: ['emergency', 'emergency department', 'emergency room'] },
  { key: 'admission', display: 'Admission', terms: ['admission', 'admitted', 'inpatient', 'hospital stay'] },
  { key: 'office', display: 'Office visit', terms: ['office visit', 'clinic visit', 'outpatient', 'ambulatory'] }
];
const VISIT_RE = wordRes(VISIT_TYPES);

async function encountersV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { ty: new Map(), named: 0, neg: 0, no: 0, other: 0, n: 0 }])), other = [];
  for (const r of capRows((await ctx.query(SQL1.en)).slice().sort(cmpCase), notes, 'encounter')) {
    const t = st.get(r.patient_id); if (!t) continue;
    t.n += r.n;
    if (!text(r.label)) { t.no += r.n; continue; }
    const ms = mentionsOf(r.label, VISIT_RE);
    if (!ms.length) { t.other += r.n; other.push(tag([r.patient_id, String(r.label), r.source === 'name' ? 'name' : 'narrative', r.n], ['Encounter', r.ids])); continue; }
    if (ms.every(m => m.neg)) { t.neg += r.n; continue; }
    t.named += r.n;
    for (const m of ms) if (!m.neg) t.ty.set(m.c.key, { c: m.c, n: ((t.ty.get(m.c.key) || {}).n || 0) + r.n, ids: more((t.ty.get(m.c.key) || {}).ids, r.ids) });
  }
  const types = [];
  for (const id of ids) {
    const t = st.get(id);
    for (const e of [...t.ty.values()].sort((a, b) => b.n - a.n || cmp(a.c.display, b.c.display))) types.push(tag([id, e.c.display, e.n], ['Encounter', e.ids]));
    if (t.neg > 0) notes.push(`${id}: ${t.neg} encounter record(s) mention a visit type only after a negation word (such as "no" or "denies"), so they are left out.`);
    if (t.no > 0) notes.push(`${id}: ${t.no} encounter record(s) have no text, so V1 cannot read them (V2 reads their class codes).`);
  }
  other.sort((a, b) => cmpCase({ patient_id: a[0] }, { patient_id: b[0] }) || b[3] - a[3] || cmp(a[1], b[1]));
  notes.unshift('V1 reads text only: the visit type text (else the narrative, cut to 120 characters) is searched for a few demo words per visit type (emergency, admission, office visit), whole words, with a simple check for a negation word just before the match. Other text is listed as written. No class codes and no dates, so there is no length of stay, no order in time and no readmission flag (V2 reads class codes, V4 reads dates). Words come from demo data, not a reviewed list.');
  return { sections: [
    { id: 'overview', title: 'Encounter history', kind: 'table', cols: ['Case', 'Encounter records', 'Visit types named in text', 'Records naming a visit type', 'Records with other text', 'Records with a negated mention (left out)', 'Encounter records without text'], rows: ids.map(id => { const t = st.get(id); return [id, t.n, t.ty.size, t.named, t.other, t.neg, t.no]; }) },
    { id: 'types', title: 'Visit types named in text', kind: 'table', cols: ['Case', 'Visit type (demo words)', 'Records'], rows: types },
    { id: 'other', title: 'Other encounter text (not in the demo words)', kind: 'table', cols: ['Case', 'Text', 'Read from', 'Records'], rows: other }
  ], notes };
}

// D5a2: Encounter history V4. Per case, encounters with a real start date on or before the as-of date (later ones and undated ones are counted, not used). Length of stay is the
// days from start to end, given only when both dates are real, the end is not before the start and the end is not after the as-of date. Emergency visits and admissions are the
// records whose class code is exactly EMER or IMP as stored (nothing else is counted as either). D5a3: a readmission is an IMP encounter whose start is on the same day or up to
// `params.readmitDays` (1 to 365, default 30) days after the end of an earlier IMP encounter that has a length (the nearest earlier end is used); a plain date rule. The as-of cut and all arithmetic are done in JS.
const SQL_EN4 = `SELECT patient_id, NULLIF(btrim(encounter_type), '') AS cls, to_char(start_date::date, 'YYYY-MM-DD') AS s, to_char(end_date::date, 'YYYY-MM-DD') AS e, COUNT(*)::int AS n, ${IDS()} FROM en GROUP BY patient_id, NULLIF(btrim(encounter_type), ''), start_date::date, end_date::date ORDER BY patient_id, start_date::date, NULLIF(btrim(encounter_type), ''), end_date::date LIMIT ${MAX_ROWS + 1}`;

function readmitOf(params) {
  const v = params && params.readmitDays; if (v === undefined || v === null) return 30;
  if (!Number.isInteger(v) || v < 1 || v > 365) throw new EngineError(400, 'BAD_REQUEST', 'readmitDays must be a whole number from 1 to 365 (or left out).');
  return v;
}
async function encountersV4(params, ctx) {
  const readmit = readmitOf(params), ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { used: 0, after: 0, undated: 0, ed: 0, adm: 0, first: null, last: null, noEnd: 0, oddEnd: 0, cls: new Map(), tl: [], ips: [], re: 0 }]));
  for (const r of capRows((await ctx.query(SQL_EN4)).slice().sort(cmpCase), notes, 'encounter')) {
    const t = st.get(r.patient_id); if (!t) continue;
    const s = realDate(r.s), e = realDate(r.e), cls = text(r.cls);
    if (s === null) { t.undated += r.n; continue; }
    if (asOf !== null && s > asOf) { t.after += r.n; continue; }
    t.used += r.n; if (t.first === null || s < t.first) t.first = s; if (t.last === null || s > t.last) t.last = s;
    if (cls === 'EMER') t.ed += r.n; if (cls === 'IMP') t.adm += r.n;
    let los = null;
    if (e === null) t.noEnd += r.n; else if (e < s || (asOf !== null && e > asOf)) t.oddEnd += r.n; else los = days(s, e);
    const c = t.cls.get(cls) || { n: 0, first: s, last: s, stays: 0, sum: 0, max: null }; t.cls.set(cls, c);
    c.n += r.n; c.ids = more(c.ids, r.ids); if (s < c.first) c.first = s; if (s > c.last) c.last = s;
    if (los !== null) { c.stays += r.n; c.sum += los * r.n; c.max = c.max === null || los > c.max ? los : c.max; }
    t.tl.push({ s, e, cls, n: r.n, los, ids: r.ids });
    if (cls === 'IMP') t.ips.push({ s, e, n: r.n, ok: los !== null, ids: r.ids });
  }
  const overview = [], timeline = [], classes = [], readm = [];
  for (const id of ids) {
    const t = st.get(id);
    for (const a of t.ips.slice().sort((x, y) => cmp(x.s, y.s) || cmp(x.e ?? '\uffff', y.e ?? '\uffff'))) {
      let prev = null;
      for (const d of t.ips) if (d.ok && d.s < a.s && d.e <= a.s && (prev === null || d.e > prev.e || (d.e === prev.e && d.s > prev.s))) prev = d;
      if (prev !== null && days(prev.e, a.s) <= readmit) { t.re += a.n; readm.push(tag([id, a.s, a.e, a.n, prev.s, prev.e, days(prev.e, a.s)], ['Encounter', a.ids], ['Encounter', prev.ids])); }
    }
    overview.push([id, t.used, t.ed, t.adm, t.first, t.last, asOf !== null && t.last !== null ? days(t.last, asOf) : null, t.after, t.undated, t.noEnd, t.oddEnd, t.re]);
    t.tl.sort((a, b) => cmp(a.s, b.s) || cmp(a.cls ?? '\uffff', b.cls ?? '\uffff') || cmp(a.e ?? '\uffff', b.e ?? '\uffff')).forEach((x, i) => timeline.push(tag([id, i + 1, x.s, x.e, x.cls, x.n, x.los], ['Encounter', x.ids])));
    for (const [cls, c] of [...t.cls.entries()].sort((a, b) => cmp(a[0] ?? '\uffff', b[0] ?? '\uffff'))) classes.push(tag([id, cls, c.n, c.first, c.last, c.stays, c.stays ? round4(c.sum / c.stays) : null, c.max], ['Encounter', c.ids]));
    if (t.after > 0) notes.push(`${id}: ${t.after} encounter record(s) start after ${asOf}, so they are left out.`);
    if (t.undated > 0) notes.push(`${id}: ${t.undated} encounter record(s) have no usable start date, so they are counted but not placed in time.`);
  }
  notes.unshift((asOf ? `V4 uses class codes and dates, cut at ${asOf}: encounters that start after it are left out and counted.` : 'V4 uses class codes and dates. No as-of date was given, so no encounter is left out for being late and days since the last one cannot be given.')
    + ` Length of stay is the days from the start date to the end date, given only when both are real dates, the end is not before the start and the end is not after the as-of date; a record without an end date, or with an end that is before the start or after the as-of date, is counted and has no length. Emergency visits and admissions are the records whose class code is exactly EMER or IMP as stored; any other code (such as ACUTE) is not counted as either, and the demo dictionary has no class names. A readmission is an admission (class IMP) that starts on the same day or up to ${readmit} days after the end of an earlier admission that has a length (the nearest earlier end is used); it is a plain date rule, not a clinical or quality definition, and it does not look at the reason. An admission without a usable end date cannot start a readmission window.`);
  return { sections: [
    { id: 'overview', title: 'Encounter history', kind: 'table', cols: ['Case', 'Encounters (start on or before as-of)', 'Emergency visits (class EMER)', 'Admissions (class IMP)', 'First encounter', 'Last encounter', 'Days from last encounter to as-of', 'Records after as-of (left out)', 'Records without a usable start date', 'Records without an end date', 'Records with an end before the start or after as-of', `Admissions that are readmissions (within ${readmit} days)`], rows: overview },
    { id: 'timeline', title: 'Encounters in date order', kind: 'table', cols: ['Case', 'Order', 'Start', 'End', 'Class code (as stored)', 'Records', 'Length of stay (days)'], rows: timeline },
    { id: 'classes', title: 'Encounters by class code', kind: 'table', cols: ['Case', 'Class code (as stored)', 'Records', 'First start', 'Last start', 'Records with a length', 'Mean length (days)', 'Longest (days)'], rows: classes },
    { id: 'readmissions', title: `Readmissions within ${readmit} days (plain date rule)`, kind: 'table', cols: ['Case', 'Admission start', 'Admission end', 'Records', 'Earlier admission start', 'Earlier admission end', 'Days from that end to this start'], rows: readm }
  ], notes };
}

// ---- Analytic 10: Care gaps and screening (D5b1: V2; D5b2: V4; D5b4: V1) ----
// V2 uses the demo screening rules in terminology.js `SCREENINGS` (age band, sex, years between screenings; DEMO rules, not clinical guidance, CD-8) and the procedure
// code of each screening. Per case and rule: is the case inside the age band and sex of the rule (age today, or at the as-of date when one is given; both ends included), and
// has the procedure code ever been recorded. No dates are read, so there is no interval, no overdue and no "last screened" (those are V4). No record is not proof of no screening.
const SQL_PR2 = `SELECT patient_id, code, COUNT(*)::int AS n, ${IDS()} FROM pr GROUP BY patient_id, code ORDER BY patient_id, code LIMIT ${MAX_ROWS + 1}`;
const SCREEN_RULES = Object.entries(T.SCREENINGS || {}).map(([key, d]) => ({ key, label: d.label, gender: d.gender || null, minAge: d.minAge, maxAge: d.maxAge, windowYears: d.windowYears, code: T.PROCEDURES && T.PROCEDURES[d.proc] ? String(T.PROCEDURES[d.proc].code) : null, terms: T.PROCEDURES && T.PROCEDURES[d.proc] && Array.isArray(T.PROCEDURES[d.proc].terms) ? T.PROCEDURES[d.proc].terms : [] })).filter(r => r.code);

function eligibleOf(rule, age, sex) {                              // 'yes' | 'no' | 'unknown' (a needed fact is missing)
  const g = text(sex) ? String(sex).trim().toLowerCase() : null, a = Number.isFinite(Number(age)) && age !== null && age !== '' ? Number(age) : null;
  if (rule.gender && g && g !== rule.gender) return 'no';
  if (a !== null && (a < rule.minAge || a > rule.maxAge)) return 'no';
  if ((rule.gender && !g) || a === null) return 'unknown';
  return 'yes';
}

async function careGapsV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const pat = new Map(); for (const r of await ctx.query(SQL.p, [ctx.asOf || null])) if (!pat.has(r.patient_id)) pat.set(r.patient_id, r);
  const rec = new Map(), recIds = new Map(), st = new Map(ids.map(id => [id, { other: 0, no: 0 }]));
  for (const r of capRows((await ctx.query(SQL_PR2)).slice().sort(cmpCase), notes, 'procedure')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const rule = SCREEN_RULES.find(x => x.code === String(r.code).trim());
    if (rule) { rec.set(r.patient_id + '|' + rule.key, (rec.get(r.patient_id + '|' + rule.key) || 0) + r.n); recIds.set(r.patient_id + '|' + rule.key, more(recIds.get(r.patient_id + '|' + rule.key), r.ids)); } else t.other += r.n;
  }
  const overview = [], rows = [];
  for (const id of ids) {
    const p = pat.get(id) || {}, t = st.get(id); let el = 0, gap = 0, unk = 0;
    for (const rule of SCREEN_RULES) {
      const e = eligibleOf(rule, p.age_years, p.gender), n = rec.get(id + '|' + rule.key) || 0;
      if (e === 'yes') { el++; if (!n) gap++; } else if (e === 'unknown') unk++;
      rows.push(tag([id, rule.label, e, n, n > 0 ? 'yes' : 'no'], ['Procedure', recIds.get(id + '|' + rule.key)]));
    }
    overview.push([id, p.age_years ?? null, text(p.gender), el, el - gap, gap, unk, t.other, t.no]);
    if (t.no > 0) notes.push(`${id}: ${t.no} procedure record(s) have no code, so V2 cannot read them (V1 reads text).`);
    if (!pat.has(id)) continue;
    if (p.age_years === null || p.age_years === undefined) notes.push(`${id}: no birth date, so age rules cannot be checked.`);
  }
  notes.unshift(`V2 uses demo screening rules (age band, sex and years between screenings, from the demo dictionary; not clinical guidance, not a reviewed list) and the procedure code of each screening. Age is ${ctx.asOf ? 'the age on ' + ctx.asOf : 'the age today'}; both ends of the band count. A rule is "unknown" when the age or the sex it needs is missing. "Eligible with no coded record" means no record with that procedure code in this data; it does not show that the screening was not done. No dates are read, so there is no interval, no overdue and no last screening date (V4 reads dates).`);
  return { sections: [
    { id: 'overview', title: 'Care gaps and screening', kind: 'table', cols: ['Case', 'Age (years)', 'Sex', 'Screenings eligible (demo rules)', 'Eligible with a coded record', 'Eligible with no coded record', 'Screenings unknown (age or sex missing)', 'Other procedure records', 'Procedure records without a code'], rows: overview },
    { id: 'screenings', title: 'Screenings by demo rule', kind: 'table', cols: ['Case', 'Screening (demo rule)', 'Eligible', 'Procedure records', 'Ever recorded'], rows }
  ], notes };
}

// D5b2: Care gaps V4. Same demo rules as V2, with dates. Eligible = inside the age band and sex of the rule, age on the as-of date. The last screening is the latest real
// performed date on or before the as-of date (later and undated records are counted, not used; the cut is made here, not in SQL). The next one is due `windowYears` after it (same
// calendar day; 29 February falls back to 28 February). Plain date rule: inside interval when the as-of date is on or before the due date, otherwise overdue. Without an as-of date
// no status is worked out (there is nothing to measure against); the last date and due date are still shown.
const SQL_PR4 = `SELECT patient_id, code, to_char(performed_date::date, 'YYYY-MM-DD') AS d, COUNT(*)::int AS n, ${IDS()} FROM pr GROUP BY patient_id, code, performed_date::date ORDER BY patient_id, code, performed_date::date LIMIT ${MAX_ROWS + 1}`;
function addYears(d, n) {
  const [y, m, day] = d.split('-').map(Number); let t = new Date(Date.UTC(y + n, m - 1, day));
  if (t.getUTCMonth() !== m - 1) t = new Date(Date.UTC(y + n, m, 0));
  return t.toISOString().slice(0, 10);
}

async function careGapsV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const pat = new Map(); for (const r of await ctx.query(SQL.p, [asOf])) if (!pat.has(r.patient_id)) pat.set(r.patient_id, r);
  const rec = new Map(), st = new Map(ids.map(id => [id, { other: 0, no: 0 }]));
  for (const r of capRows((await ctx.query(SQL_PR4)).slice().sort(cmpCase), notes, 'procedure')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!hasCode(r.code)) { t.no += r.n; continue; }
    const rule = SCREEN_RULES.find(x => x.code === String(r.code).trim());
    if (!rule) { t.other += r.n; continue; }
    const k = r.patient_id + '|' + rule.key, e = rec.get(k) || { used: 0, after: 0, undated: 0, last: null }; rec.set(k, e); e.ids = more(e.ids, r.ids); const d = realDate(r.d);
    if (d === null) e.undated += r.n; else if (asOf !== null && d > asOf) e.after += r.n; else { e.used += r.n; if (e.last === null || d > e.last) e.last = d; }
  }
  const overview = [], rows = [];
  for (const id of ids) {
    const p = pat.get(id) || {}, t = st.get(id), c = { el: 0, inside: 0, over: 0, none: 0, und: 0, unk: 0 };
    for (const rule of SCREEN_RULES) {
      const el = eligibleOf(rule, p.age_years, p.gender), e = rec.get(id + '|' + rule.key) || { used: 0, after: 0, undated: 0, last: null };
      const due = e.last ? addYears(e.last, rule.windowYears) : null; let status;
      if (el === 'no') status = 'not eligible (demo rule)';
      else if (el === 'unknown') { status = 'eligibility unknown'; c.unk++; }
      else {
        c.el++;
        if (e.last) { if (asOf === null) status = 'no as-of date'; else if (asOf <= due) { status = 'inside interval'; c.inside++; } else { status = 'overdue'; c.over++; } }
        else if (e.undated > 0) { status = 'only undated records'; c.und++; }
        else { status = e.after > 0 ? 'no record up to as-of' : 'never recorded'; c.none++; }
      }
      rows.push(tag([id, rule.label, el, e.used, e.last, due, asOf !== null && e.last ? days(e.last, asOf) : null, status, e.after, e.undated], ['Procedure', e.ids]));
    }
    overview.push([id, p.age_years ?? null, text(p.gender), c.el, c.inside, c.over, c.none, c.und, c.unk, t.other, t.no]);
    if (t.no > 0) notes.push(`${id}: ${t.no} procedure record(s) have no code, so V4 cannot read them (V1 reads text).`);
    if (pat.has(id) && (p.age_years === null || p.age_years === undefined)) notes.push(`${id}: no birth date, so age rules cannot be checked.`);
    const late = rows.filter(x => x[0] === id).reduce((a, x) => a + x[8], 0); if (late > 0) notes.push(`${id}: ${late} screening procedure record(s) are dated after ${asOf}, so they are left out and counted.`);
  }
  notes.unshift(`V4 uses demo screening rules (age band, sex and years between screenings, from the demo dictionary; not clinical guidance, not a reviewed list), the procedure code and the performed date. ${asOf ? `Age and status are as of ${asOf}; procedures after it are left out and counted.` : 'No as-of date was given, so no status (inside interval or overdue) is worked out; the last date and the due date are shown.'} The next screening is due the stated number of years after the last recorded one (plain date rule; both ends of the age band count). "Never recorded" means no record with that procedure code in this data; it does not show that the screening was not done. Records without a usable date are counted, not used.`);
  return { sections: [
    { id: 'overview', title: 'Care gaps and screening', kind: 'table', cols: ['Case', 'Age (years)', 'Sex', 'Screenings eligible (demo rules)', 'Inside interval', 'Overdue', 'No record up to as-of', 'Only undated records', 'Eligibility unknown', 'Other procedure records', 'Procedure records without a code'], rows: overview },
    { id: 'screenings', title: 'Screenings by demo rule', kind: 'table', cols: ['Case', 'Screening (demo rule)', 'Eligible', 'Records used', 'Last recorded', 'Next due', 'Days since last', 'Status', 'Records after as-of (left out)', 'Undated records'], rows }
  ], notes };
}

// ---- G3b7: Care gaps V3 and V5 = V2 and V4 plus screenings seen by an APPROVED ENRICHED procedure code (domain pr) ----
// Source tables are those of V2 and V4. A procedure record with NO source code and an approved, confirmed SNOMED CT decision that matches a demo screening rule is
// listed in the `enriched` section; any status there is labelled as depending on enrichment. V3 reads no date; V5 uses the record's own performed dates.
const SQL_PRE3 = `SELECT patient_id, enrich_code AS code, enrich_system AS code_system, COUNT(*)::int AS n, ${IDS()} FROM pr_e WHERE enrich_code IS NOT NULL GROUP BY patient_id, enrich_code, enrich_system ORDER BY patient_id, enrich_code, enrich_system LIMIT ${MAX_ROWS + 1}`;
const SQL_PRE5 = `SELECT patient_id, enrich_code AS code, enrich_system AS code_system, to_char(performed_date::date, 'YYYY-MM-DD') AS d, COUNT(*)::int AS n, ${IDS()} FROM pr_e WHERE enrich_code IS NOT NULL GROUP BY patient_id, enrich_code, enrich_system, performed_date::date ORDER BY patient_id, enrich_code, enrich_system, performed_date::date LIMIT ${MAX_ROWS + 1}`;
const enrichedRule = r => (hasCode(r.code) && r.code_system === T.SYSTEMS.snomed ? SCREEN_RULES.find(x => x.code === String(r.code).trim()) || null : null);

async function careGapsV3(params, ctx) {
  const out = await careGapsV2(params, ctx), ids = ctx.cases, notes = out.notes.slice(), cmpCase = caseOrder(ids), rec = new Map(), recIds = new Map();
  for (const r of capRows((await ctx.query(SQL_PRE3)).slice().sort(cmpCase), notes, 'enriched procedure')) { const rule = enrichedRule(r); if (rule) { const k = r.patient_id + '|' + rule.key; rec.set(k, (rec.get(k) || 0) + r.n); recIds.set(k, more(recIds.get(k), r.ids)); } }
  const rows = [], per = new Map(ids.map(id => [id, 0]));
  for (const id of ids) for (const rule of SCREEN_RULES) {
    const n = rec.get(id + '|' + rule.key); if (!n) continue;
    const src = out.sections[1].rows.find(x => x[0] === id && x[1] === rule.label), only = src[4] === 'no';
    if (only && src[2] === 'yes') per.set(id, per.get(id) + 1);
    rows.push(tagEnriched([id, rule.label, src[2], n, src[4], only ? 'recorded only through enrichment (depends on enrichment)' : 'also recorded with a source code', 'enriched'], ['Procedure', recIds.get(id + '|' + rule.key)]));
  }
  for (const id of ids) if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} eligible screening(s) are recorded only through approved enrichment; the source-coded table still shows no record.`);
  notes.unshift('V3 is V2 (source codes, unchanged) plus a separate table of screenings seen by an enriched procedure code. ENRICHED: a SNOMED CT code from an approved, confirmed decision of the Code review box, given to a procedure record that has no code in the source. It is not source data. No record dates are read.');
  const ov = out.sections[0];
  return { sections: [{ ...ov, cols: [...ov.cols, 'Eligible screenings recorded only through enrichment'], rows: ov.rows.map(r => [...r, per.get(r[0]) || 0]) }, ...out.sections.slice(1),
    { id: 'enriched', title: 'Screenings seen by an enriched procedure code (not in the source)', kind: 'table', cols: ['Case', 'Screening (demo rule)', 'Eligible', 'Enriched procedure records', 'Ever recorded with a source code', 'Status (with enrichment)', 'Source of the code'], rows }], notes };
}

async function careGapsV5(params, ctx) {
  const out = await careGapsV4(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), cmpCase = caseOrder(ids), rec = new Map();
  for (const r of capRows((await ctx.query(SQL_PRE5)).slice().sort(cmpCase), notes, 'enriched procedure')) {
    const rule = enrichedRule(r); if (!rule) continue;
    const k = r.patient_id + '|' + rule.key, e = rec.get(k) || { used: 0, after: 0, undated: 0, last: null }; rec.set(k, e); const d = realDate(r.d);
    if (d === null) e.undated += r.n; else if (asOf !== null && d > asOf) e.after += r.n; else { e.ids = more(e.ids, r.ids); e.used += r.n; if (e.last === null || d > e.last) e.last = d; }
  }
  const rows = [], per = new Map(ids.map(id => [id, 0]));
  for (const id of ids) for (const rule of SCREEN_RULES) {
    const e = rec.get(id + '|' + rule.key); if (!e) continue;
    const src = out.sections[1].rows.find(x => x[0] === id && x[1] === rule.label), el = src[2], srcLast = src[4];
    const last = [srcLast, e.last].filter(Boolean).sort(cmp).pop() || null, due = last ? addYears(last, rule.windowYears) : null;
    let status = src[7];                                           // not eligible or eligibility unknown stay as in V4
    if (el === 'yes') {
      if (last) status = asOf === null ? 'no as-of date' : asOf <= due ? 'inside interval' : 'overdue';
      else if (e.undated + src[9] > 0) status = 'only undated records';
      else status = e.after + src[8] > 0 ? 'no record up to as-of' : 'never recorded';
    }
    const depends = el === 'yes' && (status !== src[7] || last !== srcLast);
    if (el === 'yes' && status !== src[7]) per.set(id, per.get(id) + 1);
    rows.push(tagEnriched([id, rule.label, el, e.used, e.last, srcLast, due, depends ? `${status} (depends on enrichment)` : status, e.after, e.undated, 'enriched'], ['Procedure', e.ids]));
  }
  for (const id of ids) if (per.get(id) > 0) notes.push(`${id}: ${per.get(id)} screening status(es) differ once approved enrichment is included; the source-coded table is unchanged.`);
  notes.unshift(`V5 is V4 (source codes, unchanged) plus a separate table of screenings seen by an enriched procedure code. ENRICHED: a SNOMED CT code from an approved, confirmed decision of the Code review box, given to a procedure record that has no code in the source. It is not source data. Dates are the records' own performed dates${asOf ? `, cut at ${asOf}` : ''}; enrichment never adds a date. The status and next due date there use source and enriched dates together, by the same demo rules.`);
  const ov = out.sections[0];
  return { sections: [{ ...ov, cols: [...ov.cols, 'Screening statuses that differ with enrichment'], rows: ov.rows.map(r => [...r, per.get(r[0]) || 0]) }, ...out.sections.slice(1),
    { id: 'enriched', title: 'Screenings seen by an enriched procedure code (not in the source)', kind: 'table', cols: ['Case', 'Screening (demo rule)', 'Eligible', 'Enriched records used', 'Last recorded (enriched)', 'Last recorded (source)', 'Next due (with enrichment)', 'Status (with enrichment)', 'Enriched records after as-of (left out)', 'Enriched undated records', 'Source of the code'], rows }], notes };
}
const careGapsMid = (p, ctx) => (ctx.mode === 'v3' ? careGapsV3 : careGapsV2)(p, ctx);
const careGapsDated = (p, ctx) => (ctx.mode === 'v5' ? careGapsV5 : careGapsV4)(p, ctx);

// D5b4: Care gaps V1. Text only: the procedure name (`display`, else the narrative cut to 120 characters) is searched for the demo words of each screening procedure
// (whole words, for example mammogram or colonoscopy), with the same simple negation check as the other V1 analytics. Age and sex decide eligibility as in V2 (age today, or on the
// as-of date). No codes and no dates, so no interval, no overdue and no last screening date. "None named" does not show that the screening was not done.
const SCREEN_RE = wordRes(SCREEN_RULES);

async function careGapsV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const pat = new Map(); for (const r of await ctx.query(SQL.p, [ctx.asOf || null])) if (!pat.has(r.patient_id)) pat.set(r.patient_id, r);
  const named = new Map(), namedIds = new Map(), st = new Map(ids.map(id => [id, { neg: 0, other: 0, no: 0 }]));
  for (const r of capRows((await ctx.query(SQL1.pr)).slice().sort(cmpCase), notes, 'procedure')) {
    const t = st.get(r.patient_id); if (!t) continue;
    if (!text(r.label)) { t.no += r.n; continue; }
    const ms = mentionsOf(r.label, SCREEN_RE);
    if (!ms.length) { t.other += r.n; continue; }
    if (ms.every(m => m.neg)) { t.neg += r.n; continue; }
    for (const m of ms) if (!m.neg) { named.set(r.patient_id + '|' + m.c.key, (named.get(r.patient_id + '|' + m.c.key) || 0) + r.n); namedIds.set(r.patient_id + '|' + m.c.key, more(namedIds.get(r.patient_id + '|' + m.c.key), r.ids)); }
  }
  const overview = [], rows = [];
  for (const id of ids) {
    const p = pat.get(id) || {}, t = st.get(id); let el = 0, withNamed = 0, unk = 0;
    for (const rule of SCREEN_RULES) {
      const e = eligibleOf(rule, p.age_years, p.gender), n = named.get(id + '|' + rule.key) || 0;
      if (e === 'yes') { el++; if (n > 0) withNamed++; } else if (e === 'unknown') unk++;
      rows.push(tag([id, rule.label, e, n], ['Procedure', namedIds.get(id + '|' + rule.key)]));
    }
    overview.push([id, p.age_years ?? null, text(p.gender), el, withNamed, el - withNamed, unk, t.neg, t.other, t.no]);
    if (t.neg > 0) notes.push(`${id}: ${t.neg} procedure record(s) mention a screening only after a negation word (such as "no" or "denies"), so they are left out.`);
    if (t.no > 0) notes.push(`${id}: ${t.no} procedure record(s) have no text, so V1 cannot read them (V2 reads their codes).`);
    if (pat.has(id) && (p.age_years === null || p.age_years === undefined)) notes.push(`${id}: no birth date, so age rules cannot be checked.`);
  }
  notes.unshift(`V1 reads text only: the procedure name (else the narrative, cut to 120 characters) is searched for the demo words of each screening procedure, whole words, with a simple check for a negation word just before the match. Eligibility uses the demo age band and sex (age ${ctx.asOf ? 'on ' + ctx.asOf : 'today'}); these are demo rules, not clinical guidance and not a reviewed list. "None named" means no screening named in the text of this data; it does not show that the screening was not done. No codes and no dates, so there is no interval, no overdue and no last screening date (V4 reads dates). Other text is counted, not listed.`);
  return { sections: [
    { id: 'overview', title: 'Care gaps and screening', kind: 'table', cols: ['Case', 'Age (years)', 'Sex', 'Screenings eligible (demo rules)', 'Eligible with a screening named in text', 'Eligible with none named', 'Screenings unknown (age or sex missing)', 'Records with a negated mention (left out)', 'Procedure records with other text', 'Procedure records without text'], rows: overview },
    { id: 'screenings', title: 'Screenings by demo rule', kind: 'table', cols: ['Case', 'Screening (demo rule)', 'Eligible', 'Records naming it'], rows }
  ], notes };
}

// ---- Analytic 11: Case pathway (D6a1: V4 only) ----
// D03g: the first dated, coded record per case and domain (ties: lowest id), so that the pathway events "first coded problem / drug" can be linked.
// Same filters as SQL4N: a real code, a date on or before the as-of date.
const SQL_FIRST = {
  dx: `SELECT DISTINCT ON (patient_id) patient_id, fhir_resource_id AS id, to_char(onset_date::date, 'YYYY-MM-DD') AS d FROM dx WHERE onset_date IS NOT NULL AND ${inAsOf('onset_date')} AND NULLIF(btrim(code), '') IS NOT NULL ORDER BY patient_id, onset_date::date, fhir_resource_id`,
  rx: `SELECT DISTINCT ON (patient_id) patient_id, fhir_resource_id AS id, to_char(prescribed_date::date, 'YYYY-MM-DD') AS d FROM rx WHERE prescribed_date IS NOT NULL AND ${inAsOf('prescribed_date')} AND NULLIF(btrim(medication_code), '') IS NOT NULL ORDER BY patient_id, prescribed_date::date, fhir_resource_id`
};
// Lane events from dates as stored, for the swimlane drawing (row D8c). Lanes: first coded problem, first coded drug (first prescribed date), lab and vital records
// (first and last dated record) and admissions (class code exactly IMP, each start date). Dates only: no cause, no sequence of care is claimed. V2 has no dates and V1
// has no order to read, so only V4 is offered (D6a2).
const LANES = ['Problem', 'Drug', 'Labs', 'Admission'];
// Row L14: the patient journey chart. One swimlane timeline per case, drawn from the events already placed above (same dates, same lanes, same labels):
// nothing new is read, nothing is inferred. Cases with no placed event get no chart. At most JOURNEY_MAX charts.
const JOURNEY_MAX = 20;
function journeySections(ids, events, asOf) {
  const out = [];
  for (const id of ids) {
    const mine = events.filter(e => e[0] === id); if (!mine.length) continue;
    const lanes = LANES.map(name => ({ name, events: mine.filter(e => e[3] === name).map(e => Object.assign({ date: e[2], label: e[4] }, (REFS.get(e) || []).length ? { ref: REFS.get(e) } : {})) })).filter(l => l.events.length);
    if (!lanes.length || out.length >= JOURNEY_MAX) continue;
    out.push(Object.assign({ id: `journey-${out.length + 1}`, title: `Patient journey: ${id}`, kind: 'timeline', pairedWith: 'events', lanes }, asOf ? { asOf } : {}));
  }
  return out;
}
async function pathwayV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { dx: null, rx: null, lo: null, hi: null, adm: new Set(), loIds: [], hiIds: [], admIds: new Map(), dxId: null, rxId: null, after: 0, undated: 0 }]));
  const early = (cur, d) => (d !== null && (cur === null || d < cur) ? d : cur);
  for (const [dom, sql] of [['dx', SQL4N.dx], ['rx', SQL4N.rx]]) {
    for (const r of capRows((await ctx.query(sql, [asOf])).slice().sort(cmpCase), notes, dom === 'dx' ? 'problem' : 'drug')) {
      const t = st.get(r.patient_id); if (!t) continue;
      t.after += r.n_after; t.undated += r.n_undated;
      if (hasCode(r.code) && r.n_asof > 0) t[dom] = early(t[dom], realDate(r.first_date));
    }
  }
  for (const [dom, key] of [['dx', 'dxId'], ['rx', 'rxId']]) {      // D03g: link only a record whose date is the date shown
    for (const r of await ctx.query(SQL_FIRST[dom], [asOf])) {
      const t = st.get(r.patient_id); if (!t || !r.id || realDate(r.d) !== t[dom]) continue;
      if (t[key] === null || r.id < t[key]) t[key] = String(r.id);
    }
  }
  for (const r of capRows((await ctx.query(SQL_OB4)).slice().sort(cmpCase), notes, 'lab and vital')) {
    const t = st.get(r.patient_id); if (!t) continue;
    const d = realDate(r.d);
    if (d === null) { t.undated += r.n; continue; }
    if (asOf !== null && d > asOf) { t.after += r.n; continue; }
    if (t.lo === null || d < t.lo) t.loIds = r.ids || []; else if (d === t.lo) t.loIds = more(t.loIds, r.ids);
    if (t.hi === null || d > t.hi) t.hiIds = r.ids || []; else if (d === t.hi) t.hiIds = more(t.hiIds, r.ids);
    t.lo = early(t.lo, d); if (t.hi === null || d > t.hi) t.hi = d;
  }
  for (const r of capRows((await ctx.query(SQL_EN4)).slice().sort(cmpCase), notes, 'encounter')) {
    const t = st.get(r.patient_id); if (!t) continue;
    const s = realDate(r.s);
    if (s === null) { t.undated += r.n; continue; }
    if (asOf !== null && s > asOf) { t.after += r.n; continue; }
    if (text(r.cls) === 'IMP') { t.adm.add(s); t.admIds.set(s, more(t.admIds.get(s), r.ids)); }
  }
  const overview = [], events = [];
  for (const id of ids) {
    const t = st.get(id), ev = [];
    if (t.dx) ev.push([t.dx, 0, 'First coded problem', ...(t.dxId ? [['Condition', [t.dxId]]] : [])]);
    if (t.rx) ev.push([t.rx, 1, 'First coded drug prescribed', ...(t.rxId ? [['MedicationRequest', [t.rxId]]] : [])]);
    if (t.lo) ev.push([t.lo, 2, 'First lab or vital record', ['Observation', t.loIds]]);
    if (t.hi && t.hi > t.lo) ev.push([t.hi, 2, 'Last lab or vital record', ['Observation', t.hiIds]]);
    for (const s of t.adm) ev.push([s, 3, 'Admission start (class IMP)', ['Encounter', t.admIds.get(s)]]);
    ev.sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1] || cmp(a[2], b[2]));
    ev.forEach((e, i) => events.push(tag([id, i + 1, e[0], LANES[e[1]], e[2], i ? days(ev[i - 1][0], e[0]) : null, days(ev[0][0], e[0])], ...(e[3] ? [e[3]] : []))));
    overview.push([id, ev.length, t.dx, t.rx, t.lo, t.hi, t.adm.size, ev.length ? ev[0][0] : null, ev.length ? ev[ev.length - 1][0] : null, ev.length > 1 ? days(ev[0][0], ev[ev.length - 1][0]) : null, t.after, t.undated]);
    if (t.after > 0) notes.push(`${id}: ${t.after} record(s) are dated after ${asOf}, so they are left out.`);
    if (t.undated > 0) notes.push(`${id}: ${t.undated} record(s) have no usable date; they are counted but cannot be placed in the pathway.`);
  }
  notes.unshift((asOf ? `V4 uses record dates, cut at ${asOf}: records dated after it are left out and counted.` : 'V4 uses record dates. No as-of date was given, so no record is left out for being late.')
    + ' Each lane shows dates as stored: the first coded problem record, the first coded drug prescribed date, the first and last lab or vital record, and each admission start (class code exactly IMP). A first record may be later than the true start. Days are plain date differences; they show order and spacing in the data, not cause or a care plan. Records without a code (problems, drugs) and undated records are not placed (V1 reads text, but text has no order).');
  return { sections: [
    { id: 'overview', title: 'Case pathway', kind: 'table', cols: ['Case', 'Events placed', 'First coded problem', 'First coded drug prescribed', 'First lab or vital record', 'Last lab or vital record', 'Admissions (distinct start dates)', 'First event', 'Last event', 'Days from first to last event', 'Records after as-of (left out)', 'Undated records (not placed)'], rows: overview },
    { id: 'events', title: 'Pathway events in date order', kind: 'table', cols: ['Case', 'Order', 'Date', 'Lane', 'Event', 'Days since previous event', 'Days since first event'], rows: events }
  ].concat(journeySections(ids, events, asOf)), notes };
}

// ---- Analytic 12: What changed since (D6b: V4 only) ----
// Compares the record as of `params.since` (required, YYYY-MM-DD) with the record up to the as-of date (the end; no as-of means no end). Dates only, coded records only:
// a problem or drug is NEW when its first record is after `since`; a drug has NO RECORD SINCE when its last record is on or before `since` (the data has no stop date, so this
// is not a stop); a lab or vital code CHANGED when it has a numeric day after `since`; the value then is the latest day on or before `since`. V1 and V2 have no dates.
function sinceOf(params, asOf) {
  const v = params && params.since;
  if (typeof v !== 'string' || realDate(v) === null) throw new EngineError(400, 'BAD_REQUEST', 'params.since is required: a real date as YYYY-MM-DD.');
  if (asOf && v >= asOf) throw new EngineError(400, 'BAD_REQUEST', 'params.since must be before the as-of date.');
  return v;
}
async function changedV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, since = sinceOf(params, asOf), notes = [], cmpCase = caseOrder(ids), pat = await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, { after: 0, undated: 0, np: 0, nd: 0, stale: 0, nl: 0 }])), prob = [], drug = [];
  for (const [dom, sql, out] of [['dx', SQL4N.dx, prob], ['rx', SQL4N.rx, drug]]) {
    for (const r of capRows((await ctx.query(sql, [asOf])).slice().sort(cmpCase), notes, dom === 'dx' ? 'problem' : 'drug')) {
      const t = st.get(r.patient_id); if (!t) continue;
      t.after += r.n_after; t.undated += r.n_undated;
      const f = realDate(r.first_date), l = realDate(r.last_date); if (!hasCode(r.code) || r.n_asof === 0 || f === null) continue;
      const code = String(r.code), name = (dom === 'dx' ? NAMES.dx : NAMES.rx).get(code) || null;
      if (f > since) { if (dom === 'dx') { t.np++; out.push(tag([r.patient_id, code, text(r.code_system), name, f, days(since, f)], ['Condition', r.ids])); } else { t.nd++; out.push(tag([r.patient_id, 'New since', code, name, f, l], ['MedicationRequest', r.ids])); } }
      else if (dom === 'rx' && l !== null && l <= since) { t.stale++; out.push(tag([r.patient_id, 'No record since', code, name, f, l], ['MedicationRequest', r.ids])); }
    }
  }
  const lab = new Map();
  for (const r of capRows((await ctx.query(SQL_OB4)).slice().sort(cmpCase), notes, 'lab and vital record')) {
    const t = st.get(r.patient_id); if (!t) continue;
    const d = realDate(r.d);
    if (d === null) { t.undated += r.n; continue; }
    if (asOf !== null && d > asOf) { t.after += r.n; continue; }
    if (!hasCode(r.code) || r.v === null || r.v === undefined || !Number.isFinite(Number(r.v))) continue;
    const k = JSON.stringify([r.patient_id, String(r.code), text(r.code_system), text(r.unit)]);
    const e = lab.get(k) || { id: r.patient_id, code: String(r.code), sys: text(r.code_system), unit: text(r.unit), days: new Map() }; lab.set(k, e);
    const x = e.days.get(d) || { sum: 0, n: 0 }; x.sum += Number(r.v) * r.n; x.n += r.n; x.ids = more(x.ids, r.ids); e.days.set(d, x);
  }
  // C7: every dated numeric result up to as-of with its range, flag and the age on its day; the two days compared (then, now) are looked up here in JS
  const allRows = byTest(capRows((await ctx.query(lastDaySql({ all: true }), [asOf])).slice(), notes, 'lab and vital range'));
  const changedRange = (e, then, now) => {
    const k = flagKey(e.id, e.code, e.sys, e.unit), sex = pat.get(e.id) ? pat.get(e.id).gender : null;
    const recs = allRows.get(k) || [], a = then === null ? null : judgeDay(recs.filter(r => r.d === then), e.code, e.unit, sex, ctx), b = judgeDay(recs.filter(r => r.d === now), e.code, e.unit, sex, ctx);
    return rangeCols([...(a ? a.ranges : []), ...b.ranges], [a ? a.flag : null, b.flag]);
  };
  const res = [];
  for (const e of [...lab.values()].sort((a, b) => cmpCase({ patient_id: a.id }, { patient_id: b.id }) || cmp(a.code, b.code) || cmp(a.sys || '', b.sys || '') || cmp(a.unit || '', b.unit || ''))) {
    const ds = [...e.days.keys()].sort(), then = ds.filter(d => d <= since).pop() ?? null, now = ds.filter(d => d > since).pop() ?? null; if (now === null) continue;
    const mean = d => round4(e.days.get(d).sum / e.days.get(d).n), v0 = then === null ? null : mean(then), v1 = mean(now);
    st.get(e.id).nl++; res.push(tag([e.id, e.code, e.sys, (!e.sys || e.sys === T.SYSTEMS.loinc ? LAB_NAMES.get(e.code) : null) || null, e.unit, then, v0, now, v1, v0 === null ? null : round4(v1 - v0) + 0, ds.filter(d => d > since).reduce((a, d) => a + e.days.get(d).n, 0), ...changedRange(e, then, now)], ['Observation', then === null ? [] : e.days.get(then).ids], ['Observation', e.days.get(now).ids]));
  }
  for (const id of ids) {
    const t = st.get(id);
    if (t.after > 0) notes.push(`${id}: ${t.after} record(s) are dated after ${asOf}, so they are left out.`);
    if (t.undated > 0) notes.push(`${id}: ${t.undated} record(s) have no usable date, so they cannot be placed before or after ${since}.`);
  }
  notes.unshift(`V4 compares the record up to ${since} with the record after it${asOf ? ', up to ' + asOf : ' (no as-of date, so no end)'}. Dates only, coded records only. A problem or drug is new when its first record in the source is after ${since}, which may be later than the true start. "No record since" means a drug's last prescribed date is on or before ${since}: the source has no stop date, so this is not proof it was stopped. Results compare the latest numeric day on or before ${since} with the latest day after it, as stored, with no unit conversion; a code with no value before is listed without a change. The last day on or before the since date and the latest day after it are each judged against a reference range for the case\'s sex and its age in whole years on that day (columns "Flag then" and "Flag latest"; a day with several different values gives several flags joined with " / "); no range is applied to the change itself. ${RANGE_NOTE_ORDER} Problem status is not compared (the source keeps only the current status).`);
  return { sections: [
    { id: 'overview', title: `What changed since ${since}`, kind: 'table', cols: ['Case', 'New problems', 'New drugs', 'Drugs with no record since', 'Lab or vital codes with a value since', 'Records after as-of (left out)', 'Undated records (not placed)'], rows: ids.map(id => { const t = st.get(id); return [id, t.np, t.nd, t.stale, t.nl, t.after, t.undated]; }) },
    { id: 'problems', title: 'New problems', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'First recorded', 'Days after the since date'], rows: prob },
    { id: 'drugs', title: 'New drugs and drugs with no record since', kind: 'table', cols: ['Case', 'Change', 'Code', 'Name (demo dictionary)', 'First prescribed', 'Last prescribed'], rows: drug },
    { id: 'results', title: 'Lab and vital results since', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'Unit (as stored)', 'Last day on or before since', 'Value then', 'Latest day since', 'Latest value', 'Change', 'Numeric records since', 'Ref low', 'Ref high', 'Applies to', 'Range source', 'Flag then', 'Flag latest'], rows: res }
  ], notes };
}

// ---- Analytic 13: Data quality of the case (D7a: V2; D7b: V4 and D7c: V1, both further down) ----
// V2 reads codes only: per case and domain, how many records carry a code, and for the domains that store a code system (problems, observations, allergies) whether the system is
// one the demo dictionary knows (`T.SYSTEMS`), another system, or not stated. Medication, procedure and immunization records store no system. A known system says nothing about
// whether the code itself is valid. No text and no dates are read. Allergy codes need the derived columns of the views, so the analytic asks for them (`text`).
const KNOWN_SYS = new Set(Object.values(T.SYSTEMS));
const DQ_DOMAINS = [['dx', 'Problems', 'code', 'code_system'], ['ob', 'Observations', 'code', 'code_system'], ['rx', 'Medications', 'medication_code', null], ['pr', 'Procedures', 'code', null], ['al', 'Allergies', 'code', 'code_system'], ['im', 'Immunizations', 'vaccine_code', null]];
const SQL_DQ2 = Object.fromEntries(DQ_DOMAINS.map(([v, , code, sys]) => [v, `SELECT patient_id, ${sys ? `NULLIF(btrim(${sys}), '')` : 'NULL::text'} AS sys, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE NULLIF(btrim(${code}), '') IS NOT NULL)::int AS n_coded FROM ${v} GROUP BY patient_id${sys ? `, NULLIF(btrim(${sys}), '')` : ''} ORDER BY patient_id${sys ? `, NULLIF(btrim(${sys}), '')` : ''} LIMIT ${MAX_ROWS + 1}`]));
const pct1 = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
async function qualityV2(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, new Map(DQ_DOMAINS.map(([v]) => [v, { n: 0, coded: 0, known: 0, other: 0, none: 0, sys: new Map() }]))])), unknown = [];
  for (const [v, label, , sysCol] of DQ_DOMAINS) {
    for (const r of capRows((await ctx.query(SQL_DQ2[v])).slice().sort(cmpCase), notes, label.toLowerCase())) {
      const t = st.get(r.patient_id); if (!t) continue;
      const d = t.get(v), sys = text(r.sys); d.n += r.n; d.coded += r.n_coded;
      if (!sysCol || r.n_coded === 0) continue;
      if (sys === null) d.none += r.n_coded; else if (KNOWN_SYS.has(sys)) d.known += r.n_coded; else { d.other += r.n_coded; d.sys.set(sys, (d.sys.get(sys) || 0) + r.n_coded); }
    }
  }
  const overview = [], domains = [];
  for (const id of ids) {
    let n = 0, coded = 0, other = 0;
    for (const [v, label, , sysCol] of DQ_DOMAINS) {
      const d = st.get(id).get(v); n += d.n; coded += d.coded; other += d.other;
      domains.push([id, label, d.n, d.coded, d.n - d.coded, pct1(d.coded, d.n), sysCol ? d.known : null, sysCol ? d.other : null, sysCol ? d.none : null]);
      for (const [sys, k] of [...d.sys.entries()].sort((a, b) => cmp(a[0], b[0]))) unknown.push([id, label, sys.length > 255 ? sys.slice(0, 255) : sys, k]);
    }
    overview.push([id, n, coded, n - coded, pct1(coded, n), other]);
  }
  notes.unshift(`V2 reads codes only: a record counts as coded when it has a non-empty code. Code systems are stored for problems, observations and allergies only; medication, procedure and immunization records store a code with no system, so their system columns are empty. A "known" system is one of the ${KNOWN_SYS.size} in the demo dictionary (SNOMED CT, LOINC, RxNorm, CVX); it says nothing about whether the code itself is valid. Coding percentages are of all records of the domain. No record date and no text is read (V4 reads dates, V1 text).`);
  return { sections: [
    { id: 'overview', title: 'Data quality of the case: coding', kind: 'table', cols: ['Case', 'Records', 'Records with a code', 'Records without a code', 'Coded (% of records)', 'Coded records with an unknown code system'], rows: overview },
    { id: 'domains', title: 'Coding by record type', kind: 'table', cols: ['Case', 'Record type', 'Records', 'With a code', 'Without a code', 'Coded (% of records)', 'Coded, known system', 'Coded, other system', 'Coded, no system stated'], rows: domains },
    { id: 'systems', title: 'Code systems not in the demo dictionary (as stored)', kind: 'table', cols: ['Case', 'Record type', 'Code system (as stored)', 'Coded records'], rows: unknown }
  ], notes };
}

// D7b: V4 date quality. Per record type: dated and undated records, impossible dates by plain rules (before 1900, after today, before the case's birth date), records after the as-of date
// (counted, not called wrong), encounters whose end is before the start, and records per calendar year. Allergy dates come from the derived text column as text, so they are read in
// JavaScript (an unreal date counts as unusable), and the birth date rule is not applied to them. A date is never shown for a single record, only years and counts.
const DQ_DATES = [['dx', 'Problems', 'onset_date'], ['ob', 'Observations', 'effective_date'], ['rx', 'Medications', 'prescribed_date'], ['pr', 'Procedures', 'performed_date'], ['en', 'Encounters', 'start_date'], ['im', 'Immunizations', 'occurrence_date']];
const SQL_DQ4 = Object.fromEntries(DQ_DATES.map(([v, , c]) => [v, `SELECT x.patient_id, to_char(x.${c}::date, 'YYYY') AS yr, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE x.${c}::date < DATE '1900-01-01')::int AS ancient, COUNT(*) FILTER (WHERE x.${c}::date > CURRENT_DATE)::int AS future, COUNT(*) FILTER (WHERE $2::date IS NOT NULL AND x.${c}::date > $2::date)::int AS after_asof, COUNT(*) FILTER (WHERE x.${c}::date >= DATE '1900-01-01' AND x.${c}::date < (SELECT MIN(b.birth_date::date) FROM p b WHERE b.patient_id = x.patient_id))::int AS before_birth, ${v === 'en' ? 'COUNT(*) FILTER (WHERE x.end_date IS NOT NULL AND x.start_date IS NOT NULL AND x.end_date::date < x.start_date::date)::int' : '0::int'} AS end_before FROM ${v} x GROUP BY x.patient_id, to_char(x.${c}::date, 'YYYY') ORDER BY x.patient_id, to_char(x.${c}::date, 'YYYY') LIMIT ${MAX_ROWS + 1}`]));
const SQL_DQ4AL = `SELECT patient_id, recorded_date AS d, COUNT(*) FILTER (WHERE $2::date IS NULL OR TRUE)::int AS n FROM al GROUP BY patient_id, recorded_date ORDER BY patient_id, recorded_date LIMIT ${MAX_ROWS + 1}`;
async function qualityV4(params, ctx) {
  const ids = ctx.cases, asOf = ctx.asOf || null, notes = [], cmpCase = caseOrder(ids), today = ctx.today || new Date().toISOString().slice(0, 10); await patients(ctx, notes);
  const blank = () => ({ n: 0, dated: 0, undated: 0, unusable: 0, ancient: 0, future: 0, after: 0, birth: 0, endBad: 0, years: new Map() });
  const st = new Map(ids.map(id => [id, new Map([...DQ_DATES.map(x => x[0]), 'al'].map(v => [v, blank()]))]));
  for (const [v, label] of DQ_DATES) {
    for (const r of capRows((await ctx.query(SQL_DQ4[v], [asOf])).slice().sort(cmpCase), notes, label.toLowerCase())) {
      const d = st.get(r.patient_id) && st.get(r.patient_id).get(v); if (!d) continue;
      d.n += r.n; d.ancient += r.ancient; d.future += r.future; d.after += r.after_asof; d.birth += r.before_birth; d.endBad += r.end_before;
      if (text(r.yr) === null) d.undated += r.n; else { d.dated += r.n; d.years.set(r.yr, (d.years.get(r.yr) || 0) + r.n); }
    }
  }
  for (const r of capRows((await ctx.query(SQL_DQ4AL, [asOf])).slice().sort(cmpCase), notes, 'allergies')) {
    const d = st.get(r.patient_id) && st.get(r.patient_id).get('al'); if (!d) continue; d.n += r.n;
    const x = text(r.d);
    if (x === null) { d.undated += r.n; continue; }
    if (realDate(x) === null) { d.unusable += r.n; continue; }
    d.dated += r.n; d.years.set(x.slice(0, 4), (d.years.get(x.slice(0, 4)) || 0) + r.n);
    if (x < '1900-01-01') d.ancient += r.n; if (x > today) d.future += r.n; if (asOf !== null && x > asOf) d.after += r.n;
  }
  const labels = Object.fromEntries([...DQ_DATES, ['al', 'Allergies']].map(([v, l]) => [v, l])), overview = [], domains = [], years = [];
  for (const id of ids) {
    let n = 0, dated = 0, bad = 0;
    for (const v of [...DQ_DATES.map(x => x[0]), 'al']) {
      const d = st.get(id).get(v), imp = d.ancient + d.future + d.birth + d.endBad; n += d.n; dated += d.dated; bad += imp;
      domains.push([id, labels[v], d.n, d.dated, d.undated, v === 'al' ? d.unusable : null, pct1(d.dated, d.n), d.ancient, d.future, v === 'al' ? null : d.birth, d.after, v === 'en' ? d.endBad : null]);
      for (const [y, k] of [...d.years.entries()].sort((a, b) => cmp(a[0], b[0]))) years.push([id, labels[v], y, k]);
    }
    overview.push([id, n, dated, n - dated, pct1(dated, n), bad]);
  }
  notes.unshift(`V4 reads record dates only (no text, no code). Impossible dates follow plain rules: before 1900, after today (${today}), before the case's birth date (not checked for allergies), and an encounter that ends before it starts; a record can break more than one rule, so the rule counts can add up to more than the records. Records dated after the as-of date${asOf ? ` (${asOf})` : ' (none given)'} are counted apart, not called wrong. Undated records have no date at all; allergy records can also carry a date that is not a real date ("unusable"). Dated percentages are of all records of the type. Years count dated records by calendar year, including impossible ones, and an encounter is placed by its start date.`);
  return { sections: [
    { id: 'overview', title: 'Data quality of the case: dates', kind: 'table', cols: ['Case', 'Records', 'Dated records', 'Records without a usable date', 'Dated (% of records)', 'Impossible-date findings (all rules)'], rows: overview },
    { id: 'domains', title: 'Date quality by record type', kind: 'table', cols: ['Case', 'Record type', 'Records', 'Dated', 'Undated', 'Date not a real date (allergies)', 'Dated (% of records)', 'Before 1900', 'After today', 'Before birth date', 'After as-of date', 'Encounters ending before start'], rows: domains },
    { id: 'years', title: 'Dated records per calendar year', kind: 'table', cols: ['Case', 'Record type', 'Year', 'Records'], rows: capRows(years, notes, 'year') }
  ], notes };
}

// D7c: V1 narrative coverage. Text only: per record type, how many records have a name (the `display` column) and how many have a narrative (the `note` column, tags removed, cut at
// 400 characters); no code, no date and no text content is shown, only counts. Only problems, observations, medications, procedures and encounters have text columns in the views;
// allergy and immunization records have none, so they are not rated here.
const DQ_TEXT = [['dx', 'Problems'], ['ob', 'Observations'], ['rx', 'Medications'], ['pr', 'Procedures'], ['en', 'Encounters']];
const SQL_DQ1 = Object.fromEntries(DQ_TEXT.map(([v]) => [v, `SELECT patient_id, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE NULLIF(btrim(display), '') IS NOT NULL)::int AS n_name, COUNT(*) FILTER (WHERE NULLIF(btrim(note), '') IS NOT NULL)::int AS n_note, COUNT(*) FILTER (WHERE NULLIF(btrim(display), '') IS NOT NULL AND NULLIF(btrim(note), '') IS NOT NULL)::int AS n_both FROM ${v} GROUP BY patient_id ORDER BY patient_id LIMIT ${MAX_ROWS + 1}`]));
async function qualityV1(params, ctx) {
  const ids = ctx.cases, notes = [], cmpCase = caseOrder(ids); await patients(ctx, notes);
  const st = new Map(ids.map(id => [id, new Map(DQ_TEXT.map(([v]) => [v, { n: 0, name: 0, note: 0, both: 0 }]))]));
  for (const [v, label] of DQ_TEXT) {
    for (const r of capRows((await ctx.query(SQL_DQ1[v])).slice().sort(cmpCase), notes, label.toLowerCase())) {
      const d = st.get(r.patient_id) && st.get(r.patient_id).get(v); if (!d) continue;
      d.n += r.n; d.name += r.n_name; d.note += r.n_note; d.both += r.n_both;
    }
  }
  const overview = [], domains = [];
  for (const id of ids) {
    let n = 0, name = 0, note = 0, none = 0;
    for (const [v, label] of DQ_TEXT) {
      const d = st.get(id).get(v), neither = d.n - d.name - d.note + d.both; n += d.n; name += d.name; note += d.note; none += neither;
      domains.push([id, label, d.n, d.name, d.note, d.both, neither, pct1(d.n - neither, d.n)]);
    }
    overview.push([id, n, name, note, none, pct1(n - none, n)]);
  }
  notes.unshift('V1 reads text only: a record has a name when its display text is not empty and a narrative when its note (tags removed, first 400 characters) is not empty. No code, date or text is shown, only counts. Allergy and immunization records have no text columns in the views, so they are not rated here (V2 and V4 count them). "With any text" is the share of records with a name or a narrative.');
  return { sections: [
    { id: 'overview', title: 'Data quality of the case: text', kind: 'table', cols: ['Case', 'Records rated (problems, observations, medications, procedures, encounters)', 'With a name', 'With a narrative', 'With neither', 'With any text (% of records)'], rows: overview },
    { id: 'domains', title: 'Text coverage by record type', kind: 'table', cols: ['Case', 'Record type', 'Records', 'With a name', 'With a narrative', 'With both', 'With neither', 'With any text (% of records)'], rows: domains }
  ], notes };
}

// ---- G3b6: Case snapshot V3 and V5 = V2 and V4 plus APPROVED ENRICHMENT (domains dx, rx, al), counted beside the source counts, never merged ----
// Source tables are those of V2 and V4. Records with no source code and an approved, confirmed decision are listed in one `enriched` section. V3 reads no date;
// V5 shows the record's own dates for problems and drugs. As in the V4 snapshot, allergies are listed without dates. Enrichment never adds a date.
async function snapshotEnriched(params, ctx, dated) {
  const out = await (dated ? snapshotV4 : snapshotV2)(params, ctx), ids = ctx.cases, asOf = ctx.asOf || null, notes = out.notes.slice(), cmpCase = caseOrder(ids);
  const per = new Map(ids.map(id => [id, [0, 0, 0]])), gone = new Map(ids.map(id => [id, 0])), rows = [];
  const kinds = [['Problem', dated ? SQL_DXE4 : SQL_DXE3, dated, 'enriched problem'], ['Drug', dated ? SQL_RXE5 : SQL_RXE3, dated, 'enriched drug'], ['Allergy', SQL_ALE3, false, 'enriched allergy']];
  for (let k = 0; k < kinds.length; k++) {
    const [kind, sql, hasDates, label] = kinds[k];
    for (const r of capRows((await ctx.query(sql, hasDates ? [asOf] : undefined)).slice().sort(cmpCase), notes, label)) {
      const c = per.get(r.patient_id); if (!c || !hasCode(r.code)) continue;
      if (hasDates && r.n_asof + r.n_undated === 0) { gone.set(r.patient_id, gone.get(r.patient_id) + 1); continue; }
      c[k] += k === 2 ? r.n : 1;                                   // problems and drugs count codes, allergies count records (as the source columns do)
      const base = [r.patient_id, kind, String(r.code), text(r.code_system), text(r.display)];
      const row = dated ? [...base, hasDates ? r.first_date || null : null, hasDates ? r.last_date || null : null, hasDates ? r.n_asof : r.n, hasDates ? r.n_undated : null, 'enriched'] : [...base, r.n, 'enriched'];
      rows.push(tagEnriched(row, [['Condition', 'MedicationRequest', 'AllergyIntolerance'][k], r.ids]));
    }
  }
  rows.sort((a, b) => cmpCase({ patient_id: a[0] }, { patient_id: b[0] }));   // stable: kind, then code order, is kept within a case
  for (const id of ids) {
    if (per.get(id).some(n => n > 0)) notes.push(`${id}: approved enrichment adds ${per.get(id)[0]} problem code(s), ${per.get(id)[1]} drug code(s) and ${per.get(id)[2]} allergy record(s); they are counted apart from the source codes.`);
    if (gone.get(id) > 0) notes.push(`${id}: ${gone.get(id)} enriched problem or drug code(s) have records only after ${asOf}, so they are left out.`);
  }
  const m = dated ? 'V5' : 'V3', base = dated ? 'V4' : 'V2';
  notes.unshift(`${m} is ${base} (source codes, unchanged) plus enriched counts beside the source counts (not merged) and one table of enriched codes. ENRICHED: a code from an approved, confirmed decision of the Code review box, given to a record that has no code in the source. It is not source data. ${dated ? 'Problem and drug dates are the records\' own (cut at the as-of date); allergies are listed without dates, as in V4; enrichment never adds a date.' : 'No record dates are read.'}`);
  const ov = out.sections[0], cols = dated ? ['Case', 'Kind', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'First recorded', 'Last recorded', 'Records', 'Undated records', 'Source of the code'] : ['Case', 'Kind', 'Code (enriched)', 'System (enriched)', 'Name (from the decision)', 'Records', 'Source of the code'];
  return { sections: [{ ...ov, cols: [...ov.cols, 'Enriched problem codes', 'Enriched drug codes', 'Enriched allergy records'], rows: ov.rows.map(r => [...r, ...(per.get(r[0]) || [0, 0, 0])]) }, ...out.sections.slice(1),
    { id: 'enriched', title: 'Records coded by enrichment (not in the source)', kind: 'table', cols, rows }], notes };
}
const snapshotV3 = (p, ctx) => snapshotEnriched(p, ctx, false), snapshotV5 = (p, ctx) => snapshotEnriched(p, ctx, true);
const snapshotMid = (p, ctx) => (ctx.mode === 'v3' ? snapshotV3 : snapshotV2)(p, ctx);
const snapshotDated = (p, ctx) => (ctx.mode === 'v5' ? snapshotV5 : snapshotV4)(p, ctx);

const ANALYTICS = [
  { id: 'case-snapshot', title: 'Case snapshot', version: '5', text: ['v1', 'v2', 'v4'], enrich: ['dx', 'rx', 'al'], v1: snapshotV1, v3: snapshotMid, v4: snapshotDated },
  { id: 'problem-list', title: 'Problem list and chronology', version: '2', text: ['v1', 'v4'], enrich: ['dx'], v1: problemsV1, v3: problemsMid, v4: problemsDated },
  { id: 'comorbidity-burden', title: 'Comorbidity and burden', version: '2', text: ['v1', 'v4'], enrich: ['dx'], v1: comorbidV1, v3: comorbMid, v4: comorbDated },
  { id: 'medication-history', title: 'Medication history', version: '2', text: ['v1', 'v4'], enrich: ['rx'], v1: medsV1, v3: medsMid, v4: medsDated },
  { id: 'medication-safety', title: 'Medication safety', version: '3', text: ['v1', 'v2', 'v4'], enrich: ['rx', 'al'], v1: safetyV1, v3: safetyMid, v4: safetyDated },
  { id: 'allergy-profile', title: 'Allergy profile', version: '4', text: ['v2', 'v4'], enrich: ['al'], v1: allergyV1, v3: allergyMid, v4: allergyDated },
  { id: 'lab-trends', title: 'Lab and vital trends', version: '7', text: ['v1', 'v2', 'v4'], enrich: ['ob'], v1: labsV1, v3: labsMid, v4: labsDated },
  { id: 'chronic-control', title: 'Chronic disease control', version: '3', text: ['v1'], ranges: ['v4'], enrich: ['dx', 'ob'], v1: controlV1, v3: controlMid, v4: controlDated },
  { id: 'encounter-history', title: 'Encounter history', version: '3', text: ['v1'], v1: encountersV1, v3: encountersV2, v4: encountersV4 },
  { id: 'care-gaps', title: 'Care gaps and screening', version: '4', text: ['v1'], enrich: ['pr'], v1: careGapsV1, v3: careGapsMid, v4: careGapsDated },
  { id: 'case-pathway', title: 'Case pathway', version: '1', v4: pathwayV4 },
  { id: 'what-changed', title: 'What changed since', version: '2', ranges: ['v4'], v4: changedV4 },
  { id: 'data-quality', title: 'Data quality of the case', version: '3', text: ['v1', 'v2', 'v4'], v1: qualityV1, v3: qualityV2, v4: qualityV4 },
  ...require('./case-dm-htn').ANALYTICS,            // DM2 / HTN analytics (PLAN_DM2_HTN_SYNTHETIC_AND_ANALYTICS.md, Part 2)
  ...require('./case-ckd').ANALYTICS                // CKD analytic (ckd-staging)
];

// D03: analytics whose rows carry source references. Later tasks (D03c) add the rest.
const LINKED = new Set(['case-snapshot', 'problem-list', 'comorbidity-burden', 'chronic-control', 'care-gaps', 'encounter-history', 'case-pathway', 'what-changed', 'medication-history', 'medication-safety', 'allergy-profile', 'lab-trends']);
// D04c: `explain` for the per-case summary tables, care gaps and data quality. Text and counts only; no record values. These tables hold counts, so the
// explanation says what was counted and what was searched instead of linking one record. V3 / V5 are left alone (enrichment keeps its own sections).
const EX_TYPES = { 'case-snapshot': ['Condition', 'MedicationRequest', 'AllergyIntolerance'], 'problem-list': ['Condition'], 'comorbidity-burden': ['Condition'], 'medication-history': ['MedicationRequest'],
  'medication-safety': ['MedicationRequest'], 'allergy-profile': ['AllergyIntolerance'], 'lab-trends': ['Observation'], 'chronic-control': ['Condition', 'Observation'], 'encounter-history': ['Encounter'],
  'care-gaps': ['Procedure'], 'case-pathway': ['Condition', 'MedicationRequest', 'Observation', 'Encounter'], 'what-changed': ['Condition', 'MedicationRequest', 'Observation'],
  'data-quality': ['Condition', 'Observation', 'MedicationRequest', 'Procedure', 'Encounter', 'AllergyIntolerance'] };
const EX_MODE = { v1: 'V1 reads text only, so only text and counts of text are used.', v2: 'V2 reads codes and counts, and shows no date.', v4: 'V4 reads dates as stored; records after the as-of date, and records with no usable date, are counted in their own columns.' };
const EX_DQ = { overview: 'One row per case: all records of the case counted once per quality measure; a percentage is the count divided by the records of that case.',
  domains: 'One row per case and record type: each record is counted once under its record type.', years: 'One row per case, record type and calendar year of the record date; only records with a real date are counted.' };
function explainFor(id, mode, sec, ctx) {
  const types = EX_TYPES[id]; if (!types || !EX_MODE[mode]) return null;
  const to = (ctx && ctx.asOf) || null;
  if (id === 'care-gaps' && sec === 'screenings') {
    const codes = [...new Set(Object.values(T.SCREENINGS).map(d => T.PROCEDURES && T.PROCEDURES[d.proc] && T.PROCEDURES[d.proc].code).filter(Boolean).map(String))];
    return { rule: 'One row per case and demo screening rule. A screening counts as recorded only when a procedure record of this case has one of the listed codes (or, in V1, names it in text); no record means "not found in the data", not "not done". ' + EX_MODE[mode], searched: { types: ['Procedure'], ...(mode === 'v1' ? {} : { codes }), ...(mode === 'v4' ? { to } : {}) } };
  }
  if (id === 'data-quality' && EX_DQ[sec]) return { rule: EX_DQ[sec] + ' ' + EX_MODE[mode], searched: { types, ...(mode === 'v4' ? { to } : {}) } };
  if (sec === 'overview') return { rule: 'One row per case. Each number counts the records of that case in the selected batch, with the filter named in its column heading, so it is a count and no single source record is linked. ' + EX_MODE[mode], searched: { types, ...(mode === 'v4' ? { to } : {}) } };
  return null;
}
const explained = (id, fn) => async (params, ctx) => { const out = await fn(params, ctx); const mode = ctx && ctx.mode; if (!EX_MODE[mode]) return out;   // V3 / V5 keep their own sections
  return { ...out, sections: out.sections.map(x => { if (x.kind !== 'table' || x.explain !== undefined) return x; const e = explainFor(id, mode, x.id, ctx); return e ? { ...x, explain: e } : x; }) }; };
const withRefs = a => { const b = LINKED.has(a.id) ? { ...a, ...Object.fromEntries(['v1', 'v3', 'v4'].filter(f => a[f]).map(f => [f, linked(a[f])])) } : a; return { ...b, ...Object.fromEntries(['v1', 'v3', 'v4'].filter(f => b[f]).map(f => [f, explained(a.id, b[f])])) }; };

function registerAll(engine) {
  if (!engine || typeof engine.register !== 'function') throw new Error('registerAll needs an engine with register()');
  // HC3: "include subtypes" is for the analytics that search the built-in codes only; DM2 / HTN, CKD and profile ones have their own lists and stay exact.
  const ownLists = new Set([...require('./case-dm-htn').ANALYTICS, ...require('./case-ckd').ANALYTICS].map(a => a.id));
  for (const a of ANALYTICS) engine.register(withRefs({ ...a, subtypes: !ownLists.has(a.id) }));
  const fromProfiles = () => require('./case-profile-analytic').analytics().map(withRefs);   // S13.08a: one per profile that carries an `analytic` block
  if (engine.setExtra) engine.setExtra(fromProfiles);                                        // L3: read on each call, not once at start
  else for (const a of fromProfiles()) engine.register(a);
  if (engine.setGate) engine.setGate(() => require('./disease-profile').usable().isHidden);   // S13.06c3: a removed disease hides its analytics
}

module.exports = { ANALYTICS, MAX_ROWS, registerAll, rangeFor, AGE_AT, snapshotV1, snapshotV2, snapshotV3, snapshotV4, snapshotV5, problemsV1, problemsV2, problemsV3, problemsV4, problemsV5, comorbidV1, comorbidV2, comorbidV3, comorbidV4, comorbidV5, medsV1, medsV2, medsV3, medsV4, medsV5, safetyV1, safetyV2, safetyV3, safetyV4, safetyV5, allergyV1, allergyV2, allergyV3, allergyV4, allergyV5, labsV1, labsV2, labsV3, labsV4, labsV5, controlV1, controlV2, controlV3, controlV4, controlV5, MEASURES, condOf, encountersV1, encountersV2, encountersV4, careGapsV1, careGapsV2, careGapsV3, careGapsV4, careGapsV5, pathwayV4, changedV4, qualityV1, qualityV2, qualityV4, SCREEN_RULES, eligibleOf, addYears };

module.exports.selftest = async () => {
  const assert = require('assert'), A = require('./case-analytics');
  for (const a of ANALYTICS) { const v = A.validateAnalytic(a); assert.ok(v.ok, a.id + ': ' + v.errors.join('; ')); }
  // C4: range resolver (reviewer first, then the source range on the result, the source flag, the demo default; unit and person matter)
  {
    const ctx0 = { labRanges: { ranges: [{ code: '718-7', unit: 'g/dL', low: 13, high: 17, sex: 'M', ageMin: 18, ageMax: null }], useDemo: true } };
    assert.strictEqual(rangeFor({ code: '718-7', unit: 'g/dL' }, { sex: 'male', ageYears: 40 }, ctx0).source, 'reviewer');
    assert.strictEqual(rangeFor({ code: '718-7', unit: 'g/dL' }, { sex: 'male', ageYears: 40 }, ctx0).low, 13);
    assert.strictEqual(rangeFor({ code: '718-7', unit: 'g/dL' }, { gender: 'female', ageYears: 40 }, ctx0).source, 'demo default', 'a men-only reviewer range is not used for a woman');
    assert.strictEqual(rangeFor({ code: '718-7', unit: 'g/dL', ref_low: 11, ref_high: 16 }, { sex: 'female', ageYears: 40 }, ctx0).source, 'source range');
    assert.strictEqual(rangeFor({ code: '718-7', unit: 'g/dL', flag: 'H' }, null, { labRanges: { ranges: [], useDemo: true } }).source, 'source flag');
    assert.strictEqual(rangeFor({ code: '718-7', unit: 'g/L' }, { sex: 'male', ageYears: 40 }, ctx0).unitMismatch, true, 'a result in another unit is not judged');
    assert.strictEqual(rangeFor({ code: '718-7', unit: 'g/dL' }, {}, { labRanges: { ranges: [], useDemo: false } }).source, 'no range', 'demo defaults off');
    assert.strictEqual(rangeFor({ code: '718-7', unit: 'g/dL' }, {}, undefined).source, 'demo default', 'no ctx = demo defaults on, no reviewer ranges');
    const age = AGE_AT('ob.effective_date'); assert.ok(/birth_date/.test(age) && !/\$\d/.test(age) && /::int END$/.test(age), 'whole years, no parameters; the birth date is only used inside the expression');
  }
  for (const a of ANALYTICS) { const m = A.modesOf(a); assert.ok(['case-pathway', 'what-changed'].includes(a.id) ? m.join() === 'v4' : m.length >= 2 && m.every((x, i) => x === (['case-snapshot', 'problem-list', 'comorbidity-burden', 'medication-history', 'medication-safety', 'allergy-profile', 'lab-trends', 'chronic-control', 'care-gaps'].includes(a.id) ? ['v1', 'v2', 'v3', 'v4', 'v5'] : ['v1', 'v2', 'v4'])[i]), a.id + ': modes ' + m); }
  const rows = { p: [{ patient_id: 'p1', gender: 'female', age_years: 41 }], dx: [{ patient_id: 'p1', code: '44054006', code_system: 'http://snomed.info/sct', n: 2 }, { patient_id: 'p1', code: null, code_system: null, n: 1 }], rx: [], al: [] };
  const query = async sql => rows[Object.keys(SQL).find(k => SQL[k] === sql)];
  const out = await snapshotV2({}, { cases: ['p1'], asOf: null, query });
  const res = { provider: 'case-analytics', runId: 'r', mode: 'v2', scope: { cases: ['p1'], asOf: null }, sections: out.sections, notes: out.notes, evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  assert.ok(A.validateResult(res).ok, A.validateResult(res).errors.join('; '));
  assert.deepStrictEqual(out.sections[0].rows[0], ['p1', 41, 'female', 1, 1, 0, 0, 0]);
  assert.strictEqual(out.sections[1].rows[0][3], 'Diabetes mellitus type 2');
  const r4 = { p: rows.p, dx: [{ patient_id: 'p1', code: '44054006', code_system: 'http://snomed.info/sct', n_asof: 1, n_active: 1, n_undated: 1, n_after: 2, first_date: '2020-01-05', last_date: '2020-01-05' }, { patient_id: 'p1', code: '999', code_system: null, n_asof: 0, n_undated: 0, n_after: 1, first_date: null, last_date: null }], rx: [], en: [{ patient_id: 'p1', last_date: '2025-06-01' }], al: [] };
  const q4 = async sql => r4[Object.keys(SQL4).find(k => SQL4[k] === sql) || 'p'] || r4.al;
  const o4 = await snapshotV4({}, { cases: ['p1'], asOf: '2025-12-31', query: async (sql, v) => (sql === SQL.al ? [] : sql === SQL.p ? r4.p : q4(sql, v)) });
  assert.deepStrictEqual(o4.sections[0].rows[0], ['p1', 41, 'female', 1, 0, 0, 0, 0, '2025-06-01', 3, 1]);
  assert.deepStrictEqual(o4.sections[1].rows, [['p1', '44054006', 'http://snomed.info/sct', 'Diabetes mellitus type 2', 1, '2020-01-05', '2020-01-05', 1, 'active']]);
  assert.ok(o4.notes.some(n => /1 coded problem\(s\) and 0 coded drug\(s\) have records only after 2025-12-31/.test(n)));
  const r1 = { p: rows.p, dx: [{ patient_id: 'p1', label: 'type 2 diabetes', source: 'name', n: 2 }, { patient_id: 'p1', label: 'seen for cough', source: 'narrative', n: 1 }, { patient_id: 'p1', label: null, source: 'narrative', n: 3 }], rx: [], al: [{ patient_id: 'p1', substance: 'penicillin', reaction: 'rash', severity: 'mild', n: 1 }] };
  const o1 = await snapshotV1({}, { cases: ['p1'], asOf: null, query: async sql => (sql === SQL.p ? r1.p : r1[Object.keys(SQL1).find(k => SQL1[k] === sql)]) });
  assert.deepStrictEqual(o1.sections[0].rows[0], ['p1', 41, 'female', 2, 3, 0, 0, 1]);
  assert.deepStrictEqual(o1.sections[1].rows, [['p1', 'seen for cough', 'narrative', 1], ['p1', 'type 2 diabetes', 'name', 2]]);
  assert.ok(!/44054006/.test(JSON.stringify(o1)), 'V1 shows no code');
  const pv = await problemsV4({}, { cases: ['p1'], asOf: '2025-12-31', query: async sql => (sql === SQL.p ? r4.p : r4.dx) });
  assert.deepStrictEqual(pv.sections[1].rows[0], ['p1', 1, '44054006', 'http://snomed.info/sct', 'Diabetes mellitus type 2', '2020-01-05', '2020-01-05', 1, 1, 'active', 2187]);
  console.log('case-catalog selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
