'use strict';
// DM2 / HTN analytics (PLAN_DM2_HTN_SYNTHETIC_AND_ANALYTICS.md, Part 2). Tasks 2.1-2.10: constants, shared helpers, `dm2-hba1c-control`, `dm2-treatment`, `dm2-screening`, `dm2-safety`, `dm2-complications`, `htn-bp-control`, `htn-treatment`, `htn-safety`, `htn-risk-followup` and `dm2-htn-bundle`.
// DEMO THRESHOLDS, CLINICIAN REVIEW NEEDED (CD-8). As in `chronic-control`, no value is put in a band unless params.demoThresholds is true.
// Modes: V1 text only; V2 codes without dates; V4 codes with record dates, cut at the as-of date. Reads only through ctx.query over the case views.
// This file does not require case-catalog.js (the catalog requires this file). Codes are representative demo codes.
// Self-test:  node case-dm-htn.js --selftest

const T = require('./terminology');
const { EngineError } = require('./case-analytics');
// C8: the normal band of a lab trend chart. Only a range that is the same for everyone is drawn (a reviewer range or the labelled built-in demo default, per code and unit):
// the cases in one chart can differ in sex and age, and a range limited to a sex or an age band is never guessed for them. No range, or one that needs sex or age: no band.
const LRNG = require('./lab-ranges');
function bandFor(ctx, lab) {
  const cfg = (ctx && ctx.labRanges) || { ranges: [], useDemo: true };
  const r = LRNG.resolveRange({ code: lab.code, unit: lab.unit, reviewer: cfg.ranges, useDemo: cfg.useDemo });
  if (!r || (r.source !== 'reviewer' && r.source !== 'demo default') || r.sex || r.ageMin != null || r.ageMax != null || (r.low == null && r.high == null)) return undefined;
  return { low: r.low, high: r.high, label: `${r.source === 'demo default' ? LRNG.SEED_NOTE : 'range set by a reviewer'}; range for everyone` };
}

// ---- Demo thresholds (editable) ----
const R = require('./case-rules');
const THRESHOLDS = {
  hba1cBands: [                                   // read in order; the first match wins. Edges come from the shared rule pack; 9.0 stays in the 8.0 band (inclusive)
    { label: '<7.0', test: v => v < R.value('dm2', 'hba1cBand1') },
    { label: '7.0 to <8.0', test: v => v < R.value('dm2', 'hba1cBand2') },
    { label: '8.0 to 9.0', test: v => v <= R.value('dm2', 'hba1cBand3') },
    { label: '>9.0', test: () => true }
  ],
  trendPoints: 4,                                 // trend looks at the last N result days
  trendDelta: 0.5,                                // HbA1c points: a smaller change (last minus first) is called "stable"
  target: R.value('dm2', 'hba1cGoal'),                                    // default individual HbA1c target (%): at or below is on target
  targetRelaxed: R.value('dm2', 'hba1cGoalRelaxed'),                             // used at age relaxedAge+ or with advanced CKD
  relaxedAge: R.value('dm2', 'relaxedAge'),
  advancedCkdEgfr: R.value('dm2', 'advancedCkdEgfr'),                            // latest eGFR below this counts as advanced CKD
  inertiaMinDays: R.value('dm2', 'inertiaMinDays'),                             // after the second above-target result: no change before this is "too early to judge"
  inertiaMaxDays: R.value('dm2', 'inertiaMaxDays'),                            // a change up to this many days after it counts as a response
  screenDays: 365,                                // annual screening: a record this close to the as-of date is "done"
  recentRxDays: 365,                              // "recorded recently": a medication record this close to the as-of date
  metforminStopEgfr: R.value('dm2', 'metforminStopEgfr'),                          // metformin: latest eGFR below this is contraindicated
  metforminReviewEgfr: R.value('dm2', 'metforminReviewEgfr'),                        // metformin: latest eGFR below this (and at or above the line above) needs a dose review
  hypoHba1c: R.value('dm2', 'hypoHba1c'),                                 // insulin / sulfonylurea with a latest HbA1c below this (%) in the risk groups below is flagged
  hypoAge: R.value('dm2', 'hypoAge'),                                    // risk group: this age or older (or CKD)
  ckdEgfr: R.value('dm2', 'ckdEgfr')                                     // CKD for the safety checks: coded, or latest eGFR below this
};
const NOT_ENOUGH = 'not enough coded data';
const MAX_ROWS = 2000;

// ---- Concepts ----
const ICD10 = 'http://hl7.org/fhir/sid/icd-10-cm';
const LAB = { hba1c: T.LABS.hba1c };
const CONDITION = { dm2: { snomed: T.CONDITIONS.diabetes.code, icd10: /^E11(\.|$)/, terms: T.CONDITIONS.diabetes.terms } };
const med = (code, terms) => ({ code, terms });
const fromT = k => med(T.MEDICATIONS[k].code, T.MEDICATIONS[k].terms);
const DRUG_CLASSES = {
  metformin: [fromT('metformin')],
  sulfonylurea: [med('310488', ['glipizide', 'glucotrol', 'sulfonylurea'])],
  dpp4: [med('665033', ['sitagliptin', 'januvia'])],
  sglt2i: [med('1545653', ['empagliflozin', 'jardiance', 'sglt2 inhibitor'])],
  glp1ra: [med('1551291', ['dulaglutide', 'trulicity', 'glp-1 agonist'])],
  insulin: [fromT('insulin_glargine')],
  acei: [fromT('lisinopril')],
  arb: [fromT('losartan')],
  ccb: [fromT('amlodipine')],
  thiazide: [med('310798', ['hydrochlorothiazide', 'hctz', 'thiazide'])],
  betablocker: [med('866427', ['metoprolol', 'toprol', 'beta blocker'])],
  statin: [fromT('atorvastatin')],
  aspirin: [fromT('aspirin')],
  mra: [med('313096', ['spironolactone', 'aldactone', 'eplerenone'])],      // demo code, verify before real use
  loop: [fromT('furosemide')]
};

// ---- Helpers ----
const hasText = v => typeof v === 'string' && v.trim() !== '';
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = terms => new RegExp('\\b(?:' + terms.map(reEsc).join('|') + ')(?![a-z0-9])', 'i');
const NEGATED = /\b(?:no|not|denies|denied|without|negative for|ruled out)\s+(?:\w+\s+){0,2}$/i;
// First mention of any term that has no negation word just before it: the text after the mention, else null.
function mention(label, terms) {
  const s = String(label || ''), re = new RegExp(wordRe(terms).source, 'gi'); let m;
  while ((m = re.exec(s))) if (!NEGATED.test(s.slice(0, m.index))) return s.slice(m.index + m[0].length);
  return null;
}
// A number written straight after a test word, with its unit if written.
function writtenValue(after) {
  const m = /^[\s:=-]*(?:(?:is|was|of|at)\s+)*(\d{1,4}(?:\.\d{1,3})?)(?![\d/-]|\.\d)(?!\s*(?:days?|weeks?|months?|years?)\b)(?:\s*(%|mmol\/mol|mg\/dl|mmol\/l))?/i.exec(after);
  return m ? { value: Number(m[1]), unit: m[2] || null } : null;
}
const normUnit = u => String(u ?? '').toLowerCase().replace(/[^a-z0-9/%]/g, '');
const sameUnit = (u, lab) => hasText(u) && normUnit(u) === normUnit(lab.unit);
const isLab = (r, lab) => hasText(r.code) && r.code.trim() === lab.code && (!r.code_system || r.code_system === T.SYSTEMS.loinc);
const hasCondition = (r, c) => {
  if (!hasText(r.code)) return false;
  const code = r.code.trim();
  if (r.code_system === ICD10) return c.icd10.test(code);
  return code === c.snomed && (!r.code_system || r.code_system === T.SYSTEMS.snomed);
};
// Drug class of a record: by RxNorm code, or (when `label` is given instead) by a drug word in text. null when unknown.
function drugClass({ code, label } = {}) {
  for (const [cls, list] of Object.entries(DRUG_CLASSES))
    if (list.some(d => (hasText(code) ? code.trim() === d.code : label !== undefined && mention(label, d.terms) !== null))) return cls;
  return null;
}
const realDate = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v ? v : null);
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
// Whole years at the as-of date; null when either date is missing or unusable.
function ageAt(birth, asOf) {
  const b = realDate(birth), a = realDate(asOf);
  if (!b || !a || b > a) return null;
  return Number(a.slice(0, 4)) - Number(b.slice(0, 4)) - (a.slice(5) < b.slice(5) ? 1 : 0);
}
// Dated series of one lab from V4 rows {code, code_system, unit, d, v, n}: one point per day (mean), oldest first, plus what was left out.
function seriesOf(rows, lab, asOf) {
  const days = new Map(), left = { after: 0, undated: 0, otherUnit: 0 };
  for (const r of rows) {
    if (!isLab(r, lab)) continue;
    const d = realDate(r.d);
    if (!sameUnit(r.unit, lab)) left.otherUnit += r.n;
    else if (!d) left.undated += r.n;
    else if (asOf && d > asOf) left.after += r.n;
    else { const x = days.get(d) || { sum: 0, n: 0, ids: [] }; x.sum += Number(r.v) * r.n; x.n += r.n; if (Array.isArray(r.ids)) x.ids.push(...r.ids.filter(i => i !== null && i !== undefined).map(String)); days.set(d, x); }
  }
  const points = [...days.keys()].sort().map(d => ({ d, v: Math.round(days.get(d).sum / days.get(d).n * 100) / 100, ...(days.get(d).ids.length ? { ids: [...new Set(days.get(d).ids)].slice(0, 50) } : {}) }));
  return { points, latest: points[points.length - 1] || null, ...left };
}
// Source references (row IR6b1): { resource, id } per record id, at most 50; ids only, never a name or free text.
const refsOf = (resource, ids) => (Array.isArray(ids) ? ids.slice(0, 50).map(id => ({ resource, id: String(id) })) : []);
function trendOf(points) {
  const p = points.slice(-THRESHOLDS.trendPoints);
  if (p.length < 2) return null;
  const delta = p[p.length - 1].v - p[0].v;
  return Math.abs(delta) < THRESHOLDS.trendDelta - 1e-9 ? 'stable' : delta > 0 ? 'rising' : 'falling';
}
const bandOf = v => THRESHOLDS.hba1cBands.find(b => b.test(v)).label;
function thresholdsOn(params) {
  const v = params && params.demoThresholds;
  if (v === undefined || v === null || v === false) return false;
  if (v === true) return true;
  throw new EngineError(400, 'BAD_REQUEST', 'demoThresholds must be true or false (or left out).');
}
// Row IR10b: the target typed in the case context. Read only where the demo thresholds are on.
function ownTargetOf(params) {
  const v = params && params.hba1cTarget;
  if (v === undefined || v === null) return null;
  if (typeof v === 'number' && v >= 4 && v <= 15) return v;
  throw new EngineError(400, 'BAD_REQUEST', 'hba1cTarget must be a number from 4 to 15 (or left out).');
}
function capRows(rows, notes, what) {
  if (rows.length <= MAX_ROWS) return rows;
  notes.push(`Only the first ${MAX_ROWS} ${what} rows are read; more exist.`);
  return rows.slice(0, MAX_ROWS);
}
async function checkCases(ctx, notes) {
  const have = new Set((await ctx.query('SELECT DISTINCT patient_id FROM p')).map(r => r.patient_id));
  for (const id of ctx.cases) if (!have.has(id)) notes.push(`${id}: not found in this scope.`);
}
const thresholdNote = on => (on
  ? `DEMO thresholds are ON, clinician review needed: HbA1c bands ${THRESHOLDS.hba1cBands.map(b => b.label).join('; ')} (%).`
  : 'Demo thresholds are OFF (CD-8): no value is put in a band. To show the demo HbA1c bands, run with the demo thresholds setting on.');

// ---- Analytic: dm2-hba1c-control ----
const LIMIT = `LIMIT ${MAX_ROWS + 1}`;
const IDSQ = '(array_agg(fhir_resource_id ORDER BY fhir_resource_id))[1:50] AS ids';   // D03e: record ids (ids only) for the V1 and V2 reads
const labelSql = view => `SELECT patient_id, COALESCE(NULLIF(btrim(display), ''), NULLIF(left(btrim(note), 120), '')) AS label, COUNT(*)::int AS n, ${IDSQ} FROM ${view} GROUP BY 1, 2 ORDER BY 1, 2 ${LIMIT}`;
const HBA1C_IN = `code = '${LAB.hba1c.code}'`;      // dictionary constant only
const SQL = {
  dx1: labelSql('dx'),
  ob1: labelSql('ob'),
  // Row IR11b: lab label for the V1 readers of HbA1c and blood pressure. A coded lab record has a display with no number, and its narrative holds the
  // value ("Hemoglobin A1c: 7.4 %"), so the narrative is read first and the display only when there is none.
  obv1: `SELECT patient_id, COALESCE(NULLIF(left(btrim(note), 120), ''), NULLIF(btrim(display), '')) AS label, COUNT(*)::int AS n, ${IDSQ} FROM ob GROUP BY 1, 2 ORDER BY 1, 2 ${LIMIT}`,
  dx2: `SELECT patient_id, code, code_system, COUNT(*)::int AS n, ${IDSQ} FROM dx GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 ${LIMIT}`,
  ob2: `SELECT patient_id, code, code_system, unit, value::float8 AS v, COUNT(*)::int AS n, ${IDSQ} FROM ob WHERE value IS NOT NULL AND ${HBA1C_IN} GROUP BY patient_id, code, code_system, unit, value ORDER BY patient_id, value, unit ${LIMIT}`,
  dx4: `SELECT patient_id, code, code_system, COUNT(*)::int AS n FROM dx WHERE onset_date IS NULL OR $2::date IS NULL OR onset_date::date <= $2::date GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 ${LIMIT}`,
  ob4: `SELECT patient_id, code, code_system, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, (array_agg(fhir_resource_id ORDER BY fhir_resource_id))[1:50] AS ids FROM ob WHERE value IS NOT NULL AND ${HBA1C_IN} GROUP BY patient_id, code, code_system, unit, effective_date::date, value ORDER BY patient_id, effective_date::date, value ${LIMIT}`
};
const TITLE = 'Type 2 diabetes: HbA1c control';
const section = (id, title, cols, rows) => ({ id, title, kind: 'table', cols, rows });
const explainOf = (rule, used, excluded, types, codes, to) => ({ rule, used, excluded: excluded.filter(e => e.count > 0), searched: { types, codes, to: to || null } });   // D04: counts and plain text only
const dr = (drill, sec) => { if (drill.some(l => l.length)) sec.drill = drill; return sec; };   // D03e: one list of source records per row, only when some row has one
const group = rows => { const m = new Map(); for (const r of rows) { if (!m.has(r.patient_id)) m.set(r.patient_id, []); m.get(r.patient_id).push(r); } return m; };
const countDx = rows => rows.filter(r => hasCondition(r, CONDITION.dm2)).reduce((a, r) => a + r.n, 0);

const withEx = (s, e) => ({ ...s, explain: e });   // D04c: explain on a detail section
const usedOf = detail => detail.reduce((a, r) => a + (Number.isInteger(r[r.length - 1]) ? r[r.length - 1] : 0), 0);
const sumCol = (rows, i) => rows.reduce((a, r) => a + (Number.isInteger(r[i]) ? r[i] : 0), 0);
async function hba1cV1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.obv1), notes, 'lab'));
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    const c = (dx.get(id) || []).filter(r => mention(r.label, CONDITION.dm2.terms) !== null).reduce((a, r) => a + r.n, 0);
    const values = []; let named = 0, other = 0;
    for (const r of ob.get(id) || []) {
      const after = mention(r.label, LAB.hba1c.terms); if (after === null) continue;
      named += r.n; const w = writtenValue(after); if (!w) continue;
      if (w.unit && !sameUnit(w.unit, LAB.hba1c)) { other += r.n; continue; }
      values.push(w.value); detail.push([id, w.value, w.unit, ...(on ? [bandOf(w.value)] : []), r.n]); drill.push(refsOf('Observation', r.ids));
    }
    overview.push([id, c, named, values.length, values.length ? Math.min(...values) : null, values.length ? Math.max(...values) : null, other, values.length ? 'values written in text' : 'not enough data in text']);
  }
  notes.unshift('V1 reads text only (the display name, and for a coded lab record its narrative, where the value is written): diabetes and HbA1c are found by demo dictionary words, and a number counts only when written straight after the test word (a number without a unit is assumed to be %). No codes and no dates, so there is no latest value, trend or days since the last test.', thresholdNote(on));
  return { sections: [
    section('overview', TITLE, ['Case', 'Records naming diabetes', 'Records naming HbA1c', 'Distinct written values', 'Lowest written', 'Highest written', 'Records in another unit (not read)', 'Data status'], overview),
    withEx(dr(drill, section('detail', 'HbA1c values written in text (no time order)', ['Case', 'Value', 'Unit (as written)', ...(on ? ['Band (demo)'] : []), 'Records'], detail)),
      explainOf('One row per case and written value: a number counts only when written straight after the HbA1c words (no unit means %). No dates are read, so there is no latest value.', usedOf(detail), [{ count: sumCol(overview, 6), reason: 'written in another unit (not read)' }], ['Observation'], undefined, null))
  ], notes };
}

// Bars for the V2 value chart (docs/REPORT-V2.md section 2): records per whole percentage point, labelled plainly; no band, no judgement. More than 40 bars: no chart.
function distributionBars(hist, step = 1, ids = null) {   // hist keys are the lower ends of the steps
  if (!hist.size) return null;
  const lo = Math.min(...hist.keys()), hi = Math.max(...hist.keys()); if ((hi - lo) / step > 40) return null;
  const out = []; for (let b = lo; b <= hi; b += step) out.push({ x: `${b} to under ${b + step}`, y: hist.get(b) || 0, ...(ids && ids.get(b) && ids.get(b).length ? { ref: refsOf('Observation', ids.get(b)) } : {}) });
  return out;
}

async function hba1cV2(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.ob2), notes, 'lab'));
  const overview = [], detail = [], hist = new Map(), histIds = new Map(), drill = [];
  for (const id of ctx.cases) {
    let n = 0, other = 0; const values = [];
    for (const r of ob.get(id) || []) {
      if (!isLab(r, LAB.hba1c)) continue;
      if (!sameUnit(r.unit, LAB.hba1c)) { other += r.n; continue; }
      const v = Number(r.v); n += r.n; values.push(v); detail.push([id, v, ...(on ? [bandOf(v)] : []), r.n]); drill.push(refsOf('Observation', r.ids));
      if (Number.isFinite(v)) { hist.set(Math.floor(v), (hist.get(Math.floor(v)) || 0) + r.n); histIds.set(Math.floor(v), (histIds.get(Math.floor(v)) || []).concat(r.ids || [])); }
    }
    overview.push([id, countDx(dx.get(id) || []), n, values.length ? Math.min(...values) : null, values.length ? Math.max(...values) : null, other, n ? 'coded results found' : NOT_ENOUGH]);
  }
  notes.unshift('V2 uses codes only: no record dates are read, so there is no latest value, trend or days since the last test (V4 reads dates). Only LOINC 4548-4 results in % are read.', thresholdNote(on));
  const sections = [
    section('overview', TITLE, ['Case', 'Coded type 2 diabetes records', 'HbA1c results', 'Lowest', 'Highest', 'Results in another unit or none (not read)', 'Data status'], overview),
    withEx(dr(drill, section('detail', 'HbA1c values (no time order)', ['Case', 'Value (%)', ...(on ? ['Band (demo)'] : []), 'Records'], detail)),
      explainOf('One row per case and distinct HbA1c value: coded results (LOINC 4548-4) in %. No dates are read, so there is no latest value or trend.', usedOf(detail), [{ count: sumCol(overview, 5), reason: 'in another unit or without a number (not read)' }], ['Observation'], ['4548-4'], null))
  ];
  const bars = distributionBars(hist, 1, histIds);
  if (bars) { sections.push({ id: 'detail-chart', title: 'HbA1c values, all cases together (chart)', kind: 'series', chart: 'bar', unit: '%', xLabel: 'HbA1c (%)', yLabel: 'Records', pairedWith: 'detail', series: [{ name: 'Records', points: bars }] }); notes.push('The bar chart counts records in steps of 1 percentage point, all cases together. It has no time order and implies no trend; it judges nothing.'); }
  return { sections, notes };
}

