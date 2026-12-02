'use strict';
// Checks for row D9a: the smoke harness's value checks (pure, on made-up results) and the harness itself.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../smoke');

const IDS = ['p1', 'p2'];
const tbl = (id, cols, rows) => ({ id, title: id, kind: 'table', cols, rows });
const R = sections => ({ sections });

test('generic: a clean V2 result passes; each rule has its own message', () => {
  const ov = rows => R([tbl('overview', ['Case', 'N'], rows)]);
  const ok = ov([['p1', 1], ['p2', 2]]);
  assert.deepStrictEqual(M.genericProblems(ok, { mode: 'v2', asOf: '2026-03-01', ids: IDS }), []);
  const bad = (r, mode = 'v2') => M.genericProblems(r, { mode, asOf: '2026-03-01', ids: IDS }).join('|');
  assert.match(bad(ov([['p1', 1]])), /overview has 1 rows, expected 2/);
  assert.match(bad(ov([['p1', 1], ['p1', 2]])), /2 rows for p1/);
  assert.match(bad(ov([['p1', 1], ['p2', 1], ['p9', 1]])), /unknown case "p9"/);
  assert.match(bad(R([tbl('x', ['Case'], [['p1']])])), /no overview section/);
  assert.match(bad(ov([['p1', 'Demo Case 1'], ['p2', 1]])), /patient name part/);
  assert.match(bad(ov([['p1', '2020-01-01'], ['p2', 1]])), /V2 shows a date/);
  assert.match(bad(ov([['p1', '2020-01-01'], ['p2', 1]]), 'v1'), /V1 shows a date/);
});

test('generic: V4 may show dates up to the as-of date, not after (the day itself is allowed)', () => {
  const ov = d => R([tbl('overview', ['Case', 'D'], [['p1', d], ['p2', null]])]);
  const run = d => M.genericProblems(ov(d), { mode: 'v4', asOf: '2026-03-01', ids: IDS });
  assert.deepStrictEqual(run('2026-03-01'), []); assert.deepStrictEqual(run('2020-01-01'), []);
  assert.match(run('2026-03-02').join(), /2026-03-02 is after the as-of date 2026-03-01/);
});

test('counts: overview number must equal the detail rows of the case; missing section or column is reported', () => {
  const mk = (n1, extra = []) => R([tbl('overview', ['Case', 'Coded problems', 'Coded drugs'], [['p1', n1, 0], ['p2', 0, 0]]), tbl('problems', ['Case', 'Code'], [['p1', 'a'], ['p1', 'b'], ...extra]), tbl('drugs', ['Case', 'Code'], [])]);
  assert.deepStrictEqual(M.countProblems('case-snapshot', 'v2', mk(2)), []);
  assert.match(M.countProblems('case-snapshot', 'v2', mk(3)).join(), /p1: Coded problems says 3 but problems lists 2/);
  assert.match(M.countProblems('case-snapshot', 'v2', mk(2, [['p2', 'c']])).join(), /p2: Coded problems says 0 but problems lists 1/);
  assert.match(M.countProblems('case-snapshot', 'v2', R([tbl('overview', ['Case', 'Coded drugs'], [])])).join(), /missing section problems/);
  assert.match(M.countProblems('case-snapshot', 'v2', R([tbl('overview', ['Case', 'Other'], []), tbl('problems', ['Case'], []), tbl('drugs', ['Case'], [])])).join(), /missing column Coded problems/);
  assert.deepStrictEqual(M.countProblems('case-snapshot', 'v1', mk(99)), [], 'no rule for V1 of the snapshot');
});

