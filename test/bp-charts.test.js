'use strict';
// Checks for row IR3b: htn-bp-control draws systolic and diastolic charts apart, each paired with its table (docs/REPORT-V2.md):
// V4 dated lines from the paired days, V2 bars in steps of 10 mmHg with no dates.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');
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
const req = (o = {}) => ({ analyticId: 'htn-bp-control', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const bp = (code, v, d, o = {}) => ({ patient_id: 'p1', code, code_system: T.SYSTEMS.loinc, unit: 'mm[Hg]', v, n: 1, ...(d ? { d } : {}), ...o });
const sbp = (v, d, o) => bp(T.LABS.sbp.code, v, d, o), dbp = (v, d, o) => bp(T.LABS.dbp.code, v, d, o);
const charts = r => r.sections.filter(s => s.kind === 'series');
const byId = (r, id) => r.sections.find(s => s.id === id);

test('V4: systolic and diastolic lines use the paired days only, match the table, and are paired with it', async () => {
  const rows = { bp4: [sbp(150, '2024-01-01'), dbp(95, '2024-01-01'), sbp(138, '2024-03-01'), dbp(84, '2024-03-01'), sbp(170, '2024-06-01'), sbp(99, '2025-01-01'), dbp(60, '2025-01-01'), sbp(120, '2024-02-01', { patient_id: 'p2' }), dbp(70, '2024-02-01', { patient_id: 'p2' })] };
  const r = await stub(rows).run(req({ mode: 'v4', asOf: '2024-07-01' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(charts(r).map(c => [c.id, c.chart, c.unit, c.pairedWith]), [['detail-chart-systolic', 'line', 'mmHg', 'detail'], ['detail-chart-diastolic', 'line', 'mmHg', 'detail']]);
  const [s, d] = charts(r), table = byId(r, 'detail');
  assert.deepStrictEqual(s.series, [{ name: 'p1', points: [{ x: '2024-01-01', y: 150 }, { x: '2024-03-01', y: 138 }] }, { name: 'p2', points: [{ x: '2024-02-01', y: 120 }] }]);
  assert.deepStrictEqual(d.series.map(x => x.points.map(p => p.y)), [[95, 84], [70]]);
  assert.deepStrictEqual(table.rows.map(x => [x[0], x[1], x[2], x[3]]), s.series.flatMap((x, i) => x.points.map((p, j) => [x.name, p.x, p.y, d.series[i].points[j].y])));
});

test('V4: no paired day gives no chart; demo thresholds, goal and stage never reach the charts', async () => {
  assert.deepStrictEqual(charts(await stub({ bp4: [sbp(150, '2024-01-01')] }).run(req({ mode: 'v4' }))), []);
  const on = await stub({ bp4: [sbp(150, '2024-01-01'), dbp(95, '2024-01-01')] }).run(req({ mode: 'v4', params: { demoThresholds: true, bpGoal: '140/90' } }));
  assert.strictEqual(charts(on).length, 2); assert.doesNotMatch(JSON.stringify(charts(on)), /goal|stage|demo|target/i);
  assert.deepStrictEqual(Object.keys(charts(on)[0].series[0].points[0]).sort(), ['x', 'y']);
});

test('V2: bars count records per 10 mmHg for systolic and diastolic apart, empty steps kept, no dates, one note', async () => {
  const rows = { bp2: [sbp(118), sbp(125, null, { n: 2 }), sbp(151, null, { patient_id: 'p2' }), dbp(72), dbp(78), sbp(130, null, { unit: 'kPa' })] };
  const r = await stub(rows).run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const [s, d] = charts(r);
  assert.deepStrictEqual([s.id, s.chart, s.pairedWith, d.id], ['detail-chart-systolic', 'bar', 'detail', 'detail-chart-diastolic']);
  assert.deepStrictEqual(s.series[0].points.map(p => [p.x, p.y]), [['110 to under 120', 1], ['120 to under 130', 2], ['130 to under 140', 0], ['140 to under 150', 0], ['150 to under 160', 1]]);
  assert.deepStrictEqual(d.series[0].points.map(p => [p.x, p.y]), [['70 to under 80', 2]]);
  assert.strictEqual(r.notes.filter(n => /steps of 10 mmHg/.test(n)).length, 1); assert.doesNotMatch(JSON.stringify(charts(r)), /\d{4}-\d{2}-\d{2}/);
});

test('V2: only one kind present gives one chart; none gives none; V1 never has a chart; a wide span gives no chart', async () => {
  assert.deepStrictEqual(charts(await stub({ bp2: [sbp(130)] }).run(req())).map(c => c.id), ['detail-chart-systolic']);
  assert.deepStrictEqual(charts(await stub({ bp2: [] }).run(req())), []);
  assert.deepStrictEqual(charts(await stub({ bp2: [sbp(10), sbp(900)] }).run(req())), []);
  assert.deepStrictEqual(charts(await stub({ obv1: [{ patient_id: 'p1', label: 'bp 150/90', n: 1 }] }).run(req({ mode: 'v1' }))), []);
});
