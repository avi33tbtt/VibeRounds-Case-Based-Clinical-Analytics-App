'use strict';
// Data Quality, Case: the rule of each analytic (docs/DATA_QUALITY.md section 7). PROTOTYPE. Synthetic data only. Not for clinical use.
// A rule is rule({ mode, asOf, params, cases }) -> { unit, eligible(member), elements } for data-quality.js withQuality (the engine adds the members), or { notComputed: 'reason' }.
// registerQualityRules(engine) gives each rule to the engine (server.js calls it right after case-catalog registerAll). An analytic with no rule here says `not-computed`.
// S34.31c1: rule C2 (count over conditions or drugs): the unit is the case, all selected cases are eligible, the denominator is the cases with at least one usable record.
//   Coded modes only: V1 reads narrative text, not codes, so it has no check. V3 and V5 add approved codes from outside the source; the check describes the SOURCE records, so they use the V2 and V4 rule.
//   V4 and V5 use record dates, so a usable record also needs a date.
// S34.31c3: rule C1 (the eight list analytics): see below.
// Self-test:  node case-quality-rules.js --selftest

const T = require('./terminology');
const { CONDITION, HTN, hasCondition, thresholdsOn, ageAt, SCREENS, EGFR, UACR, K_LAB, NA_LAB, CREAT, CKD, SMOKING } = require('./case-dm-htn');
const { MEASURES, condOf, SCREEN_RULES, eligibleOf } = require('./case-catalog');
const dated = mode => mode === 'v4' || mode === 'v5';
const needs = (mode, base) => (dated(mode) ? base.concat('date') : base.slice());
const TEXT = 'This mode reads narrative text, not codes; there is no data quality check for it.';
const allCases = () => 'yes';

// S34.31c3: rule C1 (list analytics): the unit is the record. Each element needs what that analytic's own query needs; all elements are required (each applies to its own type only).
//   V4 and V5 cut at the as-of date, so a record dated after it is not eligible (counted as excluded). An undated record stays eligible and is `missing` where a date is needed.
const DAY_FIELDS = {
  Condition: ['onsetDateTime', 'onsetPeriod', 'recordedDate'], MedicationRequest: ['authoredOn'], MedicationStatement: ['effectiveDateTime', 'effectivePeriod', 'dateAsserted'],
  AllergyIntolerance: ['onsetDateTime', 'recordedDate'], Observation: ['effectiveDateTime', 'effectivePeriod', 'issued'], Encounter: ['period'],
};
const dayOf = r => {
  for (const f of DAY_FIELDS[r.resourceType] || []) {
    const v = r[f], s = v && typeof v === 'object' ? v.start : v;
    if (typeof s === 'string' && /^\d{4}(-\d{2}){0,2}/.test(s)) return s.slice(0, 10);
  }
  return null;
};
const upTo = asOf => m => { const d = dayOf(m.records[0]); return asOf && d && d > asOf ? 'no' : 'yes'; };

// element by kind: [label, resource types]
const KINDS = {
  condition: ['Conditions', 'Condition'], drug: ['Drugs', ['MedicationRequest', 'MedicationStatement']], allergy: ['Allergies', 'AllergyIntolerance'],
  observation: ['Labs and vitals', 'Observation'], encounter: ['Encounters', 'Encounter'],
};
// uses(mode) -> [[kind, needs, cut at as-of]]
const list = uses => ({ mode, asOf }) => {
  if (mode === 'v1') return { notComputed: TEXT };
  const u = uses(dated(mode));
  const cut = new Set(u.filter(x => x[2]).flatMap(x => [].concat(KINDS[x[0]][1])));
  const inWindow = upTo(asOf);
  return {
    unit: 'record',
    eligible: m => (cut.has(m.records[0].resourceType) ? inWindow(m) : 'yes'),
    elements: u.map(([key, needs]) => ({ key, label: KINDS[key][0], resource: KINDS[key][1], needs, required: true })),
  };
};
const coded = d => (d ? ['code', 'date'] : ['code']);

