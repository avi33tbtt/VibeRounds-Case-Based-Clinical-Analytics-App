'use strict';
// Checks for row IR12a: disease profiles are validated data holding a template key and summary items, nothing else.
const test = require('node:test');
const assert = require('node:assert');
const { validateProfile, loadProfiles } = require('../disease-profile');

const all = loadProfiles(), by = k => all.find(p => p.key === k);
const copy = k => JSON.parse(JSON.stringify(by(k)));
const names = k => by(k).summary.map(i => i.name.split(' (')[0]);

test('four profiles load; each lists only what its template can read', () => {
  assert.deepStrictEqual(all.map(p => p.template).sort(), ['ckd', 'dm2-comprehensive', 'dm2-htn-cardiometabolic', 'htn-comprehensive']);
  assert.deepStrictEqual(names('ckd'), ['eGFR', 'UACR']);
  assert.deepStrictEqual(names('dm2'), ['HbA1c', 'eGFR', 'UACR']);
  assert.deepStrictEqual(names('htn'), ['Blood pressure', 'eGFR', 'UACR', 'LDL']);
  assert.deepStrictEqual(names('dm2-htn'), ['HbA1c', 'Blood pressure', 'eGFR', 'UACR', 'LDL']);
});

test('thresholds, goals and unknown fields are refused at every level', () => {
  for (const change of [p => { p.goal = 7; }, p => { p.summary[0].threshold = 7; }, p => { p.summary[0].from[0].max = 7; }]) {
    const p = copy('dm2'); change(p); const v = validateProfile(p);
    assert.strictEqual(v.ok, false); assert.match(v.errors[0], /not allowed/);
  }
});

test('a wrong template, a step outside the template and bad shapes are refused', () => {
  const cases = [p => { p.template = 'nope'; }, p => { p.summary[0].from[0].analytic = 'htn-bp-control'; }, p => { p.summary[0].when = []; },
    p => { p.summary[0].from[0].values = [7]; }, p => { delete p.summary[0].from[0].day; }, p => { p.summary.push(p.summary[0]); }, p => { p.summary = []; }, p => { p.key = 'Bad Key'; }];
  for (const change of cases) { const p = copy('dm2'); change(p); assert.strictEqual(validateProfile(p).ok, false, String(change)); }
  assert.strictEqual(validateProfile([]).ok, false);
});
