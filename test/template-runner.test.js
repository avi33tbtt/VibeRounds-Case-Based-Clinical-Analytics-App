'use strict';
// Checks for row E2a: template-runner.js (parameters from the case context, readiness check, running the steps of one mode). No database; the engine is a stub.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../template-runner');

const KNOWN = new Map([['problem-list', ['v1', 'v2', 'v4']], ['lab-trends', ['v1', 'v2', 'v4']], ['what-changed', ['v4']]]);
const step = (analytic, params = {}, modes = ['v1', 'v2', 'v4'], optional = false) => ({ analytic, params, modes, optional });
const tpl = (steps, extra = {}) => ({ key: 't', title: 'T', status: 'starter', appliesWhen: { conditions: [], minData: [] }, steps, layout: [], narrative: [], ...extra });
const ready = (...ids) => ids.map(id => ({ id, title: id, offered: true, ok: true, ready: 2, total: 2, reasons: [] }));
const plan = (t, o) => R.planSteps(t, o, KNOWN);
const stub = (calls = [], fail = {}) => async r => { calls.push(r); if (fail[r.analyticId]) throw fail[r.analyticId]; return { sections: [{ id: 'overview' }], analytic: r.analyticId }; };

test('references: asOf, indexEvent and window.NAME are filled in anywhere in the params; other text is left alone; the input is not changed', () => {
  const p = { a: '{asOf}', b: ['{window.days}', 'plain', '{indexEvent}'], c: { d: '{window.label}', e: 'since {asOf}', f: 7, g: null, h: true } };
  const before = JSON.stringify(p);
  const r = R.resolveParams(p, { asOf: '2026-01-31', indexEvent: 'admission', window: { days: 30, label: 'x' } });
  assert.deepStrictEqual(r.params, { a: '2026-01-31', b: [30, 'plain', 'admission'], c: { d: 'x', e: 'since {asOf}', f: 7, g: null, h: true } });
  assert.deepStrictEqual([r.unset, r.unknown], [[], []]); assert.strictEqual(JSON.stringify(p), before);
  assert.strictEqual(R.resolveParams({ n: '{window.days}' }, { window: { days: 0 } }).params.n, 0, 'a number 0 is a value');
});

test('references: a value that is not set, null or empty is reported once; an unknown name is reported as unknown', () => {
  const r = R.resolveParams({ a: '{asOf}', b: '{asOf}', c: '{window.x}', d: '{indexEvent}', e: '{nope}', f: '{window.}', g: '{a.b.c}' }, { asOf: null, indexEvent: '', window: {} });
  assert.deepStrictEqual(r.unset, ['asOf', 'window.x', 'indexEvent']); assert.deepStrictEqual(r.unknown, ['nope']);
  assert.deepStrictEqual(R.resolveParams({ a: '{asOf}' }, undefined).unset, ['asOf'], 'no context at all');
  assert.deepStrictEqual(R.resolveParams({ a: '{window.toString}' }, { window: {} }).unset, ['window.toString'], 'inherited names are not values');
});

test('plan: a ready step runs with resolved params; each way of being skipped has its own code and reason', () => {
  const t = tpl([step('problem-list'), step('lab-trends', {}, ['v4']), step('what-changed', { since: '{window.since}' }, ['v4'], true), step('problem-list', { x: '{bogus}' })]);
  const rd = [{ id: 'problem-list', offered: true, ok: true, reasons: [] }, { id: 'what-changed', offered: true, ok: true, reasons: [] }];
  const p = plan(t, { mode: 'v2', ctx: {}, readiness: rd });
  assert.deepStrictEqual(p.map(x => [x.status, x.code]), [['run', null], ['skip', 'step-not-set-for-mode'], ['skip', 'step-not-set-for-mode'], ['skip', 'unknown-reference']]);
  assert.match(p[1].reasons[0], /Step 2 \(lab-trends\) is not set to run in V2/); assert.match(p[3].reasons[0], /\{bogus\}/);
  const q = plan(t, { mode: 'v4', ctx: { window: { since: '2020-01-01' } }, readiness: [...rd, { id: 'lab-trends', offered: false, ok: false, reasons: ['Lab trends is not offered in V4.'] }] });
  assert.deepStrictEqual(q.map(x => x.code), [null, 'not-offered', null, 'unknown-reference']); assert.deepStrictEqual(q[2].params, { since: '2020-01-01' });
  assert.deepStrictEqual(q[1].reasons, ['Lab trends is not offered in V4.']);
  const m = plan(t, { mode: 'v4', ctx: {}, readiness: rd }); assert.strictEqual(m[2].code, 'missing-context'); assert.match(m[2].reasons[0], /needs window\.since from the case context, and it is not set/);
  assert.strictEqual(m[1].code, 'no-readiness', 'no readiness entry: not run, not guessed');
});

