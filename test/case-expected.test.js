'use strict';
// Row L12: expected versus done, core. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../case-expected');
const T = require('../terminology');
const { audit } = require('../security');

function setup(rows = [], tot = []) {
  const calls = [], routes = {};
  const pool = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/GROUP BY patient_id/.test(sql)) return { rows: tot };
    return { rows };
  } };
  V.register({ locals: { logger: {} }, post: (p, f) => { routes[p] = f; } }, { pool });
  const call = async body => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes['/api/case-expected']({ body }, res); return out; };
  return { call, calls };
}

test('bad input is refused before any query; unknown batch is 404', async () => {
  const { call, calls } = setup();
  assert.strictEqual((await call({})).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ["p1'; DROP"] })).status, 400);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual((await call({ scope: 'batch:other', patientIds: ['p1'] })).status, 404);
});

test('links come from the dictionary: drugs with line, labs, screening; marked demo', () => {
  const dm = V.expectedFor('diabetes');
  assert.ok(dm.find(x => x.kind === 'drug' && x.key === 'metformin' && x.line === 1) && dm.find(x => x.kind === 'lab' && x.key === 'hba1c'));
  assert.ok(V.expectedFor('breast_cancer').some(x => x.kind === 'screening' && x.key === 'mammography'));
  assert.deepStrictEqual(V.expectedFor('anemia'), []);
});

test('route: done by exact code, the wrong system is not a diagnosis, demo flag and note present', async () => {
  const dm = String(T.CONDITIONS.diabetes.code), met = String(T.MEDICATIONS.metformin.code);
  const { call, calls } = setup([{ kind: 'dx', patient_id: 'p1', code: dm, code_system: T.SYSTEMS.snomed }, { kind: 'rx', patient_id: 'p1', code: met, code_system: null }, { kind: 'dx', patient_id: 'p2', code: dm, code_system: 'http://other' }],
    [{ patient_id: 'p1', n: 2 }, { patient_id: 'p2', n: 1 }]);
  const r = await call({ scope: 'batch:demo', patientIds: ['p1', 'p2'] });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.demo, true); assert.ok(/not a reviewed clinical reference/.test(r.body.note)); assert.ok(/Exact codes only/.test(r.body.note));
  const a = r.body.cases.find(c => c.key.endsWith('/p1')), b = r.body.cases.find(c => c.key.endsWith('/p2'));
  assert.ok(a.diagnoses[0].expected.find(x => x.key === 'metformin').done && !a.diagnoses[0].expected.find(x => x.key === 'hba1c').done);
  assert.strictEqual(a.otherProblems, 1); assert.strictEqual(b.diagnoses.length, 0);
  const q = calls.filter(c => !/information_schema/.test(c.sql));
  assert.ok(q.every(c => !c.sql.includes("'p1'") && Array.isArray(c.params[0]) && !c.sql.includes(dm)) && Array.isArray(q[0].params[1]));
});

test('audit: phi.view', () => {
  const a = audit.pure.classify('POST', '/api/case-expected'); assert.ok(a && a.action === 'phi.view');
});
