'use strict';
// Template routes (tracker rows E4a1, E4a2a, E4a3): load the template files, build the suggestion facts for cases, and the list, suggest
// and run routes. Mounted in server.js; audit rules are in security.js.
// Plan section 7.1. Nothing leaves the server. Facts come only from analytics run through the case engine (read-only, case-scoped):
//   conditions  demo dictionary names of coded problems (problem-list: V2, or V4 when an as-of date is set), plus chronic conditions
//               named in problem text without a negation word (comorbidity-burden V1). V1 reads no dates, so the as-of date cannot cut those.
//   data        record counts per kind from data-quality V4. With an as-of date, records dated after it are not counted; undated ones are.
//
// Saved templates (row E4b4): with a `pool`, list, suggest and run also read the caller's own saved templates (case_templates, origin user).
// They are addressed as `user:<key>` (list field `userTemplates`; suggestions and run), so they never shadow a starter. Status is forced to `user`.
// Self-test:  node template-routes.js --selftest

const fs = require('fs'), path = require('path');
const { validateTemplate, knownAnalytics, suggestTemplates, FACT_LIMITS } = require('./templates');
const { EngineError, MODES, NOT_READY, parseMode } = require('./case-analytics');
const { parseBasketInput, parseContext, buildReadiness } = require('./cases');
const { runTemplateResult } = require('./template-runner');
const CS = require('./case-scope'), EX = require('./explorer');

const DIR = path.join(__dirname, 'templates');
const FILE_STATUSES = ['starter', 'reviewed'], MAX_BYTES = 20000;

// -> { templates (sorted by key), errors: [{ file, error }] }. A bad file is reported and left out; it never stops the others.
function loadTemplates(dir = DIR, known = knownAnalytics()) {
  const templates = [], errors = [];
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    const bad = error => errors.push({ file, error });
    let t;
    try {
      const full = path.join(dir, file);
      if (fs.statSync(full).size > MAX_BYTES) { bad(`larger than ${MAX_BYTES} bytes`); continue; }
      t = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch { bad('cannot be read as JSON'); continue; }
    const v = validateTemplate(t, known);
    if (!v.ok) bad(v.errors[0]);
    else if (t.key + '.json' !== file) bad('key does not match the file name');
    else if (!FILE_STATUSES.includes(t.status)) bad(`a template file must be ${FILE_STATUSES.join(' or ')}`);
    else templates.push(t);
  }
  // S3.10c2a: pathways installed from the Marketplace and switched ON are used too (default folder only). The same checks as a file here; an installed
  // pathway with a built-in key replaces that built-in only while it is on (off or removed: the built-in is back). A bad one is reported and left out.
  if (dir === DIR) {
    const a = activeInstalled();
    // S13.06c2: a built-in that was seeded as an installed item comes from its installed copy, or not at all when removed or off.
    const seeded = new Set(a.seeded || []);
    for (let i = templates.length - 1; i >= 0; i--) if (seeded.has(`pathway|${templates[i].key}`)) templates.splice(i, 1);
    for (const pr of a.problems) errors.push({ file: `marketplace:${pr.id}`, error: pr.error });
    for (const p of a.pathways) {
      // A published analytic is turned into its pathway here, not in market-active.js: the catalog itself reads market-active.
      const t = p && p.format === 'vcei-analytic/1' ? require('./market-install').analyticTemplate(p, known) : p;
      const bad = error => errors.push({ file: `marketplace:${t && t.key}`, error });
      const v = validateTemplate(t, known);
      if (!v.ok) bad(v.errors[0]);
      else if (JSON.stringify(t).length > MAX_BYTES) bad(`larger than ${MAX_BYTES} bytes`);
      else if (!FILE_STATUSES.includes(t.status)) bad(`an installed pathway must be ${FILE_STATUSES.join(' or ')}`);
      else { const i = templates.findIndex(x => x.key === t.key); if (i >= 0) templates.splice(i, 1, t); else templates.push(t); }
    }
  }
  const shown = dir === DIR ? withoutHidden(templates, errors, t => `pathway:${t.key}`) : templates;
  return { templates: shown.sort((a, b) => (a.key < b.key ? -1 : 1)), errors };
}
// S13.06c3: a pathway that names an analytic of a removed disease is left out and said.
function withoutHidden(templates, errors, name) {
  let isHidden; try { ({ isHidden } = require('./disease-profile').usable()); } catch (e) { return templates; }
  return templates.filter(t => {
    const step = t.steps.find(s => isHidden(s.analytic));
    if (step) errors.push({ file: name(t), error: `left out: ${step.analytic} is not available while its disease is not installed and on` });
    return !step;
  });
}
// S3.10c2b: installed profiles left out are said in the same list (only the Marketplace ones; built-in profile files throw when the app loads).
const profileErrors = () => { try { return require('./disease-profile').loadProfilesChecked().errors; } catch (e) { return [{ file: 'profiles', error: 'could not be read' }]; } };
let activeInstalled = () => ({ pathways: [], problems: [] });
function setActive(fn) { activeInstalled = fn; }   // server.js: what the Marketplace installs make available (market-active.js)

