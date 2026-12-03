'use strict';
// Checks for row D2a: case-catalog.js, analytic 2 "Problem list and chronology" in V1, V2 and V4. Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const DM = T.CONDITIONS.diabetes;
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
const req = (o = {}) => ({ analyticId: 'problem-list', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const d4 = (id, code, n_asof, first, last, x = {}) => ({ patient_id: id, code, code_system: null, n_asof, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: first, last_date: last, ...x });
const body = sql => sql.slice(sql.lastIndexOf(') SELECT ') + 2);

test('the analytic is registered with V1 to V5 (V3 and V5 declare `enrich`) and asks for text columns in V1 and V4 only', () => {
  const a = C.ANALYTICS.find(x => x.id === 'problem-list');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.deepStrictEqual(a.enrich, ['dx']); assert.deepStrictEqual(a.text, ['v1', 'v4']);
});

test('V1 lists problems by text, most records first, counts records without text, and says there is no order in time', async () => {
  const s = stub({ dx1: [{ patient_id: 'p2', label: 'asthma', source: 'name', n: 1 }, { patient_id: 'p1', label: 'cough', source: 'narrative', n: 1 }, { patient_id: 'p1', label: 'type 2 diabetes', source: 'name', n: 3 }, { patient_id: 'p1', label: null, source: 'narrative', n: 2 }, { patient_id: 'ghost', label: 'x', source: 'name', n: 9 }] });
  const r = await s.eng.run(req({ mode: 'v1' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'problems']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 2, 2], ['p2', 1, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'type 2 diabetes', 'name', 3], ['p1', 'cough', 'narrative', 1], ['p2', 'asthma', 'name', 1]]);
  assert.match(r.notes[0], /^V1 reads text only.*no order in time/); assert.ok(r.notes.includes('p1: 2 problem record(s) have no text, so V1 cannot list them (V2 reads their codes).'));
  assert.ok(!JSON.stringify(r).includes('ghost'));
  assert.ok(/ AS note/.test(s.log.find(q => /WITH /.test(q.sql) && / FROM p /.test(q.sql)).sql), 'V1 asked for the text columns');
});

test('V2 lists coded problems with demo names, most records first, counts code systems, reads no date', async () => {
  const s = stub({ dx: [{ patient_id: 'p1', code: 'ZZZ', code_system: 'sys-b', n: 5 }, { patient_id: 'p1', code: DM.code, code_system: 'sys-a', n: 4 }, { patient_id: 'p1', code: ' ', code_system: null, n: 2 }, { patient_id: 'p2', code: 'AAA', code_system: 'sys-a', n: 1 }] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 2, 2, 2], ['p2', 1, 0, 1]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'ZZZ', 'sys-b', null, 5], ['p1', DM.code, 'sys-a', DM.display, 4], ['p2', 'AAA', 'sys-a', null, 1]]);
  assert.ok(r.notes.includes('p1: 2 problem record(s) have no code, so V2 cannot list them (V1 reads their text).'));
  const q = s.log.filter(x => / FROM dx GROUP BY/.test(x.sql)); assert.strictEqual(q.length, 1);
  assert.ok(!/_date|json_content/.test(body(q[0].sql)), 'no date and no raw FHIR');
  assert.ok(!/ AS note| AS status/.test(s.log.find(x => /WITH /.test(x.sql) && / FROM p /.test(x.sql)).sql), 'V2 views have no text columns');
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(JSON.stringify(r.sections)));
});

test('V4 orders problems by first recorded date, undated last, with status, undated and days to the as-of date', async () => {
  const s = stub({ dx4: [
    d4('p1', 'B', 2, '2021-03-01', '2022-01-01', { n_ended: 1 }), d4('p1', 'A', 1, '2019-05-01', '2020-06-07', { code_system: 'sys', n_active: 1, n_ended: 1, n_undated: 1, n_after: 3 }),
    d4('p1', 'U', 0, null, null, { n_undated: 2 }), d4('p1', 'LATE', 0, null, null, { n_after: 2 }), d4('p1', null, 1, '2020-01-01', '2020-01-01', { n_after: 1 }),
    d4('p2', 'C', 1, '2020-02-02', '2020-02-02'), d4('outsider', 'X', 9, '2020-01-01', '2020-01-02')] });
  const r = await s.eng.run(req({ mode: 'v4', asOf: '2022-12-31' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'chronology']);
  assert.deepStrictEqual(r.sections[1].rows, [
    ['p1', 1, 'A', 'sys', null, '2019-05-01', '2020-06-07', 1, 1, 'active', 1340], ['p1', 2, 'B', null, null, '2021-03-01', '2022-01-01', 2, 0, 'resolved', 670],
    ['p1', null, 'U', null, null, null, null, 0, 2, null, null], ['p2', 1, 'C', null, null, '2020-02-02', '2020-02-02', 1, 0, null, 1063]]);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 3, 1, 1, 1, 2, 6, 3], ['p2', 1, 0, 0, 1, 0, 0, 0]]);
  assert.ok(r.notes.includes('p1: 1 coded problem(s) have records only after 2022-12-31, so they are left out.'));
  assert.ok(r.notes.includes('p1: 2 problem record(s) have no code, so V4 cannot list them (V1 reads their text).'));
  assert.ok(r.notes.includes('p1: 3 problem record(s) have no date; they are counted but cannot be placed in time.'));
  assert.match(r.notes[0], /ordered by first recorded date.*not rebuilt as of the date/); assert.ok(!JSON.stringify(r).includes('outsider'));
  const q = s.log.find(x => /n_asof/.test(x.sql)); assert.deepStrictEqual(q.params.slice(1), ['2022-12-31']); assert.ok(!/json_content|\bnote\b/.test(body(q.sql)));
});

