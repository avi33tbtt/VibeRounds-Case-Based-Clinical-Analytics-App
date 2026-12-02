'use strict';
// Checks for rows D5a1, D5a2 and D5a3: case-catalog.js, analytic 6 "Encounter history", V1 (text), V2 (class codes as stored, no dates) and V4 (dated). Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');

const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const en = (id, cls, n = 1) => ({ patient_id: id, cls, n });

function stub({ p = P, rows = [], rows4 = [], rows1 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/AS s, to_char\(end_date/.test(sql)) return { rows: rows4 };
    if (/ FROM en GROUP BY patient_id, NULLIF/.test(sql)) return { rows };
    if (/ FROM en GROUP BY 1, 2, 3/.test(sql)) return { rows: rows1 };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'encounter-history', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });

test('registered in V1, V2 and V4; V1 asks for the text columns, V2 and V4 do not', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'encounter-history');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']); assert.deepStrictEqual(a.text, ['v1']);
});

test('V2 counts encounters per class code as stored, counts records without a class, gives no class names and ignores other cases', async () => {
  const s = stub({ rows: [en('p1', null, 4), en('p1', 'AMB', 3), en('p1', 'EMER'), en('p1', 'IMP', 2), en('outsider', 'AMB', 9)] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'classes']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 10, 3, 4], ['p2', 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'AMB', 3], ['p1', 'EMER', 1], ['p1', 'IMP', 2]]);
  assert.ok(r.notes.includes('p1: 4 encounter record(s) have no class code, so V2 counts them but cannot list a class for them.'));
  assert.match(r.notes[0], /^V2 uses the encounter class code only.*no class names.*no length of stay.*no readmission flag/);
  assert.ok(!JSON.stringify(r).includes('outsider') && !/ambulatory|emergency|inpatient/i.test(JSON.stringify(r.sections)), 'no invented class names');
});

