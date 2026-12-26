'use strict';
// Run everything that fits (tracker row L15). One call runs every catalog analytic that is ready for the WHOLE basket in the chosen mode, one after
// another through the same engine (read-only, case-scoped), and puts them into ONE Result for the Output tab. Nothing is faked: an analytic that is not
// offered in the mode, not ready for every case, or that fails is listed in a table with the reason, and never run on part of the basket.
//
//   POST /api/case-run-all  body { cases: [case key, ...], mode?: 'v1'|'v2'|'v4' (default v2), context?: { asOf } }  -> { success, result }
// The Result: provider 'run-all'; a text summary first; then each ran analytic's sections (id a<N>-<id>, title "<analytic>: <section>", pairedWith kept
// consistent); then the table "Analytics that did not run". Notes are the analytics' own notes, prefixed [analytic id]. No data leaves the server.
// Audit: case.run_all (rule in security.js; number of cases and mode only). Permission: like the other case run routes.
// Self-test:  node case-run-all.js --selftest

const { EngineError, MODES, NOT_READY, parseMode, validateResult } = require('./case-analytics');
const { parseBasketInput, parseContext } = require('./cases');
const { basketReadiness } = require('./template-routes');

const RUN_MODES = ['v1', 'v2', 'v4'], UP = m => String(m).toUpperCase(), LIMIT = { notes: 200, evidence: 500 };

// steps: [{ id, title, status: 'done'|'skipped'|'failed', reasons: [text], result? }] in catalog order -> Result
function assemble(steps, { mode, asOf = null, cases, runId } = {}) {
  if (!RUN_MODES.includes(mode)) throw new TypeError('mode must be V1, V2 or V4');
  if (!Array.isArray(cases) || !cases.length) throw new TypeError('cases must be a non-empty list');
  const done = steps.filter(s => s.status === 'done'), off = steps.filter(s => s.status !== 'done');
  const sections = [{ id: 'run-all-summary', title: 'Run everything that fits', kind: 'text',
    text: `${done.length} of ${steps.length} analytics ran in ${UP(mode)} for ${cases.length} case(s)${asOf ? `, as of ${asOf}` : ''}. ` + (off.length ? `${off.length} did not run: see "Analytics that did not run" below. ` : '') + 'Each section below is named after the analytic that made it. Sections start collapsed in Output.' }];
  const notes = [`Run everything that fits (${UP(mode)}): every analytic that is ready for every case was run once with its default settings; the others are listed with the reason.`];
  done.forEach((s, i) => {
    const pre = `a${i + 1}-`;
    for (const sec of s.result.sections) sections.push({ ...sec, stepNotes: undefined, id: pre + String(sec.id).slice(0, 55), ...(typeof sec.pairedWith === 'string' ? { pairedWith: pre + sec.pairedWith.slice(0, 55) } : {}), title: `${s.title}: ${sec.title}`.slice(0, 200) });
    for (const n of s.result.notes || []) if (notes.length < LIMIT.notes) notes.push(`[${s.id}] ${n}`);
  });
  if (off.length) sections.push({ id: 'run-all-not-run', title: 'Analytics that did not run', kind: 'table', cols: ['Analytic', 'Outcome', 'Reason'],
    rows: off.map(s => [s.title, s.status === 'failed' ? 'failed' : 'skipped', s.reasons.join(' ').slice(0, 500)]) });
  const evidence = [], seen = new Set(), eg = { sent: false, categories: [], bytes: 0, payloadHash: null };
  for (const s of done) {
    for (const e of s.result.evidence || []) { const k = e.resource + '\u0000' + e.id; if (!seen.has(k) && evidence.length < LIMIT.evidence) { seen.add(k); evidence.push(e); } }
    const g = s.result.egress; if (g && g.sent) { eg.sent = true; eg.bytes += g.bytes; eg.categories = [...new Set([...eg.categories, ...g.categories])]; }
  }
  const result = { provider: 'run-all', runId: runId || require('crypto').randomUUID(), mode, scope: { cases: cases.slice(), asOf }, sections, notes, evidence, egress: eg };
  const ok = validateResult(result); if (!ok.ok) throw new Error('run-all result is not valid: ' + ok.errors.slice(0, 3).join('; '));
  return result;
}

