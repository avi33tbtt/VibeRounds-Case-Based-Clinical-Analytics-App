'use strict';
// Saved outputs API (TASKS.md F1): a saved output is one Result from the Output tab, with its AI notes, kept on the server for the signed-in user.
//   GET    /api/saved-outputs        the user's saved outputs (name, run, mode, counts, size; never the output itself)
//   POST   /api/saved-outputs        { name, output } -> 201. `output` is exactly what Download JSON writes (a Result, optional `insights`, optional `outputVersion`)
//   GET    /api/saved-outputs/:id    one saved output: { output } in the same file format, so it can be opened or downloaded unchanged
//   PUT    /api/saved-outputs/:id    { name } renames; { output } replaces the content; both may be sent
//   DELETE /api/saved-outputs/:id
// Owner-scoped like case sets: every query carries the caller's user id, and another user's id answers 404 (never 403, so existence does not leak).
// An output can hold patient-level data, so it is read and written through the main pool only (the read-only role cannot read saved_outputs), at most
// MAX_BYTES each (the same 5 MB the page allows for Load .json) and MAX_OUTPUTS per user. The Result is checked with validateResult (the rules every
// provider result must pass); the AI notes are cut down to plain text fields of known shape. Audit records come from the rules in security.js
// (the list and the read are PHI reads; the output content is never written to the audit log).
// File format (TASKS.md F3): the Result's own fields, plus `insights` (optional) and `outputVersion` (1). A file without `outputVersion` is version 1.
// Self-test:  node saved-outputs.js --selftest

const { validateResult } = require('./case-analytics');
const MAX_NAME = 255, MAX_BYTES = 5 * 1024 * 1024, MAX_OUTPUTS = 100, MAX_INSIGHT_TEXT = 20000, MAX_INSIGHT_SECTIONS = 200, VERSION = 1;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const parseId = v => (typeof v === 'string' && /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null);

function parseName(v) {
  if (typeof v !== 'string') return { error: 'name is required.' };
  const name = v.trim();
  if (!name) return { error: 'name is required.' };
  if (name.length > MAX_NAME) return { error: `name can be at most ${MAX_NAME} characters.` };
  return { name };
}

// AI notes: keep only plain text fields of known shape (same rules as the page's restoreInsights). Returns null when nothing is left.
function cleanInsights(data) {
  if (!isObj(data)) return null;
  const ok = e => isObj(e) && typeof e.text === 'string' && e.text.length > 0 && e.text.length <= MAX_INSIGHT_TEXT;
  const keep = e => ({ text: e.text, model: typeof e.model === 'string' ? e.model.slice(0, 100) : '', at: typeof e.at === 'string' ? e.at.slice(0, 40) : '' });
  const out = { sections: {}, overall: null };
  if (isObj(data.sections)) for (const [id, e] of Object.entries(data.sections).slice(0, MAX_INSIGHT_SECTIONS)) if (ok(e)) out.sections[String(id).slice(0, 64)] = keep(e);
  if (ok(data.overall)) out.overall = keep(data.overall);
  return Object.keys(out.sections).length || out.overall ? out : null;
}

// The file as the page writes it -> { body, meta } or { error }. body is what is stored and what GET returns (always carries outputVersion).
function parseOutput(v) {
  if (!isObj(v)) return { error: 'output must be an object (the content of a Download JSON file).' };
  const { insights, outputVersion, ...result } = v;
  if (outputVersion !== undefined && outputVersion !== VERSION) return { error: `outputVersion ${typeof outputVersion === 'number' ? outputVersion : '?'} is not supported by this server (it reads version ${VERSION}).` };
  const chk = validateResult(result);
  if (!chk.ok) return { error: 'output is not a valid result: ' + chk.errors.slice(0, 3).join('; ') + (chk.errors.length > 3 ? ` (and ${chk.errors.length - 3} more)` : '') + '.' };
  const notes = cleanInsights(insights), body = notes ? { ...result, insights: notes, outputVersion: VERSION } : { ...result, outputVersion: VERSION };
  const bytes = Buffer.byteLength(JSON.stringify(body));
  if (bytes > MAX_BYTES) return { error: `output is too large to save (${(bytes / 1048576).toFixed(1)} MB; the limit is ${MAX_BYTES / 1048576} MB).` };
  return { body, meta: { runId: result.runId, provider: result.provider, mode: result.mode, caseCount: result.scope.cases.length, sectionCount: result.sections.length, hasInsights: !!notes, bytes } };
}

