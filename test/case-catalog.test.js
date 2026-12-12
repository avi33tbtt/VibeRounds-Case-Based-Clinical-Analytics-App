'use strict';
// Checks for rows D1c3, D1d1 and D1d3: case-catalog.js, analytic 1 "Case snapshot" in V1, V2 and V4. Stub pool for the logic and the routes; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const DM = T.CONDITIONS.diabetes, MET = T.MEDICATIONS.metformin, PEN = T.ALLERGENS.penicillin;

// A stub read-only pool. It answers the engine's own queries and the four snapshot queries (told apart by the tail of the SQL).
function stub({ p = [], dx = [], rx = [], al = [], dx4 = [], rx4 = [], en4 = [], suffixes = ['demo'] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: suffixes.map(suffix => ({ suffix })) };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/n_asof/.test(sql) && / FROM dx GROUP BY/.test(sql)) return { rows: dx4 };
    if (/n_asof/.test(sql) && / FROM rx GROUP BY/.test(sql)) return { rows: rx4 };
    if (/ FROM en GROUP BY/.test(sql)) return { rows: en4 };
    if (/ FROM dx GROUP BY/.test(sql)) return { rows: dx };
    if (/ FROM rx GROUP BY/.test(sql)) return { rows: rx };
    if (/ FROM al GROUP BY/.test(sql)) return { rows: al };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) });
  C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'case-snapshot', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const snapQueries = s => s.log.filter(q => /SELECT patient_id/.test(q.sql) && !/DISTINCT/.test(q.sql));

test('the analytic is valid, offers V1, V2 and V4, and registers once', () => {
  for (const a of C.ANALYTICS) assert.ok(E.validateAnalytic(a).ok, a.id);
  assert.deepStrictEqual(C.ANALYTICS.map(a => [a.id, E.modesOf(a)]), [['case-snapshot', ['v1', 'v2', 'v3', 'v4', 'v5']], ['problem-list', ['v1', 'v2', 'v3', 'v4', 'v5']], ['comorbidity-burden', ['v1', 'v2', 'v3', 'v4', 'v5']], ['medication-history', ['v1', 'v2', 'v3', 'v4', 'v5']], ['medication-safety', ['v1', 'v2', 'v3', 'v4', 'v5']], ['allergy-profile', ['v1', 'v2', 'v3', 'v4', 'v5']], ['lab-trends', ['v1', 'v2', 'v3', 'v4', 'v5']], ['chronic-control', ['v1', 'v2', 'v3', 'v4', 'v5']], ['encounter-history', ['v1', 'v2', 'v4']], ['care-gaps', ['v1', 'v2', 'v3', 'v4', 'v5']], ['case-pathway', ['v4']], ['what-changed', ['v4']], ['data-quality', ['v1', 'v2', 'v4']], ['dm2-hba1c-control', ['v1', 'v2', 'v4']], ['dm2-treatment', ['v1', 'v2', 'v4']], ['dm2-screening', ['v1', 'v2', 'v4']], ['dm2-safety', ['v1', 'v2', 'v4']], ['dm2-complications', ['v1', 'v2', 'v4']], ['htn-bp-control', ['v1', 'v2', 'v4']], ['htn-treatment', ['v1', 'v2', 'v4']], ['htn-safety', ['v1', 'v2', 'v4']], ['htn-risk-followup', ['v1', 'v2', 'v4']], ['dm2-htn-bundle', ['v1', 'v2', 'v4']], ['ckd-staging', ['v1', 'v2', 'v4']]]);
  const eng = E.createEngine({ getPool: () => null }); C.registerAll(eng);
  assert.deepStrictEqual(eng.list(), [{ id: 'case-snapshot', title: 'Case snapshot', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'problem-list', title: 'Problem list and chronology', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'comorbidity-burden', title: 'Comorbidity and burden', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'medication-history', title: 'Medication history', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'medication-safety', title: 'Medication safety', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'allergy-profile', title: 'Allergy profile', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'lab-trends', title: 'Lab and vital trends', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'chronic-control', title: 'Chronic disease control', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'encounter-history', title: 'Encounter history', modes: ['v1', 'v2', 'v4'] }, { id: 'care-gaps', title: 'Care gaps and screening', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'case-pathway', title: 'Case pathway', modes: ['v4'] }, { id: 'what-changed', title: 'What changed since', modes: ['v4'] }, { id: 'data-quality', title: 'Data quality of the case', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-hba1c-control', title: 'Type 2 diabetes: HbA1c control', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-treatment', title: 'Type 2 diabetes: treatment and inertia', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-screening', title: 'Type 2 diabetes: monitoring and screening', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-safety', title: 'Type 2 diabetes: medication safety', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-complications', title: 'Type 2 diabetes: complications and cardiovascular protection', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-bp-control', title: 'Hypertension: blood pressure control', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-treatment', title: 'Hypertension: treatment, resistance and inertia', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-safety', title: 'Hypertension: monitoring and medication safety', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-risk-followup', title: 'Hypertension: target organ, risk factors and follow-up', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-htn-bundle', title: 'Type 2 diabetes with hypertension: cardiometabolic bundle', modes: ['v1', 'v2', 'v4'] }, { id: 'ckd-staging', title: 'CKD: stage, albuminuria and kidney-relevant drugs', modes: ['v1', 'v2', 'v4'] }]);
  assert.throws(() => C.registerAll(eng), /already registered/);
  assert.throws(() => C.registerAll({}), /needs an engine/);
});

