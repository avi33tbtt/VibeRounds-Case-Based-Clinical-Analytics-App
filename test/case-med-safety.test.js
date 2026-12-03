'use strict';
// Checks for rows D3b1, D3b2a, D3b2b and D3b3: case-catalog.js, analytic 7 "Medication safety" in V1, V2 and V4 (polypharmacy count, risky pairs from the demo list; V4 from prescribed dates, no overlap claimed). Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const M = T.MEDICATIONS;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ p = P, rx = [], rx1 = [], rx4 = [], al = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/n_asof/.test(sql) && / FROM rx GROUP BY/.test(sql)) return { rows: rx4 };
    if (/AS label/.test(sql) && / FROM rx GROUP BY/.test(sql)) return { rows: rx1 };
    if (/ FROM rx GROUP BY/.test(sql)) return { rows: rx };
    if (/ FROM al GROUP BY/.test(sql)) return { rows: al };
    return { rows: [] };
  }, release() {} };
  return { eng: (() => { const e = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(e); return e; })(), log };
}
const req = (o = {}) => ({ analyticId: 'medication-safety', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const l1 = (id, label, n, source = 'name') => ({ patient_id: id, label, source, n });
const c2 = (id, code, n = 1) => ({ patient_id: id, code, n });
const noteOf = key => T.RISKY_PAIRS.find(x => x.a === key || x.b === key);

test('the analytic is registered with V1, V2 and V4 and asks for the extra view columns in V1, V2 and V4', () => {
  const a = C.ANALYTICS.find(x => x.id === 'medication-safety');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.deepStrictEqual(a.text, ['v1', 'v2', 'v4']); assert.deepStrictEqual(a.enrich, ['rx', 'al']);
});

const r4 = (id, code, o = {}) => ({ patient_id: id, code, n_asof: 1, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: null, last_date: null, ...o });

test('V4 lists each risky pair with first and last prescribed dates and the days between first records, counts polypharmacy as of the date and claims no overlap', async () => {
  const s = stub({ rx4: [
    r4('p1', M.warfarin.code, { n_asof: 3, first_date: '2024-01-10', last_date: '2024-06-10' }), r4('p1', M.aspirin.code, { first_date: '2024-03-01', last_date: '2024-03-01' }),
    r4('p1', M.lisinopril.code, { first_date: '2024-02-01', last_date: '2024-02-01' }), r4('p1', 'X999', { first_date: '2024-02-02', last_date: '2024-02-02' }),
    r4('p2', M.warfarin.code, { first_date: '2024-05-01', last_date: '2024-05-01' }), r4('p2', M.aspirin.code, { n_asof: 0, n_undated: 2, n_after: 0 }), r4('outsider', M.warfarin.code)] });
  const r = await s.eng.run(req({ mode: 'v4', asOf: '2024-12-31' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'pairs', 'conflicts']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 4, 1, 0, 0, 0, 0], ['p2', 1, 0, 1, 0, 2, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', M.warfarin.display, M.aspirin.display, '2024-01-10', '2024-06-10', '2024-03-01', '2024-03-01', 51, noteOf('warfarin').note]]);
  assert.match(r.notes[0], /^V4 uses codes and record dates, cut at 2024-12-31/); assert.match(r.notes[0], /no overlap is claimed/); assert.match(r.notes[0], /not a reviewed interaction reference/);
  assert.ok(r.notes.includes('p2: 2 drug record(s) have no date; they are counted but cannot be placed in time.')); assert.ok(!JSON.stringify(r).includes('outsider'));
  assert.strictEqual(s.log.find(q => /n_asof/.test(q.sql)).params[1], '2024-12-31');
});

test('V4: records after the as-of date are left out and counted, a drug with records only after it is dropped, uncoded records are counted', async () => {
  const s = stub({ rx4: [
    r4('p1', M.warfarin.code, { n_asof: 1, n_after: 2, first_date: '2024-01-01', last_date: '2024-01-01' }), r4('p1', M.aspirin.code, { n_asof: 0, n_after: 1 }),
    r4('p1', null, { n_asof: 2, n_after: 1 }), r4('p1', '  ', { n_asof: 1 }),
    r4('p2', M.lisinopril.code, { first_date: '2024-02-01', last_date: '2024-02-01' }), r4('p2', M.losartan.code, { first_date: '2024-01-15', last_date: '2024-03-01' })] });
  const r = await s.eng.run(req({ mode: 'v4', asOf: '2024-06-01' }));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 1, 0, 0, 4, 0, 4], ['p2', 2, 1, 0, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p2', M.lisinopril.display, M.losartan.display, '2024-02-01', '2024-02-01', '2024-01-15', '2024-03-01', 17, T.RISKY_PAIRS.find(x => x.a === 'lisinopril').note]]);
  assert.ok(r.notes.includes('p1: 1 coded drug(s) have records only after 2024-06-01, so they are left out.'));
  assert.ok(r.notes.includes('p1: 4 drug record(s) have no code, so V4 cannot read them (V1 reads their text).'));
});

test('V4 without an as-of date cuts nothing, and the default and V2 modes are unchanged', async () => {
  const s = stub({ rx4: [r4('p1', M.warfarin.code, { first_date: '2024-01-01', last_date: '2024-01-01' }), r4('p1', M.aspirin.code, { first_date: '2024-01-01', last_date: '2024-02-01' })], rx: [c2('p1', M.warfarin.code)] });
  const r = await s.eng.run(req({ mode: 'v4' })); assert.match(r.notes[0], /No as-of date was given/);
  assert.deepStrictEqual(r.sections[1].rows[0].slice(3, 8), ['2024-01-01', '2024-01-01', '2024-01-01', '2024-02-01', 0]);
  const d = await s.eng.run(req({ mode: undefined })); assert.match(d.notes[0], /^V2 uses codes only/);
});

test('V4 with params.supplyDays adds a labelled assumed-overlap section (an upper bound, cut at as-of, zero when apart); without it the section is absent', async () => {
  const rx4 = [
    r4('p1', M.warfarin.code, { n_asof: 3, first_date: '2024-01-10', last_date: '2024-06-10' }), r4('p1', M.aspirin.code, { first_date: '2024-03-01', last_date: '2024-03-01' }),
    r4('p2', M.lisinopril.code, { first_date: '2024-01-01', last_date: '2024-01-01' }), r4('p2', M.losartan.code, { first_date: '2024-06-01', last_date: '2024-06-01' })];
  const off = await stub({ rx4 }).eng.run(req({ mode: 'v4', asOf: '2024-12-31' }));
  assert.deepStrictEqual(off.sections.map(x => x.id), ['overview', 'pairs', 'conflicts']); assert.match(off.notes[0], /Assumed supply is off/); assert.ok(!/ASSUMPTION/.test(off.notes[0]));
  const on = await stub({ rx4 }).eng.run(req({ mode: 'v4', asOf: '2024-12-31', params: { supplyDays: 30 } })); assert.ok(E.validateResult(on).ok, E.validateResult(on).errors.join('; '));
  assert.deepStrictEqual(on.sections.map(x => x.id), ['overview', 'pairs', 'overlap', 'conflicts']); assert.deepStrictEqual(on.sections[1], off.sections[1], 'the observed pair table does not change');
  assert.match(on.sections[2].title, /an assumption, not data/);
  assert.deepStrictEqual(on.sections[2].rows, [['p1', M.warfarin.display, M.aspirin.display, '2024-07-10', '2024-03-31', 30], ['p2', M.lisinopril.display, M.losartan.display, '2024-01-31', '2024-07-01', 0]]);
  assert.match(on.notes[0], /ASSUMPTION, not data: each record is taken to cover 30 day\(s\)/); assert.match(on.notes[0], /upper bound/); assert.match(on.notes[0], /not observed co-use/);
  const cut = await stub({ rx4 }).eng.run(req({ mode: 'v4', asOf: '2024-03-20', params: { supplyDays: 30 } }));
  assert.deepStrictEqual(cut.sections[2].rows[0], ['p1', M.warfarin.display, M.aspirin.display, '2024-03-20', '2024-03-20', 19], 'assumed ends are cut at the as-of date');
  const none = await stub({ rx4 }).eng.run(req({ mode: 'v4', params: { supplyDays: 5 } })); assert.ok(none.sections[2].rows.length === 2, 'no as-of date: no cut');
});

test('V4 rejects a bad supplyDays with 400, as the medication history does', async () => {
  for (const bad of [0, 366, 1.5, '30', true, [], {}]) await assert.rejects(stub().eng.run(req({ mode: 'v4', params: { supplyDays: bad } })), e => e.status === 400 && e.code === 'BAD_REQUEST', JSON.stringify(bad));
  for (const ok of [undefined, null]) await stub().eng.run(req({ mode: 'v4', params: { supplyDays: ok } }));
});

test('V1 counts distinct drugs named in text and finds each demo risky pair, merging brand and generic, leaving out negated mentions', async () => {
  const s = stub({ rx1: [
    l1('p1', 'warfarin 5 mg', 2), l1('p1', 'ASA 81', 1), l1('p1', 'coumadin?', 1), l1('p1', 'lisinopril', 1), l1('p1', 'losartan', 1), l1('p1', 'vitamin d', 4), l1('p1', null, 2), l1('p1', 'no clopidogrel', 3),
    l1('p2', 'denies aspirin, warfarin', 1), l1('p2', 'no history of apixaban', 1), l1('outsider', 'warfarin and aspirin', 9)] });
  const r = await s.eng.run(req({ mode: 'v1' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'pairs']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 4, 2, 4, 3, 2], ['p2', 1, 0, 0, 1, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [
    ['p1', M.warfarin.display, M.aspirin.display, noteOf('warfarin').note],
    ['p1', M.lisinopril.display, M.losartan.display, T.RISKY_PAIRS.find(x => x.a === 'lisinopril').note]]);
  assert.ok(r.notes.includes('p1: 3 drug record(s) mention a drug only after a negation word (such as "no" or "denies"), so they are left out.'));
  assert.ok(r.notes.includes('p1: 2 drug record(s) have no text, so V1 cannot read them (V2 reads their codes).'));
  assert.match(r.notes[0], /^V1 reads text only/); assert.match(r.notes[0], /Allergy conflicts are not offered in V1/); assert.match(r.notes[0], /not a reviewed interaction reference/);
  assert.match(r.notes[0], /does not show they were taken at the same time/); assert.ok(!JSON.stringify(r).includes('outsider'));
  assert.ok(/ AS note/.test(s.log.find(q => /WITH /.test(q.sql) && / FROM p /.test(q.sql)).sql), 'V1 asked for the text columns');
});

test('V1: two mentions of the same drug count once, and a pair needs both drugs', async () => {
  const r = await stub({ rx1: [l1('p1', 'warfarin', 1), l1('p1', 'coumadin warfarin', 1, 'narrative'), l1('p2', 'aspirin', 1), l1('p2', 'apixaban', 1)] }).eng.run(req({ mode: 'v1' }));
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 1, 0, 0, 0, 0], ['p2', 2, 1, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p2', M.apixaban.display, M.aspirin.display, noteOf('apixaban').note]]);
});

test('V2 counts distinct coded drugs (unknown codes count, but match no pair), lists pairs with codes and counts uncoded records; reads no date or text', async () => {
  const s = stub({ rx: [c2('p1', M.warfarin.code, 5), c2('p1', M.aspirin.code, 2), c2('p1', M.clopidogrel.code), c2('p1', '999999', 9), c2('p1', ' ', 3), c2('p2', M.lisinopril.code), c2('p2', M.metformin.code), c2('ghost', M.warfarin.code, 7)] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'pairs', 'conflicts']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 4, 3, 2, 3], ['p2', 2, 2, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [
    ['p1', M.warfarin.display, M.warfarin.code, M.aspirin.display, M.aspirin.code, noteOf('warfarin').note],
    ['p1', M.warfarin.display, M.warfarin.code, M.clopidogrel.display, M.clopidogrel.code, T.RISKY_PAIRS.find(x => x.b === 'clopidogrel').note]]);
  assert.ok(r.notes.includes('p1: 3 drug record(s) have no code, so V2 cannot read them (V1 reads their text).'));
  assert.match(r.notes[0], /^V2 uses codes only/); assert.match(r.notes[0], /not a reviewed allergy or cross-reactivity reference/); assert.ok(!JSON.stringify(r).includes('ghost'));
  const q = s.log.filter(x => / FROM rx GROUP BY/.test(x.sql)); assert.strictEqual(q.length, 1);
  assert.ok(!/_date|json_content|AS note/.test(q[0].sql.slice(q[0].sql.lastIndexOf(') SELECT '))), 'no date, no text and no raw FHIR');
});

test('V2: a drug whose code arrives twice (one with stray spaces) counts once; the default mode is V2', async () => {
  const r = await stub({ rx: [c2('p1', M.metformin.code, 2), c2('p1', ' ' + M.metformin.code + ' ', 1)] }).eng.run(req({ mode: undefined }));
  assert.strictEqual(r.mode, 'v2'); assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 1, 1, 0, 0]);
});

test('missing cases and a section of more than 2000 rows are reported in both modes', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => c2('p1', 'C' + String(i).padStart(4, '0')));
  const r2 = await stub({ p: [], rx: many }).eng.run(req({ patientIds: ['p1'] }));
  assert.ok(r2.notes.includes('Only the first 2000 drug rows are listed; more exist.')); assert.ok(r2.notes.includes('p1: not found in this scope.'));
  const r1 = await stub({ p: [], rx1: Array.from({ length: 2001 }, (_, i) => l1('p1', 'x' + i, 1)) }).eng.run(req({ mode: 'v1', patientIds: ['p1'] }));
  assert.ok(r1.notes.includes('Only the first 2000 drug rows are listed; more exist.'));
});

test('the pair list in the analytic is the one in terminology.js (every demo pair resolves to two known drugs)', () => {
  for (const p of T.RISKY_PAIRS) assert.ok(M[p.a] && M[p.b], `${p.a} / ${p.b} are in the drug dictionary`);
});

const SCT = T.SYSTEMS.snomed, PEN = T.ALLERGENS.penicillin, AMX = M.amoxicillin;
const a2 = (id, code, o = {}) => ({ patient_id: id, code, code_system: SCT, recorded_date: null, n: 1, ...o });

test('V2 lists an allergy and drug conflict only for the mapped pair, from SNOMED or system-less codes, and counts uncoded allergy records', async () => {
  const rx = [c2('p1', AMX.code), c2('p1', M.furosemide.code), c2('p2', AMX.code)];
  const r = await stub({ rx, al: [a2('p1', PEN.code), a2('p1', PEN.code, { code_system: null }), a2('p1', T.ALLERGENS.sulfonamide.code), a2('p1', null, { n: 2 }), a2('p2', PEN.code, { code_system: 'http://example.org/local' }), a2('outsider', PEN.code)] }).eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections[2].rows, [['p1', PEN.display, PEN.code, AMX.display, AMX.code, T.ALLERGY_DRUGS[0].note]]);
  assert.ok(r.notes.includes('p1: 2 allergy record(s) have no code, so they cannot be checked for conflicts.')); assert.ok(!JSON.stringify(r).includes('outsider'));
  const none = await stub({ rx: [c2('p1', M.metformin.code)], al: [a2('p1', PEN.code)] }).eng.run(req()); assert.deepStrictEqual(none.sections[2].rows, [], 'an allergy without the mapped drug is no conflict');
});

