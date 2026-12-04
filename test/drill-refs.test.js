'use strict';
// Row IR6b1 (docs/REPORT-V2.md section 6): the Result validator checks `drill` and `ref`; dm2-hba1c-control V4 carries source
// references on its detail rows and chart points; splitByCase moves each row's references with the row.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');
const M = require('../case-multi');
const T = require('../terminology');

const quiet = [{ patient_id: 'p1' }, { patient_id: 'p2' }];
const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
function stub(rows = {}) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: quiet };
    const k = keyOf(sql); return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
const ob = (v, o = {}) => ({ patient_id: 'p1', code: T.LABS.hba1c.code, code_system: T.SYSTEMS.loinc, unit: '%', v, n: 1, ...o });
const run = rows => stub(rows).run({ analyticId: 'dm2-hba1c-control', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01' });
const result = sections => ({ provider: 'case-analytics', runId: 'r', mode: 'v4', scope: { cases: ['p1'] }, sections, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
const table = extra => ({ id: 't', title: 'T', kind: 'table', cols: ['Case', 'X'], rows: [['p1', 1], ['p1', 2]], ...extra });
const ref = { resource: 'Observation', id: 'o1' };
const errs = r => E.validateResult(r).errors;

test('validator: drill must be one list of references per row; refs on points and events must be well formed', () => {
  assert.deepStrictEqual(errs(result([table({ drill: [[ref], []] })])), []);
  assert.ok(errs(result([table({ drill: [[ref]] })])).some(e => /drill/.test(e)), 'wrong length');
  assert.ok(errs(result([table({ drill: [[ref], [{ resource: 'Observation' }]] })])).some(e => /drill/.test(e)), 'ref without id');
  assert.ok(errs(result([table({ drill: [[ref], 'x'] })])).some(e => /drill/.test(e)), 'not a list');
  assert.ok(errs(result([table({ drill: [Array(51).fill(ref), []] })])).some(e => /drill/.test(e)), 'over 50');
  const ser = pt => ({ id: 's', title: 'S', kind: 'series', series: [{ name: 'a', points: [pt] }] });
  assert.deepStrictEqual(errs(result([ser({ x: '2024-01-01', y: 1, ref })])), []);
  assert.deepStrictEqual(errs(result([ser({ x: '2024-01-01', y: 1, ref: [ref, ref] })])), []);
  assert.ok(errs(result([ser({ x: '2024-01-01', y: 1, ref: { resource: 'Observation' } })])).length > 0);
  const tl = ev => ({ id: 'l', title: 'L', kind: 'timeline', lanes: [{ name: 'a', events: [ev] }] });
  assert.deepStrictEqual(errs(result([tl({ date: '2024-01-01', label: 'x', ref })])), []);
  assert.ok(errs(result([tl({ date: '2024-01-01', label: 'x', ref: 7 })])).length > 0);
});

test('V4: detail rows and chart points carry the record ids; a mean day lists all its records; the result validates', async () => {
  const r = await run({ ob4: [ob(9, { d: '2024-01-01', ids: ['o1'] }), ob(7, { d: '2024-01-01', ids: ['o2', 'o3'], n: 2 }), ob(8, { d: '2024-06-01', ids: ['o4'] }), ob(6, { d: '2024-09-01', ids: ['ZZ-AFTER'] })] });
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const detail = r.sections.find(s => s.id === 'detail'), chart = r.sections.find(s => s.kind === 'series');
  assert.strictEqual(detail.rows.length, 2);
  assert.deepStrictEqual(detail.drill, [[1, 2, 3].map(n => ({ resource: 'Observation', id: 'o' + n })), [{ resource: 'Observation', id: 'o4' }]]);
  assert.deepStrictEqual(chart.series[0].points.map(p => p.ref.map(x => x.id)), [['o1', 'o2', 'o3'], ['o4']]);
  assert.ok(!JSON.stringify(r).includes('ZZ-AFTER'), 'a record after the as-of date has no reference');
});

test('V4 without ids (older rows) gives no drill and no ref, and the result is as before', async () => {
  const r = await run({ ob4: [ob(9, { d: '2024-01-01' })] });
  assert.strictEqual(r.sections.find(s => s.id === 'detail').drill, undefined);
  assert.strictEqual(r.sections.find(s => s.kind === 'series').series[0].points[0].ref, undefined);
});

test('the V4 SQL reads the record id from the scoped view only, capped at 50 per group', () => {
  assert.match(D.SQL.ob4, /array_agg\(fhir_resource_id ORDER BY fhir_resource_id\)\)\[1:50\] AS ids FROM ob /);
});

test('splitByCase keeps each row with its own references', async () => {
  const r = await run({ ob4: [ob(9, { d: '2024-01-01', ids: ['a1'] }), ob(8, { d: '2024-02-01', ids: ['b1'], patient_id: 'p2' }), ob(7, { d: '2024-03-01', ids: ['a2'] })] });
  const out = M.splitByCase(r, ['batch:demo/p1', 'batch:demo/p2']);
  const d = k => out.cases[k].sections.find(s => s.id === 'detail');
  assert.deepStrictEqual(d(0).drill.map(l => l.map(x => x.id)), [['a1'], ['a2']]);
  assert.deepStrictEqual(d(1).drill.map(l => l.map(x => x.id)), [['b1']]);
  assert.strictEqual(d(0).rows.length, d(0).drill.length);
});

// ---- IR6b2: dm2-treatment V4 ----
const rxRow = (code, first, last, ids, o = {}) => ({ patient_id: 'p1', code, first, last, n: ids.length, ids, ...o });
const runT = rows => stub(rows).run({ analyticId: 'dm2-treatment', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01' });

test('dm2-treatment V4: drug rows and class lane events carry the prescription ids; the result validates', async () => {
  const code = (D.SQL && T.MEDICATIONS.metformin && [].concat(T.MEDICATIONS.metformin.codes || T.MEDICATIONS.metformin.code)[0]) || null;
  assert.ok(code, 'demo metformin code');
  const r = await runT({ rx4: [rxRow(T.MEDICATIONS.insulin_glargine.code, '2023-06-01', '2023-06-01', ['r3']), rxRow(code, '2023-01-05', '2024-05-01', ['r1', 'r2'])] });
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const detail = r.sections.find(s => s.id === 'detail'), tl = r.sections.find(s => s.kind === 'timeline');
  assert.strictEqual(detail.rows.length, 2, 'two drug starts');
  assert.deepStrictEqual(detail.drill[1], [{ resource: 'MedicationRequest', id: 'r3' }]);
  assert.deepStrictEqual(tl.lanes.map(l => l.events[0].ref.map(x => x.id)), [['r1', 'r2'], ['r3']]);
  assert.deepStrictEqual(detail.drill[0], [{ resource: 'MedicationRequest', id: 'r1' }, { resource: 'MedicationRequest', id: 'r2' }]);
  assert.deepStrictEqual(tl.lanes[0].events[0].ref.map(x => x.id), ['r1', 'r2']);
  assert.strictEqual(detail.rows.length, detail.drill.length);
});

test('dm2-treatment V4 without ids gives no drill and no event ref; the SQL reads ids from the scoped view, capped at 50', async () => {
  const code = [].concat(T.MEDICATIONS.metformin.codes || T.MEDICATIONS.metformin.code)[0];
  const r = await runT({ rx4: [{ patient_id: 'p1', code, first: '2023-01-05', last: '2024-05-01', n: 1 }] });
  assert.strictEqual(r.sections.find(s => s.id === 'detail').drill, undefined);
  assert.strictEqual(r.sections.find(s => s.kind === 'timeline').lanes[0].events[0].ref, undefined);
  assert.match(D.SQL.rx4, /array_agg\(fhir_resource_id ORDER BY prescribed_date, fhir_resource_id\)\)\[1:50\] AS ids FROM rx WHERE/);
});
