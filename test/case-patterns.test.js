'use strict';
// Row CP1: case patterns core (admissions, lab trend). Pure engine; no route yet (CP4).
const test = require('node:test');
const assert = require('node:assert');
const V = require('../case-patterns');
const { shapeDetail } = require('../explorer');

test('engine self-test', () => V.selftest());

// the real Explorer record, not a hand-made one: the engine must read what shapeDetail gives
const explorerRecord = () => shapeDetail({
  conditions: [{ rid: 'c1', rtype: 'Condition', code: '44054006', display: 'Diabetes mellitus type 2', date: '2022-01-05' }],
  labs: ['2022-01-10:9.1', '2022-07-10:8.2', '2023-01-10:7.4', '2023-07-10:6.9'].map((x, i) => ({ rid: 'o' + i, rtype: 'Observation', code: '4548-4', display: 'Hemoglobin A1c', value: Number(x.split(':')[1]), unit: '%', date: x.split(':')[0], interp: i < 2 ? 'H' : 'N' })),
  encounters: [{ rid: 'e1', rtype: 'Encounter', class: 'IMP', type: 'Admission', start: '2022-03-01', end: '2022-03-05' }, { rid: 'e2', rtype: 'Encounter', class: 'IMP', type: 'Admission', start: '2022-03-20', end: '2022-03-24' }],
  medications: [], procedures: [], allergies: [{ rid: 'a1', substance: 'penicillin' }], immunizations: []
}, { scope: 'batch:demo', id: 'p1', batch: 'demo', gender: 'female', age: 61, labRanges: { ranges: [], useDemo: false } });

test('reads a real Explorer record: admissions, a lab trend with the source flags, and the undated allergy', () => {
  const r = V.analyze(explorerRecord());
  assert.strictEqual(r.counts.dated, 7); assert.strictEqual(r.counts.undated, 1);
  const adm = r.patterns.find(p => p.kind === 'admissions'), tr = r.patterns.find(p => p.kind === 'lab-trend');
  assert.deepStrictEqual([adm.detail.stays, adm.detail.followingWithinWindow], [2, 1]);
  assert.deepStrictEqual([tr.detail.direction, tr.detail.flagged, tr.detail.unit], ['falling', 2, '%']);
  assert.ok(r.patient.gender === 'female' && r.patient.ageYears === 61);
});

test('the output is plain data: no patient id or case key, evidence never above the cap, same input gives the same output', () => {
  const rec = explorerRecord(), a = V.analyze(rec), b = V.analyze(rec);
  assert.deepStrictEqual(a, b);
  assert.ok(!/p1|batch:demo/.test(JSON.stringify(a)), 'the id and key stay with the caller');
  assert.ok(a.patterns.every(p => p.evidence.length <= V.EVIDENCE_MAX));
});

test('a pattern needs both the dates and the numbers: undated or text-only labs are left out', () => {
  const rec = explorerRecord(); rec.labs = rec.labs.map(l => ({ ...l, date: null })); rec.timeline = rec.timeline.filter(e => e.type !== 'lab');
  assert.ok(V.analyze(rec).patterns.every(p => p.kind !== 'lab-trend'));
  const text = explorerRecord(); text.labs = text.labs.map(l => ({ ...l, value: null, textValue: 'positive' }));
  assert.ok(V.analyze(text).patterns.every(p => p.kind !== 'lab-trend'));
});

test('wording stays descriptive: no judging words in any summary or title', () => {
  const r = V.analyze(explorerRecord());
  for (const p of r.patterns) assert.ok(!/\b(missed|late|overdue|failed|non-?complian|should|recommend|poor|good)\b/i.test(p.title + ' ' + p.summary), p.summary);
});
