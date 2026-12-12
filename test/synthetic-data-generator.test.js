'use strict';
// S13.08d: a profile `generator` may be a data shape (condition, labs with typical and spread, drug shares); synthetic.js builds the patients from it alone.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = require('../disease-profile');
const S = require('../synthetic');

const read = f => JSON.parse(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
const gen = { condition: { snomed: '84114007', name: 'Heart failure' }, minAge: 50, maxAge: 85,
  labs: [{ name: 'NT-proBNP', loinc: '33762-6', unit: 'pg/mL', typical: 1500, spread: 400 }, { name: 'Sodium', loinc: '2951-2', unit: 'mmol/L', typical: 138, spread: 3 }],
  drugs: [{ name: 'Metoprolol', rxnorm: '866427', share: 0.7 }, { name: 'Spironolactone', rxnorm: '313096', share: 0.2 }], comorbidities: { diabetes: 0.4, hypertension: 0.8 } };
const made = (g, template = 'zz') => { const { generator, ...p } = read('profiles/ckd.json'); return { ...p, key: 'zz', title: 'Made up', template, generator: g }; };
const point = g => P.setActive(() => ({ profiles: [made(g)], pathways: [{ ...read('templates/ckd.json'), key: 'zz' }], problems: [], seeded: [] }));
const run = (o = {}) => S.generateBundle({ profile: 'zz', seed: 5, count: 60, endDate: '2026-06-30', ...o });
const of = (b, t) => b.bundle.entry.map(e => e.resource).filter(r => r.resourceType === t);
const hash = b => crypto.createHash('sha256').update(JSON.stringify(b)).digest('hex').slice(0, 12);
test.afterEach(() => P.setActive(() => ({ profiles: [], pathways: [], problems: [], seeded: [] })));

test('the data shape is checked in words; the kidney shape still is', () => {
  const bad = (mut, frag) => { const g = JSON.parse(JSON.stringify(gen)); mut(g); const e = []; P.validateProfile(made(g, 'ckd')).errors.forEach(x => e.push(x)); assert.ok(e.some(x => x.includes(frag)), frag + ' -> ' + JSON.stringify(e)); };
  assert.deepStrictEqual(P.validateProfile(made(gen, 'ckd')).errors, []);
  bad(g => { g.extra = 1; }, 'field not allowed'); bad(g => { g.condition.snomed = "1'; DROP"; }, 'condition'); bad(g => { g.labs = []; }, 'labs');
  bad(g => { g.labs[0].typical = -1; }, 'labs[0]'); bad(g => { g.labs[1].unit = "mg'/dL"; }, 'labs[1]'); bad(g => { g.drugs[0].share = 2; }, 'drugs[0]');
  bad(g => { g.comorbidities.cad = 0.5; }, 'comorbidities'); bad(g => { g.maxAge = 40; }, 'minAge');
  assert.deepStrictEqual(P.validateProfile(read('profiles/ckd.json')).errors, []);
});

test('a made-up profile makes the condition, labs and drugs; the same seed gives the same patients', () => {
  point(gen);
  assert.ok(S.PROFILE_NAMES.includes('zz'));
  const b = run(), pts = of(b, 'Patient'), cond = of(b, 'Condition').filter(c => c.code.coding[0].code === '84114007');
  assert.strictEqual(pts.length, 60); assert.strictEqual(new Set(cond.map(c => c.subject.reference)).size, 60, 'everyone has the disease');
  assert.ok(cond.every(c => c.code.coding[0].system === 'http://snomed.info/sct'));
  const ages = pts.map(p => 2026 - Number(p.birthDate.slice(0, 4))); assert.ok(Math.min(...ages) >= 49 && Math.max(...ages) <= 86, ages.join());
  const lab = (code, unit) => of(b, 'Observation').filter(o => o.code.coding[0].code === code && o.valueQuantity.unit === unit);
  const pro = lab('33762-6', 'pg/mL'), na = lab('2951-2', 'mmol/L');
  assert.ok(pro.length >= 60 && na.length === pro.length, 'every lab is drawn at each visit');
  const mean = a => a.reduce((x, o) => x + o.valueQuantity.value, 0) / a.length;
  assert.ok(Math.abs(mean(pro) - 1500) < 250 && Math.abs(mean(na) - 138) < 3, `means ${mean(pro)} ${mean(na)}`);
  assert.ok(pro.every(o => o.valueQuantity.value >= 0));
  const drug = code => new Set(of(b, 'MedicationStatement').filter(m => m.medicationCodeableConcept.coding[0].code === code).map(m => m.subject.reference)).size;
  assert.ok(drug('866427') > 60 * 0.5 && drug('866427') < 60 * 0.9, 'about 70 per cent on the first drug: ' + drug('866427'));
  assert.ok(drug('313096') < 60 * 0.4);
  assert.strictEqual(hash(run()), hash(b), 'same seed, same patients'); assert.notStrictEqual(hash(run({ seed: 6 })), hash(b));
  assert.ok(Math.abs(of(b, 'Condition').filter(c => c.code.coding[0].code === '38341003').length / 60 - 0.8) < 0.2, 'hypertension about as asked');
});

test('with the profile gone or off its generator is gone; the kidney shape and the other profiles give the same patients as before', () => {
  point(gen); assert.ok(S.PROFILE_NAMES.includes('zz'));
  P.setActive(() => ({ profiles: [], pathways: [], problems: [], seeded: [] })); assert.ok(!S.PROFILE_NAMES.includes('zz'));
  assert.throws(() => run(), /Unknown profile/);
  P.setActive(() => ({ profiles: [], pathways: [], problems: [], seeded: [] }));
  // output of S13.08c, taken before the data shape was added (40 patients, end 2026-06-30)
  const golden = { 'ckd:1': 'd68fd51fbe30', 'ckd:7': 'a57cc24753f2', 'rich-chronic:1': '6a44b48ab1e2', 'dm2-htn:7': '0322a8e6035c', 'inpatient:1': '8ff4d69475cf' };
  for (const [k, h] of Object.entries(golden)) { const [p, seed] = k.split(':'); assert.strictEqual(hash(S.generateBundle({ profile: p, seed: Number(seed), count: 40, endDate: '2026-06-30' })), h, k); }
});

// S12.06b: the built-in dm2 profile carries a data-shape generator; a diabetes-only cohort of adults with HbA1c, eGFR and UACR, deterministic per seed.
test('dm2 profile generator: T2DM for everyone, HbA1c, eGFR and UACR present, same seed same bundle', () => {
  const dm = read('profiles/dm2.json'), o = { profile: 'dm2', seed: 11, count: 30, endDate: '2026-06-30' };
  assert.deepStrictEqual(P.validateProfile(dm).errors, []);
  const a = S.generateBundle(o), b = S.generateBundle(o), codes = {};
  assert.strictEqual(hash(a), hash(b)); assert.strictEqual(a.summary.profile, 'dm2');
  for (const r of of(a, 'Observation')) for (const c of ((r.code || {}).coding || [])) codes[c.code] = (codes[c.code] || 0) + 1;
  for (const c of ['4548-4', '33914-3', '9318-7']) assert.ok(codes[c] > 0, c);
  const dx = new Set(of(a, 'Condition').filter(c => JSON.stringify(c.code).includes('44054006')).map(c => c.subject.reference));
  assert.strictEqual(dx.size, 30);
});

test('S12.11b: the htn profile makes hypertension patients with blood pressure, kidney labs and drugs from its own block', () => {
  const p = read('profiles/htn.json');
  assert.deepStrictEqual(P.validateProfile(p).errors, []);
  assert.ok(S.PROFILE_NAMES.includes('htn'));
  const run1 = () => S.generateBundle({ profile: 'htn', seed: 3, count: 50, endDate: '2026-06-30' });
  const b = run1(), obs = of(b, 'Observation');
  assert.strictEqual(hash(b), hash(run1()), 'same seed, same patients');
  const cond = of(b, 'Condition').filter(c => c.code.coding[0].code === '38341003');
  assert.strictEqual(new Set(cond.map(c => c.subject.reference)).size, 50, 'everyone has hypertension');
  for (const code of ['8480-6', '8462-4', '33914-3', '9318-7', '18262-6']) assert.ok(obs.some(o => o.code.coding[0].code === code), code);
  assert.ok(of(b, 'MedicationStatement').length > 50);
});
