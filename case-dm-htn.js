'use strict';
// DM2 / HTN analytics (PLAN_DM2_HTN_SYNTHETIC_AND_ANALYTICS.md, Part 2). Task 2.1: constants, shared helpers and `dm2-hba1c-control`.
// DEMO THRESHOLDS, CLINICIAN REVIEW NEEDED (CD-8). As in `chronic-control`, no value is put in a band unless params.demoThresholds is true.
// Modes: V1 text only; V2 codes without dates; V4 codes with record dates, cut at the as-of date. Reads only through ctx.query over the case views.
// This file does not require case-catalog.js (the catalog requires this file). Codes are representative demo codes.
// Self-test:  node case-dm-htn.js --selftest

const T = require('./terminology');
const { EngineError } = require('./case-analytics');

// ---- Demo thresholds (editable) ----
const THRESHOLDS = {
  hba1cBands: [                                   // read in order; the first match wins
    { label: '<7.0', test: v => v < 7 },
    { label: '7.0 to <8.0', test: v => v < 8 },
    { label: '8.0 to 9.0', test: v => v <= 9 },
    { label: '>9.0', test: () => true }
  ],
  trendPoints: 4,                                 // trend looks at the last N result days
  trendDelta: 0.5                                 // HbA1c points: a smaller change (last minus first) is called "stable"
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
  aspirin: [fromT('aspirin')]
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
    else { const x = days.get(d) || { sum: 0, n: 0 }; x.sum += Number(r.v) * r.n; x.n += r.n; days.set(d, x); }
  }
  const points = [...days.keys()].sort().map(d => ({ d, v: Math.round(days.get(d).sum / days.get(d).n * 100) / 100 }));
  return { points, latest: points[points.length - 1] || null, ...left };
}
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
  : 'Demo thresholds are OFF (CD-8): no value is put in a band. Send params.demoThresholds = true to show the demo HbA1c bands.');

// ---- Analytic: dm2-hba1c-control ----
const LIMIT = `LIMIT ${MAX_ROWS + 1}`;
const labelSql = view => `SELECT patient_id, COALESCE(NULLIF(btrim(display), ''), NULLIF(left(btrim(note), 120), '')) AS label, COUNT(*)::int AS n FROM ${view} GROUP BY 1, 2 ORDER BY 1, 2 ${LIMIT}`;
const HBA1C_IN = `code = '${LAB.hba1c.code}'`;      // dictionary constant only
const SQL = {
  dx1: labelSql('dx'),
  ob1: labelSql('ob'),
  dx2: `SELECT patient_id, code, code_system, COUNT(*)::int AS n FROM dx GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 ${LIMIT}`,
  ob2: `SELECT patient_id, code, code_system, unit, value::float8 AS v, COUNT(*)::int AS n FROM ob WHERE value IS NOT NULL AND ${HBA1C_IN} GROUP BY patient_id, code, code_system, unit, value ORDER BY patient_id, value, unit ${LIMIT}`,
  dx4: `SELECT patient_id, code, code_system, COUNT(*)::int AS n FROM dx WHERE onset_date IS NULL OR $2::date IS NULL OR onset_date::date <= $2::date GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 ${LIMIT}`,
  ob4: `SELECT patient_id, code, code_system, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n FROM ob WHERE value IS NOT NULL AND ${HBA1C_IN} GROUP BY patient_id, code, code_system, unit, effective_date::date, value ORDER BY patient_id, effective_date::date, value ${LIMIT}`
};
const TITLE = 'Type 2 diabetes: HbA1c control';
const section = (id, title, cols, rows) => ({ id, title, kind: 'table', cols, rows });
const group = rows => { const m = new Map(); for (const r of rows) { if (!m.has(r.patient_id)) m.set(r.patient_id, []); m.get(r.patient_id).push(r); } return m; };
const countDx = rows => rows.filter(r => hasCondition(r, CONDITION.dm2)).reduce((a, r) => a + r.n, 0);

