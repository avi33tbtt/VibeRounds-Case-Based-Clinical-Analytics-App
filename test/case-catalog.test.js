'use strict';
// Checks for rows D1c3 and D1d1: case-catalog.js, analytic 1 "Case snapshot" in V2 and V4. Stub pool for the logic and the routes; one real-database test at the end.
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

test('the analytic is valid, offers V2 and V4, and registers once', () => {
  for (const a of C.ANALYTICS) assert.ok(E.validateAnalytic(a).ok, a.id);
  assert.deepStrictEqual(C.ANALYTICS.map(a => [a.id, E.modesOf(a)]), [['case-snapshot', ['v2', 'v4']]]);
  const eng = E.createEngine({ getPool: () => null }); C.registerAll(eng);
  assert.deepStrictEqual(eng.list(), [{ id: 'case-snapshot', title: 'Case snapshot', modes: ['v2', 'v4'] }]);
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

test('V1 is refused until its row is built, and V3/V5 are refused as before', async () => {
  const s = stub({ p: [{ patient_id: 'p1', gender: 'f', age_years: 1 }] });
  for (const [mode, status, code] of [['v1', 400, 'MODE_NOT_OFFERED'], ['v3', 400, 'BAD_MODE'], ['v5', 400, 'BAD_MODE'], ['v9', 400, 'BAD_MODE']])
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
    assert.deepStrictEqual(cat.json.analytics, [{ id: 'case-snapshot', title: 'Case snapshot', modes: ['v2', 'v4'] }]);
    const a = await call('POST', '/api/case-analytics/run', { id: 'case-snapshot', cases: ['batch:demo/p1'], context: { asOf: '2026-01-31' } });
    assert.strictEqual(a.status, 200, JSON.stringify(a.json));
    assert.deepStrictEqual([a.json.result.mode, a.json.result.sections[0].rows, a.json.result.cached], ['v2', [['p1', 30, 'female', 0, 0, 0, 0, 0]], false]);
    assert.ok(E.validateResult(a.json.result).ok);
    const b = await call('POST', '/api/case-analytics/run', { id: 'case-snapshot', cases: ['batch:demo/p1'], mode: 'v1' });
    assert.deepStrictEqual([b.status, b.json.code], [400, 'MODE_NOT_OFFERED']);
  } finally { await new Promise(r => srv.close(r)); }
});

// ---- D1d1: Case snapshot V4 ----
const req4 = (o = {}) => req({ mode: 'v4', ...o });
const d4 = (id, code, n_asof, first, last, extra = {}) => ({ patient_id: id, code, code_system: null, n_asof, n_undated: 0, n_after: 0, first_date: first, last_date: last, ...extra });

test('V4 lists codes with first and last recorded date, leaves out records after the as-of date, and counts undated ones', async () => {
  const s = stub({
    p: [{ patient_id: 'p1', gender: 'female', age_years: 41 }, { patient_id: 'p2', gender: 'male', age_years: 30 }],
    dx4: [d4('p2', 'ZZZ', 1, '2021-02-03', '2021-02-03'), d4('outsider', 'X', 9, '2020-01-01', '2020-01-02'), d4('p1', DM.code, 2, '2019-05-01', '2020-06-07', { code_system: 'http://snomed.info/sct', n_undated: 1, n_after: 3 }),
      d4('p1', '555', 0, null, null, { n_after: 2 }), d4('p1', null, 0, null, null, { n_after: 1, n_undated: 2 })],
    rx4: [d4('p1', MET.code, 4, '2020-01-01', '2020-12-01', { n_after: 1 }), d4('p2', null, 3, '2020-01-01', '2020-01-09')],
    en4: [{ patient_id: 'p1', last_date: '2020-12-24' }, { patient_id: 'p2', last_date: null }],
    al: [{ patient_id: 'p1', substance: PEN.code, reaction: 'rash', severity: 'mild', n: 1 }]
  });
  const r = await s.eng.run(req4({ asOf: '2021-01-01' }));
  const [ov, pb, dr, al] = r.sections;
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'problems', 'drugs', 'allergies']);
  assert.deepStrictEqual(ov.rows, [['p1', 41, 'female', 1, 3, 1, 0, 1, '2020-12-24', 7, 3], ['p2', 30, 'male', 1, 0, 0, 3, 0, null, 0, 0]]);
  assert.deepStrictEqual(pb.rows, [['p1', DM.code, 'http://snomed.info/sct', DM.display, 2, '2019-05-01', '2020-06-07', 1], ['p2', 'ZZZ', null, null, 1, '2021-02-03', '2021-02-03', 0]]);
  assert.deepStrictEqual(dr.rows, [['p1', MET.code, MET.display, 4, '2020-01-01', '2020-12-01', 0]]);
  assert.deepStrictEqual(al.rows, [['p1', PEN.code, PEN.display, 'rash', 'mild', 1]]);
  assert.ok(!JSON.stringify(r).includes('outsider'));
  assert.match(r.notes[0], /codes and record dates.*dated after 2021-01-01 are left out and counted.*not part of V4 yet.*Allergy records carry no date/);
  assert.ok(r.notes.includes('p1: 1 coded problem(s) and 0 coded drug(s) have records only after 2021-01-01, so they are left out.'));
  assert.ok(r.notes.includes('p1: 3 problem record(s) have no code, so V4 cannot list them (V1 reads their text).'));
  assert.ok(r.notes.includes('p2: 3 drug record(s) have no code, so V4 cannot list them (V1 reads their text).'));
  assert.ok(r.notes.includes('p1: 3 problem or drug record(s) have no date; they are counted but cannot be placed in time.'));
  assert.deepStrictEqual([r.mode, r.scope, r.egress.sent], ['v4', { cases: ['p1', 'p2'], asOf: '2021-01-01' }, false]);
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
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