async function hba1cV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx4, [asOf]), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.ob4), notes, 'lab'));
  const overview = [], detail = [], lines = [], drill = [], ex = { used: 0, after: 0, undated: 0, other: 0 };
  for (const id of ctx.cases) {
    const s = seriesOf(ob.get(id) || [], LAB.hba1c, asOf), l = s.latest;
    for (const p of s.points) { detail.push([id, p.d, p.v, ...(on ? [bandOf(p.v)] : [])]); drill.push(refsOf('Observation', p.ids)); }
    if (s.points.length) lines.push({ name: id, points: s.points.map(p => ({ x: p.d, y: p.v, ...(p.ids ? { ref: refsOf('Observation', p.ids) } : {}) })) });
    overview.push([id, countDx(dx.get(id) || []), s.points.length, l ? l.d : null, l ? l.v : null, ...(on ? [l ? bandOf(l.v) : null] : []),
      trendOf(s.points), l && asOf ? daysBetween(l.d, asOf) : null, s.after, s.undated, s.otherUnit, l ? 'dated results found' : NOT_ENOUGH]);
    ex.used += s.points.length; ex.after += s.after; ex.undated += s.undated; ex.other += s.otherUnit;
  }
  notes.unshift((asOf ? `V4 uses codes, numbers and record dates, cut at ${asOf}.` : 'V4 uses codes, numbers and record dates. No as-of date was given, so days since the last test cannot be given.')
    + ` A day with several values is shown as their mean. Trend compares the last and first of up to ${THRESHOLDS.trendPoints} latest result days; a change under ${THRESHOLDS.trendDelta} points is "stable" (demo value, clinician review needed). A trend needs at least two days.`, thresholdNote(on));
  const sections = [
    section('overview', TITLE, ['Case', 'Coded type 2 diabetes records', 'Result days', 'Latest result day', 'Latest HbA1c (%)', ...(on ? ['Latest band (demo)'] : []), 'Trend', 'Days since latest test', 'Results after as-of (left out)', 'Results without a usable date', 'Results in another unit or none (not read)', 'Data status'], overview),
    section('detail', 'HbA1c by day', ['Case', 'Day', 'HbA1c (%)', ...(on ? ['Band (demo)'] : [])], detail)
  ];
  if (drill.some(l => l.length)) sections[1].drill = drill;   // IR6b1: one list of source records per row
  sections[1].explain = explainOf('One row per case and day: the mean of the HbA1c results recorded that day, in %, up to the as-of date.', ex.used, [{ count: ex.after, reason: 'dated after the as-of date' }, { count: ex.undated, reason: 'no usable date' }, { count: ex.other, reason: 'another unit or none' }], ['Observation'], [LAB.hba1c.code], asOf);   // D04b
  if (lines.length) sections.push({ id: 'detail-chart', title: 'HbA1c by day (chart)', kind: 'series', chart: 'line', unit: '%', xLabel: 'Day', yLabel: 'HbA1c (%)', pairedWith: 'detail', series: lines, ...(bandFor(ctx, T.LABS.hba1c) ? { band: bandFor(ctx, T.LABS.hba1c) } : {}) });
  return { sections, notes };
}

// ---- Analytic: dm2-treatment ----
const GLUCOSE_CLASSES = ['metformin', 'sulfonylurea', 'dpp4', 'sglt2i', 'glp1ra', 'insulin'];
const CLASS_NAMES = { metformin: 'metformin', sulfonylurea: 'sulfonylurea', dpp4: 'DPP4 inhibitor', sglt2i: 'SGLT2 inhibitor', glp1ra: 'GLP1 receptor agonist', insulin: 'insulin' };
const snomed = (k, icd10) => ({ snomed: T.CONDITIONS[k].code, icd10, terms: T.CONDITIONS[k].terms });
const INDICATIONS = {                              // conditions for which an SGLT2 inhibitor or GLP1 receptor agonist is looked for
  CKD: snomed('ckd', /^N18(\.|$)/),
  HF: snomed('heart_failure', /^I50(\.|$)/),
  ASCVD: [snomed('cad', /^I2[0-5](\.|$)/), snomed('stroke', /^(I63|I69\.3|Z86\.73)/)]
};
const ADVANCED_CKD_ICD = /^N18\.[456]/;
const hasIndication = (rows, key, test) => [].concat(INDICATIONS[key]).some(c => rows.some(r => test(r, c)));
const indicationsOf = (rows, test) => Object.keys(INDICATIONS).filter(k => hasIndication(rows, k, test));
const classList = set => GLUCOSE_CLASSES.filter(c => set.has(c)).map(c => CLASS_NAMES[c]).join(', ') || 'none recognised';
const cardioRenal = (indications, classes) => (!indications.length ? 'no indication found'
  : classes.has('sglt2i') || classes.has('glp1ra') ? 'recorded' : 'not recorded (gap to review)');

// drugs: [{ code, cls, first }] with `first` the first dated record of that code. A new code is a new drug class or a drug / dose change
// (RxNorm codes carry the strength); repeat records of the same code are renewals, not changes.
function changesOf(drugs) {
  const seen = new Set();
  return drugs.filter(d => d.first).sort((a, b) => cmp(a.first, b.first) || cmp(a.code, b.code)).map(d => {
    const kind = seen.has(d.cls) ? 'drug or dose change' : 'new class'; seen.add(d.cls);
    return { ...d, kind };
  });
}
// Row IR3d1: one timeline per case (first TIMELINE_CASES cases), one lane per drug class, one event per start or change, drawn from the same
// `detail` rows as the table (case, first record, class, code, kind, last). Paired with that table; judges nothing.
const TIMELINE_CASES = 6;
function classTimelines(detail, cases, notes, drill) {   // `drill` (row IR6b2) is the optional list of references, one per `detail` row
  const out = [];
  for (const id of cases) {
    const rows = detail.filter(r => r[0] === id && realDate(r[1])); if (!rows.length) continue;
    if (out.length >= TIMELINE_CASES) { notes.push(`Drug start timelines are drawn for the first ${TIMELINE_CASES} cases that have dated records; the table lists every case.`); break; }
    const lanes = [];
    for (const r of rows) {
      let lane = lanes.find(l => l.name === r[2]); if (!lane) lanes.push(lane = { name: r[2], events: [] });
      const refs = drill ? drill[detail.indexOf(r)] : null;
      lane.events.push({ date: r[1], label: `${r[4]} (${r[3]})`, ...(refs && refs.length ? { ref: refs } : {}) });
    }
    out.push({ id: `detail-timeline-${out.length + 1}`, title: `Drug starts and changes: ${id} (timeline)`, kind: 'timeline', pairedWith: 'detail', lanes });
  }
  return out;
}
// Every pair of consecutive result days that are both above target. A response is a change dated after the first result of the pair and no
// later than inertiaMaxDays after the second.
function inertiaPairs(points, changes, target, asOf) {
  const out = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (!(a.v > target && b.v > target)) continue;
    const change = changes.find(c => c.first > a.d && daysBetween(b.d, c.first) <= THRESHOLDS.inertiaMaxDays) || null;
    const open = asOf ? daysBetween(b.d, asOf) : null;
    const status = change ? 'change recorded' : open === null ? 'cannot judge (no as-of date)'
      : open >= THRESHOLDS.inertiaMaxDays ? 'inertia' : open >= THRESHOLDS.inertiaMinDays ? 'possible inertia (window still open)' : 'too early to judge';
    out.push({ first: a, second: b, change, status });
  }
  return out;
}
function targetFor(age, advancedCkd, own = null) {
  if (own !== null) return { value: own, why: 'typed for this case' };
  const why = [age !== null && age >= THRESHOLDS.relaxedAge ? `age ${age}` : null, advancedCkd ? 'advanced CKD' : null].filter(Boolean);
  return why.length ? { value: THRESHOLDS.targetRelaxed, why: why.join(', ') } : { value: THRESHOLDS.target, why: age === null ? 'default (age unknown)' : 'default' };
}
const treatmentThresholdNote = on => (on
  ? `DEMO thresholds are ON, clinician review needed: HbA1c target ${THRESHOLDS.target}% (${THRESHOLDS.targetRelaxed}% at age ${THRESHOLDS.relaxedAge}+ or with advanced CKD: ICD-10 N18.4-N18.6 or latest eGFR below ${THRESHOLDS.advancedCkdEgfr}); inertia = two consecutive results above target with no new class or drug / dose change up to ${THRESHOLDS.inertiaMaxDays} days after the second (${THRESHOLDS.inertiaMinDays} to ${THRESHOLDS.inertiaMaxDays - 1} days elapsed is "possible").`
  : 'Demo thresholds are OFF (CD-8): no HbA1c target is set and inertia is not judged. To show them, run with the demo thresholds setting on.');

const EGFR = T.LABS.egfr;
Object.assign(SQL, {
  rx1: labelSql('rx'),
  rx2: `SELECT patient_id, medication_code AS code, COUNT(*)::int AS n, ${IDSQ} FROM rx GROUP BY 1, 2 ORDER BY 1, 2 ${LIMIT}`,
  rx4: `SELECT patient_id, medication_code AS code, to_char(MIN(prescribed_date::date), 'YYYY-MM-DD') AS first, to_char(MAX(prescribed_date::date), 'YYYY-MM-DD') AS last, COUNT(*)::int AS n, (array_agg(fhir_resource_id ORDER BY prescribed_date, fhir_resource_id))[1:50] AS ids FROM rx WHERE prescribed_date IS NULL OR $2::date IS NULL OR prescribed_date::date <= $2::date GROUP BY 1, 2 ORDER BY 1, 2 ${LIMIT}`,
  pt4: "SELECT patient_id, to_char(birth_date::date, 'YYYY-MM-DD') AS birth FROM p ORDER BY patient_id",
  eg4: `SELECT DISTINCT ON (patient_id) patient_id, value::float8 AS v FROM ob WHERE value IS NOT NULL AND code = '${EGFR.code}' AND unit = '${EGFR.unit}' AND effective_date IS NOT NULL AND ($2::date IS NULL OR effective_date::date <= $2::date) ORDER BY patient_id, effective_date DESC, value`
});
const TREAT_TITLE = 'Type 2 diabetes: treatment and inertia';
const codedRows = rows => rows.filter(r => hasText(r.code));
const records = rows => rows.reduce((a, r) => a + r.n, 0);

async function treatV1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx1), notes, 'medication'));
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], found = new Map(), fids = new Map();
    for (const r of meds) for (const cls of GLUCOSE_CLASSES)
      if (DRUG_CLASSES[cls].some(d => mention(r.label, d.terms) !== null)) { found.set(cls, (found.get(cls) || 0) + r.n); fids.set(cls, (fids.get(cls) || []).concat(r.ids || [])); }
    const ind = indicationsOf(dx.get(id) || [], (r, c) => mention(r.label, c.terms) !== null);
    for (const cls of GLUCOSE_CLASSES) if (found.has(cls)) { detail.push([id, CLASS_NAMES[cls], found.get(cls)]); drill.push(refsOf('MedicationRequest', fids.get(cls))); }
    overview.push([id, records(meds), classList(found), found.size ? (found.has('metformin') ? 'named' : 'not named') : null, ind.join(', ') || null,
      found.size ? cardioRenal(ind, found) : null, found.size ? 'drug names found in text' : 'not enough data in text']);
  }
  notes.unshift('V1 reads text only: drug classes and CKD / HF / ASCVD are found by demo dictionary words. A mention is not proof of current use. No dates, so inertia is not judged (V4 reads dates).', treatmentThresholdNote(false));
  return { sections: [
    section('overview', TREAT_TITLE, ['Case', 'Medication records', 'Glucose-lowering classes named', 'Metformin (first line)', 'CKD / HF / ASCVD named', 'SGLT2i or GLP1-RA where indicated', 'Data status'], overview),
    dr(drill, section('detail', 'Glucose-lowering classes named in text', ['Case', 'Class', 'Records'], detail))
  ], notes: on ? [...notes, 'V1 sets no target: the demo thresholds setting has no effect on this analytic in text mode.'] : notes };
}

async function treatV2(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx2), notes, 'medication'));
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], coded = codedRows(meds), found = new Map(), fids = new Map();
    for (const r of coded) { const cls = drugClass({ code: r.code }); if (GLUCOSE_CLASSES.includes(cls)) { found.set(cls, (found.get(cls) || 0) + r.n); fids.set(cls, (fids.get(cls) || []).concat(r.ids || [])); } }
    const dxRows = codedRows(dx.get(id) || []), ind = indicationsOf(dxRows, hasCondition), ok = coded.length > 0;
    for (const cls of GLUCOSE_CLASSES) if (found.has(cls)) { detail.push([id, CLASS_NAMES[cls], found.get(cls)]); drill.push(refsOf('MedicationRequest', fids.get(cls))); }
    overview.push([id, records(coded), records(meds) - records(coded), ok ? classList(found) : null, ok ? (found.has('metformin') ? 'recorded' : 'not recorded') : null,
      dxRows.length ? ind.join(', ') || 'none coded' : null, ok && dxRows.length ? cardioRenal(ind, found) : NOT_ENOUGH, ok ? 'coded medications found' : NOT_ENOUGH]);
  }
  notes.unshift('V2 uses codes only (demo RxNorm list; other codes and strengths are not recognised). A recorded class may be past use. A record without a code is not read, so "not recorded" is not proof of absence. No dates, so inertia is not judged (V4 reads dates).', treatmentThresholdNote(false));
  return { sections: [
    section('overview', TREAT_TITLE, ['Case', 'Coded medication records', 'Medication records without a code', 'Glucose-lowering classes recorded', 'Metformin (first line)', 'CKD / HF / ASCVD coded', 'SGLT2i or GLP1-RA where indicated', 'Data status'], overview),
    dr(drill, section('detail', 'Glucose-lowering classes (no time order)', ['Case', 'Class', 'Records'], detail))
  ], notes: on ? [...notes, 'V2 sets no target: the demo thresholds setting has no effect on this analytic without dates.'] : notes };
}

async function treatV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx4, [asOf]), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx4, [asOf]), notes, 'medication'));
  const labRows = await ctx.query(SQL.ob4), cut = labRows.length > MAX_ROWS, ob = group(capRows(labRows, notes, 'lab'));
  // When the lab rows are cut off, only cases before the last patient returned are known to be complete.
  const complete = new Set([...ob.keys()].slice(0, -1));
  const birth = new Map((on ? await ctx.query(SQL.pt4) : []).map(r => [r.patient_id, r.birth]));
  const egfr = new Map((on ? await ctx.query(SQL.eg4, [asOf]) : []).map(r => [r.patient_id, Number(r.v)]));
  const overview = [], detail = [], episodes = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], coded = codedRows(meds), ok = coded.length > 0;
    const drugs = coded.map(r => ({ code: r.code.trim(), cls: drugClass({ code: r.code }), first: realDate(r.first), last: realDate(r.last), ids: r.ids })).filter(d => GLUCOSE_CLASSES.includes(d.cls));
    const found = new Set(drugs.map(d => d.cls)), changes = changesOf(drugs);
    const recent = new Set(drugs.filter(d => asOf && d.last && daysBetween(d.last, asOf) <= THRESHOLDS.recentRxDays).map(d => d.cls));
    const dxRows = codedRows(dx.get(id) || []), ind = indicationsOf(dxRows, hasCondition);
    for (const c of changes) { detail.push([id, c.first, CLASS_NAMES[c.cls], c.code, c.kind, c.last]); drill.push(refsOf('MedicationRequest', c.ids)); }
    const row = [id, records(coded), records(meds) - records(coded), ok ? classList(found) : null, ok && asOf ? classList(recent) : null,
      ok ? (found.has('metformin') ? 'recorded' : 'not recorded') : null, dxRows.length ? ind.join(', ') || 'none coded' : null,
      ok && dxRows.length ? cardioRenal(ind, asOf ? recent : found) : NOT_ENOUGH];
    if (on) {
      const e = egfr.get(id), advanced = dxRows.some(r => r.code_system === ICD10 && ADVANCED_CKD_ICD.test(r.code.trim())) || (e !== undefined && e < THRESHOLDS.advancedCkdEgfr);
      const target = targetFor(ageAt(birth.get(id), asOf), advanced, ownTargetOf(params));
      const points = cut && !complete.has(id) ? [] : seriesOf(ob.get(id) || [], LAB.hba1c, asOf).points;
      const pairs = inertiaPairs(points, changes, target.value, asOf), n = points.length;
      const current = n >= 2 && points[n - 1].v > target.value && points[n - 2].v > target.value ? pairs[pairs.length - 1] : null;
      // Without any coded medication a missing change cannot be told apart from missing data.
      const status = !ok || n < 2 ? NOT_ENOUGH : current ? current.status : 'last two results not both above target';
      for (const p of ok ? pairs : []) episodes.push([id, p.first.d, p.first.v, p.second.d, p.second.v, target.value, p.change ? p.change.first : null, p.change ? CLASS_NAMES[p.change.cls] : null, p.status]);
      row.push(target.value, target.why, n ? points[n - 1].v : null, status, ok ? pairs.filter(p => p.status === 'inertia').length : null);
    }
    row.push(ok ? 'coded medications found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}. "Recorded recently" means a record in the last ${THRESHOLDS.recentRxDays} days; SGLT2i / GLP1-RA is judged on recent records.`
    : 'V4 uses codes and record dates. No as-of date was given, so recent use cannot be told and SGLT2i / GLP1-RA is judged on any record.')
    + ' Medication records have no stop date. A "new class" is the first record of a class in the data (it may have started earlier); a different code in the same class is a drug or dose change; a dose change under an unchanged code, or to a code outside the demo list, is not seen. Undated medication records are not used as changes.', treatmentThresholdNote(on));
  if (on && ownTargetOf(params) !== null) notes.push(`The HbA1c target ${ownTargetOf(params)}% was typed for this case context; it replaces the demo default for every case in this run.`);
  const sections = [
    section('overview', TREAT_TITLE, ['Case', 'Coded medication records', 'Medication records without a code', 'Glucose-lowering classes recorded', `Recorded in last ${THRESHOLDS.recentRxDays} days`, 'Metformin (first line)', 'CKD / HF / ASCVD coded', 'SGLT2i or GLP1-RA where indicated',
      ...(on ? ['HbA1c target (%, demo)', 'Target basis', 'Latest HbA1c (%)', 'Inertia now (demo)', 'Past inertia pairs (demo)'] : []), 'Data status'], overview),
    section('detail', 'Glucose-lowering drug starts and changes', ['Case', 'First record', 'Class', 'RxNorm code', 'Kind', 'Last record'], detail)
  ];
  if (drill.some(l => l.length)) sections[1].drill = drill;   // IR6b2: one list of source records per row
  sections.push(...classTimelines(detail, ctx.cases, notes, drill));
  if (on) sections.push(section('inertia', 'Consecutive HbA1c results above target (demo)', ['Case', 'First day', 'First HbA1c (%)', 'Second day', 'Second HbA1c (%)', 'Target (%)', 'Change on', 'Changed class', 'Status'], episodes));
  return { sections, notes };
}

// ---- Analytic: dm2-screening ----
const lab = k => ({ code: T.LABS[k].code, terms: T.LABS[k].terms });
const SCREENS = [                                  // domain: where the record is looked for
  { key: 'uacr', name: 'UACR', domain: 'ob', codes: ['9318-7'], terms: ['uacr', 'urine albumin creatinine ratio', 'albumin/creatinine'] },
  { key: 'egfr', name: 'eGFR', domain: 'ob', codes: [lab('egfr').code], terms: lab('egfr').terms },
  { key: 'retinal', name: 'Retinal exam', domain: 'pr', codes: ['274795007'], terms: ['retinal exam', 'retinal examination', 'dilated eye exam', 'fundoscopy'] },
  { key: 'foot', name: 'Foot exam', domain: 'pr', codes: ['401191002'], terms: ['foot exam', 'foot examination', 'monofilament test', 'diabetic foot check'] },
  { key: 'lipids', name: 'Lipid panel', domain: 'ob', codes: ['ldl', 'hdl', 'tchol', 'tg'].map(k => lab(k).code), terms: ['lipid panel', 'ldl', 'hdl', 'total cholesterol', 'triglyceride', 'triglycerides'] }
];
// One group per screening code; every other coded record falls into 'other' so that a coded domain can be told from an uncoded one.
const screenCode = domain => `CASE WHEN NULLIF(btrim(code), '') IS NULL THEN NULL WHEN btrim(code) IN (${SCREENS.filter(s => s.domain === domain).flatMap(s => s.codes).map(c => `'${c}'`).join(', ')}) THEN btrim(code) ELSE 'other' END`;   // constants only
const screen2 = d => `SELECT patient_id, ${screenCode(d)} AS code, COUNT(*)::int AS n, ${IDSQ} FROM ${d} GROUP BY 1, 2 ORDER BY 1, 2 ${LIMIT}`;
const screen4 = (d, c) => `SELECT patient_id, ${screenCode(d)} AS code, COUNT(*)::int AS n, to_char(MAX(${c}::date) FILTER (WHERE $2::date IS NULL OR ${c}::date <= $2::date), 'YYYY-MM-DD') AS last, COUNT(*) FILTER (WHERE ${c} IS NULL)::int AS n_undated, (array_agg(fhir_resource_id ORDER BY ${c}, fhir_resource_id) FILTER (WHERE ${c} IS NOT NULL AND ($2::date IS NULL OR ${c}::date <= $2::date)))[1:50] AS ids FROM ${d} GROUP BY 1, 2 ORDER BY 1, 2 ${LIMIT}`;
Object.assign(SQL, { pr1: labelSql('pr'), sob2: screen2('ob'), spr2: screen2('pr'), sob4: screen4('ob', 'effective_date'), spr4: screen4('pr', 'performed_date') });