test('V2 gives one row per case, coded problems and drugs with demo names, allergies, and says what it cannot read', async () => {
  const s = stub({
    p: [{ patient_id: 'p1', gender: 'female', age_years: 41 }, { patient_id: 'p2', gender: 'male', age_years: null }],
    dx: [{ patient_id: 'p2', code: 'ZZZ', code_system: null, n: 1 }, { patient_id: 'outsider', code: 'X', code_system: null, n: 9 }, { patient_id: 'p1', code: DM.code, code_system: 'http://snomed.info/sct', n: 3 }, { patient_id: 'p1', code: null, code_system: null, n: 2 }, { patient_id: 'p1', code: '  ', code_system: null, n: 1 }],
    rx: [{ patient_id: 'p1', code: MET.code, n: 2 }, { patient_id: 'p2', code: null, n: 4 }],
    al: [{ patient_id: 'p1', substance: 'Penicillin allergy', code: PEN.code, code_system: 'http://snomed.info/sct', reaction: 'rash', severity: 'mild', n: 1 }, { patient_id: 'p1', substance: 'free text', reaction: null, severity: null, n: 2 }]
  });
  const r = await s.eng.run(req({ asOf: '2026-01-31' }));
  const [ov, pb, dr, al] = r.sections;
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'problems', 'drugs', 'allergies']);
  assert.deepStrictEqual(ov.rows, [['p1', 41, 'female', 1, 3, 1, 0, 3], ['p2', null, 'male', 1, 0, 0, 4, 0]]);
  assert.ok(!JSON.stringify(r).includes('outsider'), 'rows for a patient outside the basket are ignored');
  assert.deepStrictEqual(pb.rows, [['p1', DM.code, 'http://snomed.info/sct', DM.display, 3], ['p2', 'ZZZ', null, null, 1]], 'cases in basket order, names only from the demo dictionary');
  assert.deepStrictEqual(dr.rows, [['p1', MET.code, MET.display, 2]]);
  assert.deepStrictEqual(al.rows, [['p1', 'Penicillin allergy', PEN.display, 'rash', 'mild', 1], ['p1', 'free text', null, null, null, 2]]);
  assert.match(r.notes[0], /codes only.*no record dates.*status.*not part of V2.*as of 2026-01-31/);
  assert.ok(r.notes.includes('p1: 3 problem record(s) have no code, so V2 cannot list them (V1 reads their text).'));
  assert.ok(r.notes.includes('p2: 4 drug record(s) have no code, so V2 cannot list them (V1 reads their text).'));
  assert.deepStrictEqual([r.mode, r.scope, r.egress.sent, r.evidence], ['v2', { cases: ['p1', 'p2'], asOf: '2026-01-31' }, false, []]);
  assert.ok(E.validateResult(r).ok);
});

test('the queries are scoped, parameterised, read no raw FHIR and return no date', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 5 }] });
  const r = await s.eng.run(req({ patientIds: ['p1'], asOf: '2026-02-03' }));
  const qs = snapQueries(s); assert.strictEqual(qs.length, 4);
  for (const q of qs) {
    assert.match(q.sql, /^WITH p AS .* SELECT patient_id/); assert.ok(!/json_content/.test(q.sql.replace(/^WITH .*? SELECT patient_id/, 'SELECT patient_id')), 'no raw FHIR');
    assert.ok(!/p1|2026-02-03/.test(q.sql), 'nothing from the request is pasted into the SQL');
    assert.deepStrictEqual(q.params[0], ['p1']);
  }
  assert.deepStrictEqual(qs[0].params, [['p1'], '2026-02-03']); assert.deepStrictEqual(qs[1].params, [['p1']]);
  const tail = qs.map(q => q.sql.slice(q.sql.indexOf(' SELECT patient_id') + 1));
  assert.ok(!tail.some(t => /birth_date/.test(t.replace(/CASE WHEN birth_date IS NULL.*AS age_years/, ''))), 'birth date only inside the age expression');
  assert.ok(!/onset_date|prescribed_date|effective_date/.test(tail.join(' ')), 'V2 reads no record dates');
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(JSON.stringify(r.sections)), 'no date in the output');
});

test('missing patients, repeated patients, an as-of before birth and no as-of are reported honestly', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'female', age_years: -2 }, { patient_id: 'p1', gender: 'female', age_years: -2 }] });
  const r = await s.eng.run(req());
  assert.deepStrictEqual(r.sections[0].rows, [['p1', null, 'female', 0, 0, 0, 0, 0], ['p2', null, null, 0, 0, 0, 0, 0]], 'a negative age is not shown');
  assert.ok(r.notes.includes('p2: not found in this scope.') && r.notes.includes('p1: appears in more than one batch of this scope; its records are combined.'));
  assert.match(r.notes[0], /as of today\./);
  assert.deepStrictEqual(snapQueries(s)[0].params[1], null);
  assert.deepStrictEqual([r.sections[1].rows, r.sections[2].rows, r.sections[3].rows], [[], [], []], 'empty sections are still sections');
});

test('a section is capped at 2000 rows with a note', async () => {
  const dx = Array.from({ length: C.MAX_ROWS + 1 }, (_, i) => ({ patient_id: 'p1', code: 'C' + String(i).padStart(5, '0'), code_system: null, n: 1 }));
  const r = await stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }], dx }).eng.run(req({ patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows.length, C.MAX_ROWS);
  assert.ok(r.notes.some(n => /Only the first 2000 problem rows are listed; more exist\./.test(n)));
});

