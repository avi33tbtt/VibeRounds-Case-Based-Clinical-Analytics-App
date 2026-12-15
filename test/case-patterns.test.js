'use strict';
// Rows CP1 and CP2: case patterns core (admissions, lab trend, after a diagnosis, linked care). Pure engine; no route yet (CP4).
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

// CP2
const withMetformin = () => shapeDetail({
  conditions: [{ rid: 'c1', rtype: 'Condition', code: '44054006', system: 'http://snomed.info/sct', display: 'Diabetes mellitus type 2', date: '2022-01-05' }],
  labs: [{ rid: 'o1', rtype: 'Observation', code: '4548-4', system: 'http://loinc.org', display: 'Hemoglobin A1c', value: 9.1, unit: '%', date: '2022-01-10', interp: 'H' }],
  medications: [{ rid: 'm1', rtype: 'MedicationRequest', code: '861007', display: 'Metformin 500 MG Oral Tablet', date: '2022-02-04' }],
  encounters: [], procedures: [], allergies: [], immunizations: []
}, { scope: 'batch:demo', id: 'p1', batch: 'demo', gender: 'female', age: 61, labRanges: { ranges: [], useDemo: false } });

test('after a diagnosis: first linked lab and drug, in days, from the real Explorer record', () => {
  const p = V.analyze(withMetformin()).patterns.find(x => x.kind === 'after-diagnosis');
  assert.deepStrictEqual([p.detail.firstLab.days, p.detail.firstDrug.days], [5, 30]);
  assert.match(p.summary, /first linked lab .* recorded 5 days after/);
});

test('linked care: counts the dictionary links that have an exact-code record, reads no dates, says the links are demo links', () => {
  const r = V.analyze(withMetformin()), p = r.patterns.find(x => x.kind === 'linked-care');
  assert.strictEqual(p.detail.datesRead, false);
  assert.deepStrictEqual([p.detail.conditions[0].found, p.detail.conditions[0].total], [2, 3]);
  assert.ok(p.evidence.every(e => e.date === null) && r.notes.some(n => /Demo links/.test(n)));
});

test('the CP1 record still gives the same two kinds plus the new ones, and CP2 wording stays descriptive', () => {
  const r = V.analyze(explorerRecord());
  assert.deepStrictEqual(r.patterns.map(p => p.kind), ['admissions', 'after-diagnosis', 'linked-care', 'lab-trend']);
  assert.strictEqual(r.patterns.find(p => p.kind === 'after-diagnosis').detail.firstDrug, null);
  for (const p of r.patterns) assert.ok(!/\b(missed|late|overdue|failed|non-?complian|should|recommend|poor|good|not done|never)\b/i.test(p.title + ' ' + p.summary), p.summary);
});

test('no diagnosis the dictionary knows: neither new kind appears', () => {
  const rec = explorerRecord(); rec.conditions = [{ code: '1', display: 'Other', date: '2022-01-05' }];
  assert.ok(V.analyze(rec).patterns.every(p => !['after-diagnosis', 'linked-care'].includes(p.kind)));
});

test('output stays plain data without ids after CP2', () => {
  assert.ok(!/p1|batch:demo/.test(JSON.stringify(V.analyze(withMetformin()))));
});
