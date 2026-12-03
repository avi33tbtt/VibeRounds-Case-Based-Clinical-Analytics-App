'use strict';
// Checks for rows D3a1 and D3a2: case-catalog.js, analytic 3 "Medication history" in V1, V2 and V4 (V4 from prescription dates; assumed supply off by default). Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const { metformin: MET, lisinopril: LIS, insulin_glargine: INS } = T.MEDICATIONS;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ p = P, rx = [], rx1 = [], rx4 = [], gaps = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/lag\(/.test(sql)) return { rows: gaps };
    if (/n_asof/.test(sql) && / FROM rx GROUP BY/.test(sql)) return { rows: rx4 };
    if (/AS label/.test(sql) && / FROM rx GROUP BY/.test(sql)) return { rows: rx1 };
    if (/ FROM rx GROUP BY/.test(sql)) return { rows: rx };
    return { rows: [] };
  }, release() {} };
  return { eng: (() => { const e = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(e); return e; })(), log };
}
const req = (o = {}) => ({ analyticId: 'medication-history', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const l1 = (id, label, n, source = 'name') => ({ patient_id: id, label, source, n });

test('the analytic is registered with V1 to V5 and asks for text columns in V1 and V4 (V4 reads only the status)', () => {
  const a = C.ANALYTICS.find(x => x.id === 'medication-history');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.deepStrictEqual(a.text, ['v1', 'v4']); assert.deepStrictEqual(a.enrich, ['rx']);
});

test('V1 finds drugs by word, merges brand and generic, leaves out negated mentions, ignores look-alikes, lists other text, counts no-text records', async () => {
  const s = stub({ rx1: [
    l1('p1', 'metformin 500 mg', 3), l1('p1', 'glucophage', 1), l1('p1', 'no insulin', 2), l1('p1', 'vitamin d', 1), l1('p1', 'lantus and lisinopril', 1), l1('p1', null, 2),
    l1('p2', 'denies aspirin, warfarin', 1), l1('p2', 'no history of apixaban', 1), l1('p2', 'insulinoma', 1, 'narrative'), l1('outsider', 'metformin', 9)] });
  const r = await s.eng.run(req({ mode: 'v1' }));
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'drugs', 'other']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 3, 1, 2, 2], ['p2', 1, 1, 1, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', MET.display, 4], ['p1', INS.display, 1], ['p1', LIS.display, 1], ['p2', T.MEDICATIONS.warfarin.display, 1]]);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', 'vitamin d', 'name', 1], ['p2', 'insulinoma', 'narrative', 1]]);
  assert.ok(r.notes.includes('p1: 2 drug record(s) mention a drug only after a negation word (such as "no" or "denies"), so they are left out.'));
  assert.ok(r.notes.includes('p1: 2 drug record(s) have no text, so V1 cannot read them (V2 reads their codes).'));
  assert.match(r.notes[0], /^V1 reads text only.*no order in time, no start or stop and no drug class/); assert.ok(!JSON.stringify(r).includes('outsider'));
  assert.ok(/ AS note/.test(s.log.find(q => /WITH /.test(q.sql) && / FROM p /.test(q.sql)).sql), 'V1 asked for the text columns');
});

test('V2 lists coded drugs with demo names, most records first, counts unknown and uncoded records, reads no date or text', async () => {
  const s = stub({ rx: [{ patient_id: 'p1', code: MET.code, n: 5 }, { patient_id: 'p1', code: '999999', n: 9 }, { patient_id: 'p1', code: ' ', n: 3 }, { patient_id: 'p1', code: LIS.code, n: 5 }, { patient_id: 'ghost', code: MET.code, n: 7 }] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'drugs']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 3, 2, 3], ['p2', 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', '999999', null, 9], ['p1', LIS.code, LIS.display, 5], ['p1', MET.code, MET.display, 5]]);
  assert.ok(r.notes.includes('p1: 3 drug record(s) have no code, so V2 cannot list them (V1 reads their text).')); assert.match(r.notes[0], /^V2 uses codes only.*no drug class/); assert.ok(!JSON.stringify(r).includes('ghost'));
  const q = s.log.filter(x => / FROM rx GROUP BY/.test(x.sql)); assert.strictEqual(q.length, 1);
  assert.ok(!/_date|json_content/.test(q[0].sql.slice(q[0].sql.lastIndexOf(') SELECT '))), 'no date and no raw FHIR');
  assert.ok(!/ AS note| AS status/.test(s.log.find(x => /WITH /.test(x.sql) && / FROM p /.test(x.sql)).sql), 'V2 views have no text columns');
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(JSON.stringify(r.sections)));
});