test('V4 without an as-of date cuts nothing and gives no day counts', async () => {
  const r = await stub({ dx4: [d4('p1', 'A', 1, '2019-05-01', '2019-05-01')] }).eng.run(req({ mode: 'v4', patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows[0][10], null); assert.match(r.notes[0], /No as-of date was given.*Days since first need an as-of date/);
});

test('missing cases and a section of more than 2000 rows are reported in every mode', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => ({ patient_id: 'p1', code: 'C' + String(i).padStart(4, '0'), code_system: null, n: 1 }));
  const s = stub({ p: [], dx: many, dx1: many.map(x => ({ patient_id: 'p1', label: x.code, source: 'name', n: 1 })), dx4: many.map(x => d4('p1', x.code, 1, '2020-01-01', '2020-01-01')) });
  for (const mode of ['v1', 'v2', 'v4']) {
    const r = await s.eng.run(req({ mode, patientIds: ['p1'] }));
    assert.strictEqual(r.sections[1].rows.length, 2000, mode); assert.ok(r.notes.includes('Only the first 2000 problem rows are listed; more exist.'), mode); assert.ok(r.notes.includes('p1: not found in this scope.'), mode);
  }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the problem list of the six demo cases agrees with the base tables in all three modes', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const AS = '2025-06-30', run = async mode => { const r = await call('/api/case-analytics/run', { id: 'problem-list', mode, cases: ids.map(id => `batch:dbx/${id}`), context: { asOf: AS } }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); assert.ok(E.validateResult(j.result).ok); return j.result; };
    const one = async (sql, id) => (await pool.query(sql, /\$2/.test(sql) ? [id, AS] : [id])).rows[0];
    const v2 = await run('v2'), v4 = await run('v4'), v1 = await run('v1');
    for (const row of v2.sections[0].rows) {
      const q = await one("SELECT count(DISTINCT (code, code_system)) FILTER (WHERE btrim(coalesce(code,'')) <> '')::int AS coded, count(*) FILTER (WHERE btrim(coalesce(code,'')) = '')::int AS uncoded FROM fhir_diagnosis_dbx WHERE patient_id = $1", row[0]);
      assert.deepStrictEqual([row[1], row[2]], [q.coded, q.uncoded], row[0] + ' V2');
    }
    let dated = 0;
    for (const id of ids) {
      const rows = v4.sections[1].rows.filter(x => x[0] === id), dts = rows.filter(x => x[5] !== null).map(x => x[5]);
      assert.deepStrictEqual(dts, dts.slice().sort(), id + ' ordered by first date'); assert.deepStrictEqual(rows.map(x => x[1]).filter(x => x !== null), dts.map((_, i) => i + 1), id + ' order numbers');
      assert.ok(rows.every((x, i) => i === 0 || x[5] !== null || rows[i - 1][5] === null), id + ' undated last'); assert.ok(dts.every(d => d <= AS), id + ' nothing after as-of');
      const q = await one("SELECT count(*) FILTER (WHERE onset_date::date > $2::date)::int AS after FROM fhir_diagnosis_dbx WHERE patient_id = $1", id);
      assert.strictEqual(v4.sections[0].rows.find(x => x[0] === id)[6], q.after, id + ' after as-of'); dated += dts.length;
      for (const x of rows) { const m = await pool.query("SELECT to_char(min(onset_date::date), 'YYYY-MM-DD') AS f FROM fhir_diagnosis_dbx WHERE patient_id = $1 AND code = $3 AND onset_date::date <= $2::date", [id, AS, x[2]]); if (x[5]) assert.strictEqual(x[5], m.rows[0].f, id + ' ' + x[2]); }
    }
    assert.ok(dated > 0, 'the pack has dated problems');
    const textOnly = v1.sections[0].rows.find(x => /textonly/.test(x[0])); assert.ok(textOnly && textOnly[1] > 0, 'V1 reads the text-only case');
    assert.strictEqual(v2.sections[0].rows.find(x => /textonly/.test(x[0]))[1], 0, 'V2 sees no codes for it');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
