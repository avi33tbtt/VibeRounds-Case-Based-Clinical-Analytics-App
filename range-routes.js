'use strict';
// Reference range routes (tracker row C2). Reviewer-edited ranges live in the table lab_ranges (server.js); the "use demo defaults" switch lives
// in app_settings (key lab_ranges_use_demo, default on). Settings only: no patient data is stored or returned by the range routes.
// Plan: REFERENCE_RANGE_FIX_PLAN.md (decisions: demo defaults on by default, age and sex bands in scope).
//
//   GET    /api/lab-ranges           { success, useDemo, ranges: [{ id, code, unit, sex, ageMin, ageMax, low, high, label, note, reviewedBy, reviewedAt, appliesTo }], demo: [seed rows] }
//   POST   /api/lab-ranges           body { id?, code, unit, low, high, sex?, ageMin?, ageMax?, label?, note?, reviewedBy? }  -> { success, range }
//                                    Validated with validateRange (lab-ranges.js). Without id: a range with the same (code, unit, sex, age band) is replaced.
//                                    With id: that row is changed (a change of unit, sex or age band that meets another row is refused, 409 DUPLICATE_RANGE).
//   DELETE /api/lab-ranges/:id       { success }  (the result falls back to the next source in the order, or to the demo default)
//   POST   /api/lab-ranges/settings  body { useDemo: true | false }  -> { success, useDemo }
//   GET    /api/lab-units?code=<code>&cases=<case key>,<case key>...   units seen for that code in the basket's scope (case-scoped `ob`, read-only pool)
//                                    -> { success, code, units: [{ unit, count }] }  (count of results; a unit can be null for results without one)
// Audit rules (security.js): range.save, range.delete, range.settings. Permission: app:access, like the other case routes.
// The case engine reads ranges with getRangeConfig(pool) (cached; every save, delete and settings change clears the cache) -> { ranges, useDemo }.
// Self-test:  node range-routes.js --selftest

const LR = require('./lab-ranges');
const CS = require('./case-scope');
const { parseBasketInput } = require('./cases');

const SETTING_KEY = 'lab_ranges_use_demo';
const CONVERT_KEY = 'lab_ranges_convert';   // D1: unit conversion for judging, OFF unless the value is exactly 'true'
const MAX_ROWS = 2000, MAX_UNITS = 30;
const COLS = 'id, code, unit, sex, age_min, age_max, low, high, label, note, reviewed_by, reviewed_at';
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";

const numOrNull = v => (v === null || v === undefined ? null : Number(v));   // pg returns NUMERIC as text
const shapeRow = r => {
  const x = { id: r.id, code: r.code, unit: r.unit, sex: r.sex || null, ageMin: r.age_min === null ? null : Number(r.age_min), ageMax: r.age_max === null ? null : Number(r.age_max),
    low: numOrNull(r.low), high: numOrNull(r.high), label: r.label || null, note: r.note || null, reviewedBy: r.reviewed_by || null, reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null };
  x.appliesTo = LR.describe(x);
  return x;
};

// ---- the cached configuration the engine uses ----
let cache = null;   // { at, promise }
const clearRangeCache = () => { cache = null; };
async function loadRangeConfig(pool) {
  const [rows, setting, conv] = await Promise.all([
    pool.query(`SELECT ${COLS} FROM lab_ranges ORDER BY code, unit, sex NULLS FIRST, age_min NULLS FIRST, id LIMIT ${MAX_ROWS}`),
    pool.query('SELECT value FROM app_settings WHERE key = $1', [SETTING_KEY]),
    pool.query('SELECT value FROM app_settings WHERE key = $1', [CONVERT_KEY])
  ]);
  const v = setting.rows[0] && setting.rows[0].value, c = conv && conv.rows && conv.rows[0] && conv.rows[0].value;
  return { ranges: rows.rows.map(shapeRow), useDemo: !(v === 'false'), useConvert: c === 'true' };   // demo: anything but an explicit "false" keeps the default (on); convert: only an explicit "true" turns it on
}
// One load is shared by concurrent callers and kept for a short time; a save clears it at once.
function getRangeConfig(pool, ttlMs = 30000) {
  if (cache && Date.now() - cache.at < ttlMs) return cache.promise;
  const entry = { at: Date.now(), promise: null };
  entry.promise = loadRangeConfig(pool).catch(e => { if (cache === entry) cache = null; throw e; });
  cache = entry;
  return entry.promise;
}

