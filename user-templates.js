'use strict';
// User-saved templates API (tracker row E4b2). A user template is a template JSON (templates.js) the signed-in user edited and saved.
//   GET  /api/templates/user       the caller's saved templates: [{ id, key, title, status: 'user', template }]
//   POST /api/templates/user       { template } -> 201; the key must be new for this user (409 else); at most 100 per user
//   PUT  /api/templates/user/:id   { template } -> the same key only (400 else); replaces the body
// Owner-private (decision E4b1, option a): every query carries the caller's user id and another user's id answers 404, never 403.
// The body is checked by `validateTemplate` (no code, known analytic ids and modes) with its status FORCED to `user`, so a saved
// template can never claim to be a starter or reviewed one. The column status is `draft` and origin `user` (reviewed needs a
// person and a time, CD-8); the template runs because its body status is `user`, with a not-reviewed banner. Max 20000 characters.
// F7b: `{ template, source: 'ai' }` on POST saves an AI-drafted template: origin `ai`, status `draft` in the column AND the body, so it cannot run
// (the run route answers 409). Only a person lifts that: `PUT /api/templates/user/:id` with `{ template, review: true }` on an `ai` row stores the
// sent body as `reviewed` with reviewed_by (the signed-in e-mail) and reviewed_at; any later PUT without `review` makes it a draft again.
// Main pool only; all values are bound parameters.
// Self-test:  node user-templates.js --selftest

const { validateTemplate, knownAnalytics } = require('./templates');
const MAX_BYTES = 20000, MAX_PER_USER = 100;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const parseId = v => (typeof v === 'string' && /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null);

// body -> { template, ai, review } with status forced (`user`, or `draft` for source 'ai'), or { error }. `known` is the catalog's analytic map.
function parseBody(body, known = knownAnalytics()) {
  if (!isObj(body) || !isObj(body.template)) return { error: 'Send { "template": { ... } }.' };
  if (body.source !== undefined && body.source !== 'ai') return { error: 'source can only be "ai".' };
  if (body.review !== undefined && typeof body.review !== 'boolean') return { error: 'review must be true or false.' };
  const ai = body.source === 'ai', review = body.review === true;
  if (ai && review) return { error: 'An AI draft cannot be reviewed when it is saved. Save it, then review it.' };
  const template = { ...body.template, status: ai ? 'draft' : 'user' };
  let size; try { size = JSON.stringify(template).length; } catch { return { error: 'The template must be plain JSON.' }; }
  if (size > MAX_BYTES) return { error: `The template can be at most ${MAX_BYTES} characters.` };
  const v = validateTemplate(template, known);
  if (!v.ok) return { error: 'Invalid template: ' + v.errors[0] };
  return { template, ai, review };
}

// What a saved row is: a person's template runs as `user`; an AI draft is `draft` until reviewed (name and time stored), then `reviewed`.
const statusOf = r => r && r.origin === 'ai' ? (r.status === 'reviewed' && r.reviewed_by && r.reviewed_at ? 'reviewed' : 'draft') : 'user';
const shape = r => { const status = statusOf(r), out = { id: r.id, key: r.key, title: r.title, status, template: { ...r.body, status } };
  if (r && r.origin === 'ai') { out.origin = 'ai'; out.reviewedBy = status === 'reviewed' ? r.reviewed_by : null; out.reviewedAt = status === 'reviewed' ? r.reviewed_at : null; } return out; };

