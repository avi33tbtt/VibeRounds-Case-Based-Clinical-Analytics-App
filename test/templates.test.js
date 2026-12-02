'use strict';
// Checks for row E1a: templates.js, the pure template validator.
const test = require('node:test');
const assert = require('node:assert');
const T = require('../templates');

const KNOWN = new Map([['problem-list', ['v1', 'v2', 'v4']], ['case-pathway', ['v4']]]);
const good = () => ({ key: 'generic', title: 'Generic case review', status: 'starter', appliesWhen: { conditions: ['diabetes'], minData: ['problems', 'dates'] },
  steps: [{ analytic: 'problem-list', params: { x: [1, 'a', null, true] }, modes: ['v2', 'v4'], optional: false }, { analytic: 'case-pathway', params: {}, modes: ['v4'], optional: true }],
  layout: [{ step: 0, title: 'Problems' }, { step: 1 }], narrative: ['{stepsRun} step(s) ran for {caseCount} case(s) as of {asOf} in {mode}; {stepsSkipped} skipped.'] });
const errs = (mut, known = KNOWN) => { const t = good(); mut(t); return T.validateTemplate(t, known).errors.join(' | '); };

test('a good template passes, and the validator does not change it', () => {
  const t = good(), copy = JSON.stringify(t);
  assert.deepStrictEqual(T.validateTemplate(t, KNOWN), { ok: true, errors: [] });
  assert.strictEqual(JSON.stringify(t), copy);
});

test('shape: not an object, missing and unknown fields, bad key, title and status', () => {
  for (const v of [null, [], 'x', 5, undefined, new Map()]) assert.strictEqual(T.validateTemplate(v, KNOWN).ok, false);
  assert.match(errs(t => { delete t.steps; }), /missing field "steps"/);
  assert.match(errs(t => { t.run = 'x'; }), /unknown field "run"/);
  for (const k of ['Bad Key', '-x', '', 'a'.repeat(41), 5]) assert.match(errs(t => { t.key = k; }), /key must be/);
  assert.match(errs(t => { t.title = '   '; }), /title must be text/); assert.match(errs(t => { t.title = 'x'.repeat(121); }), /title must be text/);
  assert.match(errs(t => { t.status = 'approved'; }), /status must be one of/);
  for (const s of T.STATUSES) assert.strictEqual(errs(t => { t.status = s; }), '');
});

test('appliesWhen: conditions are short texts, minData uses known kinds without repeats', () => {
  assert.match(errs(t => { t.appliesWhen = 'x'; }), /appliesWhen must be an object/);
  assert.match(errs(t => { t.appliesWhen.extra = 1; }), /appliesWhen: unknown field "extra"/);
  assert.match(errs(t => { t.appliesWhen.conditions = [1]; }), /conditions must be a list/);
  assert.match(errs(t => { t.appliesWhen.conditions = Array(21).fill('a'); }), /conditions must be a list/);
  assert.match(errs(t => { t.appliesWhen.minData = ['genome']; }), /minData must be a list/);
  assert.match(errs(t => { t.appliesWhen.minData = ['labs', 'labs']; }), /minData must be a list/);
  assert.strictEqual(errs(t => { t.appliesWhen = { conditions: [], minData: [] }; }), '', 'both lists may be empty');
});

test('steps: known analytic, offered mode, JSON-only params, optional is a boolean', () => {
  assert.match(errs(t => { t.steps = []; }), /steps must be a list of 1 to 20/);
  assert.match(errs(t => { t.steps = Array(21).fill(good().steps[0]); }), /steps must be a list of 1 to 20/);
  assert.match(errs(t => { t.steps[0].analytic = 'nope'; }), /step 1: analytic "nope" is not in the catalog/);
  assert.match(errs(t => { t.steps[1].modes = ['v2']; }), /step 2: case-pathway is not offered in v2/);
  assert.match(errs(t => { t.steps[0].modes = ['v3']; }), /"v3" is not a mode/);
  assert.match(errs(t => { t.steps[0].modes = []; }), /modes must be a list of 1 or more/);
  assert.match(errs(t => { t.steps[0].modes = ['v2', 'v2']; }), /modes must be a list of 1 or more distinct/);
  assert.match(errs(t => { t.steps[0].optional = 'yes'; }), /optional must be true or false/);
  assert.match(errs(t => { t.steps[0].run = 'x'; }), /step 1: unknown field "run"/);
  assert.match(errs(t => { t.steps[0] = 'x'; }), /step 1 must be an object/);
});

