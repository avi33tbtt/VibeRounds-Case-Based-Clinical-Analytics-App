'use strict';
// Checks for plan task 2.1: case-dm-htn.js, analytic `dm2-hba1c-control`. Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');
const T = require('../terminology');

const quiet = [{ patient_id: 'p1' }, { patient_id: 'p2' }];
function stub(rows = {}) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: quiet };
    const k = Object.keys(D.SQL).find(x => sql.endsWith(D.SQL[x]));
    return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return eng;
}
const req = (o = {}) => ({ analyticId: 'dm2-hba1c-control', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const ob = (v, o = {}) => ({ patient_id: 'p1', code: T.LABS.hba1c.code, code_system: T.SYSTEMS.loinc, unit: '%', v, n: 1, ...o });

test('registered in the catalog with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'dm2-hba1c-control');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('V2: counts, lowest and highest; no band unless asked; a case without results says not enough coded data', async () => {
  const rows = { ob2: [ob(6.5), ob(9.5), ob(48, { unit: 'mmol/mol' })] };
  const r = await stub(rows).run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 0, 2, 6.5, 9.5, 1, 'coded results found'], ['p2', 0, 0, null, null, 0, D.NOT_ENOUGH]]);
  assert.ok(!r.sections[1].cols.includes('Band (demo)'));
  const on = await stub(rows).run(req({ params: { demoThresholds: true } }));
  assert.deepStrictEqual(on.sections[1].rows.map(x => x[2]), ['<7.0', '>9.0']);
  await assert.rejects(stub(rows).run(req({ params: { demoThresholds: 'yes' } })), e => e.status === 400);
});

test('V4: latest value, trend and days since the test; later and undated results are counted, not used', async () => {
  const rows = { ob4: [ob(9, { d: '2024-01-01' }), ob(8, { d: '2024-06-01' }), ob(12, { d: '2025-06-01' }), ob(5, { d: null })] };
  const r = await stub(rows).run(req({ mode: 'v4', asOf: '2024-07-01' }));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 0, 2, '2024-06-01', 8, 'falling', 30, 1, 1, 0, 'dated results found']);
});

test('V1: written values are read, a negated mention is not', async () => {
  const rows = { ob1: [{ patient_id: 'p1', label: 'hba1c 8.2 %', n: 1 }, { patient_id: 'p2', label: 'no hba1c 9', n: 1 }] };
  const r = await stub(rows).run(req({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 8.2, '%', 1]]);
  assert.strictEqual(r.sections[0].rows[1].at(-1), 'not enough data in text');
});
