'use strict';
// Checks for row IR3a: dm2-hba1c-control draws a V4 line series and a V2 bar distribution beside its tables (docs/REPORT-V2.md);
// the Result validator checks series sections; the template runner keeps the chart paired with its table after the id prefix.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');
const T = require('../terminology');
const R = require('../template-runner');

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
const req = (o = {}) => ({ analyticId: 'dm2-hba1c-control', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const ob = (v, o = {}) => ({ patient_id: 'p1', code: T.LABS.hba1c.code, code_system: T.SYSTEMS.loinc, unit: '%', v, n: 1, ...o });
const chartOf = r => r.sections.find(s => s.kind === 'series');

test('V4: one line per case with dated points, the same numbers as the table, paired with it; the result validates', async () => {
  const rows = { ob4: [ob(9, { d: '2024-01-01' }), ob(8, { d: '2024-06-01' }), ob(7.5, { d: '2024-03-01', patient_id: 'p2' }), ob(5, { d: null }), ob(7, { d: '2024-04-01', unit: 'mmol/mol' })] };
  const r = await stub(rows).run(req({ mode: 'v4', asOf: '2024-07-01' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const c = chartOf(r);
  assert.strictEqual(c.chart, 'line'); assert.strictEqual(c.unit, '%'); assert.strictEqual(c.pairedWith, 'detail');
  assert.deepStrictEqual(c.series, [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }, { x: '2024-06-01', y: 8 }] }, { name: 'p2', points: [{ x: '2024-03-01', y: 7.5 }] }]);
  const table = r.sections.find(s => s.id === 'detail');
  assert.deepStrictEqual(table.rows.map(x => [x[0], x[1], x[2]]), c.series.flatMap(s => s.points.map(p => [s.name, p.x, p.y])));
});

test('V4: no dated result gives no chart; results after the as-of date are not drawn; demo thresholds add no band to the chart', async () => {
  assert.strictEqual(chartOf(await stub({ ob4: [ob(9, { d: null })] }).run(req({ mode: 'v4' }))), undefined);
  const cut = chartOf(await stub({ ob4: [ob(9, { d: '2024-01-01' }), ob(12, { d: '2025-06-01' })] }).run(req({ mode: 'v4', asOf: '2024-07-01' })));
  assert.deepStrictEqual(cut.series[0].points, [{ x: '2024-01-01', y: 9 }]);
  const on = chartOf(await stub({ ob4: [ob(9, { d: '2024-01-01' })] }).run(req({ mode: 'v4', params: { demoThresholds: true } })));
  assert.deepStrictEqual(Object.keys(on.series[0].points[0]).sort(), ['x', 'y']); assert.doesNotMatch(JSON.stringify({ ...on, band: undefined }), /band|target/i, 'no goal or target on the chart'); assert.ok(!on.band || (/range for everyone/.test(on.band.label) && on.band.low === 4 && on.band.high === 5.6), 'C8: only the labelled reference range, not the demo goal');
});

test('V2: bars count records per whole percentage point, empty steps kept, no dates, a note says it judges nothing', async () => {
  const r = await stub({ ob2: [ob(5.2), ob(5.9, { n: 2 }), ob(7.1, { patient_id: 'p2' }), ob(9, { unit: 'mmol/mol' })] }).run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const c = chartOf(r);
  assert.strictEqual(c.chart, 'bar'); assert.strictEqual(c.pairedWith, 'detail');
  assert.deepStrictEqual(c.series[0].points, [{ x: '5 to under 6', y: 3 }, { x: '6 to under 7', y: 0 }, { x: '7 to under 8', y: 1 }]);
  assert.ok(r.notes.some(n => /no time order/.test(n) && /judges nothing/.test(n)));
  assert.doesNotMatch(JSON.stringify(c), /\d{4}-\d{2}-\d{2}/);
});

test('V2: no HbA1c results, or a span over 40 steps, gives no chart; V1 never has one', async () => {
  assert.strictEqual(chartOf(await stub({ ob2: [] }).run(req())), undefined);
  assert.strictEqual(chartOf(await stub({ ob2: [ob(1), ob(100)] }).run(req())), undefined);
  assert.strictEqual(chartOf(await stub({ obv1: [{ patient_id: 'p1', label: 'hba1c 8.2 %', n: 1 }] }).run(req({ mode: 'v1' }))), undefined);
});

const base = over => ({ provider: 'p', runId: 'r', mode: 'v4', scope: { cases: ['c1'], asOf: null }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
  sections: [{ id: 't', title: 'T', kind: 'table', cols: ['A'], rows: [['x']] }, { id: 's', title: 'S', kind: 'series', chart: 'line', unit: '%', pairedWith: 't', series: [{ name: 'a', points: [{ x: '2024-01-01', y: 1 }] }], ...over }] });

test('validator: a good series passes; each bad part is named; old loose series sections still pass', () => {
  assert.ok(E.validateResult(base({})).ok);
  assert.ok(E.validateResult(base({ chart: undefined, unit: undefined, pairedWith: undefined, series: [] })).ok);
  assert.ok(E.validateResult({ ...base({}), sections: [{ id: 's', title: 'S', kind: 'series' }] }).ok);
  for (const [over, re] of [[{ chart: 'pie' }, /chart must be/], [{ unit: '' }, /unit must be/], [{ series: 'x' }, /series must be/], [{ series: [{ name: 'a', points: [{ x: 1, y: 'no' }] }] }, /series must be/],
    [{ series: [{ name: '', points: [] }] }, /series must be/], [{ pairedWith: 'nope' }, /pairedWith must be/], [{ pairedWith: 's' }, /pairedWith must be/]]) {
    const v = E.validateResult(base(over)); assert.ok(!v.ok, JSON.stringify(over)); assert.ok(v.errors.some(e => re.test(e)), v.errors.join('; '));
  }
});

test('template runner: the chart keeps pointing at its table after both ids get the step prefix', async () => {
  const t = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'templates', 'dm2-comprehensive.json'), 'utf8'));
  const readiness = [...new Set(t.steps.map(s => s.analytic))].map(id => ({ id, offered: true, ok: true }));
  const run = async q => q.analyticId === 'dm2-hba1c-control'
    ? { sections: [{ id: 'detail', title: 'D', kind: 'table', cols: ['A'], rows: [] }, { id: 'detail-chart', title: 'C', kind: 'series', chart: 'line', pairedWith: 'detail', series: [] }] } : { sections: [] };
  const res = await R.runTemplateResult(t, { mode: 'v4', ctx: {}, readiness, run, cases: ['c1'] });
  const chart = res.sections.find(s => s.kind === 'series'), table = res.sections.find(s => s.kind === 'table' && /-detail$/.test(s.id));
  assert.ok(chart && table); assert.strictEqual(chart.pairedWith, table.id); assert.ok(E.validateResult(res).ok, E.validateResult(res).errors.join('; '));
});