// body -> { ok, error?, value, meta }
function parseBody(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { ok: false, error: 'Send a JSON object.' };
  const v = LR.validateRange({ code: b.code, unit: b.unit, low: b.low, high: b.high, sex: b.sex, ageMin: b.ageMin, ageMax: b.ageMax });
  if (!v.ok) return { ok: false, error: v.errors[0] };
  const text = (x, n) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, n) : null);
  let id = null;
  if (b.id !== undefined && b.id !== null) { id = Number(b.id); if (!Number.isInteger(id) || id < 1) return { ok: false, error: 'id must be a whole number.' }; }
  return { ok: true, value: v.value, id, meta: { label: text(b.label, 120), note: text(b.note, 500), reviewedBy: text(b.reviewedBy, 60) } };
}

function register(app, { pool } = {}) {
  if (!pool) throw new TypeError('pool is required');
  const logErr = (what, e) => { const l = app.locals.logger || console; if (l.error) l.error(what, e && e.message); };
  const bad = (res, m, code = 'BAD_REQUEST') => res.status(400).json({ success: false, error: m, code });
  const fail = (res, what, e) => { logErr(what, e); res.status(500).json({ success: false, error: 'The reference range request failed.', code: 'INTERNAL' }); };

  app.get('/api/lab-ranges', async (req, res) => {
    try {
      clearRangeCache();
      const cfg = await getRangeConfig(pool);
      res.json({ success: true, useDemo: cfg.useDemo, useConvert: cfg.useConvert, convertTable: LR.UNIT_CONVERT, ranges: cfg.ranges, demo: LR.RANGE_SEED.map(r => ({ ...r, appliesTo: LR.describe(r) })) });
    } catch (e) { fail(res, 'range list failed:', e); }
  });

  app.post('/api/lab-ranges', async (req, res) => {
    const p = parseBody(req.body); if (!p.ok) return bad(res, p.error);
    const { value: v, meta, id } = p, who = meta.reviewedBy;
    const args = [v.code, v.unit, v.sex, v.ageMin, v.ageMax, v.low, v.high, meta.label, meta.note, who];
    try {
      let row;
      if (id !== null) {
        const r = await pool.query(`UPDATE lab_ranges SET code = $1, unit = $2, sex = $3, age_min = $4, age_max = $5, low = $6, high = $7, label = $8, note = $9, reviewed_by = $10,
          reviewed_at = CASE WHEN $10::text IS NULL THEN NULL ELSE NOW() END, updated_at = NOW() WHERE id = $11 RETURNING ${COLS}`, [...args, id]);
        if (!r.rows.length) return res.status(404).json({ success: false, error: 'That range does not exist.', code: 'NOT_FOUND' });
        row = r.rows[0];
      } else {
        const r = await pool.query(`INSERT INTO lab_ranges (code, unit, sex, age_min, age_max, low, high, label, note, reviewed_by, reviewed_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $10::text IS NULL THEN NULL ELSE NOW() END)
          ON CONFLICT (code, unit, COALESCE(sex, ''), COALESCE(age_min, -1), COALESCE(age_max, -1))
          DO UPDATE SET low = EXCLUDED.low, high = EXCLUDED.high, label = EXCLUDED.label, note = EXCLUDED.note, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at, updated_at = NOW()
          RETURNING ${COLS}`, args);
        row = r.rows[0];
      }
      clearRangeCache();
      res.json({ success: true, range: shapeRow(row) });
    } catch (e) {
      if (e && e.code === '23505') return res.status(409).json({ success: false, error: 'A range for that code, unit, sex and age band already exists.', code: 'DUPLICATE_RANGE' });
      fail(res, 'range save failed:', e);
    }
  });

  app.delete('/api/lab-ranges/:id', async (req, res) => {
    const id = /^[0-9]{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
    if (!id) return bad(res, 'id must be a whole number.');
    try {
      const r = await pool.query('DELETE FROM lab_ranges WHERE id = $1', [id]);
      clearRangeCache();
      if (!r.rowCount) return res.status(404).json({ success: false, error: 'That range does not exist.', code: 'NOT_FOUND' });
      res.json({ success: true });
    } catch (e) { fail(res, 'range delete failed:', e); }
  });

  app.post('/api/lab-ranges/settings', async (req, res) => {
    const b = req.body, isB = x => typeof x === 'boolean';
    if (!b || typeof b !== 'object' || Array.isArray(b) || (b.useDemo === undefined && b.useConvert === undefined) || (b.useDemo !== undefined && !isB(b.useDemo)) || (b.useConvert !== undefined && !isB(b.useConvert))) return bad(res, 'Send useDemo and/or useConvert, each true or false.');
    const up = 'INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()';
    try {
      if (b.useDemo !== undefined) await pool.query(up, [SETTING_KEY, String(b.useDemo)]);
      if (b.useConvert !== undefined) await pool.query(up, [CONVERT_KEY, String(b.useConvert)]);
      clearRangeCache();
      const out = { success: true }; if (b.useDemo !== undefined) out.useDemo = b.useDemo; if (b.useConvert !== undefined) out.useConvert = b.useConvert;
      res.json(out);
    } catch (e) { fail(res, 'range settings failed:', e); }
  });

  // D2: ranges as CSV. GET /api/lab-ranges/export.csv (add ?demo=1 to include the demo rows too); POST /api/lab-ranges/import { csv, save?: true, reviewedBy? }.
  // Without save: a preview only (each row valid or not, new or replacing, nothing is written). With save: all rows are written in ONE statement, and only when every row is valid.
  const variantKey = v => [v.code, String(v.unit).toLowerCase(), v.sex || '', v.ageMin === null || v.ageMin === undefined ? -1 : v.ageMin, v.ageMax === null || v.ageMax === undefined ? -1 : v.ageMax].join('|');
  app.get('/api/lab-ranges/export.csv', async (req, res) => {
    try {
      clearRangeCache();
      const cfg = await getRangeConfig(pool), list = cfg.ranges.map(r => ({ code: r.code, unit: r.unit, low: r.low, high: r.high, sex: r.sex, ageMin: r.ageMin, ageMax: r.ageMax, note: r.note }));
      if (req.query && req.query.demo === '1') for (const d of LR.RANGE_SEED) list.push({ code: d.code, unit: d.unit, low: d.low, high: d.high, sex: d.sex, ageMin: d.ageMin, ageMax: d.ageMax, note: d.note });
      res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="reference-ranges.csv"').set('Cache-Control', 'no-store').send(LR.rangesToCsv(list));
    } catch (e) { fail(res, 'range export failed:', e); }
  });
  app.post('/api/lab-ranges/import', async (req, res) => {
    const b = req.body;
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.csv !== 'string') return bad(res, 'Send { csv: "..." }.');
    if (b.save !== undefined && typeof b.save !== 'boolean') return bad(res, 'save must be true or false.');
    const parsed = LR.parseRangesCsv(b.csv);
    if (parsed.errors.length) return bad(res, parsed.errors[0], 'BAD_CSV');
    const who = typeof b.reviewedBy === 'string' && b.reviewedBy.trim() ? b.reviewedBy.trim().slice(0, 60) : null;
    try {
      clearRangeCache();
      const cfg = await getRangeConfig(pool), have = new Set(cfg.ranges.map(r => variantKey(r)));
      const rows = parsed.rows.map(r => ({ line: r.line, ok: r.ok, errors: r.errors, value: r.value, note: r.note, action: r.ok ? (have.has(variantKey(r.value)) ? 'replace' : 'add') : 'skip', appliesTo: r.ok ? LR.describe(r.value) : null }));
      const summary = { rows: rows.length, valid: rows.filter(r => r.ok).length, invalid: rows.filter(r => !r.ok).length, add: rows.filter(r => r.action === 'add').length, replace: rows.filter(r => r.action === 'replace').length };
      if (b.save !== true) return res.json({ success: true, saved: false, summary, rows });
      if (summary.invalid) return res.status(400).json({ success: false, error: 'Nothing was saved: fix the rows marked invalid first.', code: 'BAD_CSV', summary, rows });
      const ok = parsed.rows.map(r => r.value), col = k => ok.map(v => v[k]);
      await pool.query(`INSERT INTO lab_ranges (code, unit, sex, age_min, age_max, low, high, note, reviewed_by, reviewed_at)
        SELECT t.code, t.unit, t.sex, t.age_min, t.age_max, t.low, t.high, t.note, $9::text, CASE WHEN $9::text IS NULL THEN NULL ELSE NOW() END
        FROM unnest($1::text[], $2::text[], $3::text[], $4::int[], $5::int[], $6::numeric[], $7::numeric[], $8::text[]) AS t(code, unit, sex, age_min, age_max, low, high, note)
        ON CONFLICT (code, unit, COALESCE(sex, ''), COALESCE(age_min, -1), COALESCE(age_max, -1))
        DO UPDATE SET low = EXCLUDED.low, high = EXCLUDED.high, note = EXCLUDED.note, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at, updated_at = NOW()`,
        [col('code'), col('unit'), col('sex'), col('ageMin'), col('ageMax'), col('low'), col('high'), parsed.rows.map(r => r.note), who]);
      clearRangeCache();
      res.json({ success: true, saved: true, summary, rows });
    } catch (e) { fail(res, 'range import failed:', e); }
  });

  // Units seen for one code in the basket's scope: case-scoped `ob`, read-only pool, the code is a parameter.
  app.get('/api/lab-units', async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    if (!/^[A-Za-z0-9._:-]{1,100}$/.test(code)) return bad(res, 'code is required (letters, digits, . _ : -).');
    const keys = typeof req.query.cases === 'string' ? req.query.cases.split(',').map(x => x.trim()).filter(Boolean) : [];
    const basket = parseBasketInput({ keys }); if (basket.error) return bad(res, basket.error);
    try {
      const db = app.locals.readonly && app.locals.readonly.pool ? app.locals.readonly.pool : pool;
      const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && /^[a-z0-9_]{1,30}$/.test(x));
      if (!CS.scopeSuffixes(basket.scope, names).length) return res.status(404).json({ success: false, error: 'That batch or group does not exist.', code: 'SCOPE_NOT_FOUND' });
      const v = CS.buildScopedViews(basket.scope, names, basket.patientIds, { aliases: ['ob'] });
      const r = await db.query(`${v.with} SELECT unit, COUNT(*)::int AS n FROM ob WHERE code = $2 GROUP BY unit ORDER BY n DESC, unit LIMIT ${MAX_UNITS}`, [...v.params, code]);
      res.json({ success: true, code, units: r.rows.map(x => ({ unit: x.unit === null || x.unit === '' ? null : String(x.unit).slice(0, 40), count: x.n })) });
    } catch (e) { fail(res, 'lab units failed:', e); }
  });
}

