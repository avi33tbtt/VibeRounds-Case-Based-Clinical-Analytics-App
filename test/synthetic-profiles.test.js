'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { generateBundle, PROFILE_NAMES } = require('../synthetic');

const base = { count: 40, seed: 7, endDate: new Date('2026-01-01') };
const sha = x => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
// Hash of the whole result (bundle + summary) produced by the generator BEFORE profiles existed (cohort 1589e5c).
const DEFAULT_HASH = '176643822f8c95c51d801431dc9ca6464d959f6f402042b682d39b724e50dde1';
const count = (r, t) => r.bundle.entry.filter(e => e.resource.resourceType === t).length;

test('default output is byte-identical to the pre-profile generator', () => {
  assert.strictEqual(sha(generateBundle(base)), DEFAULT_HASH);
  assert.strictEqual(sha(generateBundle({ ...base, profile: 'default' })), DEFAULT_HASH);
  assert.strictEqual(sha(generateBundle({ ...base, profile: '' })), DEFAULT_HASH);
});

test('profiles are known, deterministic, and recorded in the summary', () => {
  assert.deepStrictEqual(PROFILE_NAMES, ['rich-chronic', 'sparse', 'text-only', 'inpatient', 'no-dates', 'dm2-htn', 'ckd', 'dm2', 'htn']);
  for (const p of PROFILE_NAMES) {
    const a = generateBundle({ ...base, profile: p }), b = generateBundle({ ...base, profile: p });
    assert.strictEqual(sha(a), sha(b), p + ' is deterministic');
    assert.strictEqual(a.summary.profile, p);
    assert.notStrictEqual(sha(a), DEFAULT_HASH);
  }
  assert.throws(() => generateBundle({ ...base, profile: 'nope' }), /Unknown profile/);
  assert.throws(() => generateBundle({ ...base, profile: '__proto__' }), /Unknown profile/);
});

test('rich-chronic adds records; sparse removes them but keeps every patient; counts match', () => {
  const def = generateBundle(base), rich = generateBundle({ ...base, profile: 'rich-chronic' }), sp = generateBundle({ ...base, profile: 'sparse' });
  assert.ok(rich.bundle.entry.length > def.bundle.entry.length, 'rich has more records');
  assert.ok(sp.bundle.entry.length < def.bundle.entry.length, 'sparse has fewer records');
  assert.strictEqual(count(sp, 'Patient'), 40);
  assert.strictEqual(sp.summary.encounters, count(sp, 'Encounter'));
  assert.strictEqual(sp.summary.observations, count(sp, 'Observation'));
  assert.strictEqual(sp.summary.medications, count(sp, 'MedicationStatement'), 'medications recounted');
  assert.ok(sp.summary.medications > 0);
  assert.strictEqual(sp.summary.resources, sp.bundle.entry.length);
});

test('explicit options still win over profile defaults', () => {
  const a = generateBundle({ ...base, profile: 'rich-chronic', inpatient: false });
  assert.ok(a.summary.enrich && !a.summary.inpatient);
});

const clinical = r => r.bundle.entry.map(e => e.resource).filter(x => x.resourceType !== 'Patient');
const CODE_SYS = /snomed|loinc|rxnorm|cvx/i;

test('text-only: narrative kept on every record, no code systems anywhere (reactions included)', () => {
  const r = generateBundle({ ...base, profile: 'text-only' });
  assert.ok(count(r, 'AllergyIntolerance') > 0 && count(r, 'Condition') > 0);
  for (const x of clinical(r)) {
    assert.ok(!CODE_SYS.test(JSON.stringify(x)), x.resourceType + ' ' + x.id + ' still has a code');
    assert.ok(x.text && x.text.div, x.resourceType + ' ' + x.id + ' lost its narrative');
  }
  assert.ok(clinical(r).some(x => x.code && x.code.text), 'free text present');
});

test('inpatient: adds admission stays over the default', () => {
  const d = generateBundle(base), r = generateBundle({ ...base, profile: 'inpatient' });
  assert.ok(r.summary.inpatient, 'inpatient summary present');
  assert.ok(count(r, 'Encounter') >= count(d, 'Encounter'));
  assert.ok(r.bundle.entry.some(e => e.resource.class && e.resource.class.code === 'IMP'));
});

test('no-dates: codes and narrative kept, no clinical date, birthDate kept, narratives hold no dates', () => {
  const r = generateBundle({ ...base, profile: 'no-dates' });
  for (const x of clinical(r)) {
    const s = JSON.stringify(x);
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(s), x.resourceType + ' ' + x.id + ' still has a date: ' + s.slice(0, 200));
    assert.ok(x.text && x.text.div);
  }
  assert.ok(clinical(r).some(x => CODE_SYS.test(JSON.stringify(x))), 'codes kept');
  assert.ok(r.bundle.entry.filter(e => e.resource.resourceType === 'Patient').every(e => e.resource.birthDate));
});

