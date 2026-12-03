'use strict';
// Checks for row D2b: case-catalog.js, analytic 9 "Comorbidity and burden" in V1, V2 and V4. Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const { diabetes: DM, hypertension: HT, ckd: CKD, asthma: AS, copd: COPD, pneumonia: PN } = T.CONDITIONS;
const SNOMED = T.SYSTEMS.snomed;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ p = P, dx = [], dx1 = [], dx4 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/n_asof/.test(sql) && / FROM dx GROUP BY/.test(sql)) return { rows: dx4 };
    if (/AS label/.test(sql) && / FROM dx GROUP BY/.test(sql)) return { rows: dx1 };
    if (/ FROM dx GROUP BY/.test(sql)) return { rows: dx };
    return { rows: [] };
  }, release() {} };
  return { eng: (() => { const e = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(e); return e; })(), log };
}
const req = (o = {}) => ({ analyticId: 'comorbidity-burden', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const d4 = (id, code, n_asof, first, last, x = {}) => ({ patient_id: id, code, code_system: null, n_asof, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: first, last_date: last, ...x });
const l1 = (id, label, n) => ({ patient_id: id, label, source: 'name', n });

test('the analytic is registered with V1, V2 and V4 and asks for text columns in V1 and V4 only', () => {
  const a = C.ANALYTICS.find(x => x.id === 'comorbidity-burden');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.deepStrictEqual(a.text, ['v1', 'v4']);
});

test('V1 finds chronic conditions by word, leaves out negated mentions, ignores look-alike words, counts other and no-text records', async () => {
  const r = await stub({ dx1: [
    l1('p1', 'type 2 diabetes', 3), l1('p1', 'htn and ckd', 1), l1('p1', 'no diabetes', 2), l1('p1', 'pneumonia', 1), l1('p1', null, 2),
    l1('p2', 'denies chest pain, hypertension', 1), l1('p2', 'no history of asthma', 1), l1('p2', 'cadmium exposure', 1), l1('outsider', 'diabetes', 9)] }).eng.run(req({ mode: 'v1' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'conditions', 'pairs']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 3, 3, 1, 2, 2], ['p2', 1, 0, 1, 1, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', DM.display, 3], ['p1', CKD.display, 1], ['p1', HT.display, 1], ['p2', HT.display, 1]]);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', CKD.display, DM.display], ['p1', CKD.display, HT.display], ['p1', DM.display, HT.display]]);
  assert.ok(r.notes.includes('p1: 2 problem record(s) mention a chronic condition only after a negation word (such as "no" or "denies"), so they are left out.'));
  assert.ok(r.notes.includes('p1: 2 problem record(s) have no text, so V1 cannot read them (V2 reads their codes).'));
  assert.match(r.notes[0], /^V1 reads text only.*no order in time.*not from a clinician-reviewed list.*not a validated score/); assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('V1 counts a record that has one negated and one plain mention', async () => {
  const r = await stub({ dx1: [l1('p1', 'no ckd but diabetes', 4)] }).eng.run(req({ mode: 'v1', patientIds: ['p1'] }));
  assert.deepStrictEqual(r.sections[1].rows, [['p1', DM.display, 4]]); assert.strictEqual(r.sections[0].rows[0][4], 0);
});

test('V2 matches SNOMED codes (system empty or SNOMED), merges systems, counts other codes, reads no date or text', async () => {
  const s = stub({ dx: [
    { patient_id: 'p1', code: DM.code, code_system: SNOMED, n: 4 }, { patient_id: 'p1', code: DM.code, code_system: null, n: 1 }, { patient_id: 'p1', code: HT.code, code_system: null, n: 2 },
    { patient_id: 'p1', code: PN.code, code_system: null, n: 1 }, { patient_id: 'p1', code: CKD.code, code_system: 'other-sys', n: 1 }, { patient_id: 'p1', code: ' ', code_system: null, n: 2 },
    { patient_id: 'ghost', code: DM.code, code_system: null, n: 7 }] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 2, 1, 2, 2], ['p2', 0, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', DM.code, DM.display, 5], ['p1', HT.code, HT.display, 2]]);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', DM.display, HT.display]]);
  assert.ok(r.notes.includes('p1: 2 problem record(s) have no code, so V2 cannot read them (V1 reads their text).')); assert.ok(!JSON.stringify(r).includes('ghost'));
  const q = s.log.filter(x => / FROM dx GROUP BY/.test(x.sql)); assert.strictEqual(q.length, 1);
  assert.ok(!/_date|json_content/.test(q[0].sql.slice(q[0].sql.lastIndexOf(') SELECT '))), 'no date and no raw FHIR');
  assert.ok(!/ AS note| AS status/.test(s.log.find(x => /WITH /.test(x.sql) && / FROM p /.test(x.sql)).sql), 'V2 views have no text columns');
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(JSON.stringify(r.sections)));
});

test('V4 orders chronic conditions by first record (ties by code, undated last) with gaps, status, and leaves out later and non-chronic records', async () => {
  const s = stub({ dx4: [
    d4('p1', DM.code, 1, '2019-05-01', '2020-06-07', { n_active: 1, n_ended: 1, n_after: 1 }), d4('p1', HT.code, 2, '2021-03-01', '2022-01-01', { n_ended: 1 }), d4('p1', CKD.code, 1, '2021-03-01', '2021-03-01'),
    d4('p1', AS.code, 0, null, null, { n_undated: 2 }), d4('p1', COPD.code, 0, null, null, { n_after: 2 }), d4('p1', PN.code, 1, '2020-01-01', '2020-01-01'), d4('p1', null, 1, '2020-01-01', '2020-01-01', { n_after: 1 }),
    d4('p2', DM.code, 1, '2020-02-02', '2020-02-02', { code_system: SNOMED }), d4('p2', DM.code, 3, '2019-01-01', '2021-01-01', { n_active: 2 }), d4('outsider', DM.code, 9, '2020-01-01', '2020-01-02')] });
  const r = await s.eng.run(req({ mode: 'v4', asOf: '2022-12-31' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'accrual']);
  assert.deepStrictEqual(r.sections[1].rows, [
    ['p1', 1, DM.code, DM.display, '2019-05-01', '2020-06-07', 1, 0, 'active', null], ['p1', 2, HT.code, HT.display, '2021-03-01', '2022-01-01', 2, 0, 'resolved', 670],
    ['p1', 3, CKD.code, CKD.display, '2021-03-01', '2021-03-01', 1, 0, null, 0], ['p1', null, AS.code, AS.display, null, null, 0, 2, null, null],
    ['p2', 1, DM.code, DM.display, '2019-01-01', '2021-01-01', 4, 0, 'active', null]]);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 4, 6, 1, 1, 2, 670, 1, 2, 3, 2], ['p2', 1, 0, 1, 0, 0, 0, 0, 0, 0, 0]]);
  assert.ok(r.notes.includes('p1: 1 chronic condition(s) have records only after 2022-12-31, so they are left out.'));
  assert.ok(r.notes.includes('p1: 2 problem record(s) have no code, so V4 cannot read them (V1 reads their text).'));
  assert.ok(r.notes.includes('p1: 2 chronic problem record(s) have no date; they are counted but cannot be placed in the order.'));
  assert.match(r.notes[0], /order of their first recorded date.*not rebuilt as of the date.*not a validated score/); assert.ok(!JSON.stringify(r).includes('outsider'));
  const q = s.log.find(x => /n_asof/.test(x.sql)); assert.deepStrictEqual(q.params.slice(1), ['2022-12-31']); assert.ok(!/json_content|\bnote\b/.test(q.sql.slice(q.sql.lastIndexOf(') SELECT '))));
});