const SCREEN_TITLE = 'Type 2 diabetes: monitoring and screening';
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
// Rows of one query by case. When the row limit is hit, the last case returned and every case after it are incomplete.
async function domainRows(ctx, sql, params, notes, what) {
  const all = await ctx.query(sql, params), by = group(capRows(all, notes, what));
  if (all.length <= MAX_ROWS) return id => ({ rows: by.get(id) || [], complete: true });
  const done = new Set([...by.keys()].slice(0, -1));
  return id => ({ rows: done.has(id) ? by.get(id) : [], complete: done.has(id) });
}
const screenNote = on => (on
  ? `DEMO thresholds are ON, clinician review needed: each item is expected every ${THRESHOLDS.screenDays} days.`
  : 'Demo thresholds are OFF (CD-8): nothing is called overdue. To apply the demo annual interval, run with the demo thresholds setting on.');
const ITEM_NOTE = 'Items: UACR, eGFR, retinal exam, foot exam, lipid panel (any one of LDL, HDL, total cholesterol or triglycerides counts).';

async function screenV1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dom = { ob: await domainRows(ctx, SQL.ob1, undefined, notes, 'lab'), pr: await domainRows(ctx, SQL.pr1, undefined, notes, 'procedure') };
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    let named = 0, unknown = 0;
    const cells = SCREENS.map(s => {
      const { rows } = dom[s.domain](id), hit = rows.filter(r => mention(r.label, s.terms) !== null), n = records(hit);
      const status = n ? 'named' : rows.length ? 'not named' : 'not enough data in text';
      if (n) named++; else if (!rows.length) unknown++;
      detail.push([id, s.name, n, status]); drill.push(refsOf(s.domain === 'ob' ? 'Observation' : 'Procedure', hit.flatMap(r => r.ids || []))); return status;
    });
    overview.push([id, ...cells, named, unknown === SCREENS.length ? 'not enough data in text' : 'text read']);
  }
  notes.unshift(`V1 reads text only: an item counts when a demo dictionary word names it. ${ITEM_NOTE} A mention is not proof the test was done. No dates, so nothing is judged overdue (V4 reads dates).`, screenNote(false));
  return { sections: [
    section('overview', SCREEN_TITLE, ['Case', ...SCREENS.map(s => s.name), 'Items named', 'Data status'], overview),
    dr(drill, section('detail', 'Screening items named in text', ['Case', 'Item', 'Records', 'Status'], detail))
  ], notes: on ? [...notes, 'V1 judges no interval: the demo thresholds setting has no effect in text mode.'] : notes };
}

// Row IR3d2: one timeline per case (first TIMELINE_CASES cases with a dated item), one lane per screening item with its last recorded date,
// from the same `detail` rows as the table (case, item, last recorded, ...). Items with no date are named in one note, not drawn.
function screenTimelines(detail, cases, notes, drill) {   // `drill` (row IR6b3): optional references, one list per `detail` row
  const out = [], undated = new Set();
  for (const id of cases) {
    const rows = detail.filter(r => r[0] === id), dated = rows.filter(r => realDate(r[2]));
    for (const r of rows) if (!realDate(r[2])) undated.add(r[1]);
    if (!dated.length) continue;
    if (out.length >= TIMELINE_CASES) { notes.push(`Screening timelines are drawn for the first ${TIMELINE_CASES} cases that have a dated item; the table lists every case.`); break; }
    out.push({ id: `detail-timeline-${out.length + 1}`, title: `Screening, last recorded: ${id} (timeline)`, kind: 'timeline', pairedWith: 'detail', lanes: dated.map(r => { const refs = drill ? drill[detail.indexOf(r)] : null; return { name: r[1], events: [{ date: r[2], label: 'last recorded', ...(refs && refs.length ? { ref: refs } : {}) }] }; }) });
  }
  if (undated.size) notes.push(`Not drawn (no recorded date for at least one case): ${[...undated].join(', ')}. The table shows their status.`);
  return out;
}
// V2 and V4 share everything but the dates. An item is "never recorded" only when its domain was read in full and holds coded records.
async function screenCoded(params, ctx, dated) {
  const notes = [], on = thresholdsOn(params), asOf = (dated && ctx.asOf) || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(dated ? SQL.dx4 : SQL.dx2, dated ? [ctx.asOf || null] : undefined), notes, 'problem'));
  const dom = {
    ob: await domainRows(ctx, dated ? SQL.sob4 : SQL.sob2, dated ? [asOf] : undefined, notes, 'lab'),
    pr: await domainRows(ctx, dated ? SQL.spr4 : SQL.spr2, dated ? [asOf] : undefined, notes, 'procedure')
  };
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    let done = 0, gaps = 0, unknown = 0;
    const cells = SCREENS.map(s => {
      const { rows } = dom[s.domain](id), hits = rows.filter(r => s.codes.includes(r.code)), coded = rows.some(r => r.code !== null);
      const n = records(hits), last = dated ? hits.map(r => realDate(r.last)).filter(Boolean).sort().pop() || null : null;
      const undated = dated ? hits.reduce((a, r) => a + r.n_undated, 0) : 0, since = last && asOf ? daysBetween(last, asOf) : null;
      let status;
      if (!coded) status = NOT_ENOUGH;
      else if (!dated) status = n ? 'recorded' : 'not recorded';
      else if (!last) status = undated ? 'recorded without a date' : 'never recorded';
      else if (!on) status = 'recorded';
      else if (!asOf) status = 'cannot judge (no as-of date)';
      else status = since <= THRESHOLDS.screenDays ? 'done within interval' : 'overdue';
      if (status === NOT_ENOUGH) unknown++;
      else if (['overdue', 'never recorded', 'not recorded'].includes(status)) gaps++;
      else if (['recorded', 'done within interval'].includes(status)) done++;
      drill.push(!dated || last ? refsOf(s.domain === 'ob' ? 'Observation' : 'Procedure', hits.flatMap(r => (Array.isArray(r.ids) ? r.ids : []))) : []);   // IR6b3, D03e (V2 links every record with the code)
      detail.push(dated ? [id, s.name, last, since, on && last ? addDays(last, THRESHOLDS.screenDays) : null, status] : [id, s.name, coded ? n : null, status]);
      return status;
    });
    const uncoded = d => records(dom[d](id).rows.filter(r => r.code === null));
    overview.push([id, countDx(dx.get(id) || []), ...cells, done, gaps, unknown, uncoded('ob'), uncoded('pr'),
      unknown === SCREENS.length ? NOT_ENOUGH : unknown ? 'partly assessed' : 'coded records found']);
  }
  notes.unshift((!dated ? 'V2 uses codes only: no record dates are read, so nothing is judged overdue (V4 reads dates).'
    : asOf ? `V4 uses codes and record dates, cut at ${asOf}.` : 'V4 uses codes and record dates. No as-of date was given, so days since cannot be given.')
    + ` ${ITEM_NOTE} Demo codes only. "Never recorded" / "not recorded" means not found among coded records in this data: it may have been done elsewhere or stored without a code. A case with no coded lab (or procedure) records at all is "${NOT_ENOUGH}" for those items.`, screenNote(dated && on));
  if (!dated && on) notes.push('V2 judges no interval: the demo thresholds setting has no effect without dates.');
  const sections = [
    section('overview', SCREEN_TITLE, ['Case', 'Coded type 2 diabetes records', ...SCREENS.map(s => s.name),
      !dated ? 'Items recorded' : on ? 'Items done within interval' : 'Items recorded', !dated ? 'Items not recorded' : on ? 'Items overdue or never' : 'Items never recorded',
      'Items not assessable', 'Lab records without a code', 'Procedure records without a code', 'Data status'], overview),
    section('detail', 'Screening by item', dated ? ['Case', 'Item', 'Last recorded', 'Days since', 'Next due (demo)', 'Status'] : ['Case', 'Item', 'Records', 'Status'], detail),
  ];
  if (drill.some(l => l.length)) sections[1].drill = drill;   // IR6b3: one list of source records per row
  if (dated) sections.push(...screenTimelines(detail, ctx.cases, notes, drill));
  return { sections, notes };
}
const screenV2 = (params, ctx) => screenCoded(params, ctx, false);
const screenV4 = (params, ctx) => screenCoded(params, ctx, true);

// ---- Analytic: dm2-safety ----
const SAFETY_CLASSES = ['metformin', 'sulfonylurea', 'insulin'];
const HYPO = { snomed: '302866003', icd10: /^(E16\.[012]|E11\.64)/, terms: ['hypoglycemia', 'hypoglycaemia', 'low blood sugar'] };
const CKD = INDICATIONS.CKD;
Object.assign(SQL, {
  eg2: `SELECT patient_id, MIN(value)::float8 AS v FROM ob WHERE value IS NOT NULL AND code = '${EGFR.code}' AND unit = '${EGFR.unit}' GROUP BY patient_id ORDER BY patient_id ${LIMIT}`,
  egd4: `SELECT DISTINCT ON (patient_id) patient_id, value::float8 AS v, to_char(effective_date::date, 'YYYY-MM-DD') AS d, fhir_resource_id AS id FROM ob WHERE value IS NOT NULL AND code = '${EGFR.code}' AND unit = '${EGFR.unit}' AND effective_date IS NOT NULL AND ($2::date IS NULL OR effective_date::date <= $2::date) ORDER BY patient_id, effective_date DESC, value`
});
const SAFETY_TITLE = 'Type 2 diabetes: medication safety';
const yn = v => (v ? 'yes' : 'no');
const countWhere = (rows, test) => records(rows.filter(test));
const isFlag = s => /^(contraindicated|possible|review|risk|flag)/.test(s);
const safetyNote = on => (on
  ? `DEMO thresholds are ON, clinician review needed: metformin is contraindicated below eGFR ${THRESHOLDS.metforminStopEgfr} and needs a dose review below ${THRESHOLDS.metforminReviewEgfr}; hypoglycaemia risk = insulin or sulfonylurea with HbA1c below ${THRESHOLDS.hypoHba1c}% at age ${THRESHOLDS.hypoAge}+ or with CKD (CKD coded, or latest eGFR below ${THRESHOLDS.ckdEgfr}); a sulfonylurea with CKD is flagged.`
  : 'Demo thresholds are OFF (CD-8): no safety check is judged. To show them, run with the demo thresholds setting on.');
const SAFETY_ITEMS = 'Checks: metformin with low eGFR, hypoglycaemia risk (insulin or sulfonylurea with a low HbA1c in older age or CKD), sulfonylurea with CKD. A flag is a prompt to review, never an instruction to change treatment.';

function metforminCheck(on, e, advancedCoded) {
  if (!on) return null;
  if (e === undefined) return advancedCoded ? 'possible contraindication (advanced CKD coded, no eGFR): review' : 'cannot judge (no eGFR)';
  if (e < THRESHOLDS.metforminStopEgfr) return `contraindicated (eGFR below ${THRESHOLDS.metforminStopEgfr}): review now`;
  if (e < THRESHOLDS.metforminReviewEgfr) return `review dose (eGFR ${THRESHOLDS.metforminStopEgfr} to ${THRESHOLDS.metforminReviewEgfr - 1})`;
  return 'no flag';
}

async function safetyV1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx1), notes, 'medication')), ob = group(capRows(await ctx.query(SQL.ob1), notes, 'lab'));
  const overview = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], dxRows = dx.get(id) || [], obRows = ob.get(id) || [];
    const named = cls => countWhere(meds, r => DRUG_CLASSES[cls].some(d => mention(r.label, d.terms) !== null));
    const values = [];
    for (const r of obRows) { const after = mention(r.label, EGFR.terms); const w = after === null ? null : writtenValue(after); if (w && !w.unit) values.push(w.value); }
    const text = meds.length || dxRows.length || obRows.length;
    overview.push([id, records(meds), ...SAFETY_CLASSES.map(c => (meds.length ? named(c) : null)),
      countWhere(dxRows, r => mention(r.label, CKD.terms) !== null), countWhere(dxRows, r => mention(r.label, HYPO.terms) !== null),
      values.length ? Math.min(...values) : null, text ? 'text read' : 'not enough data in text']);
  }
  notes.unshift(`V1 reads text only: drugs, CKD and hypoglycaemia are found by demo dictionary words; an eGFR counts only when a number is written straight after the word. ${SAFETY_ITEMS} No codes and no dates, so nothing is judged (V4 reads dates). A mention is not proof of current use.`, safetyNote(false));
  return { sections: [section('overview', SAFETY_TITLE, ['Case', 'Medication records', 'Metformin records naming it', 'Sulfonylurea records naming it', 'Insulin records naming it', 'Records naming CKD', 'Records naming hypoglycaemia', 'Lowest eGFR written', 'Data status'], overview)],
    notes: on ? [...notes, 'V1 judges no safety check: the demo thresholds setting has no effect in text mode.'] : notes };
}

async function safetyV2(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx2), notes, 'medication'));
  const egfr = new Map((await ctx.query(SQL.eg2)).map(r => [r.patient_id, Number(r.v)]));
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], coded = codedRows(meds), ok = coded.length > 0, found = new Map(), fids = new Map();
    for (const r of coded) { const cls = drugClass({ code: r.code }); if (SAFETY_CLASSES.includes(cls)) { found.set(cls, (found.get(cls) || 0) + r.n); fids.set(cls, (fids.get(cls) || []).concat(r.ids || [])); } }
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, e = egfr.get(id);
    const advanced = dxRows.some(r => r.code_system === ICD10 && ADVANCED_CKD_ICD.test(r.code.trim()));
    for (const cls of SAFETY_CLASSES) if (found.has(cls)) { detail.push([id, CLASS_NAMES[cls], found.get(cls)]); drill.push(refsOf('MedicationRequest', fids.get(cls))); }
    const undated = t => (t ? t.replace(/^contraindicated \(/, 'possible contraindication, undated (').replace(/^review dose/, 'possible dose review, undated') : t);
    const status = ok && found.has('metformin') ? (on && advanced ? 'possible contraindication, undated (advanced CKD coded): review' : undated(metforminCheck(on, e, advanced))) : on ? (ok ? 'metformin not recorded' : NOT_ENOUGH) : null;
    overview.push([id, records(coded), records(meds) - records(coded), ...SAFETY_CLASSES.map(c => (ok ? yn(found.has(c)) : null)),
      has ? yn(dxRows.some(r => hasCondition(r, CKD))) : null, has ? yn(advanced) : null, has ? countWhere(dxRows, r => hasCondition(r, HYPO)) : null,
      e === undefined ? null : e, ...(on ? [status] : []),
      ok ? 'coded medications found' : NOT_ENOUGH]);
  }
  notes.unshift(`V2 uses codes only (demo RxNorm list). No dates, so the eGFR is the LOWEST value ever recorded, not the current one: a metformin check is only a prompt to look (V4 reads dates and uses the latest eGFR). Hypoglycaemia risk and sulfonylurea with CKD need dates and are not judged here. ${SAFETY_ITEMS} A record without a code is not read.`);
  if (!on) notes.push(safetyNote(false));
  else notes.push(`DEMO thresholds are ON for the metformin check only: below eGFR ${THRESHOLDS.metforminStopEgfr} or advanced CKD coded (ICD-10 N18.4-N18.6) = possible contraindication; below ${THRESHOLDS.metforminReviewEgfr} = possible dose review.`);
  return { sections: [
    section('overview', SAFETY_TITLE, ['Case', 'Coded medication records', 'Medication records without a code', 'Metformin recorded', 'Sulfonylurea recorded', 'Insulin recorded', 'CKD coded', 'Advanced CKD coded', 'Hypoglycaemia coded records', 'Lowest eGFR recorded (undated)', ...(on ? ['Metformin and eGFR (demo, undated)'] : []), 'Data status'], overview),
    dr(drill, section('detail', 'Metformin, sulfonylurea and insulin records (no time order)', ['Case', 'Class', 'Records'], detail))
  ], notes };
}

async function safetyV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx4, [asOf]), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx4, [asOf]), notes, 'medication'));
  const egfr = new Map((await ctx.query(SQL.egd4, [asOf])).map(r => [r.patient_id, { v: Number(r.v), d: realDate(r.d), id: r.id }]));
  let ob = new Map(), complete = new Set(), cut = false, birth = new Map();
  if (on) {
    const labRows = await ctx.query(SQL.ob4); cut = labRows.length > MAX_ROWS; ob = group(capRows(labRows, notes, 'lab'));
    complete = new Set([...ob.keys()].slice(0, -1));                       // when the lab rows are cut off, only cases before the last patient are complete
    birth = new Map((await ctx.query(SQL.pt4)).map(r => [r.patient_id, r.birth]));
  }
  const overview = [], detail = [], checks = [], drill = [], checksDrill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], coded = codedRows(meds), ok = coded.length > 0;
    const drugs = coded.map(r => ({ code: r.code.trim(), cls: drugClass({ code: r.code }), first: realDate(r.first), last: realDate(r.last), n: r.n, ids: r.ids })).filter(d => SAFETY_CLASSES.includes(d.cls));
    const recent = new Set(drugs.filter(d => !asOf || (d.last && daysBetween(d.last, asOf) <= THRESHOLDS.recentRxDays)).map(d => d.cls));
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, e = egfr.get(id);
    const advanced = dxRows.some(r => r.code_system === ICD10 && ADVANCED_CKD_ICD.test(r.code.trim())), ckdCoded = dxRows.some(r => hasCondition(r, CKD));
    for (const d of drugs) { detail.push([id, CLASS_NAMES[d.cls], d.code, d.first, d.last, d.n]); drill.push(refsOf('MedicationRequest', d.ids)); }
    const row = [id, records(coded), records(meds) - records(coded), ...SAFETY_CLASSES.map(c => (ok ? yn(recent.has(c)) : null)),
      e ? e.v : null, e ? e.d : null, has ? yn(ckdCoded) : null, has ? countWhere(dxRows, r => hasCondition(r, HYPO)) : null];
    if (on) {
      const points = cut && !complete.has(id) ? [] : seriesOf(ob.get(id) || [], LAB.hba1c, asOf).points, a1c = points.length ? points[points.length - 1].v : null;
      const age = ageAt(birth.get(id), asOf), ckdLike = ckdCoded || (e !== undefined && e.v < THRESHOLDS.ckdEgfr);
      const old = e && asOf && e.d && daysBetween(e.d, asOf) > THRESHOLDS.screenDays ? ' (eGFR older than a year)' : '';
      let met = NOT_ENOUGH, hypo = NOT_ENOUGH, su = NOT_ENOUGH;
      if (ok) {
        met = recent.has('metformin') ? metforminCheck(true, e ? e.v : undefined, advanced) + (e ? old : '') : 'metformin not recorded recently';
        if (!recent.has('sulfonylurea') && !recent.has('insulin')) hypo = 'no insulin or sulfonylurea recorded recently';
        else if (a1c === null) hypo = 'cannot judge (no HbA1c)';
        else if (a1c >= THRESHOLDS.hypoHba1c) hypo = 'no flag';
        else if (!ckdLike && age === null) hypo = 'cannot judge (age unknown)';
        else if (!ckdLike && age < THRESHOLDS.hypoAge) hypo = `no flag (not age ${THRESHOLDS.hypoAge}+ or CKD)`;
        else hypo = `risk: HbA1c ${a1c}% on ${[recent.has('insulin') ? 'insulin' : null, recent.has('sulfonylurea') ? 'sulfonylurea' : null].filter(Boolean).join(' and ')}, review treatment`;
        if (!recent.has('sulfonylurea')) su = 'sulfonylurea not recorded recently';
        else if (ckdLike) su = 'flag: sulfonylurea with CKD';
        else su = !has && e === undefined ? 'cannot judge (no CKD code or eGFR)' : 'no flag';
        const inputs = { met: `metformin ${yn(recent.has('metformin'))}; eGFR ${e ? e.v + ' on ' + e.d : 'none'}`, hypo: `HbA1c ${a1c ?? 'none'}; age ${age ?? 'unknown'}; CKD ${yn(ckdLike)}`, su: `sulfonylurea ${yn(recent.has('sulfonylurea'))}; CKD ${yn(ckdLike)}` };
        // IR6b4: the records each check read (recent drug records, the latest eGFR, the latest HbA1c day), at most 50 per check
        const cls = c => (recent.has(c) ? drugs.filter(d => d.cls === c).flatMap(d => refsOf('MedicationRequest', d.ids)) : []);
        const egfrRef = e && e.id !== undefined && e.id !== null ? [{ resource: 'Observation', id: String(e.id) }] : [];
        const a1cRef = points.length ? refsOf('Observation', points[points.length - 1].ids) : [];
        checks.push([id, 'Metformin and eGFR', inputs.met, met], [id, 'Hypoglycaemia risk', inputs.hypo, hypo], [id, 'Sulfonylurea with CKD', inputs.su, su]);
        const hypoRead = recent.has('insulin') || recent.has('sulfonylurea');   // a check that stopped before reading a record names none
        checksDrill.push(recent.has('metformin') ? [...cls('metformin'), ...egfrRef].slice(0, 50) : [], hypoRead ? [...cls('insulin'), ...cls('sulfonylurea'), ...a1cRef].slice(0, 50) : [], recent.has('sulfonylurea') ? [...cls('sulfonylurea'), ...egfrRef].slice(0, 50) : []);
      }
      row.push(a1c, met, hypo, su, ok ? [met, hypo, su].filter(isFlag).length : null);
    }
    row.push(ok ? 'coded medications found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}. "Recent" means a medication record in the last ${THRESHOLDS.recentRxDays} days; the eGFR is the latest one on or before that date (its date is shown).`
    : 'V4 uses codes and record dates. No as-of date was given, so a drug counts as recent when it has any record.')
    + ` ${SAFETY_ITEMS} Medication records have no stop date, so "recent" is not proof of current use. Demo RxNorm and LOINC codes only. A case with no coded medication is "${NOT_ENOUGH}".`, safetyNote(on));
  const sections = [
    section('overview', SAFETY_TITLE, ['Case', 'Coded medication records', 'Medication records without a code', 'Metformin (recent)', 'Sulfonylurea (recent)', 'Insulin (recent)', 'Latest eGFR', 'eGFR date', 'CKD coded', 'Hypoglycaemia coded records',
      ...(on ? ['Latest HbA1c (%)', 'Metformin and eGFR (demo)', 'Hypoglycaemia risk (demo)', 'Sulfonylurea with CKD (demo)', 'Safety flags (demo)'] : []), 'Data status'], overview),
    section('detail', 'Metformin, sulfonylurea and insulin records', ['Case', 'Class', 'RxNorm code', 'First record', 'Last record', 'Records'], detail)
  ];
  if (drill.some(l => l.length)) sections[1].drill = drill;   // IR6b4: one list of source records per row
  if (on) { sections.push(section('checks', 'Safety checks and their inputs (demo)', ['Case', 'Check', 'Inputs', 'Result'], checks)); if (checksDrill.some(l => l.length)) sections[2].drill = checksDrill; }
  return { sections, notes };
}

