'use strict';
// Checks for row D5b1: case-catalog.js, analytic 10 "Care gaps and screening", V2 (demo screening rules, eligible by age and sex, procedure code ever recorded) V4 (dates: inside interval, overdue, never) and V1 (text). Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const MAMMO = T.PROCEDURES.mammography.code, ECG = T.PROCEDURES.ecg.code;
const MAMMO_LABEL = 'Mammography (women 50-74, every 2 years)', COLON_LABEL = 'Colonoscopy (age 45-75, every 10 years)';
const P = [{ patient_id: 'p1', gender: 'female', age_years: 55 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const pr = (id, code, n = 1) => ({ patient_id: id, code, n });

function stub({ p = P, rows = [], rows4 = [], rows1 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM pr GROUP BY 1, 2, 3/.test(sql)) return { rows: rows1 };
    if (/ FROM pr GROUP BY patient_id, code, performed_date::date/.test(sql)) return { rows: rows4 };
    if (/ FROM pr GROUP BY patient_id, code/.test(sql)) return { rows };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'care-gaps', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });

test('registered in V1 to V5; V1 asks for the text columns, V2 and V4 do not', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'care-gaps');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.deepStrictEqual(a.text, ['v1']); assert.deepStrictEqual(a.enrich, ['pr']);
});

test('V2 checks eligibility by the demo rules, counts coded records per screening, other procedures and records without a code, and ignores other cases', async () => {
  const s = stub({ rows: [pr('p1', MAMMO, 2), pr('p1', null, 3), pr('p1', ECG, 4), pr('outsider', MAMMO, 9)] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'screenings']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 55, 'female', 2, 1, 1, 0, 4, 3], ['p2', 60, 'male', 1, 0, 1, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', MAMMO_LABEL, 'yes', 2, 'yes'], ['p1', COLON_LABEL, 'yes', 0, 'no'], ['p2', MAMMO_LABEL, 'no', 0, 'no'], ['p2', COLON_LABEL, 'yes', 0, 'no']]);
  assert.ok(r.notes.includes('p1: 3 procedure record(s) have no code, so V2 cannot read them (V1 reads text).'));
  assert.match(r.notes[0], /^V2 uses demo screening rules.*not clinical guidance.*the age today.*does not show that the screening was not done.*no interval, no overdue/); assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('age band edges are included, sex is compared in lower case, and a missing age or sex gives "unknown" only when it could matter', () => {
  const [m, c] = [C.SCREEN_RULES.find(x => x.key === 'mammogram'), C.SCREEN_RULES.find(x => x.key === 'colonoscopy')];
  assert.ok(m && c && m.code === MAMMO);
  for (const [age, want] of [[49, 'no'], [50, 'yes'], [74, 'yes'], [75, 'no']]) assert.strictEqual(C.eligibleOf(m, age, 'female'), want, 'mammogram ' + age);
  for (const [age, want] of [[44, 'no'], [45, 'yes'], [75, 'yes'], [76, 'no']]) assert.strictEqual(C.eligibleOf(c, age, 'male'), want, 'colonoscopy ' + age);
  assert.strictEqual(C.eligibleOf(m, 60, 'Female'), 'yes'); assert.strictEqual(C.eligibleOf(m, 60, 'male'), 'no');
  assert.strictEqual(C.eligibleOf(m, null, 'female'), 'unknown'); assert.strictEqual(C.eligibleOf(m, 60, null), 'unknown');
  assert.strictEqual(C.eligibleOf(m, null, 'male'), 'no', 'a known sex outside the rule is enough'); assert.strictEqual(C.eligibleOf(m, 30, null), 'no', 'a known age outside the band is enough');
  assert.strictEqual(C.eligibleOf(c, 60, null), 'yes', 'colonoscopy has no sex rule'); assert.strictEqual(C.eligibleOf(c, null, 'female'), 'unknown');
});

test('a case with no birth date or sex gives unknown screenings and a note; the as-of date reaches the age query', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: null, age_years: null }, { patient_id: 'p2', gender: 'male', age_years: 60 }] });
  const r = await s.eng.run(req({ asOf: '2020-01-01' }));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', null, null, 0, 0, 0, 2, 0, 0]);
  assert.deepStrictEqual(r.sections[1].rows.filter(x => x[0] === 'p1').map(x => x[2]), ['unknown', 'unknown']);
  assert.ok(r.notes.includes('p1: no birth date, so age rules cannot be checked.')); assert.match(r.notes[0], /the age on 2020-01-01/);
  assert.ok(s.log.some(x => / FROM p ORDER BY patient_id$/.test(x.sql) && JSON.stringify(x.params).includes('2020-01-01')), 'as-of date passed to the age query');
});