test('V3/V5 are not offered by an analytic that did not roll them, unknown modes are BAD_MODE, and no mode means V2', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }] });
  for (const [mode, status, code] of [['v3', 400, 'MODE_NOT_OFFERED'], ['v5', 400, 'MODE_NOT_OFFERED'], ['v9', 400, 'BAD_MODE']])
    await assert.rejects(s.eng.run(req({ analyticId: 'encounter-history', mode, patientIds: ['p1'] })), e => e.status === status && e.code === code, mode);
  assert.strictEqual(snapQueries(s).length, 0, 'nothing was read');
  assert.strictEqual((await s.eng.run(req({ mode: undefined, patientIds: ['p1'] }))).mode, 'v2', 'no mode means V2');
});

test('the server registers the snapshot at start and the run route returns its Result', async () => {
  const S = require('../server'), log = [];
  const client = { async query(sql, params) { if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] }; if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: [{ patient_id: 'p1' }] };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) { log.push(params); return { rows: [{ patient_id: 'p1', gender: 'female', age_years: 30 }] }; } return { rows: [] }; }, release() {} };
  const pool = { query: async () => ({ rows: [] }), connect: async () => client };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const call = async (method, path, body) => { const res = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  try {
    const cat = await call('GET', '/api/case-analytics/catalog');
    assert.deepStrictEqual(cat.json.analytics, [{ id: 'case-snapshot', title: 'Case snapshot', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'problem-list', title: 'Problem list and chronology', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'comorbidity-burden', title: 'Comorbidity and burden', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'medication-history', title: 'Medication history', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'medication-safety', title: 'Medication safety', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'allergy-profile', title: 'Allergy profile', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'lab-trends', title: 'Lab and vital trends', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'chronic-control', title: 'Chronic disease control', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'encounter-history', title: 'Encounter history', modes: ['v1', 'v2', 'v4'] }, { id: 'care-gaps', title: 'Care gaps and screening', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'case-pathway', title: 'Case pathway', modes: ['v4'] }, { id: 'what-changed', title: 'What changed since', modes: ['v4'] }, { id: 'data-quality', title: 'Data quality of the case', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-hba1c-control', title: 'Type 2 diabetes: HbA1c control', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-treatment', title: 'Type 2 diabetes: treatment and inertia', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-screening', title: 'Type 2 diabetes: monitoring and screening', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-safety', title: 'Type 2 diabetes: medication safety', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-complications', title: 'Type 2 diabetes: complications and cardiovascular protection', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-bp-control', title: 'Hypertension: blood pressure control', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-treatment', title: 'Hypertension: treatment, resistance and inertia', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-safety', title: 'Hypertension: monitoring and medication safety', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-risk-followup', title: 'Hypertension: target organ, risk factors and follow-up', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-htn-bundle', title: 'Type 2 diabetes with hypertension: cardiometabolic bundle', modes: ['v1', 'v2', 'v4'] }, { id: 'ckd-staging', title: 'CKD: stage, albuminuria and kidney-relevant drugs', modes: ['v1', 'v2', 'v4'] }]);
    const a = await call('POST', '/api/case-analytics/run', { id: 'case-snapshot', cases: ['batch:demo/p1'], context: { asOf: '2026-01-31' } });
    assert.strictEqual(a.status, 200, JSON.stringify(a.json));
    assert.deepStrictEqual([a.json.result.mode, a.json.result.sections[0].rows, a.json.result.cached], ['v2', [['p1', 30, 'female', 0, 0, 0, 0, 0]], false]);
    assert.ok(E.validateResult(a.json.result).ok);
    const b = await call('POST', '/api/case-analytics/run', { id: 'case-snapshot', cases: ['batch:demo/p1'], mode: 'v1' });
    assert.strictEqual(b.status, 200, JSON.stringify(b.json));
    assert.deepStrictEqual([b.json.result.mode, b.json.result.sections[0].rows, b.json.result.cached], ['v1', [['p1', 30, 'female', 0, 0, 0, 0, 0]], false]); assert.ok(E.validateResult(b.json.result).ok);
    const c = await call('POST', '/api/case-analytics/run', { id: 'encounter-history', cases: ['batch:demo/p1'], mode: 'v3' });
    assert.deepStrictEqual([c.status, c.json.code], [400, 'MODE_NOT_OFFERED']);
  } finally { await new Promise(r => srv.close(r)); }
});

// ---- D1d1: Case snapshot V4 ----
const req4 = (o = {}) => req({ mode: 'v4', ...o });
const d4 = (id, code, n_asof, first, last, extra = {}) => ({ patient_id: id, code, code_system: null, n_asof, n_undated: 0, n_after: 0, first_date: first, last_date: last, ...extra });