async function hba1cV1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.ob1), notes, 'lab'));
  const overview = [], detail = [];
  for (const id of ctx.cases) {
    const c = (dx.get(id) || []).filter(r => mention(r.label, CONDITION.dm2.terms) !== null).reduce((a, r) => a + r.n, 0);
    const values = []; let named = 0, other = 0;
    for (const r of ob.get(id) || []) {
      const after = mention(r.label, LAB.hba1c.terms); if (after === null) continue;
      named += r.n; const w = writtenValue(after); if (!w) continue;
      if (w.unit && !sameUnit(w.unit, LAB.hba1c)) { other += r.n; continue; }
      values.push(w.value); detail.push([id, w.value, w.unit, ...(on ? [bandOf(w.value)] : []), r.n]);
    }
    overview.push([id, c, named, values.length, values.length ? Math.min(...values) : null, values.length ? Math.max(...values) : null, other, values.length ? 'values written in text' : 'not enough data in text']);
  }
  notes.unshift('V1 reads text only: diabetes and HbA1c are found by demo dictionary words, and a number counts only when written straight after the test word (a number without a unit is assumed to be %). No codes and no dates, so there is no latest value, trend or days since the last test.', thresholdNote(on));
  return { sections: [
    section('overview', TITLE, ['Case', 'Records naming diabetes', 'Records naming HbA1c', 'Distinct written values', 'Lowest written', 'Highest written', 'Records in another unit (not read)', 'Data status'], overview),
    section('detail', 'HbA1c values written in text (no time order)', ['Case', 'Value', 'Unit (as written)', ...(on ? ['Band (demo)'] : []), 'Records'], detail)
  ], notes };
}

async function hba1cV2(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.ob2), notes, 'lab'));
  const overview = [], detail = [];
  for (const id of ctx.cases) {
    let n = 0, other = 0; const values = [];
    for (const r of ob.get(id) || []) {
      if (!isLab(r, LAB.hba1c)) continue;
      if (!sameUnit(r.unit, LAB.hba1c)) { other += r.n; continue; }
      const v = Number(r.v); n += r.n; values.push(v); detail.push([id, v, ...(on ? [bandOf(v)] : []), r.n]);
    }
    overview.push([id, countDx(dx.get(id) || []), n, values.length ? Math.min(...values) : null, values.length ? Math.max(...values) : null, other, n ? 'coded results found' : NOT_ENOUGH]);
  }
  notes.unshift('V2 uses codes only: no record dates are read, so there is no latest value, trend or days since the last test (V4 reads dates). Only LOINC 4548-4 results in % are read.', thresholdNote(on));
  return { sections: [
    section('overview', TITLE, ['Case', 'Coded type 2 diabetes records', 'HbA1c results', 'Lowest', 'Highest', 'Results in another unit or none (not read)', 'Data status'], overview),
    section('detail', 'HbA1c values (no time order)', ['Case', 'Value (%)', ...(on ? ['Band (demo)'] : []), 'Records'], detail)
  ], notes };
}

async function hba1cV4(params, ctx) {
  const notes = [], on = thresholdsOn(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx4, [asOf]), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.ob4), notes, 'lab'));
  const overview = [], detail = [];
  for (const id of ctx.cases) {
    const s = seriesOf(ob.get(id) || [], LAB.hba1c, asOf), l = s.latest;
    for (const p of s.points) detail.push([id, p.d, p.v, ...(on ? [bandOf(p.v)] : [])]);
    overview.push([id, countDx(dx.get(id) || []), s.points.length, l ? l.d : null, l ? l.v : null, ...(on ? [l ? bandOf(l.v) : null] : []),
      trendOf(s.points), l && asOf ? daysBetween(l.d, asOf) : null, s.after, s.undated, s.otherUnit, l ? 'dated results found' : NOT_ENOUGH]);
  }
  notes.unshift((asOf ? `V4 uses codes, numbers and record dates, cut at ${asOf}.` : 'V4 uses codes, numbers and record dates. No as-of date was given, so days since the last test cannot be given.')
    + ` A day with several values is shown as their mean. Trend compares the last and first of up to ${THRESHOLDS.trendPoints} latest result days; a change under ${THRESHOLDS.trendDelta} points is "stable" (demo value, clinician review needed). A trend needs at least two days.`, thresholdNote(on));
  return { sections: [
    section('overview', TITLE, ['Case', 'Coded type 2 diabetes records', 'Result days', 'Latest result day', 'Latest HbA1c (%)', ...(on ? ['Latest band (demo)'] : []), 'Trend', 'Days since latest test', 'Results after as-of (left out)', 'Results without a usable date', 'Results in another unit or none (not read)', 'Data status'], overview),
    section('detail', 'HbA1c by day', ['Case', 'Day', 'HbA1c (%)', ...(on ? ['Band (demo)'] : [])], detail)
  ], notes };
}

const ANALYTICS = [
  { id: 'dm2-hba1c-control', title: TITLE, version: '1', text: ['v1'], v1: hba1cV1, v3: hba1cV2, v4: hba1cV4 }
];

module.exports = { ANALYTICS, THRESHOLDS, NOT_ENOUGH, MAX_ROWS, SQL, LAB, CONDITION, DRUG_CLASSES, ICD10,
  mention, writtenValue, sameUnit, isLab, hasCondition, drugClass, realDate, daysBetween, ageAt, seriesOf, trendOf, bandOf, thresholdsOn };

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
  console.log('case-dm-htn selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