test('missing cases and a section of more than 2000 rows are reported in both modes', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => ({ patient_id: 'p1', code: 'C' + String(i).padStart(4, '0'), n: 1 }));
  const s = stub({ p: [], rx: many, rx1: many.map(x => l1('p1', 'x' + x.code, 1)) });
  for (const mode of ['v1', 'v2']) { const r = await s.eng.run(req({ mode, patientIds: ['p1'] })); assert.ok(r.notes.includes('Only the first 2000 drug rows are listed; more exist.'), mode); assert.ok(r.notes.includes('p1: not found in this scope.'), mode); }
});

test('the problem-list note about 2000 rows is unchanged by the shared helper', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => ({ patient_id: 'p1', code: 'C' + String(i).padStart(4, '0'), code_system: null, n: 1 }));
  const client = { async query(sql) { if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] }; if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: [{ patient_id: 'p1' }] }; if (/ FROM p ORDER BY/.test(sql)) return { rows: P.slice(0, 1) }; if (/ FROM dx GROUP BY/.test(sql)) return { rows: many }; return { rows: [] }; }, release() {} };
  const e = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(e);
  const r = await e.run({ analyticId: 'problem-list', scope: 'batch:demo', patientIds: ['p1'], mode: 'v2' });
  assert.ok(r.notes.includes('Only the first 2000 problem rows are listed; more exist.'));
});

const r4 = (id, code, o = {}) => ({ patient_id: id, code, n_asof: 1, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: null, last_date: null, ...o });
test('V4 lists drugs by first prescribed date with records, gaps and stored status; no episodes and no assumption by default', async () => {
  const s = stub({ rx4: [
    r4('p1', LIS.code, { n_asof: 2, n_ended: 2, first_date: '2024-03-01', last_date: '2024-06-01' }), r4('p1', MET.code, { n_asof: 3, n_active: 1, n_ended: 2, first_date: '2023-01-10', last_date: '2025-01-10', n_after: 1 }),
    r4('p1', '999999', { n_asof: 0, n_undated: 2 }), r4('p1', ' ', { n_asof: 1, n_undated: 1, n_after: 1 }), r4('p1', INS.code, { n_asof: 0, n_after: 2 }), r4('ghost', MET.code)],
    gaps: [{ patient_id: 'p1', code: MET.code, min_gap: 30, max_gap: 400, n_after_supply: 0, n_overlap: 0 }, { patient_id: 'p1', code: LIS.code, min_gap: 92, max_gap: 92, n_after_supply: 0, n_overlap: 0 }] });
  const r = await s.eng.run(req({ mode: 'v4', asOf: '2025-03-01' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'drugs']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 3, 3, 4, 3], ['p2', 0, 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 1, MET.code, MET.display, '2023-01-10', '2025-01-10', 3, 0, 'active', 30, 400, 50], ['p1', 2, LIS.code, LIS.display, '2024-03-01', '2024-06-01', 2, 0, 'ended', 92, 92, 273], ['p1', null, '999999', null, null, null, 0, 2, null, null, null, null]]);
  assert.match(r.notes[0], /^V4 uses codes and record dates, cut at 2025-03-01.*no stop date.*no drug class.*Assumed supply length is off/);
  assert.ok(r.notes.includes('p1: 3 drug record(s) have no code, so V4 cannot list them (V1 reads their text).'));
  assert.ok(r.notes.includes('p1: 1 coded drug(s) have records only after 2025-03-01, so they are left out.')); assert.ok(r.notes.includes('p1: 3 drug record(s) have no date; they are counted but cannot be placed in time.'));
  assert.ok(!JSON.stringify(r).includes('ghost') && !/episode|ASSUMPTION/.test(JSON.stringify(r.sections)));
  const g = s.log.find(x => /lag\(/.test(x.sql)); assert.deepStrictEqual(g.params.slice(1), ['2025-03-01', null], 'no supply value is sent by default');
  const own = g.sql.slice(g.sql.indexOf('SELECT patient_id, code, MIN(gap)')); assert.ok(!/json_content|note|display/.test(own), 'the gap query reads dates and codes only');
});

