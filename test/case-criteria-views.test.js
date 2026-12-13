'use strict';
// Row L6b: case-criteria-views.js builds the views the cohort compiler reads, over the basket only. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../case-criteria-views');
const CS = require('../case-scope');

const build = (ids, opts, scope, sfx) => V.buildCriteriaViews(scope || 'batch:demo1', sfx || ['demo1'], ids || ['p-1', 'p-2'], opts || { asOf: '2026-12-13' });

test('the selftest passes', () => V.selftest());

test('every view the compiler reads is defined, once, in a stable order', () => {
  const w = build().with;
  for (const a of ['p', 'dx', 'ob', 'rx', 'pr', 'al', 'im', 'en', 'ref', 'cv', 'cl', 'lf']) assert.ok(new RegExp('(WITH |, )' + a + ' AS \\(').test(w), a);
  assert.deepStrictEqual(V.ALIASES, ['p', 'dx', 'ob', 'rx', 'pr', 'en', 'al', 'im', 'ref', 'cv', 'cl', 'lf']);
  assert.ok(w.indexOf(', ob AS (') < w.indexOf(', lf AS ('), 'lf reads ob, so it comes after it');
});

test('columns the compiler reads: j, pj, cls, and code on rx and im', () => {
  const w = build().with;
  assert.ok(w.includes('json_content::jsonb AS pj'));
  assert.ok(w.includes('medication_code AS code') && w.includes('vaccine_code AS code') && w.includes('encounter_type AS cls'));
  assert.strictEqual((w.match(/json_content::jsonb AS j/g) || []).length, 7);   // dx ob rx pr en al im
});

test('only the basket is visible: ids travel as one bound parameter, the as-of date as another', () => {
  const v = build(['p-1', 'p-2']);
  assert.deepStrictEqual(v.params, [['p-1', 'p-2'], '2026-12-13']);
  assert.ok(!/p-1|p-2|2026-12-13/.test(v.with), 'no value is pasted into the SQL text');
  const tables = (v.with.match(/FROM "fhir_[a-z]+_[a-z0-9_]+" WHERE/g) || []).length;
  assert.strictEqual(tables, (v.with.match(/patient_id = ANY\(\$1::text\[\]\)/g) || []).length, 'every table read is restricted to the basket');
  assert.ok(!/fhir_organization/.test(v.with), 'the organization table is not read; ref is the as-of date here');
});

test('a group scope reads every batch table, one UNION ALL branch each', () => {
  const v = build(['p-1'], { asOf: '2026-12-13' }, 'group:demo', ['demo', 'demo_2', 'other']);
  assert.deepStrictEqual(v.suffixes, ['demo', 'demo_2']);
  assert.ok(v.with.includes('"fhir_patient_demo" WHERE') && v.with.includes('"fhir_patient_demo_2" WHERE') && !v.with.includes('_other'));
  assert.ok(v.with.includes(' UNION ALL '));
});

test('coverage and claims views are empty but keep the columns the compiler reads', () => {
  const w = build().with;
  assert.ok(/cv AS \(SELECT .*payer_type_code.*period_start.*period_end.* WHERE FALSE\)/.test(w));
  assert.ok(/cl AS \(SELECT .*service_start.*outcome.*billed_amount.*allowed_amount.*paid_amount.*patient_amount.* WHERE FALSE\)/.test(w));
});

test('lab flags: the source flag wins, else the source range, numbers only', () => {
  const w = build().with, lf = w.slice(w.indexOf('lf AS ('));
  assert.ok(/patient_id, code, unit, v, effective_date,/.test(lf) && lf.includes(' AS abn'));
  assert.ok(lf.includes("'interpretation'") && lf.includes("'referenceRange'"));
  assert.ok(lf.includes("~ '^-?[0-9]{1,12}([.][0-9]{1,6})?$'"), 'a stored value becomes a number only when it is plain');
  assert.ok(!/lab-ranges|reviewer|demo default/i.test(lf));
});

test('refused input', () => {
  const bad = (fn, re) => assert.throws(fn, re);
  bad(() => build([]), /1 to 20/);
  bad(() => build(Array.from({ length: CS.MAX_CASES + 1 }, (_, i) => 'p' + i)), /1 to 20/);
  bad(() => build(['p-1', 'p-1']), /Repeated/);
  bad(() => build(["p'1"]), /Invalid patient id/);
  bad(() => build(['p-1'], { asOf: '13/12/2026' }), /as-of/);
  bad(() => build(['p-1'], { asOf: '2026-02-30' }), /as-of/);
  bad(() => build(['p-1'], {}, 'batch:nothere', ['demo1']), /no batches/);
  bad(() => build(['p-1'], {}, 'bogus', ['demo1']), /Invalid scope/);
  bad(() => build(['p-1'], {}, 'batch:demo1', ['demo1; DROP']), /./);
});

test('a stub pool receives the text and the two parameters unchanged', async () => {
  const seen = [];
  const pool = { query: async (sql, params) => { seen.push({ sql, params }); return { rows: [] }; } };
  const v = build(['p-1']);
  await pool.query(v.with + ' SELECT 1 FROM p', v.params);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].params.length, 2);
  assert.ok(seen[0].sql.startsWith('WITH p AS ('));
});

test('the compiler can read the views: its model needs no column this module lacks', () => {
  const src = require('node:fs').readFileSync(require.resolve('../pattern-query.js'), 'utf8');
  const cols = new Set((V.ALIASES.join(' ') + ' ' + Object.values(V.DEFS).map(d => d.cols.join(' ')).join(' ')).split(/[^a-z_]+/));
  for (const c of ['cls', 'j', 'pj', 'abn', 'service_start', 'period_start', 'paid_amount']) assert.ok(cols.has(c) || /AS (abn|service_start|period_start|paid_amount)/.test(require('node:fs').readFileSync(require.resolve('../case-criteria-views.js'), 'utf8')), c);
  assert.ok(src.includes('x.cls') && src.includes('FROM lf'));
});
