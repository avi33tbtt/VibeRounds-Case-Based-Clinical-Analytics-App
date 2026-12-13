'use strict';
// Row L6c: case-criteria.js runs a cohort block tree over one basket. Written, not run. A stub pool stands in for the database.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../case-criteria');

const dm = { id: 'a', block: 'condition', codes: [{ sys: 'icd10', code: 'E11.9' }] };
const age = { id: 'b', block: 'demographic', age: { op: 'gte', value: 40 } };
const model = (mode, children) => ({ version: 1, mode: mode || 'v2', root: { op: 'and', children: children || [dm, age] } });
const input = (m, ids) => ({ scope: 'batch:demo1', suffixes: ['demo1'], patientIds: ids || ['p-1', 'p-2'], model: m || model(), asOf: '2026-12-13' });

test('the selftest passes', () => C.selftest());

test('compiled placeholders are shifted past the two view parameters', () => {
  assert.strictEqual(C.shift('x = $1::text AND y = ANY($2::text[])', 2), 'x = $3::text AND y = ANY($4::text[])');
  const p = C.prepare(input());
  assert.ok(p.ok);
  assert.deepStrictEqual(p.params.slice(0, 2), [['p-1', 'p-2'], '2026-12-13']);
  const used = new Set((p.sql.match(/\$\d+/g) || []).map(s => Number(s.slice(1))));
  assert.strictEqual(Math.max(...used), p.params.length, 'the highest placeholder is the last parameter');
  for (let i = 1; i <= p.params.length; i++) assert.ok(used.has(i), 'parameter $' + i + ' is used');
});

test('one query returns the overall result and every block, on the views of the basket', () => {
  const p = C.prepare(input());
  assert.ok(p.sql.startsWith('WITH p AS (') && p.sql.includes("'result' AS blk") && p.sql.includes("'blk1' AS blk") && p.sql.includes("'blk2' AS blk"));
  assert.strictEqual(p.order.length, 2);
  assert.ok(!/p-1|2026-12-13|E11\.9/.test(p.sql), 'no value is pasted into the SQL text');
});

test('the sysCase helper the compiler needs is installed', () => {
  C.ensureSysCase();
  const K = require('../knowledge').snomedQuery._test;
  assert.strictEqual(typeof K.sysCase, 'function');
  assert.ok(K.sysCase('rx', 'c', 's').includes("THEN 'rxnorm' WHEN") && K.sysCase('dx', 'c', 's').includes('icd10'));
});

test('met / not met per case and per block, from a stub pool', async () => {
  const seen = [];
  const rows = [{ blk: 'result', patient_id: 'p-1' }, { blk: 'blk1', patient_id: 'p-1' }, { blk: 'blk2', patient_id: 'p-1' }, { blk: 'blk2', patient_id: 'p-2' }];
  const db = { query: async (sql, params) => { seen.push({ sql, params }); return { rows }; } };
  const r = await C.check(db, input());
  assert.ok(r.ok && seen.length === 1);
  assert.deepStrictEqual(r.blocks.map(b => b.id), ['a', 'b']);
  const [c1, c2] = r.cases;
  assert.deepStrictEqual([c1.patientId, c1.met, c1.failing], ['p-1', true, []]);
  assert.deepStrictEqual([c2.patientId, c2.met, c2.failing], ['p-2', false, ['a']]);
  assert.deepStrictEqual(c2.blocks.map(b => b.met), [false, true]);
  assert.ok(c1.blocks[0].label && typeof r.explain === 'string');
});

test('a case with no rows at all is not met on every block', async () => {
  const r = await C.check({ query: async () => ({ rows: [] }) }, input(null, ['p-9']));
  assert.deepStrictEqual(r.cases[0], Object.assign({}, r.cases[0], { met: false, failing: ['a', 'b'] }));
});

test('refused: enrichment modes, descendants, bad model, bad basket, no query run', async () => {
  let ran = 0; const db = { query: async () => { ran++; return { rows: [] }; } };
  for (const m of ['v3', 'v5']) { const r = await C.check(db, input(Object.assign(model(m), { enrich: ['dx'] }))); assert.ok(!r.ok && /enrichment/.test(r.errors[0].message), m); }
  const desc = await C.check(db, input(model('v2', [Object.assign({}, dm, { match: 'descendants' }), age])));
  assert.ok(!desc.ok && /exact codes only/.test(desc.errors[0].message));
  assert.ok(!(await C.check(db, input({ mode: 'v2' }))).ok);
  assert.ok(!(await C.check(db, input(null, []))).ok);
  assert.ok(!(await C.check(db, input(null, ["x'; DROP"]))).ok);
  assert.strictEqual(ran, 0);
});

test('the database error is not swallowed', async () => {
  await assert.rejects(() => C.check({ query: async () => { throw new Error('boom'); } }, input()), /boom/);
});