module.exports = { SETTING_KEY, shapeRow, parseBody, loadRangeConfig, getRangeConfig, clearRangeCache, register };

module.exports.selftest = async () => {
  const assert = require('assert');
  // parseBody
  assert.ok(!parseBody(null).ok && !parseBody([]).ok);
  assert.ok(!parseBody({ code: '718-7', unit: '', low: 1, high: 2 }).ok);
  assert.ok(!parseBody({ code: '718-7', unit: 'g/dL', low: 5, high: 2 }).ok);
  assert.ok(!parseBody({ code: '718-7', unit: 'g/dL', low: 1, high: 2, id: 'x' }).ok);
  const ok = parseBody({ code: '718-7', unit: 'g/dL', low: '12', high: 15.5, sex: 'female', ageMin: 18, label: ' Hb ', reviewedBy: ' Dr A ', id: 4 });
  assert.ok(ok.ok); assert.deepStrictEqual(ok.value, { code: '718-7', unit: 'g/dL', low: 12, high: 15.5, sex: 'F', ageMin: 18, ageMax: null }); assert.strictEqual(ok.id, 4);
  assert.strictEqual(ok.meta.label, 'Hb'); assert.strictEqual(ok.meta.reviewedBy, 'Dr A');
  // shapeRow turns NUMERIC text into numbers and says whom the range applies to
  const row = shapeRow({ id: 1, code: '718-7', unit: 'g/dL', sex: 'F', age_min: 18, age_max: null, low: '12.0', high: '15.5', label: null, note: null, reviewed_by: null, reviewed_at: null });
  assert.strictEqual(row.low, 12); assert.strictEqual(row.appliesTo, 'women 18+'); assert.strictEqual(row.reviewedBy, null);
  // config load, cache and clearing, with a fake pool
  let calls = 0;
  const pool = { query: async (sql, args) => { calls++; return /lab_ranges/.test(sql) ? { rows: [{ id: 1, code: '718-7', unit: 'g/dL', sex: null, age_min: null, age_max: null, low: '12', high: '17.5', label: null, note: null, reviewed_by: null, reviewed_at: null }] } : { rows: args && args[0] === SETTING_KEY ? [{ value: 'false' }] : [] }; } };
  clearRangeCache();
  const a = await getRangeConfig(pool), n1 = calls; await getRangeConfig(pool);
  assert.strictEqual(a.useDemo, false); assert.strictEqual(a.ranges[0].low, 12); assert.strictEqual(calls, n1, 'second call is served from the cache');
  clearRangeCache(); await getRangeConfig(pool); assert.ok(calls > n1, 'cleared cache reloads');
  const none = { query: async sql => ({ rows: /lab_ranges/.test(sql) ? [] : [] }) }; clearRangeCache();
  assert.strictEqual((await getRangeConfig(none)).useDemo, true, 'no setting = demo defaults on'); clearRangeCache();
  // routes: a tiny fake app
  const routes = {}, fakeApp = { locals: {}, get: (p, h) => { routes['GET ' + p] = h; }, post: (p, h) => { routes['POST ' + p] = h; }, delete: (p, h) => { routes['DELETE ' + p] = h; } };
  const sent = [];
  const sql = [];
  const rpool = { query: async (s, a) => { sql.push([s, a]); if (/^INSERT INTO lab_ranges/.test(s)) return { rows: [{ id: 9, code: a[0], unit: a[1], sex: a[2], age_min: a[3], age_max: a[4], low: a[5], high: a[6], label: a[7], note: a[8], reviewed_by: a[9], reviewed_at: a[9] ? new Date() : null }] }; if (/^DELETE/.test(s)) return { rowCount: a[0] === 9 ? 1 : 0 }; return { rows: [] }; } };
  register(fakeApp, { pool: rpool });
  const mk = () => { const r = { code: 200, body: null, status(c) { r.code = c; return r; }, json(b) { r.body = b; sent.push(r); return r; } }; return r; };
  let r = mk(); await routes['POST /api/lab-ranges']({ body: { code: '718-7', unit: 'g/dL', low: 12, high: 15.5, sex: 'F', ageMin: 18, reviewedBy: 'Dr A' } }, r);
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.range.appliesTo, 'women 18+'); assert.ok(/ON CONFLICT/.test(sql[0][0]) && !/718-7/.test(sql[0][0]), 'values are parameters, never pasted into the SQL');
  r = mk(); await routes['POST /api/lab-ranges']({ body: { code: '718-7', unit: 'g/dL', low: 20, high: 15 } }, r); assert.strictEqual(r.code, 400);
  r = mk(); await routes['DELETE /api/lab-ranges/:id']({ params: { id: '9' } }, r); assert.strictEqual(r.code, 200);
  r = mk(); await routes['DELETE /api/lab-ranges/:id']({ params: { id: '8' } }, r); assert.strictEqual(r.code, 404);
  r = mk(); await routes['DELETE /api/lab-ranges/:id']({ params: { id: '1; DROP TABLE x' } }, r); assert.strictEqual(r.code, 400);
  r = mk(); await routes['POST /api/lab-ranges/settings']({ body: { useDemo: 'no' } }, r); assert.strictEqual(r.code, 400);
  r = mk(); await routes['POST /api/lab-ranges/settings']({ body: { useDemo: false } }, r); assert.strictEqual(r.body.useDemo, false);
  r = mk(); await routes['GET /api/lab-units']({ query: { code: "x'; DROP TABLE y", cases: 'batch:demo/p1' } }, r); assert.strictEqual(r.code, 400);
  r = mk(); await routes['GET /api/lab-units']({ query: { code: '718-7', cases: '' } }, r); assert.strictEqual(r.code, 400);
  const dup = { query: async () => { const e = new Error('dup'); e.code = '23505'; throw e; } }, app2 = { locals: {}, get() {}, post: (p, h) => { routes['2 ' + p] = h; }, delete() {} };
  register(app2, { pool: dup }); r = mk(); await routes['2 /api/lab-ranges']({ body: { code: '718-7', unit: 'g/dL', low: 1, high: 2, id: 3 } }, r); assert.strictEqual(r.code, 409);
  console.log('range-routes selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
