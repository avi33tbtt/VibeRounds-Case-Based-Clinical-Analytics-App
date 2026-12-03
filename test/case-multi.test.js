'use strict';
// Checks for row H1a: splitting one basket Result into per-case results under aliases. Pure.
const test = require('node:test');
const assert = require('node:assert');
const { splitByCase } = require('../case-multi');

const KEYS = ['batch:demo/p1', 'batch:demo/p10'];
const tbl = (id, cols, rows) => ({ id, title: id, kind: 'table', cols, rows });
const result = () => ({ mode: 'v4', notes: ['V4 reads dates.', 'p10: no dated records.', 'p1: one record left out.'],
  sections: [tbl('overview', ['Case', 'N'], [['p10', 0], ['p1', 3]]), tbl('detail', ['Case', 'Code'], [['p1', 'a']]), tbl('systems', ['System'], [['x']]), { id: 't', title: 't', kind: 'text', text: 'hi' }] });

test('rows and notes go to their case under the alias, in basket order; the input is not changed', () => {
  const input = result(), r = splitByCase(input, KEYS);
  assert.deepStrictEqual(r.cases.map(c => [c.alias, c.key]), [['CASE-1', KEYS[0]], ['CASE-2', KEYS[1]]]);
  assert.deepStrictEqual(r.cases.map(c => c.sections.map(s => s.rows)), [[[['CASE-1', 3]], [['CASE-1', 'a']]], [[['CASE-2', 0]], []]]);
  assert.deepStrictEqual(r.cases.map(c => c.notes), [['CASE-1: one record left out.'], ['CASE-2: no dated records.']]);
  assert.deepStrictEqual([r.shared.notes, r.shared.sections.map(s => s.id)], [['V4 reads dates.'], ['systems', 't']]);
  assert.deepStrictEqual(input, result());
});

test('readiness is per case, and only modes where cases disagree are listed', () => {
  const fit = [{ key: KEYS[0], found: true, v1: true, v2: true, v3: true, v4: true, v5: true }, { key: KEYS[1], found: true, v1: true, v2: true, v3: true, v4: false, v5: false }];
  const r = splitByCase(result(), KEYS, fit);
  assert.deepStrictEqual(r.cases.map(c => c.ready), [true, false]);
  assert.deepStrictEqual(r.differences, [{ mode: 'v4', ready: ['CASE-1'], notReady: ['CASE-2'] }, { mode: 'v5', ready: ['CASE-1'], notReady: ['CASE-2'] }]);
});

test('a case without a readiness entry is unknown; a case gone from the data fits nothing', () => {
  const r = splitByCase(result(), KEYS, [{ key: KEYS[1], found: false, v4: true }]);
  assert.deepStrictEqual(r.cases.map(c => c.ready), [null, false]);
  assert.deepStrictEqual(r.differences, []);
});

test('bad input and a row for a case outside the basket are refused', () => {
  assert.throws(() => splitByCase(null, KEYS), /Result/);
  for (const k of [[], 'x', [1], ['batch:demo/']]) assert.throws(() => splitByCase(result(), k), /case keys/);
  assert.throws(() => splitByCase(result(), ['batch:a/p1', 'batch:b/p1']), /repeat/);
  assert.throws(() => splitByCase(result(), KEYS, {}), /readiness/);
  assert.throws(() => splitByCase(result(), [KEYS[0]]), /not in the basket/);
});
