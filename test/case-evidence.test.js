'use strict';
// Row L17: evidence search. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-evidence');
const T = require('../terminology');
const { audit } = require('../security');

function setup(rows = []) {
  const calls = [], routes = {};
  const pool = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: /information_schema/.test(sql) ? [{ suffix: 'demo' }] : rows }; } };
  E.register({ locals: { logger: {} }, post: (p, f) => { routes[p] = f; } }, { pool });
  const call = async body => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes['/api/case-evidence']({ body }, res); return out; };
  return { call, calls };
}

test('one case only, question length checked, nothing queried on bad input', async () => {
  const { call, calls } = setup();
  for (const b of [{}, { scope: 'batch:demo', patientIds: ['p1', 'p2'] }, { scope: 'batch:demo', patientIds: ['p1'], question: 'x'.repeat(501) }, { scope: 'batch:demo', patientIds: ['p1'], question: 5 }]) assert.strictEqual((await call(b)).status, 400);
  assert.strictEqual(calls.length, 0);
});

test('PICO from listed words only; identifiers never reach the answer', async () => {
  const { call } = setup([{ code: T.CONDITIONS.diabetes.code, code_system: T.SYSTEMS.snomed }]);
  const r = await call({ scope: 'batch:demo', patientIds: ['mrn-777'], question: 'Jane Roe, born 1961-02-03: metformin or insulin for survival?' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.body.pico, { population: [T.CONDITIONS.diabetes.display], intervention: 'metformin', comparison: 'insulin glargine', outcome: ['mortality'] });
  assert.ok(!/jane|roe|1961|mrn-777/i.test(JSON.stringify(r.body.pico) + r.body.query + r.body.url));
  assert.ok(r.body.url.startsWith('https://pubmed.ncbi.nlm.nih.gov/?term='));
});

test('a condition named in the question replaces the case list; nothing known gives no link', () => {
  assert.deepStrictEqual(E.build('asthma and albuterol safety', ['diabetes']).pico.population, [T.CONDITIONS.asthma.display]);
  assert.strictEqual(E.build('hello', []).url, null);
});

test('audit: phi.view', () => {
  const a = audit.pure.classify('POST', '/api/case-evidence'); assert.ok(a && a.action === 'phi.view');
});
