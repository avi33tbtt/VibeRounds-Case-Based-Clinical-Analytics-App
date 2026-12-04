'use strict';
// Checks for plan tasks 2.1-2.10: case-dm-htn.js, analytics `dm2-hba1c-control`, `dm2-treatment`, `dm2-screening`, `dm2-safety` `dm2-complications`, `htn-bp-control`, `htn-treatment`, `htn-safety`, `htn-risk-followup` and `dm2-htn-bundle`. Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');
const T = require('../terminology');

const quiet = [{ patient_id: 'p1' }, { patient_id: 'p2' }];
// Longest matching suffix wins, so one query cannot be answered with another's rows.
const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
function stub(rows = {}) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: quiet };
    const k = keyOf(sql);
    return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return eng;
}
const req = (o = {}) => ({ analyticId: 'dm2-hba1c-control', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const ob = (v, o = {}) => ({ patient_id: 'p1', code: T.LABS.hba1c.code, code_system: T.SYSTEMS.loinc, unit: '%', v, n: 1, ...o });

test('registered in the catalog with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'dm2-hba1c-control');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('V2: counts, lowest and highest; no band unless asked; a case without results says not enough coded data', async () => {
  const rows = { ob2: [ob(6.5), ob(9.5), ob(48, { unit: 'mmol/mol' })] };
  const r = await stub(rows).run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 0, 2, 6.5, 9.5, 1, 'coded results found'], ['p2', 0, 0, null, null, 0, D.NOT_ENOUGH]]);
  assert.ok(!r.sections[1].cols.includes('Band (demo)'));
  const on = await stub(rows).run(req({ params: { demoThresholds: true } }));
  assert.deepStrictEqual(on.sections[1].rows.map(x => x[2]), ['<7.0', '>9.0']);
  await assert.rejects(stub(rows).run(req({ params: { demoThresholds: 'yes' } })), e => e.status === 400);
});

test('V4: latest value, trend and days since the test; later and undated results are counted, not used', async () => {
  const rows = { ob4: [ob(9, { d: '2024-01-01' }), ob(8, { d: '2024-06-01' }), ob(12, { d: '2025-06-01' }), ob(5, { d: null })] };
  const r = await stub(rows).run(req({ mode: 'v4', asOf: '2024-07-01' }));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 0, 2, '2024-06-01', 8, 'falling', 30, 1, 1, 0, 'dated results found']);
});

test('V1: written values are read, a negated mention is not', async () => {
  const rows = { obv1: [{ patient_id: 'p1', label: 'hba1c 8.2 %', n: 1 }, { patient_id: 'p2', label: 'no hba1c 9', n: 1 }] };
  const r = await stub(rows).run(req({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 8.2, '%', 1]]);
  assert.strictEqual(r.sections[0].rows[1].at(-1), 'not enough data in text');
});

const treat = (o = {}) => req({ analyticId: 'dm2-treatment', ...o });
const rx = (code, o = {}) => ({ patient_id: 'p1', code, n: 1, ...o });
const dxRow = code => ({ patient_id: 'p1', code, code_system: D.ICD10, n: 1 });

test('dm2-treatment is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'dm2-treatment');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('dm2-treatment V2: classes, metformin, cardio-renal gap; no coded medication says not enough coded data', async () => {
  const r = await stub({ rx2: [rx('861007'), rx('310488'), rx(null)], dx2: [dxRow('N18.3')] }).run(treat());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 2, 1, 'metformin, sulfonylurea', 'recorded', 'CKD', 'not recorded (gap to review)', 'coded medications found']);
  assert.deepStrictEqual(r.sections[0].rows[1], ['p2', 0, 0, null, null, null, D.NOT_ENOUGH, D.NOT_ENOUGH]);
});

test('dm2-treatment V4: inertia without a change, none with one; no target unless asked', async () => {
  const base = { rx4: [rx('861007', { first: '2023-01-01', last: '2024-06-01' })], pt4: [{ patient_id: 'p1', birth: '1970-01-01' }],
    ob4: [ob(8.2, { d: '2024-01-01' }), ob(8.6, { d: '2024-04-01' })] };
  const run = (rows, params = { demoThresholds: true }) => stub(rows).run(treat({ mode: 'v4', asOf: '2024-12-31', params }));
  const col = (r, name) => r.sections[0].rows[0][r.sections[0].cols.indexOf(name)];
  const a = await run(base); assert.ok(E.validateResult(a).ok, E.validateResult(a).errors.join('; '));
  assert.strictEqual(col(a, 'HbA1c target (%, demo)'), 7); assert.strictEqual(col(a, 'Inertia now (demo)'), 'inertia'); assert.strictEqual(col(a, 'Past inertia pairs (demo)'), 1);
  const b = await run({ ...base, rx4: [...base.rx4, rx('1545653', { first: '2024-05-01', last: '2024-11-01' })] });
  assert.strictEqual(col(b, 'Inertia now (demo)'), 'change recorded');
  const old = await run({ ...base, pt4: [{ patient_id: 'p1', birth: '1940-01-01' }], ob4: [ob(7.5, { d: '2024-01-01' }), ob(7.8, { d: '2024-04-01' })] });
  assert.strictEqual(col(old, 'HbA1c target (%, demo)'), 8); assert.strictEqual(col(old, 'Inertia now (demo)'), 'last two results not both above target');
  assert.strictEqual(col(await run({ ...base, rx4: [] }), 'Inertia now (demo)'), D.NOT_ENOUGH);
  const off = await run(base, {}); assert.ok(!off.sections[0].cols.includes('Inertia now (demo)')); assert.strictEqual(off.sections.filter(s => s.kind !== 'timeline').length, 2);
});

