'use strict';
// Checks for rows D4a1, D4a2, D4a4 and D4a5: case-catalog.js, analytic 4 "Lab and vital trends" in V2, V4 and V1. Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const L = T.LABS, LOINC = T.SYSTEMS.loinc;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const ob = (id, code, o = {}) => ({ patient_id: id, code, code_system: LOINC, unit: '%', n: 1, n_num: 1, lo: 1, hi: 1, ...o });

function stub({ p = P, rows = [], rows1 = [], flags2 = [], flags4 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM ob WHERE value IS NOT NULL AND effective_date IS NOT NULL AND NULLIF\(btrim\(abnormal_flag\)/.test(sql)) return { rows: flags4 };
    if (/ FROM ob WHERE NULLIF\(btrim\(abnormal_flag\)/.test(sql)) return { rows: flags2 };
    if (/ FROM ob GROUP BY 1, 2, 3/.test(sql)) return { rows: rows1 };
    if (/ FROM ob GROUP BY/.test(sql)) return { rows };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'lab-trends', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });

test('the analytic is registered with V1, V2 and V4; all three modes ask for the text columns', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'lab-trends');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.deepStrictEqual(a.text, ['v1', 'v2', 'v4']); assert.deepStrictEqual(a.enrich, ['ob']);
});

test('V2 lists each code and unit apart with counts, lowest and highest, names LOINC codes only, counts records without a number or code, reads no date', async () => {
  const s = stub({ rows: [
    ob('p1', L.hba1c.code, { n: 4, n_num: 3, lo: 5.9, hi: 8.1 }), ob('p1', L.hba1c.code, { unit: 'mmol/mol', n: 1, lo: 48, hi: 48 }),
    ob('p1', L.sbp.code, { unit: null, code_system: null, n: 2, n_num: 0, lo: null, hi: null }), ob('p1', L.bmi.code, { code_system: 'http://example.org/local', unit: 'kg/m2' }),
    ob('p1', null, { n: 3 }), ob('p1', ' ', { n: 1 }), ob('outsider', L.hba1c.code, { n: 9 })] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'tests']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 4, 3, 5, 3, 4], ['p2', 0, 0, 0, 0, 0]]);
  const rows = r.sections[1].rows; assert.strictEqual(rows.length, 4);
  assert.deepStrictEqual(rows.find(x => x[1] === L.hba1c.code && x[4] === '%'), ['p1', L.hba1c.code, LOINC, L.hba1c.display, '%', 4, 3, 5.9, 8.1, 0, null]);
  assert.deepStrictEqual(rows.find(x => x[1] === L.sbp.code), ['p1', L.sbp.code, null, L.sbp.display, null, 2, 0, null, null, 0, null]);
  assert.strictEqual(rows.find(x => x[1] === L.bmi.code)[3], null, 'another code system gets no demo name');
  assert.ok(r.notes.includes('p1: 4 lab or vital record(s) have no code, so V2 cannot list them.'));
  assert.ok(r.notes.includes('p1: 3 coded record(s) have no stored number; they are counted but are not part of the lowest or highest value.'));
  assert.match(r.notes[0], /^V2 uses codes only.*never converted.*no reference range, goal or abnormal flag/); assert.ok(!JSON.stringify(r).includes('outsider'));
  const q = s.log.find(x => / FROM ob GROUP BY/.test(x.sql)).sql; assert.ok(!/_date|json_content/.test(q.slice(q.lastIndexOf(') SELECT '))), 'no date and no raw FHIR');
});

