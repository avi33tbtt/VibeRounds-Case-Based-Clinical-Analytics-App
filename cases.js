'use strict';
// Saved case sets API (tracker row C4a): a case set is a saved basket (1 to 20 patients of ONE batch or group) plus an optional context.
//   GET    /api/cases        the signed-in user's case sets (name, scope, patient count; no patient ids)
//   POST   /api/cases        { name, keys: ["batch:x/p1", ...] | scope + patientIds, context? }  -> 201
//   GET    /api/cases/:id    one case set with its keys, context and `orphans` (ids no longer present in the scope)
//   PUT    /api/cases/:id    any of name, keys (or scope + patientIds), context (null clears it); the rest stays
//   DELETE /api/cases/:id
//   GET    /api/cases/:id/readiness   (row C5b) per mode and catalog analytic: can it run on every case, and why not. Reads only richness flags.
// Owner-scoped: every query carries the caller's user id, and another user's id answers 404 (never 403, so existence does not leak).
// The basket is validated by case-scope.js (same rules the Explorer shows), and every patient id must exist in the scope now.
// case_sets is NOT readable by the read-only role (it holds patient ids), so it is read and written through the main pool; only the
// "does this patient exist" lookups go through the read-only pool. All values are bound parameters; the only text built into SQL is
// table names from batch suffixes that exist AND pass the suffix rule. Audit records come from the rules in security.js.
// Self-test:  node cases.js --selftest

const C = require('./case-scope');
const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const MAX_NAME = 255, MAX_CTX_BYTES = 8192, MAX_SETS = 200, MODES = ['v1', 'v2', 'v3', 'v4', 'v5'];
const CTX_KEYS = ['reason', 'focusConcepts', 'indexEvent', 'window', 'asOf', 'mode', 'demoThresholds', 'bpGoal', 'hba1cTarget'];
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const parseId = v => (typeof v === 'string' && /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null);

function parseName(v) {
  if (typeof v !== 'string') return { error: 'name is required.' };
  const name = v.trim();
  if (!name) return { error: 'name is required.' };
  if (name.length > MAX_NAME) return { error: `name can be at most ${MAX_NAME} characters.` };
  return { name };
}

// Context: reason, focusConcepts, indexEvent, window, asOf, mode (plan section 6). Unknown keys are refused, so nothing else gets stored.
function parseContext(v) {
  if (v === null) return { context: null };
  if (!isObj(v)) return { error: 'context must be an object or null.' };
  const bad = Object.keys(v).filter(k => !CTX_KEYS.includes(k)); if (bad.length) return { error: `context has unknown field(s): ${bad.slice(0, 3).join(', ')}.` };
  const out = {}, str = (k, max) => { if (v[k] === undefined) return null; if (v[k] === null) { out[k] = null; return null; } if (typeof v[k] !== 'string' || v[k].length > max) return `context.${k} must be text of at most ${max} characters.`; out[k] = v[k].trim(); return null; };
  let e = str('reason', 1000) || str('indexEvent', 200); if (e) return { error: e };
  if (v.focusConcepts !== undefined) {
    const f = v.focusConcepts; if (!Array.isArray(f) || f.length > 20 || f.some(x => typeof x !== 'string' || !x.trim() || x.length > 64)) return { error: 'context.focusConcepts must be a list of up to 20 texts of at most 64 characters.' };
    out.focusConcepts = f.map(x => x.trim());
  }
  if (v.window !== undefined) {
    const w = v.window; if (!isObj(w) || Object.keys(w).length > 10 || Object.values(w).some(x => !(typeof x === 'string' && x.length <= 40) && !(typeof x === 'number' && Number.isFinite(x)))) return { error: 'context.window must be a small object of numbers or short texts.' };
    out.window = w;
  }
  if (v.asOf !== undefined) {
    if (v.asOf === null) out.asOf = null;
    else if (typeof v.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.asOf) && new Date(v.asOf + 'T00:00:00Z').toISOString().slice(0, 10) === v.asOf) out.asOf = v.asOf;
    else return { error: 'context.asOf must be a date like 2026-01-31, or null.' };
  }
  // Row IR10a: the demo thresholds setting (off unless exactly true) and the blood pressure goal setting. Stored with the case context; templates pass them to every step.
  if (v.demoThresholds !== undefined) { if (typeof v.demoThresholds !== 'boolean') return { error: 'context.demoThresholds must be true or false.' }; out.demoThresholds = v.demoThresholds; }
  if (v.bpGoal !== undefined) { if (v.bpGoal === null) out.bpGoal = null; else if (typeof v.bpGoal === 'string' && /^[A-Za-z0-9_/-]{1,20}$/.test(v.bpGoal)) out.bpGoal = v.bpGoal; else return { error: 'context.bpGoal must be a short name such as the goal list offers, or null.' }; }
  // Row IR10b: an individual HbA1c target (%) typed by the person. No default; 4 to 15 only guards against typing slips.
  if (v.hba1cTarget !== undefined) { const t = v.hba1cTarget; if (t !== null && !(typeof t === 'number' && t >= 4 && t <= 15)) return { error: 'context.hba1cTarget must be a number from 4 to 15, or null.' }; out.hba1cTarget = t; }
  if (v.mode !== undefined) { if (!MODES.includes(v.mode)) return { error: `context.mode must be one of ${MODES.join(', ')}.` }; out.mode = v.mode; }
  if (Buffer.byteLength(JSON.stringify(out)) > MAX_CTX_BYTES) return { error: 'context is too large.' };
  return { context: out };
}

