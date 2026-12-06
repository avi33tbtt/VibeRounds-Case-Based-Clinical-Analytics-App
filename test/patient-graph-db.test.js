'use strict';
// TASKS.md B5 on a REAL database. Runs only when TEST_DATABASE_URL points at a SCRATCH database (it drops fhir_* tables):
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/case_test node --test test/patient-graph-db.test.js
// Imports the demo cases through the real route, reads each through the Explorer route and builds its graph.
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const S = require('../server');
const T = require('../terminology');
const G = require('../patient-graph');
const V = require('../patient-graph-view');
const { buildDemoPack } = require('../demo-pack');

const DB = process.env.TEST_DATABASE_URL, PW = 'test-import-password', quiet = { log() {}, warn() {}, error() {} };
const skip = DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)';
const wipe = async pool => { const r = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','provider_registry','code_enrichment','app_settings'))"); for (const x of r.rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`); };

test('every demo case: import, load in the Explorer, build the graph', { skip }, async () => {
  const pool = new Pool({ connectionString: DB });
  await wipe(pool);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: PW }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (method, path, body) => { const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-import-password': PW }, body: body && JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  try {
    assert.strictEqual((await call('POST', '/api/init-schema', {})).status, 200);
    const pack = buildDemoPack();
    const imp = await call('POST', '/api/import-fhir', { attested: true, batchId: 'dbg', bundle: pack.bundle }); assert.strictEqual(imp.status, 200, JSON.stringify(imp.json));
    let known = 0, timed = 0;
    for (const c of pack.cases) {
      const r = await call('GET', '/api/explorer/patient?batchId=dbg&id=' + c.patientId); assert.strictEqual(r.status, 200, c.profile);
      const g = G.build(r.json, T), ids = new Set(g.nodes.map(n => n.id));
      assert.ok(g.nodes.length > 1, c.profile);
      assert.ok(g.edges.every(e => ids.has(e.a) && ids.has(e.b)), c.profile);
      for (const [field, kind] of [['conditions', 'condition'], ['medications', 'medication'], ['labs', 'lab'], ['procedures', 'procedure'], ['encounters', 'encounter']])
        assert.strictEqual(g.nodes.filter(n => n.kind === kind).reduce((a, n) => a + n.count, 0), r.json[field].length, `${c.profile} ${field}`);
      if (c.profile === 'no-dates') assert.strictEqual(g.edges.filter(e => e.basis === 'co_timing').length, 0);
      known += g.edges.filter(e => e.basis === 'terminology').length; timed += g.edges.filter(e => e.basis === 'co_timing').length;
      assert.strictEqual(Object.keys(V.layout(g)).length, g.nodes.length);
    }
    assert.ok(known > 0 && timed > 0);
  } finally { await new Promise(r => srv.close(r)); await wipe(pool); await pool.end(); }
});
