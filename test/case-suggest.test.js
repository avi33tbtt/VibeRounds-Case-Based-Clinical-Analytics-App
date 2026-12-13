'use strict';
// Row L18: accept or reject suggested problems and drug links. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../case-suggest');
const T = require('../terminology');
const { audit } = require('../security');

function setup(rows, saved = []) {
  const calls = [], routes = {};
  const pool = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/FROM case_suggestions/.test(sql)) return { rows: saved };
    return { rows };
  } };
  V.register({ locals: { logger: {} }, post: (p, f) => { routes[p] = f; } }, { pool });
  const call = async (path, body) => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes[path]({ body, user: { id: 7 } }, res); return out; };
  return { call, calls };
}
const met = { kind: 'rx', patient_id: 'p1', code: T.MEDICATIONS.metformin.code };
const one = { scope: 'batch:demo', patientIds: ['p1'] };

test('list: suggestion with this user\'s decision', async () => {
  const { call, calls } = setup([met], [{ patient_id: 'p1', item: 'problem:diabetes', decision: 'rejected' }]);
  const r = await call('/api/case-suggestions', one);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.cases[0].suggestions[0].decision, 'rejected');
  assert.strictEqual(calls.find(c => /FROM case_suggestions/.test(c.sql)).params[0], 7);
});

test('decide: saved for the user; unknown items and bad decisions are refused', async () => {
  const { call, calls } = setup([met]);
  assert.strictEqual((await call('/api/case-suggestions/decide', { ...one, item: 'problem:diabetes', decision: 'maybe' })).status, 400);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual((await call('/api/case-suggestions/decide', { ...one, item: 'problem:asthma', decision: 'accepted' })).status, 404);
  assert.strictEqual((await call('/api/case-suggestions/decide', { ...one, item: 'problem:diabetes', decision: 'accepted' })).status, 200);
  assert.deepStrictEqual(calls[calls.length - 1].params, [7, 'batch:demo', 'p1', 'problem:diabetes', 'accepted']);
});

test('audit: list is phi.view, a decision has its own action', () => {
  assert.strictEqual(audit.pure.classify('POST', '/api/case-suggestions').action, 'phi.view');
  assert.strictEqual(audit.pure.classify('POST', '/api/case-suggestions/decide').action, 'case.suggestion');
});