// ---- Analytic: dm2-complications ----
// Complications (CKD stage, albuminuria category, retinopathy, neuropathy, CAD, HF, stroke, obesity) and cardiovascular protection
// (statin, ACEi / ARB, SGLT2i / GLP1-RA, LDL goal, aspirin). Judgements show only with params.demoThresholds = true (CD-8).
Object.assign(THRESHOLDS, {
  statinAgeMin: R.value('dm2', 'statinAgeMin'), statinAgeMax: R.value('dm2', 'statinAgeMax'),             // statin expected in this age range (or with ASCVD)
  ldlGoal: R.value('dm2', 'ldlGoal'), ldlGoalAscvd: R.value('dm2', 'ldlGoalAscvd'),                 // LDL goal (mg/dL): below this; the lower one with ASCVD
  albuminuriaA2: R.value('dm2', 'albuminuriaA2'), albuminuriaA3: R.value('dm2', 'albuminuriaA3'),          // UACR (mg/g): A1 below the first, A3 above the second
  obeseBmi: 30                                    // BMI (kg/m2) at or above this counts as obesity
});
Object.assign(CLASS_NAMES, { statin: 'statin', acei: 'ACE inhibitor', arb: 'ARB', aspirin: 'aspirin' });
const CV_CLASSES = ['statin', 'acei', 'arb', 'sglt2i', 'glp1ra', 'aspirin'];
const UACR = { code: '9318-7', unit: 'mg/g', terms: ['uacr', 'urine albumin creatinine ratio', 'albumin/creatinine'] };
const HTN = snomed('hypertension', /^I1[0-6](\.|$)/);
const COMPL = [                                   // complications named in the result (CKD, HF and the two ASCVD kinds reuse INDICATIONS)
  { name: 'CKD', c: CKD },
  { name: 'retinopathy', c: { snomed: '4855003', icd10: /^E11\.3/, terms: ['diabetic retinopathy', 'retinopathy'] } },
  { name: 'neuropathy', c: { snomed: '230572002', icd10: /^E11\.4/, terms: ['diabetic neuropathy', 'peripheral neuropathy'] } },
  { name: 'CAD', c: INDICATIONS.ASCVD[0] },
  { name: 'HF', c: INDICATIONS.HF },
  { name: 'stroke', c: INDICATIONS.ASCVD[1] },
  { name: 'obesity', c: snomed('obesity', /^E66(\.|$)/) }
];
// Row IR3d3: first and last onset date per coded diagnosis (up to the as-of date); records without an onset date are counted apart.
Object.assign(SQL, { dxd4: `SELECT patient_id, code, code_system, to_char(MIN(onset_date::date), 'YYYY-MM-DD') AS first, to_char(MAX(onset_date::date), 'YYYY-MM-DD') AS last, COUNT(*) FILTER (WHERE onset_date IS NULL)::int AS n_undated, COUNT(*)::int AS n, (array_agg(fhir_resource_id ORDER BY onset_date, fhir_resource_id))[1:50] AS ids FROM dx WHERE onset_date IS NULL OR $2::date IS NULL OR onset_date::date <= $2::date GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 ${LIMIT}` });
// One timeline per case (first TIMELINE_CASES cases with a dated complication), one lane per complication at its first recorded date, from the `detail` rows
// (case, kind, name, first record, last record). Complications with no onset date are counted in a note, not drawn.
function complTimelines(detail, cases, notes, drill) {   // `drill` (row IR6b5) is the optional list of references, one per `detail` row
  const out = []; let undated = 0;
  for (const id of cases) {
    const rows = detail.filter(r => r[0] === id && r[1] === 'complication');
    undated += rows.filter(r => !realDate(r[3])).length;
    const dated = rows.filter(r => realDate(r[3])); if (!dated.length) continue;
    if (out.length >= TIMELINE_CASES) { notes.push(`Complication timelines are drawn for the first ${TIMELINE_CASES} cases that have a dated complication; the table lists every case.`); break; }
    out.push({ id: `detail-timeline-${out.length + 1}`, title: `Complications, first recorded: ${id} (timeline)`, kind: 'timeline', pairedWith: 'detail', lanes: dated.map(r => { const refs = drill ? drill[detail.indexOf(r)] : null; return { name: r[2], events: [{ date: r[3], label: 'first recorded', ...(refs && refs.length ? { ref: refs } : {}) }] }; }) });
  }
  if (undated) notes.push(`${undated} coded complication(s) have no onset date and are not drawn; the table lists them without a date.`);
  return out;
}
const latestSql = (code, unit) => `SELECT DISTINCT ON (patient_id) patient_id, value::float8 AS v, to_char(effective_date::date, 'YYYY-MM-DD') AS d, fhir_resource_id AS id FROM ob WHERE value IS NOT NULL AND code = '${code}' AND unit = '${unit}' AND effective_date IS NOT NULL AND ($2::date IS NULL OR effective_date::date <= $2::date) ORDER BY patient_id, effective_date DESC, value`;   // dictionary constants only
Object.assign(SQL, {
  uc2: `SELECT patient_id, MAX(value)::float8 AS v FROM ob WHERE value IS NOT NULL AND code = '${UACR.code}' AND unit = '${UACR.unit}' GROUP BY patient_id ORDER BY patient_id ${LIMIT}`,
  uc4: latestSql(UACR.code, UACR.unit),
  ld4: latestSql(T.LABS.ldl.code, T.LABS.ldl.unit),
  bm4: latestSql(T.LABS.bmi.code, T.LABS.bmi.unit)
});
const COMPL_TITLE = 'Type 2 diabetes: complications and cardiovascular protection';
const COMPL_ITEMS = 'Items: CKD stage (by eGFR only), albuminuria category (by UACR), retinopathy, neuropathy, CAD, HF, stroke, obesity; statin, ACEi / ARB, SGLT2i / GLP1-RA, LDL goal and aspirin. A flag is a prompt to review, never an instruction to change treatment.';
const complNote = on => (on
  ? `DEMO thresholds are ON, clinician review needed: CKD stage G1 90+, G2 60-89, G3a 45-59, G3b 30-44, G4 15-29, G5 below 15 (eGFR only: a stage needs a result persisting over 3 months and is not a diagnosis); albuminuria A1 below ${THRESHOLDS.albuminuriaA2}, A2 ${THRESHOLDS.albuminuriaA2}-${THRESHOLDS.albuminuriaA3}, A3 above ${THRESHOLDS.albuminuriaA3} mg/g; statin expected with ASCVD or at age ${THRESHOLDS.statinAgeMin}-${THRESHOLDS.statinAgeMax}; ACEi / ARB expected with hypertension coded or UACR at or above ${THRESHOLDS.albuminuriaA2}; SGLT2i or GLP1-RA expected with CKD (coded, or eGFR below ${THRESHOLDS.ckdEgfr}), HF or ASCVD; LDL goal below ${THRESHOLDS.ldlGoal} mg/dL (below ${THRESHOLDS.ldlGoalAscvd} with ASCVD); aspirin expected only with ASCVD (secondary prevention).`
  : 'Demo thresholds are OFF (CD-8): no stage, category or gap is judged. To show them, run with the demo thresholds setting on.');
function ckdStage(e) {
  if (e === undefined || e === null) return null;
  return e >= 90 ? 'G1' : e >= 60 ? 'G2' : e >= 45 ? 'G3a' : e >= 30 ? 'G3b' : e >= 15 ? 'G4' : 'G5';
}
function albCategory(u) {
  if (u === undefined || u === null) return null;
  return u > THRESHOLDS.albuminuriaA3 ? 'A3' : u >= THRESHOLDS.albuminuriaA2 ? 'A2' : 'A1';
}
const isGap = s => typeof s === 'string' && /^(not recorded \(gap|above goal|flag)/.test(s);
// One judgement for V2 and V4. i: { medOk, hasDx, has (Set of drug classes), dxRows, e, u, ldl, age }. age undefined = no dates (V2), null = unknown.
function judgeCv(i) {
  const has = i.has, ind = indicationsOf(i.dxRows, hasCondition), ascvd = ind.includes('ASCVD'), htn = i.dxRows.some(r => hasCondition(r, HTN));
  if (i.e !== undefined && i.e < THRESHOLDS.ckdEgfr && !ind.includes('CKD')) ind.push('CKD');
  const out = {};
  out.statin = !i.medOk ? NOT_ENOUGH : has.has('statin') ? 'recorded' : ascvd ? 'not recorded (gap to review: ASCVD coded)' : i.age === undefined ? 'cannot judge (age needs dates: V4)'
    : i.age === null ? 'cannot judge (age unknown)' : i.age >= THRESHOLDS.statinAgeMin && i.age <= THRESHOLDS.statinAgeMax ? `not recorded (gap to review: age ${THRESHOLDS.statinAgeMin} to ${THRESHOLDS.statinAgeMax})` : 'no statin indication by demo rule';
  const need = htn || (i.u !== undefined && i.u >= THRESHOLDS.albuminuriaA2);
  out.raas = !i.medOk ? NOT_ENOUGH : has.has('acei') || has.has('arb') ? 'recorded' : need ? 'not recorded (gap to review: hypertension or albuminuria)'
    : !i.hasDx && i.u === undefined ? 'cannot judge (no hypertension code or UACR)' : 'no indication found';
  out.sglt2 = !i.medOk || (!i.hasDx && i.e === undefined) ? NOT_ENOUGH : cardioRenal(ind, has);
  out.ldl = i.ldl === undefined ? 'no LDL result' : i.ldl < (ascvd ? THRESHOLDS.ldlGoalAscvd : THRESHOLDS.ldlGoal) ? `at goal (below ${ascvd ? THRESHOLDS.ldlGoalAscvd : THRESHOLDS.ldlGoal})`
    : `above goal (goal below ${ascvd ? THRESHOLDS.ldlGoalAscvd : THRESHOLDS.ldlGoal})`;
  out.aspirin = !i.medOk ? NOT_ENOUGH : ascvd ? (has.has('aspirin') ? 'recorded (secondary prevention)' : 'not recorded (gap to review: ASCVD coded)')
    : has.has('aspirin') ? (i.hasDx ? 'flag: aspirin without ASCVD coded, review' : 'cannot judge (no diagnosis codes)') : 'no flag';
  return out;
}
const CV_COLS = ['Statin (demo)', 'ACEi / ARB (demo)', 'SGLT2i or GLP1-RA (demo)', 'LDL goal (demo)', 'Aspirin (demo)', 'Gaps to review (demo)'];
const cvRow = j => [j.statin, j.raas, j.sglt2, j.ldl, j.aspirin, [j.statin, j.raas, j.sglt2, j.ldl, j.aspirin].filter(isGap).length];
const complNamed = dxRows => COMPL.filter(x => dxRows.some(r => hasCondition(r, x.c))).map(x => x.name);

async function complV1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx1), notes, 'medication')), ob = group(capRows(await ctx.query(SQL.ob1), notes, 'lab'));
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], dxRows = dx.get(id) || [], obRows = ob.get(id) || [];
    const cRefs = n => refsOf('Condition', dxRows.filter(r => mention(r.label, COMPL.find(x => x.name === n).c.terms) !== null).flatMap(r => r.ids || []));
    const dRefs = c => refsOf('MedicationRequest', meds.filter(r => DRUG_CLASSES[c].some(d => mention(r.label, d.terms) !== null)).flatMap(r => r.ids || []));
    const found = COMPL.filter(x => dxRows.some(r => mention(r.label, x.c.terms) !== null)).map(x => x.name);
    const drugs = CV_CLASSES.filter(c => meds.some(r => DRUG_CLASSES[c].some(d => mention(r.label, d.terms) !== null)));
    const values = [];
    for (const r of obRows) { const after = mention(r.label, EGFR.terms); const w = after === null ? null : writtenValue(after); if (w && !w.unit) values.push(w.value); }
    for (const n of found) { detail.push([id, 'complication', n]); drill.push(cRefs(n)); }
    for (const c of drugs) { detail.push([id, 'drug', CLASS_NAMES[c]]); drill.push(dRefs(c)); }
    const text = meds.length || dxRows.length || obRows.length;
    overview.push([id, dxRows.length ? found.join(', ') || 'none named' : null, meds.length ? drugs.map(c => CLASS_NAMES[c]).join(', ') || 'none named' : null, values.length ? Math.min(...values) : null, text ? 'text read' : 'not enough data in text']);
  }
  notes.unshift(`V1 reads text only: complications and drugs are found by demo dictionary words; an eGFR counts only when a number is written straight after the word. ${COMPL_ITEMS} No codes and no dates, so nothing is judged (V4 reads dates). A mention is not proof of a diagnosis or of current use.`, complNote(false));
  return { sections: [section('overview', COMPL_TITLE, ['Case', 'Complications named', 'Cardiovascular drugs named', 'Lowest eGFR written', 'Data status'], overview),
    dr(drill, section('detail', 'Complications and drugs named in text', ['Case', 'Kind', 'Name'], detail))],
  notes: on ? [...notes, 'V1 judges nothing: the demo thresholds setting has no effect in text mode.'] : notes };
}

async function complV2(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx2), notes, 'medication'));
  const egfr = new Map((await ctx.query(SQL.eg2)).map(r => [r.patient_id, Number(r.v)])), uacr = new Map((await ctx.query(SQL.uc2)).map(r => [r.patient_id, Number(r.v)]));
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], coded = codedRows(meds), ok = coded.length > 0, found = new Set();
    for (const r of coded) { const c = drugClass({ code: r.code }); if (CV_CLASSES.includes(c)) found.add(c); }
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, e = egfr.get(id), u = uacr.get(id), named = complNamed(dxRows);
    for (const n of named) { detail.push([id, 'complication', n]); drill.push(refsOf('Condition', dxRows.filter(r => hasCondition(r, COMPL.find(x => x.name === n).c)).flatMap(r => r.ids || []))); }
    for (const c of CV_CLASSES) if (found.has(c)) { detail.push([id, 'drug', CLASS_NAMES[c]]); drill.push(refsOf('MedicationRequest', coded.filter(r => drugClass({ code: r.code }) === c).flatMap(r => r.ids || []))); }
    const row = [id, has ? named.join(', ') || 'none coded' : null, ok ? CV_CLASSES.filter(c => found.has(c)).map(c => CLASS_NAMES[c]).join(', ') || 'none recorded' : null, e === undefined ? null : e, u === undefined ? null : u];
    if (on) row.push(ckdStage(e), albCategory(u), ...cvRow({ ...judgeCv({ medOk: ok, hasDx: has, has: found, dxRows, e, u, ldl: undefined, age: undefined }), ldl: 'needs dates: V4' }));
    row.push(has || ok || e !== undefined || u !== undefined ? 'coded data found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift(`V2 uses codes only (demo SNOMED / ICD-10 / RxNorm / LOINC lists). No dates, so the eGFR is the LOWEST value ever recorded and the UACR the HIGHEST, not the current ones; the LDL goal, age-based statin rule and drug recency need dates (V4). ${COMPL_ITEMS} A record without a code is not read, so \"none\" is not proof of absence.`, complNote(false));
  if (on) notes.push('DEMO thresholds are ON: the CKD stage and albuminuria category come from the worst undated value and are a prompt to look, not a stage; the LDL goal is not judged without dates.');
  return { sections: [section('overview', COMPL_TITLE, ['Case', 'Complications coded', 'Cardiovascular drugs recorded', 'Lowest eGFR (undated)', 'Highest UACR (undated, mg/g)',
    ...(on ? ['CKD stage by eGFR (demo, undated)', 'Albuminuria category (demo, undated)', ...CV_COLS] : []), 'Data status'], overview),
  dr(drill, section('detail', 'Complications and cardiovascular drugs (no time order)', ['Case', 'Kind', 'Name'], detail))], notes };
}

async function complV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dxd4, [asOf]), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx4, [asOf]), notes, 'medication'));
  const latest = async sql => new Map((await ctx.query(sql, [asOf])).map(r => [r.patient_id, { v: Number(r.v), d: realDate(r.d), id: r.id }]));
  const egfr = await latest(SQL.egd4), uacr = await latest(SQL.uc4);
  const ldl = on ? await latest(SQL.ld4) : new Map(), bmi = on ? await latest(SQL.bm4) : new Map();
  const birth = new Map((on ? await ctx.query(SQL.pt4) : []).map(r => [r.patient_id, r.birth]));
  const overview = [], detail = [], drill = [], ovDrill = [];
  const idsOf = r => (Array.isArray(r.ids) ? r.ids : []);
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], coded = codedRows(meds), ok = coded.length > 0;
    const drugs = coded.map(r => ({ code: r.code.trim(), cls: drugClass({ code: r.code }), first: realDate(r.first), last: realDate(r.last), ids: idsOf(r) })).filter(d => CV_CLASSES.includes(d.cls));
    const recent = new Set(drugs.filter(d => !asOf || (d.last && daysBetween(d.last, asOf) <= THRESHOLDS.recentRxDays)).map(d => d.cls));
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, e = egfr.get(id), u = uacr.get(id), named = complNamed(dxRows);
    for (const x of COMPL) {
      const hits = dxRows.filter(r => hasCondition(r, x.c)); if (!hits.length) continue;
      const days = hits.flatMap(r => [realDate(r.first), realDate(r.last)]).filter(Boolean).sort();
      detail.push([id, 'complication', x.name, days[0] || null, days.length ? days[days.length - 1] : null]); drill.push(refsOf('Condition', hits.flatMap(idsOf)));
    }
    for (const d of drugs) { detail.push([id, 'drug', CLASS_NAMES[d.cls], d.first, d.last]); drill.push(refsOf('MedicationRequest', d.ids)); }
    const row = [id, has ? named.join(', ') || 'none coded' : null, ok ? CV_CLASSES.filter(c => recent.has(c)).map(c => CLASS_NAMES[c]).join(', ') || 'none recently' : null, e ? e.v : null, e ? e.d : null, u ? u.v : null, u ? u.d : null];
    if (on) {
      const b = bmi.get(id), l = ldl.get(id), age = ageAt(birth.get(id), asOf);
      const j = judgeCv({ medOk: ok, hasDx: has, has: recent, dxRows, e: e ? e.v : undefined, u: u ? u.v : undefined, ldl: l ? l.v : undefined, age });
      const obese = named.includes('obesity') || (b && b.v >= THRESHOLDS.obeseBmi);
      row.push(e ? ckdStage(e.v) : null, u ? albCategory(u.v) : null, b ? b.v : null, has || b ? yn(obese) : null, l ? l.v : null, ...cvRow(j));
    }
    row.push(has || ok || e || u ? 'coded data found' : NOT_ENOUGH);
    overview.push(row);
    ovDrill.push([e, u, ...(on ? [bmi.get(id), ldl.get(id)] : [])].flatMap(x => (x && x.id !== null && x.id !== undefined ? refsOf('Observation', [x.id]) : [])));   // IR6b5: the results the row shows
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}. The eGFR, UACR, LDL and BMI are the latest on or before that date (dates shown where kept); a drug counts as recent with a record in the last ${THRESHOLDS.recentRxDays} days.`
    : 'V4 uses codes and record dates. No as-of date was given: the latest results are used and any medication record counts as recent.')
    + ` ${COMPL_ITEMS} Medication records have no stop date, so \"recent\" is not proof of current use. Demo codes only. A case with no coded diagnosis, medication or result is \"${NOT_ENOUGH}\".`, complNote(on));
  const out = { sections: [section('overview', COMPL_TITLE, ['Case', 'Complications coded', `Cardiovascular drugs (last ${THRESHOLDS.recentRxDays} days)`, 'Latest eGFR', 'eGFR date', 'Latest UACR (mg/g)', 'UACR date',
    ...(on ? ['CKD stage by eGFR (demo)', 'Albuminuria category (demo)', 'Latest BMI', 'Obesity (demo)', 'Latest LDL (mg/dL)', ...CV_COLS] : []), 'Data status'], overview),
  section('detail', 'Complications and cardiovascular drug records', ['Case', 'Kind', 'Name', 'First record', 'Last record'], detail), ...complTimelines(detail, ctx.cases, notes, drill)], notes };
  if (ovDrill.some(l => l.length)) out.sections[0].drill = ovDrill;   // IR6b5: one list of source records per row
  if (drill.some(l => l.length)) out.sections[1].drill = drill;
  return out;
}

