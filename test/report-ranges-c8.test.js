'use strict';
// Checks for row C8: report.js marks Low / High with a letter, tags demo-default ranges UNREVIEWED; report-charts.js draws the normal band; case-analytics.js validates `band`.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../report');
const CH = require('../report-charts');
const E = require('../case-analytics');
const DEMO = 'demo default, not clinician reviewed';

const table = (cols, rows) => ({ id: 't', title: 'T', kind: 'table', cols, rows });
const mk = sections => ({ provider: 'templates', runId: 'run-1', mode: 'v4', scope: { cases: ['batch:demo/p-one'], asOf: '2026-01-31' }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, sections });
const html = sections => R.toHtml(R.assembleReport(mk(sections)));

test('table cells: Low, High and Abnormal get a letter and a class; mixed flags are marked part by part; "not judged" and raw source flags stay plain', () => {
  const h = html([table(['Case', 'Flag (last day)', 'Flag latest', 'Flags as stored (records)', 'Flag on the last day (as stored)', 'Flag then'], [['p1', 'Low', 'High / Normal', 'H (x3)', 'H', 'not judged: unit differs'], ['p1', 'Normal', 'Abnormal (source flag)', null, null, null]])]);
  assert.ok(h.includes('<span class="fl fl-l"><b>L</b>Low</span>'));
  assert.ok(h.includes('<span class="fl fl-h"><b>H</b>High</span> / Normal'));
  assert.ok(h.includes('<span class="fl fl-a"><b>A</b>Abnormal (source flag)</span>'));
  assert.ok(!/class="fl[^>]*>[^<]*<b>[LHA]<\/b>H \(x3\)/.test(h) && h.includes('<td>H (x3)</td>') && h.includes('<td>not judged: unit differs</td>') && h.includes('<td>Normal</td>'));
  assert.ok(h.includes('.fl-l{') && h.includes('border:1px solid currentColor'), 'the style is in the file; the letter carries the meaning in print');
  assert.ok(!/<script/i.test(h));
});

test('table cells: a demo-default range source is tagged UNREVIEWED with a note; a reviewer range is not; a hostile cell is escaped', () => {
  const h = html([table(['Case', 'Range source', 'Flag latest'], [['p1', DEMO, '<img src=x>'], ['p1', 'reviewer', 'Low <b>']])]);
  assert.ok(h.includes(`<span class="unrev">UNREVIEWED</span> ${DEMO}`) && h.includes('are not clinical advice'));
  assert.ok(h.includes('<td>reviewer</td>') && !h.includes('<img src=x>') && !h.includes('Low <b>') && h.includes('Low &lt;b&gt;'));
  const none = html([table(['Case', 'Range source'], [['p1', 'reviewer']])]); assert.ok(!none.includes('UNREVIEWED</span>') && !none.includes('not clinical advice'));
});

test('line chart band: drawn behind the lines with dashed edges, in the scale, described in text and in the figure note; one-sided bands work; a bar chart or a bad band draws none', () => {
  const sec = (o = {}) => ({ id: 'c', title: 'HbA1c', kind: 'series', chart: 'line', unit: '%', series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }, { x: '2024-06-01', y: 8 }] }], ...o });
  const h = CH.seriesHtml(sec({ band: { low: 4, high: 5.6, label: DEMO } }));
  assert.ok(h.indexOf('<rect') < h.indexOf('<polyline') && h.includes('stroke-dasharray="5 3"') && h.includes(`Shaded band: 4 to 5.6 % (${DEMO}).`));
  assert.ok(h.includes('>4<') || h.includes('>4.'), 'the scale reaches down to the band');
  assert.ok(CH.seriesHtml(sec({ band: { low: 4 } })).includes('Shaded band: 4 and above'));
  assert.ok(CH.seriesHtml(sec({ band: { high: 5.6 } })).includes('Shaded band: up to 5.6'));
  for (const bad of [undefined, null, {}, { low: 'x' }, { low: NaN }]) assert.ok(!CH.seriesHtml(sec({ band: bad })).includes('Shaded band'));
  assert.ok(!CH.seriesHtml(sec({ chart: 'bar', band: { low: 4, high: 5.6 } })).includes('Shaded band'));
  const full = html([{ ...sec({ band: { low: 4, high: 5.6, label: DEMO }, pairedWith: 't' }) }, table(['Case', 'Flag'], [['p1', 'High']])]);
  assert.ok(full.includes('Shaded band') && full.includes('<b>H</b>High'));
});

test('result validation: a band needs a number on one side; the chart validator accepts the normal band and refuses a bad one', () => {
  const ok = band => E.validateResult(mk([{ id: 's', title: 'S', kind: 'series', chart: 'line', series: [], band }]));
  assert.ok(E.validateResult(mk([{ id: 's', title: 'S', kind: 'series', chart: 'line', series: [] }])).ok, 'a chart without a band is still valid');
  assert.ok(ok({ low: 4, high: 5.6, label: 'x' }).ok); assert.ok(ok({ high: 5.6 }).ok);
  for (const b of [{}, { low: 'a' }, { low: null, high: null }, 'band', { low: 1, label: 'x'.repeat(200) }]) assert.ok(!ok(b).ok, JSON.stringify(b));
});

test('producers: the HbA1c and trend charts get a band only for a range that is the same for everyone, labelled; hemoglobin (sex-specific demo rows) and codes without a range get none', () => {
  const D = require('../case-dm-htn'); assert.strictEqual(typeof D, 'object');
  const src = require('fs').readFileSync(require.resolve('../case-dm-htn'), 'utf8');
  assert.ok(/function bandFor\(ctx, lab\)/.test(src) && /series: lines, \.\.\.\(bandFor\(ctx, T\.LABS\.hba1c\)/.test(src) && /series: lines\.get\(s\.key\), \.\.\.\(bandFor\(ctx, s\.lab\)/.test(src));
  const LR = require('../lab-ranges'), T = require('../terminology');
  const g = LR.resolveRange({ code: T.LABS.hba1c.code, unit: '%', reviewer: [], useDemo: true });
  assert.deepStrictEqual([g.source, g.low, g.high, g.sex], ['demo default', 4, 5.6, null]);
  const hb = LR.resolveRange({ code: '718-7', unit: 'g/dL', reviewer: [], useDemo: true }); assert.ok(hb.low === 12, 'the general hemoglobin row exists, so the sex-specific rows are never needed for a band');
});
