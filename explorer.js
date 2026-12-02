'use strict';
// Patient Data Explorer API (tracker row C2a): the list of patients in one batch or batch group, with filters and paging.
// Basic columns only (id, batch, gender, age in years). Richness counts arrive in C2b, the full record in C2c.
//   GET /api/explorer/patients?batchId=<name> | batchGroup=<base>  &q &gender &ageMin &ageMax &limit &offset
// Privacy: birth_date and json_content are never returned (age in whole years only). Reads go through the read-only pool.
// Every value from the request is parsed here first and then travels as a bound parameter; the only text built into the SQL is
// table names, from batch suffixes that exist AND pass the suffix rule. The audit record (phi.list, with the query string) is
// written by the audit rule in security.js, which runs before this handler.
// Self-test:  node explorer.js --selftest

const C = require('./case-scope');
const MAX_LIMIT = 200, DEFAULT_LIMIT = 50, MAX_OFFSET = 1000000, MAX_Q = 64;
const GENDERS = ['male', 'female', 'other', 'unknown'];
const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const one = v => (v === undefined || v === '' ? undefined : v);

// Returns { error } (a readable string) or the clean filter object. Never throws.
function parseListQuery(query) {
  const qs = query || {};
  for (const k of Object.keys(qs)) if (typeof qs[k] !== 'string') return { error: `Parameter ${k} must be given once, as text.` };
  const batchId = one(qs.batchId), batchGroup = one(qs.batchGroup);
  if ((batchId === undefined) === (batchGroup === undefined)) return { error: 'Give exactly one of batchId or batchGroup.' };
  const scope = C.toScopeKey((batchId !== undefined ? 'batch:' : 'group:') + (batchId !== undefined ? batchId : batchGroup));
  if (!scope) return { error: 'That batch or group name is not valid.' };
  const f = { scope, q: null, gender: null, ageMin: null, ageMax: null, limit: DEFAULT_LIMIT, offset: 0 };
  const q = one(qs.q);
  if (q !== undefined) { const t = q.trim(); if (t.length > MAX_Q) return { error: `q can be at most ${MAX_Q} characters.` }; f.q = t || null; }
  const g = one(qs.gender);
  if (g !== undefined) { const t = g.trim().toLowerCase(); if (!GENDERS.includes(t)) return { error: `gender must be one of ${GENDERS.join(', ')}.` }; f.gender = t; }
  const num = (name, max, min = 0) => { const v = one(qs[name]); if (v === undefined) return null; if (!/^\d{1,7}$/.test(v) || +v < min || +v > max) return { bad: `${name} must be a whole number from ${min} to ${max}.` }; return { n: +v }; };
  for (const [name, max, min] of [['ageMin', 130, 0], ['ageMax', 130, 0], ['limit', MAX_LIMIT, 1], ['offset', MAX_OFFSET, 0]]) {
    const r = num(name, max, min); if (r && r.bad) return { error: r.bad }; if (r) f[name] = r.n;
  }
  if (f.ageMin !== null && f.ageMax !== null && f.ageMin > f.ageMax) return { error: 'ageMin cannot be above ageMax.' };
  return f;
}

const likeEscape = s => s.replace(/[\\%_]/g, m => '\\' + m);

// suffixes: batch suffixes the scope covers (already filtered by the caller). Returns { sql, params }.
function buildListSql(suffixes, f) {
  if (!Array.isArray(suffixes) || !suffixes.length || !suffixes.every(s => typeof s === 'string' && SUFFIX_RE.test(s))) throw new Error('Invalid batch suffix');
  const params = [], where = [];
  const add = v => { params.push(v); return '$' + params.length; };
  if (f.q) where.push(`patient_id ILIKE ${add('%' + likeEscape(f.q) + '%')} ESCAPE '\\'`);
  if (f.gender) where.push(`LOWER(gender) = ${add(f.gender)}`);
  if (f.ageMin !== null) where.push(`age_years >= ${add(f.ageMin)}`);
  if (f.ageMax !== null) where.push(`age_years <= ${add(f.ageMax)}`);
  const union = suffixes.map(s => `SELECT patient_id, gender, birth_date, '${s}'::text AS batch FROM "fhir_patient_${s}"`).join(' UNION ALL ');
  const sql = `SELECT patient_id, gender, age_years, batch, n_ids > 1 AS in_multiple_batches, COUNT(*) OVER () AS total FROM (` +
    `SELECT patient_id, gender, batch, CASE WHEN birth_date IS NULL THEN NULL ELSE date_part('year', age(CURRENT_DATE, birth_date))::int END AS age_years, ` +
    `COUNT(*) OVER (PARTITION BY patient_id) AS n_ids FROM (${union}) u) t` +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    ` ORDER BY patient_id, batch LIMIT ${add(f.limit)} OFFSET ${add(f.offset)}`;
  return { sql, params };
}