test('V4 lists codes with first and last recorded date, leaves out records after the as-of date, and counts undated ones', async () => {
  const s = stub({
    p: [{ patient_id: 'p1', gender: 'female', age_years: 41 }, { patient_id: 'p2', gender: 'male', age_years: 30 }],
    dx4: [d4('p2', 'ZZZ', 1, '2021-02-03', '2021-02-03', { n_ended: 1 }), d4('outsider', 'X', 9, '2020-01-01', '2020-01-02'), d4('p1', DM.code, 2, '2019-05-01', '2020-06-07', { code_system: 'http://snomed.info/sct', n_undated: 1, n_after: 3, n_active: 1, n_ended: 1 }),
      d4('p1', '555', 0, null, null, { n_after: 2 }), d4('p1', null, 0, null, null, { n_after: 1, n_undated: 2 })],
    rx4: [d4('p1', MET.code, 4, '2020-01-01', '2020-12-01', { n_after: 1, n_ended: 2 }), d4('p2', null, 3, '2020-01-01', '2020-01-09')],
    en4: [{ patient_id: 'p1', last_date: '2020-12-24' }, { patient_id: 'p2', last_date: null }],
    al: [{ patient_id: 'p1', substance: 'Penicillin allergy', code: PEN.code, code_system: null, reaction: 'rash', severity: 'mild', n: 1 }]
  });
  const r = await s.eng.run(req4({ asOf: '2021-01-01' }));
  const [ov, pb, dr, al] = r.sections;
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'problems', 'drugs', 'allergies']);
  assert.deepStrictEqual(ov.rows, [['p1', 41, 'female', 1, 3, 1, 0, 1, '2020-12-24', 7, 3], ['p2', 30, 'male', 1, 0, 0, 3, 0, null, 0, 0]]);
  assert.deepStrictEqual(pb.rows, [['p1', DM.code, 'http://snomed.info/sct', DM.display, 2, '2019-05-01', '2020-06-07', 1, 'active'], ['p2', 'ZZZ', null, null, 1, '2021-02-03', '2021-02-03', 0, 'resolved']]);
  assert.deepStrictEqual(dr.rows, [['p1', MET.code, MET.display, 4, '2020-01-01', '2020-12-01', 0, 'ended']]);
  assert.deepStrictEqual(al.rows, [['p1', 'Penicillin allergy', PEN.display, 'rash', 'mild', 1]]);
  assert.ok(!JSON.stringify(r).includes('outsider'));
  assert.match(r.notes[0], /codes and record dates.*dated after 2021-01-01 are left out and counted.*not rebuilt as of the date.*Allergy records carry no date/);
  assert.ok(r.notes.includes('p1: 1 coded problem(s) and 0 coded drug(s) have records only after 2021-01-01, so they are left out.'));
  assert.ok(r.notes.includes('p1: 3 problem record(s) have no code, so V4 cannot list them (V1 reads their text).'));
  assert.ok(r.notes.includes('p2: 3 drug record(s) have no code, so V4 cannot list them (V1 reads their text).'));
  assert.ok(r.notes.includes('p1: 3 problem or drug record(s) have no date; they are counted but cannot be placed in time.'));
  assert.deepStrictEqual([r.mode, r.scope, r.egress.sent], ['v4', { cases: ['p1', 'p2'], asOf: '2021-01-01' }, false]);
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
});

test('V4 status: active wins, ended is resolved for problems and ended for drugs, no status is an empty cell, and the status lists are constants', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }], dx4: [d4('p1', 'A', 1, '2020-01-01', '2020-01-01', { n_active: 1, n_ended: 5 }), d4('p1', 'B', 1, '2020-01-01', '2020-01-01', { n_ended: 1 }), d4('p1', 'C', 1, '2020-01-01', '2020-01-01')], rx4: [d4('p1', 'M1', 1, '2020-01-01', '2020-01-01', { n_active: 2 }), d4('p1', 'M2', 1, '2020-01-01', '2020-01-01', { n_ended: 1 })] });
  const r = await s.eng.run(req4({ asOf: '2021-01-01', patientIds: ['p1'] }));
  assert.deepStrictEqual(r.sections[1].rows.map(x => [x[1], x[8]]), [['A', 'active'], ['B', 'resolved'], ['C', null]]);
  assert.deepStrictEqual(r.sections[2].rows.map(x => [x[1], x[7]]), [['M1', 'active'], ['M2', 'ended']]);
  const q = s.log.filter(x => /n_active/.test(x.sql)).map(x => x.sql.slice(x.sql.lastIndexOf(') SELECT ') + 2));
  assert.strictEqual(q.length, 2); for (const x of q) { assert.ok(!/json_content|note|display/.test(x), x); assert.ok(/lower\(status\) IN \('active'/.test(x)); assert.ok(/\$2::date IS NULL OR/.test(x)); }
  assert.ok(/\('active', 'recurrence', 'relapse'\)/.test(q[0]) && /\('active'\)/.test(q[1]) && r.sections[1].cols.at(-1) === 'Status (as stored)' && r.sections[2].cols.at(-1) === 'Status (as stored)');
  assert.ok(/'resolved', 'inactive', 'remission'/.test(q[0]) && /'completed', 'stopped', 'cancelled'/.test(q[1]));
});

