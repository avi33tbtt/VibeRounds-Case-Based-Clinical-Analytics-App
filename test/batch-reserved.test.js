'use strict';
// FHIR_EMR_INTEGRATION.md EMR-1 (programme row S3.05a): the batch names emr and emr_<n> are owned by the EMR. Import and delete are refused for them,
// before any database call. Stub pool only. Reading is not touched.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');

const PW = 'pw-test', quiet = { log() {}, info() {}, warn() {}, error() {} };
async function setup(existing = []) {
  const log = [];
  const rows = () => existing.map(suffix => ({ suffix }));
  const client = { query(q, p) { if (typeof q !== 'string') throw new Error('COPY is not available in this stub'); log.push({ q, p }); return Promise.resolve({ rows: /information_schema/.test(q) ? rows() : [] }); }, release() {} };
  const pool = { connect: async () => { log.push({ q: 'CONNECT' }); return client; }, query: (q, p) => { log.push({ q, p }); return Promise.resolve({ rows: /information_schema/.test(q) ? rows() : [] }); } };
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: PW }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`, H = { 'content-type': 'application/json', 'x-import-password': PW };
  const call = async (method, path, body) => { const r = await fetch(base + path, { method, headers: H, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, json: await r.json() }; };
  return { log, call, url: base, close: () => new Promise(r => srv.close(r)) };
}
const bundle = [{ resourceType: 'Patient', id: 'p1' }];

test('isReservedSuffix: emr and emr_<digits> only', () => {
  for (const s of ['emr', 'emr_1', 'emr_12', 'emr_007']) assert.strictEqual(S.isReservedSuffix(s), true, s);
  for (const s of ['emr1', 'emrx', 'demr', 'emr_x', 'emr__2', 'emr_1_2', 'my_emr', 'emr_', '', 'EMR', 'b1', undefined, null]) assert.strictEqual(S.isReservedSuffix(s), false, String(s));
});

test('import into emr or emr_<n> is refused with 403 BATCH_RESERVED, whatever the spelling, and no database call is made', async () => {
  const t = await setup();
  try {
    for (const batchId of ['emr', 'emr_1', 'EMR', 'Emr_22', 'emr-3', ' emr ', 'emr 4', '--emr--', 'emr_007']) {
      const r = await t.call('POST', '/api/import-fhir', { batchId, bundle, attested: true });
      assert.strictEqual(r.status, 403, batchId + ' ' + JSON.stringify(r.json));
      assert.strictEqual(r.json.code, 'BATCH_RESERVED'); assert.strictEqual(r.json.success, false);
    }
    assert.strictEqual(t.log.length, 0, 'the database was not touched: ' + JSON.stringify(t.log.slice(0, 2)));
  } finally { await t.close(); }
});

test('other names that look similar still import (emr1, emrx, demr, emr_x, emr__2)', async () => {
  const t = await setup();
  try {
    for (const batchId of ['emr1', 'emrx', 'demr', 'emr_x', 'emr__2', 'b1']) {
      const r = await t.call('POST', '/api/import-fhir', { batchId, bundle, attested: true });
      assert.strictEqual(r.status, 200, batchId + ' ' + JSON.stringify(r.json));
    }
  } finally { await t.close(); }
});

test('delete of a batch or a group named emr or emr_<n> is refused with 403 even when it exists; others still delete', async () => {
  const t = await setup(['emr', 'emr_2', 'demo', 'demo_2', 'emr1']);
  try {
    for (const id of ['emr', 'emr_2', 'EMR', 'emr-2']) {
      const r = await t.call('DELETE', '/api/batches/' + encodeURIComponent(id));
      assert.strictEqual(r.status, 403, id); assert.strictEqual(r.json.code, 'BATCH_RESERVED');
    }
    for (const id of ['emr', 'EMR']) { const r = await t.call('DELETE', '/api/batch-groups/' + id); assert.strictEqual(r.status, 403, id); assert.strictEqual(r.json.code, 'BATCH_RESERVED'); }
    assert.ok(!t.log.some(x => /DROP TABLE/.test(x.q)), 'nothing was dropped');
    const ok1 = await t.call('DELETE', '/api/batches/emr1'); assert.strictEqual(ok1.status, 200, JSON.stringify(ok1.json));
    const ok2 = await t.call('DELETE', '/api/batch-groups/demo'); assert.strictEqual(ok2.status, 200, JSON.stringify(ok2.json));
    assert.deepStrictEqual(ok2.json.deleted.sort(), ['demo', 'demo_2']);
    const dropped = t.log.filter(x => /DROP TABLE/.test(x.q)).map(x => x.q);
    assert.ok(dropped.length > 0 && dropped.every(q => !/_emr(_\d+)?"/.test(q)), 'no EMR table in a DROP');
  } finally { await t.close(); }
});

test('the password gate still comes first: without the password the answer is the gate\'s, not about reserved names', async () => {
  const t = await setup(['emr']);
  try {
    const url = t.url;
    const r1 = await fetch(url + '/api/batches/emr', { method: 'DELETE' });
    const r2 = await fetch(url + '/api/import-fhir', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ batchId: 'emr', bundle, attested: true }) });
    for (const r of [r1, r2]) { const j = await r.json(); assert.notStrictEqual(j.code, 'BATCH_RESERVED'); assert.ok(r.status === 401 || r.status === 403 || r.status === 429, String(r.status)); }
    assert.strictEqual(t.log.length, 0);
  } finally { await t.close(); }
});