test('V4 with assumed supply adds an episodes section that says it is an assumption; a bad value is refused', async () => {
  const s = stub({ rx4: [r4('p1', MET.code, { n_asof: 4, n_active: 4, first_date: '2024-01-01', last_date: '2024-12-20' }), r4('p1', LIS.code, { n_asof: 1, first_date: '2020-05-05', last_date: '2020-05-05' })],
    gaps: [{ patient_id: 'p1', code: MET.code, min_gap: 20, max_gap: 120, n_after_supply: 1, n_overlap: 2 }] });
  const r = await s.eng.run(req({ mode: 'v4', asOf: '2025-01-10', params: { supplyDays: 30 } })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'drugs', 'supply']); assert.match(r.sections[2].title, /assumption, not data/);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', LIS.code, LIS.display, 30, 1, 0, '2020-06-04', false], ['p1', MET.code, MET.display, 30, 2, 2, '2025-01-19', true]]);
  assert.match(r.notes[0], /ASSUMPTION, not data: each record is taken to cover 30 day\(s\)/); assert.ok(!/Assumed supply length is off/.test(r.notes[0]));
  assert.strictEqual(s.log.find(x => /lag\(/.test(x.sql)).params[2], 30);
  const edge = await s.eng.run(req({ mode: 'v4', asOf: '2025-01-19', params: { supplyDays: 30 } })); assert.deepStrictEqual(edge.sections[2].rows.map(x => x[7]), [false, true], 'an assumed end on the as-of date still counts as covered');
  const nxt = await s.eng.run(req({ mode: 'v4', asOf: '2025-01-20', params: { supplyDays: 30 } })); assert.deepStrictEqual(nxt.sections[2].rows.map(x => x[7]), [false, false]);
  const open = await stub({ rx4: [r4('p1', MET.code, { first_date: '2024-01-01', last_date: '2024-12-20' })] }).eng.run(req({ mode: 'v4', params: { supplyDays: 10 } }));
  assert.strictEqual(open.sections[2].rows[0][7], null, 'covered needs an as-of date'); assert.match(open.notes[0], /covered needs an as-of date/);
  for (const bad of [0, 366, 1.5, '30', true, [], {}]) await assert.rejects(stub().eng.run(req({ mode: 'v4', params: { supplyDays: bad } })), e => e.status === 400 && e.code === 'BAD_REQUEST', JSON.stringify(bad));
});