test('missing cases and more than 2000 rows are reported', async () => {
  const rows = Array.from({ length: 2001 }, (_, i) => ob('p1', 'C' + String(i).padStart(4, '0')));
  const r = await stub({ p: [], rows }).eng.run(req({ patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows.length, 2000); assert.ok(r.notes.includes('Only the first 2000 lab and vital rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
});

const o4 = (id, code, d, v, o = {}) => ({ patient_id: id, code, code_system: LOINC, unit: '%', d, v, n: 1, ...o });

test('V4 builds one value per day, first and last day, change and slope per year, and keeps each unit apart', async () => {
  const s = stub({ rows: [
    o4('p1', L.hba1c.code, '2025-01-01', 8), o4('p1', L.hba1c.code, '2025-07-02', 7), o4('p1', L.hba1c.code, '2026-01-01', 6),
    o4('p1', L.hba1c.code, '2026-01-01', 8), o4('p1', L.hba1c.code, '2026-01-01', 6, { unit: 'mmol/mol', n: 2 }),
    o4('p1', L.sbp.code, '2025-03-01', 120, { unit: 'mmHg' })] });
  const r = await s.eng.run(req({ mode: 'v4' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'tests', 'series']);
  const rows = r.sections[1].rows, h = rows.find(x => x[1] === L.hba1c.code && x[4] === '%'), m = rows.find(x => x[4] === 'mmol/mol'), b = rows.find(x => x[1] === L.sbp.code);
  assert.deepStrictEqual(h.slice(0, 5), ['p1', L.hba1c.code, LOINC, L.hba1c.display, '%']);
  assert.deepStrictEqual(h.slice(5, 15), [4, 3, '2025-01-01', 8, '2026-01-01', 7, -1, 365, -0.9998, 1], 'mean of the two 2026-01-01 values, 4 records on 3 days');
  assert.deepStrictEqual(m.slice(5, 15), [2, 1, '2026-01-01', 6, '2026-01-01', 6, null, null, null, 0], 'one day: no change and no slope');
  assert.deepStrictEqual(b.slice(5, 14), [1, 1, '2025-03-01', 120, '2025-03-01', 120, null, null, null]);
  assert.deepStrictEqual(r.sections[2].rows.filter(x => x[3] === '%').map(x => x.slice(4)), [['2025-01-01', 8, 1], ['2025-07-02', 7, 1], ['2026-01-01', 7, 2]]);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 3, 1, 7, 0, 0, 0, 0], ['p2', 0, 0, 0, 0, 0, 0, 0]]);
  assert.match(r.notes[0], /^V4 uses codes, numbers and record dates.*never converted.*no reference range, goal or abnormal flag/);
  const q = s.log.find(x => /effective_date::date, value ORDER/.test(x.sql)).sql; assert.ok(!/json_content/.test(q.slice(q.lastIndexOf(') SELECT '))), 'no raw FHIR');
});

test('V4 cuts at the as-of date and counts, never uses, records after it, undated, without a number or without a code', async () => {
  const s = stub({ rows: [
    o4('p1', L.hba1c.code, '2025-01-01', 9), o4('p1', L.hba1c.code, '2025-06-01', 7), o4('p1', L.hba1c.code, '2025-06-02', 5, { n: 2 }), o4('p1', L.hba1c.code, '2026-03-01', 4),
    o4('p1', L.hba1c.code, null, 6, { n: 3 }), o4('p1', L.hba1c.code, '2025-02-01', null), o4('p1', L.hba1c.code, '2025-13-45', 3),
    o4('p1', L.bmi.code, '2026-05-01', 30, { unit: 'kg/m2' }), o4('p1', null, '2025-01-01', 1, { n: 2 }), o4('outsider', L.hba1c.code, '2025-01-01', 1)] });
  const r = await s.eng.run(req({ mode: 'v4', asOf: '2025-06-01' }));
  const h = r.sections[1].rows.find(x => x[1] === L.hba1c.code);
  assert.deepStrictEqual(h.slice(5, 14), [2, 2, '2025-01-01', 9, '2025-06-01', 7, -2, 151, -4.8377], 'the 2025-06-02 value is after as-of and is not used');
  assert.deepStrictEqual(h.slice(15, 18), [1, 4, 3], 'no number 1; undated 3 + one unreal date; after as-of 1 + 2');
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 1, 1, 2, 4, 4, 1, 2], 'the BMI code has records only after as-of and is left out');
  assert.ok(r.notes.includes('p1: 1 test code(s) have records only after 2025-06-01, so they are left out.')); assert.ok(r.notes.includes('p1: 2 lab or vital record(s) have no code, so V4 cannot list them.'));
  assert.ok(!r.sections[1].rows.some(x => x[1] === L.bmi.code) && !JSON.stringify(r).includes('outsider'));
  assert.match(r.notes[0], /cut at 2025-06-01/);
});

test('V4 slope is a least-squares line over days; a flat series is 0 and a rise is positive', async () => {
  const flat = await stub({ rows: [o4('p1', L.hba1c.code, '2025-01-01', 7), o4('p1', L.hba1c.code, '2025-02-01', 7), o4('p1', L.hba1c.code, '2025-04-01', 7)] }).eng.run(req({ mode: 'v4' }));
  assert.deepStrictEqual(flat.sections[1].rows[0].slice(11, 14), [0, 90, 0]); assert.ok(!Object.is(flat.sections[1].rows[0][13], -0));
  const up = await stub({ rows: [o4('p1', L.hba1c.code, '2025-01-01', 1), o4('p1', L.hba1c.code, '2025-01-11', 2), o4('p1', L.hba1c.code, '2025-01-21', 3)] }).eng.run(req({ mode: 'v4' }));
  assert.deepStrictEqual(up.sections[1].rows[0].slice(11, 14), [2, 20, 36.525]);
});