// readiness: the list for the mode (basketReadiness); run: async analyticId -> Result. -> steps (never throws for one analytic)
async function runAll(readiness, run, mode) {
  const steps = [];
  for (const a of readiness) {
    if (!a.offered) { steps.push({ id: a.id, title: a.title, status: 'skipped', reasons: a.reasons || [`Not offered in ${UP(mode)}.`] }); continue; }
    if (!a.ok) { steps.push({ id: a.id, title: a.title, status: 'skipped', reasons: a.reasons || ['Not ready for every case.'] }); continue; }
    try { steps.push({ id: a.id, title: a.title, status: 'done', reasons: [], result: await run(a.id) }); }
    catch (e) { steps.push({ id: a.id, title: a.title, status: 'failed', reasons: [e && e.status < 500 && e.message ? e.message : 'The analytic failed.'], error: e }); }
  }
  return steps;
}

function register(app, { engine } = {}) {
  const eng = () => engine || app.locals.caseAnalytics;
  const logErr = (what, e) => { const l = app.locals.logger || console; if (l.error) l.error(what, e && e.message); };
  const bad = (res, m, code = 'BAD_REQUEST') => res.status(400).json({ success: false, error: m, code });
  app.post('/api/case-run-all', async (req, res) => {
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return bad(res, 'Send a JSON object.');
    if (!Array.isArray(b.cases)) return bad(res, 'cases must be a list of case keys.');
    const basket = parseBasketInput({ keys: b.cases }); if (basket.error) return bad(res, basket.error);
    let ctx = {};
    if (b.context !== undefined && b.context !== null) { const c = parseContext(b.context); if (c.error) return bad(res, c.error); ctx = c.context; }
    const m = parseMode(b.mode !== undefined ? b.mode : ctx.mode || 'v2');
    if (m.error || !RUN_MODES.includes(m.mode) || NOT_READY.has(m.mode)) return bad(res, m.error || 'That mode is not available here: use V1, V2 or V4.', 'BAD_MODE');
    if (b.match !== undefined && b.match !== 'exact' && b.match !== 'subtypes') return bad(res, 'match must be exact or subtypes.');
    try {
      const { scope, patientIds } = basket, e = eng();
      const readiness = await basketReadiness({ db: app.locals.readonly.pool, scope, patientIds, analytics: e.list(), mode: m.mode });
      const steps = await runAll(readiness, id => e.run({ analyticId: id, scope, patientIds, mode: m.mode, asOf: ctx.asOf || null, match: b.match, requireCases: true }), m.mode);
      for (const s of steps) if (s.status === 'failed' && !(s.error && s.error.status < 500)) logErr(`run-all analytic ${s.id} failed:`, s.error);
      const result = assemble(steps, { mode: m.mode, asOf: ctx.asOf || null, cases: patientIds });
      res.json({ success: true, result: await require('./term-names').addTermNames(require('./case-match').mergeCodesUsed(result), { db: app.locals.readonly && app.locals.readonly.pool, scope: scope, patientIds: patientIds, logger: app.locals.logger }) });
    } catch (err) {
      if (err instanceof EngineError) return res.status(err.status).json({ success: false, error: err.message, code: err.code });
      logErr('run-all failed:', err); res.status(500).json({ success: false, error: 'The run failed.', code: 'INTERNAL' });
    }
  });
}

module.exports = { RUN_MODES, assemble, runAll, register };

module.exports.selftest = async () => {
  const assert = require('assert');
  const rd = [{ id: 'a', title: 'A', offered: true, ok: true }, { id: 'b', title: 'B', offered: true, ok: false, reasons: ['1 of 2 case(s) have no dates.'] }, { id: 'c', title: 'C', offered: false, reasons: ['C is not offered in V2.'] }, { id: 'd', title: 'D', offered: true, ok: true }];
  const R = (id) => ({ provider: 'case-analytics', runId: 'r', mode: 'v2', scope: { cases: ['p1'], asOf: null }, sections: [{ id: 't', title: 'T', kind: 'table', cols: ['Case'], rows: [['p1']] }, { id: 'ch', title: 'Ch', kind: 'series', pairedWith: 't' }], notes: ['n-' + id], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
  const steps = await runAll(rd, async id => { if (id === 'd') throw new Error('boom'); return R(id); }, 'v2');
  assert.deepStrictEqual(steps.map(s => s.status), ['done', 'skipped', 'skipped', 'failed']);
  const r = assemble(steps, { mode: 'v2', cases: ['p1'] });
  assert.deepStrictEqual(r.sections.map(s => s.id), ['run-all-summary', 'a1-t', 'a1-ch', 'run-all-not-run']);
  assert.strictEqual(r.sections[2].pairedWith, 'a1-t'); assert.strictEqual(r.sections[1].title, 'A: T'); assert.ok(r.notes.includes('[a] n-a'));
  assert.strictEqual(r.sections[3].rows.length, 3); assert.ok(r.sections[0].text.startsWith('1 of 4 analytics ran'));
  console.log('case-run-all selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