// S34.31d1: rule C3 (disease measure): the unit is the case. Eligible = a coded condition of the disease (the analytic's own test, cut at the as-of date in V4 and V5);
//   usable = the measured result has a value in the dictionary unit (and a date in V4 and V5). BP needs systolic and diastolic.
const conditionRows = (records, cut) => records.filter(r => r.resourceType === 'Condition' && !((r.verificationStatus || {}).coding || []).some(c => c.code === 'entered-in-error'))
  .filter(r => !(cut && dayOf(r) && dayOf(r) > cut))
  .flatMap(r => ((r.code || {}).coding || []).slice(0, 1).map(c => ({ code: c.code, code_system: c.system })));
const measure = (condition, labs) => ({ mode, asOf }) => {
  if (mode === 'v1') return { notComputed: TEXT };
  const cut = dated(mode) ? asOf : null;
  return {
    unit: 'case',
    eligible: m => (conditionRows(m.records, cut).some(r => hasCondition(r, condition)) ? 'yes' : 'no'),
    elements: labs.map(([key, label]) => ({ key, label, resource: 'Observation', codes: [T.LABS[key].code], unit: T.LABS[key].unit, needs: needs(mode, ['value', 'code']), required: true })),
  };
};

// S34.31d2: chronic-control has several measures. A case is eligible with a coded condition of any of them and needs only the measures of its own conditions.
const chronic = ({ mode, asOf }) => {
  if (mode === 'v1') return { notComputed: TEXT };
  const cut = dated(mode) ? asOf : null;
  const has = (member, m) => conditionRows(member.records, cut).some(r => condOf(r, m));
  return {
    unit: 'case',
    eligible: member => (MEASURES.some(m => has(member, m)) ? 'yes' : 'no'),
    elements: MEASURES.map(m => ({ key: m.lab.code, label: m.label, resource: 'Observation', codes: [m.lab.code], unit: m.lab.unit, needs: needs(mode, ['value', 'code']), required: true, appliesTo: member => has(member, m) })),
  };
};

// S34.31d3a: rule C4, treatment. Eligible = a coded condition of the disease; usable = a coded drug record (with a date in V4 and V5). A drug of any class counts:
//   no drug of the listed classes is a finding, not a data gap. Lab results feed only the demo-threshold judgements, so they are reported (with thresholds on) and never exclude.
const treatment = (condition, labs) => ({ mode, asOf, params }) => {
  if (mode === 'v1') return { notComputed: TEXT };
  const cut = dated(mode) ? asOf : null;
  const extra = dated(mode) && thresholdsOn(params || {}) ? labs : [];
  return {
    unit: 'case',
    eligible: m => (conditionRows(m.records, cut).some(r => hasCondition(r, condition)) ? 'yes' : 'no'),
    elements: [{ key: 'drug', label: 'Coded drugs', resource: ['MedicationRequest', 'MedicationStatement'], needs: needs(mode, ['code']), required: true }]
      .concat(extra.map(([key, label]) => ({ key, label, resource: 'Observation', codes: [T.LABS[key].code], unit: T.LABS[key].unit, needs: ['value', 'date', 'code'], required: false }))),
  };
};

// S34.31d3b: rule C4 for screening, safety and complications. Eligible = a coded condition of the disease. Coded drugs are required only for the safety analytics
//   (without them the analytic says "not enough coded data"). Screenings and results are reported and never exclude: a missing one is the finding, not a data gap.
const inputs = (condition, needsDrug, reported) => ({ mode, asOf }) => {
  if (mode === 'v1') return { notComputed: TEXT };
  const cut = dated(mode) ? asOf : null;
  const drug = { key: 'drug', label: 'Coded drugs', resource: ['MedicationRequest', 'MedicationStatement'], needs: needs(mode, ['code']), required: needsDrug };
  return {
    unit: 'case',
    eligible: m => (conditionRows(m.records, cut).some(r => hasCondition(r, condition)) ? 'yes' : 'no'),
    elements: (needsDrug === null ? [] : [drug]).concat(reported.map(x => ({ key: x.key, label: x.label, resource: x.resource || 'Observation', codes: x.codes, ...(x.unit ? { unit: x.unit } : {}),
      needs: x.needs || needs(mode, x.unit ? ['value', 'code'] : ['code']), required: false }))),
  };
};
const result = (key, label, lab) => ({ key, label, codes: [lab.code], unit: lab.unit });

