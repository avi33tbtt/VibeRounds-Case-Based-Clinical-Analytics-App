'use strict';
// TASKS.md E1: the insight prompt builder.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../insight-prompt');

const table = (rows, cols = ['patient_id', 'Condition', 'n']) => ({ id: 't1', title: 'Problems', kind: 'table', cols, rows, drill: [[{ resource: 'Condition', id: 'c9' }]] });
const result = (sections, extra) => ({ provider: 'case-analytics', runId: 'r1', mode: 'v4', scope: { cases: ['batch:b/p1', 'batch:b/p2'], asOf: '2026-01-31' }, sections, notes: [], evidence: [{ resource: 'Condition', id: 'secret-ev' }], egress: { sent: false, categories: [], bytes: 0 }, ...extra });
const body = p => JSON.parse(p.messages[1].content);

test('keeps analytic, mode, as-of, case count and the table; drops id columns, case ids, drill and evidence', () => {
  const p = P.forSection(result([table([['batch:b/p1', 'Diabetes', 3], ['batch:b/p2', 'Asthma', 1]])]), 't1'), b = body(p);
  assert.deepStrictEqual([b.analytic, b.mode, b.asOf, b.cases], ['case-analytics', 'V4', '2026-01-31', 2]);
  assert.deepStrictEqual(b.section.cols, ['Condition', 'n']); assert.deepStrictEqual(b.section.rows, [['Diabetes', 3], ['Asthma', 1]]);
  const all = p.messages.map(m => m.content).join('\n');
  for (const s of ['p1', 'p2', 'secret-ev', 'c9', 'drill', 'patient_id']) assert.ok(!all.includes(s) || s === 'patient_id' && /left out the identifying column/.test(all), s);
  assert.match(p.preview.notes.join(' '), /patient_id/); assert.strictEqual(p.preview.text, p.messages[1].content);
});

test('id column names are recognised, ordinary ones are not', () => {
  for (const c of ['patient_id', 'PatientId', 'patient', 'Patient ID', 'subject_id', 'mrn', 'case', 'Case key', 'member id', 'id']) assert.ok(P.isIdColumn(c), c);
  for (const c of ['Condition', 'n', 'Median value', 'Idle days', 'Patients with HbA1c', 'valid']) assert.ok(!P.isIdColumn(c), c);
});

test('id-shaped values in kept cells are scrubbed', () => {
  const p = P.forSection(result([table([['x', '7f9c2a1e-1111-4222-8333-444455556666 and batch:b/p1/x', 1]])]), 't1');
  assert.deepStrictEqual(body(p).section.rows[0], ['[id] and [case]/x', 1]);
});

test('rows, cells and text are capped, and every cut is stated', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ['A' + i, 'x'.repeat(500), i]);
  const p = P.forSection(result([table(rows)]), 't1'), b = body(p);
  assert.strictEqual(b.section.rows.length, P.CAPS.rows); assert.ok(b.section.rows[0][0].length <= P.CAPS.cell);
  assert.match(b.notes.join(' '), /first 40 of 100 rows/);
  const t = body(P.forSection(result([{ id: 'x', title: 'Note', kind: 'text', text: 'y'.repeat(5000) }]), 'x'));
  assert.ok(t.section.text.length <= P.CAPS.text); assert.match(t.notes[0], /characters/);
});

test('series and timeline sections are reduced to plain values', () => {
  const s = { id: 's', title: 'Trend', kind: 'series', chart: 'line', xLabel: 'Year', yLabel: 'n', series: [{ name: 'A', points: Array.from({ length: 300 }, (_, i) => ({ x: i, y: i * 2, ref: [{ id: 'z' }] })) }] };
  const l = { id: 'l', title: 'Events', kind: 'timeline', lanes: [{ name: 'Labs', events: [{ date: '2020-01-01', label: 'HbA1c', ref: [{ id: 'q' }] }] }] };
  const r = result([s, l]), a = body(P.forSection(r, 's')), c = body(P.forSection(r, 'l'));
  assert.strictEqual(a.section.series[0].points.length, P.CAPS.points); assert.deepStrictEqual(a.section.series[0].points[1], [1, 2]);
  assert.deepStrictEqual(c.section.events, [{ lane: 'Labs', label: 'HbA1c', start: '2020-01-01', end: '' }]);
  assert.ok(!JSON.stringify([a, c]).includes('"z"') && !JSON.stringify([a, c]).includes('"q"'));
});

test('overall: all sections, earlier AI notes attached, size kept under the total cap, deterministic', () => {
  const big = i => ({ id: 't' + i, title: 'T' + i, kind: 'table', cols: ['a', 'b'], rows: Array.from({ length: 60 }, (_, k) => ['row ' + k + 'x'.repeat(100), k]) });
  const r = result(Array.from({ length: 8 }, (_, i) => big(i)));
  const p = P.forOverall(r, { sections: { t0: { text: 'Earlier note.' } } }), b = body(p);
  assert.ok(p.preview.text.length < P.CAPS.total * 1.3); assert.ok(b.sections.length >= 1);
  assert.strictEqual(b.sections[0].earlierAiNote, 'Earlier note.'); assert.ok(b.sections[0].rows.length <= 10);
  assert.deepStrictEqual(P.forOverall(r, null), P.forOverall(r, null));
  assert.match(p.messages[0].content, /not medical advice/);
});

test('bad input raises a clear error', () => {
  assert.throws(() => P.forSection(null, 'x'), /no result/);
  assert.throws(() => P.forSection(result([]), 'x'), /not in the result/);
  assert.throws(() => P.forOverall(result([{ id: 'g', title: 'G', kind: 'graph' }]), null), /no section that can be explained/);
  assert.throws(() => P.forSection(result([{ id: 'g', title: 'G', kind: 'graph' }]), 'g'), /cannot be explained/);
});
