'use strict';
// The case engine reads its DM2 thresholds from the shared rule pack. PROTOTYPE: demo values.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../case-rules');
const D = require('../case-dm-htn');

test('thresholds are the pack values, read through case-rules', () => {
  assert.strictEqual(D.THRESHOLDS.target, R.value('dm2', 'hba1cGoal'));
  assert.strictEqual(D.THRESHOLDS.ckdEgfr, R.value('dm2', 'ckdEgfr'));
});
test('band edges follow the pack and 9.0 stays in the 8.0 band', () => {
  assert.strictEqual(D.bandOf(9), '8.0 to 9.0');
  assert.strictEqual(D.bandOf(9.01), '>9.0');
  assert.strictEqual(D.bandOf(7), '7.0 to <8.0');
});
test('a missing pack key is an error, not a default', () => {
  assert.throws(() => R.value('dm2', 'noSuchKey'), /missing or not a number/);
  assert.throws(() => R.value('nope', 'hba1cGoal'), /missing or not a number/);
});