test('dm2-treatment V1: drug names are read from text, a negated mention is not', async () => {
  const r = await stub({ rx1: [{ patient_id: 'p1', label: 'metformin daily', n: 2 }, { patient_id: 'p2', label: 'not on insulin', n: 1 }] }).run(treat({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'metformin', 2]]);
  assert.strictEqual(r.sections[0].rows[1].at(-1), 'not enough data in text');
});

const screen = (o = {}) => req({ analyticId: 'dm2-screening', ...o });
const hit = (code, o = {}) => ({ patient_id: 'p1', code, n: 1, n_undated: 0, ...o });

test('dm2-screening is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'dm2-screening');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('dm2-screening V4: done, overdue, never; a case without coded records says not enough coded data', async () => {
  const rows = { sob4: [hit('9318-7', { last: '2024-06-01' }), hit('33914-3', { last: '2022-01-01' })], spr4: [hit('274795007', { last: '2024-01-15' }), hit(null, { last: '2024-02-01' })] };
  const r = await stub(rows).run(screen({ mode: 'v4', asOf: '2024-07-01', params: { demoThresholds: true } }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 0, 'done within interval', 'overdue', 'done within interval', 'never recorded', 'never recorded', 2, 3, 0, 0, 1, 'coded records found']);
  assert.deepStrictEqual(r.sections[0].rows[1].slice(2, 7), Array(5).fill(D.NOT_ENOUGH));
  const off = await stub(rows).run(screen({ mode: 'v4', asOf: '2024-07-01' }));
  assert.strictEqual(off.sections[0].rows[0][3], 'recorded');
});

test('dm2-screening V2: recorded or not; uncoded procedures only are not assessable', async () => {
  const r = await stub({ sob2: [hit('18262-6'), hit('other')], spr2: [hit(null)] }).run(screen());
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 0, 'not recorded', 'not recorded', D.NOT_ENOUGH, D.NOT_ENOUGH, 'recorded', 1, 2, 2, 0, 1, 'partly assessed']);
});