test('no code in a template: functions, non-JSON values, odd keys and oversized params are refused', () => {
  const p = v => errs(t => { t.steps[0].params = v; });
  for (const v of [() => 1, { f() {} }, { a: undefined }, { a: NaN }, { a: Infinity }, { a: new Date() }, { a: Symbol('x') }, [], 'x', JSON.parse('{"__proto__": {"x": 1}}'), { constructor: 1 }]) assert.match(p(v), /params must be a plain JSON object/, String(JSON.stringify(v)));
  assert.match(p({ big: 'x'.repeat(2001) }), /params must be a plain JSON object/);
  assert.match(p({ a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } }), /params must be a plain JSON object/, 'too deep');
  assert.strictEqual(p({ a: { b: [1, 2, { c: 'ok' }] } }), '');
});

test('layout: items point at existing steps (counting from 0) and carry only step and title', () => {
  assert.match(errs(t => { t.layout = [{ step: 2 }]; }), /layout item 1: step must be a whole number from 0 to 1/);
  assert.match(errs(t => { t.layout = [{ step: -1 }]; }), /layout item 1: step must be/);
  assert.match(errs(t => { t.layout = [{ step: 0.5 }]; }), /layout item 1: step must be/);
  assert.match(errs(t => { t.layout = [{ step: 0, html: '<b>' }]; }), /layout item 1: unknown field "html"/);
  assert.match(errs(t => { t.layout = [{ step: 0, title: '' }]; }), /layout item 1: title must be text/);
  assert.match(errs(t => { t.layout = 'x'; }), /layout must be a list/);
  assert.strictEqual(errs(t => { t.layout = []; }), '');
});

test('narrative: fixed sentences, only the five placeholders, no markup, no template syntax', () => {
  assert.deepStrictEqual(T.PLACEHOLDERS, ['caseCount', 'asOf', 'mode', 'stepsRun', 'stepsSkipped']);
  assert.match(errs(t => { t.narrative = ['Patient {name} is fine.']; }), /\{name\} is not a placeholder/);
  for (const s of ['<b>x</b>', 'a ${x}', 'a {{x}}', 'open { brace', 'close } brace']) assert.notStrictEqual(errs(t => { t.narrative = [s]; }), '', s);
  assert.match(errs(t => { t.narrative = [5]; }), /narrative sentence 1 must be text/);
  assert.match(errs(t => { t.narrative = Array(31).fill('x'); }), /narrative must be a list of at most 30/);
  assert.strictEqual(errs(t => { t.narrative = []; }), '');
});

test('the real catalog: every analytic and each of its offered modes is accepted; pathway and what-changed are V4 only', () => {
  const known = T.knownAnalytics();
  assert.strictEqual(known.size, 13);
  for (const [id, modes] of known) {
    const t = good(); t.steps = [{ analytic: id, params: {}, modes, optional: false }]; t.layout = [{ step: 0 }];
    assert.deepStrictEqual(T.validateTemplate(t), { ok: true, errors: [] }, id);
    assert.ok(modes.every(m => ['v1', 'v2', 'v4'].includes(m)), id);
  }
  assert.deepStrictEqual(known.get('case-pathway'), ['v4']); assert.deepStrictEqual(known.get('what-changed'), ['v4']);
  const t = good(); t.steps = [{ analytic: 'what-changed', params: {}, modes: ['v2'], optional: false }]; t.layout = [];
  assert.match(T.validateTemplate(t).errors.join(), /what-changed is not offered in v2/);
});

test('templates.js is plain: no eval, no Function, no network or file access, and --selftest passes', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'templates.js'), 'utf8');
  assert.doesNotMatch(src, /\beval\s*\(|new Function|require\(['"](fs|http|https|net|child_process)['"]\)|\bfetch\(/);
  assert.doesNotThrow(() => T.selftest());
});
