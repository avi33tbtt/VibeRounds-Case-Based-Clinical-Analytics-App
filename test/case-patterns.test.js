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

test('the CP1 record still gives the CP1 and CP2 kinds in the same order, and the wording stays descriptive', () => {
  const r = V.analyze(explorerRecord());
  assert.deepStrictEqual(r.patterns.map(p => p.kind).slice(0, 4), ['admissions', 'after-diagnosis', 'linked-care', 'lab-trend']);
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

// CP3
test('repeats: the four HbA1c results from the real record, counted to the last dated record', () => {
  const p = V.analyze(explorerRecord()).patterns.find(x => x.kind === 'repeats');
  assert.deepStrictEqual([p.detail.records, p.detail.medianGapDays, p.detail.longestGapDays, p.detail.daysSinceLast], [4, 181, 184, 0]);
  assert.match(p.title, /Hemoglobin A1c: recorded 4 times/); assert.strictEqual(p.evidence.length, 4);
  assert.strictEqual(V.analyze(explorerRecord(), { minRepeats: 5 }).patterns.some(x => x.kind === 'repeats'), false);
});

test('busiest period and what follows what appear on a busy real record, with the thresholds respected', () => {
  const rec = shapeDetail({
    conditions: [{ rid: 'c1', rtype: 'Condition', code: '44054006', display: 'Diabetes mellitus type 2', date: '2023-05-01' }],
    labs: ['2023-05-03', '2023-05-20', '2023-08-03', '2023-08-20'].map((d, i) => ({ rid: 'o' + i, rtype: 'Observation', code: '4548-4', display: 'Hemoglobin A1c', value: 7 + i / 10, unit: '%', date: d })),
    medications: [{ rid: 'm1', rtype: 'MedicationRequest', code: '861007', display: 'Metformin', date: '2023-05-05' }],
    encounters: [{ rid: 'e1', rtype: 'Encounter', class: 'AMB', type: 'Visit', start: '2023-05-07' }], procedures: [], allergies: [], immunizations: []
  }, { scope: 'batch:demo', id: 'p1', batch: 'demo', gender: 'male', age: 50, labRanges: { ranges: [], useDemo: false } });
  const r = V.analyze(rec), b = r.patterns.find(p => p.kind === 'busiest-period');
  assert.deepStrictEqual([b.detail.records, b.detail.start, b.detail.end], [5, '2023-05-01', '2023-05-20']);
  assert.strictEqual(Object.keys(b.detail.kinds).length, 4);
  assert.strictEqual(V.analyze(rec, { windowDays: 4 }).patterns.some(p => p.kind === 'busiest-period'), false, 'a 4-day window holds fewer than 4 records of 3 kinds');
  assert.ok(!r.patterns.some(p => p.kind === 'order' && p.detail.pairs.some(x => x.count < 3)), 'a pair needs at least minRepeats');
});

test('what follows what: repeated condition then lab pairs, same-day records left out', () => {
  const mk = (d, type) => ({ date: d, type, label: type });
  const r = V.analyze({ timeline: ['2021-01-01', '2022-01-01', '2023-01-01'].flatMap(d => [mk(d, 'condition'), mk(d.replace('-01-01', '-01-04'), 'lab'), mk(d, 'lab')]) });
  const o = r.patterns.find(p => p.kind === 'order');
  assert.deepStrictEqual([o.detail.pairs[0].from, o.detail.pairs[0].to, o.detail.pairs[0].count, o.detail.pairs[0].medianDays], ['condition', 'lab', 3, 3]);
  assert.match(o.summary, /^A condition record was followed by a lab record within 30 days 3 times/);
  assert.ok(o.evidence.length === 6 && o.evidence.length <= V.EVIDENCE_MAX);
});

test('records without a date are counted in a note, and the drawing timeline is capped', () => {
  const r = V.analyze(explorerRecord());
  assert.ok(r.notes.some(n => /1 record has no date and is not part of the patterns/.test(n)));
  assert.ok(r.notes.some(n => /^Exact codes only/.test(n)));
  assert.ok(Array.isArray(r.timeline) && r.timeline.length === 7 && r.timeline.every(e => e.date && e.type && e.label));
  const big = V.analyze({ timeline: Array.from({ length: 450 }, (_, i) => ({ date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10), type: 'lab', label: 'x' })) });
  assert.strictEqual(big.timeline.length, V.TIMELINE_MAX); assert.strictEqual(big.counts.dated, 450);
});

test('CP3 wording stays descriptive, output stays plain data, same input gives the same output', () => {
  const rec = explorerRecord(), a = V.analyze(rec);
  assert.deepStrictEqual(a, V.analyze(rec));
  assert.ok(!/p1|batch:demo/.test(JSON.stringify(a)));
  for (const p of a.patterns) { assert.ok(!/\b(missed|late|overdue|failed|non-?complian|should|recommend|poor|good|not done|never)\b/i.test(p.title + ' ' + p.summary), p.summary); assert.ok(p.evidence.length <= V.EVIDENCE_MAX); }
});

// Row CP4: the route, with a fake app and a fake loader
function routeSetup(load) {
  const routes = {}, errs = [];
  V.register({ locals: { explorerLoadCase: load, logger: { error: (...a) => errs.push(a.join(' ')) } }, post: (p, f) => { routes[p] = f; } });
  const call = async body => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes['/api/case-patterns']({ body }, res); return out; };
  return { call, errs };
}