// Basket from the body: `keys` (what the Explorer holds) or scope + patientIds (the stored shape). Never throws.
function parseBasketInput(body) {
  let r;
  if (Array.isArray(body.keys)) r = C.validateBasket(body.keys);
  else if (typeof body.scope === 'string' && Array.isArray(body.patientIds)) r = C.basketFromSet(body.scope, body.patientIds);
  else return { error: 'Give keys (a list of case keys), or scope together with patientIds.' };
  if (!r.ok) return { error: r.errors.join(' ') };
  return { scope: r.scope, patientIds: r.patientIds };
}

const shapeSummary = r => ({ id: r.id, name: r.name, scope: r.batch_scope, patientCount: (r.patient_ids || []).length, createdAt: r.created_at && new Date(r.created_at).toISOString(), updatedAt: r.updated_at && new Date(r.updated_at).toISOString() });
const shapeFull = (r, orphans) => ({ ...shapeSummary(r), keys: (r.patient_ids || []).map(id => C.caseKey(r.batch_scope, id)), patientIds: r.patient_ids, context: r.context || null, orphans });

// ---- Readiness (row C5b) ----
// buildReadiness(analytics, modes, cases) -> { <mode>: [{ id, title, offered, ok, ready, total, missing: [case keys], reasons: [text] }] }
//   analytics: [{ id, title, modes }] from the engine catalog; cases: [{ key, found, v1, v2, v4 }] (does the data fit each mode).
//   An analytic is ok in a mode when the mode is offered AND every case that still exists fits it. Cases gone from the data (orphans) are not counted.
const UP = m => m.toUpperCase();
// V3 and V5 (G3a4): enrichment can only code records the data already holds, so V3 fits a case with coded records or narrative text, and V5 a case that already has dated coded records (enriched codes are not counted before they are approved).
const WHY = { v1: () => 'no narrative text', v2: () => 'no coded records', v3: () => 'neither coded records nor narrative text', v4: c => (c.v2 ? 'codes but no dates' : 'no coded records'), v5: c => (c.v2 ? 'codes but no dates' : 'no coded records') };
const KNOWN_MODES = ['v1', 'v2', 'v3', 'v4', 'v5'];   // a mode outside these is never offered, whatever an analytic lists
function buildReadiness(analytics, modes, cases) {
  const live = cases.filter(c => c.found), total = live.length, out = {};
  for (const m of modes) out[m] = analytics.map(a => {
    const base = { id: a.id, title: a.title, offered: KNOWN_MODES.includes(m) && a.modes.includes(m) };
    if (!base.offered) return { ...base, ok: false, ready: 0, total, missing: [], reasons: [`${a.title} is not offered in ${UP(m)}; it offers ${a.modes.filter(x => KNOWN_MODES.includes(x)).map(UP).join(', ') || 'no mode yet'}.`] };
    if (total === 0) return { ...base, ok: false, ready: 0, total, missing: [], reasons: ['No case in this set exists in the data now.'] };
    const gone = live.filter(c => !c[m]), why = new Map();
    for (const c of gone) { const w = (WHY[m] || (() => 'not enough data'))(c); why.set(w, (why.get(w) || 0) + 1); }
    return { ...base, ok: gone.length === 0, ready: total - gone.length, total, missing: gone.map(c => c.key), reasons: [...why].map(([w, n]) => `${n} of ${total} case(s) have ${w}, so ${UP(m)} cannot run for them.`) };
  });
  return out;
}

