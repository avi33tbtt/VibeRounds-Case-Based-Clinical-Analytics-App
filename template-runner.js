'use strict';
// Template runner, part 1 (tracker row E2a): turn a validated template into a plan for ONE mode, then run the plan's steps one by one.
// Plan section 7.1. This file never touches the database: the caller passes in `readiness` (the entries for the chosen mode from
// the case readiness endpoint) and `run` (a function that runs one analytic for the chosen cases, normally a thin wrapper around the
// case engine with the scope and patient ids already bound). A step that cannot run is SKIPPED and says why; nothing is faked.
// Part 2 (E2b, `assembleResult`): turns the steps into one Result: the fixed narrative (placeholders filled), each step's sections in layout order,
// a table of the steps that did not run and why, the template's banner, merged notes, evidence and egress. A template sends no data out.
//
// Parameter references: a param value that is exactly "{asOf}", "{indexEvent}" or "{window.NAME}" is filled from the case context.
// A reference whose value is not set skips the step; an unknown reference skips it too. Any other text is left as it is.
//
// Self-test:  node template-runner.js --selftest

const { validateTemplate, knownAnalytics } = require('./templates');
const MODES = ['v1', 'v2', 'v4'], UP = m => String(m).toUpperCase();
const REF = /^\{([A-Za-z]+(?:\.[A-Za-z0-9_]+)?)\}$/;

function lookup(ref, ctx) {
  if (ref === 'asOf' || ref === 'indexEvent') return { known: true, value: ctx[ref] };
  const w = /^window\.([A-Za-z0-9_]+)$/.exec(ref);
  if (w) return { known: true, value: ctx.window && Object.prototype.hasOwnProperty.call(ctx.window, w[1]) ? ctx.window[w[1]] : undefined };
  return { known: false };
}