test('dm2-screening V1: items named in text, a negated mention is not', async () => {
  const r = await stub({ pr1: [{ patient_id: 'p1', label: 'foot exam performed', n: 1 }, { patient_id: 'p1', label: 'no retinal exam', n: 1 }] }).run(screen({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[0].rows[0].slice(3, 5), ['not named', 'named']);
});

const safety = (o = {}) => req({ analyticId: 'dm2-safety', ...o });
const col4 = (r, name, row = 0) => r.sections[0].rows[row][r.sections[0].cols.indexOf(name)];

test('dm2-safety is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'dm2-safety');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('dm2-safety V4: metformin with low eGFR, hypoglycaemia risk and sulfonylurea with CKD are flagged; no flag in a younger case with good eGFR', async () => {
  const base = { rx4: [rx('861007', { first: '2022-01-01', last: '2024-06-01' }), rx('310488', { first: '2023-01-01', last: '2024-06-01' })], pt4: [{ patient_id: 'p1', birth: '1940-01-01' }],
    ob4: [ob(6.2, { d: '2024-03-01' })], egd4: [{ patient_id: 'p1', v: 28, d: '2024-05-01' }], dx4: [dxRow('E16.2')] };
  const run = (rows, params = { demoThresholds: true }) => stub(rows).run(safety({ mode: 'v4', asOf: '2024-07-01', params }));
  const a = await run(base); assert.ok(E.validateResult(a).ok, E.validateResult(a).errors.join('; '));
  assert.strictEqual(col4(a, 'Metformin and eGFR (demo)'), 'contraindicated (eGFR below 30): review now');
  assert.strictEqual(col4(a, 'Hypoglycaemia risk (demo)'), 'risk: HbA1c 6.2% on sulfonylurea, review treatment');
  assert.strictEqual(col4(a, 'Sulfonylurea with CKD (demo)'), 'flag: sulfonylurea with CKD'); assert.strictEqual(col4(a, 'Safety flags (demo)'), 3);
  assert.strictEqual(col4(a, 'Hypoglycaemia coded records'), 1); assert.strictEqual(a.sections[2].rows.length, 3);
  assert.deepStrictEqual(a.sections[0].rows[1].slice(-5), [D.NOT_ENOUGH, D.NOT_ENOUGH, D.NOT_ENOUGH, null, D.NOT_ENOUGH]);
  const fine = await run({ ...base, egd4: [{ patient_id: 'p1', v: 70, d: '2024-05-01' }], pt4: [{ patient_id: 'p1', birth: '1970-01-01' }] });
  assert.deepStrictEqual([col4(fine, 'Metformin and eGFR (demo)'), col4(fine, 'Hypoglycaemia risk (demo)'), col4(fine, 'Sulfonylurea with CKD (demo)'), col4(fine, 'Safety flags (demo)')], ['no flag', 'no flag (not age 75+ or CKD)', 'no flag', 0]);
  const off = await run(base, {}); assert.ok(!off.sections[0].cols.includes('Metformin and eGFR (demo)')); assert.strictEqual(off.sections.length, 2);
  assert.strictEqual(col4(off, 'Latest eGFR'), 28);
});

test('dm2-safety V2: undated eGFR is a prompt only; advanced CKD coded outweighs a higher eGFR; no thresholds, no judgement', async () => {
  const rows = { rx2: [rx('861007'), rx('310488'), rx(null)], dx2: [dxRow('N18.4')], eg2: [{ patient_id: 'p1', v: 41 }] };
  const on = await stub(rows).run(safety({ params: { demoThresholds: true } })); assert.ok(E.validateResult(on).ok, E.validateResult(on).errors.join('; '));
  assert.strictEqual(col4(on, 'Metformin and eGFR (demo, undated)'), 'possible contraindication, undated (advanced CKD coded): review');
  const mid = await stub({ ...rows, dx2: [dxRow('E11.9')] }).run(safety({ params: { demoThresholds: true } }));
  assert.strictEqual(col4(mid, 'Metformin and eGFR (demo, undated)'), 'possible dose review, undated (eGFR 30 to 44)');
  const off = await stub(rows).run(safety()); assert.ok(!off.sections[0].cols.some(c => /demo/.test(c))); assert.strictEqual(col4(off, 'Lowest eGFR recorded (undated)'), 41);
  assert.deepStrictEqual(off.sections[0].rows[1].slice(-1), [D.NOT_ENOUGH]);
});

test('dm2-safety V1: drug, CKD and eGFR are read from text, a negated mention is not', async () => {
  const r = await stub({ rx1: [{ patient_id: 'p1', label: 'metformin daily', n: 2 }, { patient_id: 'p2', label: 'not on insulin', n: 1 }], dx1: [{ patient_id: 'p1', label: 'CKD stage 4', n: 1 }], ob1: [{ patient_id: 'p1', label: 'eGFR 28', n: 1 }] }).run(safety({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 2, 2, 0, 0, 1, 0, 28, 'text read'], ['p2', 1, 0, 0, 0, 0, 0, null, 'text read']]);
});

const compl = (o = {}) => req({ analyticId: 'dm2-complications', ...o });
const lat = (v, d, o = {}) => ({ patient_id: 'p1', v, d, ...o });

test('dm2-complications is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'dm2-complications');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('dm2-complications V4: stages, categories and gaps are judged only with demo thresholds; a case without data says not enough coded data', async () => {
  const rows = { dxd4: [dxRow('I25.10'), dxRow('I10'), dxRow('E11.3'), dxRow('N18.3')], rx4: [rx('617310', { first: '2023-01-01', last: '2022-01-01' })],
    egd4: [lat(50, '2024-05-01')], uc4: [lat(120, '2024-05-01')], ld4: [lat(85, '2024-05-01')], bm4: [lat(32, '2024-05-01')], pt4: [{ patient_id: 'p1', birth: '1960-01-01' }] };
  const run = (params = { demoThresholds: true }) => stub(rows).run(compl({ mode: 'v4', asOf: '2024-07-01', params }));
  const a = await run(); assert.ok(E.validateResult(a).ok, E.validateResult(a).errors.join('; '));
  assert.strictEqual(col4(a, 'Complications coded'), 'CKD, retinopathy, CAD'); assert.strictEqual(col4(a, 'CKD stage by eGFR (demo)'), 'G3a'); assert.strictEqual(col4(a, 'Albuminuria category (demo)'), 'A2');
  assert.strictEqual(col4(a, 'Statin (demo)'), 'not recorded (gap to review: ASCVD coded)'); assert.strictEqual(col4(a, 'ACEi / ARB (demo)'), 'not recorded (gap to review: hypertension or albuminuria)');
  assert.strictEqual(col4(a, 'SGLT2i or GLP1-RA (demo)'), 'not recorded (gap to review)'); assert.strictEqual(col4(a, 'LDL goal (demo)'), 'above goal (goal below 70)');
  assert.strictEqual(col4(a, 'Aspirin (demo)'), 'not recorded (gap to review: ASCVD coded)'); assert.strictEqual(col4(a, 'Gaps to review (demo)'), 5); assert.strictEqual(col4(a, 'Obesity (demo)'), 'yes');
  assert.strictEqual(a.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const off = await run({}); assert.ok(!off.sections[0].cols.some(c => /demo/.test(c))); assert.strictEqual(col4(off, 'Latest eGFR'), 50); assert.strictEqual(col4(off, 'Latest UACR (mg/g)'), 120);
});

test('dm2-complications V4: a younger case without ASCVD, treated, at goal has no gaps', async () => {
  const rows = { dxd4: [dxRow('E11.9')], rx4: ['617310', '314077', '1545653'].map(c => rx(c, { first: '2023-01-01', last: '2024-06-01' })), egd4: [lat(95, '2024-05-01')], uc4: [lat(10, '2024-05-01')], ld4: [lat(90, '2024-05-01')], pt4: [{ patient_id: 'p1', birth: '1985-01-01' }] };
  const r = await stub(rows).run(compl({ mode: 'v4', asOf: '2024-07-01', params: { demoThresholds: true } }));
  assert.deepStrictEqual([col4(r, 'CKD stage by eGFR (demo)'), col4(r, 'Albuminuria category (demo)'), col4(r, 'Statin (demo)'), col4(r, 'ACEi / ARB (demo)'), col4(r, 'LDL goal (demo)'), col4(r, 'Aspirin (demo)'), col4(r, 'Gaps to review (demo)')],
    ['G1', 'A1', 'recorded', 'recorded', 'at goal (below 100)', 'no flag', 0]);
});

test('dm2-complications V2: worst undated values; age-based statin rule and LDL need dates; no coded data says not enough coded data', async () => {
  const rows = { dx2: [dxRow('N18.4'), dxRow('I63.9')], rx2: [rx('243670'), rx(null)], eg2: [{ patient_id: 'p1', v: 22 }], uc2: [{ patient_id: 'p1', v: 400 }] };
  const r = await stub(rows).run(compl({ params: { demoThresholds: true } })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.strictEqual(col4(r, 'CKD stage by eGFR (demo, undated)'), 'G4'); assert.strictEqual(col4(r, 'Albuminuria category (demo, undated)'), 'A3');
  assert.strictEqual(col4(r, 'LDL goal (demo)'), 'needs dates: V4'); assert.strictEqual(col4(r, 'Aspirin (demo)'), 'recorded (secondary prevention)');
  assert.strictEqual(col4(r, 'Statin (demo)'), 'not recorded (gap to review: ASCVD coded)'); assert.strictEqual(r.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const off = await stub(rows).run(compl()); assert.ok(!off.sections[0].cols.some(c => /demo/.test(c)));
});

test('dm2-complications V1: complications and drugs are read from text, a negated mention is not', async () => {
  const r = await stub({ dx1: [{ patient_id: 'p1', label: 'diabetic retinopathy', n: 1 }, { patient_id: 'p2', label: 'no CKD', n: 1 }], rx1: [{ patient_id: 'p1', label: 'atorvastatin 20', n: 1 }], ob1: [{ patient_id: 'p1', label: 'eGFR 55', n: 1 }] }).run(compl({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 'retinopathy', 'statin', 55, 'text read'], ['p2', 'none named', null, null, 'text read']]);
});

const bpReq = (o = {}) => req({ analyticId: 'htn-bp-control', ...o });
const bp = (code, v, d, o = {}) => ({ patient_id: 'p1', code, code_system: T.SYSTEMS.loinc, unit: 'mm[Hg]', v, n: 1, ...(d ? { d } : {}), ...o });
const sbp = (v, d, o) => bp(T.LABS.sbp.code, v, d, o), dbp = (v, d, o) => bp(T.LABS.dbp.code, v, d, o);

test('htn-bp-control is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'htn-bp-control');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('htn-bp-control V4: latest, mean of last 3, trend, stage, goal, share at goal and time to control; no judgement unless asked', async () => {
  const rows = { dx4: [dxRow('I10')], bp4: [sbp(150, '2024-01-01'), dbp(95, '2024-01-01'), sbp(138, '2024-03-01'), dbp(84, '2024-03-01'), sbp(126, '2024-05-01'), dbp(76, '2024-05-01'), sbp(170, '2024-06-01'), sbp(99, '2025-01-01'), dbp(60, '2025-01-01')] };
  const run = (params = { demoThresholds: true }) => stub(rows).run(bpReq({ mode: 'v4', asOf: '2024-07-01', params }));
  const a = await run(); assert.ok(E.validateResult(a).ok, E.validateResult(a).errors.join('; '));
  assert.deepStrictEqual(a.sections[0].rows[0], ['p1', 1, 3, '2024-05-01', 126, 76, 138, 85, 'falling', 61, 1, 2, 0, 0, '130/80', 'elevated', 'yes', 'no', 33, 121, 'dated pairs found']);
  assert.strictEqual(col4(a, 'Goal used (mmHg)'), '130/80');
  assert.strictEqual(a.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const wide = await run({ demoThresholds: true, bpGoal: '140/90' }); assert.strictEqual(col4(wide, 'Readings at goal (%, demo)'), 67);
  const off = await run({}); assert.ok(!off.sections[0].cols.some(c => /demo/.test(c))); assert.strictEqual(col4(off, 'Latest systolic'), 126);
  await assert.rejects(run({ bpGoal: '120/70' }), e => e.status === 400);
});

test('htn-bp-control V2: counts, lowest and highest, shares counted separately; units other than mm[Hg] are not read', async () => {
  const rows = { dx2: [dxRow('I10')], bp2: [sbp(150), sbp(120), dbp(70), sbp(1, null, { unit: 'kPa' })] };
  const r = await stub(rows).run(bpReq({ params: { demoThresholds: true } })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 1, 2, 1, 120, 150, 70, 70, 1, 50, 100, 'coded results found']);
  assert.strictEqual(r.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
});

test('htn-bp-control V1: pairs and systolic / diastolic words are read from text, a negated mention is not', async () => {
  const r = await stub({ dx1: [{ patient_id: 'p1', label: 'hypertension', n: 1 }], obv1: [{ patient_id: 'p1', label: 'BP 150/92', n: 2 }, { patient_id: 'p1', label: 'systolic 128', n: 1 }, { patient_id: 'p2', label: 'no bp 160/100', n: 1 }] }).run(bpReq({ mode: 'v1', params: { demoThresholds: true } }));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 1, 3, 128, 150, 92, 92, 'values written in text'], ['p2', 0, 0, null, null, null, null, 'not enough data in text']]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 150, 92, 'no', 2]]);
});