test('counts: comorbidity pairs follow n(n-1)/2; problem status counts add up; accrual rows match', () => {
  const co = (n, pairs, rows = n) => R([tbl('overview', ['Case', 'Chronic conditions', 'Pairs'], [['p1', n, pairs]]), tbl('pairs', ['Case', 'A', 'B'], Array.from({ length: pairs }, () => ['p1', 'a', 'b'])), tbl('accrual', ['Case'], Array.from({ length: rows }, () => ['p1']))]);
  assert.deepStrictEqual(M.countProblems('comorbidity-burden', 'v4', co(3, 3)), []);
  assert.match(M.countProblems('comorbidity-burden', 'v4', co(3, 2)).join(), /3 conditions should give 3 pairs, not 2/);
  assert.match(M.countProblems('comorbidity-burden', 'v4', co(3, 3, 2)).join(), /3 chronic conditions but 2 accrual rows/);
  const pl = (a, e, x) => R([tbl('overview', ['Case', 'Coded problems', 'Active', 'Resolved', 'No status'], [['p1', 3, a, e, x]]), tbl('chronology', ['Case'], [['p1'], ['p1'], ['p1']])]);
  assert.deepStrictEqual(M.countProblems('problem-list', 'v4', pl(1, 1, 1)), []);
  assert.match(M.countProblems('problem-list', 'v4', pl(1, 1, 0)).join(), /active \+ resolved \+ no status is 2, not 3/);
});

test('order: dated rows numbered 1..k, dates never go backwards, undated last with no order, last not before first', () => {
  const cols = ['Case', 'Order', 'First recorded', 'Last recorded'];
  const run = rows => M.orderProblems('problem-list', 'v4', R([tbl('chronology', cols, rows)]));
  assert.deepStrictEqual(run([['p1', 1, '2020-01-01', '2021-01-01'], ['p1', 2, '2020-01-01', '2020-01-01'], ['p1', 3, '2021-05-05', null], ['p1', null, null, null], ['p2', 1, '2019-01-01', '2019-01-01']]), []);
  assert.match(run([['p1', 1, '2020-01-01', null], ['p1', 3, '2021-01-01', null]]).join(), /order is 3 where 2 was expected/);
  assert.match(run([['p1', 1, '2021-01-01', null], ['p1', 2, '2020-01-01', null]]).join(), /dates go backwards \(2021-01-01 then 2020-01-01\)/);
  assert.match(run([['p1', null, null, null], ['p1', 1, '2020-01-01', null]]).join(), /dated row after an undated one/);
  assert.match(run([['p1', 1, null, null]]).join(), /gives an undated row the order 1/);
  assert.match(run([['p1', 1, '2020-01-01', '2019-01-01']]).join(), /last date 2019-01-01 is before first date 2020-01-01/);
  assert.match(run([['p1', 1, '2020-01-01', null]].map(r => r)).join() + M.orderProblems('problem-list', 'v4', R([])).join(), /missing section chronology/);
  assert.deepStrictEqual(M.orderProblems('problem-list', 'v2', R([])), [], 'V2 has no timeline to check');
});

test('cross: two analytics must report the same number for the same case', () => {
  const a = n => R([tbl('overview', ['Case', 'Coded problems', 'Coded drugs'], [['p1', n, 1]])]), b = n => R([tbl('overview', ['Case', 'Coded problems', 'Coded drugs'], [['p1', n, 1]])]);
  const res = (n, m) => ({ 'case-snapshot': { v2: a(n), v4: a(n) }, 'problem-list': { v2: b(m), v4: b(m) }, 'medication-history': { v2: b(1), v4: b(1) } });
  assert.deepStrictEqual(M.crossProblems(res(2, 2)), []);
  assert.match(M.crossProblems(res(2, 3)).join(), /p1: case-snapshot v2 Coded problems = 2 but problem-list v2 Coded problems = 3/);
  assert.deepStrictEqual(M.crossProblems({ 'case-snapshot': { v4: a(2) }, 'problem-list': { v4: b(2) }, 'medication-history': { v4: b(1) } }, 'v4'), []);
  assert.match(M.crossProblems({}).join(), /result missing/);
});