// S34.31d3c: rule C4 for follow-up, the DM2 + HTN bundle and CKD staging.
// Follow-up: nothing is required (a missing result or visit is the finding). V2 reads no LDL, BMI, blood pressure or dates, so they are reported in V4 and V5 only.
//   A smoking-status record needs no date: the analytic counts undated ones.
const followUp = a => {
  const d = dated(a.mode);
  const later = d ? [result('ldl', 'LDL cholesterol', T.LABS.ldl), result('bmi', 'Body mass index', T.LABS.bmi), result('sbp', 'Systolic blood pressure', T.LABS.sbp), result('dbp', 'Diastolic blood pressure', T.LABS.dbp)] : [];
  return inputs(HTN, null, [result('egfr', 'eGFR', EGFR), result('uacr', 'UACR', UACR), ...later,
    { key: 'smoking', label: 'Smoking-status records', codes: [SMOKING.code], needs: ['code'] },
    { key: 'encounter', label: 'Encounters', resource: 'Encounter', needs: d ? ['date'] : [] }])(a);
};
// Bundle: eligible = coded diabetes AND coded hypertension (docs section 7); coded drugs are required; results are reported (a missing one is a care gap).
const bundle = a => {
  const later = dated(a.mode) ? [result('hba1c', 'HbA1c', T.LABS.hba1c), result('sbp', 'Systolic blood pressure', T.LABS.sbp), result('dbp', 'Diastolic blood pressure', T.LABS.dbp), result('ldl', 'LDL cholesterol', T.LABS.ldl)] : [];
  const rule = inputs(CONDITION.dm2, true, [...later, result('egfr', 'eGFR', EGFR), result('uacr', 'UACR', UACR), { key: 'smoking', label: 'Smoking-status records', codes: [SMOKING.code], needs: ['code'] }])(a);
  if (rule.notComputed) return rule;
  const cut = dated(a.mode) ? a.asOf : null;
  return { ...rule, eligible: m => { const rows = conditionRows(m.records, cut); return [CONDITION.dm2, HTN].every(c => rows.some(r => hasCondition(r, c))) ? 'yes' : 'no'; } };
};
// CKD staging: eligible = coded CKD; a stage cannot be given without an eGFR, so it is required. UACR and kidney-relevant drugs are reported.
const ckd = ({ mode, asOf }) => {
  if (mode === 'v1') return { notComputed: TEXT };
  const cut = dated(mode) ? asOf : null;
  const lab = (key, label, l, required) => ({ key, label, resource: 'Observation', codes: [l.code], unit: l.unit, needs: needs(mode, ['value', 'code']), required });
  return {
    unit: 'case',
    eligible: m => (conditionRows(m.records, cut).some(r => hasCondition(r, CKD)) ? 'yes' : 'no'),
    elements: [lab('egfr', 'eGFR', EGFR, true), lab('uacr', 'UACR', UACR, false),
      { key: 'drug', label: 'Coded drugs', resource: ['MedicationRequest', 'MedicationStatement'], needs: needs(mode, ['code']), required: false }],
  };
};

// S34.31d4: rule C5 (care-gaps). A case is eligible when the analytic's own eligibleOf says 'yes' for any demo screening rule; else unresolved when any rule is 'unknown'
//   (age or sex missing). No record of a screening is the care gap, not a data gap, so procedure records are reported and never exclude. V3 and V5 use the V2 and V4 rule.
const careGaps = ({ mode, asOf }) => {
  if (mode === 'v1') return { notComputed: TEXT };
  const day = asOf || new Date().toISOString().slice(0, 10);
  const answers = (member, rules) => {
    const p = member.records.find(r => r.resourceType === 'Patient') || {};
    return rules.map(rule => eligibleOf(rule, ageAt(p.birthDate, day), p.gender));
  };
  const eligible = member => { const a = answers(member, SCREEN_RULES); return a.includes('yes') ? 'yes' : a.includes('unknown') ? 'unknown' : 'no'; };
  return {
    unit: 'case',
    eligible,
    elements: SCREEN_RULES.map(rule => ({ key: rule.key, label: rule.label, resource: 'Procedure', codes: [rule.code], needs: needs(mode, ['code']), required: false, appliesTo: member => answers(member, [rule])[0] === 'yes' })),
  };
};