// -> { params, unset: [reference names with no value], unknown: [reference names that do not exist] }; the input is not changed.
function resolveParams(params, ctx = {}) {
  const unset = [], unknown = [];
  const walk = v => {
    if (typeof v === 'string') {
      const m = REF.exec(v); if (!m) return v;
      const r = lookup(m[1], ctx || {});
      if (!r.known) { unknown.push(m[1]); return v; }
      if (r.value === undefined || r.value === null || r.value === '') { unset.push(m[1]); return v; }
      return r.value;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { params: walk(params), unset: [...new Set(unset)], unknown: [...new Set(unknown)] };
}

// Which steps will run in this mode, and which are skipped and why. `readiness` is the list of entries for `mode`:
// [{ id, title, offered, ok, ready, total, reasons }]. Returns [{ index, analytic, optional, status: 'run' | 'skip', code, reasons, params }].
function planSteps(t, { mode, ctx = {}, readiness }, known = knownAnalytics()) {
  const v = validateTemplate(t, known); if (!v.ok) throw new TypeError('invalid template: ' + v.errors[0]);
  if (t.status === 'draft') throw new TypeError('a draft template cannot run until a person marks it reviewed');
  if (!MODES.includes(mode)) throw new TypeError(`mode must be one of ${MODES.join(', ')}`);
  if (!Array.isArray(readiness)) throw new TypeError('readiness must be the list of entries for the mode');
  return t.steps.map((s, index) => {
    const base = { index, analytic: s.analytic, optional: s.optional }, skip = (code, ...reasons) => ({ ...base, status: 'skip', code, reasons });
    if (!s.modes.includes(mode)) return skip('step-not-set-for-mode', `Step ${index + 1} (${s.analytic}) is not set to run in ${UP(mode)}.`);
    const e = readiness.find(x => x && x.id === s.analytic);
    if (!e) return skip('no-readiness', `No readiness information for ${s.analytic}, so it was not run.`);
    if (!e.offered) return skip('not-offered', ...(Array.isArray(e.reasons) && e.reasons.length ? e.reasons : [`${s.analytic} is not offered in ${UP(mode)}.`]));
    if (!e.ok) return skip('not-ready', ...(Array.isArray(e.reasons) && e.reasons.length ? e.reasons : [`${s.analytic} cannot run in ${UP(mode)} for every case.`]));
    const r = resolveParams(s.params, ctx);
    if (r.unknown.length) return skip('unknown-reference', `Step ${index + 1} (${s.analytic}) uses {${r.unknown.join('}, {')}}, which is not a context value.`);
    if (r.unset.length) return skip('missing-context', `Step ${index + 1} (${s.analytic}) needs ${r.unset.join(', ')} from the case context, and it is not set.`);
    // Row IR10a: settings from the case context reach every step; a value written in the step itself wins. Demo thresholds only when exactly true.
    const fromCtx = { ...(ctx && ctx.demoThresholds === true ? { demoThresholds: true } : {}), ...(ctx && typeof ctx.bpGoal === 'string' && ctx.bpGoal ? { bpGoal: ctx.bpGoal } : {}), ...(ctx && ctx.demoThresholds === true && typeof ctx.hba1cTarget === 'number' ? { hba1cTarget: ctx.hba1cTarget } : {}) };
    return { ...base, status: 'run', code: null, reasons: [], params: { ...fromCtx, ...r.params } };
  });
}

// Run the plan in order. `run({ analyticId, mode, asOf, params })` returns a Result. One failing step does not stop the others.
// -> [{ index, analytic, optional, status: 'done' | 'skipped' | 'failed', code, reasons, result }]
async function runPlan(plan, run, { mode, ctx = {} }) {
  if (typeof run !== 'function') throw new TypeError('run must be a function');
  const out = [];
  for (const p of plan) {
    const base = { index: p.index, analytic: p.analytic, optional: p.optional };
    if (p.status !== 'run') { out.push({ ...base, status: 'skipped', code: p.code, reasons: p.reasons, result: null }); continue; }
    try {
      const result = await run({ analyticId: p.analytic, mode, asOf: ctx.asOf === undefined ? null : ctx.asOf, params: p.params });
      if (!result || typeof result !== 'object' || !Array.isArray(result.sections)) throw Object.assign(new Error('The analytic returned no result sections.'), { status: 400 });
      out.push({ ...base, status: 'done', code: null, reasons: [], result });
    } catch (e) {
      const safe = e && Number.isInteger(e.status) && e.status >= 400 && e.status < 500 && typeof e.message === 'string' ? e.message.slice(0, 300) : 'The step failed; see the server log.';
      out.push({ ...base, status: 'failed', code: 'step-failed', reasons: [safe], result: null });
    }
  }
  return out;
}

// Plan and run in one call.
async function runTemplate(t, { mode, ctx = {}, readiness, run }, known = knownAnalytics()) {
  return runPlan(planSteps(t, { mode, ctx, readiness }, known), run, { mode, ctx });
}

// ---- E2b: assemble the Result ----
const BANNERS = { starter: 'Starter template: demo wording, not clinician reviewed.', user: 'User template: saved by a person, not reviewed by this app.', draft: 'Draft template: not reviewed.', reviewed: null };
const LIMIT = { notes: 200, evidence: 500 };

// Row IR8a: in the combined report the snapshot's problem and drug tables repeat the `problem-list` and `medication-history` steps. They are
// left out only when that other step ran and returned the table of the same id.
const REPEATS = { 'dm2-htn-cardiometabolic': [{ from: 'case-snapshot', id: 'problems', shownBy: 'problem-list', what: 'problem' }, { from: 'case-snapshot', id: 'drugs', shownBy: 'medication-history', what: 'drug' }] };
const repeatsIn = (t, done) => (REPEATS[t.key] || []).filter(r => done.some(s => s.analytic === r.shownBy && s.result.sections.some(x => x.id === r.id)) && done.some(s => s.analytic === r.from && s.result.sections.some(x => x.id === r.id)));

// steps = the output of runPlan. -> a Result (see plan section 7), checked with validateResult before it is returned.
function assembleResult(t, steps, { mode, ctx = {}, cases, runId } = {}, known = knownAnalytics()) {
  const v = validateTemplate(t, known); if (!v.ok) throw new TypeError('invalid template: ' + v.errors[0]);
  if (!MODES.includes(mode)) throw new TypeError(`mode must be one of ${MODES.join(', ')}`);
  if (!Array.isArray(cases) || cases.length === 0) throw new TypeError('cases must be a non-empty list of case ids');
  if (!Array.isArray(steps) || steps.length !== t.steps.length || steps.some((s, i) => !s || s.index !== i)) throw new TypeError('steps must be the runPlan output for this template, one per step in order');
  const done = steps.filter(s => s.status === 'done'), off = steps.filter(s => s.status !== 'done');
  const fill = { caseCount: String(cases.length), asOf: ctx.asOf || 'not set', mode: UP(mode), stepsRun: String(done.length), stepsSkipped: String(off.length) };
  const sections = [{ id: 'summary', title: t.title.slice(0, 200), kind: 'text', text: t.narrative.map(s => s.replace(/\{(\w+)\}/g, (_, k) => fill[k] ?? '')).join('\n') }];
  sections.push(...require('./case-summary').glanceSections(steps, { mode, cases, template: t.key }));   // IR7: diabetes / hypertension reports only
  const order = [...t.layout.map(l => l.step), ...steps.map(s => s.index)].filter((x, i, a) => a.indexOf(x) === i), heading = new Map(t.layout.filter(l => l.title).map(l => [l.step, l.title]));
  const repeats = repeatsIn(t, done);
  for (const i of order) {
    const s = steps[i]; if (s.status !== 'done') continue;
    for (const sec of s.result.sections) if (!repeats.some(r => r.from === s.analytic && r.id === sec.id)) sections.push({ ...sec, stepNotes: undefined, id: `s${i + 1}-${String(sec.id).slice(0, 55)}`, ...(typeof sec.pairedWith === 'string' ? { pairedWith: `s${i + 1}-${sec.pairedWith.slice(0, 55)}` } : {}), title: (heading.has(i) ? `${heading.get(i)}: ${sec.title}` : sec.title).slice(0, 200) });
  }
  const notes = [BANNERS[t.status], `Template "${t.title}" (${t.key}) ran in ${UP(mode)}: ${done.length} of ${steps.length} step(s) ran.`].filter(Boolean);
  if (repeats.length) notes.push(`The ${repeats.map(r => r.what).join(' and ')} table${repeats.length > 1 ? 's are' : ' is'} left out of the snapshot: the ${repeats.map(r => r.shownBy).join(' and ')} step${repeats.length > 1 ? 's show' : ' shows'} the same records.`);
  if (off.length) {
    sections.push({ id: 'steps-not-run', title: 'Steps that did not run', kind: 'table', cols: ['Step', 'Analytic', 'Required', 'Outcome', 'Reason'],
      rows: off.map(s => [s.index + 1, s.analytic, s.optional ? 'no' : 'yes', s.status === 'failed' ? 'failed' : 'skipped', s.reasons.join(' ').slice(0, 500)]) });
    const req = off.filter(s => !s.optional); if (req.length) notes.push(`${req.length} required step(s) did not run (${req.map(s => s.index + 1).join(', ')}), so this report is incomplete.`);
  }
  const evidence = [], seen = new Set(), eg = { sent: false, categories: [], bytes: 0, payloadHash: null };
  for (const s of done) {
    const from = notes.length;
    for (const n of s.result.notes || []) if (notes.length < LIMIT.notes) notes.push(`[${s.analytic}] ${n}`);
    // Row IR8b: the step's last section in the report says which notes are the step's, as [first, count] in `notes`; the notes themselves are not moved.
    const last = sections.map(x => x.id.startsWith(`s${s.index + 1}-`)).lastIndexOf(true);
    if (last >= 0 && notes.length > from) sections[last] = { ...sections[last], stepNotes: [from, notes.length - from] };
    for (const e of s.result.evidence || []) { const k = e.resource + '\u0000' + e.id; if (!seen.has(k) && evidence.length < LIMIT.evidence) { seen.add(k); evidence.push(e); } }
    const g = s.result.egress; if (g && g.sent) { eg.sent = true; eg.bytes += g.bytes; eg.categories = [...new Set([...eg.categories, ...g.categories])]; }
  }
  const result = { provider: 'templates', runId: runId || require('crypto').randomUUID(), mode, scope: { cases: cases.slice(), asOf: ctx.asOf || null }, sections, notes, evidence, egress: eg };
  const ok = require('./case-analytics').validateResult(result); if (!ok.ok) throw new Error('template result is not valid: ' + ok.errors.slice(0, 3).join('; '));
  return result;
}

// Plan, run and assemble in one call: -> the Result.
async function runTemplateResult(t, { mode, ctx = {}, readiness, run, cases, runId }, known = knownAnalytics()) {
  const steps = await runTemplate(t, { mode, ctx, readiness, run }, known);
  return assembleResult(t, steps, { mode, ctx, cases, runId }, known);
}

module.exports = { resolveParams, planSteps, runPlan, runTemplate, assembleResult, runTemplateResult };

module.exports.selftest = async () => {
  const assert = require('assert'), known = new Map([['problem-list', ['v1', 'v2', 'v4']], ['what-changed', ['v4']]]);
  const t = { key: 'x', title: 'X', status: 'starter', appliesWhen: { conditions: [], minData: [] }, layout: [], narrative: [],
    steps: [{ analytic: 'problem-list', params: {}, modes: ['v2', 'v4'], optional: false }, { analytic: 'what-changed', params: { since: '{window.sinceDate}' }, modes: ['v4'], optional: true }] };
  const rd = [{ id: 'problem-list', offered: true, ok: true }, { id: 'what-changed', offered: true, ok: true }];
  const calls = [], run = async r => { calls.push(r); return { sections: [] }; };
  const out = await runTemplate(t, { mode: 'v4', ctx: { asOf: '2026-01-01', window: { sinceDate: '2025-01-01' } }, readiness: rd, run }, known);
  assert.deepStrictEqual(out.map(s => s.status), ['done', 'done']); assert.deepStrictEqual(calls[1].params, { since: '2025-01-01' });
  const out2 = await runTemplate(t, { mode: 'v2', ctx: {}, readiness: rd, run }, known);
  assert.deepStrictEqual(out2.map(s => s.code), [null, 'step-not-set-for-mode']);
  const res = await runTemplateResult({ ...t, narrative: ['{stepsRun} of 2 ran for {caseCount} case(s) in {mode}.'] }, { mode: 'v2', ctx: {}, readiness: rd, run, cases: ['c1'] }, known);
  assert.strictEqual(res.sections[0].text, '1 of 2 ran for 1 case(s) in V2.'); assert.ok(res.sections.some(x => x.id === 'steps-not-run'));
  assert.ok(require('./case-analytics').validateResult(res).ok);
  console.log('template-runner selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
