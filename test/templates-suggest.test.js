'use strict';
// Checks for row E1b: templates.js, the appliesWhen matcher and the deterministic suggestion.
const test = require('node:test');
const assert = require('node:assert');
const T = require('../templates');

const KNOWN = new Map([['problem-list', ['v1', 'v2', 'v4']]]);
const tpl = (key, conditions, minData = [], extra = {}) => ({ key, title: key + ' review', status: 'starter', appliesWhen: { conditions, minData },
  steps: [{ analytic: 'problem-list', params: {}, modes: ['v2'], optional: false }], layout: [], narrative: [], ...extra });
const F = (conditions, data = { problems: 2 }) => ({ conditions, data });
const m = (t, f) => T.matchTemplate(t, f, KNOWN);
const keys = r => r.suggestions.map(s => s.key);

test('a condition is found as whole words, any case, and one found condition is enough', () => {
  const d = tpl('diabetes', ['diabetes']);
  assert.strictEqual(m(d, F(['Type 2 diabetes mellitus'])).matches, true);
  assert.strictEqual(m(d, F(['DIABETES'])).matches, true);
  assert.strictEqual(m(d, F(['  type 2   Diabetes '])).matches, true, 'extra spaces do not matter');
  assert.strictEqual(m(d, F(['Prediabetes'])).matches, false, 'part of a word is not a match');
  assert.strictEqual(m(d, F(['diabetes-related foot ulcer'])).matches, true, 'a hyphen ends a word');
  assert.strictEqual(m(d, F(['hypertension'])).matches, false);
  assert.strictEqual(m(d, F([])).matches, false, 'a case with no conditions does not match a condition template');
  assert.deepStrictEqual(m(tpl('cv', ['hypertension', 'heart failure']), F(['Heart  failure'])).matched, ['heart failure']);
  assert.strictEqual(m(tpl('multi', ['kidney disease']), F(['Chronic kidney disease stage 3'])).matches, true, 'a multi-word condition matches as a phrase');
  assert.strictEqual(m(tpl('multi', ['kidney disease']), F(['kidney and liver disease'])).matches, false, 'the words must be together');
});

test('regex characters in a template condition are plain text, not a pattern', () => {
  assert.strictEqual(m(tpl('rx', ['a.b']), F(['axb'])).matches, false);
  assert.strictEqual(m(tpl('rx', ['a.b']), F(['a.b'])).matches, true);
  assert.strictEqual(m(tpl('rx', ['(x']), F(['(x'])).matches, true);
  assert.strictEqual(m(tpl('rx', ['.*']), F(['anything'])).matches, false);
});

test('minData: every listed kind needs at least one record; a kind left out counts as none', () => {
  const t = tpl('lab', [], ['labs', 'dates']);
  assert.strictEqual(m(t, F([], { labs: 2, dates: 5 })).matches, true);
  const no = m(t, F([], { labs: 2, dates: 0 })); assert.strictEqual(no.matches, false); assert.deepStrictEqual(no.missingData, ['dates']);
  assert.deepStrictEqual(m(t, F([], {})).missingData, ['labs', 'dates']);
  assert.match(no.reasons.join(), /no records of: dates/);
  assert.strictEqual(m(tpl('any', [], []), F([], {})).matches, true, 'no conditions and no data needs: applies to any case');
  const both = m(tpl('both', ['diabetes'], ['labs']), F(['diabetes'], { labs: 0 })); assert.strictEqual(both.matches, false, 'a found condition does not excuse missing data');
});

test('the generic flag and the reasons say why', () => {
  const g = m(tpl('generic', [], []), F([])); assert.strictEqual(g.generic, true); assert.match(g.reasons[0], /applies to any case/);
  const n = m(tpl('d', ['diabetes'], []), F(['asthma'])); assert.strictEqual(n.generic, false); assert.match(n.reasons[0], /none of its conditions \(diabetes\) is in the case/);
});