test('V4 queries are scoped and parameterised: the as-of date is a value, no raw FHIR, birth date only inside the age', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 5 }] });
  await s.eng.run(req4({ patientIds: ['p1'], asOf: '2026-02-03' }));
  const qs = snapQueries(s); assert.strictEqual(qs.length, 5);
  for (const q of qs) {
    assert.match(q.sql, /^WITH p AS .* SELECT patient_id/); assert.ok(!/json_content/.test(q.sql.replace(/^WITH .*? SELECT patient_id/, 'SELECT patient_id')));
    assert.ok(!/p1|2026-02-03/.test(q.sql)); assert.deepStrictEqual(q.params[0], ['p1']);
  }
  const tail = qs.map(q => q.sql.slice(q.sql.indexOf(' SELECT patient_id') + 1));
  assert.deepStrictEqual(qs.map(q => q.params.length), [2, 2, 2, 2, 1]);   // p, dx, rx, en take the as-of date; allergies do not
  assert.ok(!tail.some(t => /birth_date/.test(t.replace(/CASE WHEN birth_date IS NULL.*AS age_years/, ''))));
  assert.ok(/onset_date/.test(tail[1]) && /prescribed_date/.test(tail[2]) && /start_date/.test(tail[3]), 'dates come from the problem, drug and encounter views');
  assert.ok(tail.slice(1, 4).every(t => /\$2::date/.test(t) && /to_char\(/.test(t)), 'the cut is a bound date and dates leave as plain text');
  assert.ok(!/effective_date|performed_date|occurrence_date/.test(tail.join(' ')));
  assert.ok(tail.slice(1, 4).every(t => /::date <= \$2::date/.test(t)), 'the as-of day itself is included');
  assert.ok(/> \$2::date/.test(tail[1]) && /> \$2::date/.test(tail[2]) && !/< \$2::date/.test(tail.join(' ')), 'records after the as-of day are the ones counted as left out');
  assert.ok(/ORDER BY patient_id, code, code_system LIMIT/.test(tail[1]) && /ORDER BY patient_id, medication_code LIMIT/.test(tail[2]), 'a stable order, so the 2000-row cap cuts the same rows every time');
});

test('V4 without an as-of date cuts nothing and says so; missing and repeated patients are reported', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'female', age_years: 7 }, { patient_id: 'p1', gender: 'female', age_years: 7 }], dx4: [d4('p1', DM.code, 2, '2020-01-01', '2024-01-01')] });
  const r = await s.eng.run(req4());
  assert.deepStrictEqual(snapQueries(s)[1].params, [['p1', 'p2'], null]);
  assert.match(r.notes[0], /No as-of date was given, so no record is left out for being late/);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 7, 'female', 1, 0, 0, 0, 0, null, 0, 0], ['p2', null, null, 0, 0, 0, 0, 0, null, 0, 0]]);
  assert.ok(r.notes.includes('p2: not found in this scope.') && r.notes.includes('p1: appears in more than one batch of this scope; its records are combined.'));
  assert.ok(!r.notes.some(n => /left out\.$/.test(n)));
});

test('V4 caps a section at 2000 rows with a note, and V2 still reads no date', async () => {
  const dx4 = Array.from({ length: C.MAX_ROWS + 1 }, (_, i) => d4('p1', 'C' + String(i).padStart(5, '0'), 1, '2020-01-01', '2020-01-01'));
  const r = await stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }], dx4 }).eng.run(req4({ patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows.length, C.MAX_ROWS); assert.ok(r.notes.some(n => /Only the first 2000 problem rows are listed; more exist\./.test(n)));
  const s = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }] }); await s.eng.run(req({ patientIds: ['p1'] }));
  assert.ok(!/onset_date|prescribed_date|start_date/.test(snapQueries(s).map(q => q.sql.slice(q.sql.indexOf(' SELECT patient_id') + 1)).join(' ')), 'V2 reads no record date (the view list before the query is not counted)');
});

test('the V4 run route returns its Result', async () => {
  const S = require('../server');
  const client = { async query(sql) { if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] }; if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: [{ patient_id: 'p1' }] };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: [{ patient_id: 'p1', gender: 'female', age_years: 30 }] }; return { rows: [] }; }, release() {} };
  const pool = { query: async () => ({ rows: [] }), connect: async () => client };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/case-analytics/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'case-snapshot', cases: ['batch:demo/p1'], mode: 'v4', context: { asOf: '2026-01-31' } }) });
    const j = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(j));
    assert.deepStrictEqual([j.result.mode, j.result.sections[0].rows], ['v4', [['p1', 30, 'female', 0, 0, 0, 0, 0, null, 0, 0]]]); assert.ok(E.validateResult(j.result).ok);
  } finally { await new Promise(r => srv.close(r)); }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the snapshot of the six demo cases matches the base tables', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const run = await call('/api/case-analytics/run', { id: 'case-snapshot', cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2026-03-01' } });
    const body = await run.json(); assert.strictEqual(run.status, 200, JSON.stringify(body));
    const [ov, pb, dr, al] = body.result.sections; assert.strictEqual(ov.rows.length, 6);
    let codedAny = 0, uncodedAny = 0;
    for (const row of ov.rows) {
      const id = row[0], one = async (sql) => (await pool.query(sql, [id])).rows[0];
      const p = await one("SELECT gender, CASE WHEN birth_date IS NULL THEN NULL ELSE date_part('year', age(DATE '2026-03-01', birth_date))::int END AS age FROM fhir_patient_dbx WHERE patient_id = $1");
      const dx = await one("SELECT count(DISTINCT (code, code_system)) FILTER (WHERE btrim(coalesce(code,'')) <> '')::int AS coded, count(*) FILTER (WHERE btrim(coalesce(code,'')) = '')::int AS uncoded FROM fhir_diagnosis_dbx WHERE patient_id = $1");
      const rx = await one("SELECT count(DISTINCT medication_code) FILTER (WHERE btrim(coalesce(medication_code,'')) <> '')::int AS coded, count(*) FILTER (WHERE btrim(coalesce(medication_code,'')) = '')::int AS uncoded FROM fhir_medication_dbx WHERE patient_id = $1");
      const a = await one('SELECT count(*)::int AS n FROM fhir_allergy_dbx WHERE patient_id = $1');
      assert.deepStrictEqual(row, [id, p.age, p.gender, dx.coded, dx.uncoded, rx.coded, rx.uncoded, a.n], id);
      codedAny += dx.coded; uncodedAny += dx.uncoded + rx.uncoded;
      assert.strictEqual(pb.rows.filter(x => x[0] === id).length, dx.coded); assert.strictEqual(dr.rows.filter(x => x[0] === id).length, rx.coded);
      assert.strictEqual(al.rows.filter(x => x[0] === id).reduce((n, x) => n + x[5], 0), a.n);
    }
    assert.ok(codedAny > 0, 'the pack has coded problems'); assert.ok(pb.rows.some(x => x[3]), 'a demo name is shown for a known code');
    assert.ok(!/\d{4}-\d{2}-\d{2}/.test(JSON.stringify(body.result.sections)), 'no date in the output');
    assert.ok(!JSON.stringify(body.result).includes('Demo Case'), 'no patient name in the output');
    const text = ov.rows.find(x => /textonly/.test(x[0])); assert.ok(text && text[3] === 0 && text[4] > 0 && text[6] > 0, 'the text-only case has records but no codes, and V2 says so'); assert.ok(uncodedAny > 0);
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});

