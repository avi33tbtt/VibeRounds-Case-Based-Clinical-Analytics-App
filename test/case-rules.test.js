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

test('BP goals, stages and HTN safety values come from the pack', () => {
  const T = D.THRESHOLDS;
  assert.deepStrictEqual(T.bpGoals['130/80'], { s: R.value('htn', 'sbpGoal'), d: R.value('htn', 'dbpGoal') });
  assert.deepStrictEqual(T.bpGoals['140/90'], { s: R.value('htn', 'sbpGoalRelaxed'), d: R.value('htn', 'dbpGoalRelaxed') });
  assert.strictEqual(T.resistantClasses, R.value('htn', 'resistantClasses'));
  assert.strictEqual(T.hyperK, R.value('htn', 'hyperK'));
  assert.strictEqual(T.raasMonitorMinDays, R.value('htn', 'raasMonitorMinDays'));
});
test('BP stage: either reading decides; severe stays a case-only rule', () => {
  assert.strictEqual(D.bpStage(119, 79), 'normal');
  assert.strictEqual(D.bpStage(125, 70), 'elevated');
  assert.strictEqual(D.bpStage(129, 85), 'stage 1');
  assert.strictEqual(D.bpStage(135, 95), 'stage 2');
  assert.match(D.bpStage(181, 70), /^severe/);
});

test('LDL goals, albuminuria cutoffs and statin ages come from the pack', () => {
  const T = D.THRESHOLDS;
  for (const k of ['ldlGoal', 'ldlGoalAscvd', 'albuminuriaA2', 'albuminuriaA3', 'statinAgeMin', 'statinAgeMax']) assert.strictEqual(T[k], R.value('dm2', k), k);
  assert.strictEqual(D.albCategory(29), 'A1');
  assert.strictEqual(D.albCategory(30), 'A2');
  assert.strictEqual(D.albCategory(300), 'A2');
  assert.strictEqual(D.albCategory(301), 'A3');
});