const htnT = (o = {}) => req({ analyticId: 'htn-treatment', ...o });

test('htn-treatment is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'htn-treatment');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('htn-treatment V2: classes, count, dual blockade only when asked; no coded medication says not enough coded data', async () => {
  const rows = { dx2: [dxRow('I10')], rx2: [rx('314077'), rx('979492'), rx('197361'), rx(null)] };
  const r = await stub(rows).run(htnT()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 1, 3, 1, 'ACE inhibitor, ARB, calcium channel blocker', 3, 'coded medications found']);
  assert.deepStrictEqual(r.sections[0].rows[1], ['p2', 0, 0, 0, null, null, D.NOT_ENOUGH]);
  const on = await stub(rows).run(htnT({ params: { demoThresholds: true } })); assert.strictEqual(on.sections[0].rows[0][6], 'yes'); assert.strictEqual(on.sections[0].rows[1][6], D.NOT_ENOUGH);
});

test('htn-treatment V4: resistant hypertension and inertia; a drug change within the window is a response; no judgement unless asked', async () => {
  const drug = (c, first, last = '2024-06-01') => rx(c, { first, last });
  const bpRows = [['2024-01-01', 150, 92], ['2024-03-01', 148, 90]].flatMap(([d, s, dd]) => [sbp(s, d), dbp(dd, d)]);
  const base = { rx4: [drug('314077', '2022-01-01'), drug('197361', '2022-01-01'), drug('310798', '2022-01-01')], bp4: bpRows, dx4: [dxRow('I10')] };
  const run = (rows, params = { demoThresholds: true }) => stub(rows).run(htnT({ mode: 'v4', asOf: '2024-12-31', params }));
  const a = await run(base); assert.ok(E.validateResult(a).ok, E.validateResult(a).errors.join('; '));
  assert.strictEqual(col4(a, 'Number of classes'), 3); assert.strictEqual(col4(a, 'Resistant hypertension (demo)'), 'resistant: 3 classes incl. a diuretic, latest 148/90, review');
  assert.strictEqual(col4(a, 'Inertia now (demo)'), 'inertia'); assert.strictEqual(col4(a, 'Past inertia pairs (demo)'), 1); assert.strictEqual(col4(a, 'Dual RAAS blockade (demo)'), 'no flag');
  assert.strictEqual(a.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const changed = await run({ ...base, rx4: [...base.rx4, drug('866427', '2024-04-15')] }); assert.strictEqual(col4(changed, 'Inertia now (demo)'), 'change recorded');
  const two = await run({ ...base, rx4: base.rx4.slice(0, 2) }); assert.strictEqual(col4(two, 'Resistant hypertension (demo)'), 'no (fewer than 3 classes)');
  const dual = await run({ ...base, rx4: [...base.rx4, drug('979492', '2022-01-01')] }); assert.strictEqual(col4(dual, 'Dual RAAS blockade (demo)'), 'flag: ACEi and ARB together, review');
  const off = await run(base, {}); assert.ok(!off.sections[0].cols.some(c => /demo/.test(c))); assert.strictEqual(off.sections.filter(s => s.kind !== 'timeline').length, 2);
});

test('htn-treatment V1: drug names are read from text, a negated mention is not', async () => {
  const r = await stub({ rx1: [{ patient_id: 'p1', label: 'lisinopril 10 and hydrochlorothiazide', n: 2 }, { patient_id: 'p2', label: 'not on amlodipine', n: 1 }] }).run(htnT({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'ACE inhibitor', 2], ['p1', 'thiazide', 2]]);
  assert.strictEqual(r.sections[0].rows[1].at(-1), 'no antihypertensive named');
});

const hsReq = (o = {}) => req({ analyticId: 'htn-safety', ...o });
const lab4 = (code, unit, v, d) => ({ patient_id: 'p1', code, unit, v, d, n: 1 });
const K4 = (v, d) => lab4('2823-3', 'mmol/L', v, d), NA4 = (v, d) => lab4('2951-2', 'mmol/L', v, d), EG4 = (v, d) => lab4(T.LABS.egfr.code, T.LABS.egfr.unit, v, d), CR4 = (v, d) => lab4(T.LABS.creatinine.code, T.LABS.creatinine.unit, v, d);

test('htn-safety is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'htn-safety');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('htn-safety V4: monitoring, hyperkalaemia, eGFR fall, thiazide with low sodium and beta blocker with asthma are flagged; nothing without thresholds', async () => {
  const drug = (c, first, last = '2024-06-01') => rx(c, { first, last });
  const rows = { rx4: [drug('314077', '2024-01-01'), drug('310798', '2023-01-01'), drug('866427', '2023-01-01')], dx4: [dxRow('J45.909')], obc4: [{ patient_id: 'p1', n: 5 }],
    hl4: [EG4(80, '2023-12-01'), K4(4.4, '2023-12-01'), K4(5.9, '2024-02-10'), EG4(50, '2024-02-10'), NA4(131, '2024-05-01')] };
  const run = (r, params = { demoThresholds: true }) => stub(r).run(hsReq({ mode: 'v4', asOf: '2024-07-01', params }));
  const a = await run(rows); assert.ok(E.validateResult(a).ok, E.validateResult(a).errors.join('; '));
  const c = n => col4(a, n);
  assert.strictEqual(c('First ACEi / ARB record'), '2024-01-01'); assert.strictEqual(c('Potassium after start (demo)'), 'done (2024-02-10)'); assert.strictEqual(c('Creatinine or eGFR after start (demo)'), 'done (2024-02-10)');
  assert.strictEqual(c('Hyperkalaemia after start (demo)'), 'flag: potassium 5.9 on 2024-02-10 after the start, review'); assert.strictEqual(c('eGFR fall after start (demo)'), 'flag: eGFR fell 37.5% (80 to 50), review');
  assert.strictEqual(c('Thiazide with low sodium (demo)'), 'flag: sodium 131 on a thiazide, review'); assert.strictEqual(c('Beta blocker with asthma / COPD (demo)'), 'flag: beta blocker with asthma / COPD, review'); assert.strictEqual(c('Safety flags (demo)'), 4);
  assert.strictEqual(a.sections[2].rows.length, 6); assert.strictEqual(a.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const gap = await run({ ...rows, hl4: [EG4(80, '2023-12-01')] }); assert.strictEqual(col4(gap, 'Potassium after start (demo)'), 'not done in window: gap to review');
  const none = await run({ ...rows, hl4: [], obc4: [] }); assert.strictEqual(col4(none, 'Potassium after start (demo)'), D.NOT_ENOUGH);
  const off = await run(rows, {}); assert.ok(!off.sections[0].cols.some(x => /demo/.test(x))); assert.strictEqual(col4(off, 'Latest potassium'), 5.9); assert.strictEqual(off.sections.length, 2);
});

test('htn-safety V2: undated potassium and sodium are prompts only; no coded medication says not enough coded data', async () => {
  const rows = { rx2: [rx('314077'), rx('310798')], hl2: [{ patient_id: 'p1', code: '2823-3', lo: 4, hi: 6 }, { patient_id: 'p1', code: '2951-2', lo: 130, hi: 140 }], dx2: [dxRow('I10')] };
  const r = await stub(rows).run(hsReq({ params: { demoThresholds: true } })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.strictEqual(col4(r, 'Hyperkalaemia on ACEi / ARB (demo, undated)'), 'possible hyperkalaemia, undated (highest 6)'); assert.strictEqual(col4(r, 'Thiazide with low sodium (demo, undated)'), 'possible low sodium on thiazide, undated (lowest 130)');
  assert.strictEqual(col4(r, 'Beta blocker with asthma / COPD (demo)'), 'beta blocker not recorded'); assert.strictEqual(r.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  assert.ok(!(await stub(rows).run(hsReq())).sections[0].cols.some(x => /demo/.test(x)));
});

test('htn-safety V1: drugs, asthma / COPD and written labs are read from text, a negated mention is not', async () => {
  const r = await stub({ rx1: [{ patient_id: 'p1', label: 'lisinopril 10', n: 1 }, { patient_id: 'p2', label: 'not on metoprolol', n: 1 }], dx1: [{ patient_id: 'p1', label: 'asthma', n: 1 }], ob1: [{ patient_id: 'p1', label: 'potassium 5.8', n: 1 }, { patient_id: 'p1', label: 'sodium 133', n: 1 }] }).run(hsReq({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 1, 0, 0, 0, 1, 5.8, 133, null, 'text read'], ['p2', 0, 0, 0, 0, 0, null, null, null, 'text read']]);
});

const rfReq = (o = {}) => req({ analyticId: 'htn-risk-followup', ...o });

test('htn-risk-followup is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'htn-risk-followup');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('htn-risk-followup V4: findings, latest values, BP at encounters and missed follow-up; no judgement unless asked', async () => {
  const rows = { dxd4: [dxRow('I51.7'), dxRow('I48.91'), dxRow('N18.3')], bp4: [sbp(150, '2024-01-01'), dbp(95, '2024-01-01')], egd4: [{ patient_id: 'p1', v: 55, d: '2024-01-01' }], uc4: [{ patient_id: 'p1', v: 350, d: '2024-01-01' }],
    ld4: [{ patient_id: 'p1', v: 118, d: '2024-01-01' }], bm4: [{ patient_id: 'p1', v: 31, d: '2024-01-01' }], sm4: [{ patient_id: 'p1', n: 2, d: '2023-06-01' }],
    en4: [{ patient_id: 'p1', d: '2024-05-01', bp: false }, { patient_id: 'p1', d: '2024-03-01', bp: true }, { patient_id: 'p1', d: '2024-01-01', bp: true }] };
  const run = (params = { demoThresholds: true }) => stub(rows).run(rfReq({ mode: 'v4', asOf: '2024-07-01', params }));
  const a = await run(); assert.ok(E.validateResult(a).ok, E.validateResult(a).errors.join('; '));
  const c = n => col4(a, n);
  assert.strictEqual(c('Target-organ findings coded'), 'CKD, LVH, AF'); assert.strictEqual(c('Days since latest BP'), 182); assert.strictEqual(c('Of these with a BP on the day'), 2);
  assert.strictEqual(c('CKD stage by eGFR (demo)'), 'G3a'); assert.strictEqual(c('Albuminuria category (demo)'), 'A3'); assert.strictEqual(c('Obesity (demo)'), 'yes');
  assert.strictEqual(c('Expected BP interval (days, demo)'), 90); assert.strictEqual(c('Missed follow-up (demo)'), 'overdue by 92 days (expected within 90)');
  assert.strictEqual(a.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const off = await run({}); assert.ok(!off.sections[0].cols.some(x => /demo/.test(x))); assert.strictEqual(col4(off, 'Latest LDL (mg/dL)'), 118); assert.strictEqual(col4(off, 'Smoking-status records'), 2);
});

test('htn-risk-followup V2: undated worst values and counts; V1: findings read from text', async () => {
  const r = await stub({ dx2: [dxRow('I50.9')], eg2: [{ patient_id: 'p1', v: 25 }], uc2: [{ patient_id: 'p1', v: 40 }], sm2: [{ patient_id: 'p1', n: 3 }], en2: [{ patient_id: 'p1', n: 7 }] }).run(rfReq({ params: { demoThresholds: true } }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 'HF', 25, 40, 3, 7, 'G4', 'A2', 'coded data found']); assert.strictEqual(r.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const t = await stub({ dx1: [{ patient_id: 'p1', label: 'left ventricular hypertrophy', n: 1 }, { patient_id: 'p2', label: 'no stroke', n: 1 }], ob1: [{ patient_id: 'p1', label: 'LDL 140', n: 1 }, { patient_id: 'p1', label: 'current smoker', n: 1 }] }).run(rfReq({ mode: 'v1' }));
  assert.deepStrictEqual(t.sections[0].rows, [['p1', 'LVH', null, null, 140, null, 1, 'text read'], ['p2', 'none named', null, null, null, null, 0, 'text read']]);
});

const buReq = (o = {}) => req({ analyticId: 'dm2-htn-bundle', ...o });

test('dm2-htn-bundle is registered with V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'dm2-htn-bundle');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']);
});

test('dm2-htn-bundle V4: ABCS, renal-cardiac checks and ordered gaps; nothing judged unless asked', async () => {
  const drug = (c, last = '2024-06-01') => rx(c, { first: '2022-01-01', last });
  const rows = { dx4: [dxRow('E11.9'), dxRow('I10'), dxRow('N18.3')], rx4: [drug('861007')], pt4: [{ patient_id: 'p1', birth: '1960-01-01' }], ob4: [ob(8.4, { d: '2024-03-01' })],
    bp4: [sbp(152, '2024-03-02'), dbp(92, '2024-03-02')], ld4: [{ patient_id: 'p1', v: 120, d: '2024-03-01' }], uc4: [{ patient_id: 'p1', v: 90, d: '2022-01-01' }], egd4: [{ patient_id: 'p1', v: 50, d: '2024-03-01' }], sm4: [{ patient_id: 'p1', n: 1, d: '2023-01-01' }] };
  const run = (r, params = { demoThresholds: true }) => stub(r).run(buReq({ mode: 'v4', asOf: '2024-07-01', params }));
  const a = await run(rows); assert.ok(E.validateResult(a).ok, E.validateResult(a).errors.join('; '));
  const c = n => col4(a, n);
  assert.strictEqual(c('A: HbA1c (demo)'), 'above goal (8.4% vs target 7%)'); assert.strictEqual(c('B: blood pressure (demo)'), 'above goal (152/92)'); assert.strictEqual(c('C: statin (demo)'), 'not recorded (gap to review: age 40 to 75)');
  assert.strictEqual(c('S: smoking'), '1 record(s), category not readable'); assert.strictEqual(c('All goals met (demo)'), 'no');
  assert.strictEqual(c('ACEi / ARB with albuminuria (demo)'), 'not recorded (gap to review)'); assert.strictEqual(c('SGLT2i with CKD or HF (demo)'), 'not recorded (gap to review)');
  assert.deepStrictEqual(a.sections[1].rows.map(x => x.slice(1, 3)), [[1, 'uncontrolled both HbA1c and blood pressure'], [2, 'ACEi / ARB not recorded with albuminuria'], [3, 'SGLT2 inhibitor not recorded with CKD or HF'], [4, 'statin not recorded'], [5, 'no recent UACR']]);
  assert.strictEqual(c('Gaps to review (demo)'), 5); assert.strictEqual(c('Top priority gap (demo)'), 'uncontrolled both HbA1c and blood pressure'); assert.strictEqual(a.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const met = await run({ ...rows, rx4: ['861007', '617310', '314077', '1545653'].map(x => drug(x)), ob4: [ob(6.8, { d: '2024-03-01' })], bp4: [sbp(120, '2024-03-02'), dbp(70, '2024-03-02')], uc4: [{ patient_id: 'p1', v: 90, d: '2024-02-01' }] });
  assert.strictEqual(col4(met, 'All goals met (demo)'), 'yes (A, B, C; S not assessable)'); assert.strictEqual(col4(met, 'Top priority gap (demo)'), 'none found');
  const off = await run(rows, {}); assert.ok(!off.sections[0].cols.some(x => /demo/.test(x))); assert.strictEqual(off.sections.length, 1); assert.strictEqual(col4(off, 'Latest BP'), '152/92');
});

test('dm2-htn-bundle V2 and V1: coded facts and two renal-cardiac prompts; text counts', async () => {
  const r = await stub({ dx2: [dxRow('E11.9'), dxRow('I10'), dxRow('N18.3')], rx2: [rx('861007'), rx('314077')], uc2: [{ patient_id: 'p1', v: 80 }], eg2: [{ patient_id: 'p1', v: 40 }], sm2: [{ patient_id: 'p1', n: 2 }] }).run(buReq({ params: { demoThresholds: true } }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 1, 1, 'no', 'yes', 'no', 'CKD', 40, 80, 2, 'recorded', 'not recorded (gap to review)', 'coded data found']); assert.strictEqual(r.sections[0].rows[1].at(-1), D.NOT_ENOUGH);
  const t = await stub({ dx1: [{ patient_id: 'p1', label: 'type 2 diabetes', n: 1 }, { patient_id: 'p1', label: 'hypertension', n: 2 }], rx1: [{ patient_id: 'p1', label: 'atorvastatin', n: 1 }] }).run(buReq({ mode: 'v1' }));
  assert.deepStrictEqual(t.sections[0].rows[0], ['p1', 1, 2, 1, 0, 0, 'text read']); assert.strictEqual(t.sections[0].rows[1].at(-1), 'not enough data in text');
});
