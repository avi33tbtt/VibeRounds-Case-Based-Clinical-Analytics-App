'use strict';
// Case versus case differences (tracker row H2a). Pure: no database, no route, no model. The idea of the cohort app's compare.diffRuns, for two cases.
// diffCases(split, aliasA, aliasB) -> { mode, a, b, tables: [{ id, title, cols, keyCols, onlyA, onlyB, changed, same }], notes }
//   split: the result of splitByCase (case-multi.js). Tables are matched by section id; the `Case` column is left out of every comparison.
//   Rows are matched on the identifying columns (code, drug, measure, ...; else the first column that is not Case or Order). When each case has one row,
//   the two are matched directly. When a key repeats inside a case, no pairing is guessed: only identical rows count as the same.
//   onlyA / onlyB: rows (without Case). changed: [{ key: [cells], cells: [{ col, a, b }] }]. same: number of identical pairs.
// A difference is a difference in what was recorded or computed; it is not a clinical finding.
// Self-test:  node case-diff.js --selftest

const KEY_COL = /^(Kind|Code|System|Code system|Record type|Year|Screening|Measure|Test|Drug|Drug A|Drug B|Allergen|Class code)( \(.*\))?$/;
const text = row => JSON.stringify(row);

function keyColumns(cols) {
  const named = cols.filter(c => KEY_COL.test(c));
  return named.length ? named : cols.filter(c => c !== 'Order').slice(0, 1);
}

function diffTable(a, b) {
  const sample = a || b, cols = sample.cols.filter(c => c !== 'Case');
  if (a && b && text(a.cols) !== text(b.cols)) throw new Error(`Section "${sample.id}" has different columns in the two cases.`);
  const strip = s => (s ? s.rows.map(r => r.filter((_, i) => s.cols[i] !== 'Case')) : []);
  const ra = strip(a), rb = strip(b), single = ra.length === 1 && rb.length === 1;
  let keyCols = single ? [] : keyColumns(cols);
  const keyOf = row => keyCols.map(c => row[cols.indexOf(c)]);
  const repeats = rows => new Set(rows.map(r => text(keyOf(r)))).size !== rows.length;
  if (!single && (repeats(ra) || repeats(rb))) keyCols = cols.slice();            // whole rows: identical or not
  // D09d: when a table carries `drill` (the record references of each row), they travel with the rows: drillA / drillB parallel to onlyA / onlyB, and `ref` (both sides) on a changed row.
  const da = a && Array.isArray(a.drill) ? a.drill : null, db = b && Array.isArray(b.drill) ? b.drill : null, left = new Map();
  rb.forEach((row, i) => { const k = text(keyOf(row)); if (!left.has(k)) left.set(k, []); left.get(k).push({ row, i }); });
  const onlyA = [], changed = [], dA = []; let same = 0;
  ra.forEach((row, i) => {
    const hit = (left.get(text(keyOf(row))) || []).shift();
    if (!hit) { onlyA.push(row); dA.push((da && da[i]) || []); return; }
    const cells = cols.map((col, k) => ({ col, a: row[k], b: hit.row[k] })).filter(c => text(c.a) !== text(c.b));
    if (cells.length) changed.push({ key: keyOf(row), cells, ...(da || db ? { ref: [...((da && da[i]) || []), ...((db && db[hit.i]) || [])].slice(0, 50) } : {}) }); else same++;
  });
  const rest = [...left.values()].flat();
  return { id: sample.id, title: sample.title, cols, keyCols, onlyA, onlyB: rest.map(x => x.row), changed, same, ...(da ? { drillA: dA } : {}), ...(db ? { drillB: rest.map(x => (db[x.i]) || []) } : {}) };
}

function diffCases(split, aliasA, aliasB) {
  if (!split || !Array.isArray(split.cases)) throw new Error('diffCases needs a split result.');
  const find = x => split.cases.find(c => c.alias === x), a = find(aliasA), b = find(aliasB);
  if (!a || !b) throw new Error('Unknown case alias.');
  if (a === b) throw new Error('Choose two different cases.');
  const byId = c => new Map(c.sections.map(s => [s.id, s])), sa = byId(a), sb = byId(b);
  const tables = [...new Set([...sa.keys(), ...sb.keys()])].map(id => diffTable(sa.get(id), sb.get(id)));
  const notes = ['Differences are in what was recorded or computed for each case; they are not clinical findings. Shared tables are not compared.'];
  for (const c of [a, b]) {
    if (c.ready === false) notes.push(`${c.alias} lacks the data this mode needs, so a missing row does not mean something is absent.`);
    notes.push(...c.notes);
  }
  return { mode: split.mode, a: aliasA, b: aliasB, tables, notes };
}

module.exports = { diffCases, diffTable, keyColumns };

module.exports.selftest = () => {
  const assert = require('assert'), t = rows => ({ id: 's', title: 's', cols: ['Case', 'Code', 'N'], rows });
  const d = diffTable(t([['CASE-1', 'x', 1], ['CASE-1', 'y', 2]]), t([['CASE-2', 'y', 3], ['CASE-2', 'z', 1]]));
  assert.deepStrictEqual([d.onlyA, d.onlyB, d.changed], [[['x', 1]], [['z', 1]], [{ key: ['y'], cells: [{ col: 'N', a: 2, b: 3 }] }]]);
  console.log('case-diff.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