const shapeSummary = r => ({ id: r.id, name: r.name, runId: r.run_id, provider: r.provider, mode: r.mode, caseCount: r.case_count, sectionCount: r.section_count, hasInsights: r.has_insights, bytes: r.size_bytes,
  createdAt: r.created_at && new Date(r.created_at).toISOString(), updatedAt: r.updated_at && new Date(r.updated_at).toISOString() });
const COLS = 'id, name, run_id, provider, mode, case_count, section_count, has_insights, size_bytes, created_at, updated_at';

function register(app, { pool } = {}) {
  const logErr = (m, err) => { const l = app.locals.logger || console; if (l.error) l.error(m, err.message); };
  const owner = req => (req.user && Number.isInteger(req.user.id) ? req.user.id : null);
  const fail = (res, m, err) => { logErr(m, err); res.status(500).json({ success: false, error: 'The saved output could not be saved or read.' }); };
  const bodyOf = (req, res) => { if (!isObj(req.body)) { res.status(400).json({ success: false, error: 'Send a JSON object.' }); return null; } return req.body; };
  const idOf = (req, res) => { const id = parseId(req.params.id); if (!id) res.status(400).json({ success: false, error: 'The saved output id must be a positive whole number.' }); return id; };

  app.get('/api/saved-outputs', async (req, res) => {
    try { const r = await pool.query(`SELECT ${COLS} FROM saved_outputs WHERE owner_id IS NOT DISTINCT FROM $1 ORDER BY updated_at DESC, id DESC`, [owner(req)]); res.json({ success: true, outputs: r.rows.map(shapeSummary), limit: MAX_OUTPUTS, maxBytes: MAX_BYTES }); }
    catch (err) { fail(res, 'saved output list failed:', err); }
  });
  app.get('/api/saved-outputs/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    try {
      const r = await pool.query(`SELECT ${COLS}, body FROM saved_outputs WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2`, [id, owner(req)]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such saved output.' });
      res.json({ success: true, saved: shapeSummary(r.rows[0]), output: r.rows[0].body });
    } catch (err) { fail(res, 'saved output read failed:', err); }
  });
  app.post('/api/saved-outputs', async (req, res) => {
    const body = bodyOf(req, res); if (!body) return;
    const n = parseName(body.name); if (n.error) return res.status(400).json({ success: false, error: n.error });
    const o = parseOutput(body.output); if (o.error) return res.status(400).json({ success: false, error: o.error });
    try {
      const cnt = await pool.query('SELECT COUNT(*)::int AS n FROM saved_outputs WHERE owner_id IS NOT DISTINCT FROM $1', [owner(req)]);
      if (cnt.rows[0].n >= MAX_OUTPUTS) return res.status(409).json({ success: false, error: `You can keep at most ${MAX_OUTPUTS} saved outputs. Delete one first.` });
      const m = o.meta;
      const r = await pool.query(`INSERT INTO saved_outputs (owner_id, name, run_id, provider, mode, case_count, section_count, has_insights, size_bytes, body) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING ${COLS}`,
        [owner(req), n.name, m.runId, m.provider, m.mode, m.caseCount, m.sectionCount, m.hasInsights, m.bytes, JSON.stringify(o.body)]);
      res.status(201).json({ success: true, saved: shapeSummary(r.rows[0]) });
    } catch (err) { fail(res, 'saved output create failed:', err); }
  });
  app.put('/api/saved-outputs/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    const body = bodyOf(req, res); if (!body) return;
    if (body.name === undefined && body.output === undefined) return res.status(400).json({ success: false, error: 'Nothing to change: send name, output, or both.' });
    let name = null, o = null;
    if (body.name !== undefined) { const n = parseName(body.name); if (n.error) return res.status(400).json({ success: false, error: n.error }); name = n.name; }
    if (body.output !== undefined) { o = parseOutput(body.output); if (o.error) return res.status(400).json({ success: false, error: o.error }); }
    try {
      const m = o ? o.meta : {};
      const r = await pool.query(
        `UPDATE saved_outputs SET name = COALESCE($3, name), run_id = COALESCE($4, run_id), provider = COALESCE($5, provider), mode = COALESCE($6, mode), case_count = COALESCE($7, case_count),
           section_count = COALESCE($8, section_count), has_insights = COALESCE($9, has_insights), size_bytes = COALESCE($10, size_bytes), body = COALESCE($11::jsonb, body), updated_at = NOW()
         WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2 RETURNING ${COLS}`,
        [id, owner(req), name, o ? m.runId : null, o ? m.provider : null, o ? m.mode : null, o ? m.caseCount : null, o ? m.sectionCount : null, o ? m.hasInsights : null, o ? m.bytes : null, o ? JSON.stringify(o.body) : null]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such saved output.' });
      res.json({ success: true, saved: shapeSummary(r.rows[0]) });
    } catch (err) { fail(res, 'saved output update failed:', err); }
  });
  app.delete('/api/saved-outputs/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    try {
      const r = await pool.query('DELETE FROM saved_outputs WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2 RETURNING id', [id, owner(req)]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such saved output.' });
      res.json({ success: true, deleted: id });
    } catch (err) { fail(res, 'saved output delete failed:', err); }
  });
}

