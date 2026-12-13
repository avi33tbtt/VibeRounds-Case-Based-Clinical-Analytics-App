'use strict';
// Saved checks, server (tracker row L9b). A saved check is one criteria-check model (a cohort block tree, row L6c) kept for the signed-in user.
//   GET    /api/case-checks        the user's checks (id, name, mode, sizes; never the model)
//   POST   /api/case-checks        { name, model } -> 201
//   GET    /api/case-checks/:id    { saved, model }
//   PUT    /api/case-checks/:id    { name } renames; { model } replaces; both may be sent
//   DELETE /api/case-checks/:id
// The model is checked with the same rules as a run (validateModel in case-criteria.js: V1, V2, V4, exact codes) and stored in its validated form.
// It holds criteria only: no patient ids, no results, no free text beyond the code names the person typed. Owner-scoped like saved outputs: every query
// carries the caller's user id and another user's id answers 404. Main pool only (the read-only role cannot read case_checks). At most MAX_CHECKS per user.
// Audit: check.* rules in security.js (the model is never written to the audit log).
// Self-test:  node case-checks.js --selftest

const { validateModel } = require('./case-criteria');
const MAX_NAME = 255, MAX_BYTES = 64 * 1024, MAX_CHECKS = 50;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const parseId = v => (typeof v === 'string' && /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null);

function parseName(v) {
  if (typeof v !== 'string' || !v.trim()) return { error: 'name is required.' };
  const name = v.trim();
  return name.length > MAX_NAME ? { error: `name can be at most ${MAX_NAME} characters.` } : { name };
}
// -> { body, mode, bytes } or { error, errors? }
function parseModel(v) {
  if (!isObj(v)) return { error: 'model must be an object (the criteria).' };
  const r = validateModel(v);
  if (!r.ok) return { error: 'The criteria are not valid: ' + ((r.errors[0] && r.errors[0].message) || 'unknown problem') + (r.errors.length > 1 ? ` (and ${r.errors.length - 1} more)` : ''), errors: r.errors };
  const bytes = Buffer.byteLength(JSON.stringify(r.model));
  if (bytes > MAX_BYTES) return { error: `The criteria are too large to save (the limit is ${MAX_BYTES / 1024} KB).` };
  return { body: r.model, mode: r.model.mode, bytes };
}

const COLS = 'id, name, mode, size_bytes, created_at, updated_at';
const shape = r => ({ id: r.id, name: r.name, mode: r.mode, bytes: r.size_bytes, createdAt: r.created_at && new Date(r.created_at).toISOString(), updatedAt: r.updated_at && new Date(r.updated_at).toISOString() });

function register(app, { pool } = {}) {
  const logErr = (m, err) => { const l = (app.locals && app.locals.logger) || console; if (l.error) l.error(m, err.message); };
  const owner = req => (req.user && Number.isInteger(req.user.id) ? req.user.id : null);
  const fail = (res, m, err) => { logErr(m, err); res.status(500).json({ success: false, error: 'The saved check could not be saved or read.' }); };
  const bodyOf = (req, res) => { if (!isObj(req.body)) { res.status(400).json({ success: false, error: 'Send a JSON object.' }); return null; } return req.body; };
  const idOf = (req, res) => { const id = parseId(req.params.id); if (!id) res.status(400).json({ success: false, error: 'The saved check id must be a positive whole number.' }); return id; };
  const bad = (res, x) => res.status(400).json(Object.assign({ success: false, error: x.error }, x.errors ? { errors: x.errors } : {}));

  app.get('/api/case-checks', async (req, res) => {
    try { const r = await pool.query(`SELECT ${COLS} FROM case_checks WHERE owner_id IS NOT DISTINCT FROM $1 ORDER BY updated_at DESC, id DESC`, [owner(req)]); res.json({ success: true, checks: r.rows.map(shape), limit: MAX_CHECKS }); }
    catch (err) { fail(res, 'saved check list failed:', err); }
  });
  app.get('/api/case-checks/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    try {
      const r = await pool.query(`SELECT ${COLS}, body FROM case_checks WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2`, [id, owner(req)]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such saved check.' });
      res.json({ success: true, saved: shape(r.rows[0]), model: r.rows[0].body });
    } catch (err) { fail(res, 'saved check read failed:', err); }
  });
  app.post('/api/case-checks', async (req, res) => {
    const body = bodyOf(req, res); if (!body) return;
    const n = parseName(body.name); if (n.error) return bad(res, n);
    const m = parseModel(body.model); if (m.error) return bad(res, m);
    try {
      const cnt = await pool.query('SELECT COUNT(*)::int AS n FROM case_checks WHERE owner_id IS NOT DISTINCT FROM $1', [owner(req)]);
      if (cnt.rows[0].n >= MAX_CHECKS) return res.status(409).json({ success: false, error: `You can keep at most ${MAX_CHECKS} saved checks. Delete one first.` });
      const r = await pool.query(`INSERT INTO case_checks (owner_id, name, mode, size_bytes, body) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLS}`, [owner(req), n.name, m.mode, m.bytes, JSON.stringify(m.body)]);
      res.status(201).json({ success: true, saved: shape(r.rows[0]) });
    } catch (err) { fail(res, 'saved check create failed:', err); }
  });
  app.put('/api/case-checks/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    const body = bodyOf(req, res); if (!body) return;
    if (body.name === undefined && body.model === undefined) return res.status(400).json({ success: false, error: 'Nothing to change: send name, model, or both.' });
    let name = null, m = null;
    if (body.name !== undefined) { const n = parseName(body.name); if (n.error) return bad(res, n); name = n.name; }
    if (body.model !== undefined) { m = parseModel(body.model); if (m.error) return bad(res, m); }
    try {
      const r = await pool.query(`UPDATE case_checks SET name = COALESCE($3, name), mode = COALESCE($4, mode), size_bytes = COALESCE($5, size_bytes), body = COALESCE($6::jsonb, body), updated_at = NOW() WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2 RETURNING ${COLS}`,
        [id, owner(req), name, m ? m.mode : null, m ? m.bytes : null, m ? JSON.stringify(m.body) : null]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such saved check.' });
      res.json({ success: true, saved: shape(r.rows[0]) });
    } catch (err) { fail(res, 'saved check update failed:', err); }
  });
  app.delete('/api/case-checks/:id', async (req, res) => {
    const id = idOf(req, res); if (!id) return;
    try {
      const r = await pool.query('DELETE FROM case_checks WHERE id = $1 AND owner_id IS NOT DISTINCT FROM $2 RETURNING id', [id, owner(req)]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such saved check.' });
      res.json({ success: true, deleted: id });
    } catch (err) { fail(res, 'saved check delete failed:', err); }
  });
}

module.exports = { MAX_NAME, MAX_BYTES, MAX_CHECKS, parseName, parseModel, parseId, register };

module.exports.selftest = () => {
  const assert = require('assert');
  assert.ok(parseName('').error && parseName(5).error && parseName('x'.repeat(256)).error && parseName(' a ').name === 'a');
  assert.strictEqual(parseId('7'), 7); assert.strictEqual(parseId('0'), null); assert.strictEqual(parseId('7; DROP'), null);
  const ok = parseModel({ version: 1, mode: 'v2', root: { op: 'and', children: [{ block: 'condition', codes: [{ sys: 'icd10', code: 'E11.9' }] }] } });
  assert.ok(!ok.error && ok.mode === 'v2' && ok.bytes > 0, JSON.stringify(ok));
  assert.ok(parseModel([]).error && parseModel({ mode: 'v3' }).error);
  console.log('case-checks selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