test('route: bad input is refused with 400 before any case is read', async () => {
  let reads = 0; const { call } = routeSetup(async () => { reads++; return null; });
  const bad = [undefined, [], {}, { cases: [] }, { cases: 'batch:demo/p1' }, { cases: ['batch:demo/p1', 'batch:demo/p1'] }, { cases: ['nope'] }, { cases: ["batch:demo/p1'; DROP TABLE x;--"] },
    { cases: [1, 2, 3, 4, 5, 6].map(i => `batch:demo/p${i}`) }, { cases: ['batch:demo/p1'], windowDays: 0 }, { cases: ['batch:demo/p1'], windowDays: 366 }, { cases: ['batch:demo/p1'], windowDays: '30' },
    { cases: ['batch:demo/p1'], windowDays: 1.5 }, { cases: ['batch:demo/p1'], minRepeats: 1 }, { cases: ['batch:demo/p1'], minRepeats: 11 }];
  for (const b of bad) { const r = await call(b); assert.strictEqual(r.status, 400, JSON.stringify(b)); assert.strictEqual(r.body.code, 'BAD_REQUEST'); }
  assert.strictEqual(reads, 0);
});

test('route: keeps the case order, reports a missing case, passes settings, marks demo', async () => {
  const seen = []; const { call } = routeSetup(async k => { seen.push(k); return k === 'batch:demo/p1' ? explorerRecord() : null; });
  const r = await call({ cases: ['batch:demo/p2', 'batch:demo/p1'], windowDays: 60, minRepeats: 2 });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.success, true); assert.strictEqual(r.body.demo, true);
  assert.deepStrictEqual(seen, ['batch:demo/p2', 'batch:demo/p1']);
  assert.deepStrictEqual(r.body.settings, { windowDays: 60, minRepeats: 2 });
  assert.deepStrictEqual(r.body.cases[0], { key: 'batch:demo/p2', found: false });
  assert.strictEqual(r.body.cases[1].key, 'batch:demo/p1'); assert.strictEqual(r.body.cases[1].found, true); assert.ok(r.body.cases[1].patterns.length > 0);
  const d = await call({ cases: ['batch:demo/p1'] }); assert.deepStrictEqual(d.body.settings, { windowDays: 30, minRepeats: 3 });
});

test('route: a failure is a 500 that says nothing about the data, and no loader is also a 500', async () => {
  const { call, errs } = routeSetup(async () => { throw new Error('secret table fhir_patient_demo broke'); });
  const r = await call({ cases: ['batch:demo/p1'] });
  assert.strictEqual(r.status, 500); assert.strictEqual(r.body.code, 'INTERNAL'); assert.ok(!/secret|fhir_patient|demo|p1/.test(JSON.stringify(r.body)));
  assert.strictEqual(errs.length, 1);
  const n = routeSetup(undefined); assert.strictEqual((await n.call({ cases: ['batch:demo/p1'] })).status, 500);
});

test('route: the audit rule is phi.view with drill capture (number of cases only) and the route is in the permissions policy', () => {
  const sec = require('fs').readFileSync(require('path').join(__dirname, '..', 'security.js'), 'utf8');
  assert.ok(/case-patterns\$\/, 'phi\.view', 'phi', \{ capture: 'drill' \}/.test(sec));
  assert.ok(/'POST \/api\/case-patterns': 'app'/.test(require('fs').readFileSync(__filename.replace('case-patterns.test.js', 'permissions.test.js'), 'utf8')));
});

test('route: comparison across 2 or more found cases (counts of kinds only), null with fewer', async () => {
  const { call } = routeSetup(async k => (k === 'batch:demo/p9' ? null : explorerRecord()));
  const r = await call({ cases: ['batch:demo/p1', 'batch:demo/p9', 'batch:demo/p2'] }), c = r.body.comparison;
  assert.deepStrictEqual(c.keys, ['batch:demo/p1', 'batch:demo/p2']);
  assert.ok(c.rows.length > 0 && c.rows.every(x => x.counts.length === 2 && x.shared === true && x.casesWith === 2), 'the same record twice shares every kind');
  assert.deepStrictEqual(c.sharedKinds, c.rows.map(x => x.kind));
  assert.ok(!/p-value|significan|rate|risk/i.test(JSON.stringify(c)));
  assert.strictEqual((await call({ cases: ['batch:demo/p1'] })).body.comparison, null);
  assert.strictEqual((await call({ cases: ['batch:demo/p1', 'batch:demo/p9'] })).body.comparison, null, 'one found case is not a comparison');
});