test('the V2 query reads no date, text or raw FHIR; missing cases and more than 2000 rows are reported', async () => {
  const s = stub({ p: [], rows: Array.from({ length: 2001 }, (_, i) => pr('p1', 'C' + String(i).padStart(4, '0'))) });
  const r = await s.eng.run(req({ patientIds: ['p1'] }));
  assert.ok(r.notes.includes('Only the first 2000 procedure rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
  assert.strictEqual(r.sections[0].rows[0][7], 2000, 'the 2000 listed rows are other procedures');
  const q = s.log.find(x => / FROM pr GROUP BY patient_id, code/.test(x.sql)).sql; assert.ok(!/performed_date|json_content|display|note/.test(q.slice(q.lastIndexOf(') SELECT '))));
});

const d4 = (id, code, d, n = 1) => ({ patient_id: id, code, d, n });
const run4 = (o, rows4, asOf) => stub({ rows4, ...o }).eng.run(req({ mode: 'v4', ...(asOf === undefined ? {} : { asOf }) }));
const rows4 = () => [d4('p1', MAMMO, '2023-06-15'), d4('p1', MAMMO, '2022-01-10'), d4('p1', MAMMO, '2025-03-01', 2), d4('p1', MAMMO, null, 3), d4('p1', T.PROCEDURES.colonoscopy.code, '2014-12-31'),
  d4('p2', MAMMO, '2024-01-01', 5), d4('p2', null, '2024-01-01', 2), d4('p2', ECG, '2024-01-01', 4), d4('outsider', MAMMO, '2024-01-01', 9)];

test('V4 gives last recorded, next due, days since, and inside interval / overdue / never recorded as of the date; later records are left out and counted', async () => {
  const r = await run4({}, rows4(), '2025-01-01'); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'screenings']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 55, 'female', 2, 1, 1, 0, 0, 0, 0, 0], ['p2', 60, 'male', 1, 0, 0, 1, 0, 0, 4, 2]]);
  assert.deepStrictEqual(r.sections[1].rows, [
    ['p1', MAMMO_LABEL, 'yes', 2, '2023-06-15', '2025-06-15', 566, 'inside interval', 2, 3], ['p1', COLON_LABEL, 'yes', 1, '2014-12-31', '2024-12-31', 3654, 'overdue', 0, 0],
    ['p2', MAMMO_LABEL, 'no', 5, '2024-01-01', '2026-01-01', 366, 'not eligible (demo rule)', 0, 0], ['p2', COLON_LABEL, 'yes', 0, null, null, null, 'never recorded', 0, 0]]);
  assert.ok(r.notes.includes('p1: 2 screening procedure record(s) are dated after 2025-01-01, so they are left out and counted.')); assert.ok(r.notes.includes('p2: 2 procedure record(s) have no code, so V4 cannot read them (V1 reads text).'));
  assert.match(r.notes[0], /^V4 uses demo screening rules.*Age and status are as of 2025-01-01.*plain date rule.*does not show that the screening was not done/); assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('V4 due date is inclusive, 29 February falls back to 28 February, and the age query gets the as-of date', async () => {
  assert.strictEqual(C.addYears('2024-02-29', 2), '2026-02-28'); assert.strictEqual(C.addYears('2024-02-29', 4), '2028-02-29'); assert.strictEqual(C.addYears('2023-06-15', 2), '2025-06-15');
  const one = [d4('p1', MAMMO, '2023-01-01')], st = async asOf => (await run4({}, one, asOf)).sections[1].rows[0];
  assert.strictEqual((await st('2025-01-01'))[7], 'inside interval'); assert.strictEqual((await st('2025-01-02'))[7], 'overdue'); assert.strictEqual((await st('2025-01-02'))[5], '2025-01-01');
  const s = stub({ rows4: one }); await s.eng.run(req({ mode: 'v4', asOf: '2020-01-01' }));
  assert.ok(s.log.some(x => / FROM p ORDER BY patient_id$/.test(x.sql) && JSON.stringify(x.params).includes('2020-01-01')));
});

test('V4 without an as-of date shows the last and due dates but works out no status or days since', async () => {
  const r = await run4({}, [d4('p1', MAMMO, '2023-06-15'), d4('p1', MAMMO, '2030-01-01')]);
  assert.deepStrictEqual(r.sections[1].rows.filter(x => x[0] === 'p1'), [['p1', MAMMO_LABEL, 'yes', 2, '2030-01-01', '2032-01-01', null, 'no as-of date', 0, 0], ['p1', COLON_LABEL, 'yes', 0, null, null, null, 'never recorded', 0, 0]]);
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 55, 'female', 2, 0, 0, 1, 0, 0, 0, 0]); assert.match(r.notes[0], /No as-of date was given, so no status/);
});

