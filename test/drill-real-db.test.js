'use strict';
// IMPROVE_PLAN D03f: the `ids` columns added to many grouped queries (D03c to D03e) on a REAL database. Runs only when TEST_DATABASE_URL points at a
// SCRATCH database (it drops and creates fhir_* tables, like test/explorer-db.test.js):
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/case_test node --test test/drill-real-db.test.js
// Loads the six demo cases, runs every analytic in V1, V2 and V4, and checks: no SQL error, every table's `drill` list is as long as its `rows`,
// and every reference resolves through POST /api/case-drill (found = requested).
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const S = require('../server');
const { buildDemoPack } = require('../demo-pack');
const { validateResult } = require('../case-analytics');

const DB = process.env.TEST_DATABASE_URL, PW = 'test-import-password', quiet = { log() {}, info() {}, warn() {}, error() {} };
const skip = DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)';
const MODES = ['v1', 'v2', 'v4'], ASOF = '2026-03-01', MAX_REFS = 200;
const wipe = async pool => { const r = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','provider_registry','code_enrichment','app_settings'))"); for (const x of r.rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`); };
const refsOf = r => {   // every reference a result carries: table rows (drill), chart points and timeline events (ref)
  const out = [], add = l => { for (const x of [].concat(l || [])) if (x && x.resource && x.id) out.push(x); };
  for (const s of r.sections || []) {
    if (s.kind === 'table') (s.drill || []).forEach(add);
    if (s.kind === 'series') for (const x of s.series || []) for (const p of x.points || []) add(p.ref);
    if (s.kind === 'timeline') for (const l of s.lanes || []) for (const e of l.events || []) add(e.ref);
  }
  return out;
};

test('every analytic runs on PostgreSQL, drill lists match rows, and every reference resolves through /api/case-drill', { skip }, async () => {
  const pool = new Pool({ connectionString: DB });
  await wipe(pool);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: PW }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-import-password': PW }, body: body && JSON.stringify(body) }); return { status: res.status, json: await res.json().catch(() => null) }; };
  const problems = [];
  try {
    assert.strictEqual((await call('POST', '/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), keys = pack.cases.map(c => `batch:dbx/${c.patientId}`);
    const imp = await call('POST', '/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle });
    assert.strictEqual(imp.status, 200, JSON.stringify(imp.json));
    const cat = await call('GET', '/api/case-analytics/catalog'); assert.strictEqual(cat.status, 200);
    let ran = 0, linked = 0;
    for (const a of cat.json.analytics) for (const mode of a.modes.filter(m => MODES.includes(m))) {
      const tag = `${a.id} ${mode}`;
      const r = await call('POST', '/api/case-analytics/run', { id: a.id, mode, cases: keys, context: { asOf: ASOF }, args: a.id === 'what-changed' ? { since: '2024-01-01' } : {} });
      if (r.status !== 200) { problems.push(`${tag}: HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 160)}`); continue; }
      ran++;
      const res = r.json.result, v = validateResult(res); if (!v.ok) problems.push(`${tag}: ${v.errors.slice(0, 3).join('; ')}`);
      for (const s of res.sections || []) if (s.kind === 'table' && s.drill && s.drill.length !== s.rows.length) problems.push(`${tag} / ${s.id}: drill has ${s.drill.length} lists for ${s.rows.length} rows`);
      const seen = new Map(); for (const x of refsOf(res)) seen.set(x.resource + '/' + x.id, x);
      const all = [...seen.values()]; linked += all.length;
      for (let i = 0; i < all.length; i += MAX_REFS) {
        const chunk = all.slice(i, i + MAX_REFS);
        const d = await call('POST', '/api/case-drill', { cases: keys, mode, context: { asOf: ASOF }, refs: chunk });
        if (d.status !== 200) { problems.push(`${tag}: /api/case-drill HTTP ${d.status} ${JSON.stringify(d.json).slice(0, 160)}`); continue; }
        const got = new Set(d.json.result.rows.map(x => x[1] + '/' + x[2])), lost = chunk.filter(x => !got.has(x.resource + '/' + x.id));
        if (lost.length) problems.push(`${tag}: ${lost.length} of ${chunk.length} references did not resolve (first: ${lost[0].resource}/${lost[0].id}); notes: ${(d.json.result.notes || []).join(' ')}`);
      }
    }
    assert.ok(ran > 0, 'no analytic ran');
    assert.ok(linked > 0, 'no result carried a reference');
    assert.deepStrictEqual(problems, []);
  } finally {
    await call('DELETE', '/api/batches/dbx').catch(() => {});
    await new Promise(r => srv.close(r)); await pool.end();
  }
});

// IMPROVE_PLAN D11e: the enriched drill on a real database. Two uncoded conditions are added to the test's batch: one text has an approved decision, one a rejected one.
const ENRICHED = ['case-snapshot', 'problem-list', 'comorbidity-burden', 'medication-history', 'medication-safety', 'allergy-profile', 'lab-trends', 'chronic-control', 'care-gaps'];
const OK_TEXT = 'zz drill test approved text', NO_TEXT = 'zz drill test rejected text';

test('V3 and V5 run on PostgreSQL; enriched lists match rows and resolve with enriched: true; a rejected decision finds nothing', { skip }, async () => {
  const pool = new Pool({ connectionString: DB });
  await wipe(pool);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: PW }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-import-password': PW }, body: body && JSON.stringify(body) }); return { status: res.status, json: await res.json().catch(() => null) }; };
  const problems = [];
  try {
    assert.strictEqual((await call('POST', '/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), keys = pack.cases.map(c => `batch:dbx/${c.patientId}`);
    const sample = pack.bundle.entry.map(e => e.resource).find(r => r.resourceType === 'Condition' && r.subject);
    const extra = [['zz-drill-ok', OK_TEXT], ['zz-drill-no', NO_TEXT]].map(([id, text]) => ({ resource: { resourceType: 'Condition', id, subject: sample.subject, code: { text }, onsetDateTime: '2024-02-01', recordedDate: '2024-02-01' } }));
    const imp = await call('POST', '/api/import-fhir', { attested: true, batchId: 'dbx', bundle: { ...pack.bundle, entry: [...pack.bundle.entry, ...extra] } });
    assert.strictEqual(imp.status, 200, JSON.stringify(imp.json));
    for (const [text, status] of [[OK_TEXT, 'approved'], [NO_TEXT, 'rejected']]) await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('dx', $1, 'http://snomed.info/sct', '44054006', 'Diabetes mellitus type 2', 'confirmed', $2, 'drill-test', NOW())", [text, status]);
    const cat = await call('GET', '/api/case-analytics/catalog'); assert.strictEqual(cat.status, 200);
    const seen = new Set();
    for (const a of cat.json.analytics.filter(x => ENRICHED.includes(x.id))) for (const mode of a.modes.filter(m => m === 'v3' || m === 'v5')) {
      const tag = `${a.id} ${mode}`;
      const r = await call('POST', '/api/case-analytics/run', { id: a.id, mode, cases: keys, context: { asOf: ASOF }, args: {} });
      if (r.status !== 200) { problems.push(`${tag}: HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 160)}`); continue; }
      const res = r.json.result, v = validateResult(res); if (!v.ok) problems.push(`${tag}: ${v.errors.slice(0, 3).join('; ')}`);
      const all = new Map();
      for (const s of res.sections || []) if (s.enriched) {
        if (s.enriched.length !== s.rows.length) problems.push(`${tag} / ${s.id}: enriched has ${s.enriched.length} lists for ${s.rows.length} rows`);
        for (const x of s.enriched.flat()) all.set(x.resource + '/' + x.id, x);
      }
      if (all.has('Condition/zz-drill-no')) problems.push(`${tag}: the rejected record is listed as enriched`);
      const list = [...all.values()]; for (const k of all.keys()) seen.add(k);
      for (let i = 0; i < list.length; i += MAX_REFS) {
        const chunk = list.slice(i, i + MAX_REFS), d = await call('POST', '/api/case-drill', { cases: keys, mode, enriched: true, context: { asOf: ASOF }, refs: chunk });
        if (d.status !== 200) { problems.push(`${tag}: enriched drill HTTP ${d.status} ${JSON.stringify(d.json).slice(0, 160)}`); continue; }
        if (d.json.result.found !== chunk.length) problems.push(`${tag}: ${d.json.result.found} of ${chunk.length} enriched references resolved; notes: ${d.json.result.notes.join(' ')}`);
      }
    }
    assert.ok(seen.has('Condition/zz-drill-ok'), 'the approved record is in no enriched list');
    for (const mode of ['v3', 'v5']) {
      const d = await call('POST', '/api/case-drill', { cases: keys, mode, enriched: true, context: { asOf: ASOF }, refs: [{ resource: 'Condition', id: 'zz-drill-no' }] });
      assert.strictEqual(d.status, 200, JSON.stringify(d.json)); assert.strictEqual(d.json.result.rows.length, 0);
    }
    assert.deepStrictEqual(problems, []);
  } finally {
    await pool.query('DELETE FROM code_enrichment WHERE text_key = ANY($1::text[])', [[OK_TEXT, NO_TEXT]]).catch(() => {});
    await call('DELETE', '/api/batches/dbx').catch(() => {});
    await new Promise(r => srv.close(r)); await pool.end();
  }
});