module.exports = { register, parseId, parseName, parseOutput, cleanInsights, MAX_BYTES, MAX_OUTPUTS, VERSION };

module.exports.selftest = () => {
  const assert = require('assert'), M = module.exports;
  assert.strictEqual(M.parseId('12'), 12); for (const v of ['0', '-1', '1e3', '12a', '', undefined, 5]) assert.strictEqual(M.parseId(v), null, String(v));
  assert.deepStrictEqual(M.parseName('  Mrs A  '), { name: 'Mrs A' }); for (const v of [undefined, 5, '', '  ', 'x'.repeat(256)]) assert.ok(M.parseName(v).error, String(v));
  const result = { provider: 'p', runId: 'r1', mode: 'v2', scope: { cases: ['batch:d/p1'] }, sections: [{ id: 's1', title: 'T', kind: 'text', text: 'hello' }], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  const a = M.parseOutput(result); assert.ok(!a.error, a.error); assert.strictEqual(a.body.outputVersion, 1); assert.strictEqual(a.meta.hasInsights, false); assert.strictEqual(a.meta.caseCount, 1);
  const b = M.parseOutput({ ...result, outputVersion: 1, insights: { sections: { s1: { text: 'note', model: 'm', at: 'now', extra: 'dropped' }, bad: { text: '' } }, overall: { text: 5 }, other: 1 } });
  assert.ok(!b.error); assert.deepStrictEqual(b.body.insights, { sections: { s1: { text: 'note', model: 'm', at: 'now' } }, overall: null }); assert.strictEqual(b.meta.hasInsights, true);
  assert.strictEqual(M.parseOutput({ ...result, insights: { sections: {}, overall: null } }).meta.hasInsights, false);
  for (const v of [null, [], 'x', { ...result, outputVersion: 2 }, { ...result, mode: 'v9' }, { ...result, sections: 'x' }, { ...result, egress: { sent: true, categories: [], bytes: 0 } }]) assert.ok(M.parseOutput(v).error, JSON.stringify(v));
  const big = M.parseOutput({ ...result, sections: [{ id: 's1', title: 'T', kind: 'text', text: 'x'.repeat(M.MAX_BYTES) }] }); assert.match(big.error, /too large/);
  console.log('saved-outputs.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