// ---- Analytic: htn-bp-control ----
// Blood pressure control. Judgements (stage, goal, share at goal, time to control) show only with params.demoThresholds = true (CD-8).
// params.bpGoal picks the goal: '130/80' (default) or '140/90'. At goal = systolic AND diastolic below the goal.
Object.assign(THRESHOLDS, {
  bpGoals: { '130/80': { s: R.value('htn', 'sbpGoal'), d: R.value('htn', 'dbpGoal') }, '140/90': { s: R.value('htn', 'sbpGoalRelaxed'), d: R.value('htn', 'dbpGoalRelaxed') } },   // from the shared rule pack
  bpStages: { elevated: R.value('htn', 'sbpElevated'), stage1: { s: R.value('htn', 'sbpStage1'), d: R.value('htn', 'dbpStage1') }, stage2: { s: R.value('htn', 'sbpStage2'), d: R.value('htn', 'dbpStage2') } },
  bpGoalDefault: '130/80',
  bpMeanN: 3,                                     // mean of the last N blood pressure days
  bpTrendDelta: 5,                                // mmHg: a smaller change in systolic (last minus first of the last trendPoints days) is "stable"
  resistantClasses: R.value('htn', 'resistantClasses'),                            // resistant hypertension: at least this many classes (incl. a diuretic) and not at goal
  bpSevere: { s: 180, d: 120 }                    // above either: severe
});
const SBP = T.LABS.sbp, DBP = T.LABS.dbp, BP_IN = `code IN ('${SBP.code}', '${DBP.code}')`;   // dictionary constants only
Object.assign(SQL, {
  bp2: `SELECT patient_id, code, code_system, unit, value::float8 AS v, COUNT(*)::int AS n, ${IDSQ} FROM ob WHERE value IS NOT NULL AND ${BP_IN} GROUP BY patient_id, code, code_system, unit, value ORDER BY patient_id, code, value ${LIMIT}`,
  bp4: `SELECT patient_id, code, code_system, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, (array_agg(fhir_resource_id ORDER BY fhir_resource_id))[1:50] AS ids FROM ob WHERE value IS NOT NULL AND ${BP_IN} GROUP BY patient_id, code, code_system, unit, effective_date::date, value ORDER BY patient_id, effective_date::date, code, value ${LIMIT}`
});
const BP_TITLE = 'Hypertension: blood pressure control';
const round1 = v => Math.round(v * 10) / 10;
function bpGoalOf(params) {
  const g = params && params.bpGoal;
  if (g === undefined || g === null) return THRESHOLDS.bpGoalDefault;
  if (Object.prototype.hasOwnProperty.call(THRESHOLDS.bpGoals, g)) return g;
  throw new EngineError(400, 'BAD_REQUEST', `bpGoal must be one of ${Object.keys(THRESHOLDS.bpGoals).join(', ')} (or left out).`);
}
const atBpGoal = (s, d, goal) => s < THRESHOLDS.bpGoals[goal].s && d < THRESHOLDS.bpGoals[goal].d;
function bpStage(s, d) {
  if (s > THRESHOLDS.bpSevere.s || d > THRESHOLDS.bpSevere.d) return `severe (above ${THRESHOLDS.bpSevere.s}/${THRESHOLDS.bpSevere.d})`;
  const g = THRESHOLDS.bpStages;
  if (s >= g.stage2.s || d >= g.stage2.d) return 'stage 2';
  if (s >= g.stage1.s || d >= g.stage1.d) return 'stage 1';
  return s >= g.elevated ? 'elevated' : 'normal';
}
// Days that have both a systolic and a diastolic result (each day's results are already one mean per day), oldest first.
function pairDays(rows, asOf) {
  const s = seriesOf(rows, SBP, asOf), d = seriesOf(rows, DBP, asOf), dm = new Map(d.points.map(p => [p.d, p.v])), dids = new Map(d.points.map(p => [p.d, p.ids]));
  const pairs = s.points.filter(p => dm.has(p.d)).map(p => ({ d: p.d, s: p.v, dd: dm.get(p.d), ids: [...(p.ids || []), ...(dids.get(p.d) || [])] }));   // row IR6b6: ids of both records
  return { pairs, single: s.points.length + d.points.length - 2 * pairs.length, after: s.after + d.after, undated: s.undated + d.undated, otherUnit: s.otherUnit + d.otherUnit };
}
function bpTrend(pairs) {
  const p = pairs.slice(-THRESHOLDS.trendPoints); if (p.length < 2) return null;
  const delta = p[p.length - 1].s - p[0].s;
  return Math.abs(delta) < THRESHOLDS.bpTrendDelta ? 'stable' : delta > 0 ? 'rising' : 'falling';
}
function timeToControl(pairs, goal) {
  const i = pairs.findIndex(p => !atBpGoal(p.s, p.dd, goal)); if (i < 0) return 'never above goal';
  const j = pairs.findIndex((p, k) => k > i && atBpGoal(p.s, p.dd, goal));
  return j < 0 ? 'not controlled yet' : daysBetween(pairs[i].d, pairs[j].d);
}
const bpNote = (on, goal) => (on
  ? `DEMO thresholds are ON, clinician review needed: goal below ${goal} mmHg (systolic and diastolic both below it; the blood pressure goal setting chooses 130/80 or 140/90); stage: normal below 120/80, elevated 120-129 and below 80, stage 1 130-139 or 80-89, stage 2 140+ or 90+, severe above ${THRESHOLDS.bpSevere.s}/${THRESHOLDS.bpSevere.d}.`
  : 'Demo thresholds are OFF (CD-8): no stage, goal or share at goal is judged. To show them, run with the demo thresholds setting on (the blood pressure goal setting is optional).');
const countHtn = rows => rows.filter(r => hasCondition(r, HTN)).reduce((a, r) => a + r.n, 0);

// Charts of htn-bp-control (docs/REPORT-V2.md section 2): systolic and diastolic apart, each paired with the `detail` table.
const bpChart = (kind, chart, series) => ({ id: `detail-chart-${kind}`, title: `Blood pressure, ${kind} (chart)`, kind: 'series', chart, unit: 'mmHg',
  xLabel: chart === 'line' ? 'Day' : `${kind} (mmHg)`, yLabel: chart === 'line' ? `${kind} (mmHg)` : 'Records', pairedWith: 'detail', series });

async function bpV1(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.obv1), notes, 'lab'));
  const overview = [], detail = [];
  for (const id of ctx.cases) {
    const sys = [], dia = []; let named = 0;
    for (const r of ob.get(id) || []) {
      const pair = mention(r.label, ['bp', 'blood pressure']);
      if (pair !== null) {
        named += r.n; const m = /^[\s:=-]*(?:(?:is|was|of|at)\s+)*(\d{2,3})\s*\/\s*(\d{2,3})(?!\d)/.exec(pair);
        if (m) { sys.push(Number(m[1])); dia.push(Number(m[2])); detail.push([id, Number(m[1]), Number(m[2]), ...(on ? [atBpGoal(Number(m[1]), Number(m[2]), goal) ? 'yes' : 'no'] : []), r.n]); continue; }
      }
      const skipBp = a => (a === null ? null : a.replace(/^\s*(?:blood pressure|bp)\b/i, ''));   // IR11b: "Systolic blood pressure: 150"
      const s = skipBp(mention(r.label, SBP.terms)), d = skipBp(mention(r.label, DBP.terms)), ws = s === null ? null : writtenValue(s), wd = d === null ? null : writtenValue(d);
      if (s !== null || d !== null) named += r.n;
      if (ws && !ws.unit) sys.push(ws.value); if (wd && !wd.unit) dia.push(wd.value);
    }
    const lo = a => (a.length ? Math.min(...a) : null), hi = a => (a.length ? Math.max(...a) : null);
    overview.push([id, (dx.get(id) || []).filter(r => mention(r.label, HTN.terms) !== null).reduce((a, r) => a + r.n, 0), named, lo(sys), hi(sys), lo(dia), hi(dia), sys.length || dia.length ? 'values written in text' : 'not enough data in text']);
  }
  notes.unshift('V1 reads text only: hypertension is found by demo dictionary words; a blood pressure counts when written as "bp 150/90" (or "blood pressure ...") or as a number straight after the word systolic or diastolic. No codes and no dates, so there is no latest value, mean, trend or time to control (V4 reads dates).', bpNote(on, goal));
  return { sections: [
    section('overview', BP_TITLE, ['Case', 'Records naming hypertension', 'Records naming blood pressure', 'Lowest systolic written', 'Highest systolic written', 'Lowest diastolic written', 'Highest diastolic written', 'Data status'], overview),
    withEx(section('detail', 'Blood pressures written as systolic/diastolic (no time order)', ['Case', 'Systolic', 'Diastolic', ...(on ? ['At goal (demo)'] : []), 'Records'], detail),
      explainOf('One row per case and written pair "systolic/diastolic" (for example bp 150/90). Separate systolic or diastolic numbers written in text are in the overview only. No dates are read.', usedOf(detail), [], ['Observation'], undefined, null))
  ], notes };
}

async function bpV2(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params), g = THRESHOLDS.bpGoals[goal]; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.bp2), notes, 'lab'));
  const overview = [], detail = [], hs = new Map(), hd = new Map(), hsI = new Map(), hdI = new Map(), drill = [];
  for (const id of ctx.cases) {
    const v = { s: [], d: [] }; let other = 0, ns = 0, nd = 0, gs = 0, gd = 0;
    for (const r of ob.get(id) || []) {
      const lab = isLab(r, SBP) ? SBP : isLab(r, DBP) ? DBP : null; if (!lab) continue;
      if (!sameUnit(r.unit, lab)) { other += r.n; continue; }
      const x = Number(r.v), k = lab === SBP ? 's' : 'd'; v[k].push(x); detail.push([id, k === 's' ? 'systolic' : 'diastolic', x, r.n]); drill.push(refsOf('Observation', r.ids));
      if (Number.isFinite(x)) { const bin = Math.floor(x / 10) * 10, h = k === 's' ? hs : hd, hI = k === 's' ? hsI : hdI; h.set(bin, (h.get(bin) || 0) + r.n); hI.set(bin, (hI.get(bin) || []).concat(r.ids || [])); }
      if (k === 's') { ns += r.n; if (x < g.s) gs += r.n; } else { nd += r.n; if (x < g.d) gd += r.n; }
    }
    const lo = a => (a.length ? Math.min(...a) : null), hi = a => (a.length ? Math.max(...a) : null), pct = (a, b) => (b ? Math.round(a / b * 100) : null);
    overview.push([id, countHtn(codedRows(dx.get(id) || [])), ns, nd, lo(v.s), hi(v.s), lo(v.d), hi(v.d), other, ...(on ? [pct(gs, ns), pct(gd, nd)] : []), ns || nd ? 'coded results found' : NOT_ENOUGH]);
  }
  notes.unshift('V2 uses codes only (LOINC 8480-6 and 8462-4 in mm[Hg]): no record dates are read, so systolic and diastolic cannot be paired and there is no latest value, mean, trend or time to control (V4 reads dates).', bpNote(on, goal));
  if (on) notes.push(`DEMO thresholds are ON: the shares below are of systolic readings below ${g.s} and of diastolic readings below ${g.d}, counted separately (not paired readings).`);
  const sections = [
    section('overview', BP_TITLE, ['Case', 'Coded hypertension records', 'Systolic results', 'Diastolic results', 'Lowest systolic', 'Highest systolic', 'Lowest diastolic', 'Highest diastolic', 'Results in another unit (not read)',
      ...(on ? ['Systolic readings at goal (%, demo)', 'Diastolic readings at goal (%, demo)'] : []), 'Data status'], overview),
    withEx(dr(drill, section('detail', 'Blood pressure values (no time order)', ['Case', 'Kind', 'Value (mmHg)', 'Records'], detail)),
      explainOf('One row per case, kind and distinct value: coded systolic (LOINC 8480-6) and diastolic (8462-4) results in mm[Hg]. No dates are read, so readings are not paired.', usedOf(detail), [{ count: sumCol(overview, 8), reason: 'in another unit (not read)' }], ['Observation'], ['8480-6', '8462-4'], null))
  ];
  const bs = distributionBars(hs, 10, hsI), bd = distributionBars(hd, 10, hdI);
  if (bs) sections.push(bpChart('systolic', 'bar', [{ name: 'Records', points: bs }]));
  if (bd) sections.push(bpChart('diastolic', 'bar', [{ name: 'Records', points: bd }]));
  if (bs || bd) notes.push('The bar charts count records in steps of 10 mmHg, all cases together, systolic and diastolic apart. They have no time order, pair no readings and judge nothing.');
  return { sections, notes };
}

async function bpV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx4, [asOf]), notes, 'problem'));
  const obRows = await ctx.query(SQL.bp4), cut = obRows.length > MAX_ROWS, ob = group(capRows(obRows, notes, 'lab'));
  const complete = new Set([...ob.keys()].slice(0, -1));     // when the rows are cut off, only cases before the last patient are complete
  const overview = [], detail = [], lineS = [], lineD = [], drill = [], ovDrill = [], bx = { used: 0, single: 0, after: 0, undated: 0, other: 0 };
  const pairRefs = p => refsOf('Observation', p.ids);   // row IR6b6: a pair names both records
  for (const id of ctx.cases) {
    const skipped = cut && !complete.has(id) && ob.has(id), P = skipped ? pairDays([], asOf) : pairDays(ob.get(id) || [], asOf), pr = P.pairs, l = pr[pr.length - 1] || null, last = pr.slice(-THRESHOLDS.bpMeanN);
    for (const p of pr) { detail.push([id, p.d, p.s, p.dd, ...(on ? [bpStage(p.s, p.dd), yn(atBpGoal(p.s, p.dd, goal))] : [])]); drill.push(pairRefs(p)); }
    ovDrill.push(l ? pairRefs(l) : []);
    bx.used += pr.length; bx.single += P.single; bx.after += P.after; bx.undated += P.undated; bx.other += P.otherUnit;
    const pt = (p, y) => ({ x: p.d, y, ...(p.ids.length ? { ref: pairRefs(p) } : {}) });
    if (pr.length) { lineS.push({ name: id, points: pr.map(p => pt(p, p.s)) }); lineD.push({ name: id, points: pr.map(p => pt(p, p.dd)) }); }
    const row = [id, countHtn(codedRows(dx.get(id) || [])), pr.length, l ? l.d : null, l ? l.s : null, l ? l.dd : null,
      last.length ? round1(last.reduce((a, p) => a + p.s, 0) / last.length) : null, last.length ? round1(last.reduce((a, p) => a + p.dd, 0) / last.length) : null,
      bpTrend(pr), l && asOf ? daysBetween(l.d, asOf) : null, P.single, P.after, P.undated, P.otherUnit];
    if (on) {
      const m = last.length ? { s: last.reduce((a, p) => a + p.s, 0) / last.length, d: last.reduce((a, p) => a + p.dd, 0) / last.length } : null;
      row.push(goal, l ? bpStage(l.s, l.dd) : null, l ? yn(atBpGoal(l.s, l.dd, goal)) : null, m ? yn(atBpGoal(m.s, m.d, goal)) : null,
        pr.length ? Math.round(pr.filter(p => atBpGoal(p.s, p.dd, goal)).length / pr.length * 100) : null, pr.length ? timeToControl(pr, goal) : null);
    }
    row.push(skipped ? 'not read (row limit reached)' : l ? 'dated pairs found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift((asOf ? `V4 uses codes, numbers and record dates, cut at ${asOf}.` : 'V4 uses codes, numbers and record dates. No as-of date was given, so days since the latest reading cannot be given.')
    + ` A reading is a day with both a systolic and a diastolic result (a day with several values is shown as their mean). "Mean" is of the last ${THRESHOLDS.bpMeanN} such days. Trend compares the systolic of the last and first of up to ${THRESHOLDS.trendPoints} latest days; a change under ${THRESHOLDS.bpTrendDelta} mmHg is "stable" (demo value, clinician review needed). Days with only one of the two are counted, not used.`, bpNote(on, goal));
  const sections = [
    section('overview', BP_TITLE, ['Case', 'Coded hypertension records', 'Blood pressure days', 'Latest day', 'Latest systolic', 'Latest diastolic', 'Mean systolic (last days)', 'Mean diastolic (last days)', 'Systolic trend', 'Days since latest reading', 'Days with only one of systolic / diastolic (not used)', 'Results after as-of (left out)', 'Results without a usable date', 'Results in another unit (not read)',
      ...(on ? ['Goal used (mmHg)', 'Latest stage (demo)', 'Latest at goal (demo)', 'Mean of last days at goal (demo)', 'Readings at goal (%, demo)', 'Days from first above goal to first at goal (demo)'] : []), 'Data status'], overview),
    section('detail', 'Blood pressure by day', ['Case', 'Day', 'Systolic', 'Diastolic', ...(on ? ['Stage (demo)', 'At goal (demo)'] : [])], detail)
  ];
  if (lineS.length) sections.push(bpChart('systolic', 'line', lineS), bpChart('diastolic', 'line', lineD));
  if (ovDrill.some(l => l.length)) sections[0].drill = ovDrill;   // IR6b6: one list of source records per row
  if (drill.some(l => l.length)) sections[1].drill = drill;
  sections[1].explain = explainOf('One row per case and day that has both a systolic and a diastolic result (a day with several values is shown as their mean), up to the as-of date.', bx.used, [{ count: bx.single, reason: 'day with only one of systolic / diastolic' }, { count: bx.after, reason: 'dated after the as-of date' }, { count: bx.undated, reason: 'no usable date' }, { count: bx.other, reason: 'another unit or none' }], ['Observation'], [SBP.code, DBP.code], asOf);   // D04b
  return { sections, notes };
}

// ---- Analytic: htn-treatment ----
// Antihypertensive classes in use, number of classes, dual RAAS blockade, resistant hypertension and therapeutic inertia (V4).
// Judgements show only with params.demoThresholds = true (CD-8); params.bpGoal as in `htn-bp-control`.
Object.assign(CLASS_NAMES, { ccb: 'calcium channel blocker', thiazide: 'thiazide', betablocker: 'beta blocker', mra: 'MRA', loop: 'loop diuretic' });
const HTN_CLASSES = ['acei', 'arb', 'ccb', 'thiazide', 'betablocker', 'mra', 'loop'];
const DIURETICS = ['thiazide', 'loop', 'mra'];
const classesOf = set => HTN_CLASSES.filter(c => set.has(c)).map(c => CLASS_NAMES[c]).join(', ') || 'none recognised';
const HTN_TITLE = 'Hypertension: treatment, resistance and inertia';
const HTN_ITEMS = 'Classes read (demo list): ACE inhibitor, ARB, calcium channel blocker, thiazide, beta blocker, MRA, loop diuretic. Other antihypertensives are not read.';
const htnTreatNote = (on, goal) => (on
  ? `DEMO thresholds are ON, clinician review needed: dual blockade = ACE inhibitor and ARB together; resistant = latest blood pressure not below ${goal} on ${THRESHOLDS.resistantClasses}+ classes including a diuretic (adherence, measurement and secondary causes are NOT checked); inertia = two consecutive readings not below goal with no new class or drug / dose change up to ${THRESHOLDS.inertiaMaxDays} days after the second (${THRESHOLDS.inertiaMinDays} to ${THRESHOLDS.inertiaMaxDays - 1} days elapsed is "possible").`
  : 'Demo thresholds are OFF (CD-8): dual blockade, resistance and inertia are not judged. To show them, run with the demo thresholds setting on (the blood pressure goal setting is optional).');