test('every count, sum, order and cross rule names an analytic of the two parts and a known mode', () => {
  const ALL = [...M.PART1, ...M.PART2];
  for (const id of [...Object.keys(M.COUNTS), ...Object.keys(M.SUMS), ...Object.keys(M.ORDERED)]) assert.ok(ALL.includes(id), id);
  for (const tbl of [M.COUNTS, M.SUMS]) for (const [id, byMode] of Object.entries(tbl)) for (const m of Object.keys(byMode)) { assert.ok(M.MODES.includes(m), `${id} ${m}`); assert.ok(M.modesOf(id).includes(m), `${id} is not offered in ${m}`); }
  for (const row of M.CROSS) { assert.ok(M.PART1.includes(row[0]) && M.PART1.includes(row[4])); assert.ok(M.MODES.includes(row[1]) && M.MODES.includes(row[5])); }
  assert.deepStrictEqual([...M.PART1].sort(), ['allergy-profile', 'case-snapshot', 'comorbidity-burden', 'medication-history', 'medication-safety', 'problem-list']);
  assert.deepStrictEqual([...M.PART2].sort(), ['care-gaps', 'case-pathway', 'chronic-control', 'data-quality', 'encounter-history', 'lab-trends', 'what-changed']);
  assert.strictEqual(new Set(ALL).size, 13, 'the two parts together are the 13 analytics, each once');
});

test('part 2 setup: only pathway and what-changed are V4 only; what-changed gets a since date before every as-of date', () => {
  assert.deepStrictEqual(M.modesOf('case-pathway'), ['v4']); assert.deepStrictEqual(M.modesOf('what-changed'), ['v4']); assert.deepStrictEqual(M.modesOf('data-quality'), ['v1', 'v2', 'v4']);
  for (const a of M.ASOFS) { assert.ok(M.paramsOf('what-changed', a).since < a); assert.match(M.paramsOf('what-changed', a).since, /^\d{4}-\d{2}-\d{2}$/); }
  assert.deepStrictEqual(M.paramsOf('lab-trends', M.ASOFS[0]), {});
});

test('sums: an overview number equals the sum or the filtered row count of its detail rows; missing parts are reported', () => {
  const enc = (adm, rows) => R([tbl('overview', ['Case', 'Encounters (start on or before as-of)', 'Emergency visits (class EMER)', 'Admissions (class IMP)', 'Admissions that are readmissions (within 30 days)'], [['p1', 5, 2, adm, 1]]),
    tbl('timeline', ['Case', 'Records'], [['p1', 3], ['p1', 2]]), tbl('classes', ['Case', 'Class code (as stored)', 'Records'], rows), tbl('readmissions', ['Case', 'Records'], [['p1', 1]])]);
  const good = [['p1', 'EMER', 2], ['p1', 'IMP', 2], ['p1', 'AMB', 1]];
  assert.deepStrictEqual(M.sumProblems('encounter-history', 'v4', enc(2, good)), []);
  assert.match(M.sumProblems('encounter-history', 'v4', enc(3, good)).join(), /p1: Admissions \(class IMP\) says 3 but classes \(Class code \(as stored\) = IMP\) adds up to 2/);
  assert.match(M.sumProblems('encounter-history', 'v4', enc(2, [['p1', 'EMER', 2], ['p1', 'IMP', 2]])).join(), /Encounters \(start on or before as-of\) says 5 but classes adds up to 4/);
  assert.match(M.sumProblems('encounter-history', 'v4', R([tbl('overview', ['Case'], [['p1']])])).join(), /missing section timeline|missing column/);
  const cg = n => R([tbl('overview', ['Case', 'Screenings eligible (demo rules)', 'Inside interval', 'Overdue', 'Only undated records', 'Eligibility unknown'], [['p1', 2, n, 0, 0, 0]]),
    tbl('screenings', ['Case', 'Eligible', 'Status'], [['p1', 'yes', 'inside interval'], ['p1', 'yes', 'inside interval'], ['p1', 'no', 'not eligible (demo rule)']])]);
  assert.deepStrictEqual(M.sumProblems('care-gaps', 'v4', cg(2)), []);
  assert.match(M.sumProblems('care-gaps', 'v4', cg(1)).join(), /Inside interval says 1 but screenings \(Status = inside interval\) lists 2/);
  assert.deepStrictEqual(M.sumProblems('lab-trends', 'v1', R([])), [], 'no rule for V1 of lab trends');
});