// Data fit per patient id (also used by case-multi.js, row H1b): [{ key, found, v1, v2, v3, v4, v5 }] in the order of `ids`. db: the read-only pool.
// suffixes: the existing batch suffixes of the scope. A patient in several batches of a group fits a mode if any copy does.
async function dataFit(db, suffixes, scope, ids) {
  const EX = require('./explorer');
  const q = EX.buildListSql(suffixes, { ids, q: null, concept: null, gender: null, ageMin: null, ageMax: null, hasDates: null, hasCodes: null, sort: 'id', limit: 1000, offset: 0 });
  const fit = new Map();
  for (const p of EX.shapeRows((await db.query(q.sql, q.params)).rows, scope)) { const f = fit.get(p.patientId) || { v1: false, v2: false, v4: false }; for (const m of Object.keys(f)) f[m] = f[m] || p.modeFit[m]; fit.set(p.patientId, f); }
  const withEnr = f => ({ ...f, v3: f.v1 || f.v2, v5: f.v4 });
  return ids.map(pid => ({ key: C.caseKey(scope, pid), found: fit.has(pid), ...withEnr(fit.get(pid) || { v1: false, v2: false, v4: false }) }));
}
// The batch suffixes of a scope that exist now (empty when the scope does not exist).
async function scopeSuffixesNow(db, scope) {
  const r = await db.query("SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1");
  return C.scopeSuffixes(scope, r.rows.map(x => x.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x)));
}

