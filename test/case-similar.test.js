'use strict';
// Row L10: similar patients, server. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../case-similar');
const { audit } = require('../security');
const { classify } = audit.pure;

function setup(handlers = {}) {
  const calls = [], routes = {};
  const pool = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/'dx'::text AS kind/.test(sql)) return { rows: handlers.why || [] };
    return { rows: handlers.agg || [] };
  } };
  const app = { locals: { logger: {} }, post: (p, f) => { routes[p] = f; } };
  V.register(app, { pool });
  const call = async body => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes['/api/case-similar']({ body }, res); return out; };
  return { call, calls };
}

test('bad input is refused before any query', async () => {
  const { call, calls } = setup();
  assert.strictEqual((await call({})).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'], ageYears: 99 })).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'], minProblems: 0 })).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p1'], asOf: '2026-13-01' })).status, 400);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ["p1'; DROP TABLE x"] })).status, 400);
  assert.strictEqual(calls.length, 0);
});

test('unknown batch is 404', async () => {
  const { call } = setup();
  assert.strictEqual((await call({ scope: 'batch:other', patientIds: ['p1'] })).status, 404);
});

test('result: counts, outcome shares, shared codes; small groups hidden; unadjusted flag', async () => {
  const { call, calls } = setup({
    agg: [{ patient_id: 'p1', age: 60, gender: 'male', ndx: 3, nrx: 2, n: 12, with_enc: 10, adm: 3, emer: 1 }, { patient_id: 'p2', age: 40, gender: 'female', ndx: 1, nrx: 0, n: 3, with_enc: 3, adm: 2, emer: 0 }],
    why: [{ case_id: 'p1', kind: 'dx', code: 'E11.9', n: 9 }, { case_id: 'p1', kind: 'dx', code: 'I10', n: 2 }, { case_id: 'p1', kind: 'rx', code: '860975', n: 7 }]
  });
  const r = await call({ scope: 'batch:demo', patientIds: ['p1', 'p2'], asOf: '2026-12-13' });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.unadjusted, true); assert.strictEqual(r.body.minGroup, 5);
  assert.deepStrictEqual(r.body.rules, { sameSex: true, ageYears: 5, minProblems: 1, minDrugs: 0 });
  const a = r.body.cases.find(c => c.key.endsWith('/p1')), b = r.body.cases.find(c => c.key.endsWith('/p2'));
  assert.strictEqual(a.matched, 12); assert.strictEqual(a.withEncounters, 10);
  assert.strictEqual(a.outcomes.find(o => o.id === 'admission').pct, 30);
  assert.deepStrictEqual(a.sharedProblems, [{ code: 'E11.9', n: 9 }]);   // I10 is shared by only 2: not listed
  assert.deepStrictEqual(a.sharedDrugs, [{ code: '860975', n: 7 }]);
  assert.ok(b.hidden && b.matched === null && b.withEncounters === null && b.outcomes.length === 0 && !b.sharedProblems.length);
  // no other patient's id is ever in the answer
  assert.ok(!/"patientId"|patient_id/.test(JSON.stringify(r.body)));
  // parameters only; ids and options bound, never pasted into the SQL
  const q = calls.filter(c => !/information_schema/.test(c.sql));
  assert.ok(q.length === 2 && q.every(c => !c.sql.includes("'p1'") && Array.isArray(c.params[0]) && c.params.length === 5));
});

test('outcomes hidden when too few similar patients have an encounter record', async () => {
  const { call } = setup({ agg: [{ patient_id: 'p1', age: 60, gender: 'male', ndx: 3, nrx: 2, n: 8, with_enc: 2, adm: 1, emer: 0 }] });
  const c = (await call({ scope: 'batch:demo', patientIds: ['p1'] })).body.cases[0];
  assert.strictEqual(c.matched, 8); assert.strictEqual(c.outcomes.length, 0); assert.ok(/encounter record/.test(c.note));
});

test('a case with no age or sex says why; the second query is skipped when every group is hidden', async () => {
  const { call, calls } = setup({ agg: [{ patient_id: 'p1', age: null, gender: 'male', ndx: 1, nrx: 0, n: 0, with_enc: 0, adm: 0, emer: 0 }] });
  const c = (await call({ scope: 'batch:demo', patientIds: ['p1'] })).body.cases[0];
  assert.ok(c.hidden && /no usable age/.test(c.note));
  assert.strictEqual(calls.filter(x => /'dx'::text AS kind/.test(x.sql)).length, 0);
});

test('SQL: read-only style, same sex and age window, basket excluded, tables from validated suffixes only', () => {
  const sql = V.aggregateSql(['demo']);
  assert.ok(sql.includes('o.gender = c.gender') && sql.includes('abs(o.age - c.age) <= $3::int') && sql.includes('<> ALL($1::text[])') && sql.includes('"fhir_patient_demo"'));
  assert.ok(!/INSERT|UPDATE|DELETE|DROP/i.test(sql + V.whySql(['demo'])));
});

test('audit: phi.view, counts only', () => {
  const a = classify('POST', '/api/case-similar');
  assert.ok(a && a.action === 'phi.view');
});