const RULES = {
  // C5 screening
  'care-gaps': careGaps,
  'dm2-screening': inputs(CONDITION.dm2, null, SCREENS.map(x => ({ key: x.key, label: x.name, resource: x.domain === 'pr' ? 'Procedure' : 'Observation', codes: x.codes }))),
  'dm2-safety': inputs(CONDITION.dm2, true, [result('egfr', 'eGFR', EGFR)]),
  'htn-safety': inputs(HTN, true, [result('potassium', 'Potassium', K_LAB), result('sodium', 'Sodium', NA_LAB), result('creatinine', 'Creatinine', CREAT), result('egfr', 'eGFR', EGFR)]),
  'dm2-complications': inputs(CONDITION.dm2, false, [result('egfr', 'eGFR', EGFR), result('uacr', 'UACR', UACR)]),
  // C4 follow-up, bundle, CKD
  'htn-risk-followup': followUp,
  'dm2-htn-bundle': bundle,
  'ckd-staging': ckd,
  // C4 treatment
  'dm2-treatment': treatment(CONDITION.dm2, [['hba1c', 'HbA1c']]),
  'htn-treatment': treatment(HTN, [['sbp', 'Systolic blood pressure'], ['dbp', 'Diastolic blood pressure']]),
  'chronic-control': chronic,
  // C3 disease measures
  'dm2-hba1c-control': measure(CONDITION.dm2, [['hba1c', 'HbA1c']]),
  'htn-bp-control': measure(HTN, [['sbp', 'Systolic blood pressure'], ['dbp', 'Diastolic blood pressure']]),
  // C1 lists. Snapshot V4 lists allergy records without looking at a date, so they are neither cut nor need one there.
  'case-snapshot': list(d => [['condition', coded(d), d], ['drug', coded(d), d], ['allergy', ['code'], false]]),
  'problem-list': list(d => [['condition', coded(d), d]]),
  'medication-history': list(d => [['drug', coded(d), d]]),
  'allergy-profile': list(d => [['allergy', coded(d), d]]),
  'encounter-history': list(d => [['encounter', d ? ['date'] : [], d]]),   // V2 counts every encounter, with or without a class
  'lab-trends': list(d => [['observation', d ? ['code', 'date', 'value'] : ['code'], d]]),
  'what-changed': list(() => [['condition', ['code', 'date'], true], ['drug', ['code', 'date'], true], ['observation', ['code', 'date', 'value'], true]]),
  'case-pathway': list(() => [['condition', ['code', 'date'], true], ['drug', ['code', 'date'], true], ['observation', ['date'], true], ['encounter', ['date'], true]]),
  // C2 count over conditions
  'comorbidity-burden': ({ mode }) => mode === 'v1' ? { notComputed: TEXT } : {
    unit: 'case', eligible: allCases,
    elements: [{ key: 'condition', label: 'Coded conditions', resource: 'Condition', needs: needs(mode, ['code']), required: true }],
  },
  // C2 count over drugs; the allergy list is reported but is not needed for a case to count (no allergy record is not a gap in the drug data)
  'medication-safety': ({ mode }) => mode === 'v1' ? { notComputed: TEXT } : {
    unit: 'case', eligible: allCases,
    elements: [
      { key: 'drug', label: 'Coded drugs', resource: ['MedicationRequest', 'MedicationStatement'], needs: needs(mode, ['code']), required: true },
      { key: 'allergy', label: 'Coded allergies', resource: 'AllergyIntolerance', needs: ['code'], required: false },
    ],
  },
};