test('data quality: each domain row adds up by itself, the years add up to the dated records, the overview matches', () => {
  const v4 = (dated, yr, ov = [['p1', 10, 8, 2]]) => R([tbl('overview', ['Case', 'Records', 'Dated records', 'Records without a usable date'], ov),
    tbl('domains', ['Case', 'Record type', 'Records', 'Dated', 'Undated', 'Date not a real date (allergies)'], [['p1', 'Problems', 6, dated, 6 - dated, null], ['p1', 'Allergies', 4, 4, 0, 0]]), tbl('years', ['Case', 'Record type', 'Year', 'Records'], [['p1', 'Problems', '2020', yr], ['p1', 'Allergies', '2021', 4]])]);
  assert.deepStrictEqual(M.dqProblems('v4', v4(4, 4)), []);
  assert.match(M.dqProblems('v4', v4(4, 3)).join(), /p1 Problems: years add up to 3 but 4 records are dated/);
  assert.match(M.dqProblems('v4', v4(4, 4, [['p1', 10, 8, 1]])).join(), /dated \+ without a usable date is 9, not 10/);
  const v2 = (w, k) => R([tbl('domains', ['Case', 'Record type', 'Records', 'With a code', 'Without a code', 'Coded, known system', 'Coded, other system', 'Coded, no system stated'], [['p1', 'Problems', 5, 3, w, k, 1, 1], ['p1', 'Medications', 2, 2, 0, null, null, null]])]);
  assert.deepStrictEqual(M.dqProblems('v2', v2(2, 1)), []);
  assert.match(M.dqProblems('v2', v2(1, 1)).join(), /with a code \+ without a code is not 5/); assert.match(M.dqProblems('v2', v2(2, 0)).join(), /known \+ other \+ no system is not 3/);
  const v1 = n => R([tbl('domains', ['Case', 'Record type', 'Records', 'With a name', 'With a narrative', 'With both', 'With neither'], [['p1', 'Problems', 5, 4, 3, 2, n]])]);
  assert.deepStrictEqual(M.dqProblems('v1', v1(0)), []); assert.match(M.dqProblems('v1', v1(1)).join(), /name \+ narrative - both \+ neither is not 5/);
  assert.match(M.dqProblems('v2', R([])).join(), /missing section domains/);
});

test('order: encounter timeline and pathway events are checked as ordered lists too', () => {
  const ev = rows => M.orderProblems('case-pathway', 'v4', R([tbl('events', ['Case', 'Order', 'Date'], rows)]));
  assert.deepStrictEqual(ev([['p1', 1, '2020-01-01'], ['p1', 2, '2020-01-01'], ['p1', 3, '2021-02-02']]), []);
  assert.match(ev([['p1', 1, '2021-01-01'], ['p1', 2, '2020-01-01']]).join(), /dates go backwards/);
  assert.match(M.orderProblems('encounter-history', 'v4', R([tbl('timeline', ['Case', 'Order', 'Start'], [['p1', 2, '2020-01-01']])])).join(), /order is 2 where 1 was expected/);
});

test('main refuses to run without SMOKE_DATABASE_URL: says so and returns 2 (never a silent pass)', async () => {
  const lines = []; const code = await M.main({}, l => lines.push(l));
  assert.strictEqual(code, 2); assert.match(lines.join('\n'), /SMOKE_DATABASE_URL is not set, so nothing was run/);
});

test('npm run smoke runs smoke.js, and the harness never drops tables', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.strictEqual(pkg.scripts.smoke, 'node smoke.js');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'smoke.js'), 'utf8'), /DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE/i);
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the smoke run passes for the six demo cases and removes its batch', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const lines = []; const code = await M.main({ SMOKE_DATABASE_URL: DB }, l => lines.push(l));
  assert.strictEqual(code, 0, lines.filter(l => !/^ok/.test(l)).join('\n'));
  assert.ok(lines.some(l => /^smoke: \d+ ok, 0 failed$/.test(l))); assert.ok(lines.some(l => /^ok   temporary batch .* deleted$/.test(l)));
  assert.strictEqual(lines.filter(l => /^ok   (case-snapshot|problem-list|medication-history|medication-safety|allergy-profile|comorbidity-burden) /.test(l)).length, 6 * 3 + 6);
  assert.strictEqual(lines.filter(l => /^ok   (lab-trends|chronic-control|encounter-history|care-gaps|case-pathway|what-changed|data-quality) /.test(l)).length, (5 * 3 + 2) + (5 + 2), 'part 2: V1, V2 and V4 for five analytics, V4 only for two, V4 again for the second as-of date');
});
