'use strict';
// Checks for row D5b1: case-catalog.js, analytic 10 "Care gaps and screening", V2 (demo screening rules, eligible by age and sex, procedure code ever recorded). V4 comes in D5b2, V1 in D5b4. Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const MAMMO = T.PROCEDURES.mammography.code, ECG = T.PROCEDURES.ecg.code;
const MAMMO_LABEL = 'Mammography (women 50-74, every 2 years)', COLON_LABEL = 'Colonoscopy (age 45-75, every 10 years)';
const P = [{ patient_id: 'p1', gender: 'female', age_years: 55 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const pr = (id, code, n = 1) => ({ patient_id: id, code, n });

function stub({ p = P, rows = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM pr GROUP BY patient_id, code/.test(sql)) return { rows };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'care-gaps', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });

test('registered in V2 only for now; V1 and V4 are refused with 400', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'care-gaps');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v2']);
  for (const mode of ['v1', 'v4']) await assert.rejects(stub().eng.run(req({ mode })), e => e.status === 400 && e.code === 'MODE_NOT_OFFERED', mode);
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