function register(app, { pool } = {}) {
  const db = () => (app.locals.readonly && app.locals.readonly.pool) || pool;
  const logErr = (m, err) => { const l = app.locals.logger || console; if (l.error) l.error(m, err.message); };
  const owner = req => (req.user && Number.isInteger(req.user.id) ? req.user.id : null);
  const fail = (res, m, err) => { logErr(m, err); res.status(500).json({ success: false, error: 'The case set could not be saved or read.' }); };
  const suffixesOf = async () => (await db().query("SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1")).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
  // Which of these ids exist in the scope now? Returns { suffixes, found:Set }; suffixes is empty when the scope does not exist.
  const presence = async (scope, ids) => {
    const suffixes = C.scopeSuffixes(scope, await suffixesOf());
    if (!suffixes.length) return { suffixes, found: new Set() };
    const sql = 'SELECT DISTINCT patient_id FROM (' + suffixes.map(s => { if (!SUFFIX_RE.test(s)) throw new Error('Invalid batch suffix'); return `SELECT patient_id FROM "fhir_patient_${s}"`; }).join(' UNION ALL ') + ') t WHERE patient_id = ANY($1::text[])';
    return { suffixes, found: new Set((await db().query(sql, [ids])).rows.map(r => r.patient_id)) };
  };
  const checkBasket = async (b, res) => {
    const p = await presence(b.scope, b.patientIds);
    if (!p.suffixes.length) { res.status(404).json({ success: false, error: 'No such batch or group.' }); return false; }
    const missing = b.patientIds.filter(id => !p.found.has(id));
    if (missing.length) { res.status(400).json({ success: false, error: `${missing.length} patient id(s) not found in ${b.scope}: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}.` }); return false; }
    return true;
  };
  const bodyOf = (req, res) => { if (!isObj(req.body)) { res.status(400).json({ success: false, error: 'Send a JSON object.' }); return null; } return req.body; };
  const idOf = (req, res) => { const id = parseId(req.params.id); if (!id) res.status(400).json({ success: false, error: 'The case set id must be a positive whole number.' }); return id; };

  app.get('/api/cases', async (req, res) => {
    try { const r = await pool.query('SELECT id, name, batch_scope, patient_ids, created_at, updated_at FROM case_sets WHERE owner_id IS NOT DISTINCT FROM $1 ORDER BY updated_at DESC, id DESC', [owner(req)]); res.json({ success: true, cases: r.rows.map(shapeSummary) }); }
    catch (err) { fail(res, 'case list failed:', err); }
  });
  app.get('/api/cases/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    try {
      const r = await pool.query('SELECT * FROM case_sets WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2', [id, owner(req)]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such case set.' });
      const row = r.rows[0], p = await presence(row.batch_scope, row.patient_ids);
      res.json({ success: true, case: shapeFull(row, C.findOrphans({ patientIds: row.patient_ids }, p.found).orphans), scopeExists: p.suffixes.length > 0 });
    } catch (err) { fail(res, 'case read failed:', err); }
  });
  // Row L1: patients handed over from another app (ids in the page address). Checked like a saved set; nothing is stored.
  app.post('/api/cases/handoff', async (req, res) => {
    const body = bodyOf(req, res); if (!body) return;
    const b = parseBasketInput({ scope: body.scope, patientIds: body.patientIds }); if (b.error) return res.status(400).json({ success: false, error: b.error });
    try {
      if (!(await checkBasket(b, res))) return;
      res.json({ success: true, keys: b.patientIds.map(id => C.caseKey(b.scope, id)) });
    } catch (err) { fail(res, 'case handoff failed:', err); }
  });
  app.post('/api/cases', async (req, res) => {
    const body = bodyOf(req, res); if (!body) return;
    const n = parseName(body.name); if (n.error) return res.status(400).json({ success: false, error: n.error });
    const c = body.context === undefined ? { context: null } : parseContext(body.context); if (c.error) return res.status(400).json({ success: false, error: c.error });
    const b = parseBasketInput(body); if (b.error) return res.status(400).json({ success: false, error: b.error });
    try {
      if (!(await checkBasket(b, res))) return;
      const cnt = await pool.query('SELECT COUNT(*)::int AS n FROM case_sets WHERE owner_id IS NOT DISTINCT FROM $1', [owner(req)]);
      if (cnt.rows[0].n >= MAX_SETS) return res.status(409).json({ success: false, error: `You can keep at most ${MAX_SETS} case sets. Delete one first.` });
      const r = await pool.query('INSERT INTO case_sets (name, owner_id, batch_scope, patient_ids, context) VALUES ($1, $2, $3, $4, $5) RETURNING *', [n.name, owner(req), b.scope, b.patientIds, c.context === null ? null : JSON.stringify(c.context)]);
      res.status(201).json({ success: true, case: shapeFull(r.rows[0], []) });
    } catch (err) { fail(res, 'case create failed:', err); }
  });
  app.put('/api/cases/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    const body = bodyOf(req, res); if (!body) return;
    const hasBasket = body.keys !== undefined || body.scope !== undefined || body.patientIds !== undefined;
    if (body.name === undefined && body.context === undefined && !hasBasket) return res.status(400).json({ success: false, error: 'Nothing to change: send name, keys (or scope and patientIds), or context.' });
    let name = null, ctx, b = null;
    if (body.name !== undefined) { const n = parseName(body.name); if (n.error) return res.status(400).json({ success: false, error: n.error }); name = n.name; }
    if (body.context !== undefined) { const c = parseContext(body.context); if (c.error) return res.status(400).json({ success: false, error: c.error }); ctx = c.context; }
    if (hasBasket) { b = parseBasketInput(body); if (b.error) return res.status(400).json({ success: false, error: b.error }); }
    try {
      const own = await pool.query('SELECT id FROM case_sets WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2', [id, owner(req)]);
      if (!own.rows.length) return res.status(404).json({ success: false, error: 'No such case set.' });
      if (b && !(await checkBasket(b, res))) return;
      const r = await pool.query(
        `UPDATE case_sets SET name = COALESCE($3, name), batch_scope = COALESCE($4, batch_scope), patient_ids = COALESCE($5, patient_ids),
           context = CASE WHEN $6::boolean THEN $7::jsonb ELSE context END, updated_at = NOW() WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2 RETURNING *`,
        [id, owner(req), name, b ? b.scope : null, b ? b.patientIds : null, ctx !== undefined, ctx === undefined || ctx === null ? null : JSON.stringify(ctx)]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such case set.' });
      res.json({ success: true, case: shapeFull(r.rows[0], []) });
    } catch (err) { fail(res, 'case update failed:', err); }
  });
  app.get('/api/cases/:id/readiness', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    try {
      const r = await pool.query('SELECT * FROM case_sets WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2', [id, owner(req)]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such case set.' });
      const row = r.rows[0], suffixes = C.scopeSuffixes(row.batch_scope, await suffixesOf());
      if (!suffixes.length) return res.status(404).json({ success: false, error: 'No such batch or group.', code: 'SCOPE_NOT_FOUND' });
      const A = require('./case-analytics');
      const cases = await dataFit(db(), suffixes, row.batch_scope, row.patient_ids);
      const analytics = (app.locals.caseAnalytics && app.locals.caseAnalytics.list()) || [];
      const modes = A.MODES.slice();   // all five; an analytic offers V3 and V5 only if it declares `enrich` (G3a2)
      res.json({ success: true, caseSetId: id, scope: row.batch_scope, defaultMode: A.DEFAULT_MODE, cases, orphans: cases.filter(c => !c.found).map(c => c.key), modes: buildReadiness(analytics, modes, cases) });
    } catch (err) { fail(res, 'case readiness failed:', err); }
  });
  app.delete('/api/cases/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    try {
      const r = await pool.query('DELETE FROM case_sets WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2 RETURNING id', [id, owner(req)]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such case set.' });
      res.json({ success: true, deleted: id });
    } catch (err) { fail(res, 'case delete failed:', err); }
  });
}