function shapeRows(rows, scope) {
  return rows.map(r => {
    const ok = C.validPatientId(r.patient_id);
    return { caseKey: ok ? C.caseKey(scope, r.patient_id) : null, patientId: r.patient_id, batch: r.batch, gender: r.gender || null,
      ageYears: r.age_years === null || r.age_years === undefined ? null : Number(r.age_years), inMultipleBatches: !!r.in_multiple_batches, basketable: ok };
  });
}

function register(app, { pool } = {}) {
  const db = () => (app.locals.readonly && app.locals.readonly.pool) || pool;
  app.get('/api/explorer/patients', async (req, res) => {
    const f = parseListQuery(req.query);
    if (f.error) return res.status(400).json({ success: false, error: f.error });
    try {
      const names = await db().query("SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1");
      const suffixes = C.scopeSuffixes(f.scope, names.rows.map(r => r.suffix).filter(s => typeof s === 'string' && SUFFIX_RE.test(s)));
      if (!suffixes.length) return res.status(404).json({ success: false, error: 'No such batch or group.' });
      const { sql, params } = buildListSql(suffixes, f);
      const r = await db().query(sql, params);
      res.json({ success: true, scope: f.scope, batches: suffixes, total: r.rows.length ? Number(r.rows[0].total) : 0, limit: f.limit, offset: f.offset, patients: shapeRows(r.rows, f.scope) });
    } catch (err) {
      (app.locals.logger || console).error && (app.locals.logger || console).error('explorer list failed:', err.message);
      res.status(500).json({ success: false, error: 'The patient list could not be read.' });
    }
  });
}

module.exports = { MAX_LIMIT, DEFAULT_LIMIT, parseListQuery, buildListSql, shapeRows, register };

module.exports.selftest = () => {
  const assert = require('assert'), M = module.exports;
  let f = M.parseListQuery({ batchId: 'Demo 1' }); assert.deepStrictEqual(f, { scope: 'batch:demo_1', q: null, gender: null, ageMin: null, ageMax: null, limit: 50, offset: 0 });
  f = M.parseListQuery({ batchGroup: 'demo', q: ' p1 ', gender: 'Female', ageMin: '18', ageMax: '65', limit: '10', offset: '20' });
  assert.deepStrictEqual(f, { scope: 'group:demo', q: 'p1', gender: 'female', ageMin: 18, ageMax: 65, limit: 10, offset: 20 });
  for (const q of [{}, { batchId: 'a', batchGroup: 'b' }, { batchId: '___' }, { batchId: ['a', 'b'] }, { batchId: 'a', gender: 'x' }, { batchId: 'a', ageMin: '-1' }, { batchId: 'a', ageMin: '131' },
    { batchId: 'a', ageMin: '50', ageMax: '40' }, { batchId: 'a', limit: '0' }, { batchId: 'a', limit: '201' }, { batchId: 'a', limit: '1e2' }, { batchId: 'a', offset: '1000001' }, { batchId: 'a', q: 'x'.repeat(65) }, { batchId: 'a', q: ['x'] }])
    assert.ok(M.parseListQuery(q).error, JSON.stringify(q));
  const evil = "p1'; DROP TABLE fhir_patient_demo;--";
  const b = M.buildListSql(['demo', 'demo_2'], { q: evil, gender: 'male', ageMin: 1, ageMax: 9, limit: 5, offset: 0 });
  assert.ok(!b.sql.includes('DROP') && !b.sql.includes('p1'), 'values are never in the SQL'); assert.strictEqual(b.params.length, 6); assert.strictEqual(b.params[0], '%' + evil.replace(/_/g, '\\_') + '%');
  assert.ok(b.sql.includes('"fhir_patient_demo_2"') && b.sql.startsWith('SELECT patient_id, gender, age_years, batch,') && !/json_content/.test(b.sql) && /LIMIT \$5 OFFSET \$6/.test(b.sql));
  assert.strictEqual(M.buildListSql(['d'], { q: '50%_\\', limit: 1, offset: 0 }).params[0], '%50\\%\\_\\\\%');
  for (const s of [[], null, ['x"; DROP'], ['A'], ['x'.repeat(31)], [5]]) assert.throws(() => M.buildListSql(s, { limit: 1, offset: 0 }), /suffix/);
  const rows = M.shapeRows([{ patient_id: 'p1', gender: 'male', age_years: 40, batch: 'd', in_multiple_batches: false }, { patient_id: 'bad id', gender: null, age_years: null, batch: 'd' }], 'batch:d');
  assert.deepStrictEqual(rows[0], { caseKey: 'batch:d/p1', patientId: 'p1', batch: 'd', gender: 'male', ageYears: 40, inMultipleBatches: false, basketable: true });
  assert.ok(rows[1].caseKey === null && rows[1].basketable === false && rows[1].ageYears === null);
  console.log('explorer.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
