'use strict';
// Row L7: POST /api/case-criteria. Written, not run. A stub pool stands in for the database.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../case-criteria-routes');
const { audit } = require('../security');
const { classify } = audit.pure;

const model = { version: 1, mode: 'v2', root: { op: 'and', children: [{ id: 'a', block: 'condition', codes: [{ sys: 'icd10', code: 'E11.9' }] }] } };

function setup(rows, opts = {}) {
  const calls = [], routes = {};
  const q = async (sql, params) => { calls.push({ sql, params }); return /information_schema/.test(sql) ? { rows: [{ suffix: 'demo' }] } : { rows: rows || [] }; };
  const app = { locals: { logger: {}, readonly: opts.readonly ? { pool: { query: q } } : undefined }, post: (p, f) => { routes[p] = f; } };
  R.register(app, { pool: { query: opts.mainQuery || q } });
  const call = async body => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes['/api/case-criteria']({ body }, res); return out; };
  return { call, calls };
}

test('the selftest passes', () => R.selftest());

test('bad input is refused before any query', async () => {
  const { call, calls } = setup();
  assert.strictEqual((await call({})).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'] })).status, 400);                         // no model
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'], model: [] })).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'], model, asOf: 5 })).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ["p'1"], model })).status, 400);
  assert.strictEqual(calls.length, 0);
});

test('unknown batch is 404', async () => {
  assert.strictEqual((await setup().call({ scope: 'batch:other', patientIds: ['p1'], model })).status, 404);
});

test('a model the check refuses is 400 with the errors, and the criteria query is not run', async () => {
  const { call, calls } = setup();
  const r = await call({ scope: 'batch:demo', patientIds: ['p1'], model: Object.assign({}, model, { mode: 'v3', enrich: ['dx'] }) });
  assert.strictEqual(r.status, 400); assert.ok(Array.isArray(r.body.errors) && r.body.errors.length);
  assert.ok(calls.every(c => /information_schema/.test(c.sql)));
});

test('result: met / not met per case and block; values bound, never pasted', async () => {
  const { call, calls } = setup([{ blk: 'result', patient_id: 'p1' }, { blk: 'blk1', patient_id: 'p1' }]);
  const r = await call({ scope: 'batch:demo', patientIds: ['p1', 'p2'], model, asOf: '2026-12-13' });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.success, true); assert.strictEqual(r.body.scope, 'batch:demo');
  assert.deepStrictEqual(r.body.cases.map(c => [c.patientId, c.met]), [['p1', true], ['p2', false]]);
  assert.deepStrictEqual(r.body.cases[1].failing, ['a']);
  const q = calls.find(c => /blk1/.test(c.sql));
  assert.ok(q && !q.sql.includes('E11.9') && !q.sql.includes('p1') && Array.isArray(q.params[0]) && q.params[1] === '2026-12-13');
  assert.ok(!JSON.stringify(r.body).includes('E11.9'), 'the response carries no code text');
});

test('the read-only pool is used when there is one, and the main pool is then never touched', async () => {
  let main = 0;
  const { call } = setup([], { readonly: true, mainQuery: async () => { main++; return { rows: [] }; } });
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'], model })).status, 200);
  assert.strictEqual(main, 0);
});

test('a database error is 500 without the message', async () => {
  const { call } = setup(null, { mainQuery: async () => { throw new Error('secret detail'); } });
  const r = await call({ scope: 'batch:demo', patientIds: ['p1'], model });
  assert.strictEqual(r.status, 500); assert.ok(!JSON.stringify(r.body).includes('secret detail'));
});

test('audit: phi.view, counts only', () => {
  const c = classify('POST', '/api/case-criteria');
  assert.strictEqual(c.action, 'phi.view');
});
