'use strict';
// Checks for row IR4a: report-charts.js draws `series` sections as inline SVG in the exported HTML; escaped, no script, text alternative.
const test = require('node:test');
const assert = require('node:assert');
const { seriesHtml } = require('../report-charts');
const R = require('../report');

const line = (o = {}) => ({ id: 'detail-chart', title: 'HbA1c by day (chart)', kind: 'series', chart: 'line', unit: '%', xLabel: 'Day', yLabel: 'HbA1c (%)', pairedWith: 'detail',
  series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }, { x: '2024-06-01', y: 8 }] }, { name: 'p2', points: [{ x: '2024-03-01', y: 7.5 }] }], ...o });
const bar = (o = {}) => ({ id: 'detail-chart', title: 'HbA1c values (chart)', kind: 'series', chart: 'bar', unit: '%', series: [{ name: 'Records', points: [{ x: 6, y: 2 }, { x: 7, y: 5 }, { x: 8, y: 1 }] }], ...o });
const count = (h, re) => (h.match(re) || []).length;

test('line: one polyline per series, one circle per point, an accessible label, a values list, no script', () => {
  const h = seriesHtml(line());
  assert.strictEqual(count(h, /<polyline/g), 2); assert.strictEqual(count(h, /<circle/g), 3);
  assert.match(h, /role="img"/); assert.match(h, /aria-label="Line chart: HbA1c by day \(chart\) \(%\)\. 2 series, 3 point\(s\)\./);
  assert.match(h, /<details><summary>Values as text<\/summary>/); assert.match(h, /p1: 2024-01-01 = 9/); assert.match(h, /p2: 2024-03-01 = 7\.5/);
  assert.ok(!/<script|onload|onclick|href=|<image|<foreignObject/i.test(h));
  assert.match(h, /same numbers are in the table/);
});

test('line: the same date axis ends are drawn as dates; the same input gives the same output', () => {
  const h = seriesHtml(line()); assert.match(h, />2024-01-01<\/text>/); assert.match(h, />2024-06-01<\/text>/);
  assert.strictEqual(seriesHtml(line()), h);
});

test('text is escaped: title, series names, labels and values', () => {
  const h = seriesHtml(line({ title: '<img src=x onerror=1>', xLabel: '"><script>x</script>', series: [{ name: '<b>&', points: [{ x: '2024-01-01', y: 1 }] }] }));
  assert.ok(!/<img|<script|<b>/.test(h)); assert.match(h, /&lt;img src=x onerror=1&gt;/); assert.match(h, /&lt;b&gt;&amp;/);
});

test('points without a number y or a real date are counted, not drawn; nothing drawable gives null', () => {
  const h = seriesHtml(line({ series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }, { x: '2024-02-30', y: 8 }, { x: '2024-03-01', y: 'x' }, { x: '2024-04-01', y: null }, null] }] }));
  assert.strictEqual(count(h, /<circle/g), 1); assert.match(h, /4 point\(s\) without a usable value or date were not drawn/);
  assert.strictEqual(seriesHtml(line({ series: [{ name: 'a', points: [{ x: 'bad', y: 1 }] }] })), null);
  assert.strictEqual(seriesHtml(line({ series: [] })), null); assert.strictEqual(seriesHtml({ kind: 'table' }), null); assert.strictEqual(seriesHtml(null), null);
});

test('limits: 6 series and 2000 points per series; a long list of values is not written out', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ name: 's' + i, points: [{ x: '2024-01-01', y: i }] }));
  const h = seriesHtml(line({ series: many })); assert.strictEqual(count(h, /<polyline/g), 6); assert.match(h, /Only the first 6 series/);
  const pts = Array.from({ length: 2100 }, (_, i) => ({ x: i, y: i % 7 }));
  const g = seriesHtml(line({ series: [{ name: 'n', points: pts }] })); assert.strictEqual(count(g, /<circle/g), 2000);
  assert.match(g, /too many to list here/); assert.ok(!/<li>n: 5 = 5/.test(g));
});

test('bar: one rect per point, no trend claim; a flat line still draws', () => {
  const h = seriesHtml(bar()); assert.strictEqual(count(h, /<rect/g), 3); assert.match(h, /no time order and show no trend/); assert.ok(!/<polyline/.test(h));
  assert.strictEqual(count(seriesHtml(line({ series: [{ name: 'a', points: [{ x: '2024-01-01', y: 5 }, { x: '2024-02-01', y: 5 }] }] })), /<circle/g), 2);
  assert.ok(!/NaN|Infinity/.test(seriesHtml(line({ series: [{ name: 'a', points: [{ x: '2024-01-01', y: 5 }] }] }))));
  assert.ok(!/NaN|Infinity/.test(seriesHtml(bar({ series: [{ name: 'a', points: [{ x: 1, y: -3 }, { x: 2, y: -1 }] }] }))));
});

test('no judgement: no band, target or goal text in the drawing', () => {
  assert.ok(!/target|goal|band|good|bad|normal/i.test(seriesHtml(line({ title: 'HbA1c by day (chart)' })).replace(/aria-label="[^"]*"/g, '')));
});

test('toHtml draws a series section as a chart, and still names a timeline section as not drawn; the report has no script', () => {
  const result = { provider: 'p', runId: 'r', mode: 'v4', scope: { cases: ['p1'], asOf: '2024-07-01' }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
    sections: [{ id: 'detail', title: 'T', kind: 'table', cols: ['Case', 'Day', 'HbA1c'], rows: [['p1', '2024-01-01', 9]] }, line(), { id: 'tl', title: 'TL', kind: 'timeline', lanes: [] }] };
  const html = R.toHtml(R.assembleReport(result, {}));
  assert.match(html, /<svg/); assert.ok(!/<script/i.test(html)); assert.match(html, /This timeline section is drawn in the Output tab/);
  assert.ok(html.indexOf('<table') < html.indexOf('<svg'), 'the table stays before its chart');
});