module.exports = { register, parseId, parseName, parseContext, parseBasketInput, buildReadiness, dataFit, scopeSuffixesNow, MAX_SETS };

module.exports.selftest = () => {
  const assert = require('assert'), M = module.exports;
  assert.strictEqual(M.parseId('12'), 12); for (const v of ['0', '-1', '1e3', '12a', '', ' 1', '1234567890', undefined, 5, ['1']]) assert.strictEqual(M.parseId(v), null, String(v));
  assert.deepStrictEqual(M.parseName('  Mrs A review '), { name: 'Mrs A review' }); for (const v of [undefined, null, 5, '', '   ', 'x'.repeat(256)]) assert.ok(M.parseName(v).error, String(v));
  assert.ok(!M.parseName('x'.repeat(255)).error);
  assert.deepStrictEqual(M.parseContext(null), { context: null }); assert.deepStrictEqual(M.parseContext({}), { context: {} });
  assert.deepStrictEqual(M.parseContext({ reason: ' r ', focusConcepts: [' a '], indexEvent: null, window: { beforeDays: 30, label: 'x' }, asOf: '2026-02-28', mode: 'v4' }).context, { reason: 'r', focusConcepts: ['a'], indexEvent: null, window: { beforeDays: 30, label: 'x' }, asOf: '2026-02-28', mode: 'v4' });
  for (const v of [[], 'x', 5, { other: 1 }, { reason: 5 }, { reason: 'x'.repeat(1001) }, { focusConcepts: 'a' }, { focusConcepts: [''] }, { focusConcepts: Array(21).fill('a') }, { focusConcepts: ['x'.repeat(65)] },
    { window: [] }, { window: { a: {} } }, { window: { a: Infinity } }, { asOf: '2026-02-30' }, { asOf: '2026-2-3' }, { asOf: 5 }, { mode: 'v9' }, { mode: 'V2' }]) assert.ok(M.parseContext(v).error, JSON.stringify(v));
  assert.deepStrictEqual(M.parseBasketInput({ keys: ['batch:d/p1', 'batch:d/p2', 'batch:d/p1'] }), { scope: 'batch:d', patientIds: ['p1', 'p2'] });
  assert.deepStrictEqual(M.parseBasketInput({ scope: 'group:d', patientIds: ['p1'] }), { scope: 'group:d', patientIds: ['p1'] });
  for (const b of [{}, { keys: [] }, { keys: ['batch:d/p1', 'batch:e/p2'] }, { keys: ['junk'] }, { keys: Array.from({ length: 21 }, (_, i) => 'batch:d/p' + i) }, { scope: 'batch:d', patientIds: [] }, { scope: 'batch:d', patientIds: ["p'; DROP"] }, { scope: 5, patientIds: ['p'] }]) assert.ok(M.parseBasketInput(b).error, JSON.stringify(b));
  const an = [{ id: 'a', title: 'A', modes: ['v2'] }], cs = [{ key: 'k1', found: true, v1: true, v2: true, v4: false }, { key: 'k2', found: true, v1: false, v2: false, v4: false }, { key: 'k3', found: false, v1: false, v2: false, v4: false }];
  const rd = M.buildReadiness(an, ['v1', 'v2', 'v4'], cs);
  assert.deepStrictEqual(rd.v2[0], { id: 'a', title: 'A', offered: true, ok: false, ready: 1, total: 2, missing: ['k2'], reasons: ['1 of 2 case(s) have no coded records, so V2 cannot run for them.'] });
  assert.strictEqual(rd.v1[0].offered, false); assert.match(rd.v4[0].reasons[0], /V2/); assert.strictEqual(M.buildReadiness(an, ['v2'], [cs[0]]).v2[0].ok, true);
  console.log('cases.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
