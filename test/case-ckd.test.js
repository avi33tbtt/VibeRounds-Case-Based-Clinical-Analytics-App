'use strict';
// Checks for case-ckd.js, analytic `ckd-staging`. PROTOTYPE: demo thresholds, not reviewed by a clinician.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');

const quiet = [{ patient_id: 'p1' }, { patient_id: 'p2' }];
const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
function stub(rows = {}) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: quiet };
    const k = keyOf(sql);
    return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return eng;
}
const req = (o = {}) => ({ analyticId: 'ckd-staging', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01', ...o });
const ckdDx = { patient_id: 'p1', code: '709044004', code_system: 'http://snomed.info/sct', first: '2020-01-01', last: '2020-01-01', n: 1, n_undated: 0, ids: ['c1'] };
const metf = { patient_id: 'p1', code: '861007', first: '2023-01-01', last: '2024-06-01', n: 2, ids: ['m1'] };
const rowsV4 = {
  dxd4: [ckdDx], rx4: [metf],
  egd4: [{ patient_id: 'p1', v: 28, d: '2024-06-01', id: 'e2' }],
  egf4: [{ patient_id: 'p1', v: 40, d: '2023-06-01', id: 'e1' }],
  uc4: [{ patient_id: 'p1', v: 350, d: '2024-06-01', id: 'u1' }]
};

test('registered in the catalog with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'ckd-staging');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('V4: latest and earliest eGFR, change, UACR; nothing judged unless asked; no data says not enough coded data', async () => {
  const r = await stub(rowsV4).run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const [p1, p2] = r.sections[0].rows;
  assert.deepStrictEqual(p1, ['p1', 'yes', 28, '2024-06-01', 40, -12, 350, '2024-06-01', 'metformin', 'coded data found']);
  assert.strictEqual(p2.at(-1), D.NOT_ENOUGH);
  assert.ok(!r.sections[0].cols.includes('CKD stage by eGFR (demo)'));
});

test('V4 with demo thresholds: G4, A3 and the metformin stop flag; the pack decides the lines', async () => {
  const r = await stub(rowsV4).run(req({ params: { demoThresholds: true } }));
  const cols = r.sections[0].cols, row = r.sections[0].rows[0];
  assert.strictEqual(row[cols.indexOf('CKD stage by eGFR (demo)')], 'G4');
  assert.strictEqual(row[cols.indexOf('Albuminuria category (demo)')], 'A3');
  assert.match(row[cols.indexOf('Metformin check (demo)')], /^contraindicated/);
  assert.ok(r.notes.some(n => /NOT checked here/.test(n)), 'says persistence is not enforced');
  await assert.rejects(stub(rowsV4).run(req({ params: { demoThresholds: 'yes' } })), e => e.status === 400);
});

test('V4 rows carry the source results as drill references', async () => {
  const r = await stub(rowsV4).run(req());
  assert.deepStrictEqual(r.sections[0].drill[0].map(x => x.id).sort(), ['e1', 'e2', 'u1']);
});

test('V2: lowest eGFR and highest UACR, undated', async () => {
  const r = await stub({ dx2: [{ patient_id: 'p1', code: 'N18.4', code_system: D.ICD10, n: 1 }], eg2: [{ patient_id: 'p1', v: 33 }], uc2: [{ patient_id: 'p1', v: 40 }] }).run(req({ mode: 'v2', params: { demoThresholds: true } }));
  assert.ok(E.validateResult(r).ok);
  const row = r.sections[0].rows[0];
  assert.deepStrictEqual(row.slice(0, 4), ['p1', 'yes', 33, 40]);
  assert.deepStrictEqual(row.slice(5, 7), ['G3b', 'A2']);
});

test('V1 reads text only and judges nothing', async () => {
  const r = await stub({ dx1: [{ patient_id: 'p1', label: 'Chronic kidney disease', n: 1, ids: ['c1'] }], ob1: [{ patient_id: 'p1', label: 'eGFR 31', n: 1, ids: ['o1'] }] }).run(req({ mode: 'v1', params: { demoThresholds: true } }));
  assert.ok(E.validateResult(r).ok);
  assert.deepStrictEqual(r.sections[0].rows[0].slice(0, 3), ['p1', 'yes', 31]);
  assert.ok(r.notes.some(n => /no effect in text mode/.test(n)));
});
