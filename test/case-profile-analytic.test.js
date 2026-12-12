'use strict';
// S13.08a, S13.08b: a profile with an `analytic` block brings the analytic `<key>-review` into the catalog; a profile without it brings none.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const P = require('../disease-profile');
const C = require('../case-catalog');
const PA = require('../case-profile-analytic');
const E = require('../case-analytics');
const TPL = require('../templates');

const root = path.join(__dirname, '..');
const read = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const block = { condition: { snomed: '84114007', icd10: 'I50' }, labs: [{ name: 'NT-proBNP', loinc: '33762-6', unit: 'pg/mL' }], drugClasses: [{ name: 'beta blocker', rxnorm: ['866427'] }] };
const made = key => {   // a made-up disease on its own pathway, so it has no rival profile
  const { generator, ...p } = read('profiles/ckd.json'), t = read('templates/ckd.json');
  return { profile: { ...p, key, title: 'Made up', template: key }, template: { ...t, key } };
};
const point = (profiles, pathways) => P.setActive(() => ({ profiles, pathways, problems: [], seeded: [] }));
const registered = () => { const ids = []; C.registerAll({ register: a => ids.push(a.id) }); return ids; };

test.afterEach(() => P.setActive(null));

test('built-in profiles carry no block: no extra analytic', () => {
  assert.deepStrictEqual(PA.analytics().map(a => a.id), []);
  assert.ok(!registered().some(id => id.endsWith('-review')));
});

test('an installed profile with the block is in the catalog and in the template check; without it, not', () => {
  const m = made('zz');
  point([{ ...m.profile, analytic: block }], [m.template]);
  assert.ok(P.loadProfilesChecked().errors.length === 0, JSON.stringify(P.loadProfilesChecked().errors));
  assert.deepStrictEqual(PA.analytics().map(a => a.id), ['zz-review']);
  assert.ok(registered().includes('zz-review'));
  assert.deepStrictEqual(E.modesOf(PA.analytics()[0]), ['v1', 'v2', 'v4']);
  assert.ok(TPL.knownAnalytics().has('zz-review'), 'a pathway may name it');
  point([m.profile], [m.template]);
  assert.ok(!registered().includes('zz-review') && !TPL.knownAnalytics().has('zz-review'));
});

test('a bad block is refused in words, nothing is registered', () => {
  const m = made('zz');
  point([{ ...m.profile, analytic: { ...block, labs: [{ name: 'x', loinc: '1-1', unit: "mg'; DROP" }] } }], [m.template]);
  const r = P.loadProfilesChecked();
  assert.ok(r.errors.length === 1 && /labs\[0\]/.test(r.errors[0].error), JSON.stringify(r.errors));
  assert.ok(!registered().includes('zz-review'));
});