test('on a real database the V4 snapshot of the six demo cases matches the base tables', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const AS = '2025-06-30', body = await (await call('/api/case-analytics/run', { id: 'case-snapshot', mode: 'v4', cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: AS } })).json();
    assert.ok(body.success, JSON.stringify(body));
    const [ov, pb, dr] = body.result.sections; assert.strictEqual(ov.rows.length, 6);
    let dated = 0;
    for (const row of ov.rows) {
      const id = row[0], one = async sql => (await pool.query(sql, [id, AS])).rows[0];
      const dx = await one("SELECT count(*) FILTER (WHERE onset_date::date > $2::date)::int AS after, count(*) FILTER (WHERE onset_date IS NULL)::int AS undated FROM fhir_diagnosis_dbx WHERE patient_id = $1");
      const rx = await one("SELECT count(*) FILTER (WHERE prescribed_date::date > $2::date)::int AS after, count(*) FILTER (WHERE prescribed_date IS NULL)::int AS undated FROM fhir_medication_dbx WHERE patient_id = $1");
      const en = await one("SELECT to_char(max(start_date::date) FILTER (WHERE start_date::date <= $2::date), 'YYYY-MM-DD') AS last FROM fhir_encounter_dbx WHERE patient_id = $1");
      assert.strictEqual(row[8], en.last, id + ' last encounter'); assert.strictEqual(row[9], dx.after + rx.after, id + ' after as-of'); assert.strictEqual(row[10], dx.undated + rx.undated, id + ' undated');
      for (const x of pb.rows.filter(y => y[0] === id)) { const m = await pool.query("SELECT count(*) FILTER (WHERE onset_date::date <= $3::date)::int AS n, to_char(min(onset_date::date) FILTER (WHERE onset_date::date <= $3::date), 'YYYY-MM-DD') AS f FROM fhir_diagnosis_dbx WHERE patient_id = $1 AND code = $2", [id, x[1], AS]); assert.deepStrictEqual([x[4], x[5]], [m.rows[0].n, m.rows[0].f], id + ' ' + x[1]); if (x[4]) dated++; }
      for (const x of dr.rows.filter(y => y[0] === id)) { const m = await pool.query("SELECT count(*) FILTER (WHERE prescribed_date::date <= $3::date)::int AS n FROM fhir_medication_dbx WHERE patient_id = $1 AND medication_code = $2", [id, x[1], AS]); assert.strictEqual(x[3], m.rows[0].n, id + ' ' + x[1]); }
    }
    const pick = (await pool.query("SELECT patient_id, code, to_char(onset_date::date, 'YYYY-MM-DD') AS d FROM fhir_diagnosis_dbx WHERE onset_date IS NOT NULL AND btrim(coalesce(code, '')) <> '' ORDER BY onset_date DESC, patient_id LIMIT 1")).rows[0];
    const edge = await (await call('/api/case-analytics/run', { id: 'case-snapshot', mode: 'v4', cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: pick.d } })).json();
    const hit = edge.result.sections[1].rows.find(x => x[0] === pick.patient_id && x[1] === pick.code); assert.ok(hit && hit[6] === pick.d, 'a record dated exactly on the as-of day is included');
    assert.ok(dated > 0, 'the pack has dated coded problems'); assert.ok(!JSON.stringify(body.result).includes('Demo Case'), 'no patient name in the output');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});