function registerQualityRules(engine) {
  if (!engine || typeof engine.setQualityRule !== 'function') throw new Error('registerQualityRules needs an engine with setQualityRule()');
  const ids = Object.keys(RULES);
  for (const id of ids) engine.setQualityRule(id, RULES[id]);
  return ids.length;
}

module.exports = { RULES, registerQualityRules };

module.exports.selftest = () => {
  const assert = require('assert');
  const DQ = require('./data-quality');
  const counts = ['comorbidity-burden', 'medication-safety'];
  for (const id of counts) {
    assert.deepStrictEqual(RULES[id]({ mode: 'v1' }), { notComputed: TEXT }, `${id} V1`);
    for (const mode of ['v2', 'v3', 'v4', 'v5']) {
      const s = RULES[id]({ mode });
      assert.ok(s.unit === 'case' && s.eligible({}) === 'yes' && s.elements.length >= 1 && s.elements[0].required === true, `${id} ${mode}`);
      assert.strictEqual(s.elements[0].needs.includes('date'), mode === 'v4' || mode === 'v5', `${id} ${mode} date`);
    }
  }
  const calls = [];
  assert.strictEqual(registerQualityRules({ setQualityRule: (id, fn) => calls.push([id, typeof fn]) }), 23);
  assert.deepStrictEqual(calls, Object.keys(RULES).map(id => [id, 'function']));
  assert.throws(() => registerQualityRules({}), /setQualityRule/);
  // a drug stored as MedicationStatement counts as a drug; the allergy element does not limit the denominator
  const rx = { resourceType: 'MedicationStatement', id: 'm1', status: 'active', subject: { reference: 'Patient/p1' }, medicationCodeableConcept: { coding: [{ system: 'http://www.nlm.nih.gov/research/umls/rxnorm', code: '6809' }] }, effectiveDateTime: '2025-01-01' };
  const q = DQ.withQuality({}, { ...RULES['medication-safety']({ mode: 'v4' }), members: [{ id: 'p1', records: [rx] }, { id: 'p2', records: [] }], asOf: '2026-01-01T00:00:00Z' }).quality;
  assert.deepStrictEqual([q.population.total, q.output.denominator, q.output.excluded], [2, 1, [{ reason: 'noRecord', count: 1 }]]);
  assert.deepStrictEqual(q.elements.map(e => [e.key, e.present, e.noRecord]), [['drug', 1, 1], ['allergy', 0, 2]]);
  // list rules: record unit; V4 leaves out records after the as-of date, V2 does not
  const cond = (id, extra) => ({ resourceType: 'Condition', id, subject: { reference: 'Patient/p1' }, code: { coding: [{ system: 'http://snomed.info/sct', code: id }] }, ...extra });
  const members = [{ id: 'p1', records: [cond('1', { onsetDateTime: '2025-01-01' }), cond('2', { recordedDate: '2027-01-01' }), cond('3')] }];
  const run = (id, mode) => DQ.withQuality({}, { ...RULES[id]({ mode, asOf: '2026-01-01' }), members, asOf: '2026-01-01T23:59:59Z' }).quality;
  const v4 = run('problem-list', 'v4'), v2 = run('problem-list', 'v2');
  assert.deepStrictEqual([v4.population.unit, v4.population.total, v4.population.excluded, v4.output.denominator, v4.output.excluded], ['record', 3, 1, 1, [{ reason: 'missing', count: 1 }]]);
  assert.deepStrictEqual([v2.population.excluded, v2.output.denominator, v2.output.excluded], [0, 2, [{ reason: 'invalid', count: 1 }]]);   // V2 does not cut; a future date is invalid
  assert.deepStrictEqual(RULES['problem-list']({ mode: 'v1' }), { notComputed: TEXT });
  const enc = { resourceType: 'Encounter', id: 'e1', status: 'finished', subject: { reference: 'Patient/p1' } };
  const e = DQ.withQuality({}, { ...RULES['encounter-history']({ mode: 'v2' }), members: [{ id: 'p1', records: [enc] }], asOf: '2026-01-01T00:00:00Z' }).quality;
  assert.strictEqual(e.output.denominator, 1);
  console.log('case-quality-rules self-test: ok');
};

if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
