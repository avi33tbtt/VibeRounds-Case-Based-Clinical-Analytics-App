'use strict';
// IMPROVE_PLAN D05: /api/import-fhir records where each imported record came from (table import_sources), without touching the fhir_* tables.
// Stub pool only: a client that refuses COPY, so the route replays in safe mode and every statement can be read.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const S = require('../server');

const PW = 'pw-test', quiet = { log() {}, info() {}, warn() {}, error() {} };
async function setup({ failSource = false } = {}) {
  const log = [], client = { query(q, p) {
    // not async on purpose: a COPY request throws at once (an async stub would return a rejected promise nobody awaits and fail the test run)
    if (typeof q !== 'string') throw new Error('COPY is not available in this stub');
    log.push({ q, p });
    if (failSource && /INSERT INTO import_sources/.test(q)) return Promise.reject(new Error('no such table'));
    return Promise.resolve({ rows: [] });
  }, release() {} };
  const pool = { connect: async () => client, query: async () => ({ rows: [] }) };
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: PW }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const post = async body => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/import-fhir`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': PW }, body: JSON.stringify({ batchId: 'b1', attested: true, ...body }) }); return { status: r.status, json: await r.json() }; };
  return { log, post, close: () => new Promise(r => srv.close(r)) };
}
const bundle = [{ resourceType: 'Patient', id: 'p1' }, { resourceType: 'Condition', id: 'c1', subject: { reference: 'Patient/p1' }, code: { text: 'asthma' } }, { resourceType: 'Condition', id: 'c1', subject: { reference: 'Patient/p1' } }];
const sourceInsert = log => log.filter(x => /INSERT INTO import_sources/.test(x.q));

test('a source label is stored once per record, as a base name cut to 120 characters, with one import id', async () => {
  const t = await setup();
  try {
    const r = await t.post({ bundle, source: 'C:\\exports\\clinic/Jane Doe records.ndjson' + 'x'.repeat(200) });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    assert.strictEqual(r.json.sourceRecorded, true); assert.ok(/^[0-9a-f-]{36}$/.test(r.json.importId));
    const [ins] = sourceInsert(t.log); assert.strictEqual(sourceInsert(t.log).length, 1);
    const [batch, label, importId, , types, ids] = ins.p;
    assert.strictEqual(batch, 'b1'); assert.ok(label.startsWith('Jane Doe records.ndjson') && label.length === 120 && !/[\\/]/.test(label)); assert.strictEqual(importId, r.json.importId);
    assert.deepStrictEqual(types.map((x, i) => x + '/' + ids[i]).sort(), ['Condition/c1', 'Patient/p1'], 'a record sent twice has one row');
    assert.ok(!JSON.stringify(ins.p).includes('asthma'), 'no record content');
  } finally { await t.close(); }
});

test('no source, no rows; an unusable source is ignored; a failed source write never fails the import', async () => {
  let t = await setup();
  try {
    for (const source of [undefined, '', '   ', 42, '/']) { const r = await t.post({ bundle, source }); assert.strictEqual(r.status, 200); assert.strictEqual(r.json.importId, undefined, JSON.stringify(source)); }
    assert.strictEqual(sourceInsert(t.log).length, 0);
  } finally { await t.close(); }
  t = await setup({ failSource: true });
  try {
    const r = await t.post({ bundle, source: 'a.json' });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.json.sourceRecorded, false); assert.ok(r.json.imported.patients >= 1);
    assert.ok(t.log.some(x => /ROLLBACK TO SAVEPOINT src_sp/.test(x.q)) && t.log.some(x => /^COMMIT/.test(x.q)));
  } finally { await t.close(); }
});

test('schema, batch delete and the read-only role know the table', () => {
  assert.ok(/CREATE TABLE IF NOT EXISTS import_sources/.test(S.SCHEMA_SQL) && /UNIQUE \(batch, resource_type, resource_id\)/.test(S.SCHEMA_SQL));
  assert.ok(!/import_sources[^;]*fhir_resource/.test(S.SCHEMA_SQL), 'no record content columns');
  assert.ok(/DELETE FROM import_sources WHERE batch = ANY/.test(fs.readFileSync(require.resolve('../server'), 'utf8')));
  assert.ok(/'import_sources'/.test(fs.readFileSync(require.resolve('../db-readonly.sql'), 'utf8')));
});