const dualRaas = set => set.has('acei') && set.has('arb');

async function htnTreatV1(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx1), notes, 'medication'));
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], found = new Map(), fids = new Map();
    for (const r of meds) for (const c of HTN_CLASSES) if (DRUG_CLASSES[c].some(d => mention(r.label, d.terms) !== null)) { found.set(c, (found.get(c) || 0) + r.n); fids.set(c, (fids.get(c) || []).concat(r.ids || [])); }
    for (const c of HTN_CLASSES) if (found.has(c)) { detail.push([id, CLASS_NAMES[c], found.get(c)]); drill.push(refsOf('MedicationRequest', fids.get(c))); }
    overview.push([id, (dx.get(id) || []).filter(r => mention(r.label, HTN.terms) !== null).reduce((a, r) => a + r.n, 0), records(meds), classesOf(new Set(found.keys())), found.size, ...(on ? [found.size ? yn(dualRaas(found)) : null] : []), found.size ? 'drug names found in text' : meds.length ? 'no antihypertensive named' : 'not enough data in text']);
  }
  notes.unshift(`V1 reads text only: classes are found by demo dictionary words. ${HTN_ITEMS} A mention is not proof of current use. No codes and no dates, so resistance and inertia are not judged (V4 reads dates).`, htnTreatNote(false, goal));
  return { sections: [section('overview', HTN_TITLE, ['Case', 'Records naming hypertension', 'Medication records', 'Antihypertensive classes named', 'Number of classes', ...(on ? ['ACEi and ARB both named (demo)'] : []), 'Data status'], overview),
    dr(drill, section('detail', 'Antihypertensive classes named in text', ['Case', 'Class', 'Records'], detail))], notes };
}

async function htnTreatV2(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx2), notes, 'medication'));
  const overview = [], detail = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], coded = codedRows(meds), found = new Map(), fids = new Map(), ok = coded.length > 0;
    for (const r of coded) { const c = drugClass({ code: r.code }); if (HTN_CLASSES.includes(c)) { found.set(c, (found.get(c) || 0) + r.n); fids.set(c, (fids.get(c) || []).concat(r.ids || [])); } }
    for (const c of HTN_CLASSES) if (found.has(c)) { detail.push([id, CLASS_NAMES[c], found.get(c)]); drill.push(refsOf('MedicationRequest', fids.get(c))); }
    overview.push([id, countHtn(codedRows(dx.get(id) || [])), records(coded), records(meds) - records(coded), ok ? classesOf(new Set(found.keys())) : null, ok ? found.size : null,
      ...(on ? [ok ? yn(dualRaas(found)) : NOT_ENOUGH] : []), ok ? 'coded medications found' : NOT_ENOUGH]);
  }
  notes.unshift(`V2 uses codes only (demo RxNorm list). ${HTN_ITEMS} A recorded class may be past use. A record without a code is not read, so "none" is not proof of absence. No dates, so resistance and inertia are not judged (V4 reads dates).`, htnTreatNote(false, goal));
  if (on) notes.push('DEMO thresholds are ON for dual blockade only (ACE inhibitor and ARB both recorded at any time, which may be a switch rather than overlap).');
  return { sections: [section('overview', HTN_TITLE, ['Case', 'Coded hypertension records', 'Coded medication records', 'Medication records without a code', 'Antihypertensive classes recorded', 'Number of classes', ...(on ? ['ACEi and ARB both recorded (demo)'] : []), 'Data status'], overview),
    dr(drill, section('detail', 'Antihypertensive classes (no time order)', ['Case', 'Class', 'Records'], detail))], notes };
}

async function htnTreatV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx4, [asOf]), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx4, [asOf]), notes, 'medication'));
  let ob = new Map(), complete = new Set(), cut = false;
  if (on) { const rows = await ctx.query(SQL.bp4); cut = rows.length > MAX_ROWS; ob = group(capRows(rows, notes, 'lab')); complete = new Set([...ob.keys()].slice(0, -1)); }
  const overview = [], detail = [], episodes = [], drill = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], coded = codedRows(meds), ok = coded.length > 0;
    const drugs = coded.map(r => ({ code: r.code.trim(), cls: drugClass({ code: r.code }), first: realDate(r.first), last: realDate(r.last), ids: r.ids })).filter(d => HTN_CLASSES.includes(d.cls));
    const changes = changesOf(drugs), recent = new Set(drugs.filter(d => !asOf || (d.last && daysBetween(d.last, asOf) <= THRESHOLDS.recentRxDays)).map(d => d.cls));
    for (const c of changes) { detail.push([id, c.first, CLASS_NAMES[c.cls], c.code, c.kind, c.last]); drill.push(refsOf('MedicationRequest', c.ids)); }
    const row = [id, countHtn(codedRows(dx.get(id) || [])), records(coded), records(meds) - records(coded), ok ? classesOf(recent) : null, ok ? recent.size : null];
    if (on) {
      const P = cut && !complete.has(id) && ob.has(id) ? pairDays([], asOf) : pairDays(ob.get(id) || [], asOf), pr = P.pairs, l = pr[pr.length - 1] || null, n = pr.length;
      const control = pr.map(p => ({ d: p.d, v: atBpGoal(p.s, p.dd, goal) ? 0 : 1 })), pairs = inertiaPairs(control, changes, 0.5, asOf);
      const current = n >= 2 && control[n - 1].v === 1 && control[n - 2].v === 1 ? pairs[pairs.length - 1] : null;
      const diuretic = DIURETICS.some(c => recent.has(c));
      const resistant = !ok || !l ? NOT_ENOUGH : atBpGoal(l.s, l.dd, goal) ? 'no (latest at goal)' : recent.size < THRESHOLDS.resistantClasses ? `no (fewer than ${THRESHOLDS.resistantClasses} classes)` : !diuretic ? 'no (no diuretic among the classes)' : `resistant: ${recent.size} classes incl. a diuretic, latest ${l.s}/${l.dd}, review`;
      const status = !ok || n < 2 ? NOT_ENOUGH : current ? current.status : 'last two readings not both above goal';
      for (const p of ok ? pairs : []) episodes.push([id, p.first.d, p.second.d, goal, p.change ? p.change.first : null, p.change ? CLASS_NAMES[p.change.cls] : null, p.status]);
      row.push(goal, l ? yn(atBpGoal(l.s, l.dd, goal)) : null, ok ? (dualRaas(recent) ? 'flag: ACEi and ARB together, review' : 'no flag') : NOT_ENOUGH, resistant, status, ok ? pairs.filter(p => p.status === 'inertia').length : null);
    }
    row.push(ok ? 'coded medications found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}. "Recent" means a medication record in the last ${THRESHOLDS.recentRxDays} days; classes, dual blockade and resistance are judged on recent records.`
    : 'V4 uses codes and record dates. No as-of date was given, so any medication record counts as recent.')
    + ` ${HTN_ITEMS} Medication records have no stop date, so "recent" is not proof of current use. A "new class" is the first record of a class in the data; a different code in the same class is a drug or dose change; a dose change under an unchanged code is not seen. A reading is a day with both systolic and diastolic results (see htn-bp-control).`, htnTreatNote(on, goal));
  const sections = [section('overview', HTN_TITLE, ['Case', 'Coded hypertension records', 'Coded medication records', 'Medication records without a code', `Antihypertensive classes (last ${THRESHOLDS.recentRxDays} days)`, 'Number of classes',
    ...(on ? ['Goal used (mmHg)', 'Latest BP at goal (demo)', 'Dual RAAS blockade (demo)', 'Resistant hypertension (demo)', 'Inertia now (demo)', 'Past inertia pairs (demo)'] : []), 'Data status'], overview),
  section('detail', 'Antihypertensive drug starts and changes', ['Case', 'First record', 'Class', 'RxNorm code', 'Kind', 'Last record'], detail)];
  if (drill.some(l => l.length)) sections[1].drill = drill;   // IR6b7: one list of source records per row
  sections.push(...classTimelines(detail, ctx.cases, notes, drill));
  if (on) sections.push(section('inertia', 'Consecutive readings not below goal (demo)', ['Case', 'First day', 'Second day', 'Goal (mmHg)', 'Change on', 'Changed class', 'Status'], episodes));
  return { sections, notes };
}

// ---- Analytic: htn-safety ----
// Monitoring and safety around ACEi / ARB, thiazide and beta blocker. Judgements show only with params.demoThresholds = true (CD-8).
Object.assign(THRESHOLDS, {
  raasMonitorMinDays: R.value('htn', 'raasMonitorMinDays'), raasMonitorMaxDays: R.value('htn', 'raasMonitorMaxDays'), // potassium and creatinine (or eGFR) expected from the first to the last of these days after the first ACEi / ARB record
  hyperK: R.value('htn', 'hyperK'),                                    // potassium (mmol/L) above this after the start is flagged
  egfrDropPct: 30, egfrDropDays: 90,              // eGFR fall (%) from the last result on or before the start to the lowest within these days after it
  hypoNa: 135                                     // sodium (mmol/L) below this on a thiazide is flagged
});
const K_LAB = { code: '2823-3', unit: 'mmol/L' }, NA_LAB = { code: '2951-2', unit: 'mmol/L' }, CREAT = T.LABS.creatinine;
const HS_CLASSES = ['acei', 'arb', 'thiazide', 'betablocker'];
const RESP = [snomed('asthma', /^J45(\.|$)/), snomed('copd', /^J4[34](\.|$)/)];
const HS_IN = [K_LAB.code, NA_LAB.code, CREAT.code, EGFR.code].map(c => `'${c}'`).join(', ');   // dictionary constants only
Object.assign(SQL, {
  hl2: `SELECT patient_id, code, MIN(value)::float8 AS lo, MAX(value)::float8 AS hi FROM ob WHERE value IS NOT NULL AND ((code = '${K_LAB.code}' AND unit = '${K_LAB.unit}') OR (code = '${NA_LAB.code}' AND unit = '${NA_LAB.unit}')) GROUP BY patient_id, code ORDER BY patient_id, code ${LIMIT}`,
  hl4: `SELECT patient_id, code, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, (array_agg(fhir_resource_id ORDER BY fhir_resource_id))[1:50] AS ids FROM ob WHERE value IS NOT NULL AND effective_date IS NOT NULL AND code IN (${HS_IN}) GROUP BY patient_id, code, unit, effective_date::date, value ORDER BY patient_id, code, effective_date::date, value ${LIMIT}`,
  obc4: "SELECT patient_id, COUNT(*) FILTER (WHERE NULLIF(btrim(code), '') IS NOT NULL)::int AS n FROM ob GROUP BY patient_id ORDER BY patient_id"
});
const HS_TITLE = 'Hypertension: monitoring and medication safety';
const HS_ITEMS = 'Checks: potassium and creatinine (or eGFR) after an ACEi / ARB start, hyperkalaemia and eGFR fall after the start, thiazide with low sodium, beta blocker with asthma / COPD. A flag is a prompt to review, never an instruction to change treatment.';
const hsNote = on => (on
  ? `DEMO thresholds are ON, clinician review needed: after the first ACEi / ARB record, potassium and creatinine (or eGFR) expected ${THRESHOLDS.raasMonitorMinDays} to ${THRESHOLDS.raasMonitorMaxDays} days later; potassium above ${THRESHOLDS.hyperK} mmol/L after the start is flagged; an eGFR fall of more than ${THRESHOLDS.egfrDropPct}% within ${THRESHOLDS.egfrDropDays} days of the start (from the last result on or before it) is flagged; a thiazide with latest sodium below ${THRESHOLDS.hypoNa} mmol/L is flagged; a beta blocker with asthma or COPD coded is flagged.`
  : 'Demo thresholds are OFF (CD-8): no safety check is judged. To show them, run with the demo thresholds setting on.');
const hasResp = rows => rows.some(r => RESP.some(c => hasCondition(r, c)));

async function hsV1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx1), notes, 'medication')), ob = group(capRows(await ctx.query(SQL.ob1), notes, 'lab'));
  const overview = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], dxRows = dx.get(id) || [], obRows = ob.get(id) || [];
    const named = c => countWhere(meds, r => DRUG_CLASSES[c].some(d => mention(r.label, d.terms) !== null));
    const low = terms => { const v = []; for (const r of obRows) { const a = mention(r.label, terms), w = a === null ? null : writtenValue(a); if (w && !w.unit) v.push(w.value); } return v.length ? Math.min(...v) : null; };
    const hi = terms => { const v = []; for (const r of obRows) { const a = mention(r.label, terms), w = a === null ? null : writtenValue(a); if (w && !w.unit) v.push(w.value); } return v.length ? Math.max(...v) : null; };
    const text = meds.length || dxRows.length || obRows.length;
    overview.push([id, ...HS_CLASSES.map(c => (meds.length ? named(c) : null)), countWhere(dxRows, r => RESP.some(c => mention(r.label, c.terms) !== null)), hi(['potassium', 'k+']), low(['sodium']), low(EGFR.terms), text ? 'text read' : 'not enough data in text']);
  }
  notes.unshift(`V1 reads text only: drugs and asthma / COPD are found by demo dictionary words; a lab counts only when a number is written straight after its word. ${HS_ITEMS} No codes and no dates, so nothing is judged (V4 reads dates).`, hsNote(false));
  return { sections: [section('overview', HS_TITLE, ['Case', 'ACEi records naming it', 'ARB records naming it', 'Thiazide records naming it', 'Beta blocker records naming it', 'Records naming asthma / COPD', 'Highest potassium written', 'Lowest sodium written', 'Lowest eGFR written', 'Data status'], overview)],
    notes: on ? [...notes, 'V1 judges nothing: the demo thresholds setting has no effect in text mode.'] : notes };
}

async function hsV2(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx2), notes, 'medication')), lab = group(capRows(await ctx.query(SQL.hl2), notes, 'lab'));
  const eg = new Map((await ctx.query(SQL.eg2)).map(r => [r.patient_id, Number(r.v)]));
  const overview = [];
  for (const id of ctx.cases) {
    const coded = codedRows(rx.get(id) || []), ok = coded.length > 0, found = new Set();
    for (const r of coded) { const c = drugClass({ code: r.code }); if (HS_CLASSES.includes(c)) found.add(c); }
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, L = lab.get(id) || [];
    const k = L.find(r => r.code === K_LAB.code), na = L.find(r => r.code === NA_LAB.code), resp = hasResp(dxRows), raas = found.has('acei') || found.has('arb');
    const row = [id, ...['acei', 'arb', 'thiazide', 'betablocker'].map(c => (ok ? yn(found.has(c)) : null)), has ? yn(resp) : null, k ? Number(k.hi) : null, na ? Number(na.lo) : null, eg.has(id) ? eg.get(id) : null];
    if (on) row.push(!ok ? NOT_ENOUGH : !raas ? 'ACEi / ARB not recorded' : !k ? 'cannot judge (no potassium)' : Number(k.hi) > THRESHOLDS.hyperK ? `possible hyperkalaemia, undated (highest ${Number(k.hi)})` : 'no flag',
      !ok ? NOT_ENOUGH : !found.has('thiazide') ? 'thiazide not recorded' : !na ? 'cannot judge (no sodium)' : Number(na.lo) < THRESHOLDS.hypoNa ? `possible low sodium on thiazide, undated (lowest ${Number(na.lo)})` : 'no flag',
      !ok ? NOT_ENOUGH : !found.has('betablocker') ? 'beta blocker not recorded' : !has ? 'cannot judge (no diagnosis codes)' : resp ? 'flag: beta blocker with asthma / COPD, review' : 'no flag');
    row.push(ok ? 'coded medications found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift(`V2 uses codes only (demo lists). No dates, so potassium is the HIGHEST and sodium and eGFR the LOWEST value ever recorded, and a drug may be past use: every check is only a prompt to look (V4 reads dates). Monitoring after an ACEi / ARB start and the eGFR fall need dates and are not judged here. ${HS_ITEMS} A record without a code is not read.`, hsNote(false));
  if (on) notes.push('DEMO thresholds are ON for potassium, sodium and the beta blocker check only, worded as "possible" because they are undated.');
  return { sections: [section('overview', HS_TITLE, ['Case', 'ACEi recorded', 'ARB recorded', 'Thiazide recorded', 'Beta blocker recorded', 'Asthma / COPD coded', 'Highest potassium (undated)', 'Lowest sodium (undated)', 'Lowest eGFR (undated)',
    ...(on ? ['Hyperkalaemia on ACEi / ARB (demo, undated)', 'Thiazide with low sodium (demo, undated)', 'Beta blocker with asthma / COPD (demo)'] : []), 'Data status'], overview)], notes };
}

async function hsV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx4, [asOf]), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx4, [asOf]), notes, 'medication'));
  const labRows = await ctx.query(SQL.hl4), cut = labRows.length > MAX_ROWS, lab = group(capRows(labRows, notes, 'lab')), done = new Set([...lab.keys()].slice(0, -1));
  const coded = new Map((await ctx.query(SQL.obc4)).map(r => [r.patient_id, r.n]));
  const pts = (rows, l) => rows.filter(r => r.code === l.code && r.unit === l.unit && realDate(r.d) && (!asOf || r.d <= asOf)).map(r => ({ d: r.d, v: Number(r.v), ids: Array.isArray(r.ids) ? r.ids : [] })).sort((a, b) => cmp(a.d, b.d));
  const overview = [], detail = [], checks = [], drill = [], checksDrill = [];
  const lrefs = a => refsOf('Observation', a.flatMap(p => p.ids));   // row IR6b8: ids only
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], cm = codedRows(meds), ok = cm.length > 0, skipped = cut && !done.has(id) && lab.has(id), L = skipped ? [] : lab.get(id) || [];
    const drugs = cm.map(r => ({ code: r.code.trim(), cls: drugClass({ code: r.code }), first: realDate(r.first), last: realDate(r.last), n: r.n, ids: r.ids })).filter(d => HS_CLASSES.includes(d.cls));
    const recent = new Set(drugs.filter(d => !asOf || (d.last && daysBetween(d.last, asOf) <= THRESHOLDS.recentRxDays)).map(d => d.cls));
    const raasDrugs = drugs.filter(d => d.cls === 'acei' || d.cls === 'arb'), starts = raasDrugs.map(d => d.first).filter(Boolean).sort(), start = starts[0] || null;
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, resp = hasResp(dxRows);
    const K = pts(L, K_LAB), NA = pts(L, NA_LAB), CR = pts(L, CREAT), EG = pts(L, EGFR), last = a => a[a.length - 1] || null;
    for (const d of drugs) { detail.push([id, CLASS_NAMES[d.cls], d.code, d.first, d.last, d.n]); drill.push(refsOf('MedicationRequest', d.ids)); }
    const rx_ = cls => refsOf('MedicationRequest', drugs.filter(d => d.cls === cls).flatMap(d => d.ids || []));
    const row = [id, start, ok ? HS_CLASSES.filter(c => recent.has(c)).map(c => CLASS_NAMES[c]).join(', ') || 'none recently' : null, last(K) ? last(K).v : null, last(NA) ? last(NA).v : null, last(EG) ? last(EG).v : null];
    if (on) {
      const labs = (coded.get(id) || 0) > 0, win = a => a.filter(p => daysBetween(start, p.d) >= THRESHOLDS.raasMonitorMinDays && daysBetween(start, p.d) <= THRESHOLDS.raasMonitorMaxDays);
      const gate = () => (!ok ? NOT_ENOUGH : !raasDrugs.length ? 'ACEi / ARB not recorded' : !start ? 'cannot judge (first record undated)' : null);
      const monitor = a => gate() || (!labs ? NOT_ENOUGH : win(a).length ? `done (${win(a)[0].d})` : asOf && daysBetween(start, asOf) < THRESHOLDS.raasMonitorMaxDays ? 'window still open' : 'not done in window: gap to review');
      const hk = gate() || (K.filter(p => p.d >= start).length ? (() => { const m = K.filter(p => p.d >= start).reduce((a, p) => (p.v > a.v ? p : a)); return m.v > THRESHOLDS.hyperK ? `flag: potassium ${m.v} on ${m.d} after the start, review` : 'no flag'; })() : labs ? 'no potassium after the start' : NOT_ENOUGH);
      const drop = gate() || (() => {
        const base = last(EG.filter(p => p.d <= start)), after = EG.filter(p => p.d > start && daysBetween(start, p.d) <= THRESHOLDS.egfrDropDays);
        if (!base) return labs ? 'cannot judge (no eGFR on or before the start)' : NOT_ENOUGH;
        if (!after.length) return `cannot judge (no eGFR within ${THRESHOLDS.egfrDropDays} days after the start)`;
        const low = Math.min(...after.map(p => p.v)), pct = Math.round((base.v - low) / base.v * 1000) / 10;
        return pct > THRESHOLDS.egfrDropPct ? `flag: eGFR fell ${pct}% (${base.v} to ${low}), review` : `no flag (fall ${pct}%)`;
      })();
      const thz = !ok ? NOT_ENOUGH : !recent.has('thiazide') ? 'thiazide not recorded recently' : !last(NA) ? (labs ? 'cannot judge (no sodium)' : NOT_ENOUGH) : last(NA).v < THRESHOLDS.hypoNa ? `flag: sodium ${last(NA).v} on a thiazide, review` : 'no flag';
      const bb = !ok ? NOT_ENOUGH : !recent.has('betablocker') ? 'beta blocker not recorded recently' : !has ? 'cannot judge (no diagnosis codes)' : resp ? 'flag: beta blocker with asthma / COPD, review' : 'no flag';
      const mk = a => (ok ? monitor(a) : NOT_ENOUGH);
      const res = [mk(K), mk(CR.length ? CR : EG), hk, drop, thz, bb];
      if (ok) {   // IR6b8: the records each check read; none when it stopped before reading (gate, no labs, class not recent)
        const g = gate() !== null, raas = rx_('acei').concat(rx_('arb')), cr = CR.length ? CR : EG;
        const base = g ? null : last(EG.filter(p => p.d <= start)), after = g ? [] : EG.filter(p => p.d > start && daysBetween(start, p.d) <= THRESHOLDS.egfrDropDays);
        checksDrill.push(g || !labs ? [] : [...raas, ...lrefs(win(K))], g || !labs ? [] : [...raas, ...lrefs(win(cr))], g ? [] : [...raas, ...lrefs(K.filter(p => p.d >= start))],
          g || !base || !after.length ? [] : [...raas, ...lrefs([base]), ...lrefs(after)],
          recent.has('thiazide') ? [...rx_('thiazide'), ...lrefs(last(NA) ? [last(NA)] : [])] : [], recent.has('betablocker') ? rx_('betablocker') : []);
      }
      if (ok) checks.push([id, 'Potassium after ACEi / ARB start', `start ${start ?? 'none'}; potassium results ${K.length}`, res[0]], [id, 'Creatinine or eGFR after start', `start ${start ?? 'none'}; creatinine ${CR.length}, eGFR ${EG.length} results`, res[1]], [id, 'Hyperkalaemia after start', `highest potassium after start ${K.filter(p => start && p.d >= start).length ? Math.max(...K.filter(p => p.d >= start).map(p => p.v)) : 'none'}`, res[2]],
        [id, 'eGFR fall after start', `eGFR results ${EG.length}`, res[3]], [id, 'Thiazide with low sodium', `thiazide ${yn(recent.has('thiazide'))}; latest sodium ${last(NA) ? last(NA).v : 'none'}`, res[4]], [id, 'Beta blocker with asthma / COPD', `beta blocker ${yn(recent.has('betablocker'))}; asthma / COPD coded ${yn(resp)}`, res[5]]);
      row.push(...res, ok ? res.filter(isFlag).length : null);
    }
    row.push(skipped ? 'not read (row limit reached)' : ok ? 'coded medications found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}. "Recent" means a medication record in the last ${THRESHOLDS.recentRxDays} days; the start is the first record of an ACEi or ARB in the data (it may have started earlier).` : 'V4 uses codes and record dates. No as-of date was given: any medication record counts as recent and a monitoring window is never "still open".')
    + ` ${HS_ITEMS} Medication records have no stop date, so "recent" is not proof of current use. Undated lab results are not read. A case with no coded lab record at all is "${NOT_ENOUGH}" for monitoring, not "gap". Demo codes only.`, hsNote(on));
  const sections = [section('overview', HS_TITLE, ['Case', 'First ACEi / ARB record', `ACEi, ARB, thiazide, beta blocker (last ${THRESHOLDS.recentRxDays} days)`, 'Latest potassium', 'Latest sodium', 'Latest eGFR',
    ...(on ? ['Potassium after start (demo)', 'Creatinine or eGFR after start (demo)', 'Hyperkalaemia after start (demo)', 'eGFR fall after start (demo)', 'Thiazide with low sodium (demo)', 'Beta blocker with asthma / COPD (demo)', 'Safety flags (demo)'] : []), 'Data status'], overview),
  section('detail', 'ACEi, ARB, thiazide and beta blocker records', ['Case', 'Class', 'RxNorm code', 'First record', 'Last record', 'Records'], detail)];
  if (drill.some(l => l.length)) sections[1].drill = drill;   // IR6b8: one list of source records per row
  if (on) { sections.push(section('checks', 'Safety checks and their inputs (demo)', ['Case', 'Check', 'Inputs', 'Result'], checks)); if (checksDrill.some(l => l.length)) sections[2].drill = checksDrill; }
  return { sections, notes };
}

