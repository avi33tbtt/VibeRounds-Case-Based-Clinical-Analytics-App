'use strict';
// Checks for row IR12d: the drill codes a disease profile lists each name where the app defines them; no name is added (IR9 is not confirmed).
const test = require('node:test');
const assert = require('node:assert');
const D = require('../case-dm-htn');
const T = require('../terminology');
const { validateProfile, loadProfiles } = require('../disease-profile');

const all = loadProfiles(), by = k => all.find(p => p.key === k);
const copy = k => JSON.parse(JSON.stringify(by(k)));

test('every drill code is found at the source the profile names', () => {
  for (const p of all) for (const c of p.drillCodes) {
    const [kind, ref] = c.source.split(':');
    if (kind === 'terminology') { const [table, key] = ref.split('.'); assert.ok(T[table] && T[table][key], `${p.key}: ${c.source} is not in terminology.js`); assert.strictEqual(T[table][key].code, c.code, `${p.key}: ${c.source}`); }
    else { assert.ok(D.SQL[ref], `${p.key}: no query ${ref}`); assert.ok(D.SQL[ref].includes(`'${c.code}'`), `${p.key}: ${c.code} is not read by ${ref}`); }
  }
});

test('every drill code is a lab the profile also summarises or charts through the same analytic family; the three profiles agree on shared codes', () => {
  const key = p => p.drillCodes.map(c => `${c.analytic}|${c.code}`);
  for (const k of key(by('dm2')).concat(key(by('htn')))) assert.ok(key(by('dm2-htn')).includes(k) || /complications|risk/.test(k), k);
  assert.ok(all.every(p => p.drillCodes.every(c => c.resource === 'Observation' && c.system === 'LOINC')));
});

test('no name, display, unit or threshold field is accepted; unknown fields and bad shapes are refused', () => {
  const cases = [c => { c.name = 'x'; }, c => { c.display = 'x'; }, c => { c.threshold = 7; }, c => { c.source = 'anywhere'; }, c => { c.code = 'abc'; }, c => { c.system = 'ICD'; },
    c => { c.resource = 'Patient'; }, c => { c.analytic = 'htn-bp-control'; }];
  for (const change of cases) { const p = copy('dm2'); change(p.drillCodes[0]); assert.strictEqual(validateProfile(p).ok, false, String(change)); }
  for (const change of [p => { delete p.drillCodes; }, p => { p.drillCodes = []; }, p => { p.drillCodes.push(p.drillCodes[0]); }]) { const p = copy('dm2'); change(p); assert.strictEqual(validateProfile(p).ok, false, String(change)); }
});
