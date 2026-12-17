'use strict';
// S34.31d4: every quality rule, run by the real engine on the demo pack in PostgreSQL. TEST_DATABASE_URL must point at a SCRATCH database (it drops and creates fhir_* tables).
const test = require('node:test');
const assert = require('node:assert');
const R = require('../case-quality-rules');
const { ANALYTICS } = require('../case-catalog');
const { modesOf } = require('../case-analytics');
const { buildDemoPack } = require('../demo-pack');

const DB = process.env.TEST_DATABASE_URL;
const quiet = { log() {}, info() {}, warn() {}, error() {} };

test('every quality rule is computed on the demo pack in PostgreSQL, in each mode its analytic offers', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server');
  const pool = new Pool({ connectionString: DB });
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, body) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack({ includeDm2Htn: true }), cases = pack.cases.map(c => `batch:dbq/${c.patientId}`);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbq', bundle: pack.bundle })).status, 200);
    const bad = [], rows = [];
    for (const id of Object.keys(R.RULES)) {
      for (const mode of modesOf(ANALYTICS.find(a => a.id === id))) {
        const body = await (await call('/api/case-analytics/run', { id, mode, cases, context: { asOf: '2026-01-02' }, args: id === 'what-changed' ? { since: '2025-01-01' } : {} })).json();
        const q = body.success ? body.result.quality : null;
        if (!q) bad.push(`${id} ${mode}: ${JSON.stringify(body).slice(0, 200)}`);
        else if (mode === 'v1') { if (q.status !== 'not-computed') bad.push(`${id} v1: ${q.status}`); }
        else if (q.status !== 'computed') bad.push(`${id} ${mode}: ${q.reason}`);
        else rows.push(`${id} ${mode} eligible=${q.population.eligible} usable=${q.output.denominator}`);
      }
    }
    console.log(rows.join('\n'));
    assert.deepStrictEqual(bad, []);
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
