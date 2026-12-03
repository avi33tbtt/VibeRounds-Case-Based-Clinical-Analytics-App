'use strict';
// Checks for row H2a: row-by-row differences between two cases of a split result. Pure.
const test = require('node:test');
const assert = require('node:assert');
const { diffCases, diffTable, keyColumns } = require('../case-diff');
const { splitByCase } = require('../case-multi');

const tbl = (id, cols, rows) => ({ id, title: id, kind: 'table', cols, rows });
const split = () => splitByCase({ mode: 'v2', notes: ['p2: something was left out.'], sections: [
  tbl('overview', ['Case', 'Coded problems', 'Coded drugs'], [['p1', 2, 1], ['p2', 2, 3]]),
  tbl('problems', ['Case', 'Code', 'Records'], [['p1', 'a', 1], ['p1', 'b', 2], ['p2', 'b', 2], ['p2', 'c', 5]])] }, ['batch:d/p1', 'batch:d/p2'],
  [{ key: 'batch:d/p2', found: true, v2: false }]);

test('one row per case is compared cell by cell; lists are matched by code', () => {
  const d = diffCases(split(), 'CASE-1', 'CASE-2'), [o, p] = d.tables;
  assert.deepStrictEqual([o.changed, o.same], [[{ key: [], cells: [{ col: 'Coded drugs', a: 1, b: 3 }] }], 0]);
  assert.deepStrictEqual([p.keyCols, p.onlyA, p.onlyB, p.changed, p.same], [['Code'], [['a', 1]], [['c', 5]], [], 1]);
  assert.ok(d.notes.some(n => /CASE-2 lacks the data/.test(n))); assert.ok(d.notes.includes('CASE-2: something was left out.'));
});

test('a repeated key is not paired by guess: only identical rows are the same', () => {
  const t = rows => tbl('s', ['Case', 'Code', 'Date'], rows);
  const d = diffTable(t([['A', 'x', '1'], ['A', 'x', '2']]), t([['B', 'x', '2'], ['B', 'x', '3']]));
  assert.deepStrictEqual([d.keyCols, d.onlyA, d.onlyB, d.changed, d.same], [['Code', 'Date'], [['x', '1']], [['x', '3']], [], 1]);
});

test('key columns: named ones first, else the first column that is not Case or Order', () => {
  assert.deepStrictEqual(keyColumns(['Order', 'Code (enriched)', 'Records']), ['Code (enriched)']);
  assert.deepStrictEqual(keyColumns(['Order', 'Date', 'Event']), ['Date']);
});

test('a table only one case has lists its rows on that side; bad choices are refused', () => {
  const d = diffTable(tbl('s', ['Case', 'Code'], [['A', 'x']]), undefined);
  assert.deepStrictEqual([d.onlyA, d.onlyB], [[['x']], []]);
  assert.throws(() => diffTable(tbl('s', ['Case', 'A'], []), tbl('s', ['Case', 'B'], [])), /different columns/);
  assert.throws(() => diffCases(split(), 'CASE-1', 'CASE-9'), /Unknown/);
  assert.throws(() => diffCases(split(), 'CASE-1', 'CASE-1'), /two different/);
  assert.throws(() => diffCases(null, 'a', 'b'), /split/);
});