// Rows of one table section as objects keyed by column title. A missing section or column is an error, never read as "no data".
function table(result, id, cols) {
  const s = result && Array.isArray(result.sections) ? result.sections.find(x => x.id === id) : undefined;
  if (!s || !Array.isArray(s.cols) || !Array.isArray(s.rows)) throw new Error(`case facts: section "${id}" is missing`);
  const at = cols.map(c => { const i = s.cols.indexOf(c); if (i < 0) throw new Error(`case facts: column "${c}" is missing in "${id}"`); return i; });
  return s.rows.map(r => Object.fromEntries(cols.map((c, i) => [c, r[at[i]]])));
}

const KIND_OF = { Problems: 'problems', Medications: 'drugs', Allergies: 'allergies', Observations: 'labs', Encounters: 'encounters', Procedures: 'procedures' };
const NAME = 'Name (demo dictionary)', COND = 'Condition (demo dictionary)', AFTER = 'After as-of date';

// -> { cases: [{ case, facts: { conditions, data }, notes }] } in the order of patientIds. `engine` is the case engine (case-analytics.js).
async function caseFacts({ engine, scope, patientIds, asOf = null }) {
  if (!engine || typeof engine.run !== 'function') throw new TypeError('engine with run() is required');
  if (!Array.isArray(patientIds) || patientIds.length === 0) throw new TypeError('patientIds must be a non-empty list');
  const run = (analyticId, mode) => engine.run({ analyticId, scope, patientIds, mode, asOf, params: {}, requireCases: true });
  const coded = table(await run('problem-list', asOf ? 'v4' : 'v2'), asOf ? 'chronology' : 'problems', ['Case', NAME]);
  const named = table(await run('comorbidity-burden', 'v1'), 'conditions', ['Case', COND]);
  const counts = table(await run('data-quality', 'v4'), 'domains', ['Case', 'Record type', 'Records', 'Dated', AFTER]);
  return { cases: patientIds.map(id => {
    const notes = [];
    const all = [...new Set([...coded.filter(r => r.Case === id).map(r => r[NAME]), ...named.filter(r => r.Case === id).map(r => r[COND])]
      .filter(x => typeof x === 'string' && x.trim()).map(x => x.slice(0, FACT_LIMITS.text)))].sort();
    if (all.length > FACT_LIMITS.conditions) notes.push(`Only the first ${FACT_LIMITS.conditions} condition names are used.`);
    const data = { problems: 0, drugs: 0, allergies: 0, labs: 0, encounters: 0, procedures: 0, dates: 0 };
    for (const r of counts.filter(x => x.Case === id)) {
      const after = asOf ? r[AFTER] || 0 : 0, kind = KIND_OF[r['Record type']];
      if (kind) data[kind] += Math.max(r.Records - after, 0);
      data.dates += Math.max(r.Dated - after, 0);
    }
    if (asOf) notes.push(`Condition names read from text are not cut at the as-of date (${asOf}), because text carries no record date.`);
    return { case: id, facts: { conditions: all.slice(0, FACT_LIMITS.conditions), data }, notes };
  }) };
}

