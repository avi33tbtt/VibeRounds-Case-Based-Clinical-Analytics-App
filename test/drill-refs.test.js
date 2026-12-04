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

// ---- IR6b3: dm2-screening V4 ----
const scr = (code, last, ids, o = {}) => ({ patient_id: 'p1', code, n: (ids || []).length || 1, last, n_undated: 0, ...(ids ? { ids } : {}), ...o });
const runS = rows => stub(rows).run({ analyticId: 'dm2-screening', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01' });

test('dm2-screening V4: item rows and last-recorded events carry the lab and procedure ids; the result validates', async () => {
  const r = await runS({ sob4: [scr('9318-7', '2024-03-01', ['u1', 'u2']), scr('other', '2024-01-01', ['x1'])], spr4: [scr('274795007', '2024-02-01', ['pr1'])] });
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const detail = r.sections.find(s => s.id === 'detail'), tl = r.sections.find(s => s.kind === 'timeline');
  assert.strictEqual(detail.rows.length, detail.drill.length);
  const at = item => detail.drill[detail.rows.findIndex(x => x[0] === 'p1' && x[1] === item)];
  assert.deepStrictEqual(at('UACR'), [{ resource: 'Observation', id: 'u1' }, { resource: 'Observation', id: 'u2' }]);
  assert.deepStrictEqual(at('Retinal exam'), [{ resource: 'Procedure', id: 'pr1' }]);
  assert.deepStrictEqual(at('eGFR'), []);
  assert.ok(!JSON.stringify(r).includes('"x1"'), 'a record of another code is not referenced');
  assert.deepStrictEqual(tl.lanes.map(l => [l.name, l.events[0].ref.map(x => x.id)]), [['UACR', ['u1', 'u2']], ['Retinal exam', ['pr1']]]);
});

test('dm2-screening V4 without ids, and V2, give no drill and no ref; the SQL reads ids from the scoped views, dated and cut at as-of', async () => {
  let r = await runS({ sob4: [scr('9318-7', '2024-03-01', null)], spr4: [scr('274795007', '2024-02-01', null)] });
  assert.strictEqual(r.sections.find(s => s.id === 'detail').drill, undefined);
  assert.strictEqual(r.sections.find(s => s.kind === 'timeline').lanes[0].events[0].ref, undefined);
  r = await stub({ sob2: [{ patient_id: 'p1', code: '9318-7', n: 1 }] }).run({ analyticId: 'dm2-screening', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2' });
  assert.strictEqual(r.sections.find(s => s.id === 'detail').drill, undefined);
  for (const k of ['sob4', 'spr4']) assert.match(D.SQL[k], /array_agg\(fhir_resource_id ORDER BY \w+, fhir_resource_id\) FILTER \(WHERE \w+ IS NOT NULL AND \(\$2::date IS NULL OR \w+::date <= \$2::date\)\)\)\[1:50\] AS ids FROM/);
});

// ---- IR6b4: dm2-safety V4 ----
const runSafe = (rows, params) => stub(rows).run({ analyticId: 'dm2-safety', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01', params });
const SAFE = () => ({
  rx4: [rxRow(T.MEDICATIONS.metformin.code, '2023-01-01', '2024-06-20', ['m1', 'm2']), rxRow(T.MEDICATIONS.insulin_glargine.code, '2024-01-01', '2024-06-25', ['i1'])],
  egd4: [{ patient_id: 'p1', v: 55, d: '2024-05-01', id: 'e1' }],
  ob4: [ob(7, { d: '2024-06-01', ids: ['h1'] }), ob(9, { d: '2023-01-01', ids: ['hold'] })],
  pt4: [{ patient_id: 'p1', birth: '1940-01-01' }]
});

test('dm2-safety V4: drug rows carry prescription ids; each check names the records it read; the result validates', async () => {
  const r = await runSafe(SAFE(), { demoThresholds: true });
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const detail = r.sections.find(s => s.id === 'detail'), checks = r.sections.find(s => s.id === 'checks');
  assert.strictEqual(detail.rows.length, detail.drill.length);
  const dr = cls => detail.drill[detail.rows.findIndex(x => x[0] === 'p1' && x[1] === cls)].map(x => x.id);
  assert.deepStrictEqual(dr('metformin'), ['m1', 'm2']); assert.deepStrictEqual(dr('insulin'), ['i1']);
  assert.strictEqual(checks.rows.length, checks.drill.length);
  const ck = name => checks.drill[checks.rows.findIndex(x => x[0] === 'p1' && x[1] === name)].map(x => x.id);
  assert.deepStrictEqual(ck('Metformin and eGFR'), ['m1', 'm2', 'e1']);
  assert.deepStrictEqual(ck('Hypoglycaemia risk'), ['i1', 'h1']);
  assert.deepStrictEqual(ck('Sulfonylurea with CKD'), [], 'no sulfonylurea recorded, so no record was read');
});

test('dm2-safety V4 with thresholds off has drill on the drug rows only; without ids there is none; eGFR query reads the id from the scoped view', async () => {
  const off = await runSafe(SAFE());
  assert.ok(off.sections.find(s => s.id === 'detail').drill && !off.sections.some(s => s.id === 'checks'));
  const bare = await runSafe({ rx4: [{ patient_id: 'p1', code: T.MEDICATIONS.metformin.code, first: '2023-01-01', last: '2024-06-20', n: 1 }] });
  assert.strictEqual(bare.sections.find(s => s.id === 'detail').drill, undefined);
  assert.match(D.SQL.egd4, /AS d, fhir_resource_id AS id FROM ob /);
});

test('dm2-safety V4: a check that stopped before reading a record names none (old drug records only)', async () => {
  const rows = { ...SAFE(), rx4: [rxRow(T.MEDICATIONS.metformin.code, '2021-01-01', '2021-02-01', ['old1'])] };
  const r = await runSafe(rows, { demoThresholds: true });
  const checks = r.sections.find(s => s.id === 'checks');
  assert.ok(checks.rows.length >= 3);
  assert.ok(checks.rows.some(x => /not recorded recently/.test(x[3])), 'metformin not recent');
  assert.ok(checks.drill ? checks.drill.every(l => l.length === 0) : true, 'no check reads a record');
  assert.deepStrictEqual(r.sections.find(s => s.id === 'detail').drill[0].map(x => x.id), ['old1'], 'the drug row still names its own record');
});

// Row IR6b5: dm2-complications V4 carries source references on the overview row, the detail rows and the timeline events.
const runCompl = (rows, params) => stub(rows).run({ analyticId: 'dm2-complications', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01', params });
const dxRow = (code, first, ids, o = {}) => ({ patient_id: 'p1', code, code_system: D.ICD10, first, last: first, n_undated: 0, n: ids.length, ids, ...o });
const COMPL = () => ({
  dxd4: [dxRow('E11.3', '2019-03-01', ['d1', 'd2']), dxRow('I25.10', '2021-06-01', ['d3']), dxRow('N18.3', null, ['dU'], { n_undated: 1 })],
  rx4: [rxRow(T.MEDICATIONS.atorvastatin.code, '2022-01-01', '2024-06-01', ['s1', 's2'])],
  egd4: [{ patient_id: 'p1', v: 55, d: '2024-05-01', id: 'e1' }],
  uc4: [{ patient_id: 'p1', v: 40, d: '2024-04-01', id: 'u1' }]
});

test('dm2-complications V4: overview names the latest eGFR and UACR records; detail rows and events name their own; the result validates', async () => {
  const r = await runCompl(COMPL());
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const ov = r.sections.find(s => s.id === 'overview'), detail = r.sections.find(s => s.id === 'detail'), tl = r.sections.find(s => s.kind === 'timeline');
  assert.strictEqual(ov.rows.length, ov.drill.length);
  assert.deepStrictEqual(ov.drill[ov.rows.findIndex(x => x[0] === 'p1')], [{ resource: 'Observation', id: 'e1' }, { resource: 'Observation', id: 'u1' }]);
  assert.strictEqual(detail.rows.length, detail.drill.length);
  const dr = name => detail.drill[detail.rows.findIndex(x => x[0] === 'p1' && x[2] === name)];
  assert.deepStrictEqual(dr('retinopathy'), [{ resource: 'Condition', id: 'd1' }, { resource: 'Condition', id: 'd2' }]);
  assert.deepStrictEqual(dr('CAD').map(x => x.id), ['d3']);
  assert.deepStrictEqual(dr('CKD').map(x => x.id), ['dU'], 'an undated complication still names its record');
  assert.deepStrictEqual(dr('statin'), [{ resource: 'MedicationRequest', id: 's1' }, { resource: 'MedicationRequest', id: 's2' }]);
  const ev = n => tl.lanes.find(l => l.name === n).events[0].ref.map(x => x.id);
  assert.deepStrictEqual(ev('retinopathy'), ['d1', 'd2']); assert.deepStrictEqual(ev('CAD'), ['d3']);
  assert.ok(!tl.lanes.some(l => l.name === 'CKD'), 'the undated complication is not drawn');
});

test('dm2-complications V4: no ids gives no drill and no event ref; V2 gives none; the SQL reads ids from the scoped views', async () => {
  const bare = COMPL(); for (const k of ['dxd4', 'rx4']) bare[k] = bare[k].map(({ ids, ...x }) => x); bare.egd4 = [{ patient_id: 'p1', v: 55, d: '2024-05-01' }]; bare.uc4 = [{ patient_id: 'p1', v: 40, d: '2024-04-01' }];
  const r = await runCompl(bare);
  assert.ok(r.sections.every(s => s.drill === undefined), 'no drill');
  assert.ok(r.sections.filter(s => s.kind === 'timeline').every(t => t.lanes.every(l => l.events.every(e => e.ref === undefined))));
  const v2 = await stub(COMPL()).run({ analyticId: 'dm2-complications', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2' });
  assert.ok(v2.sections.every(s => s.drill === undefined), 'V2 has no dates and no refs');
  assert.match(D.SQL.dxd4, /\(array_agg\(fhir_resource_id ORDER BY onset_date, fhir_resource_id\)\)\[1:50\] AS ids FROM dx /);
  assert.match(D.SQL.uc4, /AS d, fhir_resource_id AS id FROM ob /);
});

test('dm2-complications V4 with demo thresholds on: the overview row also names the BMI and LDL records it shows', async () => {
  const rows = { ...COMPL(), bm4: [{ patient_id: 'p1', v: 31, d: '2024-03-01', id: 'b1' }], ld4: [{ patient_id: 'p1', v: 90, d: '2024-02-01', id: 'l1' }], pt4: [{ patient_id: 'p1', birth: '1960-01-01' }] };
  const r = await runCompl(rows, { demoThresholds: true });
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const ov = r.sections.find(s => s.id === 'overview');
  assert.deepStrictEqual(ov.drill[ov.rows.findIndex(x => x[0] === 'p1')].map(x => x.id), ['e1', 'u1', 'b1', 'l1']);
  const off = await runCompl(rows);
  assert.deepStrictEqual(off.sections.find(s => s.id === 'overview').drill[0].map(x => x.id), ['e1', 'u1'], 'with thresholds off BMI and LDL are not read');
});

// Row IR6b6: htn-bp-control V4 carries source references: a day's pair names both records.
const bpRow = (code, v, d, ids, o = {}) => ({ patient_id: 'p1', code, code_system: T.SYSTEMS.loinc, unit: 'mm[Hg]', v, n: ids ? ids.length : 1, d, ...(ids ? { ids } : {}), ...o });
const SB = T.LABS.systolic ? T.LABS.systolic.code : '8480-6', DB = T.LABS.diastolic ? T.LABS.diastolic.code : '8462-4';
const runBp = (rows, params) => stub(rows).run({ analyticId: 'htn-bp-control', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01', params });
const BPR = () => ({ bp4: [bpRow(SB, 150, '2024-01-01', ['s1']), bpRow(DB, 95, '2024-01-01', ['d1']), bpRow(SB, 138, '2024-03-01', ['s2', 's3']), bpRow(DB, 84, '2024-03-01', ['d2']), bpRow(SB, 170, '2024-06-01', ['sLone']), bpRow(SB, 99, '2025-01-01', ['sAfter']), bpRow(DB, 60, '2025-01-01', ['dAfter'])] });

test('htn-bp-control V4: each day pair names both records on its row and on the point of both charts; the latest pair is on the overview row', async () => {
  const r = await runBp(BPR());
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const detail = r.sections.find(s => s.id === 'detail'), ov = r.sections.find(s => s.id === 'overview');
  assert.strictEqual(detail.rows.length, 2); assert.strictEqual(detail.rows.length, detail.drill.length);
  assert.deepStrictEqual(detail.drill.map(l => l.map(x => x.id)), [['s1', 'd1'], ['s2', 's3', 'd2']]);
  assert.ok(detail.drill.every(l => l.every(x => x.resource === 'Observation')));
  for (const kind of ['systolic', 'diastolic']) {
    const ch = r.sections.find(s => s.id === `detail-chart-${kind}`);
    assert.deepStrictEqual(ch.series[0].points.map(p => p.ref.map(x => x.id)), [['s1', 'd1'], ['s2', 's3', 'd2']], kind);
  }
  assert.deepStrictEqual(ov.drill[ov.rows.findIndex(x => x[0] === 'p1')].map(x => x.id), ['s2', 's3', 'd2']);
  const all = JSON.stringify(r); assert.ok(!all.includes('sLone') && !all.includes('sAfter') && !all.includes('dAfter'), 'a lone or later record is not referenced');
});

test('htn-bp-control V4 without ids gives no drill and no ref; thresholds do not change the refs; the SQL reads ids from the scoped view', async () => {
  const bare = { bp4: BPR().bp4.map(({ ids, ...x }) => x) };
  const r = await runBp(bare);
  assert.ok(r.sections.every(s => s.drill === undefined));
  assert.ok(r.sections.filter(s => s.kind === 'series').every(s => s.series.every(l => l.points.every(p => p.ref === undefined))));
  const on = await runBp(BPR(), { demoThresholds: true });
  assert.deepStrictEqual(on.sections.find(s => s.id === 'detail').drill.map(l => l.length), [2, 3]);
  assert.match(D.SQL.bp4, /\(array_agg\(fhir_resource_id ORDER BY fhir_resource_id\)\)\[1:50\] AS ids FROM ob /);
});

// Row IR6b7: htn-treatment V4 carries prescription references on its drug rows and class lane events.
const runH = (rows, params) => stub(rows).run({ analyticId: 'htn-treatment', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01', params });
const HX = () => ({ rx4: [rxRow(T.MEDICATIONS.amlodipine.code, '2023-06-01', '2024-05-01', ['a1', 'a2']), rxRow(T.MEDICATIONS.lisinopril.code, '2023-01-05', '2024-06-01', ['l1']), rxRow(T.MEDICATIONS.atorvastatin.code, '2023-01-01', '2024-01-01', ['notHtn'])] });

test('htn-treatment V4: drug rows and class lane events carry the prescription ids; a non-antihypertensive is not referenced; validates', async () => {
  const r = await runH(HX());
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const detail = r.sections.find(s => s.id === 'detail'), tl = r.sections.find(s => s.kind === 'timeline');
  assert.strictEqual(detail.rows.length, 2); assert.strictEqual(detail.rows.length, detail.drill.length);
  assert.deepStrictEqual(detail.drill.map(l => l.map(x => x.id)), [['l1'], ['a1', 'a2']], 'rows are in first-record order');
  assert.ok(detail.drill.every(l => l.every(x => x.resource === 'MedicationRequest')));
  assert.deepStrictEqual(tl.lanes.map(l => l.events[0].ref.map(x => x.id)), [['l1'], ['a1', 'a2']]);
  assert.ok(!JSON.stringify(r).includes('notHtn'));
});

test('htn-treatment V4 without ids gives no drill and no event ref; thresholds on keep the refs; V2 has none', async () => {
  const bare = { rx4: HX().rx4.map(({ ids, ...x }) => x) };
  const r = await runH(bare);
  assert.strictEqual(r.sections.find(s => s.id === 'detail').drill, undefined);
  assert.ok(r.sections.filter(s => s.kind === 'timeline').every(t => t.lanes.every(l => l.events.every(e => e.ref === undefined))));
  const on = await runH(HX(), { demoThresholds: true });
  assert.deepStrictEqual(E.validateResult(on).errors, []);
  assert.deepStrictEqual(on.sections.find(s => s.id === 'detail').drill.map(l => l.length), [1, 2]);
  const v2 = await stub(HX()).run({ analyticId: 'htn-treatment', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2' });
  assert.ok(v2.sections.every(s => s.drill === undefined));
});

// Row IR6b8: htn-safety V4 carries references on its drug rows and on each check (the records that check read).
const runHs = (rows, params) => stub(rows).run({ analyticId: 'htn-safety', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2023-06-01', params });
const lab = (code, unit, v, d, ids) => ({ patient_id: 'p1', code, unit, d, v, n: ids ? ids.length : 1, ...(ids ? { ids } : {}) });
const HS = () => ({
  rx4: [rxRow(T.MEDICATIONS.lisinopril.code, '2023-01-01', '2023-05-01', ['l1', 'l2']), rxRow('310798', '2023-01-10', '2023-05-01', ['t1']), rxRow('866427', '2023-02-01', '2023-05-01', ['b1']), rxRow(T.MEDICATIONS.atorvastatin.code, '2023-01-01', '2023-05-01', ['notHs'])],
  hl4: [lab(T.LABS.egfr.code, T.LABS.egfr.unit, 80, '2022-12-01', ['gBase']), lab(T.LABS.egfr.code, T.LABS.egfr.unit, 75, '2023-02-01', ['gAfter']),
    lab('2823-3', 'mmol/L', 4.5, '2023-02-01', ['k1', 'k2']), lab('2823-3', 'mmol/L', 4.8, '2023-05-20', ['kLate']), lab('2951-2', 'mmol/L', 138, '2023-03-01', ['na1']), lab('2951-2', 'mmol/L', 140, '2023-09-01', ['naAfter'])],
  obc4: [{ patient_id: 'p1', n: 6 }]
});

test('htn-safety V4: drug rows carry prescription ids; each check names the records it read; the result validates', async () => {
  const r = await runHs(HS(), { demoThresholds: true });
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const detail = r.sections.find(s => s.id === 'detail'), checks = r.sections.find(s => s.id === 'checks');
  assert.strictEqual(detail.rows.length, detail.drill.length);
  const dr = cls => detail.drill[detail.rows.findIndex(x => x[0] === 'p1' && x[1] === cls)].map(x => x.id);
  assert.deepStrictEqual(dr('ACE inhibitor'), ['l1', 'l2']); assert.deepStrictEqual(dr('beta blocker'), ['b1']);
  assert.ok(!JSON.stringify(r).includes('notHs'));
  assert.strictEqual(checks.rows.length, checks.drill.length);
  const ck = name => checks.drill[checks.rows.findIndex(x => x[0] === 'p1' && x[1] === name)].map(x => x.id);
  assert.deepStrictEqual(ck('Potassium after ACEi / ARB start'), ['l1', 'l2', 'k1', 'k2'], 'only the potassium inside the monitoring window');
  assert.deepStrictEqual(ck('Creatinine or eGFR after start'), ['l1', 'l2', 'gAfter']);
  assert.deepStrictEqual(ck('Hyperkalaemia after start'), ['l1', 'l2', 'k1', 'k2', 'kLate']);
  assert.deepStrictEqual(ck('eGFR fall after start'), ['l1', 'l2', 'gBase', 'gAfter']);
  assert.deepStrictEqual(ck('Thiazide with low sodium'), ['t1', 'na1'], 'the latest sodium up to the as-of date');
  assert.deepStrictEqual(ck('Beta blocker with asthma / COPD'), ['b1']);
  assert.ok(!JSON.stringify(r).includes('naAfter'), 'a result after the as-of date is not referenced');
});

test('htn-safety V4: a check that stopped before reading names none; thresholds off give drill on drug rows only; no ids gives none', async () => {
  const noRaas = { ...HS(), rx4: [rxRow('310798', '2023-01-10', '2023-05-01', ['t1'])] };
  const r = await runHs(noRaas, { demoThresholds: true });
  const checks = r.sections.find(s => s.id === 'checks');
  const ck = name => checks.drill[checks.rows.findIndex(x => x[0] === 'p1' && x[1] === name)];
  assert.deepStrictEqual(ck('Potassium after ACEi / ARB start'), []); assert.deepStrictEqual(ck('eGFR fall after start'), []);
  assert.deepStrictEqual(ck('Beta blocker with asthma / COPD'), [], 'beta blocker not recorded');
  assert.deepStrictEqual(ck('Thiazide with low sodium').map(x => x.id), ['t1', 'na1']);
  const off = await runHs(HS());
  assert.ok(off.sections.find(s => s.id === 'detail').drill.length > 0); assert.ok(!off.sections.some(s => s.id === 'checks'));
  const bare = { ...HS(), rx4: HS().rx4.map(({ ids, ...x }) => x), hl4: HS().hl4.map(({ ids, ...x }) => x) };
  const b = await runHs(bare, { demoThresholds: true });
  assert.ok(b.sections.every(s => s.drill === undefined));
  assert.match(D.SQL.hl4, /\(array_agg\(fhir_resource_id ORDER BY fhir_resource_id\)\)\[1:50\] AS ids FROM ob /);
});

test('htn-safety V4: a drug class recorded only long ago is listed on its drug row but no check read it', async () => {
  const rows = { ...HS(), rx4: [...HS().rx4.filter(x => x.code !== '866427'), rxRow('866427', '2020-01-01', '2021-01-01', ['bOld'])] };
  const r = await runHs(rows, { demoThresholds: true });
  const checks = r.sections.find(s => s.id === 'checks'), detail = r.sections.find(s => s.id === 'detail');
  assert.deepStrictEqual(checks.drill[checks.rows.findIndex(x => x[1] === 'Beta blocker with asthma / COPD')], []);
  assert.deepStrictEqual(detail.drill[detail.rows.findIndex(x => x[1] === 'beta blocker')].map(x => x.id), ['bOld']);
});

const runRf = (rows, params) => stub(rows).run({ analyticId: 'htn-risk-followup', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2023-06-01', params });
const one = (id, v = 50) => [{ patient_id: 'p1', v, d: '2023-01-01', id }];
const dxd = (code, ids) => ({ patient_id: 'p1', code, code_system: D.ICD10, n: ids.length, ids });
const RF = () => ({ dxd4: [dxd('I51.7', ['lvh1']), dxd('J45.909', ['notTarget'])], egd4: one('eg1'), uc4: one('ua1'), ld4: one('ld1'), bm4: one('bm1'),
  bp4: [{ patient_id: 'p1', code: '8480-6', code_system: T.SYSTEMS.loinc, unit: 'mm[Hg]', d: '2023-05-01', v: 150, n: 1, ids: ['s1'] }, { patient_id: 'p1', code: '8462-4', code_system: T.SYSTEMS.loinc, unit: 'mm[Hg]', d: '2023-05-01', v: 95, n: 1, ids: ['d1'] }],
  sm4: [{ patient_id: 'p1', n: 1, d: '2023-01-01', ids: ['sm1'] }], en4: [{ patient_id: 'p1', d: '2023-05-01', bp: true, id: 'en1' }] });
const want = ['Observation:eg1', 'Observation:ua1', 'Observation:ld1', 'Observation:bm1', 'Observation:s1', 'Observation:d1', 'Encounter:en1', 'Condition:lvh1', 'Observation:sm1'];

test('htn-risk-followup V4: each row carries the ids of the records it shows; the result validates', async () => {
  const r = await runRf(RF());
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const s = r.sections[0];
  assert.strictEqual(s.drill.length, s.rows.length);
  assert.deepStrictEqual(s.drill[0].map(x => `${x.resource}:${x.id}`), want);
  assert.deepStrictEqual(s.drill[1], []);
});

test('htn-risk-followup V4: a row is capped at 50 references with a note; no ids gives no drill', async () => {
  const r = await runRf({ ...RF(), sm4: [{ patient_id: 'p1', n: 60, d: '2023-01-01', ids: Array.from({ length: 60 }, (_, i) => 'sm' + i) }] });
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  assert.strictEqual(r.sections[0].drill[0].length, 50);
  assert.ok(r.notes.some(n => /limited to 50 per row; 1 row/.test(n)));
  const bare = await runRf({ dxd4: [{ ...dxd('I51.7', []), ids: undefined, n: 1 }] });
  assert.strictEqual(bare.sections[0].drill, undefined);
});

test('htn-risk-followup SQL reads record ids from the scoped views, and no smoking record after the as-of date', () => {
  assert.match(D.SQL.sm4, /FILTER \(WHERE effective_date IS NULL OR \$2::date IS NULL OR effective_date::date <= \$2::date\)\)\[1:50\] AS ids FROM ob /);
  assert.match(D.SQL.en4, /e\.fhir_resource_id AS id, .* FROM en e /);
});

const runBu = bu4 => stub({ bu4 }).run({ analyticId: 'dm2-htn-bundle', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01' });
const bu = (d, v, ids) => ({ patient_id: 'p1', code: '2823-3', unit: 'mmol/L', d, v, n: 1, ...(ids ? { ids } : {}) });

test('dm2-htn-bundle V4: trend rows and chart points carry the record ids; a mean day lists all; none after the as-of date', async () => {
  const r = await runBu([bu('2024-01-01', 4.1, ['k1']), bu('2024-01-01', 4.5, ['k2']), bu('2024-03-01', 4.2, ['k3']), bu('2024-09-01', 5, ['ZZ-AFTER'])]);
  assert.deepStrictEqual(E.validateResult(r).errors, []);
  const t = r.sections.find(s => s.id === 'trend'), c = r.sections.find(s => s.id === 'trend-chart-potassium');
  assert.deepStrictEqual(t.drill.map(l => l.map(x => x.id)), [['k1', 'k2'], ['k3']]);
  assert.deepStrictEqual(c.series[0].points.map(p => p.ref.map(x => x.id)), [['k1', 'k2'], ['k3']]);
  assert.ok(!JSON.stringify(r).includes('ZZ-AFTER'));
});

test('dm2-htn-bundle V4 without ids gives no drill and no ref; the SQL reads capped ids from the scoped view', async () => {
  const r = await runBu([bu('2024-01-01', 4.1)]);
  assert.strictEqual(r.sections.find(s => s.id === 'trend').drill, undefined);
  assert.strictEqual(r.sections.find(s => s.id === 'trend-chart-potassium').series[0].points[0].ref, undefined);
  assert.match(D.SQL.bu4, /\(array_agg\(fhir_resource_id ORDER BY fhir_resource_id\)\)\[1:50\] AS ids FROM ob /);
});
