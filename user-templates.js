'use strict';
// User-saved templates API (tracker row E4b2). A user template is a template JSON (templates.js) the signed-in user edited and saved.
//   GET  /api/templates/user       the caller's saved templates: [{ id, key, title, status: 'user', template }]
//   POST /api/templates/user       { template } -> 201; the key must be new for this user (409 else); at most 100 per user
//   PUT  /api/templates/user/:id   { template } -> the same key only (400 else); replaces the body
// Owner-private (decision E4b1, option a): every query carries the caller's user id and another user's id answers 404, never 403.
// The body is checked by `validateTemplate` (no code, known analytic ids and modes) with its status FORCED to `user`, so a saved
// template can never claim to be a starter or reviewed one. The column status is `draft` and origin `user` (reviewed needs a
// person and a time, CD-8); the template runs because its body status is `user`, with a not-reviewed banner. Max 20000 characters.
// Needs the `owner_id` column of row E4b3; this row is not mounted yet. Main pool only; all values are bound parameters.
// Self-test:  node user-templates.js --selftest

const { validateTemplate, knownAnalytics } = require('./templates');
const MAX_BYTES = 20000, MAX_PER_USER = 100;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const parseId = v => (typeof v === 'string' && /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null);

// body -> { template } with status forced to `user`, or { error }. `known` is the catalog's analytic map (default: the built-in one).
function parseBody(body, known = knownAnalytics()) {
  if (!isObj(body) || !isObj(body.template)) return { error: 'Send { "template": { ... } }.' };
  const template = { ...body.template, status: 'user' };
  let size; try { size = JSON.stringify(template).length; } catch { return { error: 'The template must be plain JSON.' }; }
  if (size > MAX_BYTES) return { error: `The template can be at most ${MAX_BYTES} characters.` };
  const v = validateTemplate(template, known);
  if (!v.ok) return { error: 'Invalid template: ' + v.errors[0] };
  return { template };
}

const shape = r => ({ id: r.id, key: r.key, title: r.title, status: 'user', template: r.body });

function register(app, { pool } = {}) {
  const logErr = (m, err) => { const l = app.locals.logger || console; if (l.error) l.error(m, err && err.message); };
  const owner = req => (req.user && Number.isInteger(req.user.id) ? req.user.id : null);
  const fail = (res, m, err) => { logErr(m, err); res.status(500).json({ success: false, error: 'The template could not be saved or read.', code: 'INTERNAL' }); };
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
  const COLS = 'id, key, title, body';

  app.get('/api/templates/user', async (req, res) => {
    try { const r = await pool.query(`SELECT ${COLS} FROM case_templates WHERE origin = 'user' AND owner_id IS NOT DISTINCT FROM $1 ORDER BY id DESC`, [owner(req)]); res.json({ success: true, templates: r.rows.map(shape) }); }
    catch (err) { fail(res, 'user template list failed:', err); }
  });

  app.post('/api/templates/user', async (req, res) => {
    const p = parseBody(req.body); if (p.error) return bad(res, p.error);
    try {
      const o = owner(req);
      const mine = await pool.query("SELECT key FROM case_templates WHERE origin = 'user' AND owner_id IS NOT DISTINCT FROM $1", [o]);
      if (mine.rows.length >= MAX_PER_USER) return res.status(409).json({ success: false, error: `You can keep at most ${MAX_PER_USER} templates. Delete one first.`, code: 'LIMIT' });
      if (mine.rows.some(x => x.key === p.template.key)) return res.status(409).json({ success: false, error: 'You already have a template with that key.', code: 'KEY_TAKEN' });
      const r = await pool.query(`INSERT INTO case_templates (key, title, body, status, origin, owner_id) VALUES ($1, $2, $3, 'draft', 'user', $4) RETURNING ${COLS}`, [p.template.key, p.template.title, JSON.stringify(p.template), o]);
      res.status(201).json({ success: true, template: shape(r.rows[0]) });
    } catch (err) { fail(res, 'user template create failed:', err); }
  });

  app.put('/api/templates/user/:id', async (req, res) => {
    const id = parseId(req.params.id); if (!id) return bad(res, 'The template id must be a positive whole number.');
    const p = parseBody(req.body); if (p.error) return bad(res, p.error);
    try {
      const o = owner(req), cur = await pool.query("SELECT key FROM case_templates WHERE id = $1 AND origin = 'user' AND owner_id IS NOT DISTINCT FROM $2", [id, o]);
      if (!cur.rows.length) return res.status(404).json({ success: false, error: 'No such template.', code: 'NOT_FOUND' });
      if (cur.rows[0].key !== p.template.key) return bad(res, 'The key of a saved template cannot change. Save it as a new template instead.');
      const r = await pool.query(`UPDATE case_templates SET title = $1, body = $2 WHERE id = $3 AND origin = 'user' AND owner_id IS NOT DISTINCT FROM $4 RETURNING ${COLS}`, [p.template.title, JSON.stringify(p.template), id, o]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such template.', code: 'NOT_FOUND' });
      res.json({ success: true, template: shape(r.rows[0]) });
    } catch (err) { fail(res, 'user template update failed:', err); }
  });
}

module.exports = { parseBody, register, MAX_BYTES, MAX_PER_USER };

module.exports.selftest = () => {
  const assert = require('assert'), fs = require('fs'), path = require('path');
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, 'templates', 'generic.json'), 'utf8'));
  const ok = parseBody({ template: { ...base, key: 'my-review', status: 'reviewed' } });
  assert.ok(!ok.error, ok.error); assert.strictEqual(ok.template.status, 'user');   // status is forced, never trusted
  for (const bad of [null, {}, { template: [] }, { template: { ...base, steps: [{ analytic: 'nope', params: {}, modes: ['v2'], optional: false }] } }, { template: { ...base, extra: 1 } }])
    assert.ok(parseBody(bad).error);
  assert.ok(parseBody({ template: { ...base, narrative: ['x'.repeat(MAX_BYTES)] } }).error);
  console.log('user-templates selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
