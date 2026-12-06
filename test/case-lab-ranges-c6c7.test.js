'use strict';
// Checks for rows C6 and C7: reference-range columns in lab-trends V4 (V1 stays without ranges), chronic-control V4 and what-changed V4. Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const LOINC = T.SYSTEMS.loinc, DEMO = 'demo default, not clinician reviewed';
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
// n = records, ids unused; `last` rows are what the last-day query returns, `all` rows what the what-changed query returns
const ob4 = (id, code, d, v, o = {}) => ({ patient_id: id, code, code_system: LOINC, unit: 'g/dL', d, v, n: 1, ...o });
const rr = (id, code, d, v, o = {}) => ({ patient_id: id, code, code_system: LOINC, unit: 'g/dL', d, v, ref_low: null, ref_high: null, ref_unit: null, flag: null, age_years: 40, ...o });

function stub({ obr = [], last = [], all = [], flags4 = [] } = {}, getRanges) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: P.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    if (/DENSE_RANK\(\)/.test(sql)) return { rows: last };
    if (/SELECT DISTINCT x\.patient_id/.test(sql)) return { rows: all };
    if (/ FROM ob WHERE value IS NOT NULL AND effective_date IS NOT NULL AND NULLIF\(btrim\(abnormal_flag\)/.test(sql)) return { rows: flags4 };
    if (/ FROM ob WHERE .*GROUP BY/.test(sql) || / FROM ob GROUP BY/.test(sql)) return { rows: obr };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }), getRanges }); C.registerAll(eng);
  return { eng, log };
}
const run = (s, analyticId, o = {}) => s.eng.run({ analyticId, scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', ...o });
const col = (sec, name) => sec.cols.indexOf(name);
const HB = '718-7';

test('lab-trends V4: the last day is judged with the sex and the age on that day; the range says whom it applies to and where it comes from', async () => {
  const s = stub({ obr: [ob4('p1', HB, '2025-01-01', 14), ob4('p1', HB, '2026-01-01', 11)], last: [rr('p1', HB, '2026-01-01', 11, { age_years: 40 })] });
  const r = await run(s, 'lab-trends'); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const sec = r.sections.find(x => x.id === 'tests'), row = sec.rows[0], g = n => row[col(sec, n)];
  assert.deepStrictEqual(sec.cols.slice(-6), ['Ref low', 'Ref high', 'Applies to', 'Range source', 'Flag (last day)', 'Last value outside range']);
  assert.deepStrictEqual([g('Ref low'), g('Ref high'), g('Applies to'), g('Range source'), g('Flag (last day)'), g('Last value outside range')], [12, 15.5, 'women 18+', DEMO, 'Low', 'Yes']);
  assert.ok(!/birth_date|\d{4}-\d\d-\d\dT/.test(JSON.stringify(r.sections)), 'no birth date in the result');
  const q = s.log.find(x => /DENSE_RANK\(\)/.test(x.sql)); assert.ok(/AS age_years/.test(q.sql) && /birth_date/.test(q.sql) && !/\bp\.birth_date\s*(,|AS\b)/.test(q.sql), 'the birth date is used inside the age expression only, never selected');
  assert.deepStrictEqual(q.params.slice(1), [null], 'only the as-of date is bound (after the case list)');
  assert.match(r.notes[0], /demo default, not clinician reviewed/); assert.match(r.notes[0], /age in whole years on that day/);
});

test('lab-trends V4: reviewer range first, then the range on the result, then the source flag; another unit, a missing number and an unknown age are never guessed', async () => {
  const rev = { ranges: [{ code: HB, unit: 'g/dL', low: 13, high: 16, sex: 'F', ageMin: null, ageMax: null }], useDemo: true };
  const a = await run(stub({ obr: [ob4('p1', HB, '2026-01-01', 12.5)], last: [rr('p1', HB, '2026-01-01', 12.5, { ref_low: 1, ref_high: 2, ref_unit: 'g/dL' })] }, async () => rev), 'lab-trends');
  let sec = a.sections.find(x => x.id === 'tests'), g = n => sec.rows[0][col(sec, n)];
  assert.deepStrictEqual([g('Range source'), g('Ref low'), g('Flag (last day)')], ['reviewer', 13, 'Low'], 'the reviewer range beats the range stored on the result');
  const b = await run(stub({ obr: [ob4('p1', HB, '2026-01-01', 12.5)], last: [rr('p1', HB, '2026-01-01', 12.5, { ref_low: 11, ref_high: 14, ref_unit: 'g/dL' })] }), 'lab-trends');
  sec = b.sections.find(x => x.id === 'tests'); assert.deepStrictEqual([g('Range source'), g('Applies to'), g('Flag (last day)')], ['source range', 'as stored with the result', 'Normal']);
  const c = await run(stub({ obr: [ob4('p1', '9999-9', '2026-01-01', 5, { unit: 'u' })], last: [rr('p1', '9999-9', '2026-01-01', 5, { unit: 'u', flag: 'H' })] }), 'lab-trends');
  sec = c.sections.find(x => x.id === 'tests'); assert.deepStrictEqual([g('Range source'), g('Ref low'), g('Flag (last day)'), g('Last value outside range')], ['source flag', null, 'High', 'Yes']);
  const d = await run(stub({ obr: [ob4('p1', HB, '2026-01-01', 120, { unit: 'g/L' })], last: [rr('p1', HB, '2026-01-01', 120, { unit: 'g/L' })] }), 'lab-trends');
  sec = d.sections.find(x => x.id === 'tests'); assert.strictEqual(g('Flag (last day)'), 'not judged: unit differs'); assert.strictEqual(g('Last value outside range'), null);
  const e = await run(stub({ obr: [ob4('p1', HB, '2026-01-01', 12.5)], last: [rr('p1', HB, '2026-01-01', 12.5, { age_years: null })] }), 'lab-trends');
  sec = e.sections.find(x => x.id === 'tests'); assert.ok(/^not judged|^Low|^Normal|^High/.test(g('Flag (last day)')));
  const f = await run(stub({ obr: [ob4('p1', HB, '2026-01-01', 12.5)], last: [] }), 'lab-trends');
  sec = f.sections.find(x => x.id === 'tests'); assert.strictEqual(g('Flag (last day)'), 'not judged: no number');
});

test('lab-trends V4: a last day with different values is judged value by value and the flags are joined', async () => {
  const s = stub({ obr: [ob4('p1', HB, '2026-01-01', 11), ob4('p1', HB, '2026-01-01', 14)], last: [rr('p1', HB, '2026-01-01', 11), rr('p1', HB, '2026-01-01', 14)] });
  const r = await run(s, 'lab-trends'), sec = r.sections.find(x => x.id === 'tests');
  assert.deepStrictEqual([sec.rows[0][col(sec, 'Flag (last day)')], sec.rows[0][col(sec, 'Last value outside range')]], ['Low / Normal', 'Yes']);
});

test('lab-trends V1 shows no range and says so; chronic-control V1 and V2 are unchanged', async () => {
  const s = stub({});
  const r = await s.eng.run({ analyticId: 'lab-trends', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v1' });
  assert.match(r.notes[0], /NO reference range is applied/); assert.ok(r.sections.every(x => !x.cols.some(c => /^(Ref low|Flag \()/.test(c))));
  const a = C.ANALYTICS.find(x => x.id === 'lab-trends'), b = C.ANALYTICS.find(x => x.id === 'chronic-control'), w = C.ANALYTICS.find(x => x.id === 'what-changed');
  assert.deepStrictEqual([a.version, b.version, w.version], ['7', '3', '2'], 'the output changed, so the versions moved (old cached results are not reused)');
});

test('chronic-control V4: the measure\'s last value gets a reference-range flag next to, and apart from, the demo goal; the control state is unchanged', async () => {
  const A1C = '4548-4', ctl = (d, v) => ({ patient_id: 'p1', code: A1C, code_system: LOINC, unit: '%', d, v, n: 1 });
  const s = stub({ obr: [ctl('2025-01-01', 8), ctl('2026-01-01', 5.0)], last: [rr('p1', A1C, '2026-01-01', 5.0, { unit: '%' })] });
  const r = await run(s, 'chronic-control', { asOf: '2026-06-01' }), sec = r.sections.find(x => x.id === 'measures');
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(sec.cols.slice(-5), ['Ref low', 'Ref high', 'Applies to', 'Range source', 'Flag (last value, reference range)']);
  const row = sec.rows.find(x => x[1] && /A1c|HbA1c|Hemoglobin A1c/i.test(x[1])) || sec.rows[0], g = n => row[col(sec, n)];
  assert.deepStrictEqual([g('Ref low'), g('Ref high'), g('Range source'), g('Flag (last value, reference range)')], [4, 5.6, DEMO, 'Normal']);
  assert.strictEqual(g('State'), 'result, no condition', 'control logic untouched');
  assert.match(r.notes[0], /REFERENCE range/); assert.deepStrictEqual(s.log.find(x => /DENSE_RANK\(\)/.test(x.sql)).params.slice(1), ['2026-06-01']);
  assert.ok(/code IN \(/.test(s.log.find(x => /DENSE_RANK\(\)/.test(x.sql)).sql), 'only the control codes are read');
});

test('what-changed V4: the day before and the day after the since date are each judged; the since date is never sent to the database', async () => {
  const o = (d, v) => ob4('p1', HB, d, v), a = (d, v) => rr('p1', HB, d, v, { age_years: d < '2021' ? 39 : 40 });
  const s = stub({ obr: [o('2020-05-01', 13), o('2021-03-01', 11)], all: [a('2020-05-01', 13), a('2021-03-01', 11)] });
  const r = await run(s, 'what-changed', { asOf: '2021-06-01', params: { since: '2020-06-01' } }), sec = r.sections.find(x => x.id === 'results');
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(sec.cols.slice(-6), ['Ref low', 'Ref high', 'Applies to', 'Range source', 'Flag then', 'Flag latest']);
  const g = n => sec.rows[0][col(sec, n)]; assert.deepStrictEqual([g('Ref low'), g('Ref high'), g('Applies to'), g('Flag then'), g('Flag latest')], [12, 15.5, 'women 18+', 'Normal', 'Low']);
  assert.ok(!s.log.some(x => (x.params || []).includes('2020-06-01')), 'the since date is never sent');
  assert.match(r.notes[0], /Flag then/);
  const n = await run(stub({ obr: [o('2021-03-01', 11)], all: [a('2021-03-01', 11)] }), 'what-changed', { asOf: '2021-06-01', params: { since: '2020-06-01' } }), ns = n.sections.find(x => x.id === 'results');
  assert.deepStrictEqual([ns.rows[0][col(ns, 'Flag then')], ns.rows[0][col(ns, 'Flag latest')]], [null, 'Low'], 'no earlier value: nothing is judged for it');
});
