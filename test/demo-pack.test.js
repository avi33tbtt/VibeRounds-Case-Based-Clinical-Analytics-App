'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildDemoPack, DEMO_CASES, END_DATE } = require('../demo-pack');

const pack = buildDemoPack();
const own = c => pack.bundle.entry.map(e => e.resource).filter(x => (x.id || '').startsWith(c.patientId.replace(/-p1$/, '-')));
const clin = c => own(c).filter(x => x.resourceType !== 'Patient');
const n = (xs, t) => xs.filter(x => x.resourceType === t).length;
const byProfile = p => pack.cases.find(c => c.profile === p);
const CODES = /snomed|loinc|rxnorm|cvx/i;

test('the pack is deterministic: building it twice gives the same bundle', () => {
  assert.strictEqual(JSON.stringify(buildDemoPack()), JSON.stringify(pack));
});

test('six named synthetic patients, one per profile, with unique ids', () => {
  assert.deepStrictEqual(pack.cases.map(c => c.profile), ['default', 'rich-chronic', 'sparse', 'text-only', 'inpatient', 'no-dates']);
  assert.strictEqual(new Set(pack.cases.map(c => c.patientId)).size, 6);
  assert.strictEqual(pack.bundle.entry.filter(e => e.resource.resourceType === 'Patient').length, 6);
  const ids = pack.bundle.entry.map(e => e.resource.id);
  assert.strictEqual(new Set(ids).size, ids.length);
  assert.strictEqual(pack.bundle.meta.tag[0].code, 'synthetic');
  for (const c of pack.cases) {
    const p = pack.bundle.entry.find(e => e.resource.id === c.patientId).resource;
    assert.strictEqual(p.name[0].given[0], c.alias);
    assert.ok(/^Demo Case \d \(/.test(c.alias));
  }
});

test('each patient has the richness its profile promises', () => {
  const def = clin(byProfile('default')), rich = clin(byProfile('rich-chronic')), sp = clin(byProfile('sparse'));
  assert.ok(n(def, 'Condition') >= 2 && n(def, 'MedicationStatement') >= 1 && n(def, 'AllergyIntolerance') >= 1);
  assert.ok(n(rich, 'Condition') >= 3 && n(rich, 'MedicationStatement') >= 10);
  assert.ok(rich.some(x => x.class && x.class.code === 'IMP'), 'rich-chronic has an admission');
  assert.ok(sp.length >= 1 && sp.length <= 30 && n(sp, 'Condition') >= 1, 'sparse is small but a real case');
  const inp = clin(byProfile('inpatient'));
  assert.ok(inp.some(x => x.class && x.class.code === 'IMP') && n(inp, 'Condition') >= 2);
  assert.ok(sp.length < def.length && def.length < rich.length);
});

test('text-only has no codes; no-dates has no dates but keeps codes and age', () => {
  const t = byProfile('text-only'), d = byProfile('no-dates');
  for (const x of clin(t)) assert.ok(!CODES.test(JSON.stringify(x)), 'text-only code in ' + x.resourceType);
  assert.ok(n(clin(t), 'Condition') >= 2 && n(clin(t), 'MedicationStatement') >= 1);
  for (const x of clin(d)) assert.ok(!/\d{4}-\d{2}-\d{2}/.test(JSON.stringify(x)), 'no-dates date in ' + x.resourceType);
  assert.ok(clin(d).some(x => CODES.test(JSON.stringify(x))));
  assert.ok(own(d).find(x => x.resourceType === 'Patient').birthDate);
});

test('the pack imports as a bundle and DEMO_CASES pins one seed per profile', () => {
  assert.strictEqual(DEMO_CASES.length, 6);
  assert.deepStrictEqual(DEMO_CASES.map(c => c.seed), ['demo-default-23', 'demo-rich-chronic-18', 'demo-sparse-6', 'demo-text-only-1', 'demo-inpatient-1', 'demo-no-dates-2']);
  assert.strictEqual(pack.bundle.resourceType, 'Bundle');
  assert.strictEqual(END_DATE, '2026-01-01', 'fixed end date, not the clock');
});

// Task 2.15: the optional 7th case. The default pack above is unchanged and still six cases.
const { DM2_HTN_CASE } = require('../demo-pack');
const pack7 = buildDemoPack({ includeDm2Htn: true });
const own7 = pack7.bundle.entry.map(e => e.resource).filter(x => (x.id || '').startsWith(pack7.cases[6].patientId.replace(/-p1$/, '-')));
const codeOf = x => x.code && x.code.coding && x.code.coding[0] && x.code.coding[0].code;

test('7th case is opt-in: the default pack stays six cases, only true switches it on, and the six are byte-identical either way', () => {
  assert.strictEqual(pack.cases.length, 6); assert.ok(!pack.cases.some(c => c.profile === 'dm2-htn'));
  assert.strictEqual(buildDemoPack({}).cases.length, 6);
  for (const v of ['yes', 1, 'true', null, undefined]) assert.strictEqual(JSON.stringify(buildDemoPack({ includeDm2Htn: v })), JSON.stringify(pack), String(v));
  assert.strictEqual(pack7.cases.length, 7);
  assert.strictEqual(JSON.stringify(pack7.bundle.entry.slice(0, pack.bundle.entry.length)), JSON.stringify(pack.bundle.entry));
  assert.deepStrictEqual(pack7.cases.slice(0, 6), pack.cases);
  assert.deepStrictEqual(DEMO_CASES.map(c => c.seed), ['demo-default-23', 'demo-rich-chronic-18', 'demo-sparse-6', 'demo-text-only-1', 'demo-inpatient-1', 'demo-no-dates-2']);
});

test('7th case: pinned seed, deterministic, unique ids across all seven, named like the others', () => {
  assert.strictEqual(DM2_HTN_CASE.seed, 'demo-dm2-htn-8');
  assert.strictEqual(JSON.stringify(buildDemoPack({ includeDm2Htn: true })), JSON.stringify(pack7));
  assert.strictEqual(new Set(pack7.cases.map(c => c.patientId)).size, 7);
  const ids = pack7.bundle.entry.map(e => e.resource.id); assert.strictEqual(new Set(ids).size, ids.length);
  const pat = pack7.bundle.entry.map(e => e.resource).filter(x => x.resourceType === 'Patient').at(-1);
  assert.deepStrictEqual(pat.name, [{ family: 'Demo', given: ['Demo Case 7 (DM2 + HTN)'] }]);
  assert.deepStrictEqual(pack7.cases[6], { alias: 'Demo Case 7 (DM2 + HTN)', profile: 'dm2-htn', seed: 'demo-dm2-htn-8', patientId: pat.id, note: DM2_HTN_CASE.note, resources: own7.length });
});

test('7th case: both diseases coded, many HbA1c and systolic readings, several drug classes, and it is fully coded', () => {
  const dx = own7.filter(x => x.resourceType === 'Condition').map(codeOf);
  assert.ok(dx.includes('44054006'), 'type 2 diabetes (SNOMED)'); assert.ok(dx.includes('38341003'), 'hypertension (SNOMED)');
  const obs = own7.filter(x => x.resourceType === 'Observation');
  assert.ok(obs.filter(o => codeOf(o) === '4548-4').length >= 12, 'HbA1c readings');
  assert.ok(obs.filter(o => codeOf(o) === '8480-6').length >= 15, 'systolic readings');
  assert.ok(own7.filter(x => x.resourceType === 'MedicationStatement').length >= 20);
  assert.ok(obs.every(o => o.code && o.code.coding && o.code.coding.length), 'every observation is coded');
  assert.ok(own7.filter(x => x.resourceType !== 'Patient').every(x => x.resourceType === 'Encounter' || JSON.stringify(x).match(CODES)), 'coded records carry a code system');
});