// ---- row D1d3: V1 reads text only ----
const viewsWith = s => s.log.find(q => /WITH /.test(q.sql) && / FROM p /.test(q.sql)).sql;
test('V1 lists problems and drugs by their text, counts records without text, shows no code and no date', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'female', age_years: 52 }, { patient_id: 'p2', gender: null, age_years: null }],
    dx: [{ patient_id: 'p2', label: 'asthma', source: 'name', n: 1 }, { patient_id: 'p1', label: 'type 2 diabetes', source: 'name', n: 2 }, { patient_id: 'p1', label: 'review for cough', source: 'narrative', n: 1 }, { patient_id: 'p1', label: null, source: 'narrative', n: 4 }],
    rx: [{ patient_id: 'p1', label: 'metformin 500 mg', source: 'name', n: 3 }, { patient_id: 'p1', label: 'started for nausea', source: 'narrative', n: 1 }, { patient_id: 'p1', label: '', source: 'narrative', n: 2 }],
    al: [{ patient_id: 'p1', substance: 'penicillin', reaction: 'rash', severity: 'mild', n: 2 }] });
  const r = await s.eng.run(req({ mode: 'v1', asOf: '2026-01-31' }));
  assert.strictEqual(r.mode, 'v1'); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const [ov, pb, dr, al] = r.sections;
  assert.deepStrictEqual(ov.rows, [['p1', 52, 'female', 2, 4, 2, 2, 2], ['p2', null, null, 1, 0, 0, 0, 0]]);
  assert.deepStrictEqual(pb.rows, [['p1', 'review for cough', 'narrative', 1], ['p1', 'type 2 diabetes', 'name', 2], ['p2', 'asthma', 'name', 1]]);
  assert.deepStrictEqual(dr.rows, [['p1', 'metformin 500 mg', 'name', 3], ['p1', 'started for nausea', 'narrative', 1]]);
  assert.deepStrictEqual(al.rows, [['p1', 'penicillin', 'rash', 'mild', 2]]);
  assert.match(r.notes[0], /^V1 reads text only/); assert.ok(r.notes.some(n => /p1: 4 problem record\(s\) have no text/.test(n)) && r.notes.some(n => /p1: 2 drug record\(s\) have no text/.test(n)));
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(JSON.stringify(r.sections)), 'no date in the output');
});

test('all three modes ask for the extra view columns, V2 selects no free text; V1 SQL names no code or date column and no raw FHIR', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }] });
  await s.eng.run(req({ mode: 'v1', patientIds: ['p1'] }));
  const w1 = viewsWith(s); assert.strictEqual((w1.match(/ AS note/g) || []).length, 5, 'dx, rx, ob, en and pr each have a note column'); assert.ok(/ AS display/.test(w1));
  const body1 = s.log.filter(q => / FROM (dx|rx) GROUP BY/.test(q.sql)).map(q => q.sql.slice(q.sql.lastIndexOf(') SELECT ') + 2));
  assert.strictEqual(body1.length, 2);
  for (const q of body1) { assert.ok(!/json_content|\bcode\b|medication_code|onset_date|prescribed_date/.test(q), q); assert.ok(/\$1|GROUP BY 1, 2, 3/.test(q)); assert.ok(q.includes('left(btrim(note), 120)') && !q.includes('400'), 'a narrative is cut to 120 characters'); }
  { const t = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }] }); await t.eng.run(req({ mode: 'v2', patientIds: ['p1'] })); assert.ok(/ AS code_system/.test(viewsWith(t)), 'V2 views have the allergy code columns'); for (const q of t.log.filter(x => / FROM (dx|rx|al) GROUP BY/.test(x.sql))) assert.ok(!/\b(note|display|status|recorded_date|json_content)\b/.test(q.sql.slice(q.sql.lastIndexOf(') SELECT ') + 2)), 'V2 selects no free text or allergy date'); }
  { const t = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }] }); await t.eng.run(req({ mode: 'v4', patientIds: ['p1'], asOf: '2026-01-31' })); assert.ok(/ AS status/.test(viewsWith(t)), 'V4 views have the status column'); }
  assert.ok(!/json_content/.test(w1.split(' AS note').join('').replace(/json_content->/g, '')), 'json_content only inside the fixed text expressions');
});

test('the text flag is checked, and a V1 run with a bad asOf or empty scope reads nothing', async () => {
  for (const bad of ['yes', 1, null]) assert.ok(!E.validateAnalytic({ id: 'x', title: 'x', v1() {}, text: bad }).ok, String(bad));
  for (const bad of [[], ['v9'], ['v1', 5]]) assert.ok(!E.validateAnalytic({ id: 'x', title: 'x', v1() {}, text: bad }).ok, JSON.stringify(bad));
  for (const good of [true, false, ['v1'], ['v1', 'v4']]) assert.ok(E.validateAnalytic({ id: 'x', title: 'x', v1() {}, text: good }).ok, JSON.stringify(good));
  const s = stub({ p: [] });
  await assert.rejects(s.eng.run(req({ mode: 'v1', asOf: 'nope' })), e => e.status === 400);
  const r = await s.eng.run(req({ mode: 'v1', patientIds: ['p1'] }));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', null, null, 0, 0, 0, 0, 0]]); assert.ok(r.notes.some(n => /p1: not found/.test(n)));
});

test('V1 caps a section at 2000 rows with a note', async () => {
  const dx = Array.from({ length: 2001 }, (_, i) => ({ patient_id: 'p1', label: 'problem ' + String(i).padStart(4, '0'), source: 'name', n: 1 }));
  const r = await stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }], dx }).eng.run(req({ mode: 'v1', patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows.length, 2000); assert.ok(r.notes.some(n => /first 2000 problem rows/.test(n)));
});

