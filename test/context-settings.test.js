'use strict';
// Checks for row IR10a: the case context holds the demo thresholds setting (off unless true) and the blood pressure goal; the template runner passes both to every step.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../template-runner');
const { parseContext } = require('../cases');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');

const KNOWN = new Map([['htn-bp-control', ['v1', 'v2', 'v4']], ['lab-trends', ['v1', 'v2', 'v4']]]);
const step = (analytic, params = {}) => ({ analytic, params, modes: ['v1', 'v2', 'v4'], optional: false });
const tpl = steps => ({ key: 't', title: 'T', status: 'starter', appliesWhen: { conditions: [], minData: [] }, steps, layout: [], narrative: [] });
const ready = (...ids) => ids.map(id => ({ id, title: id, offered: true, ok: true, ready: 2, total: 2, reasons: [] }));
const params = (ctx, steps = [step('htn-bp-control'), step('lab-trends', { own: 1 })]) => R.planSteps(tpl(steps), { mode: 'v4', ctx, readiness: ready('htn-bp-control', 'lab-trends') }, KNOWN).map(p => p.params);

test('context: the two settings are checked and kept; other values are refused', () => {
  assert.deepStrictEqual(parseContext({ demoThresholds: true, bpGoal: '130/80' }).context, { demoThresholds: true, bpGoal: '130/80' });
  assert.deepStrictEqual(parseContext({ demoThresholds: false, bpGoal: null }).context, { demoThresholds: false, bpGoal: null });
  for (const bad of [{ demoThresholds: 'yes' }, { demoThresholds: 1 }, { bpGoal: 130 }, { bpGoal: 'x'.repeat(21) }, { bpGoal: '<script>' }, { threshold: 7 }]) assert.ok(parseContext(bad).error, JSON.stringify(bad));
});

test('runner: settings reach every step; the thresholds go only when exactly true; a value in the step wins', () => {
  assert.deepStrictEqual(params({ demoThresholds: true, bpGoal: '140/90' }), [{ demoThresholds: true, bpGoal: '140/90' }, { demoThresholds: true, bpGoal: '140/90', own: 1 }]);
  assert.deepStrictEqual(params({}), [{}, { own: 1 }], 'off by default: nothing is added');
  assert.deepStrictEqual(params({ demoThresholds: false }), [{}, { own: 1 }]);
  assert.deepStrictEqual(params({ demoThresholds: 'true' }), [{}, { own: 1 }], 'only the boolean true counts');
  assert.deepStrictEqual(params({ demoThresholds: true }, [step('htn-bp-control', { demoThresholds: false })])[0], { demoThresholds: false });
});

test('analytics: the passed settings switch the demo columns on, and without them the columns stay off', async () => {
  const quiet = [{ patient_id: 'p1' }];
  const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: quiet };
    const k = keyOf(sql); return { rows: k === 'dx1' ? [{ patient_id: 'p1', label: 'hypertension', n: 1 }] : k === 'obv1' ? [{ patient_id: 'p1', label: 'BP 150/92', n: 1 }] : [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  const go = p => eng.run({ analyticId: 'htn-bp-control', scope: 'batch:demo', patientIds: ['p1'], mode: 'v1', params: p });
  const cols = r => r.sections.find(s => s.id === 'detail').cols;
  assert.ok(!cols(await go({})).includes('At goal (demo)'));
  assert.ok(cols(await go(params({ demoThresholds: true, bpGoal: '130/80' })[0])).includes('At goal (demo)'));
});