test('the V2 query reads no date, text or raw FHIR; missing cases and more than 2000 rows are reported', async () => {
  const s = stub({ p: [], rows: Array.from({ length: 2001 }, (_, i) => en('p1', 'C' + String(i).padStart(4, '0'))) });
  const r = await s.eng.run(req({ patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows.length, 2000); assert.ok(r.notes.includes('Only the first 2000 encounter rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
  const q = s.log.find(x => / FROM en GROUP BY patient_id, NULLIF/.test(x.sql)).sql; assert.ok(!/_date|json_content|display|note/.test(q.slice(q.lastIndexOf(') SELECT '))));
});

const e4 = (id, cls, s, e, n = 1) => ({ patient_id: id, cls, s, e, n });
const rows4 = () => [e4('p1', 'AMB', '2024-03-01', null), e4('p1', 'EMER', '2024-05-10', '2024-05-10'), e4('p1', 'IMP', '2024-06-01', '2024-06-08'), e4('p1', 'IMP', '2024-12-30', '2025-01-05'), e4('p1', 'IMP', '2025-03-01', '2025-03-05'),
  e4('p1', 'AMB', null, null, 2), e4('p1', 'AMB', '2024-02-30', null), e4('p1', 'IMP', '2024-07-10', '2024-07-01'), e4('p1', null, '2024-08-01', '2024-08-03', 2), e4('outsider', 'IMP', '2024-01-01', '2024-01-09', 5)];

test('V4 cuts at as-of, counts emergency and admission records by exact class code, gives a length only for real, ordered, finished stays, and counts the rest', async () => {
  const r = await stub({ rows4: rows4() }).eng.run(req({ mode: 'v4', asOf: '2025-01-01' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'timeline', 'classes', 'readmissions']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 7, 1, 3, '2024-03-01', '2024-12-30', 2, 1, 3, 1, 2, 0], ['p2', 0, 0, 0, null, null, null, 0, 0, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 1, '2024-03-01', null, 'AMB', 1, null], ['p1', 2, '2024-05-10', '2024-05-10', 'EMER', 1, 0], ['p1', 3, '2024-06-01', '2024-06-08', 'IMP', 1, 7],
    ['p1', 4, '2024-07-10', '2024-07-01', 'IMP', 1, null], ['p1', 5, '2024-08-01', '2024-08-03', null, 2, 2], ['p1', 6, '2024-12-30', '2025-01-05', 'IMP', 1, null]]);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', 'AMB', 1, '2024-03-01', '2024-03-01', 0, null, null], ['p1', 'EMER', 1, '2024-05-10', '2024-05-10', 1, 0, 0], ['p1', 'IMP', 3, '2024-06-01', '2024-12-30', 1, 7, 7], ['p1', null, 2, '2024-08-01', '2024-08-01', 2, 2, 2]]);
  assert.ok(r.notes.includes('p1: 1 encounter record(s) start after 2025-01-01, so they are left out.')); assert.ok(r.notes.includes('p1: 3 encounter record(s) have no usable start date, so they are counted but not placed in time.'));
  assert.match(r.notes[0], /^V4 uses class codes and dates, cut at 2025-01-01.*exactly EMER or IMP.*readmission is an admission.*plain date rule/); assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('V4 without an as-of date leaves nothing out as late, gives a length for a later end, and no days since the last encounter', async () => {
  const r = await stub({ rows4: rows4() }).eng.run(req({ mode: 'v4' }));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 8, 1, 4, '2024-03-01', '2025-03-01', null, 0, 3, 1, 1, 0]);
  assert.strictEqual(r.sections[1].rows.find(x => x[2] === '2024-12-30')[6], 6); assert.match(r.notes[0], /No as-of date was given.*days since the last one cannot be given/);
});

test('the V4 query reads no text or raw FHIR; unknown cases and more than 2000 rows are reported', async () => {
  const s = stub({ p: [], rows4: Array.from({ length: 2001 }, (_, i) => e4('p1', 'AMB', '2024-01-01', null)) });
  const r = await s.eng.run(req({ mode: 'v4', patientIds: ['p1'] })); assert.ok(r.notes.includes('Only the first 2000 encounter rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
  const q = s.log.find(x => /AS s, to_char\(end_date/.test(x.sql)).sql; assert.ok(!/json_content|display|note/.test(q.slice(q.lastIndexOf(') SELECT '))));
});

const rrows = () => [e4('p1', 'IMP', '2024-01-01', '2024-01-10'), e4('p1', 'IMP', '2024-02-09', '2024-02-12'), e4('p1', 'IMP', '2024-03-14', '2024-03-20'), e4('p1', 'IMP', '2024-03-15', '2024-03-16'), e4('p1', 'IMP', '2024-03-20', null, 2),
  e4('p1', 'EMER', '2024-03-21', null), e4('p1', 'IMP', '2024-04-02', '2024-04-05'), e4('p1', 'IMP', '2025-02-01', '2025-02-02'), e4('outsider', 'IMP', '2024-01-01', '2024-01-02'), e4('outsider', 'IMP', '2024-01-03', null)];
const re = r => r.sections.find(x => x.id === 'readmissions').rows;

test('V4 readmission: an admission starting the same day or within 30 days (inclusive) after the nearest earlier admission end; overlapping, EMER, later-than-as-of and no-end admissions follow the stated rules', async () => {
  const r = await stub({ rows4: rrows() }).eng.run(req({ mode: 'v4', asOf: '2025-01-01' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(re(r), [['p1', '2024-02-09', '2024-02-12', 1, '2024-01-01', '2024-01-10', 30], ['p1', '2024-03-20', null, 2, '2024-03-14', '2024-03-20', 0], ['p1', '2024-04-02', '2024-04-05', 1, '2024-03-14', '2024-03-20', 13]]);
  assert.deepStrictEqual(r.sections[0].rows.map(x => x.at(-1)), [4, 0]); assert.match(r.sections[0].cols.at(-1), /readmissions \(within 30 days\)/); assert.match(r.sections[3].title, /within 30 days \(plain date rule\)/);
  assert.match(r.notes[0], /up to 30 days after the end of an earlier admission.*without a usable end date cannot start a readmission window/);
});

test('V4 readmitDays changes the window (31 adds a 31-day gap, 1 keeps only the same-day one); a bad value is a 400', async () => {
  const run = d => stub({ rows4: rrows() }).eng.run(req({ mode: 'v4', asOf: '2025-01-01', params: { readmitDays: d } }));
  assert.deepStrictEqual(re(await run(31)).map(x => [x[1], x[6]]), [['2024-02-09', 30], ['2024-03-14', 31], ['2024-03-20', 0], ['2024-04-02', 13]]);
  const one = await run(1); assert.deepStrictEqual(re(one).map(x => [x[1], x[6]]), [['2024-03-20', 0]]); assert.match(one.sections[0].cols.at(-1), /within 1 days/);
  for (const bad of [0, 366, 1.5, '30', true, [], {}]) await assert.rejects(stub().eng.run(req({ mode: 'v4', params: { readmitDays: bad } })), e => e.status === 400 && e.code === 'BAD_REQUEST', JSON.stringify(bad));
});

const e1 = (id, label, source, n = 1) => ({ patient_id: id, label, source, n });
const rows1 = () => [e1('p1', 'emergency department visit', 'name', 3), e1('p1', 'office visit', 'name', 2), e1('p1', 'outpatient follow-up', 'name', 1), e1('p1', 'no emergency visit this year', 'name', 4),
  e1('p1', 'admitted for chest pain; no emergency room visit', 'narrative', 2), e1('p1', 'home visit', 'name', 5), e1('p1', 'telehealth', 'narrative', 1), e1('p1', null, 'narrative', 6), e1('outsider', 'admission', 'name', 9)];

test('V1 names visit types from text with whole-word demo words, leaves out negated mentions, lists other text and counts records without text', async () => {
  const r = await stub({ rows1: rows1() }).eng.run(req({ mode: 'v1' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'types', 'other']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 24, 3, 8, 6, 4, 6], ['p2', 0, 0, 0, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'Emergency visit', 3], ['p1', 'Office visit', 3], ['p1', 'Admission', 2]]);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', 'home visit', 'name', 5], ['p1', 'telehealth', 'narrative', 1]]);
  assert.ok(r.notes.includes('p1: 4 encounter record(s) mention a visit type only after a negation word (such as "no" or "denies"), so they are left out.'));
  assert.ok(r.notes.includes('p1: 6 encounter record(s) have no text, so V1 cannot read them (V2 reads their class codes).'));
  assert.match(r.notes[0], /^V1 reads text only.*demo words.*negation word.*No class codes and no dates.*no readmission flag.*not a reviewed list/); assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('V1 reads a mention after "but" as real, does not match inside other words, shows no class code or date, and asks for the text columns', async () => {
  const s = stub({ rows1: [e1('p1', 'no admission but emergency visit', 'name'), e1('p1', 'inpatients ward', 'name', 2), e1('p1', 'ambulatory care', 'name', 1)] });
  const r = await s.eng.run(req({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'Emergency visit', 1], ['p1', 'Office visit', 1]]); assert.deepStrictEqual(r.sections[2].rows, [['p1', 'inpatients ward', 'name', 2]]);
  const q = s.log.find(x => / FROM en GROUP BY 1, 2, 3/.test(x.sql)); assert.ok(q, 'V1 query ran'); assert.ok(!/encounter_type|_date|json_content/.test(q.sql.slice(q.sql.lastIndexOf(') SELECT '))));
  assert.ok(/ AS display\b/.test(q.sql) && / AS note\b/.test(q.sql), 'the views were built with the text columns');
  assert.ok(!s.log.some(x => / FROM en GROUP BY patient_id, NULLIF/.test(x.sql)), 'V1 does not run the V2 query');
});

test('V1 reports more than 2000 rows and cases that are not found', async () => {
  const s = stub({ p: [], rows1: Array.from({ length: 2001 }, (_, i) => e1('p1', 'visit ' + String(i).padStart(4, '0'), 'name')) });
  const r = await s.eng.run(req({ mode: 'v1', patientIds: ['p1'] })); assert.strictEqual(r.sections[2].rows.length, 2000);
  assert.ok(r.notes.includes('Only the first 2000 encounter rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
});
