const test = require('node:test');
const assert = require('assert');
const { validateProfile } = require('../disease-profile');

const base = require('../profiles/ckd.json');
const { generator, ...rest } = base;
const lab = i => ({ name: `Lab ${i}`, loinc: `${1000 + i}-1`, unit: i ? 'mg/dL' : 'mm[Hg]' });
const check = n => validateProfile({ ...rest, analytic: { condition: { icd10: 'E11' }, labs: Array.from({ length: n }, (_, i) => lab(i)) } });

test('a profile analytic takes 10 labs, including a bracketed unit, and refuses 11', () => {
  assert.deepStrictEqual(check(10).errors, []);
  assert.ok(check(11).errors.some(e => /1 to 10 labs/.test(e)));
});
