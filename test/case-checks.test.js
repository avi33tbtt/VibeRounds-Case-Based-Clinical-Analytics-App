'use strict';
// Row L9b: saved checks, server. Written, not run. A stub pool stands in for the database.
const test = require('node:test');
const assert = require('node:assert');
const K = require('../case-checks');
const { audit } = require('../security');
const { classify } = audit.pure;

const model = { version: 1, mode: 'v2', root: { op: 'and', children: [{ id: 'a', block: 'condition', codes: [{ sys: 'icd10', code: 'E11.9' }] }] } };

function setup(handler) {
  const calls = [], routes = {};
  const pool = { query: async (sql, params) => { calls.push({ sql, params }); return handler ? handler(sql, params) : { rows: [] }; } };
  const app = { locals: { logger: {} } };
  for (const m of ['get', 'post', 'put', 'delete']) app[m] = (p, f) => { routes[m.toUpperCase() + ' ' + p] = f; };
  K.register(app, { pool });
  const call = async (key, { body, params, user } = {}) => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes[key]({ body, params: params || {}, user: user || { id: 7 } }, res); return out; };
  return { call, calls };
}
const row = { id: 3, name: 'DM2 adults', mode: 'v2', size_bytes: 200, created_at: '2026-12-13T00:00:00Z', updated_at: '2026-12-13T00:00:00Z', body: model };

test('the selftest passes', () => K.selftest());

test('bad input is refused before any query', async () => {
  const { call, calls } = setup();
  assert.strictEqual((await call('POST /api/case-checks', { body: {} })).status, 400);
  assert.strictEqual((await call('POST /api/case-checks', { body: { name: 'x' } })).status, 400);
  assert.strictEqual((await call('POST /api/case-checks', { body: { name: 'x', model: { mode: 'v3' } } })).status, 400);
  const enr = await call('POST /api/case-checks', { body: { name: 'x', model: Object.assign({}, model, { mode: 'v3', enrich: ['dx'] }) } });
  assert.strictEqual(enr.status, 400); assert.ok(Array.isArray(enr.body.errors));
  assert.strictEqual((await call('PUT /api/case-checks/:id', { params: { id: '3' }, body: {} })).status, 400);
  assert.strictEqual((await call('GET /api/case-checks/:id', { params: { id: '3; DROP' } })).status, 400);
  assert.strictEqual((await call('DELETE /api/case-checks/:id', { params: { id: '0' } })).status, 400);
  assert.strictEqual(calls.length, 0);
});

test('save stores the validated model, scoped to the owner, values bound', async () => {
  const { call, calls } = setup(sql => (/COUNT/.test(sql) ? { rows: [{ n: 0 }] } : { rows: [row] }));
  const r = await call('POST /api/case-checks', { body: { name: ' DM2 adults ', model } });
  assert.strictEqual(r.status, 201); assert.strictEqual(r.body.saved.name, 'DM2 adults'); assert.ok(!('model' in r.body) && !('body' in r.body.saved));
  const ins = calls.find(c => /INSERT INTO case_checks/.test(c.sql));
  assert.strictEqual(ins.params[0], 7); assert.strictEqual(ins.params[2], 'v2'); assert.ok(!ins.sql.includes('E11.9') && ins.params[4].includes('E11.9'));
  assert.ok(!/patientIds?|patient_id|batch:/.test(ins.params[4]), 'criteria only');   // the model's own output: 'patients' is not patient data
});

test('the limit is 409', async () => {
  const { call } = setup(() => ({ rows: [{ n: K.MAX_CHECKS }] }));
  assert.strictEqual((await call('POST /api/case-checks', { body: { name: 'x', model } })).status, 409);
});

test('read and list never cross owners: every query carries the user id; another user gets 404', async () => {
  const { call, calls } = setup(() => ({ rows: [] }));
  assert.strictEqual((await call('GET /api/case-checks/:id', { params: { id: '3' }, user: { id: 8 } })).status, 404);
  assert.strictEqual((await call('PUT /api/case-checks/:id', { params: { id: '3' }, body: { name: 'n' }, user: { id: 8 } })).status, 404);
  assert.strictEqual((await call('DELETE /api/case-checks/:id', { params: { id: '3' }, user: { id: 8 } })).status, 404);
  assert.ok(calls.length === 3 && calls.every(c => /owner_id IS NOT DISTINCT FROM/.test(c.sql) && c.params.includes(8)));
  const list = setup(() => ({ rows: [row] })); const l = await list.call('GET /api/case-checks');
  assert.deepStrictEqual(Object.keys(l.body.checks[0]).sort(), ['bytes', 'createdAt', 'id', 'mode', 'name', 'updatedAt']);
});

test('open returns the model; rename and replace both work; delete answers the id', async () => {
  const { call } = setup(() => ({ rows: [row] }));
  assert.deepStrictEqual((await call('GET /api/case-checks/:id', { params: { id: '3' } })).body.model, model);
  assert.strictEqual((await call('PUT /api/case-checks/:id', { params: { id: '3' }, body: { name: 'n', model } })).status, 200);
  assert.strictEqual((await call('DELETE /api/case-checks/:id', { params: { id: '3' } })).body.deleted, 3);
});

test('a database error is 500 without the message', async () => {
  const { call } = setup(() => { throw new Error('secret detail'); });
  const r = await call('GET /api/case-checks');
  assert.strictEqual(r.status, 500); assert.ok(!JSON.stringify(r.body).includes('secret detail'));
});

test('the table exists in the schema and is closed to the read-only role; audit rules are in place', () => {
  const S = require('../server');
  assert.ok(S.SCHEMA_SQL.includes('CREATE TABLE IF NOT EXISTS case_checks') && S.SENSITIVE_TABLES.includes('case_checks'));
  assert.strictEqual(classify('POST', '/api/case-checks').action, 'check.save');
  assert.strictEqual(classify('PUT', '/api/case-checks/3').action, 'check.update');
  assert.strictEqual(classify('DELETE', '/api/case-checks/3').action, 'check.delete');
  assert.strictEqual(classify('GET', '/api/case-checks').action, 'check.list');
  assert.strictEqual(classify('GET', '/api/case-checks/3').action, 'check.view');
});