test('plan: not ready for every case means skipped with the readiness reasons; ready for all means run', () => {
  const t = tpl([step('problem-list'), step('lab-trends')]);
  const rd = [{ id: 'problem-list', offered: true, ok: false, ready: 1, total: 2, reasons: ['1 of 2 case(s) have no coded problems, so V2 cannot run for them.'] }, { id: 'lab-trends', offered: true, ok: true, ready: 2, total: 2, reasons: [] }];
  const p = plan(t, { mode: 'v2', readiness: rd });
  assert.deepStrictEqual(p.map(x => x.status), ['skip', 'run']); assert.strictEqual(p[0].code, 'not-ready'); assert.match(p[0].reasons[0], /1 of 2 case\(s\) have no coded problems/);
  assert.deepStrictEqual(plan(t, { mode: 'v2', readiness: [{ id: 'problem-list', offered: true, ok: false }, ...ready('lab-trends')] })[0].reasons.length, 1, 'a default reason is given');
});

test('plan refuses what it should not guess at: invalid template, draft, bad mode, readiness missing', () => {
  const rd = ready('problem-list');
  assert.throws(() => plan({ key: 'x' }, { mode: 'v2', readiness: rd }), /invalid template/);
  assert.throws(() => plan(tpl([step('nope')]), { mode: 'v2', readiness: rd }), /invalid template/);
  assert.throws(() => plan(tpl([step('problem-list')], { status: 'draft' }), { mode: 'v2', readiness: rd }), /draft template cannot run until a person marks it reviewed/);
  assert.doesNotThrow(() => plan(tpl([step('problem-list')], { status: 'reviewed' }), { mode: 'v2', readiness: rd }));
  for (const mode of ['v3', 'V2', undefined, 'v5']) assert.throws(() => plan(tpl([step('problem-list')]), { mode, readiness: rd }), /mode must be one of/);
  assert.throws(() => plan(tpl([step('problem-list')]), { mode: 'v2' }), /readiness must be the list/);
});

test('run: steps run in order with mode, as-of date and resolved params; skipped steps are carried with their reasons and never called', async () => {
  const calls = [], t = tpl([step('problem-list'), step('lab-trends', {}, ['v4']), step('what-changed', { since: '{window.since}' }, ['v4'], true)]);
  const out = await R.runTemplate(t, { mode: 'v4', ctx: { asOf: '2026-03-01', window: { since: '2024-01-01' } }, readiness: [...ready('problem-list', 'what-changed'), { id: 'lab-trends', offered: true, ok: false, reasons: ['no labs'] }], run: stub(calls) }, KNOWN);
  assert.deepStrictEqual(out.map(s => [s.index, s.status, s.code]), [[0, 'done', null], [1, 'skipped', 'not-ready'], [2, 'done', null]]);
  assert.deepStrictEqual(calls, [{ analyticId: 'problem-list', mode: 'v4', asOf: '2026-03-01', params: {} }, { analyticId: 'what-changed', mode: 'v4', asOf: '2026-03-01', params: { since: '2024-01-01' } }]);
  assert.deepStrictEqual(out[1].reasons, ['no labs']); assert.strictEqual(out[1].result, null); assert.strictEqual(out[0].result.analytic, 'problem-list'); assert.strictEqual(out[2].optional, true);
  const none = []; await R.runTemplate(tpl([step('problem-list')]), { mode: 'v2', ctx: {}, readiness: ready('problem-list'), run: stub(none) }, KNOWN);
  assert.strictEqual(none[0].asOf, null, 'no as-of date is passed as null');
});

test('run: one failing step does not stop the rest; a server error shows no internals; a bad result is a failure', async () => {
  const t = tpl([step('problem-list'), step('lab-trends'), step('what-changed', {}, ['v4'])]), calls = [];
  const e400 = Object.assign(new Error('params.since is required.'), { status: 400, code: 'BAD_REQUEST' }), e500 = Object.assign(new Error('connection to 10.0.0.5 refused'), { status: 500 });
  const out = await R.runTemplate(t, { mode: 'v4', ctx: {}, readiness: ready('problem-list', 'lab-trends', 'what-changed'), run: stub(calls, { 'problem-list': e400, 'lab-trends': e500 }) }, KNOWN);
  assert.deepStrictEqual(out.map(s => s.status), ['failed', 'failed', 'done']); assert.strictEqual(calls.length, 3);
  assert.deepStrictEqual(out[0].reasons, ['params.since is required.']); assert.deepStrictEqual(out[1].reasons, ['The step failed; see the server log.']); assert.doesNotMatch(JSON.stringify(out), /10\.0\.0\.5/);
  for (const bad of [null, {}, { sections: 'x' }, 5]) assert.strictEqual((await R.runPlan(plan(tpl([step('problem-list')]), { mode: 'v2', readiness: ready('problem-list') }), async () => bad, { mode: 'v2' }))[0].status, 'failed');
  await assert.rejects(() => R.runPlan([], 'x', { mode: 'v2' }), /run must be a function/);
});

test('purity and size: no database, network or code evaluation in the runner, and --selftest passes', async () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'template-runner.js'), 'utf8');
  assert.doesNotMatch(src, /\beval\s*\(|new Function|require\(['"](fs|http|https|net|child_process|pg)['"]\)|\bfetch\(/);
  await assert.doesNotReject(() => R.selftest());
});