test('facts are checked; an invalid template or facts is refused loudly, not guessed at', () => {
  const bad = f => T.checkFacts(f).errors.join(' | ');
  assert.strictEqual(bad(F(['a'], { labs: 0 })), '');
  assert.match(bad(null), /plain object/); assert.match(bad({ conditions: 'x', data: {} }), /conditions must be a list/); assert.match(bad({ conditions: [''], data: {} }), /conditions must be a list/);
  assert.match(bad({ conditions: [], data: [] }), /data must be an object/); assert.match(bad(F([], { genome: 1 })), /"genome" is not a data kind/);
  for (const v of [-1, 1.5, '2', NaN, null]) assert.match(bad(F([], { labs: v })), /labs must be a whole number/);
  assert.match(bad({ conditions: [], data: {}, name: 'x' }), /unknown field "name"/);
  assert.throws(() => m(tpl('x', [], []), { conditions: [] }), /invalid facts/);
  assert.throws(() => m({ key: 'x' }, F([])), /invalid template/);
  assert.throws(() => T.suggestTemplates([], null, KNOWN), /invalid facts/);
  assert.throws(() => T.suggestTemplates('x', F([]), KNOWN), /templates must be a list/);
});

test('suggestion order: most conditions matched, then more data needed, then generic last, then key', () => {
  const f = F(['Type 2 diabetes', 'Hypertension'], { problems: 3, labs: 4, dates: 9 });
  const list = [tpl('zz-generic', [], []), tpl('both', ['diabetes', 'hypertension'], []), tpl('diabetes-labs', ['diabetes'], ['labs']), tpl('diabetes', ['diabetes'], []), tpl('aa-generic', [], ['problems']), tpl('hyper', ['hypertension'], [])];
  const r = T.suggestTemplates(list, f, KNOWN);
  assert.deepStrictEqual(keys(r), ['both', 'diabetes-labs', 'diabetes', 'hyper', 'aa-generic', 'zz-generic']);
  assert.deepStrictEqual(keys(T.suggestTemplates(list.slice().reverse(), f, KNOWN)), keys(r), 'input order does not change the result');
  assert.deepStrictEqual(r.suggestions[0].matched, ['diabetes', 'hypertension']); assert.strictEqual(r.suggestions[0].status, 'starter');
  assert.strictEqual(r.suggestions.find(s => s.key === 'aa-generic').generic, true);
});

test('not suggested, with a reason: no match, drafts, invalid, duplicate keys; a reviewed one is suggested', () => {
  const f = F(['asthma'], { problems: 1 });
  const list = [tpl('asthma', ['asthma'], []), tpl('draft1', ['asthma'], [], { status: 'draft' }), tpl('rev', ['asthma'], [], { status: 'reviewed' }), tpl('d', ['diabetes'], []), tpl('asthma', ['asthma'], []), { key: 'broken' }, null, tpl('needs', [], ['labs'])];
  const r = T.suggestTemplates(list, f, KNOWN);
  assert.deepStrictEqual(keys(r), ['asthma', 'rev']);
  const why = Object.fromEntries(r.notSuggested.map(x => [x.key + (x.reasons[0].startsWith('another') ? '#dup' : ''), x.reasons.join('; ')]));
  assert.match(why.draft1, /draft cannot run until a person marks it reviewed/); assert.match(why.d, /none of its conditions/); assert.match(why.needs, /no records of: labs/);
  assert.match(why['asthma#dup'], /same key/); assert.match(why.broken, /invalid template/); assert.match(why['(no key)'], /invalid template/);
  assert.deepStrictEqual(r.notSuggested.map(x => x.key), r.notSuggested.map(x => x.key).slice().sort(), 'notSuggested is sorted by key');
});

test('limits and purity: too many templates refused, nothing is changed, the real catalog works without a known list', () => {
  assert.throws(() => T.suggestTemplates(Array(201).fill(tpl('x', [], [])), F([])), /at most 200/);
  const list = [tpl('b', [], []), tpl('a', [], [])], f = F(['x']), before = JSON.stringify([list, f]);
  T.suggestTemplates(list, f, KNOWN); assert.strictEqual(JSON.stringify([list, f]), before);
  const real = tpl('real', [], []); real.steps[0].analytic = 'data-quality'; real.steps[0].modes = ['v1', 'v2', 'v4'];
  assert.deepStrictEqual(keys(T.suggestTemplates([real], F([]))), ['real']);
  assert.doesNotThrow(() => T.selftest());
});
