'use strict';
// Row IR10b: a typed HbA1c target is checked, passed only with the demo thresholds on, and replaces the default.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../template-runner');
const { parseContext } = require('../cases');
const D = require('../case-dm-htn');

test('context: a number from 4 to 15 or null is kept; anything else is refused', () => {
  for (const t of [4, 6.5, 15, null]) assert.deepStrictEqual(parseContext({ hba1cTarget: t }).context, { hba1cTarget: t });
  for (const t of ['7', 3.9, 16, NaN, true]) assert.ok(parseContext({ hba1cTarget: t }).error, String(t));
});

test('runner: the target goes to steps only when the thresholds setting is on', () => {
  const tpl = { key: 't', title: 'T', status: 'starter', appliesWhen: { conditions: [], minData: [] }, layout: [], narrative: [], steps: [{ analytic: 'x', params: {}, modes: ['v4'], optional: false }] };
  const params = ctx => R.planSteps(tpl, { mode: 'v4', ctx, readiness: [{ id: 'x', title: 'x', offered: true, ok: true, ready: 1, total: 1, reasons: [] }] }, new Map([['x', ['v4']]]))[0].params;
  assert.deepStrictEqual(params({ demoThresholds: true, hba1cTarget: 6.5 }), { demoThresholds: true, hba1cTarget: 6.5 });
  assert.deepStrictEqual(params({ hba1cTarget: 6.5 }), {});
});

test('analytics: the typed target replaces the default', () => {
  assert.deepStrictEqual(D.targetFor(80, false, 6.5), { value: 6.5, why: 'typed for this case' });
  assert.strictEqual(D.targetFor(50, false).why, 'default');
});