test('V4 reports missing cases and more than 2000 rows', async () => {
  const rows = Array.from({ length: 2001 }, (_, i) => o4('p1', 'C' + String(i).padStart(4, '0'), '2025-01-01', 1));
  const r = await stub({ p: [], rows }).eng.run(req({ mode: 'v4', patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows.length, 2000); assert.ok(r.notes.includes('Only the first 2000 lab and vital record rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
});

const t1 = (id, label, n = 1, source = 'name') => ({ patient_id: id, label, source, n });

test('V1 finds tests by word, keeps a number only when written straight after it, leaves out negated mentions, lists other text, counts no-text records', async () => {
  const s = stub({ rows1: [
    t1('p1', 'hba1c 8.2%', 2), t1('p1', 'Hemoglobin A1c was 7.9 on 2025-03-01', 1, 'narrative'), t1('p1', 'no glucose abnormalities noted', 1, 'narrative'),
    t1('p1', 'systolic 142 mmhg; diastolic 88', 1, 'narrative'), t1('p1', 'weight 70 kg'), t1('p1', 'ldl 3 months ago'), t1('p1', 'bmi 2025-01-01'),
    t1('p1', 'chest x-ray normal'), t1('p1', null, 3), t1('outsider', 'hba1c 9')] });
  const r = await s.eng.run(req({ mode: 'v1' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'tests', 'other']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 6, 7, 6, 1, 1, 3], ['p2', 0, 0, 0, 0, 0, 0]]);
  const rows = r.sections[1].rows; assert.deepStrictEqual(rows[0], ['p1', L.hba1c.display, 3, 3, '7.9; 8.2 % (x2)'], 'most records first; numbers as written, sorted as text');
  assert.deepStrictEqual(rows.map(x => x[1]), [L.hba1c.display, L.bmi.display, L.weight.display, L.dbp.display, L.ldl.display, L.sbp.display]);
  const w = n => rows.find(x => x[1] === n).slice(2); assert.deepStrictEqual(w(L.sbp.display), [1, 1, '142 mmhg']); assert.deepStrictEqual(w(L.dbp.display), [1, 1, '88']); assert.deepStrictEqual(w(L.weight.display), [1, 1, '70 kg']);
  assert.deepStrictEqual(w(L.ldl.display), [1, 0, null], 'a number followed by months is not a result'); assert.deepStrictEqual(w(L.bmi.display), [1, 0, null], 'a date is not a result');
  assert.deepStrictEqual(r.sections[2].rows, [['p1', 'chest x-ray normal', 'name', 1]]);
  assert.ok(r.notes.includes('p1: 1 lab or vital record(s) mention a test only after a negation word (such as "no" or "without"), so they are left out.'));
  assert.ok(r.notes.includes('p1: 3 lab or vital record(s) have no text, so V1 cannot read them (V2 reads their codes).'));
  assert.match(r.notes[0], /^V1 reads text only.*never converted.*no abnormal flag is read/); assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('V1 number rules: a unit only if written, a colon or equals sign is fine, a sentence end is fine, a ratio, a count of times or no number gives none', async () => {
  const r = await stub({ rows1: ['bmi 31.5 kg/m2', 'bmi 30.', 'eGFR: 55 ml/min', 'hdl 2 times', 'ldl 130/90', 'pulse of 72 bpm', 'glucose = 5.5 mmol/l'].map(x => t1('p1', x.toLowerCase())) }).eng.run(req({ mode: 'v1' }));
  const w = n => r.sections[1].rows.find(x => x[1] === n).slice(2);
  assert.deepStrictEqual(w(L.bmi.display), [2, 2, '30; 31.5 kg/m2']); assert.deepStrictEqual(w(L.egfr.display), [1, 1, '55 ml/min']); assert.deepStrictEqual(w(L.hdl.display), [1, 0, null]);
  assert.deepStrictEqual(w(L.ldl.display), [1, 0, null]); assert.deepStrictEqual(w(L.hr.display), [1, 1, '72 bpm']); assert.deepStrictEqual(w(L.glucose.display), [1, 1, '5.5 mmol/l']);
});

test('V1 selects only a name or narrative: no code, value, date, flag or raw FHIR; V2 and V4 ask for the flag column but select no name, narrative or raw FHIR', async () => {
  const s = stub({}); await s.eng.run(req({ mode: 'v1' }));
  const q = s.log.find(x => / FROM ob GROUP BY 1, 2, 3/.test(x.sql)).sql, body = q.slice(q.lastIndexOf(') SELECT '));
  assert.ok(/ AS display/.test(q) && / AS note/.test(q), 'the views carry the text columns'); assert.ok(!/json_content|\bcode\b|\bvalue\b|effective_date|abnormal|interpretation/.test(body), body);
  assert.ok(body.includes('left(btrim(note), 120)') && !body.includes('400'), 'a narrative is cut to 120 characters');
  for (const mode of ['v2', 'v4']) { const t = stub({}); await t.eng.run(req({ mode })); assert.ok(t.log.some(x => / AS abnormal_flag\b/.test(x.sql)), mode + ' views carry the flag column'); for (const x of t.log.filter(y => / FROM ob (GROUP BY|WHERE)/.test(y.sql))) assert.ok(!/json_content|\bnote\b|\bdisplay\b/.test(x.sql.slice(x.sql.lastIndexOf(') SELECT '))), mode + ': ' + x.sql); }
});

test('V1 reports missing cases and more than 2000 rows', async () => {
  const rows1 = Array.from({ length: 2001 }, (_, i) => t1('p1', 'text ' + String(i).padStart(4, '0')));
  const r = await stub({ p: [], rows1 }).eng.run(req({ mode: 'v1', patientIds: ['p1'] }));
  assert.strictEqual(r.sections[2].rows.length, 2000); assert.ok(r.notes.includes('Only the first 2000 lab and vital rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
});

test('V2 shows the flags the source stored per code and unit, written as stored and counted per record; none is computed, a test without a stored flag shows none', async () => {
  const f2 = (code, unit, flag, n, id = 'p1') => ({ patient_id: id, code, code_system: LOINC, unit, flag, n });
  const r = await stub({ rows: [ob('p1', L.hba1c.code, { n: 4, n_num: 3, lo: 5.9, hi: 8.1 }), ob('p1', L.hba1c.code, { unit: 'mmol/mol', n: 1, lo: 48, hi: 48 }), ob('p1', L.sbp.code, { unit: 'mm[Hg]', lo: 190, hi: 190 })],
    flags2: [f2(L.hba1c.code, '%', 'H', 3), f2(L.hba1c.code, '%', 'N', 1), f2(L.hba1c.code, 'mmol/mol', 'H', 1), f2(L.hba1c.code, '%', 'H', 9, 'outsider'), f2(null, '%', 'H', 2)] }).eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const w = (c, u) => r.sections[1].rows.find(x => x[1] === c && x[4] === u).slice(9);
  assert.deepStrictEqual(w(L.hba1c.code, '%'), [4, 'H (x3); N']); assert.deepStrictEqual(w(L.hba1c.code, 'mmol/mol'), [1, 'H']);
  assert.deepStrictEqual(w(L.sbp.code, 'mm[Hg]'), [0, null], 'a value above any usual limit still gets no flag of ours');
  assert.ok(!JSON.stringify(r).includes('outsider')); assert.match(r.notes[0], /flag columns show only a flag the source itself stored.*none is worked out here/);
});

test('V4 shows the flags stored on the last day and counts used records with a stored flag; flags after as-of, on days not used or on records without a number are not counted', async () => {
  const f4 = (d, flag, n = 1, o = {}) => ({ patient_id: 'p1', code: L.hba1c.code, code_system: LOINC, unit: '%', d, flag, n, ...o });
  const rows = [o4('p1', L.hba1c.code, '2025-01-01', 8), o4('p1', L.hba1c.code, '2025-07-02', 7), o4('p1', L.hba1c.code, '2026-01-01', 6)];
  const flags4 = [f4('2025-01-01', 'H'), f4('2026-01-01', 'H'), f4('2026-01-01', 'N'), f4('2024-12-31', 'L', 5), f4('2026-01-01', 'H', 1, { patient_id: 'outsider' })];
  const all = (await stub({ rows, flags4 }).eng.run(req({ mode: 'v4' }))).sections[1].rows[0]; assert.deepStrictEqual(all.slice(18), [3, 'H; N'], 'the 2024 flag is on a day with no used value');
  const cut = await stub({ rows, flags4 }).eng.run(req({ mode: 'v4', asOf: '2025-12-31' })); assert.ok(E.validateResult(cut).ok, E.validateResult(cut).errors.join('; '));
  assert.deepStrictEqual(cut.sections[1].rows[0].slice(18), [1, null], 'cut at as-of: the last used day (2025-07-02) has no stored flag'); assert.ok(!JSON.stringify(cut).includes('outsider'));
  assert.match(cut.notes[0], /flag columns show only a flag the source itself stored/);
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the V2 and V4 lab results of the six demo cases agree with the base table', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, b) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(b) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    pack.bundle.entry.push({ resource: { resourceType: 'Observation', id: 'ob-flag-d4a5', status: 'final', subject: { reference: `Patient/${ids[0]}` }, code: { coding: [{ system: 'http://loinc.org', code: '4548-4', display: 'Hemoglobin A1c' }] }, valueQuantity: { value: 9.1, unit: '%' }, effectiveDateTime: '2024-05-05', interpretation: [{ coding: [{ code: 'H' }] }] } });
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const res = await call('/api/case-analytics/run', { id: 'lab-trends', mode: 'v2', cases: ids.map(id => `batch:dbx/${id}`) }); const j = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(j));
    const out = j.result || j; let numbers = 0;
    for (const id of ids) {
      const q = (await pool.query("SELECT code, unit, count(*)::int AS n, count(value)::int AS m, min(value)::float8 AS lo, max(value)::float8 AS hi FROM fhir_observation_dbx WHERE patient_id = $1 AND btrim(coalesce(code, '')) <> '' GROUP BY code, code_system, unit", [id])).rows;
      const mine = out.sections[1].rows.filter(x => x[0] === id); assert.strictEqual(mine.length, q.length, id);
      for (const w of q) { const row = mine.find(x => x[1] === w.code && x[4] === (w.unit || null)); assert.deepStrictEqual(row.slice(5, 9), [w.n, w.m, w.lo, w.hi], `${id} ${w.code}`); numbers += w.m; }
    }
    assert.ok(numbers > 0, 'the pack has numeric results');
    let flagged = 0;
    for (const id of ids) {
      const w = (await pool.query("SELECT count(*)::int AS n FROM fhir_observation_dbx WHERE patient_id = $1 AND btrim(coalesce(code, '')) <> '' AND NULLIF(btrim(json_content->'interpretation'->0->'coding'->0->>'code'), '') IS NOT NULL", [id])).rows[0].n;
      assert.strictEqual(out.sections[1].rows.filter(x => x[0] === id).reduce((a, x) => a + x[9], 0), w, id + ': V2 source flag counts agree with the stored interpretation codes'); flagged += w;
    }
    assert.ok(flagged > 0, 'the pack stores abnormal flags');
    const res4 = await call('/api/case-analytics/run', { id: 'lab-trends', mode: 'v4', cases: ids.map(id => `batch:dbx/${id}`) }); const j4 = await res4.json(); assert.strictEqual(res4.status, 200, JSON.stringify(j4));
    const out4 = j4.result || j4; let used = 0;
    for (const id of ids) {
      const w = (await pool.query("SELECT count(*)::int AS n FROM fhir_observation_dbx WHERE patient_id = $1 AND btrim(coalesce(code, '')) <> '' AND value IS NOT NULL AND effective_date IS NOT NULL", [id])).rows[0].n;
      const o = out4.sections[0].rows.find(x => x[0] === id), sum = out4.sections[1].rows.filter(x => x[0] === id).reduce((a, x) => a + x[5], 0), ser = out4.sections[2].rows.filter(x => x[0] === id).reduce((a, x) => a + x[6], 0);
      assert.deepStrictEqual([o[3], sum, ser], [w, w, w], id + ': records used agree in all three sections and with the base table'); used += w;
    }
    assert.ok(used > 0, 'the pack has dated numeric results');
    const res1 = await call('/api/case-analytics/run', { id: 'lab-trends', mode: 'v1', cases: ids.map(id => `batch:dbx/${id}`) }); const j1 = await res1.json(); assert.strictEqual(res1.status, 200, JSON.stringify(j1));
    const out1 = j1.result || j1; let named = 0;
    for (const id of ids) {
      const total = (await pool.query('SELECT count(*)::int AS n FROM fhir_observation_dbx WHERE patient_id = $1', [id])).rows[0].n, o = out1.sections[0].rows.find(x => x[0] === id);
      assert.strictEqual(o[2] + o[4] + o[5] + o[6], total, id + ': every observation is named, other text, negated or without text, once'); named += o[2];
    }
    assert.ok(named > 0, 'the pack names tests in text');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
