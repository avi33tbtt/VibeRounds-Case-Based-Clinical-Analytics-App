'use strict';
// Checks for row D1c2: /api/case-analytics/catalog and /run (validation, statuses, audit, no leaks). Stub read-only pool; one real-database test at the end.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');

const quiet = { log() {}, warn() {}, error() {} };
const ok = (id, scope = 'batch:demo') => `${scope}/${id}`;

async function setup({ have = ['p1', 'p2', 'p3'], suffixes = ['demo'] } = {}) {
  const audit = [], log = [];
  const client = { async query(sql, params) { log.push(sql); if (/information_schema/.test(sql)) return { rows: suffixes.map(suffix => ({ suffix })) };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: have.filter(id => params[0].includes(id)).map(patient_id => ({ patient_id })) };
    if (/AS dx, /.test(sql)) return { rows: [{ p: 1 }] }; return { rows: [{ n: 4 }] }; }, release() {} };
  const pool = { query: async () => ({ rows: [] }), connect: async () => client };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  let runs = 0;
  app.locals.caseAnalytics.register({ id: 'count', title: 'Count', v3: async (p, ctx) => { runs++; return { sections: [{ id: 's', title: 'n', kind: 'text', text: String((await ctx.query('SELECT count(*)::int AS n FROM dx'))[0].n) }], notes: ['asOf ' + ctx.asOf] }; }, v4: async () => { throw new Error('secret: password=hunter2'); } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const call = async (method, path, body) => { const res = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  return { call, audit, log, runs: () => runs, close: () => new Promise(r => srv.close(r)) };
}
const run = (s, o = {}) => s.call('POST', '/api/case-analytics/run', { id: 'count', cases: [ok('p1'), ok('p2')], ...o });

test('catalog lists the analytics and the offered modes', async () => {
  const s = await setup(); try {
    const r = await s.call('GET', '/api/case-analytics/catalog');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.json, { success: true, analytics: [{ id: 'case-snapshot', title: 'Case snapshot', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'problem-list', title: 'Problem list and chronology', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'comorbidity-burden', title: 'Comorbidity and burden', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'medication-history', title: 'Medication history', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'medication-safety', title: 'Medication safety', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'allergy-profile', title: 'Allergy profile', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'lab-trends', title: 'Lab and vital trends', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'chronic-control', title: 'Chronic disease control', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'encounter-history', title: 'Encounter history', modes: ['v1', 'v2', 'v4'] }, { id: 'care-gaps', title: 'Care gaps and screening', modes: ['v1', 'v2', 'v3', 'v4', 'v5'] }, { id: 'case-pathway', title: 'Case pathway', modes: ['v4'] }, { id: 'what-changed', title: 'What changed since', modes: ['v4'] }, { id: 'data-quality', title: 'Data quality of the case', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-hba1c-control', title: 'Type 2 diabetes: HbA1c control', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-treatment', title: 'Type 2 diabetes: treatment and inertia', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-screening', title: 'Type 2 diabetes: monitoring and screening', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-safety', title: 'Type 2 diabetes: medication safety', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-complications', title: 'Type 2 diabetes: complications and cardiovascular protection', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-bp-control', title: 'Hypertension: blood pressure control', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-treatment', title: 'Hypertension: treatment, resistance and inertia', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-safety', title: 'Hypertension: monitoring and medication safety', modes: ['v1', 'v2', 'v4'] }, { id: 'htn-risk-followup', title: 'Hypertension: target organ, risk factors and follow-up', modes: ['v1', 'v2', 'v4'] }, { id: 'dm2-htn-bundle', title: 'Type 2 diabetes with hypertension: cardiometabolic bundle', modes: ['v1', 'v2', 'v4'] }, { id: 'ckd-staging', title: 'CKD: stage, albuminuria and kidney-relevant drugs', modes: ['v1', 'v2', 'v4'] }, { id: 'count', title: 'Count', modes: ['v2', 'v4'] }], modes: ['v1', 'v2', 'v3', 'v4', 'v5'], defaultMode: 'v2' });
  } finally { await s.close(); }
});

test('run returns a Result, takes mode and asOf from the body or context, and caches', async () => {
  const s = await setup(); try {
    const a = await run(s, { args: { k: 1 }, context: { asOf: '2026-01-31', reason: 'review' } });
    assert.strictEqual(a.status, 200, JSON.stringify(a.json));
    const r = a.json.result; assert.deepStrictEqual([r.mode, r.scope, r.notes, r.cached, r.sections[0].text], ['v2', { cases: ['p1', 'p2'], asOf: '2026-01-31' }, ['asOf 2026-01-31'], false, '4']);
    const b = await run(s, { args: { k: 1 }, context: { asOf: '2026-01-31' } }); assert.strictEqual(b.json.result.cached, true); assert.strictEqual(s.runs(), 1);
    assert.strictEqual((await run(s, { args: { k: 1 }, context: { asOf: '2026-01-31' }, refresh: true })).json.result.cached, false);
    assert.strictEqual((await run(s, { context: { mode: 'v4' }, mode: 'v2' })).json.result.mode, 'v2', 'the body mode wins over the saved context mode');
  } finally { await s.close(); }
});

test('bad requests get 400 or 404 with a code, and nothing runs', async () => {
  const s = await setup(); try {
    const many = Array.from({ length: 21 }, (_, i) => ok('p' + i));
    const cases = [[{ id: '' }, 400, 'BAD_REQUEST'], [{ id: 5 }, 400, 'BAD_REQUEST'], [{ cases: 'x' }, 400, 'BAD_REQUEST'], [{ cases: [] }, 400, 'BAD_REQUEST'], [{ cases: ['junk'] }, 400, 'BAD_REQUEST'],
      [{ cases: [ok('p1'), ok('p2', 'batch:other')] }, 400, 'BAD_REQUEST'], [{ cases: many }, 400, 'BAD_REQUEST'], [{ context: { asOf: '2026-02-30' } }, 400, 'BAD_REQUEST'], [{ context: 5 }, 400, 'BAD_REQUEST'],
      [{ args: [] }, 400, 'BAD_REQUEST'], [{ mode: 'v9' }, 400, 'BAD_MODE'], [{ mode: 'v5' }, 400, 'MODE_NOT_OFFERED'], [{ mode: 'v1' }, 400, 'MODE_NOT_OFFERED'], [{ id: 'nope' }, 404, 'UNKNOWN_ANALYTIC'],
      [{ cases: [ok('p1', 'batch:zzz')] }, 404, 'SCOPE_NOT_FOUND'], [{ cases: [ok('p1'), ok('ghost')] }, 404, 'CASES_NOT_FOUND']];
    for (const [o, status, code] of cases) { const r = await run(s, o); assert.deepStrictEqual([r.status, r.json.code, r.json.success], [status, code, false], JSON.stringify(o).slice(0, 60)); }
    assert.match((await run(s, { cases: [ok('ghost')] })).json.error, /ghost/);
    assert.match((await run(s, { cases: 'x' })).json.error, /list of case keys/); assert.match((await run(s, { cases: ['junk'] })).json.error, /not valid/);
    assert.strictEqual((await run(s, { context: { mode: 'v1' } })).json.code, 'MODE_NOT_OFFERED', 'the saved context mode is used when the body has none');
    assert.strictEqual((await s.call('POST', '/api/case-analytics/run', [1])).status, 400);
    assert.strictEqual(s.runs(), 0);
  } finally { await s.close(); }
});

test('an analytic that throws gives 500 without the cause', async () => {
  const s = await setup(); try {
    const r = await run(s, { mode: 'v4' });
    assert.deepStrictEqual([r.status, r.json.code], [500, 'INTERNAL']); assert.ok(!/hunter2/.test(JSON.stringify(r.json)));
  } finally { await s.close(); }
});

test('every run is audited as case.run with counts, never patient ids', async () => {
  const s = await setup(); try {
    await run(s, { args: { k: 1 } }); await s.call('GET', '/api/case-analytics/catalog');
    for (let i = 0; i < 40 && s.audit.length < 2; i++) await new Promise(r => setTimeout(r, 25));
    const rec = s.audit.find(a => a.action === 'case.run'); assert.ok(rec, JSON.stringify(s.audit).slice(0, 300));
    const text = JSON.stringify(rec); assert.match(text, /count/); assert.ok(!/p1|p2/.test(text.replace(/"(?:ip|user_agent)":"[^"]*"/g, '')), 'no patient ids in the audit record');
    assert.ok(s.audit.some(a => a.action === 'data.view'), 'the catalog read is recorded too');
  } finally { await s.close(); }
});

test('a failure outside the engine (no database connection) gives a plain 500', async () => {
  const pool = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('secret: password=hunter2'); } };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  app.locals.caseAnalytics.register({ id: 'count', title: 'Count', v3: async () => ({ sections: [] }) });
  const srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/case-analytics/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'count', cases: ['batch:demo/p1'] }) });
    const text = await res.text(); assert.strictEqual(res.status, 500); assert.ok(!/hunter2/.test(text), text);
  } finally { srv.close(); }
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the route runs over the chosen cases and refuses unknown ones', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), { buildDemoPack } = require('../demo-pack');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  app.locals.caseAnalytics.register({ id: 'n', title: 'N', v3: async (p, ctx) => ({ sections: [{ id: 's', title: 'n', kind: 'text', text: JSON.stringify(await ctx.query('SELECT count(DISTINCT patient_id)::int AS n FROM p')) }] }) });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = async (path, body) => { const res = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), keys = pack.cases.map(c => 'batch:dbx/' + c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const r = await call('/api/case-analytics/run', { id: 'n', cases: keys.slice(0, 3) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json)); assert.strictEqual(r.json.result.sections[0].text, '[{"n":3}]');
    assert.strictEqual((await call('/api/case-analytics/run', { id: 'n', cases: ['batch:dbx/no-such-patient'] })).json.code, 'CASES_NOT_FOUND');
  } finally { srv.close(); await pool.end(); }
});
