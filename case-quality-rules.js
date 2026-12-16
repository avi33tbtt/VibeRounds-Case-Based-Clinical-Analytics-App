'use strict';
// Data Quality, Case: the rule of each analytic (docs/DATA_QUALITY.md section 7). PROTOTYPE. Synthetic data only. Not for clinical use.
// A rule is rule({ mode, asOf, params, cases }) -> { unit, eligible(member), elements } for data-quality.js withQuality (the engine adds the members), or { notComputed: 'reason' }.
// registerQualityRules(engine) gives each rule to the engine (server.js calls it right after case-catalog registerAll). An analytic with no rule here says `not-computed`.
// S34.31c1: rule C2 (count over conditions or drugs): the unit is the case, all selected cases are eligible, the denominator is the cases with at least one usable record.
//   Coded modes only: V1 reads narrative text, not codes, so it has no check. V3 and V5 add approved codes from outside the source; the check describes the SOURCE records, so they use the V2 and V4 rule.
//   V4 and V5 use record dates, so a usable record also needs a date.
// Self-test:  node case-quality-rules.js --selftest

const dated = mode => mode === 'v4' || mode === 'v5';
const needs = (mode, base) => (dated(mode) ? base.concat('date') : base.slice());
const TEXT = 'This mode reads narrative text, not codes; there is no data quality check for it.';
const allCases = () => 'yes';

const RULES = {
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
  for (const id of Object.keys(RULES)) {
    assert.deepStrictEqual(RULES[id]({ mode: 'v1' }), { notComputed: TEXT }, `${id} V1`);
    for (const mode of ['v2', 'v3', 'v4', 'v5']) {
      const s = RULES[id]({ mode });
      assert.ok(s.unit === 'case' && s.eligible({}) === 'yes' && s.elements.length >= 1 && s.elements[0].required === true, `${id} ${mode}`);
      assert.strictEqual(s.elements[0].needs.includes('date'), mode === 'v4' || mode === 'v5', `${id} ${mode} date`);
    }
  }
  const calls = [];
  assert.strictEqual(registerQualityRules({ setQualityRule: (id, fn) => calls.push([id, typeof fn]) }), 2);
  assert.deepStrictEqual(calls, [['comorbidity-burden', 'function'], ['medication-safety', 'function']]);
  assert.throws(() => registerQualityRules({}), /setQualityRule/);
  // a drug stored as MedicationStatement counts as a drug; the allergy element does not limit the denominator
  const rx = { resourceType: 'MedicationStatement', id: 'm1', status: 'active', subject: { reference: 'Patient/p1' }, medicationCodeableConcept: { coding: [{ system: 'http://www.nlm.nih.gov/research/umls/rxnorm', code: '6809' }] }, effectiveDateTime: '2025-01-01' };
  const q = DQ.withQuality({}, { ...RULES['medication-safety']({ mode: 'v4' }), members: [{ id: 'p1', records: [rx] }, { id: 'p2', records: [] }], asOf: '2026-01-01T00:00:00Z' }).quality;
  assert.deepStrictEqual([q.population.total, q.output.denominator, q.output.excluded], [2, 1, [{ reason: 'noRecord', count: 1 }]]);
  assert.deepStrictEqual(q.elements.map(e => [e.key, e.present, e.noRecord]), [['drug', 1, 1], ['allergy', 0, 2]]);
  console.log('case-quality-rules self-test: ok');
};

if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
