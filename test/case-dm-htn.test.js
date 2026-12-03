'use strict';
// Checks for plan tasks 2.1-2.4: case-dm-htn.js, analytics `dm2-hba1c-control`, `dm2-treatment`, `dm2-screening` and `dm2-safety`. Stub pool only.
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
  const rows = { ob1: [{ patient_id: 'p1', label: 'hba1c 8.2 %', n: 1 }, { patient_id: 'p2', label: 'no hba1c 9', n: 1 }] };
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
  const off = await run(base, {}); assert.ok(!off.sections[0].cols.includes('Inertia now (demo)')); assert.strictEqual(off.sections.length, 2);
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