// ---------- Task 1.7: dm2-htn profile x coding levels ----------
const DM_CODE = '44054006', HTN_CODE = '38341003';
const dmBase = { ...base, profile: 'dm2-htn' };
const DOMAIN_TYPES = ['Condition', 'MedicationStatement', 'Observation', 'Procedure', 'Immunization', 'AllergyIntolerance'];
const codeField = x => x.code || x.medicationCodeableConcept || x.vaccineCode;
const isCoded = x => { const c = codeField(x); return !!(c && c.coding && c.coding.length); };
const patientIds = r => r.bundle.entry.filter(e => e.resource.resourceType === 'Patient').map(e => e.resource.id);
const patientsWithCode = (r, code) => new Set(r.bundle.entry.map(e => e.resource)
  .filter(x => x.resourceType === 'Condition' && isCoded(x) && x.code.coding[0].code === code)
  .map(x => x.subject.reference.replace('Patient/', '')));
const codedShare = (r, types) => { const xs = clinical(r).filter(x => types.includes(x.resourceType)); return xs.filter(isCoded).length / xs.length; };

test('dm2-htn + full: every patient has T2DM and HTN coded, nothing uncoded', () => {
  const r = generateBundle({ ...dmBase, coding: 'full' }), ids = patientIds(r);
  assert.strictEqual(r.summary.profile, 'dm2-htn');
  assert.strictEqual(r.summary.coding, 'full');
  const dm = patientsWithCode(r, DM_CODE), htn = patientsWithCode(r, HTN_CODE);
  for (const id of ids) { assert.ok(dm.has(id), id + ' lacks coded T2DM'); assert.ok(htn.has(id), id + ' lacks coded HTN'); }
  assert.strictEqual(codedShare(r, DOMAIN_TYPES), 1, 'all domain records coded');
});

test('dm2-htn without coding behaves like full (nothing uncoded)', () => {
  const r = generateBundle(dmBase);
  assert.strictEqual(codedShare(r, DOMAIN_TYPES), 1);
  assert.strictEqual(patientsWithCode(r, DM_CODE).size, patientIds(r).length);
});

test('dm2-htn + partial: some records lose their codes, some keep them', () => {
  const r = generateBundle({ ...dmBase, coding: 'partial' }), share = codedShare(r, DOMAIN_TYPES);
  assert.strictEqual(r.summary.coding, 'partial');
  assert.ok(share > 0 && share < 1, 'partly coded, share=' + share);
  assert.ok(r.summary.uncoded && r.summary.uncoded.total_uncoded > 0, 'summary reports uncoded records');
  assert.strictEqual(count(r, 'Patient'), 40);
});

test('dm2-htn + none: zero codes in any clinical record, narrative kept', () => {
  const r = generateBundle({ ...dmBase, coding: 'none' });
  assert.strictEqual(r.summary.coding, 'none');
  assert.strictEqual(patientsWithCode(r, DM_CODE).size, 0);
  assert.strictEqual(patientsWithCode(r, HTN_CODE).size, 0);
  for (const x of clinical(r).filter(x => DOMAIN_TYPES.includes(x.resourceType))) {
    assert.ok(!isCoded(x), x.resourceType + ' ' + x.id + ' still coded');
    assert.ok(!CODE_SYS.test(JSON.stringify(codeField(x))), x.resourceType + ' ' + x.id + ' still has a code system');
    assert.ok(x.text && x.text.div, x.resourceType + ' ' + x.id + ' lost its narrative');
  }
});

test('dm2-htn + dx_only: diagnoses coded, every other domain uncoded', () => {
  const r = generateBundle({ ...dmBase, coding: 'dx_only' });
  assert.strictEqual(r.summary.coding, 'dx_only');
  assert.strictEqual(patientsWithCode(r, DM_CODE).size, patientIds(r).length);
  assert.strictEqual(patientsWithCode(r, HTN_CODE).size, patientIds(r).length);
  assert.strictEqual(codedShare(r, ['Condition']), 1, 'all diagnoses coded');
  assert.strictEqual(codedShare(r, DOMAIN_TYPES.filter(t => t !== 'Condition')), 0, 'no other domain coded');
});

test('dm2-htn is deterministic per seed+coding, and differs between seeds and codings', () => {
  for (const coding of ['full', 'partial', 'none', 'dx_only']) {
    assert.strictEqual(sha(generateBundle({ ...dmBase, coding })), sha(generateBundle({ ...dmBase, coding })), coding + ' deterministic');
  }
  assert.notStrictEqual(sha(generateBundle({ ...dmBase, coding: 'full' })), sha(generateBundle({ ...dmBase, coding: 'full', seed: 8 })));
  assert.notStrictEqual(sha(generateBundle({ ...dmBase, coding: 'full' })), sha(generateBundle({ ...dmBase, coding: 'none' })));
});

