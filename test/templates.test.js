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

// Task 2.14: the three DM2 / HTN templates, read from templates/*.json and checked against the real catalog.
const NEW = {
  'dm2-comprehensive': { required: ['case-snapshot', 'problem-list', 'dm2-hba1c-control', 'dm2-treatment', 'dm2-screening', 'dm2-safety', 'dm2-complications', 'lab-trends', 'medication-history'], optional: ['care-gaps', 'what-changed'] },
  'htn-comprehensive': { required: ['case-snapshot', 'problem-list', 'htn-bp-control', 'htn-treatment', 'htn-safety', 'htn-risk-followup', 'lab-trends', 'medication-history'], optional: ['medication-safety', 'what-changed'] },
  'dm2-htn-cardiometabolic': { required: ['case-snapshot', 'problem-list', 'dm2-htn-bundle', 'dm2-hba1c-control', 'htn-bp-control'], optional: ['dm2-treatment', 'htn-treatment', 'dm2-screening', 'dm2-complications', 'dm2-safety', 'htn-safety', 'htn-risk-followup', 'lab-trends', 'medication-history', 'what-changed'] },
};
const loadNew = key => JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'templates', key + '.json'), 'utf8'));

test('DM2 / HTN templates: valid against the real catalog, key equals file name, starter with the not-reviewed banner', () => {
  for (const key of Object.keys(NEW)) {
    const t = loadNew(key);
    assert.deepStrictEqual(T.validateTemplate(t), { ok: true, errors: [] }, key);
    assert.strictEqual(t.key, key); assert.strictEqual(t.status, 'starter');
    assert.match(t.narrative.join(' '), /not clinician reviewed/i, key);
  }
});

test('DM2 / HTN templates: the required and optional steps are the ones the plan names, in V1, V2 and V4, and what-changed is V4 only', () => {
  for (const [key, want] of Object.entries(NEW)) {
    const t = loadNew(key);
    assert.deepStrictEqual(t.steps.filter(s => !s.optional).map(s => s.analytic).sort(), want.required.slice().sort(), key + ' required');
    assert.deepStrictEqual(t.steps.filter(s => s.optional).map(s => s.analytic).sort(), want.optional.slice().sort(), key + ' optional');
    for (const s of t.steps) assert.deepStrictEqual(s.modes, s.analytic === 'what-changed' ? ['v4'] : ['v1', 'v2', 'v4'], `${key} ${s.analytic}`);
    assert.deepStrictEqual(t.steps.find(s => s.analytic === 'what-changed').params, { since: '{window.sinceDate}' }, key);
  }
});

test('DM2 / HTN templates: every step has a heading in the layout, headings are not repeated, and all dm2-* / htn-* analytics are offered in V1, V2 and V4', () => {
  const known = T.knownAnalytics();
  for (const key of Object.keys(NEW)) {
    const t = loadNew(key);
    assert.deepStrictEqual(t.layout.map(l => l.step), t.steps.map((_, i) => i), key + ' layout covers every step in order');
    assert.strictEqual(new Set(t.layout.map(l => l.title)).size, t.layout.length, key + ' headings are distinct');
    for (const s of t.steps.filter(x => /^(dm2|htn)-/.test(x.analytic))) assert.deepStrictEqual(known.get(s.analytic).filter(m => ['v1', 'v2', 'v4'].includes(m)), ['v1', 'v2', 'v4'], `${key} ${s.analytic}`);
  }
});

test('DM2 / HTN templates: the bundle template leads with the combined analytic, and the other two do not use it', () => {
  assert.strictEqual(loadNew('dm2-htn-cardiometabolic').steps[2].analytic, 'dm2-htn-bundle');
  for (const key of ['dm2-comprehensive', 'htn-comprehensive']) assert.ok(!loadNew(key).steps.some(s => s.analytic === 'dm2-htn-bundle'), key);
  assert.ok(!loadNew('dm2-comprehensive').steps.some(s => /^htn-/.test(s.analytic)));
  assert.ok(!loadNew('htn-comprehensive').steps.some(s => /^dm2-/.test(s.analytic)));
});
