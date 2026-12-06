'use strict';
// Checks for row IR3c: dm2-htn-bundle (V4) draws one line chart per measure (eGFR, UACR, potassium, BMI, body weight) from dated results,
// each in its own unit and paired with a table of the same values (docs/REPORT-V2.md). V1 and V2 draw nothing.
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
const req = (o = {}) => ({ analyticId: 'dm2-htn-bundle', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', asOf: '2024-07-01', ...o });
const K = { code: '2823-3', unit: 'mmol/L' }, UA = { code: '9318-7', unit: 'mg/g' };
const lab = (l, v, d, o = {}) => ({ patient_id: 'p1', code: l.code, unit: l.unit, d, v, n: 1, ...o });
const charts = r => r.sections.filter(s => s.kind === 'series');

const ROWS = { bu4: [lab(T.LABS.egfr, 60, '2024-01-01'), lab(T.LABS.egfr, 52, '2024-05-01'), lab(T.LABS.egfr, 40, '2025-01-01'), lab(UA, 90, '2024-02-01'), lab(K, 4.1, '2024-03-01'), lab(K, 4.5, '2024-03-01'),
  lab(T.LABS.bmi, 31, '2024-04-01'), lab(T.LABS.weight, 90, '2024-04-01'), lab(T.LABS.weight, 88, '2024-06-01', { patient_id: 'p2' }), lab(T.LABS.egfr, 70, null), lab(T.LABS.bmi, 22, '2024-04-02', { unit: 'lb' })] };

test('V4: one chart per measure that has points, each with its own unit, paired with the dated-values table; the result validates', async () => {
  const r = await stub(ROWS).run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(charts(r).map(c => [c.id, c.unit, c.chart, c.pairedWith]), [
    ['trend-chart-egfr', T.LABS.egfr.unit, 'line', 'trend'], ['trend-chart-uacr', 'mg/g', 'line', 'trend'], ['trend-chart-potassium', 'mmol/L', 'line', 'trend'],
    ['trend-chart-bmi', T.LABS.bmi.unit, 'line', 'trend'], ['trend-chart-weight', T.LABS.weight.unit, 'line', 'trend']]);
  assert.strictEqual(new Set(charts(r).map(c => c.unit)).size, charts(r).length, 'no two charts share a unit, so none mixes units');
});

test('V4: points are dated days up to the as-of date (a day with several values is their mean); the table lists the same numbers', async () => {
  const r = await stub(ROWS).run(req());
  const by = id => charts(r).find(c => c.id === id);
  assert.deepStrictEqual(by('trend-chart-egfr').series, [{ name: 'p1', points: [{ x: '2024-01-01', y: 60 }, { x: '2024-05-01', y: 52 }] }]);
  assert.deepStrictEqual(by('trend-chart-potassium').series[0].points, [{ x: '2024-03-01', y: 4.3 }]);
  assert.deepStrictEqual(by('trend-chart-weight').series.map(s => [s.name, s.points.length]), [['p1', 1], ['p2', 1]]);
  const table = r.sections.find(s => s.id === 'trend');
  assert.deepStrictEqual(table.cols, ['Case', 'Measure', 'Day', 'Value', 'Unit']);
  const drawn = charts(r).flatMap(c => c.series.flatMap(s => s.points.map(p => `${s.name}|${p.x}|${p.y}`))).sort();
  assert.deepStrictEqual(table.rows.map(x => `${x[0]}|${x[2]}|${x[3]}`).sort(), drawn);
});

test('V4: results after the as-of date, without a date or in another unit are counted in a note, never drawn', async () => {
  const r = await stub(ROWS).run(req());
  assert.ok(r.notes.some(n => /own unit/.test(n) && /3 result\(s\) after the as-of date, without a usable date or in another unit are not drawn/.test(n)), r.notes.join(' | '));
  assert.doesNotMatch(JSON.stringify(charts(r)), /2025-01-01|"y":70|"y":22/);
});

test('V4: nothing dated gives no table and no chart; demo thresholds add nothing to the charts; the overview is unchanged', async () => {
  const none = await stub({ bu4: [lab(UA, 90, null)] }).run(req());
  assert.deepStrictEqual(charts(none), []); assert.ok(!none.sections.some(s => s.id === 'trend'));
  const on = await stub(ROWS).run(req({ params: { demoThresholds: true } })), off = await stub(ROWS).run(req());
  assert.deepStrictEqual(charts(on), charts(off)); assert.doesNotMatch(JSON.stringify(charts(on).map(c => ({ ...c, band: undefined }))), /goal|target|demo|stage|CKD/i, 'no goal or threshold on a chart');
  assert.ok(charts(on).every(c => !c.band || /range for everyone/.test(c.band.label)), 'C8: a band is only the reference range for everyone (labelled), never a goal');
  assert.strictEqual(off.sections[0].id, 'overview');
});

test('V1 and V2 draw no chart', async () => {
  assert.deepStrictEqual(charts(await stub({}).run(req({ mode: 'v1' }))), []);
  assert.deepStrictEqual(charts(await stub({ dx2: [], eg2: [{ patient_id: 'p1', v: 40 }] }).run(req({ mode: 'v2', asOf: undefined }))), []);
});