test('coding: unknown value throws; absent keeps the default output byte-identical', () => {
  assert.throws(() => generateBundle({ ...base, coding: 'nope' }), /Unknown coding/);
  assert.throws(() => generateBundle({ ...dmBase, coding: '__proto__' }), /Unknown coding/);
  assert.strictEqual(sha(generateBundle(base)), DEFAULT_HASH);
});

// S13.04: the CKD data profile must fill the ckd-staging analytic
test('ckd profile: every patient has coded CKD, dated eGFR and UACR, all albuminuria levels and most stages', () => {
  const r = generateBundle({ ...base, profile: 'ckd' }), res = r.bundle.entry.map(e => e.resource);
  const of = code => res.filter(x => x.resourceType === 'Observation' && x.code.coding[0].code === code);
  const who = list => new Set(list.map(x => x.subject.reference));
  assert.strictEqual(who(res.filter(x => x.resourceType === 'Condition' && x.code.coding[0].code === '709044004')).size, 40);
  assert.strictEqual(who(of('33914-3')).size, 40); assert.strictEqual(who(of('9318-7')).size, 40);
  const latest = code => { const m = new Map(); for (const o of of(code)) { const c = m.get(o.subject.reference); if (!c || o.effectiveDateTime > c.effectiveDateTime) m.set(o.subject.reference, o); } return [...m.values()].map(o => o.valueQuantity.value); };
  const stage = v => (v >= 60 ? 'G2+' : v >= 45 ? 'G3a' : v >= 30 ? 'G3b' : v >= 15 ? 'G4' : 'G5');
  assert.ok(new Set(latest('33914-3').map(stage)).size >= 4, 'at least four stages');
  assert.strictEqual(new Set(latest('9318-7').map(v => (v < 30 ? 'A1' : v <= 300 ? 'A2' : 'A3'))).size, 3, 'A1, A2 and A3');
});

// S13.05: an installed disease profile with a `generator` block is offered as a synthetic data profile; off or removed, it is gone
test('a made-up installed disease brings its generator, and loses it when it is off or removed', () => {
  const fs = require('node:fs'), path = require('node:path');
  const DP = require('../disease-profile'), S = require('../synthetic');
  const read = f => JSON.parse(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
  const tpl = { ...read('templates/ckd.json'), key: 'madeup-path' };
  const prof = { ...read('profiles/ckd.json'), key: 'madeup', title: 'Made-up disease (test)', template: 'madeup-path' };
  const plain = { ...prof, key: 'madeplain', template: 'madeplain-path' }; delete plain.generator;
  const set = (profiles, pathways) => DP.setActive(() => ({ pathways, profiles, problems: [] }));
  try {
    set([], []);
    assert.ok(S.PROFILE_NAMES.includes('ckd') && !S.PROFILE_NAMES.includes('madeup'), 'clean app: ckd offered, the made-up disease is not');
    assert.throws(() => generateBundle({ ...base, profile: 'madeup' }), /Unknown profile/);
    set([prof], [tpl]);
    assert.ok(S.PROFILE_NAMES.includes('madeup'), 'installed and on: offered');
    const a = generateBundle({ ...base, profile: 'madeup' }), b = generateBundle({ ...base, profile: 'madeup' });
    assert.strictEqual(sha(a), sha(b)); assert.strictEqual(a.summary.profile, 'madeup'); assert.ok(count(a, 'Patient') > 0);
    // its generator block is the one read: change a number, the output changes
    const g2 = { ...prof, generator: { ...prof.generator, egfrStart: [55, 60] } };
    set([g2], [tpl]);
    assert.notStrictEqual(sha(generateBundle({ ...base, profile: 'madeup' })), sha(a), 'the installed block is the one used');
    set([{ ...plain, template: 'madeup-path' }], [tpl]);
    assert.ok(!S.PROFILE_NAMES.includes('madeplain') && !S.PROFILE_NAMES.includes('madeup'), 'a profile without a generator block is not offered');
    set([], []);   // switched off or removed
    assert.ok(!S.PROFILE_NAMES.includes('madeup'));
    assert.throws(() => generateBundle({ ...base, profile: 'madeup' }), /Unknown profile/);
    assert.deepStrictEqual(PROFILE_NAMES, S.PROFILE_NAMES, 'built-in list unchanged');
  } finally { DP.setActive(() => ({ pathways: [], profiles: [], problems: [] })); }
});
