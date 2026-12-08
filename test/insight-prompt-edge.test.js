'use strict';
// TASKS.md E5 (edge cases): what the main insight-prompt tests do not reach. Pure module, no network.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../insight-prompt');
const { CAPS } = P;
const res = sections => ({ provider: 'problem-list', mode: 'v2', scope: { asOf: '2026-01-01', cases: ['batch:b/p1', 'batch:b/p2'] }, sections });
const payload = r => JSON.parse(r.preview.text);
const tbl = (id, n, cols = ['Code', 'Records']) => ({ id, title: 'T ' + id, kind: 'table', cols, rows: Array.from({ length: n }, (_, i) => [`c${i}`, i]) });

test('ragged rows, null cells and non-array rows give plain values, never a throw', () => {
  const r = P.forSection(res([{ id: 't', title: 'T', kind: 'table', cols: ['Code', 'Records'], rows: [['a'], [null, undefined], 'oops', null] }]), 't');
  assert.deepStrictEqual(payload(r).section.rows, [['a', ''], ['', ''], ['', ''], ['', '']]);
});

test('maxRows can lower the row cap but never raise it past the hard cap; maxTokens is passed through', () => {
  const big = res([tbl('t', 100)]);
  assert.strictEqual(P.forSection(big, 't', { maxRows: 3 }).preview.sections[0].rowsSent, 3);
  assert.strictEqual(P.forSection(big, 't', { maxRows: 5000 }).preview.sections[0].rowsSent, CAPS.rows);
  assert.strictEqual(P.forSection(big, 't', { maxTokens: 77 }).maxTokens, 77);
  assert.strictEqual(P.forSection(big, 't').maxTokens, P.MAX_TOKENS);
});

test('columns named like Member ID or Subject Ref are dropped, count columns are kept', () => {
  const r = P.forSection(res([{ id: 't', title: 'T', kind: 'table', cols: ['Member ID', 'Subject Ref', 'Patients', 'Case count'], rows: [['m1', 's1', 4, 9]] }]), 't');
  assert.deepStrictEqual(payload(r).section.cols, ['Patients', 'Case count']);
  assert.deepStrictEqual(r.preview.sections[0].droppedColumns, ['Member ID', 'Subject Ref']);
});

test('timeline lanes keep the lane name and fall back from start to date; an unknown kind is refused', () => {
  const tl = { id: 'tl', title: 'Path', kind: 'timeline', lanes: [{ name: 'Labs', events: [{ label: 'HbA1c', date: '2025-02-01' }] }, { label: 'Drugs', events: [{ label: 'Metformin', start: '2025-03-01', end: '2025-06-01' }] }] };
  const ev = payload(P.forSection(res([tl]), 'tl')).section.events;
  assert.deepStrictEqual(ev.map(e => [e.lane, e.start, e.end]), [['Labs', '2025-02-01', ''], ['Drugs', '2025-03-01', '2025-06-01']]);
  assert.throws(() => P.forSection(res([{ id: 'x', title: 'X', kind: 'image' }]), 'x'), e => e.code === 'BAD_KIND');
});

test('more than 8 series and more than the point cap are cut and stated', () => {
  const series = Array.from({ length: 10 }, (_, i) => ({ name: 's' + i, points: Array.from({ length: 200 }, (_, k) => ({ x: k, y: k })) }));
  const r = P.forSection(res([{ id: 's', title: 'S', kind: 'series', chart: 'line', xLabel: 'x', yLabel: 'y', series }]), 's');
  assert.strictEqual(payload(r).section.series.length, 8);
  assert.ok(payload(r).section.series.every(s => s.points.length === CAPS.points));
  assert.match(r.preview.notes.join(' '), /only the first 960 of 1600 points/);
});

test('overall: unknown kinds are skipped, a result with none usable is refused, notes are scrubbed and cut to 800', () => {
  const r = res([{ id: 'x', title: 'X', kind: 'image' }, tbl('a', 3)]);
  const o = P.forOverall(r, { sections: { a: { text: 'see 123e4567-e89b-12d3-a456-426614174000 ' + 'w'.repeat(2000) } } });
  const p = payload(o); assert.strictEqual(p.sections.length, 1);
  assert.ok(p.sections[0].earlierAiNote.length <= 800 && p.sections[0].earlierAiNote.includes('[id]') && !/123e4567/.test(o.preview.text));
  assert.throws(() => P.forOverall(res([{ id: 'x', kind: 'image' }]), {}), e => e.code === 'NO_SECTION');
});

test('overall: a very large result stays under the total cap, shrinking rows first and then dropping later sections with a note', () => {
  const wide = n => tbl('t' + n, 40, ['Code', 'Name', 'Text']).rows.map(r => [r[0], 'n'.repeat(110), 't'.repeat(110)]);
  const r = res(Array.from({ length: 40 }, (_, n) => ({ id: 't' + n, title: 'T' + n, kind: 'table', cols: ['Code', 'Name', 'Text'], rows: wide(n) })));
  const o = P.forOverall(r, {});
  assert.ok(JSON.stringify(payload(o).sections).length <= CAPS.total);
  assert.ok(payload(o).sections.length < 40 && payload(o).sections.length >= 1);
  assert.match(o.preview.notes.join(' '), /later section\(s\) were left out/);
  assert.deepStrictEqual(JSON.parse(P.forOverall(r, {}).preview.text), payload(o), 'same input, same prompt');
});