test('V4 without an as-of date cuts nothing and says so', async () => {
  const r = await stub({ dx4: [d4('p1', DM.code, 1, '2019-05-01', '2019-05-01'), d4('p1', HT.code, 1, '2019-05-11', '2019-05-11')] }).eng.run(req({ mode: 'v4', patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows[1][9], 10); assert.match(r.notes[0], /No as-of date was given/);
});

test('missing cases and more than 2000 rows or pairs are reported', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => ({ patient_id: 'p1', code: 'C' + String(i).padStart(4, '0'), code_system: null, n: 1 }));
  const s = stub({ p: [], dx: many, dx1: many.map(x => l1('p1', x.code, 1)), dx4: many.map(x => d4('p1', x.code, 1, '2020-01-01', '2020-01-01')) });
  for (const mode of ['v1', 'v2', 'v4']) { const r = await s.eng.run(req({ mode, patientIds: ['p1'] })); assert.ok(r.notes.includes('Only the first 2000 problem rows are listed; more exist.'), mode); assert.ok(r.notes.includes('p1: not found in this scope.'), mode); }
  const ids = Array.from({ length: 20 }, (_, i) => 'q' + i), codes = [...Object.values(T.CONDITIONS)].filter(d => d.chronic).map(d => d.code);
  const dx = ids.flatMap(id => codes.map(code => ({ patient_id: id, code, code_system: null, n: 1 })));
  const r = await stub({ p: ids.map(id => ({ patient_id: id, gender: 'x', age_years: 1 })), dx }).eng.run(req({ patientIds: ids }));
  assert.strictEqual(r.sections[2].rows.length, 2000); assert.ok(r.notes.includes('Only the first 2000 pair rows are listed; more exist.')); assert.strictEqual(r.sections[0].rows[0][2], codes.length * (codes.length - 1) / 2);
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the comorbidity analytic of the six demo cases agrees with the base tables in all three modes', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const AS = '2025-06-30', run = async mode => { const r = await call('/api/case-analytics/run', { id: 'comorbidity-burden', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: AS } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); return j.result || j; };
    const v1 = await run('v1'), v2 = await run('v2'), v4 = await run('v4');
    const chronic = Object.values(T.CONDITIONS).filter(d => d.chronic).map(d => d.code);
    let any = 0;
    for (const id of ids) {
      const q = (await pool.query("SELECT count(DISTINCT code)::int AS n FROM fhir_diagnosis_dbx WHERE patient_id = $1 AND code = ANY($2) AND (code_system IS NULL OR code_system = $3)", [id, chronic, SNOMED])).rows[0].n;
      const o2 = v2.sections[0].rows.find(x => x[0] === id), o4 = v4.sections[0].rows.find(x => x[0] === id);
      assert.strictEqual(o2[1], q, id + ' V2 distinct chronic codes'); assert.strictEqual(o2[2], q > 1 ? q * (q - 1) / 2 : 0, id + ' V2 pairs');
      assert.strictEqual(v2.sections[2].rows.filter(x => x[0] === id).length, o2[2], id + ' pair rows');
      const rows = v4.sections[1].rows.filter(x => x[0] === id), dts = rows.filter(x => x[4] !== null).map(x => x[4]);
      assert.deepStrictEqual(dts, dts.slice().sort(), id + ' ordered by first date'); assert.ok(dts.every(d => d <= AS), id + ' nothing after as-of');
      assert.deepStrictEqual(rows.map(x => x[1]).filter(x => x !== null), dts.map((_, i) => i + 1), id + ' order numbers');
      assert.ok(o4[1] <= q, id + ' V4 cannot see more conditions than V2'); any += q;
    }
    assert.ok(any > 0, 'the pack has chronic conditions');
    const textOnly = v1.sections[0].rows.find(x => /textonly/.test(x[0])); assert.ok(textOnly && textOnly[1] > 0, 'V1 reads the text-only case');
    assert.strictEqual(v2.sections[0].rows.find(x => /textonly/.test(x[0]))[1], 0, 'V2 sees no codes for it');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
