'use strict';
// Template runner, part 1 (tracker row E2a): turn a validated template into a plan for ONE mode, then run the plan's steps one by one.
// Plan section 7.1. This file never touches the database: the caller passes in `readiness` (the entries for the chosen mode from
// the case readiness endpoint) and `run` (a function that runs one analytic for the chosen cases, normally a thin wrapper around the
// case engine with the scope and patient ids already bound). A step that cannot run is SKIPPED and says why; nothing is faked.
// Part 2 (E2b) turns the steps into a Result with the skipped list and the fixed narrative.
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
    return { ...base, status: 'run', code: null, reasons: [], params: r.params };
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

module.exports = { resolveParams, planSteps, runPlan, runTemplate };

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
  console.log('template-runner selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