function register(app, { pool } = {}) {
  const logErr = (m, err) => { const l = app.locals.logger || console; if (l.error) l.error(m, err && err.message); };
  const owner = req => (req.user && Number.isInteger(req.user.id) ? req.user.id : null);
  const fail = (res, m, err) => { logErr(m, err); res.status(500).json({ success: false, error: 'The template could not be saved or read.', code: 'INTERNAL' }); };
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
  const COLS = 'id, key, title, body, status, origin, reviewed_by, reviewed_at';

  app.get('/api/templates/user', async (req, res) => {
    try { const r = await pool.query(`SELECT ${COLS} FROM case_templates WHERE origin IN ('user', 'ai') AND owner_id IS NOT DISTINCT FROM $1 ORDER BY id DESC`, [owner(req)]); res.json({ success: true, templates: r.rows.map(shape) }); }
    catch (err) { fail(res, 'user template list failed:', err); }
  });

  app.post('/api/templates/user', async (req, res) => {
    const p = parseBody(req.body); if (p.error) return bad(res, p.error);
    try {
      const o = owner(req);
      const mine = await pool.query("SELECT key FROM case_templates WHERE origin IN ('user', 'ai') AND owner_id IS NOT DISTINCT FROM $1", [o]);
      if (mine.rows.length >= MAX_PER_USER) return res.status(409).json({ success: false, error: `You can keep at most ${MAX_PER_USER} templates. Delete one first.`, code: 'LIMIT' });
      if (mine.rows.some(x => x.key === p.template.key)) return res.status(409).json({ success: false, error: 'You already have a template with that key.', code: 'KEY_TAKEN' });
      const r = await pool.query(`INSERT INTO case_templates (key, title, body, status, origin, owner_id) VALUES ($1, $2, $3, 'draft', $5, $4) RETURNING ${COLS}`, [p.template.key, p.template.title, JSON.stringify(p.template), o, p.ai ? 'ai' : 'user']);
      res.status(201).json({ success: true, template: shape(r.rows[0]) });
    } catch (err) { fail(res, 'user template create failed:', err); }
  });

  app.put('/api/templates/user/:id', async (req, res) => {
    const id = parseId(req.params.id); if (!id) return bad(res, 'The template id must be a positive whole number.');
    const p = parseBody(req.body); if (p.error) return bad(res, p.error);
    try {
      const o = owner(req), cur = await pool.query("SELECT key, origin FROM case_templates WHERE id = $1 AND origin IN ('user', 'ai') AND owner_id IS NOT DISTINCT FROM $2", [id, o]);
      if (!cur.rows.length) return res.status(404).json({ success: false, error: 'No such template.', code: 'NOT_FOUND' });
      if (cur.rows[0].key !== p.template.key) return bad(res, 'The key of a saved template cannot change. Save it as a new template instead.');
      const isAi = cur.rows[0].origin === 'ai';
      if (p.ai) return bad(res, 'source can only be sent when a template is first saved.');
      if (p.review && !isAi) return bad(res, 'Only an AI draft is reviewed. Your own templates run without a review.');
      const who = p.review ? String(req.user && req.user.email || '').slice(0, 60) : null;
      if (p.review && !who) return bad(res, 'Your sign-in is needed to record who reviewed the template.');
      // An AI row never runs from an edit alone: a plain save keeps (or puts back) draft, and only `review: true` makes it reviewed.
      const template = isAi ? { ...p.template, status: p.review ? 'reviewed' : 'draft' } : p.template;
      const r = isAi
        ? await pool.query(`UPDATE case_templates SET title = $1, body = $2, status = $5, reviewed_by = $6, reviewed_at = ${p.review ? 'NOW()' : 'NULL'} WHERE id = $3 AND origin = 'ai' AND owner_id IS NOT DISTINCT FROM $4 RETURNING ${COLS}`, [template.title, JSON.stringify(template), id, o, p.review ? 'reviewed' : 'draft', who])
        : await pool.query(`UPDATE case_templates SET title = $1, body = $2 WHERE id = $3 AND origin = 'user' AND owner_id IS NOT DISTINCT FROM $4 RETURNING ${COLS}`, [template.title, JSON.stringify(template), id, o]);
      if (!r.rows.length) return res.status(404).json({ success: false, error: 'No such template.', code: 'NOT_FOUND' });
      res.json({ success: true, template: shape(r.rows[0]) });
    } catch (err) { fail(res, 'user template update failed:', err); }
  });
}

module.exports = { parseBody, statusOf, register, MAX_BYTES, MAX_PER_USER };

module.exports.selftest = () => {
  const assert = require('assert'), fs = require('fs'), path = require('path');
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, 'templates', 'generic.json'), 'utf8'));
  const ok = parseBody({ template: { ...base, key: 'my-review', status: 'reviewed' } });
  assert.ok(!ok.error, ok.error); assert.strictEqual(ok.template.status, 'user');   // status is forced, never trusted
  for (const bad of [null, {}, { template: [] }, { template: { ...base, steps: [{ analytic: 'nope', params: {}, modes: ['v2'], optional: false }] } }, { template: { ...base, extra: 1 } }])
    assert.ok(parseBody(bad).error);
  const ai = parseBody({ template: { ...base, key: 'ai-1', status: 'reviewed' }, source: 'ai' }); assert.ok(!ai.error && ai.ai && ai.template.status === 'draft');
  assert.ok(parseBody({ template: base, source: 'ai', review: true }).error && parseBody({ template: base, source: 'x' }).error);
  assert.strictEqual(statusOf({ origin: 'ai', status: 'reviewed' }), 'draft'); assert.strictEqual(statusOf({ origin: 'ai', status: 'reviewed', reviewed_by: 'a@b', reviewed_at: 1 }), 'reviewed'); assert.strictEqual(statusOf({}), 'user');
  assert.ok(parseBody({ template: { ...base, narrative: ['x'.repeat(MAX_BYTES)] } }).error);
  console.log('user-templates selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
