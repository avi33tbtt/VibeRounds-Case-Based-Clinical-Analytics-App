'use strict';
// Row L4: case versus cohort, server. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../case-vs-cohort');
const { audit } = require('../security');
const { classify } = audit.pure;

function setup(handlers = {}) {
  const calls = [], routes = {};
  const pool = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/percentile_cont/.test(sql)) return { rows: handlers.groups || [] };
    if (/JOIN latest o/.test(sql)) return { rows: handlers.cases || [] };
    return { rows: handlers.codes || [{ code: '4548-4' }] };
  } };
  const app = { locals: { logger: {} }, post: (p, f) => { routes[p] = f; } };
  V.register(app, { pool });
  const call = async body => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes['/api/case-vs-cohort']({ body }, res); return out; };
  return { call, calls };
}

test('bad input is refused before any query', async () => {
  const { call, calls } = setup();
  assert.strictEqual((await call({})).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'], codes: ["x'; DROP TABLE y"] })).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'], codes: [] })).status, 400);
  assert.strictEqual(calls.length, 0);
});

test('unknown batch is 404', async () => {
  const { call } = setup();
  assert.strictEqual((await call({ scope: 'batch:other', patientIds: ['p1'] })).status, 404);
});

test('result: percentile per case, quartiles, small group hidden, unadjusted flag', async () => {
  const { call, calls } = setup({
    groups: [{ code: '4548-4', unit: '%', n: 10, q1: '5', med: '6', q3: '7' }, { code: '2345-7', unit: 'mg/dL', n: 3, q1: '1', med: '2', q3: '3' }],
    cases: [{ patient_id: 'p1', code: '4548-4', unit: '%', value: '6', effective_date: '2026-01-02', below: 4, equal: 2, n: 10 }, { patient_id: 'p1', code: '2345-7', unit: 'mg/dL', value: '90', effective_date: null, below: 1, equal: 0, n: 3 }]
  });
  const r = await call({ scope: 'batch:demo', patientIds: ['p1'], codes: ['4548-4', '2345-7'] });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.unadjusted, true); assert.strictEqual(r.body.minGroup, 5);
  const a = r.body.labs.find(l => l.code === '4548-4'), b = r.body.labs.find(l => l.code === '2345-7');
  assert.strictEqual(a.cases[0].percentile, 50); assert.strictEqual(a.median, 6); assert.strictEqual(a.groupSize, 10);
  assert.ok(b.hidden && b.median === null && b.q1 === null && b.q3 === null && b.cases[0].percentile === null && b.cases[0].value === 90);
  // parameters only; the code list and patient ids are bound, never pasted into the SQL
  const q = calls.filter(c => /percentile_cont|JOIN latest o/.test(c.sql));
  assert.ok(q.length === 2 && q.every(c => !c.sql.includes('4548-4') && !c.sql.includes('p1') && Array.isArray(c.params[0])));
});

test('without codes the basket codes are used; none means an empty result', async () => {
  const { call } = setup({ codes: [] });
  const r = await call({ scope: 'batch:demo', patientIds: ['p1'] });
  assert.deepStrictEqual(r.body.labs, []);
});

test('audit: phi.view, counts only', () => {
  const c = classify('POST', '/api/case-vs-cohort'); assert.strictEqual(c.action, 'phi.view');
});

test('selftest', () => V.selftest());
