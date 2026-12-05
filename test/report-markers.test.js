'use strict';
// IMPROVE_PLAN D12a: source markers on report table rows that point at the appendix entries.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../report');

const result = () => ({ provider: 'template:generic', runId: 'r1', mode: 'v2', scope: { cases: ['p1'], asOf: null }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
  sections: [{ id: 't', title: 'Tests', kind: 'table', cols: ['Case', 'N'], rows: [['p1', 2], ['p1', 0], ['p1', 1]], drill: [[{ resource: 'Observation', id: 'o2' }, { resource: 'Observation', id: 'o1' }], [], [{ resource: 'Observation', id: 'gone' }]] },
    { id: 'u', title: 'Counts', kind: 'table', cols: ['A'], rows: [['x'], ['y']] }] });
const appendix = () => ({ cols: ['Case', 'Record type', 'Record id'], rows: [['p1', 'Observation', 'o1'], ['p1', 'Observation', 'o2']], notes: [] });

test('rows with references get the appendix numbers; others get none and are named with the reason', () => {
  const r = R.assembleReport(result(), { appendix: appendix() }), html = R.toHtml(r);
  assert.deepStrictEqual(r.sections[0].marks, [[1, 2], [], []]);
  assert.deepStrictEqual(r.sections[1].marks, [[], []]);
  assert.strictEqual(r.appendix.unlinked.length, 3);
  assert.match(r.appendix.unlinked[2], /Counts: No source record linked for row\(s\) 1 to 2: /);
  assert.ok(html.includes('<a href="#src-1">[1]</a><a href="#src-2">[2]</a>') && html.includes('<tr id="src-2"><td>[2]</td>'));
  assert.deepStrictEqual(JSON.parse(R.toJson(r)).sections[0].marks, [[1, 2], [], []]);
});

test('without an appendix there are no markers, and marks sent by the caller are dropped', () => {
  const res = result(); res.sections[0].marks = [[9], [], []];
  const r = R.assembleReport(res);
  assert.ok(r.sections.every(s => s.marks === undefined));
  assert.ok(!R.toHtml(r).includes('#src-'));
});

test('D12b: chart points and timeline events get the same numbers; a point without a reference gets none', () => {
  const res = result();
  res.sections.push({ id: 's', title: 'S', kind: 'series', chart: 'line', series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 1, ref: [{ resource: 'Observation', id: 'o2' }] }, { x: '2024-02-01', y: 2, marks: [9] }] }] },
    { id: 'l', title: 'L', kind: 'timeline', lanes: [{ name: '<a>', events: [{ date: '2024-01-01', label: 'x', ref: { resource: 'Observation', id: 'o1' } }] }] });
  const r = R.assembleReport(res, { appendix: appendix() }), html = R.toHtml(r);
  assert.deepStrictEqual(r.sections[2].series[0].points.map(p => p.marks), [[2], undefined]);
  assert.deepStrictEqual(r.sections[3].lanes[0].events[0].marks, [1]);
  assert.ok(html.includes('2024-01-01 = 1 <sup><a href="#src-2">[2]</a></sup>') && html.includes('&lt;a&gt;: x, 2024-01-01 <sup><a href="#src-1">[1]</a></sup>') && !html.includes('src-9'));
  assert.ok(!R.toHtml(R.assembleReport(res)).includes('#src-'));
  assert.deepStrictEqual(res.sections[2].series[0].points[1].marks, [9], 'the input is not changed');
});

test('D12c: the appendix shows batch, source, import time, the rules, and enriched entries numbered after the source rows', () => {
  const res = { ...result(), mode: 'v5' };
  res.sections[0].explain = { rule: 'latest <value>', used: 2 };
  res.sections.push({ id: 'e', title: 'E', kind: 'table', cols: ['Case'], rows: [['p1']], enriched: [[{ resource: 'Condition', id: 'c1' }]] });
  const app = { ...appendix(), info: [{ batch: 'demo', source: 'a.csv', importedAt: '2026-01-01T00:00:00.000Z' }, { batch: 'demo', source: 'not recorded' }],
    enriched: { cols: ['Case', 'Record type', 'Record id', 'Original text', 'Approved by', 'Approved at'], rows: [['p1', 'Condition', 'c1', '<sugar>', 'dr', '2026-02-01']] } };
  const r = R.assembleReport(res, { appendix: app }), html = R.toHtml(r);
  assert.deepStrictEqual(r.sections.find(s => s.id === 'e').marks, [[3]]);
  for (const t of ['a.csv', 'Imported (load time, not a clinical date)', 'enrichment, not source data', 'id="src-3"', '&lt;sugar&gt;', 'not a clinical date)</th>', 'Rule: latest &lt;value&gt;']) assert.ok(html.includes(t), t);
  assert.throws(() => R.assembleReport({ ...res, mode: 'v4' }, { appendix: app }), TypeError);
  assert.throws(() => R.assembleReport(res, { appendix: { ...app, info: [{ name: 'x' }, {}] } }), TypeError);
});

test('D12d: the export names sections without markers; a dense chart keeps its numbers in the text only; no appendix, no such lines', () => {
  const points = Array.from({ length: 41 }, (_, i) => ({ x: '2024-01-01', y: i, ref: [{ resource: 'Observation', id: 'o1' }] }));
  const res = result();
  res.sections.push({ id: 's', title: 'Dense', kind: 'series', chart: 'line', series: [{ name: 'p1', points }] },
    { id: 'n', title: 'Bare', kind: 'series', chart: 'line', series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 1 }] }] });
  const r = R.assembleReport(res, { appendix: appendix() }), html = R.toHtml(r);
  assert.deepStrictEqual(r.appendix.without, ['Sections with no source markers: Counts (table); Bare (chart).']);
  assert.ok(html.includes('Sections with no source markers') && html.includes('More than 40 marked points') && !html.includes('font-size="9"'));
  assert.ok(html.includes('= 40 <sup><a href="#src-1">[1]</a></sup>'));
  assert.ok(!R.toHtml(R.assembleReport(res)).includes('source markers'));
});