test('V4 tells apart undated-only, later-only and never recorded; an unreal date counts as undated; a missing age or sex gives unknown', async () => {
  const COL = T.PROCEDURES.colonoscopy.code, p = [{ patient_id: 'p1', gender: 'female', age_years: 55 }, { patient_id: 'p2', gender: null, age_years: null }];
  const r = await run4({ p }, [d4('p1', MAMMO, '2026-01-01'), d4('p1', COL, null, 2), d4('p1', COL, '2024-02-30')], '2025-01-01');
  assert.deepStrictEqual(r.sections[1].rows.filter(x => x[0] === 'p1'), [['p1', MAMMO_LABEL, 'yes', 0, null, null, null, 'no record up to as-of', 1, 0], ['p1', COLON_LABEL, 'yes', 0, null, null, null, 'only undated records', 0, 3]]);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 55, 'female', 2, 0, 0, 1, 1, 0, 0, 0], ['p2', null, null, 0, 0, 0, 0, 0, 2, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows.filter(x => x[0] === 'p2').map(x => x[7]), ['eligibility unknown', 'eligibility unknown']); assert.ok(r.notes.includes('p2: no birth date, so age rules cannot be checked.'));
});

test('the V4 query reads no text or raw FHIR; missing cases and more than 2000 rows are reported', async () => {
  const s = stub({ p: [], rows4: Array.from({ length: 2001 }, (_, i) => d4('p1', 'C' + String(i).padStart(4, '0'), '2024-01-01')) });
  const r = await s.eng.run(req({ mode: 'v4', patientIds: ['p1'] }));
  assert.ok(r.notes.includes('Only the first 2000 procedure rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.')); assert.strictEqual(r.sections[0].rows[0][9], 2000);
  const q = s.log.find(x => /performed_date::date ORDER BY/.test(x.sql)).sql; assert.ok(!/json_content|display|note/.test(q.slice(q.lastIndexOf(') SELECT '))));
});

const e1 = (id, label, source, n = 1) => ({ patient_id: id, label, source, n });

test('V1 names screenings from text with whole-word demo words, leaves out negated mentions, counts other text and records without text', async () => {
  const r = await stub({ rows1: [e1('p1', 'mammogram', 'name', 2), e1('p1', 'mammography follow-up', 'narrative'), e1('p1', 'no colonoscopy done', 'name', 3), e1('p1', 'chest x-ray', 'name', 4), e1('p1', null, 'narrative', 5),
    e1('p2', 'colonoscopy but no mammogram', 'name', 2), e1('outsider', 'mammogram', 'name', 9)] }).eng.run(req({ mode: 'v1' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'screenings']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 55, 'female', 2, 1, 1, 0, 3, 4, 5], ['p2', 60, 'male', 1, 1, 0, 0, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', MAMMO_LABEL, 'yes', 3], ['p1', COLON_LABEL, 'yes', 0], ['p2', MAMMO_LABEL, 'no', 0], ['p2', COLON_LABEL, 'yes', 2]]);
  assert.ok(r.notes.includes('p1: 3 procedure record(s) mention a screening only after a negation word (such as "no" or "denies"), so they are left out.'));
  assert.ok(r.notes.includes('p1: 5 procedure record(s) have no text, so V1 cannot read them (V2 reads their codes).'));
  assert.match(r.notes[0], /^V1 reads text only.*demo words.*negation word.*not clinical guidance.*does not show that the screening was not done.*No codes and no dates/); assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('V1 does not match inside other words, gives unknown for a missing age or sex, and asks for the text columns without reading codes or dates', async () => {
  const p = [{ patient_id: 'p1', gender: 'female', age_years: 55 }, { patient_id: 'p2', gender: null, age_years: null }];
  const s = stub({ p, rows1: [e1('p1', 'mammograms', 'name', 2), e1('p1', 'colonoscopy', 'name')] }); const r = await s.eng.run(req({ mode: 'v1', asOf: '2025-01-01' }));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 55, 'female', 2, 1, 1, 0, 0, 2, 0], ['p2', null, null, 0, 0, 0, 2, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows.filter(x => x[0] === 'p2').map(x => x[2]), ['unknown', 'unknown']); assert.ok(r.notes.includes('p2: no birth date, so age rules cannot be checked.')); assert.match(r.notes[0], /age on 2025-01-01/);
  const w = s.log.find(x => /WITH /.test(x.sql) && / FROM p /.test(x.sql)).sql; assert.ok(/ AS display\b/.test(w) && / AS note\b/.test(w), 'the views were built with the text columns');
  const q = s.log.find(x => / FROM pr GROUP BY 1, 2, 3/.test(x.sql)).sql; assert.ok(!/performed_date|\bcode\b|json_content/.test(q.slice(q.lastIndexOf(') SELECT '))), 'no code, no date, no raw FHIR');
  assert.ok(!s.log.some(x => / FROM pr GROUP BY patient_id, code/.test(x.sql)), 'V1 does not run the V2 or V4 query');
});

test('V1 reports more than 2000 rows and cases that are not found', async () => {
  const s = stub({ p: [], rows1: Array.from({ length: 2001 }, (_, i) => e1('p1', 'visit ' + String(i).padStart(4, '0'), 'name')) });
  const r = await s.eng.run(req({ mode: 'v1', patientIds: ['p1'] }));
  assert.ok(r.notes.includes('Only the first 2000 procedure rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.')); assert.strictEqual(r.sections[0].rows[0][8], 2000);
});
