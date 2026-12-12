'use strict';
// Parity: the case app's DM2/HTN constants and functions must agree with the shared rule pack (market-copy/shared/dm2-htn.rules.json).
// The pack is derived from the Cohort disease modules. A difference here means the two apps would give one patient two answers.
// PROTOTYPE. Every threshold is a demo value, not reviewed by a clinician.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const D = require('../case-dm-htn');

const pack = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'market-copy', 'shared', 'dm2-htn.rules.json'), 'utf8'));
const dm = pack.diseases.dm2.thresholds, htn = pack.diseases.htn.thresholds;
const v = t => t.value;

test('pack is still marked demo and unreviewed', () => {
  assert.strictEqual(pack.status, 'demo');
  assert.strictEqual(pack.review.reviewer, null);
});

test('HbA1c thresholds: case constants equal the pack', () => {
  const T = D.THRESHOLDS;
  assert.strictEqual(T.target, v(dm.hba1cGoal));
  assert.strictEqual(T.targetRelaxed, v(dm.hba1cGoalRelaxed));
  assert.strictEqual(T.relaxedAge, v(dm.relaxedAge));
  assert.strictEqual(T.advancedCkdEgfr, v(dm.advancedCkdEgfr));
  assert.strictEqual(T.metforminStopEgfr, v(dm.metforminStopEgfr));
  assert.strictEqual(T.metforminReviewEgfr, v(dm.metforminReviewEgfr));
  assert.strictEqual(T.hypoHba1c, v(dm.hypoHba1c));
  assert.strictEqual(T.hypoAge, v(dm.hypoAge));
  assert.strictEqual(T.ckdEgfr, v(dm.ckdEgfr));
  assert.strictEqual(T.inertiaMinDays, v(dm.inertiaMinDays));
  assert.strictEqual(T.inertiaMaxDays, v(dm.inertiaMaxDays));
});

test('HbA1c bands: same labels and the same edge for every value (9.0 included in 8.0 to 9.0)', () => {
  assert.deepStrictEqual(D.THRESHOLDS.hba1cBands.map(b => b.label), pack.diseases.dm2.control.bands);
  const [b1, b2, b3] = [v(dm.hba1cBand1), v(dm.hba1cBand2), v(dm.hba1cBand3)];
  const expect = x => (x < b1 ? 0 : x < b2 ? 1 : x <= b3 ? 2 : 3);   // pack rule: band 3 edge is inclusive
  for (const x of [5, 6.9, 7, 7.0001, 7.9, 8, 8.5, 8.9, 9, 9.0001, 12]) {
    assert.strictEqual(D.bandOf(x), pack.diseases.dm2.control.bands[expect(x)], `HbA1c ${x}`);
  }
});

test('HbA1c individual target: same answer as the pack rule', () => {
  const rule = (age, ckd) => ((age !== null && age >= v(dm.relaxedAge)) || ckd ? v(dm.hba1cGoalRelaxed) : v(dm.hba1cGoal));
  for (const age of [null, 40, 74, 75, 90]) for (const ckd of [false, true]) {
    assert.strictEqual(D.targetFor(age, ckd).value, rule(age, ckd), `age ${age} ckd ${ckd}`);
  }
});

test('Blood pressure thresholds: case constants equal the pack', () => {
  const g = D.THRESHOLDS.bpGoals;
  assert.deepStrictEqual(g['130/80'], { s: v(htn.sbpGoal), d: v(htn.dbpGoal) });
  assert.deepStrictEqual(g['140/90'], { s: v(htn.sbpGoalRelaxed), d: v(htn.dbpGoalRelaxed) });
  assert.strictEqual(D.THRESHOLDS.resistantClasses, v(htn.resistantClasses));
  assert.strictEqual(D.THRESHOLDS.hyperK, v(htn.hyperK));
  assert.strictEqual(D.THRESHOLDS.raasMonitorMinDays, v(htn.raasMonitorMinDays));
  assert.strictEqual(D.THRESHOLDS.raasMonitorMaxDays, v(htn.raasMonitorMaxDays));
});

test('Blood pressure stage: higher of the systolic and diastolic stage, same as the pack rule', () => {
  const sev = D.THRESHOLDS.bpSevere;
  const rule = (s, d) => (s >= v(htn.sbpStage2) || d >= v(htn.dbpStage2) ? 'stage 2'
    : s >= v(htn.sbpStage1) || d >= v(htn.dbpStage1) ? 'stage 1' : s >= v(htn.sbpElevated) ? 'elevated' : 'normal');
  for (let s = 100; s <= 180; s += 5) for (let d = 60; d <= 120; d += 5) {
    if (s > sev.s || d > sev.d) continue;                       // "severe" exists only in the case app (known, left on purpose)
    assert.strictEqual(D.bpStage(s, d), rule(s, d), `${s}/${d}`);
  }
  for (const [s, d] of [[129, 79], [130, 79], [129, 80], [139, 89], [140, 60], [110, 90], [120, 70], [119, 79]]) {
    assert.strictEqual(D.bpStage(s, d), rule(s, d), `${s}/${d}`);
  }
});

test('Blood pressure at goal: both readings strictly below the goal', () => {
  for (const goal of ['130/80', '140/90']) {
    const g = D.THRESHOLDS.bpGoals[goal];
    assert.strictEqual(D.atBpGoal(g.s - 1, g.d - 1, goal), true);
    assert.strictEqual(D.atBpGoal(g.s, g.d - 1, goal), false);
    assert.strictEqual(D.atBpGoal(g.s - 1, g.d, goal), false);
  }
});