// ---- Analytic: htn-risk-followup ----
// Target-organ findings, risk factors (LDL, BMI, smoking records) and follow-up (days since the last BP, missed follow-up, BP at the last 3 encounters).
// No risk score is computed. Judgements show only with params.demoThresholds = true (CD-8); params.bpGoal as in `htn-bp-control`.
Object.assign(THRESHOLDS, {
  followupDaysAtGoal: 180,                        // next BP expected within this many days of a reading at goal
  followupDaysAbove: 90,                          // ... or this many after a reading not at goal
  encountersLookedAt: 3                           // "BP measured at the last N encounters"
});
const SMOKING = { code: '72166-2', terms: ['smoker', 'smoking', 'tobacco'] };
const TARGET = [
  { name: 'CKD', c: CKD },
  { name: 'LVH', c: { snomed: '55827005', icd10: /^I51\.7/, terms: ['left ventricular hypertrophy', 'lvh'] } },
  { name: 'HF', c: INDICATIONS.HF },
  { name: 'stroke', c: INDICATIONS.ASCVD[1] },
  { name: 'CAD', c: INDICATIONS.ASCVD[0] },
  { name: 'AF', c: snomed('afib', /^I48(\.|$)/) }
];
const tNamed = dxRows => TARGET.filter(x => dxRows.some(r => hasCondition(r, x.c))).map(x => x.name);
Object.assign(SQL, {
  sm2: `SELECT patient_id, COUNT(*)::int AS n FROM ob WHERE code = '${SMOKING.code}' GROUP BY patient_id ORDER BY patient_id ${LIMIT}`,
  sm4: `SELECT patient_id, COUNT(*)::int AS n, to_char(MAX(effective_date::date) FILTER (WHERE $2::date IS NULL OR effective_date::date <= $2::date), 'YYYY-MM-DD') AS d, (array_agg(fhir_resource_id ORDER BY effective_date DESC, fhir_resource_id) FILTER (WHERE effective_date IS NULL OR $2::date IS NULL OR effective_date::date <= $2::date))[1:50] AS ids FROM ob WHERE code = '${SMOKING.code}' GROUP BY patient_id ORDER BY patient_id ${LIMIT}`,
  en2: `SELECT patient_id, COUNT(*)::int AS n FROM en GROUP BY patient_id ORDER BY patient_id ${LIMIT}`,
  en4: `SELECT patient_id, d, bp, id FROM (SELECT e.patient_id, e.fhir_resource_id AS id, to_char(e.start_date::date, 'YYYY-MM-DD') AS d, EXISTS (SELECT 1 FROM ob o WHERE o.patient_id = e.patient_id AND o.value IS NOT NULL AND o.code IN ('${SBP.code}', '${DBP.code}') AND o.effective_date::date = e.start_date::date) AS bp, ROW_NUMBER() OVER (PARTITION BY e.patient_id ORDER BY e.start_date::date DESC) AS rn FROM en e WHERE e.start_date IS NOT NULL AND ($2::date IS NULL OR e.start_date::date <= $2::date)) t WHERE rn <= ${THRESHOLDS.encountersLookedAt} ORDER BY patient_id, rn ${LIMIT}`
});
const RF_TITLE = 'Hypertension: target organ, risk factors and follow-up';
const RF_ITEMS = 'Items: CKD, LVH, HF, stroke, CAD, AF; eGFR and UACR; latest LDL and BMI; smoking-status records (the category is not available in the case view, only that a record exists); follow-up. No risk score is computed.';
const rfNote = (on, goal) => (on
  ? `DEMO thresholds are ON, clinician review needed: CKD stage by eGFR only (G1 90+, G2 60-89, G3a 45-59, G3b 30-44, G4 15-29, G5 below 15, not a diagnosis); albuminuria A1 below ${THRESHOLDS.albuminuriaA2}, A2 ${THRESHOLDS.albuminuriaA2}-${THRESHOLDS.albuminuriaA3}, A3 above ${THRESHOLDS.albuminuriaA3} mg/g; obesity = coded or BMI ${THRESHOLDS.obeseBmi}+; next BP expected within ${THRESHOLDS.followupDaysAtGoal} days of a reading below ${goal} and within ${THRESHOLDS.followupDaysAbove} days of one not below it.`
  : 'Demo thresholds are OFF (CD-8): no stage, category, obesity or follow-up judgement. To show them, run with the demo thresholds setting on (the blood pressure goal setting is optional).');

async function rfV1(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.ob1), notes, 'lab'));
  const overview = [];
  for (const id of ctx.cases) {
    const dxRows = dx.get(id) || [], obRows = ob.get(id) || [];
    const found = TARGET.filter(x => dxRows.some(r => mention(r.label, x.c.terms) !== null)).map(x => x.name);
    const vals = terms => { const v = []; for (const r of obRows) { const a = mention(r.label, terms), w = a === null ? null : writtenValue(a); if (w && !w.unit) v.push(w.value); } return v; };
    const eg = vals(EGFR.terms), ua = vals(UACR.terms), ld = vals(['ldl']), bm = vals(['bmi', 'body mass index']);
    const text = dxRows.length || obRows.length;
    overview.push([id, dxRows.length ? found.join(', ') || 'none named' : null, eg.length ? Math.min(...eg) : null, ua.length ? Math.max(...ua) : null, ld.length ? Math.max(...ld) : null, bm.length ? Math.max(...bm) : null,
      countWhere(obRows, r => mention(r.label, SMOKING.terms) !== null), text ? 'text read' : 'not enough data in text']);
  }
  notes.unshift(`V1 reads text only: findings are found by demo dictionary words; a lab counts only when a number is written straight after its word. ${RF_ITEMS} No codes and no dates, so nothing is judged and follow-up is not assessed (V4 reads dates).`, rfNote(false, goal));
  return { sections: [section('overview', RF_TITLE, ['Case', 'Target-organ findings named', 'Lowest eGFR written', 'Highest UACR written', 'Highest LDL written', 'Highest BMI written', 'Records naming smoking', 'Data status'], overview)],
    notes: on ? [...notes, 'V1 judges nothing: the demo thresholds setting has no effect in text mode.'] : notes };
}

