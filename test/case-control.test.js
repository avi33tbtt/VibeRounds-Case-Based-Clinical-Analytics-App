'use strict';
// Checks for row D4b: case-catalog.js, analytic 5 "Chronic disease control" in V1, V2 and V4. Stub pool only (no real-database test in this row).
// Demo thresholds are OFF unless params.demoThresholds is true (CD-8).
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const L = T.LABS, LOINC = T.SYSTEMS.loinc, SNOMED = T.SYSTEMS.snomed, DM = T.CONDITIONS.diabetes.code, HTN = T.CONDITIONS.hypertension.code;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const lab2 = (id, code, v, o = {}) => ({ patient_id: id, code, code_system: LOINC, unit: '%', v, n: 1, ...o });
const lab4 = (id, code, d, v, o = {}) => ({ patient_id: id, code, code_system: LOINC, unit: '%', d, v, n: 1, ...o });
const dx2 = (id, code, n = 1) => ({ patient_id: id, code, code_system: SNOMED, n });
const dx4 = (id, code, o = {}) => ({ patient_id: id, code, code_system: SNOMED, n_asof: 1, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: '2020-01-05', last_date: '2020-01-05', ...o });
const txt = (id, label, n = 1) => ({ patient_id: id, label, source: 'name', n });

function stub({ p = P, dx = [], dx4rows = [], dx1 = [], ob2 = [], ob4 = [], ob1 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM dx GROUP BY 1, 2, 3/.test(sql)) return { rows: dx1 };
    if (/n_asof/.test(sql)) return { rows: dx4rows };
    if (/ FROM dx GROUP BY patient_id, code, code_system ORDER BY/.test(sql)) return { rows: dx };
    if (/ FROM ob GROUP BY 1, 2, 3/.test(sql)) return { rows: ob1 };
    if (/AS d, value::float8 AS v/.test(sql)) return { rows: ob4 };
    if (/value::float8 AS v, COUNT/.test(sql)) return { rows: ob2 };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'chronic-control', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const row = (r, sec, id, label) => r.sections.find(s => s.id === sec).rows.find(x => x[0] === id && x[1].includes(label));

test('registered with V1, V2 and V4; only V1 asks for the text columns (V4 asks for the source range only); the three demo measures are read from the dictionary', () => {
  const a = C.ANALYTICS.find(x => x.id === 'chronic-control');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.deepStrictEqual(a.text, ['v1']); assert.deepStrictEqual(a.ranges, ['v4']); assert.deepStrictEqual(a.enrich, ['dx', 'ob']);   // V4 reads the source range, which the views give only with the text option
  assert.deepStrictEqual(C.MEASURES.map(m => [m.key, m.lab.code, m.goal, m.poor]), Object.entries(T.CONTROL_MEASURES).map(([k, m]) => [k, T.LABS[m.lab].code, m.goalBelow, m.poorAtOrAbove]));
});

test('V2 with thresholds off (default): counts and lowest/highest only, no goal columns, no status word; other units counted and not read', async () => {
  const s = stub({ dx: [dx2('p1', DM, 2), dx2('p1', HTN), dx2('outsider', DM)], ob2: [lab2('p1', L.hba1c.code, 6.5), lab2('p1', L.hba1c.code, 7.5, { n: 2 }), lab2('p1', L.hba1c.code, 9.5), lab2('p1', L.hba1c.code, 48, { unit: 'mmol/mol' }), lab2('p1', L.hba1c.code, 7, { unit: null }),
    lab2('p2', L.sbp.code, 150, { unit: 'mm[Hg]' }), lab2('p1', L.hba1c.code, 5, { code_system: 'http://example.org/local' })] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'measures']);
  assert.ok(!r.sections[1].cols.some(c => /oal|oor/.test(c)), 'no goal columns when off');
  assert.deepStrictEqual(row(r, 'measures', 'p1', 'HbA1c'), ['p1', T.CONTROL_MEASURES.diabetes_hba1c.label, 2, 4, 6.5, 9.5, 2, 'condition and result']);
  assert.strictEqual(r.sections[1].rows.find(x => x[0] === 'p1' && /systolic/.test(x[1])).at(-1), 'condition, no result');
  assert.strictEqual(r.sections[1].rows.find(x => x[0] === 'p2').at(-1), 'result, no condition');
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 1, 1, 0, 2], ['p2', 0, 0, 1, 0]]);
  assert.match(r.notes[0], /^V2 uses codes only.*no "last" result.*OFF \(CD-8\).*demo thresholds setting on/); assert.ok(r.notes.includes('p1: 2 result record(s) are in another unit or have none, so they are counted but not read.'));
  assert.ok(!JSON.stringify(r).includes('outsider') && !/goal met|poor/.test(JSON.stringify(r.sections)), 'no status without the switch');
});

test('V2 with demoThresholds true adds goal counts (met below goal, not met, poor at or above the poor limit); a bad value is a 400', async () => {
  const s = () => stub({ dx: [dx2('p1', DM)], ob2: [lab2('p1', L.hba1c.code, 6.9), lab2('p1', L.hba1c.code, 7), lab2('p1', L.hba1c.code, 8.9, { n: 2 }), lab2('p1', L.hba1c.code, 9)] });
  const r = await s().eng.run(req({ params: { demoThresholds: true } })); const m = r.sections[1];
  assert.deepStrictEqual(m.cols.slice(6, 9), ['Goal met (records)', 'Goal not met (records)', 'Poor (records)']);
  assert.deepStrictEqual(m.rows[0].slice(2, 9), [1, 5, 6.9, 9, 1, 3, 1], 'edges: 6.9 met, 7 and 8.9 not met, 9 poor');
  assert.match(r.notes[0], /DEMO thresholds are ON.*goal met below 7, poor at or above 9/);
  for (const bad of ['yes', 1, 0, [], {}]) await assert.rejects(s().eng.run(req({ params: { demoThresholds: bad } })), e => e.status === 400 && e.code === 'BAD_REQUEST', JSON.stringify(bad));
});

