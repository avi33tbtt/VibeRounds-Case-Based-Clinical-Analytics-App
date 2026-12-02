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
  assert.deepStrictEqual(PROFILE_NAMES, ['rich-chronic', 'sparse']);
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
  assert.strictEqual(sp.summary.resources, sp.bundle.entry.length);
});

test('explicit options still win over profile defaults', () => {
  const a = generateBundle({ ...base, profile: 'rich-chronic', inpatient: false });
  assert.ok(a.summary.enrich && !a.summary.inpatient);
});