async function rfV2(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem'));
  const val = async sql => new Map((await ctx.query(sql)).map(r => [r.patient_id, Number(r.v ?? r.n)]));
  const egfr = await val(SQL.eg2), uacr = await val(SQL.uc2), smoke = await val(SQL.sm2), enc = await val(SQL.en2);
  const overview = [];
  for (const id of ctx.cases) {
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, named = tNamed(dxRows), e = egfr.get(id), u = uacr.get(id);
    const row = [id, has ? named.join(', ') || 'none coded' : null, e === undefined ? null : e, u === undefined ? null : u, smoke.get(id) || 0, enc.get(id) || 0];
    if (on) row.push(ckdStage(e), albCategory(u));
    row.push(has || e !== undefined || u !== undefined ? 'coded data found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift(`V2 uses codes only. No dates, so the eGFR is the LOWEST and the UACR the HIGHEST value ever recorded, LDL and BMI are not read, and follow-up (days since the last BP, missed follow-up, BP at the last encounters) is not assessed (V4 reads dates). ${RF_ITEMS}`, rfNote(false, goal));
  if (on) notes.push('DEMO thresholds are ON for the CKD stage and albuminuria category only, from the worst undated value (a prompt to look, not a stage).');
  return { sections: [section('overview', RF_TITLE, ['Case', 'Target-organ findings coded', 'Lowest eGFR (undated)', 'Highest UACR (undated, mg/g)', 'Smoking-status records', 'Encounter records', ...(on ? ['CKD stage by eGFR (demo, undated)', 'Albuminuria category (demo, undated)'] : []), 'Data status'], overview)], notes };
}

async function rfV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dxd4, [asOf]), notes, 'problem'));
  const bpRows = await ctx.query(SQL.bp4), cut = bpRows.length > MAX_ROWS, bp = group(capRows(bpRows, notes, 'lab')), done = new Set([...bp.keys()].slice(0, -1));
  const latest = async sql => new Map((await ctx.query(sql, [asOf])).map(r => [r.patient_id, { v: Number(r.v), d: realDate(r.d), id: r.id }]));
  const egfr = await latest(SQL.egd4), uacr = await latest(SQL.uc4), ldl = await latest(SQL.ld4), bmi = await latest(SQL.bm4);
  const smoke = new Map((await ctx.query(SQL.sm4, [asOf])).map(r => [r.patient_id, r])), enc = group(capRows(await ctx.query(SQL.en4, [asOf]), notes, 'encounter'));
  const overview = [], drill = [];
  let cutRefs = 0;
  for (const id of ctx.cases) {
    const skipped = cut && !done.has(id) && bp.has(id), P = pairDays(skipped ? [] : bp.get(id) || [], asOf), l = P.pairs[P.pairs.length - 1] || null;
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, named = tNamed(dxRows), e = egfr.get(id), u = uacr.get(id), b = bmi.get(id), ld = ldl.get(id), sm = smoke.get(id), en = enc.get(id) || [];
    const days = l && asOf ? daysBetween(l.d, asOf) : null;
    const row = [id, has ? named.join(', ') || 'none coded' : null, e ? e.v : null, u ? u.v : null, ld ? ld.v : null, b ? b.v : null, sm ? sm.n : 0, sm && sm.d ? sm.d : null, l ? l.d : null, days,
      en.length || null, en.length ? en.filter(r => r.bp).length : null];
    if (on) {
      const obese = named.includes('obesity') || (b && b.v >= THRESHOLDS.obeseBmi), atGoal = l ? atBpGoal(l.s, l.dd, goal) : null;
      const interval = l ? (atGoal ? THRESHOLDS.followupDaysAtGoal : THRESHOLDS.followupDaysAbove) : null;
      const missed = !l ? NOT_ENOUGH : !asOf ? 'cannot judge (no as-of date)' : days > interval ? `overdue by ${days - interval} days (expected within ${interval})` : 'on time';
      row.push(e ? ckdStage(e.v) : null, u ? albCategory(u.v) : null, b || has ? yn(obese) : null, interval, missed);
    }
    row.push(skipped ? 'not read (row limit reached)' : has || e || u || l ? 'coded data found' : NOT_ENOUGH);
    overview.push(row);
    // IR6b9: the records the row shows, ids only. Single results and encounters come first, so the 50 cap drops older findings or smoking records.
    const refs = [
      ...[e, u, ld, b].flatMap(x => (x && x.id !== null && x.id !== undefined ? refsOf('Observation', [x.id]) : [])),
      ...refsOf('Observation', l ? l.ids : []),
      ...refsOf('Encounter', en.map(r => r.id).filter(x => x !== null && x !== undefined)),
      ...refsOf('Condition', dxRows.filter(r => TARGET.some(x => hasCondition(r, x.c))).flatMap(r => (Array.isArray(r.ids) ? r.ids : []))),
      ...refsOf('Observation', sm ? sm.ids : [])];
    if (refs.length > 50) cutRefs++;
    drill.push(refs.slice(0, 50));
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}; the eGFR, UACR, LDL and BMI are the latest on or before that date.` : 'V4 uses codes and record dates. No as-of date was given: days since the last BP and missed follow-up cannot be given.')
    + ` ${RF_ITEMS} "BP at the last ${THRESHOLDS.encountersLookedAt} encounters" counts encounters with a systolic or diastolic result on the same date as the encounter start; encounters without a start date are not used.`, rfNote(on, goal));
  if (cutRefs) notes.push(`Source references are limited to 50 per row; ${cutRefs} row(s) list only the first 50.`);
  const out = { sections: [section('overview', RF_TITLE, ['Case', 'Target-organ findings coded', 'Latest eGFR', 'Latest UACR (mg/g)', 'Latest LDL (mg/dL)', 'Latest BMI', 'Smoking-status records', 'Latest smoking-status record', 'Latest BP day', 'Days since latest BP', `Encounters looked at (last ${THRESHOLDS.encountersLookedAt})`, 'Of these with a BP on the day',
    ...(on ? ['CKD stage by eGFR (demo)', 'Albuminuria category (demo)', 'Obesity (demo)', 'Expected BP interval (days, demo)', 'Missed follow-up (demo)'] : []), 'Data status'], overview)], notes };
  if (drill.some(x => x.length)) out.sections[0].drill = drill;
  return out;
}

// ---- Analytic: dm2-htn-bundle ----
// Cardiometabolic bundle for a person with type 2 diabetes and hypertension: ABCS goals (A1c, BP, cholesterol / statin, smoking),
// renal-cardiac protection and an ordered list of care gaps. Judgements show only with params.demoThresholds = true (CD-8); params.bpGoal as in 2.6.
// Smoking: the case view cannot give the category (see 2.9), so "S" is never judged and "all goals met" covers A, B and C only.
const BU_TITLE = 'Type 2 diabetes with hypertension: cardiometabolic bundle';
const BU_ITEMS = 'ABCS: A = HbA1c at or below the individual target, B = blood pressure below goal, C = statin recorded when expected (LDL shown), S = smoking (only whether a status record exists: the category is not readable). Renal-cardiac: ACEi / ARB with albuminuria, SGLT2 inhibitor with CKD or HF. A gap is a prompt to review, never an instruction to change treatment.';
const buNote = (on, goal) => (on
  ? `DEMO thresholds are ON, clinician review needed: HbA1c target ${THRESHOLDS.target}% (${THRESHOLDS.targetRelaxed}% at age ${THRESHOLDS.relaxedAge}+ or advanced CKD); BP goal below ${goal} mmHg; statin expected with ASCVD or at age ${THRESHOLDS.statinAgeMin}-${THRESHOLDS.statinAgeMax}; albuminuria = UACR ${THRESHOLDS.albuminuriaA2}+ mg/g; CKD = coded or eGFR below ${THRESHOLDS.ckdEgfr}. "All goals met" needs A, B and C all met. Gap order: uncontrolled both, no recent HbA1c or BP, HbA1c above target, BP above goal, ACEi / ARB with albuminuria, SGLT2i with CKD or HF, statin, no recent UACR. "Recent" = within ${THRESHOLDS.screenDays} days.`
  : 'Demo thresholds are OFF (CD-8): no goal, flag or gap is judged. To show them, run with the demo thresholds setting on (the blood pressure goal setting is optional).');
// Rows of one query by case; null for a case after a row-limit cut (not read).
function readByCase(rows, notes, what) {
  const cut = rows.length > MAX_ROWS, by = group(capRows(rows, notes, what)), done = new Set([...by.keys()].slice(0, -1));
  return id => (cut && !done.has(id) && by.has(id) ? null : by.get(id) || []);
}
const stale = (x, asOf) => !x || (asOf && daysBetween(x.d, asOf) > THRESHOLDS.screenDays);

// Dated values for the bundle charts (docs/REPORT-V2.md section 2): one chart per measure, so each has one unit and units are never mixed. No threshold is read or drawn.
const BU_SERIES = [{ key: 'egfr', name: 'eGFR', lab: EGFR }, { key: 'uacr', name: 'UACR', lab: UACR }, { key: 'potassium', name: 'Potassium', lab: K_LAB }, { key: 'bmi', name: 'BMI', lab: T.LABS.bmi }, { key: 'weight', name: 'Body weight', lab: T.LABS.weight }];
Object.assign(SQL, {
  bu4: `SELECT patient_id, code, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, (array_agg(fhir_resource_id ORDER BY fhir_resource_id))[1:50] AS ids FROM ob WHERE value IS NOT NULL AND effective_date IS NOT NULL AND code IN (${BU_SERIES.map(s => `'${s.lab.code}'`).join(', ')}) GROUP BY patient_id, code, unit, effective_date::date, value ORDER BY patient_id, code, effective_date::date, value ${LIMIT}`   // dictionary constants only
});

async function buV1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx1), notes, 'medication'));
  const overview = [];
  for (const id of ctx.cases) {
    const meds = rx.get(id) || [], dxRows = dx.get(id) || [], n = c => countWhere(meds, r => DRUG_CLASSES[c].some(d => mention(r.label, d.terms) !== null));
    overview.push([id, countWhere(dxRows, r => mention(r.label, CONDITION.dm2.terms) !== null), countWhere(dxRows, r => mention(r.label, HTN.terms) !== null), meds.length ? n('statin') : null, meds.length ? n('acei') + n('arb') : null, meds.length ? n('sglt2i') : null,
      dxRows.length || meds.length ? 'text read' : 'not enough data in text']);
  }
  notes.unshift(`V1 reads text only (demo dictionary words). ${BU_ITEMS} No codes, numbers or dates are read for goals, so the bundle is not judged (V4 reads dates).`, buNote(false, bpGoalOf(params)));
  return { sections: [section('overview', BU_TITLE, ['Case', 'Records naming diabetes', 'Records naming hypertension', 'Statin records naming it', 'ACEi / ARB records naming it', 'SGLT2i records naming it', 'Data status'], overview)],
    notes: on ? [...notes, 'V1 judges nothing: the demo thresholds setting has no effect in text mode.'] : notes };
}

async function buV2(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx2), notes, 'medication'));
  const val = async sql => new Map((await ctx.query(sql)).map(r => [r.patient_id, Number(r.v ?? r.n)]));
  const egfr = await val(SQL.eg2), uacr = await val(SQL.uc2), smoke = await val(SQL.sm2);
  const overview = [];
  for (const id of ctx.cases) {
    const coded = codedRows(rx.get(id) || []), ok = coded.length > 0, has = new Set(); for (const r of coded) { const c = drugClass({ code: r.code }); if (CV_CLASSES.includes(c)) has.add(c); }
    const dxRows = codedRows(dx.get(id) || []), d = dxRows.length > 0, ind = indicationsOf(dxRows, hasCondition), e = egfr.get(id), u = uacr.get(id);
    const row = [id, d ? countDx(dxRows) : null, d ? countHtn(dxRows) : null, ok ? yn(has.has('statin')) : null, ok ? yn(has.has('acei') || has.has('arb')) : null, ok ? yn(has.has('sglt2i')) : null, d ? ind.join(', ') || 'none coded' : null, e === undefined ? null : e, u === undefined ? null : u, smoke.get(id) || 0];
    if (on) {
      const albu = u !== undefined && u >= THRESHOLDS.albuminuriaA2, ckd = ind.includes('CKD') || (e !== undefined && e < THRESHOLDS.ckdEgfr);
      row.push(!ok ? NOT_ENOUGH : u === undefined ? 'no UACR' : !albu ? 'no albuminuria' : has.has('acei') || has.has('arb') ? 'recorded' : 'not recorded (gap to review)',
        !ok ? NOT_ENOUGH : !(ckd || ind.includes('HF')) ? (d || e !== undefined ? 'no CKD or HF found' : NOT_ENOUGH) : has.has('sglt2i') ? 'recorded' : 'not recorded (gap to review)');
    }
    row.push(d || ok || e !== undefined || u !== undefined ? 'coded data found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift(`V2 uses codes only. No dates, so HbA1c and BP goals, the statin age rule and the gap list are not assessed (V4 reads dates); eGFR is the LOWEST and UACR the HIGHEST value ever recorded. ${BU_ITEMS}`, buNote(false, bpGoalOf(params)));
  if (on) notes.push('DEMO thresholds are ON for the two renal-cardiac checks only, on any record of the drug (it may be past use) and the worst undated values.');
  return { sections: [section('overview', BU_TITLE, ['Case', 'Coded type 2 diabetes records', 'Coded hypertension records', 'Statin recorded', 'ACEi / ARB recorded', 'SGLT2i recorded', 'CKD / HF / ASCVD coded', 'Lowest eGFR (undated)', 'Highest UACR (undated, mg/g)', 'Smoking-status records',
    ...(on ? ['ACEi / ARB with albuminuria (demo, undated)', 'SGLT2i with CKD or HF (demo, undated)'] : []), 'Data status'], overview)], notes };
}

async function buV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), goal = bpGoalOf(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx4, [asOf]), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx4, [asOf]), notes, 'medication'));
  const a1cOf = readByCase(await ctx.query(SQL.ob4), notes, 'HbA1c'), bpOf = readByCase(await ctx.query(SQL.bp4), notes, 'blood pressure');
  const latest = async sql => new Map((await ctx.query(sql, [asOf])).map(r => [r.patient_id, { v: Number(r.v), d: realDate(r.d) }]));
  const egfr = await latest(SQL.egd4), uacr = await latest(SQL.uc4), ldl = await latest(SQL.ld4);
  const smoke = new Map((await ctx.query(SQL.sm4, [asOf])).map(r => [r.patient_id, r.n])), birth = new Map((await ctx.query(SQL.pt4)).map(r => [r.patient_id, r.birth]));
  const overview = [], gapRows = [], trend = [], lines = new Map(BU_SERIES.map(s => [s.key, []])), dated = readByCase(await ctx.query(SQL.bu4), notes, 'dated lab'), drill = []; let left = 0;
  for (const id of ctx.cases) {
    const lr = dated(id);
    if (lr) for (const s of BU_SERIES) {
      const q = seriesOf(lr, s.lab, asOf); left += q.after + q.undated + q.otherUnit;
      if (q.points.length) { lines.get(s.key).push({ name: id, points: q.points.map(p => ({ x: p.d, y: p.v, ...(p.ids ? { ref: refsOf('Observation', p.ids) } : {}) })) }); for (const p of q.points) { trend.push([id, s.name, p.d, p.v, s.lab.unit]); drill.push(refsOf('Observation', p.ids)); } }   // IR6b10
    }
    const ar = a1cOf(id), br = bpOf(id), skipped = ar === null || br === null;
    const a1c = skipped ? null : seriesOf(ar, LAB.hba1c, asOf).latest, P = pairDays(skipped ? [] : br, asOf), l = P.pairs[P.pairs.length - 1] || null;
    const coded = codedRows(rx.get(id) || []), ok = coded.length > 0;
    const recent = new Set(coded.map(r => ({ cls: drugClass({ code: r.code }), last: realDate(r.last) })).filter(d => CV_CLASSES.includes(d.cls) && (!asOf || (d.last && daysBetween(d.last, asOf) <= THRESHOLDS.recentRxDays))).map(d => d.cls));
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, e = egfr.get(id), u = uacr.get(id), ld = ldl.get(id), ind = indicationsOf(dxRows, hasCondition);
    const row = [id, a1c ? a1c.v : null, a1c ? a1c.d : null, l ? `${l.s}/${l.dd}` : null, l ? l.d : null, ld ? ld.v : null, u ? u.v : null, e ? e.v : null, smoke.get(id) || 0];
    const nodata = !(a1c || l || has || ok || e || u);                     // nothing coded: no goal, no gap, "not enough coded data"
    if (on && !skipped && !nodata) {
      const advanced = dxRows.some(r => r.code_system === ICD10 && ADVANCED_CKD_ICD.test(r.code.trim())) || (e !== undefined && e.v < THRESHOLDS.advancedCkdEgfr), target = targetFor(ageAt(birth.get(id), asOf), advanced, ownTargetOf(params));
      const j = judgeCv({ medOk: ok, hasDx: has, has: recent, dxRows, e: e ? e.v : undefined, u: u ? u.v : undefined, ldl: ld ? ld.v : undefined, age: ageAt(birth.get(id), asOf) });
      const A = a1c ? (a1c.v <= target.value ? `at goal (${a1c.v}% vs target ${target.value}%)` : `above goal (${a1c.v}% vs target ${target.value}%)`) : 'no HbA1c';
      const B = l ? (atBpGoal(l.s, l.dd, goal) ? `at goal (${l.s}/${l.dd})` : `above goal (${l.s}/${l.dd})`) : 'no blood pressure';
      const Cc = j.statin, aOk = a1c ? a1c.v <= target.value : null, bOk = l ? atBpGoal(l.s, l.dd, goal) : null, cOk = j.statin === 'recorded' || /^no statin indication/.test(j.statin) ? true : isGap(j.statin) ? false : null;
      const all = [aOk, bOk, cOk].includes(false) ? 'no' : [aOk, bOk, cOk].includes(null) ? 'cannot judge (a goal has no data)' : 'yes (A, B, C; S not assessable)';
      const ckd = ind.includes('CKD') || (e !== undefined && e.v < THRESHOLDS.ckdEgfr), albu = u && u.v >= THRESHOLDS.albuminuriaA2;
      const raas = !ok ? NOT_ENOUGH : !u ? 'no UACR' : !albu ? 'no albuminuria' : recent.has('acei') || recent.has('arb') ? 'recorded' : 'not recorded (gap to review)';
      const sglt = !ok ? NOT_ENOUGH : !(ckd || ind.includes('HF')) ? (has || e ? 'no CKD or HF found' : NOT_ENOUGH) : recent.has('sglt2i') ? 'recorded' : 'not recorded (gap to review)';
      const gaps = [], add = (g, basis) => gaps.push([g, basis]);
      if (aOk === false && bOk === false) add('uncontrolled both HbA1c and blood pressure', `${A}; ${B}`);
      if (stale(a1c, asOf) || stale(l, asOf)) add('no recent HbA1c or blood pressure', `HbA1c ${a1c ? a1c.d : 'never'}; BP ${l ? l.d : 'never'}`);
      if (aOk === false && bOk !== false) add('HbA1c above target', A); if (bOk === false && aOk !== false) add('blood pressure above goal', B);
      if (/^not recorded/.test(raas)) add('ACEi / ARB not recorded with albuminuria', `UACR ${u.v} mg/g`); if (/^not recorded/.test(sglt)) add('SGLT2 inhibitor not recorded with CKD or HF', ind.filter(k => k === 'HF').concat(ckd ? ['CKD'] : []).join(', '));
      if (isGap(j.statin)) add('statin not recorded', j.statin); if (stale(u, asOf)) add('no recent UACR', u ? u.d : 'never');
      gaps.forEach(([g, b], i) => gapRows.push([id, i + 1, g, b]));
      row.push(target.value, A, B, Cc, smoke.get(id) ? `${smoke.get(id)} record(s), category not readable` : 'no record', all, raas, sglt, gaps.length, gaps.length ? gaps[0][0] : 'none found');
    } else if (on) row.push(...Array(10).fill(null));
    row.push(skipped ? 'not read (row limit reached)' : nodata ? NOT_ENOUGH : 'coded data found');
    overview.push(row);
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}; every value is the latest on or before that date. A drug counts as recent with a record in the last ${THRESHOLDS.recentRxDays} days.` : 'V4 uses codes and record dates. No as-of date was given: "no recent" checks cannot be judged by date and any medication record counts as recent.')
    + ` ${BU_ITEMS} A blood pressure reading is a day with both a systolic and a diastolic result. Demo codes only. A case with no coded data is "${NOT_ENOUGH}".`, buNote(on, goal));
  if (on && ownTargetOf(params) !== null) notes.push(`The HbA1c target ${ownTargetOf(params)}% was typed for this case context; it replaces the demo default for every case in this run.`);
  const sections = [section('overview', BU_TITLE, ['Case', 'Latest HbA1c (%)', 'HbA1c day', 'Latest BP', 'BP day', 'Latest LDL (mg/dL)', 'Latest UACR (mg/g)', 'Latest eGFR', 'Smoking-status records',
    ...(on ? ['HbA1c target (%, demo)', 'A: HbA1c (demo)', 'B: blood pressure (demo)', 'C: statin (demo)', 'S: smoking', 'All goals met (demo)', 'ACEi / ARB with albuminuria (demo)', 'SGLT2i with CKD or HF (demo)', 'Gaps to review (demo)', 'Top priority gap (demo)'] : []), 'Data status'], overview)];
  if (on) sections.push(section('gaps', 'Care gaps in priority order (demo)', ['Case', 'Priority', 'Gap', 'Basis'], gapRows));
  if (trend.length) {
    sections.push(section('trend', 'Dated values: eGFR, UACR, potassium, BMI and body weight (a day with several values is shown as their mean)', ['Case', 'Measure', 'Day', 'Value', 'Unit'], trend));
    for (const s of BU_SERIES) if (lines.get(s.key).length) sections.push({ id: `trend-chart-${s.key}`, title: `${s.name} by day (chart)`, kind: 'series', chart: 'line', unit: s.lab.unit, xLabel: 'Day', yLabel: `${s.name} (${s.lab.unit})`, pairedWith: 'trend', series: lines.get(s.key), ...(bandFor(ctx, s.lab) ? { band: bandFor(ctx, s.lab) } : {}) });
    notes.push('Each chart shows one measure in its own unit; units are never mixed or converted.' + (left ? ` ${left} result(s) after the as-of date, without a usable date or in another unit are not drawn.` : ''));
    if (drill.some(x => x.length)) sections.find(s => s.id === 'trend').drill = drill;   // IR6b10: one list of source records per row
  }
  return { sections, notes };
}

const ANALYTICS = [
  { id: 'dm2-hba1c-control', title: TITLE, version: '1', text: ['v1'], v1: hba1cV1, v3: hba1cV2, v4: hba1cV4 },
  { id: 'dm2-treatment', title: TREAT_TITLE, version: '1', text: ['v1'], v1: treatV1, v3: treatV2, v4: treatV4 },
  { id: 'dm2-screening', title: SCREEN_TITLE, version: '1', text: ['v1'], v1: screenV1, v3: screenV2, v4: screenV4 },
  { id: 'dm2-safety', title: SAFETY_TITLE, version: '1', text: ['v1'], v1: safetyV1, v3: safetyV2, v4: safetyV4 },
  { id: 'dm2-complications', title: COMPL_TITLE, version: '1', text: ['v1'], v1: complV1, v3: complV2, v4: complV4 },
  { id: 'htn-bp-control', title: BP_TITLE, version: '1', text: ['v1'], v1: bpV1, v3: bpV2, v4: bpV4 },
  { id: 'htn-treatment', title: HTN_TITLE, version: '1', text: ['v1'], v1: htnTreatV1, v3: htnTreatV2, v4: htnTreatV4 },
  { id: 'htn-safety', title: HS_TITLE, version: '1', text: ['v1'], v1: hsV1, v3: hsV2, v4: hsV4 },
  { id: 'htn-risk-followup', title: RF_TITLE, version: '1', text: ['v1'], v1: rfV1, v3: rfV2, v4: rfV4 },
  { id: 'dm2-htn-bundle', title: BU_TITLE, version: '1', text: ['v1'], v1: buV1, v3: buV2, v4: buV4 }
];

module.exports = { SMOKING, K_LAB, NA_LAB, CREAT, HTN, CKD, EGFR, UACR, CLASS_NAMES, codedRows, group, section, dr, yn, refsOf, checkCases, capRows, ANALYTICS, THRESHOLDS, NOT_ENOUGH, MAX_ROWS, SQL, LAB, CONDITION, DRUG_CLASSES, ICD10,
  mention, writtenValue, sameUnit, isLab, hasCondition, drugClass, realDate, daysBetween, ageAt, seriesOf, trendOf, bandOf, thresholdsOn,
  GLUCOSE_CLASSES, INDICATIONS, changesOf, inertiaPairs, targetFor, SCREENS, HYPO, metforminCheck, ckdStage, albCategory, judgeCv, bpStage, atBpGoal, pairDays, timeToControl };

module.exports.selftest = async () => {
  const assert = require('assert'), A = require('./case-analytics');
  for (const a of ANALYTICS) { const v = A.validateAnalytic(a); assert.ok(v.ok, a.id + ': ' + v.errors.join('; ')); assert.deepStrictEqual(A.modesOf(a), ['v1', 'v2', 'v4']); }
  assert.deepStrictEqual([6.9, 7, 8, 9, 9.1].map(bandOf), ['<7.0', '7.0 to <8.0', '8.0 to 9.0', '8.0 to 9.0', '>9.0']);
  assert.strictEqual(ageAt('1950-06-15', '2025-06-14'), 74); assert.strictEqual(ageAt(null, '2025-01-01'), null);
  assert.strictEqual(drugClass({ code: '1545653' }), 'sglt2i'); assert.strictEqual(drugClass({ label: 'on metformin daily' }), 'metformin'); assert.strictEqual(drugClass({ code: '0' }), null);
  assert.strictEqual(mention('no diabetes', CONDITION.dm2.terms), null);
  const rows = { [SQL.dx4]: [{ patient_id: 'p1', code: 'E11.9', code_system: ICD10, n: 1 }], [SQL.ob4]: ['2024-01-01', '2024-07-01'].map((d, i) => ({ patient_id: 'p1', code: '4548-4', code_system: T.SYSTEMS.loinc, unit: '%', d, v: 7 + i * 2, n: 1 })) };
  const out = await hba1cV4({ demoThresholds: true }, { cases: ['p1', 'p2'], asOf: '2024-07-31', query: async sql => rows[sql] || [{ patient_id: 'p1' }, { patient_id: 'p2' }].filter(() => /FROM p$/.test(sql)) });
  assert.deepStrictEqual(out.sections[0].rows[0], ['p1', 1, 2, '2024-07-01', 9, '8.0 to 9.0', 'rising', 30, 0, 0, 0, 'dated results found']);
  assert.strictEqual(out.sections[0].rows[1].at(-1), NOT_ENOUGH);
  assert.deepStrictEqual(targetFor(80, false), { value: 8, why: 'age 80' }); assert.strictEqual(targetFor(50, false).value, 7);
  const pts = [{ d: '2024-01-01', v: 8 }, { d: '2024-04-01', v: 8.5 }];
  assert.strictEqual(inertiaPairs(pts, [], 7, '2024-12-31')[0].status, 'inertia');
  assert.strictEqual(inertiaPairs(pts, changesOf([{ code: '1545653', cls: 'sglt2i', first: '2024-05-01' }]), 7, '2024-12-31')[0].status, 'change recorded');
  assert.strictEqual(metforminCheck(true, 28), 'contraindicated (eGFR below 30): review now'); assert.strictEqual(metforminCheck(true, 40), 'review dose (eGFR 30 to 44)');
  assert.strictEqual(metforminCheck(true, 60), 'no flag'); assert.strictEqual(metforminCheck(true, undefined, false), 'cannot judge (no eGFR)'); assert.strictEqual(metforminCheck(false, 20), null);
  assert.ok(hasCondition({ code: 'E16.2', code_system: ICD10 }, HYPO) && hasCondition({ code: '302866003' }, HYPO) && !hasCondition({ code: 'E11.9', code_system: ICD10 }, HYPO));
  assert.deepStrictEqual([95, 70, 50, 35, 20, 10].map(ckdStage), ['G1', 'G2', 'G3a', 'G3b', 'G4', 'G5']); assert.deepStrictEqual([10, 30, 300, 301].map(albCategory), ['A1', 'A2', 'A2', 'A3']);
  const j = judgeCv({ medOk: true, hasDx: true, has: new Set(), dxRows: [{ code: 'I25.10', code_system: ICD10 }], e: 50, u: 40, ldl: 80, age: 60 });
  assert.ok(isGap(j.statin) && isGap(j.raas) && isGap(j.sglt2) && isGap(j.ldl) && isGap(j.aspirin));
  assert.deepStrictEqual([[110, 70], [125, 75], [132, 78], [120, 85], [150, 80], [135, 95], [185, 100]].map(x => bpStage(...x)), ['normal', 'elevated', 'stage 1', 'stage 1', 'stage 2', 'stage 2', 'severe (above 180/120)']);
  assert.ok(atBpGoal(129, 79, '130/80') && !atBpGoal(130, 70, '130/80') && atBpGoal(135, 85, '140/90'));
  const bp = [[150, 90], [135, 85], [125, 75]].map((x, i) => ({ d: `2024-0${i + 1}-01`, s: x[0], dd: x[1] }));
  assert.strictEqual(timeToControl(bp, '130/80'), 60); assert.strictEqual(timeToControl(bp.slice(0, 2), '130/80'), 'not controlled yet'); assert.strictEqual(timeToControl(bp.slice(2), '130/80'), 'never above goal');
  assert.strictEqual(drugClass({ code: '313096' }), 'mra'); assert.strictEqual(drugClass({ code: '310429' }), 'loop'); assert.strictEqual(drugClass({ code: '314077' }), 'acei');
  console.log('case-dm-htn selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
