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
  assert.deepStrictEqual(PROFILE_NAMES, ['rich-chronic', 'sparse', 'text-only', 'inpatient', 'no-dates']);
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
