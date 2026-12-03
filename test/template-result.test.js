'use strict';
// Checks for row E2b: template-runner.js, assembling the Result (fixed narrative, skipped list, banner, merged notes, evidence and egress).
const test = require('node:test');
const assert = require('node:assert');
const R = require('../template-runner');
const { validateResult } = require('../case-analytics');

const KNOWN = new Map([['problem-list', ['v1', 'v2', 'v4']], ['lab-trends', ['v1', 'v2', 'v4']], ['what-changed', ['v4']]]);
const step = (analytic, optional = false, modes = ['v1', 'v2', 'v4'], params = {}) => ({ analytic, params, modes, optional });
const tpl = (o = {}) => ({ key: 'rev', title: 'Case review', status: 'starter', appliesWhen: { conditions: [], minData: [] }, steps: [step('problem-list'), step('lab-trends', true), step('what-changed', true, ['v4'])], layout: [], narrative: [], ...o });
const ready = (...ids) => ids.map(id => ({ id, offered: true, ok: true, ready: 1, total: 1, reasons: [] }));
const sec = id => ({ id, title: id + ' title', kind: 'table', cols: ['Case', 'N'], rows: [['c1', 1]] });
const runOf = (extra = {}) => async r => ({ provider: 'case-analytics', sections: [sec('overview'), sec('detail')], notes: [`note from ${r.analyticId}`], evidence: [{ resource: 'Condition', id: 'e1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, ...extra });
const make = async (t, o = {}) => R.runTemplateResult(t, { mode: 'v2', ctx: { asOf: '2026-01-31' }, readiness: ready('problem-list', 'lab-trends', 'what-changed'), run: runOf(), cases: ['c1', 'c2'], runId: 'run-1', ...o }, KNOWN);
const ids = r => r.sections.map(s => s.id);

test('the Result is valid, from provider "templates", sends nothing out, and carries scope, mode and run id', async () => {
  const r = await make(tpl());
  assert.deepStrictEqual(validateResult(r), { ok: true, errors: [] });
  assert.strictEqual(r.provider, 'templates'); assert.strictEqual(r.runId, 'run-1'); assert.strictEqual(r.mode, 'v2');
  assert.deepStrictEqual(r.scope, { cases: ['c1', 'c2'], asOf: '2026-01-31' }); assert.deepStrictEqual(r.egress, { sent: false, categories: [], bytes: 0, payloadHash: null });
  assert.match((await make(tpl(), { runId: undefined })).runId, /^[0-9a-f-]{36}$/, 'a run id is made when none is given');
});

test('the narrative is fixed text with the five placeholders filled; an unset as-of date reads "not set"', async () => {
  const t = tpl({ narrative: ['{stepsRun} step(s) ran and {stepsSkipped} did not, for {caseCount} case(s) as of {asOf} in {mode}.', 'Second line.'] });
  const r = await make(t, { readiness: ready('problem-list', 'lab-trends') });
  assert.strictEqual(r.sections[0].id, 'summary'); assert.strictEqual(r.sections[0].kind, 'text'); assert.strictEqual(r.sections[0].title, 'Case review');
  assert.strictEqual(r.sections[0].text, '2 step(s) ran and 1 did not, for 2 case(s) as of 2026-01-31 in V2.\nSecond line.');
  assert.match((await make(t, { ctx: {} })).sections[0].text, /as of not set in V2/);
  assert.strictEqual((await make(tpl())).sections[0].text, '', 'no narrative gives an empty summary, still valid');
});

test('step sections follow the layout order, get a step prefix and the layout heading; steps outside the layout still come after', async () => {
  const t = tpl({ layout: [{ step: 1, title: 'Labs' }, { step: 0 }] });
  const r = await make(t, { readiness: ready('problem-list', 'lab-trends') });
  assert.deepStrictEqual(ids(r), ['summary', 's2-overview', 's2-detail', 's1-overview', 's1-detail', 'steps-not-run']);
  assert.strictEqual(r.sections[1].title, 'Labs: overview title'); assert.strictEqual(r.sections[3].title, 'overview title');
  const o = await make(tpl({ layout: [{ step: 2 }] }), { mode: 'v4', readiness: ready('problem-list', 'lab-trends', 'what-changed') });
  assert.deepStrictEqual(ids(o).filter(x => /overview/.test(x)), ['s3-overview', 's1-overview', 's2-overview'], 'the layout step first, then the others in step order');
  assert.deepStrictEqual(ids(await make(tpl())).filter(x => /overview/.test(x)), ['s1-overview', 's2-overview'], 'no layout: step order (the V4 only step is skipped in V2)');
});

test('steps that did not run are listed with the reason, and a required one makes the report say it is incomplete', async () => {
  const r = await make(tpl(), { readiness: [{ id: 'problem-list', offered: true, ok: false, reasons: ['no coded problems'] }, ...ready('lab-trends')] });
  const t = r.sections.find(s => s.id === 'steps-not-run');
  assert.deepStrictEqual(t.cols, ['Step', 'Analytic', 'Required', 'Outcome', 'Reason']);
  assert.deepStrictEqual(t.rows, [[1, 'problem-list', 'yes', 'skipped', 'no coded problems'], [3, 'what-changed', 'no', 'skipped', 'Step 3 (what-changed) is not set to run in V2.']]);
  assert.ok(r.notes.some(n => /1 required step\(s\) did not run \(1\), so this report is incomplete/.test(n)));
  assert.ok(!ids(r).some(x => x.startsWith('s1-')), 'a skipped step adds no sections');
  const f = await make(tpl(), { run: async x => { if (x.analyticId === 'lab-trends') throw Object.assign(new Error('Lab trends needs a code.'), { status: 400 }); return runOf()(x); }, readiness: ready('problem-list', 'lab-trends') });
  assert.deepStrictEqual(f.sections.find(s => s.id === 'steps-not-run').rows[0], [2, 'lab-trends', 'no', 'failed', 'Lab trends needs a code.']);
  assert.ok(!(await make(tpl({ steps: [step('problem-list')] }), { readiness: ready('problem-list') })).sections.some(s => s.id === 'steps-not-run'), 'nothing skipped: no table');
});

test('banner by status; notes of each step are kept with the analytic id; evidence is merged without repeats; egress is merged', async () => {
  const n = async st => (await make(tpl({ status: st }))).notes[0];
  assert.match(await n('starter'), /not clinician reviewed/); assert.match(await n('user'), /not reviewed by this app/); assert.match(await n('reviewed'), /ran in V2/, 'a reviewed template has no banner');
  const r = await make(tpl(), { readiness: ready('problem-list', 'lab-trends') });
  assert.ok(r.notes.includes('[problem-list] note from problem-list') && r.notes.includes('[lab-trends] note from lab-trends'));
  assert.deepStrictEqual(r.evidence, [{ resource: 'Condition', id: 'e1' }]);
  const g = await make(tpl(), { readiness: ready('problem-list', 'lab-trends'), run: runOf({ egress: { sent: true, categories: ['labs'], bytes: 10, payloadHash: null } }) });
  assert.deepStrictEqual(g.egress, { sent: true, categories: ['labs'], bytes: 20, payloadHash: null }); assert.ok(validateResult(g).ok);
});

test('it refuses input that does not fit: bad template, mode, cases, or steps from another template; an invalid step result is never passed on', async () => {
  const ok = await R.runTemplate(tpl(), { mode: 'v2', ctx: {}, readiness: ready('problem-list', 'lab-trends'), run: runOf() }, KNOWN), a = (t, o) => R.assembleResult(t, ok, { mode: 'v2', cases: ['c1'], ...o }, KNOWN);
  assert.ok(a(tpl()).sections.length > 1);
  assert.throws(() => a({ key: 'x' }), /invalid template/); assert.throws(() => a(tpl(), { mode: 'v3' }), /mode must be one of/);
  for (const cases of [undefined, [], 'c1']) assert.throws(() => a(tpl(), { cases }), /cases must be a non-empty list/);
  assert.throws(() => a(tpl({ steps: [step('problem-list')] })), /steps must be the runPlan output/); assert.throws(() => R.assembleResult(tpl(), [], { mode: 'v2', cases: ['c1'] }, KNOWN), /steps must be/);
  await assert.rejects(() => make(tpl(), { cases: [''], readiness: ready('problem-list') }), /not valid/);
  const dup = await make(tpl({ steps: [step('problem-list')] }), { readiness: ready('problem-list'), run: runOf({ sections: [sec('x'), sec('x')] }) }).catch(e => e);
  assert.ok(dup instanceof Error && /not valid/.test(dup.message), 'repeated section ids inside a step are caught by the Result check');
});

test('long text is cut to the Result limits and many notes are capped', async () => {
  const long = 'x'.repeat(300), r = await make(tpl({ title: 'T'.repeat(120), layout: [{ step: 0, title: 'H'.repeat(120) }] }), { readiness: ready('problem-list', 'lab-trends'), run: runOf({ sections: [{ ...sec('o'.repeat(80)), title: long }], notes: Array(300).fill('n') }) });
  assert.ok(r.sections.every(s => s.id.length <= 64 && s.title.length <= 200)); assert.ok(r.notes.length <= 200); assert.ok(validateResult(r).ok);
});

test('evidence from the steps is capped at 500 distinct entries', async () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ resource: 'Condition', id: 'e' + i })), r = await make(tpl(), { readiness: ready('problem-list', 'lab-trends'), run: runOf({ evidence: many }) });
  assert.strictEqual(r.evidence.length, 500); assert.strictEqual(r.evidence[499].id, 'e499'); assert.ok(validateResult(r).ok);
});