test('on a real database the V1 snapshot of the six demo cases agrees with the base tables and reads the text-only case', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'case-snapshot', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2026-03-01' } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); return j.result; };
    const body = await run('v1'); assert.ok(E.validateResult(body).ok, E.validateResult(body).errors.join('; '));
    const [ov, pb, dr] = body.sections; assert.strictEqual(ov.rows.length, 6);
    const LABEL = "COALESCE(NULLIF(btrim(COALESCE(json_content->'code'->'coding'->0->>'display', json_content->'code'->>'text')), ''), NULLIF(left(btrim(left(regexp_replace(regexp_replace(COALESCE(json_content->'text'->>'div', ''), '<[^>]*>', ' ', 'g'), '\\s+', ' ', 'g'), 400)), 120), ''))";
    let listedAny = 0;
    for (const row of ov.rows) {
      const id = row[0], one = async sql => (await pool.query(sql, [id])).rows[0];
      const dx = await one(`SELECT count(*) FILTER (WHERE ${LABEL} IS NOT NULL)::int AS withText, count(*) FILTER (WHERE ${LABEL} IS NULL)::int AS without FROM fhir_diagnosis_dbx WHERE patient_id = $1`);
      const mine = pb.rows.filter(x => x[0] === id);
      assert.strictEqual(mine.reduce((n, x) => n + x[3], 0), dx.withtext, id + ' problem records with text'); assert.strictEqual(row[4], dx.without, id + ' problem records without text');
      listedAny += mine.length;
    }
    assert.ok(listedAny > 0 && dr.rows.length > 0, 'the pack has problems and drugs named in text');
    const textOnly = ov.rows.find(x => /textonly/.test(x[0])); assert.ok(textOnly && textOnly[3] > 0, 'the text-only case has problems named in text');
    const v2 = await run('v2'); assert.strictEqual(v2.sections[0].rows.find(x => /textonly/.test(x[0]))[3], 0, 'V2 sees no codes for the text-only case');
    const out = JSON.stringify(body); assert.ok(!/\d{4}-\d{2}-\d{2}/.test(out.replace(/2026-03-01/g, '')), 'no record date in V1'); assert.ok(!out.includes('Demo Case'), 'no patient name in the output');
    assert.ok(!/<[a-z]/i.test(JSON.stringify([pb.rows, dr.rows])), 'tags are stripped from narrative text');
    for (const x of [...pb.rows, ...dr.rows]) assert.ok(x[1].length <= (x[2] === 'narrative' ? 120 : 200) && ['name', 'narrative'].includes(x[2]), 'text is cut to its limit: ' + x[1]);
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});

test('on a real database the V4 status of the six demo cases agrees with the stored status', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const AS = '2025-06-30', body = await (await call('/api/case-analytics/run', { id: 'case-snapshot', mode: 'v4', cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: AS } })).json();
    assert.ok(body.success, JSON.stringify(body));
    const [, pb, dr] = body.result.sections; let active = 0, other = 0;
    for (const x of pb.rows) {
      const m = (await pool.query("SELECT lower(json_content->'clinicalStatus'->'coding'->0->>'code') AS st FROM fhir_diagnosis_dbx WHERE patient_id = $1 AND code = $2 AND (onset_date IS NULL OR onset_date::date <= $3::date)", [x[0], x[1], AS])).rows.map(r => r.st);
      const want = m.some(v => ['active', 'recurrence', 'relapse'].includes(v)) ? 'active' : m.some(v => ['resolved', 'inactive', 'remission'].includes(v)) ? 'resolved' : null;
      assert.strictEqual(x[8], want, x[0] + ' ' + x[1]); x[8] === 'active' ? active++ : other++;
    }
    for (const x of dr.rows) {
      const m = (await pool.query("SELECT lower(json_content->>'status') AS st FROM fhir_medication_dbx WHERE patient_id = $1 AND medication_code = $2 AND (prescribed_date IS NULL OR prescribed_date::date <= $3::date)", [x[0], x[1], AS])).rows.map(r => r.st);
      assert.strictEqual(x[7], m.includes('active') ? 'active' : m.some(v => ['completed', 'stopped', 'cancelled'].includes(v)) ? 'ended' : null, x[0] + ' ' + x[1]);
    }
    assert.ok(active > 0, 'the pack has an active problem');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});

test('on a real database the V2 and V4 snapshots name every demo allergen from its stored code (row D3c5)', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack'), T = require('../terminology');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId), names = new Map(Object.values(T.ALLERGENS).map(a => [a.code, a.display]));
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    for (const mode of ['v2', 'v4']) {
      const body = await (await call('/api/case-analytics/run', { id: 'case-snapshot', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: '2026-03-01' } })).json();
      const rows = body.result.sections.find(x => x.id === 'allergies').rows; let named = 0;
      for (const id of ids) {
        const q = (await pool.query("SELECT json_content->'code'->'coding'->0->>'code' AS code, count(*)::int AS n FROM fhir_allergy_dbx WHERE patient_id = $1 GROUP BY 1", [id])).rows;
        for (const [code, name] of names) { const want = q.filter(x => x.code === code).reduce((a, x) => a + x.n, 0); assert.strictEqual(rows.filter(x => x[0] === id && x[2] === name).reduce((a, x) => a + x[5], 0), want, `${mode} ${id} ${name}`); named += want; }
      }
      assert.ok(named > 0, mode + ': the pack has coded allergies');
    }
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