test('V4 says whether the drug was prescribed after the allergy was recorded, cuts at as-of and does not guess missing dates', async () => {
  const run = async (drug, al, asOf = '2024-12-31') => stub({ rx4: [r4('p1', AMX.code, drug)], al }).eng.run(req({ mode: 'v4', asOf, patientIds: ['p1'] }));
  const rowOf = async (...a) => (await run(...a)).sections.find(x => x.id === 'conflicts').rows[0];
  const at = [a2('p1', PEN.code, { recorded_date: '2024-05-01' }), a2('p1', PEN.code, { recorded_date: '2024-03-01' })];
  assert.deepStrictEqual((await rowOf({ first_date: '2024-03-11', last_date: '2024-03-11' }, at)).slice(0, 8), ['p1', PEN.display, AMX.display, '2024-03-01', '2024-03-11', '2024-03-11', 10, 'first prescribed after the allergy was recorded']);
  assert.strictEqual((await rowOf({ first_date: '2024-01-01', last_date: '2024-04-01' }, at))[7], 'first prescribed on or before the allergy record, and again after it');
  assert.strictEqual((await rowOf({ first_date: '2024-03-01', last_date: '2024-03-01' }, at))[7], 'dated prescriptions all on or before the allergy record');
  assert.strictEqual((await rowOf({ first_date: '2024-03-11', last_date: '2024-03-11' }, [a2('p1', PEN.code)]))[7], 'cannot be placed in time (a date is missing)');
  assert.strictEqual((await rowOf({ n_asof: 0, n_undated: 1 }, at))[7], 'cannot be placed in time (a date is missing)');
  const late = await run({ first_date: '2024-01-01', last_date: '2024-01-01' }, [a2('p1', PEN.code, { recorded_date: '2025-02-01' })]);
  assert.deepStrictEqual(late.sections.find(x => x.id === 'conflicts').rows, []); assert.ok(late.notes.some(n => /recorded only after 2024-12-31/.test(n)));
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the medication safety of the six demo cases agrees with the base tables in V1 and V2', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, b) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(b) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'medication-safety', mode, cases: ids.map(id => `batch:dbx/${id}`) }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); return j.result || j; };
    const v1 = await run('v1'), v2 = await run('v2'); let coded = 0;
    for (const id of ids) {
      const codes = (await pool.query("SELECT DISTINCT medication_code AS c FROM fhir_medication_dbx WHERE patient_id = $1 AND btrim(coalesce(medication_code,'')) <> ''", [id])).rows.map(x => x.c);
      const keys = new Set(codes.map(c => Object.keys(M).find(k => M[k].code === c)).filter(Boolean));
      const want = T.RISKY_PAIRS.filter(p => keys.has(p.a) && keys.has(p.b)).length;
      const o2 = v2.sections[0].rows.find(x => x[0] === id);
      assert.deepStrictEqual([o2[1], o2[2], o2[3]], [codes.length, keys.size, want], id + ' V2');
      assert.strictEqual(v2.sections[1].rows.filter(x => x[0] === id).length, want, id + ' V2 pair rows'); coded += codes.length;
      const o1 = v1.sections[0].rows.find(x => x[0] === id); if (!/textonly/.test(id)) assert.deepStrictEqual([o1[1], o1[2]], [keys.size, want], id + ' V1 agrees with V2 (demo pack carries both)');
    }
    assert.ok(coded > 0, 'the pack has coded drugs');
    const v4 = await run('v4');
    for (const id of ids) {
      const both = (await pool.query("SELECT EXISTS (SELECT 1 FROM fhir_allergy_dbx WHERE patient_id = $1 AND json_content->'code'->'coding'->0->>'code' = $2) AND EXISTS (SELECT 1 FROM fhir_medication_dbx WHERE patient_id = $1 AND medication_code = $3) AS hit", [id, PEN.code, AMX.code])).rows[0].hit;
      for (const out of [v2, v4]) assert.strictEqual(out.sections.find(x => x.id === 'conflicts').rows.filter(x => x[0] === id).length, both ? 1 : 0, `${id} ${out.mode} conflicts`);
    }
    const textOnly = v1.sections[0].rows.find(x => /textonly/.test(x[0])); assert.ok(textOnly && textOnly[1] > 0, 'V1 reads the text-only case');
    assert.strictEqual(v2.sections[0].rows.find(x => /textonly/.test(x[0]))[1], 0, 'V2 sees no codes for it');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