// ---- Readiness for a basket (E4a3) ----
// The same data-fit rule as GET /api/cases/:id/readiness (cases.js), for cases that need not be a saved set. Reads only richness flags.
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";

async function basketReadiness({ db, scope, patientIds, analytics, mode }) {
  const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && /^[a-z0-9_]{1,30}$/.test(x));
  const suffixes = CS.scopeSuffixes(scope, names);
  if (!suffixes.length) throw new EngineError(404, 'SCOPE_NOT_FOUND', 'That batch or group does not exist.');
  const q = EX.buildListSql(suffixes, { ids: patientIds, q: null, concept: null, gender: null, ageMin: null, ageMax: null, hasDates: null, hasCodes: null, sort: 'id', limit: 1000, offset: 0 });
  const fit = new Map();                                        // a patient in several batches of a group fits a mode if any copy does
  for (const p of EX.shapeRows((await db.query(q.sql, q.params)).rows, scope)) { const f = fit.get(p.patientId) || { v1: false, v2: false, v4: false }; for (const m of Object.keys(f)) f[m] = f[m] || p.modeFit[m]; fit.set(p.patientId, f); }
  const missing = patientIds.filter(id => !fit.has(id));
  if (missing.length) throw new EngineError(404, 'CASES_NOT_FOUND', `${missing.length} case(s) not found in ${scope}: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}.`);
  return buildReadiness(analytics, [mode], patientIds.map(id => ({ key: CS.caseKey(scope, id), found: true, ...fit.get(id) })))[mode];
}

// ---- Routes (E4a2a, E4a3) ----
//   GET  /api/templates           { success, templates: [template], errors: [{ file, error }] }
//   POST /api/templates/suggest   { cases: ["batch:x/p1", ...], context?: { asOf, ... } }
//        -> { success, asOf, cases: [{ case, data, suggestions, notSuggested, notes }], errors }
//   POST /api/templates/run       { id: template key, cases: [...], mode?, context?: { asOf, mode, indexEvent, window, ... } }  ->  { success, result }
//        Optional `steps` (positions counting from 0) runs only those components of the template, in its own layout order.
//        The mode comes from the body, else from context.mode, else V2. Steps that cannot run are listed in the result, never faked.
// `cases` is a basket of case keys (same rules as the case analytics run route). Suggestions are per case. Nothing leaves the server.
// The caller's saved templates (row E4b4), from case_templates through the main pool, owner-only. Each body is checked again with its status
// FORCED from the row (`user`; an AI draft is `draft` until the row says who reviewed it and when), so a row edited by hand cannot pose as a starter or reviewed template. A bad row is reported and left out.
const { statusOf } = require('./user-templates');
const USER_PREFIX = 'user:';
async function loadUserTemplates(pool, ownerId, known = knownAnalytics()) {
  const templates = [], errors = [], seen = new Set();
  const r = await pool.query("SELECT body, status, origin, reviewed_by, reviewed_at FROM case_templates WHERE origin IN ('user', 'ai') AND owner_id IS NOT DISTINCT FROM $1 ORDER BY id", [ownerId]);
  for (const row of r.rows) {
    const t = row && row.body && typeof row.body === 'object' && !Array.isArray(row.body) ? { ...row.body, status: statusOf(row) } : null, name = t && typeof t.key === 'string' ? t.key.slice(0, 40) : '(no key)';
    const v = t ? validateTemplate(t, known) : { ok: false, errors: ['not a template'] };
    if (!v.ok) errors.push({ file: 'saved template ' + name, error: v.errors[0] });
    else if (seen.has(t.key)) errors.push({ file: 'saved template ' + name, error: 'another saved template has the same key' });
    else { seen.add(t.key); templates.push(t); }
  }
  return { templates: withoutHidden(templates, errors, t => 'saved template ' + t.key), errors };
}
const prefixed = list => list.map(x => ({ ...x, key: USER_PREFIX + x.key }));

