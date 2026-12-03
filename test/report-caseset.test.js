'use strict';
// Checks for row H3a: the case-set report builder and its HTML and JSON export (pure; no route yet).
const test = require('node:test');
const assert = require('node:assert');
const { assembleCaseSetReport, caseSetToJson, caseSetToHtml, PROTOTYPE } = require('../report');

const tbl = (alias, rows) => ({ id: 'problems', title: 'Problems', kind: 'table', cols: ['Case', 'Code', 'Records'], rows: rows.map(r => [alias, ...r]) });
const multi = (over = {}) => ({ mode: 'v2', cases: [
  { alias: 'CASE-1', key: 'batch:demo/p1', ready: true, readiness: { v2: true }, sections: [tbl('CASE-1', [['c1', 2], ['<b>c2</b>', 1]])], notes: ['CASE-1: a note'] },
  { alias: 'CASE-2', key: 'batch:demo/p2', ready: false, readiness: { v2: false }, sections: [tbl('CASE-2', [])], notes: [] },
  { alias: 'CASE-3', key: 'batch:demo/p3', ready: null, readiness: null, sections: [], notes: [] }],
  shared: { sections: [{ id: 'n', title: 'Shared note', kind: 'text', text: 'All cases <i>here</i>' }], notes: ['A shared note'] }, differences: [{ mode: 'v4', ready: ['CASE-1'], notReady: ['CASE-2'] }], ...over });
const compare = (over = {}) => ({ mode: 'v2', a: 'CASE-1', b: 'CASE-2', notes: ['Compare note'], differences: [{ mode: 'v4', ready: ['CASE-1'], notReady: ['CASE-2'] }],
  tables: [{ id: 'problems', title: 'Problems', cols: ['Code', 'Records'], onlyA: [['c1', 2]], onlyB: [['<u>x</u>', 1]], changed: [{ key: ['c9'], cells: [{ col: 'Records', a: 1, b: 2 }] }], same: 3 }], ...over });

test('every case is listed with its data fit, even with no rows; alias note and prototype note are present', () => {
  const r = assembleCaseSetReport({ multi: multi() });
  assert.strictEqual(r.kind, 'case-set'); assert.strictEqual(r.cases.length, 3); assert.strictEqual(r.mode, 'v2');
  assert.deepStrictEqual(r.cases.map(c => [c.alias, c.fit]), [['CASE-1', 'data fits this mode'], ['CASE-2', 'data does not fit this mode'], ['CASE-3', 'data fit unknown']]);
  assert.strictEqual(r.cases[1].sections[0].rows.length, 0); assert.strictEqual(r.cases[2].ready, null);
  assert.match(r.aliasNote, /not de-identification/); assert.strictEqual(r.prototypeNote, PROTOTYPE);
  assert.deepStrictEqual(r.differences, [{ mode: 'v4', ready: ['CASE-1'], notReady: ['CASE-2'] }]);
  assert.deepStrictEqual(r.shared.notes, ['A shared note']);
});

test('no comparison given: the report says so; with one, tables and differences are carried', () => {
  const none = assembleCaseSetReport({ multi: multi() });
  assert.strictEqual(none.comparison.given, false); assert.match(none.comparison.note, /exactly two cases/);
  const r = assembleCaseSetReport({ multi: multi(), compare: compare() });
  assert.strictEqual(r.comparison.given, true); assert.deepStrictEqual([r.comparison.a, r.comparison.b], ['CASE-1', 'CASE-2']);
  assert.strictEqual(r.comparison.tables[0].same, 3); assert.strictEqual(r.comparison.tables[0].onlyB.length, 1); assert.deepStrictEqual(r.comparison.notes, ['Compare note']);
});

test('bad shapes throw TypeError: no cases, bad case, bad shared, compare of another mode or of cases not in the set', () => {
  for (const x of [undefined, {}, { multi: null }, { multi: multi({ cases: [] }) }, { multi: multi({ cases: [{ alias: 'CASE-1' }] }) }, { multi: multi({ shared: null }) }, { multi: multi({ mode: 5 }) },
    { multi: multi(), compare: compare({ mode: 'v4' }) }, { multi: multi(), compare: compare({ a: 'CASE-9' }) }, { multi: multi(), compare: 'x' }, { multi: multi(), compare: compare({ tables: null }) }])
    assert.throws(() => assembleCaseSetReport(x), TypeError);
});

test('the input is not changed and the report does not share section objects with it', () => {
  const m = multi(), before = JSON.stringify(m); const r = assembleCaseSetReport({ multi: m, compare: compare() });
  assert.strictEqual(JSON.stringify(m), before); r.cases[0].sections[0].title = 'Changed'; assert.strictEqual(m.cases[0].sections[0].title, 'Problems');
});

test('JSON export is the whole report; HTML escapes every value, has no script, names every case and the comparison', () => {
  const r = assembleCaseSetReport({ multi: multi(), compare: compare() });
  assert.deepStrictEqual(JSON.parse(caseSetToJson(r)), JSON.parse(JSON.stringify(r)));
  const h = caseSetToHtml(r);
  for (const bad of ['<b>', '<i>', '<u>', '<script']) assert.ok(!h.includes(bad), bad);
  for (const ok of ['&lt;b&gt;c2', 'All cases &lt;i&gt;here', '&lt;u&gt;x', 'CASE-1', 'CASE-2', 'CASE-3', 'data does not fit this mode', 'data fit unknown', 'not de-identification', 'Not for clinical use', 'A shared note', 'Compare note'])
    assert.ok(h.includes(ok), ok);
  assert.match(h, /Comparison: CASE-1 and CASE-2/); assert.match(h, /Problems: 3 the same, 1 only in CASE-1, 1 only in CASE-2, 1 changed/);
  assert.match(h, /In V4 data fits CASE-1; it does not fit CASE-2/); assert.match(h, /c9/);
});

test('HTML without a comparison says none was made; a case with no section says so; rows beyond the cap point to the JSON', () => {
  const h = caseSetToHtml(assembleCaseSetReport({ multi: multi() }));
  assert.match(h, /No comparison was made/); assert.match(h, /No section for this case/);
  const many = Array.from({ length: 520 }, (_, i) => ['c' + i, i]);
  const big = caseSetToHtml(assembleCaseSetReport({ multi: multi(), compare: compare({ tables: [{ id: 't', title: 'T', cols: ['Code', 'Records'], onlyA: many, onlyB: [], changed: [], same: 0 }] }) }));
  assert.match(big, /Rows beyond 500 are in the JSON export/); assert.ok(!big.includes('<td>c519</td>')); assert.ok(big.includes('<td>c499</td>'));
});

test('a real splitByCase result is accepted', () => {
  const { splitByCase } = require('../case-multi');
  const result = { sections: [{ id: 'p', title: 'P', kind: 'table', cols: ['Case', 'Code'], rows: [['p1', 'a'], ['p2', 'b']] }, { id: 'n', title: 'N', kind: 'text', text: 'x' }], notes: ['p1: only one', 'shared'], mode: 'v2' };
  const r = assembleCaseSetReport({ multi: splitByCase(result, ['batch:b/p1', 'batch:b/p2'], [{ key: 'batch:b/p1', found: true, v2: true }]) });
  assert.deepStrictEqual(r.cases.map(c => c.fit), ['data fits this mode', 'data fit unknown']); assert.deepStrictEqual(r.cases[0].notes, ['CASE-1: only one']); assert.strictEqual(r.shared.sections.length, 1);
});