test('V4: last value, last day, months to as-of, goal status only when on; after as-of, undated and other units are counted, not used', async () => {
  const mk = () => stub({ dx4rows: [dx4('p1', DM, { n_asof: 2, first_date: '2019-03-01' }), dx4('p1', DM, { n_asof: 0, n_undated: 1, first_date: null })],
    ob4: [lab4('p1', L.hba1c.code, '2024-01-10', 9.5), lab4('p1', L.hba1c.code, '2024-06-10', 6.5), lab4('p1', L.hba1c.code, '2024-06-10', 7.5), lab4('p1', L.hba1c.code, '2024-12-01', 6.8),
      lab4('p1', L.hba1c.code, '2025-06-01', 9.9), lab4('p1', L.hba1c.code, null, 5), lab4('p1', L.hba1c.code, '2024-05-01', 50, { unit: 'mmol/mol' }), lab4('p1', L.hba1c.code, '2024-02-30', 5)] });
  const r = await mk().eng.run(req({ mode: 'v4', asOf: '2025-01-01' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const m = r.sections[1]; assert.ok(!m.cols.some(c => /demo goal/.test(c)));
  assert.deepStrictEqual(m.rows[0].slice(0, 14), ['p1', T.CONTROL_MEASURES.diabetes_hba1c.label, 2, '2019-03-01', 1, 3, '2024-01-10', '2024-12-01', 6.8, 1, 1, 2, 1, 'condition and result'], 'after as-of 1; undated 1 plus one unreal date; other unit 1');
  const on = await mk().eng.run(req({ mode: 'v4', asOf: '2025-01-01', params: { demoThresholds: true } })); const o = on.sections[1];
  assert.deepStrictEqual(o.rows[0].slice(10, 12), ['goal met', 1], 'last 6.8 meets the goal; of the 3 days only 2024-12-01 does (the mean of 6.5 and 7.5 is 7, not met)');
});

test('V4 without an as-of date gives no months and leaves nothing out as late; V4 never shows an undated condition as dated', async () => {
  const s = stub({ dx4rows: [dx4('p2', HTN, { n_asof: 0, n_undated: 2, first_date: null })], ob4: [lab4('p2', L.sbp.code, '2024-03-01', 150, { unit: 'mm[Hg]' }), lab4('p2', L.sbp.code, '2030-01-01', 120, { unit: 'mm[Hg]' })] });
  const r = await s.eng.run(req({ mode: 'v4' })); const x = r.sections[1].rows.find(y => y[0] === 'p2');
  assert.deepStrictEqual([x[2], x[3], x[4], x[5], x[8], x[9]], [0, null, 2, 2, 120, null]); assert.match(r.notes[0], /No as-of date was given.*months since the last test cannot be given/);
});

test('V1 reads text only: condition and test found by dictionary words, written numbers as written, negation left out, no codes or dates in the queries', async () => {
  const s = stub({ dx1: [txt('p1', 'type 2 diabetes', 2), txt('p1', 'no diabetes in family', 1), txt('p2', 'hypertension')], ob1: [txt('p1', 'hba1c 8.2 %'), txt('p1', 'a1c 6.5'), txt('p1', 'no hba1c done'), txt('p1', 'a1c 50 mmol/l'), txt('p2', 'systolic 150')] });
  const r = await s.eng.run(req({ mode: 'v1', params: { demoThresholds: true } })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const d = r.sections[1].rows.find(x => x[0] === 'p1' && /HbA1c/.test(x[1]));
  assert.deepStrictEqual(d.slice(2, 6), [2, 3, 3, '50 mmol/l; 6.5; 8.2 %']); assert.deepStrictEqual(d.slice(6, 10), [1, 1, 0, 1], '6.5 met; 8.2 % not met; 50 mmol/l is another unit, counted not compared');
  assert.strictEqual(r.sections[1].rows.find(x => x[0] === 'p2' && /systolic/.test(x[1])).at(-1), 'condition and result');
  assert.match(r.notes[0], /^V1 reads text only.*no "last" result/);
  const qs = s.log.map(x => x.sql).filter(x => /AS label/.test(x)); assert.strictEqual(qs.length, 2); for (const q of qs) assert.ok(!/code|_date|json_content/.test(q.slice(q.lastIndexOf(') SELECT '))), 'no code and no date read in V1');
});

test('V2 query reads no raw FHIR and its dictionary codes are constants; unknown cases and more than 2000 rows are reported', async () => {
  const s = stub({ p: [], ob2: Array.from({ length: 2001 }, (_, i) => lab2('p1', L.hba1c.code, i)) });
  const r = await s.eng.run(req({ patientIds: ['p1'] })); assert.ok(r.notes.includes('p1: not found in this scope.')); assert.ok(r.notes.includes('Only the first 2000 lab and vital rows are listed; more exist.'));
  const q = s.log.find(x => /value::float8 AS v, COUNT/.test(x.sql)).sql; assert.ok(!/json_content/.test(q.slice(q.lastIndexOf(') SELECT ')))); assert.match(q, /code IN \('[0-9-]+'(, '[0-9-]+')*\)/);
});