test('missing cases and a V4 section of more than 2000 rows are reported', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => r4('p1', 'C' + String(i).padStart(4, '0'), { first_date: '2024-01-01', last_date: '2024-01-01' }));
  const r = await stub({ p: [], rx4: many }).eng.run(req({ mode: 'v4', patientIds: ['p1'] }));
  assert.ok(r.notes.includes('Only the first 2000 drug rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the medication history of the six demo cases agrees with the base tables in V1 and V2', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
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
    const run = async mode => { const r = await call('/api/case-analytics/run', { id: 'medication-history', mode, cases: ids.map(id => `batch:dbx/${id}`) }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); return j.result || j; };
    const v1 = await run('v1'), v2 = await run('v2'); let coded = 0;
    for (const id of ids) {
      const q = (await pool.query("SELECT count(DISTINCT medication_code) FILTER (WHERE btrim(coalesce(medication_code,'')) <> '')::int AS coded, count(*) FILTER (WHERE btrim(coalesce(medication_code,'')) = '')::int AS uncoded, count(*)::int AS total FROM fhir_medication_dbx WHERE patient_id = $1", [id])).rows[0];
      const o2 = v2.sections[0].rows.find(x => x[0] === id); assert.deepStrictEqual([o2[1], o2[3]], [q.coded, q.uncoded], id + ' V2'); coded += q.coded;
      assert.strictEqual(v2.sections[1].rows.filter(x => x[0] === id).reduce((a, x) => a + x[3], 0), q.total - q.uncoded, id + ' V2 record total');
      const o1 = v1.sections[0].rows.find(x => x[0] === id); if (!/textonly/.test(id)) assert.strictEqual(o1[1], o2[2], id + ' V1 names the same drugs as V2 codes (demo pack carries both)');
    }
    assert.ok(coded > 0, 'the pack has coded drugs');
    const textOnly = v1.sections[0].rows.find(x => /textonly/.test(x[0])); assert.ok(textOnly && textOnly[1] > 0, 'V1 reads the text-only case');
    assert.strictEqual(v2.sections[0].rows.find(x => /textonly/.test(x[0]))[1], 0, 'V2 sees no codes for it');
    const run4 = async params => { const r = await call('/api/case-analytics/run', { id: 'medication-history', mode: 'v4', args: params, context: { asOf: '2100-01-01' }, cases: ids.map(id => `batch:dbx/${id}`) }); const j = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(j)); return j.result || j; };
    const v4 = await run4({}), v4s = await run4({ supplyDays: 30 }); assert.deepStrictEqual(v4.sections.map(x => x.id), ['overview', 'drugs']); assert.deepStrictEqual(v4s.sections.map(x => x.id), ['overview', 'drugs', 'supply']);
    let dated = 0, gapsSeen = 0;
    for (const id of ids) for (const row of v4.sections[1].rows.filter(x => x[0] === id)) {
      const ds = (await pool.query("SELECT to_char(prescribed_date::date, 'YYYY-MM-DD') AS d FROM fhir_medication_dbx WHERE patient_id = $1 AND medication_code = $2 AND prescribed_date IS NOT NULL ORDER BY prescribed_date::date", [id, row[2]])).rows.map(x => x.d);
      const gap = ds.slice(1).map((d, i) => Math.round((Date.parse(d) - Date.parse(ds[i])) / 864e5));
      assert.deepStrictEqual([row[4], row[5], row[6] - 0, row[9], row[10]], [ds[0] || null, ds[ds.length - 1] || null, row[6], gap.length ? Math.min(...gap) : null, gap.length ? Math.max(...gap) : null], id + ' ' + row[2]);
      dated += ds.length; gapsSeen += gap.length;
      if (ds.length) { const sr = v4s.sections[2].rows.find(x => x[0] === id && x[1] === row[2]); assert.ok(sr && sr[4] === 1 + gap.filter(g => g > 30).length && sr[5] === gap.filter(g => g < 30).length, id + ' episodes'); }
    }
    assert.ok(dated > 0, 'the pack has dated drug records'); assert.ok(gapsSeen > 0, 'the pack has repeat prescriptions');
    const obs = [...new Set(v4.sections[1].rows.flatMap(x => [x[9], x[10]]).filter(g => Number.isInteger(g) && g >= 1 && g <= 365))].slice(0, 4);
    for (const sd of obs) { const e = await run4({ supplyDays: sd }); for (const id of ids) for (const row of e.sections[2].rows.filter(x => x[0] === id)) {
      const gs = (await pool.query("SELECT (d - lag(d) OVER (ORDER BY d))::int AS g FROM (SELECT prescribed_date::date AS d FROM fhir_medication_dbx WHERE patient_id = $1 AND medication_code = $2 AND prescribed_date IS NOT NULL) x", [id, row[1]])).rows.map(x => x.g).filter(g => g !== null);
      assert.deepStrictEqual([row[4], row[5]], [1 + gs.filter(g => g > sd).length, gs.filter(g => g < sd).length], `${id} ${row[1]} supply ${sd}`); } }
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
