'use strict';
// Checks for row D1c3: case-catalog.js, analytic 1 "Case snapshot" in V2. Stub pool for the logic and the routes; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const DM = T.CONDITIONS.diabetes, MET = T.MEDICATIONS.metformin, PEN = T.ALLERGENS.penicillin;

// A stub read-only pool. It answers the engine's own queries and the four snapshot queries (told apart by the tail of the SQL).
function stub({ p = [], dx = [], rx = [], al = [], suffixes = ['demo'] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: suffixes.map(suffix => ({ suffix })) };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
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

test('the analytic is valid, offers V2 only, and registers once', () => {
  for (const a of C.ANALYTICS) assert.ok(E.validateAnalytic(a).ok, a.id);
  assert.deepStrictEqual(C.ANALYTICS.map(a => [a.id, E.modesOf(a)]), [['case-snapshot', ['v2']]]);
  const eng = E.createEngine({ getPool: () => null }); C.registerAll(eng);
  assert.deepStrictEqual(eng.list(), [{ id: 'case-snapshot', title: 'Case snapshot', modes: ['v2'] }]);
  assert.throws(() => C.registerAll(eng), /already registered/);
  assert.throws(() => C.registerAll({}), /needs an engine/);
});

test('V2 gives one row per case, coded problems and drugs with demo names, allergies, and says what it cannot read', async () => {
  const s = stub({
    p: [{ patient_id: 'p1', gender: 'female', age_years: 41 }, { patient_id: 'p2', gender: 'male', age_years: null }],
    dx: [{ patient_id: 'p2', code: 'ZZZ', code_system: null, n: 1 }, { patient_id: 'outsider', code: 'X', code_system: null, n: 9 }, { patient_id: 'p1', code: DM.code, code_system: 'http://snomed.info/sct', n: 3 }, { patient_id: 'p1', code: null, code_system: null, n: 2 }, { patient_id: 'p1', code: '  ', code_system: null, n: 1 }],
    rx: [{ patient_id: 'p1', code: MET.code, n: 2 }, { patient_id: 'p2', code: null, n: 4 }],
    al: [{ patient_id: 'p1', substance: PEN.code, reaction: 'rash', severity: 'mild', n: 1 }, { patient_id: 'p1', substance: 'free text', reaction: null, severity: null, n: 2 }]
  });
  const r = await s.eng.run(req({ asOf: '2026-01-31' }));
  const [ov, pb, dr, al] = r.sections;
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'problems', 'drugs', 'allergies']);
  assert.deepStrictEqual(ov.rows, [['p1', 41, 'female', 1, 3, 1, 0, 3], ['p2', null, 'male', 1, 0, 0, 4, 0]]);
  assert.ok(!JSON.stringify(r).includes('outsider'), 'rows for a patient outside the basket are ignored');
  assert.deepStrictEqual(pb.rows, [['p1', DM.code, 'http://snomed.info/sct', DM.display, 3], ['p2', 'ZZZ', null, null, 1]], 'cases in basket order, names only from the demo dictionary');
  assert.deepStrictEqual(dr.rows, [['p1', MET.code, MET.display, 2]]);
  assert.deepStrictEqual(al.rows, [['p1', PEN.code, PEN.display, 'rash', 'mild', 1], ['p1', 'free text', null, null, null, 2]]);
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

test('V1 and V4 are refused until their rows are built, and V3/V5 are refused as before', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }] });
  for (const [mode, status, code] of [['v1', 400, 'MODE_NOT_OFFERED'], ['v4', 400, 'MODE_NOT_OFFERED'], ['v3', 400, 'BAD_MODE'], ['v5', 400, 'BAD_MODE'], ['v9', 400, 'BAD_MODE']])
    await assert.rejects(s.eng.run(req({ mode, patientIds: ['p1'] })), e => e.status === status && e.code === code, mode);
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
    assert.deepStrictEqual(cat.json.analytics, [{ id: 'case-snapshot', title: 'Case snapshot', modes: ['v2'] }]);
    const a = await call('POST', '/api/case-analytics/run', { id: 'case-snapshot', cases: ['batch:demo/p1'], context: { asOf: '2026-01-31' } });
    assert.strictEqual(a.status, 200, JSON.stringify(a.json));
    assert.deepStrictEqual([a.json.result.mode, a.json.result.sections[0].rows, a.json.result.cached], ['v2', [['p1', 30, 'female', 0, 0, 0, 0, 0]], false]);
    assert.ok(E.validateResult(a.json.result).ok);
    const b = await call('POST', '/api/case-analytics/run', { id: 'case-snapshot', cases: ['batch:demo/p1'], mode: 'v4' });
    assert.deepStrictEqual([b.status, b.json.code], [400, 'MODE_NOT_OFFERED']);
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