function register(app, { engine, dir = DIR, pool } = {}) {
  const eng = () => engine || app.locals.caseAnalytics;
  const owner = req => (req.user && Number.isInteger(req.user.id) ? req.user.id : null);
  // Saved templates never stop the starters: when they cannot be read the starters still work and the error is listed.
  const userOf = async req => {
    if (!pool) return { templates: [], errors: [] };
    try { return await loadUserTemplates(pool, owner(req)); }
    catch (e) { logErr('saved templates could not be read:', e); return { templates: [], errors: [{ file: 'saved templates', error: 'could not be read' }] }; }
  };
  const logErr = (what, e) => { const l = app.locals.logger || console; if (l.error) l.error(what, e && e.message); };
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
  const fail = (res, what, e) => {
    if (e instanceof EngineError) return res.status(e.status).json({ success: false, error: e.message, code: e.code });
    logErr(what, e);
    res.status(500).json({ success: false, error: 'The templates request failed.', code: 'INTERNAL' });
  };

  app.get('/api/templates', async (req, res) => {
    try {
      const base = loadTemplates(dir), mine = await userOf(req);
      res.json({ success: true, templates: base.templates, errors: [...base.errors, ...profileErrors(), ...mine.errors], userTemplates: mine.templates.map(t => ({ key: USER_PREFIX + t.key, title: t.title, status: t.status, steps: t.steps, layout: t.layout })) });
    } catch (e) { fail(res, 'template list failed:', e); }
  });

  app.post('/api/templates/suggest', async (req, res) => {
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return bad(res, 'Send a JSON object.');
    if (!Array.isArray(b.cases)) return bad(res, 'cases must be a list of case keys.');
    const basket = parseBasketInput({ keys: b.cases }); if (basket.error) return bad(res, basket.error);
    let ctx = {};
    if (b.context !== undefined && b.context !== null) { const c = parseContext(b.context); if (c.error) return bad(res, c.error); ctx = c.context; }
    try {
      const asOf = ctx.asOf || null, { templates, errors } = loadTemplates(dir), mine = await userOf(req);
      const facts = await caseFacts({ engine: eng(), scope: basket.scope, patientIds: basket.patientIds, asOf });
      const both = c => { const a = suggestTemplates(templates, c.facts), u = mine.templates.length ? suggestTemplates(mine.templates, c.facts) : { suggestions: [], notSuggested: [] };
        return { suggestions: [...a.suggestions, ...prefixed(u.suggestions)], notSuggested: [...a.notSuggested, ...prefixed(u.notSuggested)] }; };
      res.json({ success: true, asOf, errors: [...errors, ...mine.errors], cases: facts.cases.map(c => ({ case: c.case, data: c.facts.data, ...both(c), notes: c.notes })) });
    } catch (e) { fail(res, 'template suggestion failed:', e); }
  });

  app.post('/api/templates/run', async (req, res) => {
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b)) return bad(res, 'Send a JSON object.');
    if (typeof b.id !== 'string' || !b.id) return bad(res, 'id (the template key) is required.');
    if (!Array.isArray(b.cases)) return bad(res, 'cases must be a list of case keys.');
    const basket = parseBasketInput({ keys: b.cases }); if (basket.error) return bad(res, basket.error);
    let ctx = {};
    if (b.context !== undefined && b.context !== null) { const c = parseContext(b.context); if (c.error) return bad(res, c.error); ctx = c.context; }
    const m = parseMode(b.mode !== undefined ? b.mode : ctx.mode);
    if (m.error || !MODES.includes(m.mode) || NOT_READY.has(m.mode)) return res.status(400).json({ success: false, error: m.error || 'That mode is not available.', code: 'BAD_MODE' });
    if (b.match !== undefined && b.match !== 'exact' && b.match !== 'subtypes') return bad(res, 'match must be exact or subtypes.');
    try {
      const isMine = b.id.startsWith(USER_PREFIX);   // a saved template is addressed as user:<key>, so it can never replace or shadow a starter
      const template = isMine ? (await userOf(req)).templates.find(t => USER_PREFIX + t.key === b.id) : loadTemplates(dir).templates.find(t => t.key === b.id);
      if (!template) return res.status(404).json({ success: false, error: 'Unknown template.', code: 'UNKNOWN_TEMPLATE' });
      if (template.status === 'draft') return res.status(409).json({ success: false, error: 'This template is an AI draft. It cannot run until a person reviews it.', code: 'DRAFT_TEMPLATE' });
      const total = template.steps.length;
      let chosen = template, picked = null;
      if (b.steps !== undefined) {
        if (!Array.isArray(b.steps) || !b.steps.length || new Set(b.steps).size !== b.steps.length || !b.steps.every(i => Number.isInteger(i) && i >= 0 && i < total)) return bad(res, `steps must be a list of distinct step positions from 0 to ${total - 1}.`);
        if (b.steps.length < total) {
          picked = [...b.steps].sort((x, y) => x - y);
          chosen = { ...template, steps: picked.map(i => template.steps[i]), layout: template.layout.filter(l => picked.includes(l.step)).map(l => ({ ...l, step: picked.indexOf(l.step) })) };
        }
      }
      const { scope, patientIds } = basket, e = eng();
      const readiness = await basketReadiness({ db: app.locals.readonly.pool, scope, patientIds, analytics: e.list(), mode: m.mode });
      const run = async step => {
        try { return await e.run({ ...step, scope, patientIds, match: b.match, requireCases: true }); }
        catch (err) { if (!(err && err.status < 500)) logErr(`template step ${step.analyticId} failed:`, err); throw err; }
      };
      const result = await runTemplateResult(chosen, { mode: m.mode, ctx: { asOf: ctx.asOf || null, indexEvent: ctx.indexEvent, window: ctx.window }, readiness, run, cases: patientIds });
      // Said in the first heading, so a partial report is not read as the whole template.
      if (picked) result.sections[0].title = `${result.sections[0].title.slice(0, 150)} (selected components: ${picked.length} of ${total})`;
      res.json({ success: true, result: await require('./term-names').addTermNames(require('./case-match').mergeCodesUsed(result), { db: app.locals.readonly && app.locals.readonly.pool, scope: scope, patientIds: patientIds, logger: app.locals.logger }) });
    } catch (e) { fail(res, 'template run failed:', e); }
  });
}

module.exports = { setActive, loadTemplates, loadUserTemplates, USER_PREFIX, caseFacts, basketReadiness, register };

module.exports.selftest = async () => {
  const assert = require('assert');
  const { templates, errors } = loadTemplates();
  assert.deepStrictEqual(errors, []); assert.ok(templates.some(t => t.key === 'generic'));
  const sec = (id, cols, rows) => ({ sections: [{ id, cols, rows }] });
  const engine = { run: async r => r.analyticId === 'problem-list' ? sec('problems', ['Case', NAME], [['p1', 'Hypertensive disorder']])
    : r.analyticId === 'comorbidity-burden' ? sec('conditions', ['Case', COND], [])
      : sec('domains', ['Case', 'Record type', 'Records', 'Dated', AFTER], [['p1', 'Problems', 2, 1, 0]]) };
  const [c] = (await caseFacts({ engine, scope: 'batch:x', patientIds: ['p1'] })).cases;
  assert.deepStrictEqual(c.facts.conditions, ['Hypertensive disorder']); assert.strictEqual(c.facts.data.problems, 2);
  console.log('template-routes selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
