'use strict';
// Checks for row D3a1: case-catalog.js, analytic 3 "Medication history" in V1 and V2 (V4 follows in D3a2). Stub pool for the logic; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const quiet = { log() {}, warn() {}, error() {} };
const { metformin: MET, lisinopril: LIS, insulin_glargine: INS } = T.MEDICATIONS;
const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];

function stub({ p = P, rx = [], rx1 = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/AS label/.test(sql) && / FROM rx GROUP BY/.test(sql)) return { rows: rx1 };
    if (/ FROM rx GROUP BY/.test(sql)) return { rows: rx };
    return { rows: [] };
  }, release() {} };
  return { eng: (() => { const e = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(e); return e; })(), log };
}
const req = (o = {}) => ({ analyticId: 'medication-history', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const l1 = (id, label, n, source = 'name') => ({ patient_id: id, label, source, n });

test('the analytic is registered with V1 and V2 only, asks for text columns in V1 only, and V4 is refused', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'medication-history');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2']); assert.deepStrictEqual(a.text, ['v1']);
  await assert.rejects(stub().eng.run(req({ mode: 'v4' })), e => e.status === 400 && e.code === 'MODE_NOT_OFFERED');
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
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
