'use strict';
// Patient Data Explorer API (tracker row C2a): the list of patients in one batch or batch group, with filters and paging.
// Columns: id, batch, gender, age in years (C2a) and per-patient richness (C2b): record counts per domain, date range, coded / dated /
// narrative %, and a mode-fit flag per mode. The full record arrives in C2c.
//   GET /api/explorer/patients?batchId=<name> | batchGroup=<base>  &q &concept &gender &ageMin &ageMax &hasDates &hasCodes &sort &limit &offset
// Privacy: birth_date and json_content are never returned (age in whole years only; json_content is only tested for a narrative or a name match). Reads go through the read-only pool.
// Every value from the request is parsed here first and then travels as a bound parameter; the only text built into the SQL is
// table names, from batch suffixes that exist AND pass the suffix rule. The audit record (phi.list, with the query string) is
// written by the audit rule in security.js, which runs before this handler.
// Self-test:  node explorer.js --selftest

const C = require('./case-scope');
const MAX_LIMIT = 200, DEFAULT_LIMIT = 50, MAX_OFFSET = 1000000, MAX_Q = 64;
const GENDERS = ['male', 'female', 'other', 'unknown'], SORTS = ['id', 'richness'];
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
  const f = { scope, q: null, concept: null, gender: null, ageMin: null, ageMax: null, hasDates: null, hasCodes: null, sort: 'id', limit: DEFAULT_LIMIT, offset: 0 };
  const q = one(qs.q);
  if (q !== undefined) { const t = q.trim(); if (t.length > MAX_Q) return { error: `q can be at most ${MAX_Q} characters.` }; f.q = t || null; }
  const cpt = one(qs.concept);
  if (cpt !== undefined) { const t = cpt.trim(); if (t.length > MAX_Q) return { error: `concept can be at most ${MAX_Q} characters.` }; f.concept = t || null; }
  for (const name of ['hasDates', 'hasCodes']) { const v = one(qs[name]); if (v === undefined) continue; if (v !== 'true' && v !== 'false') return { error: `${name} must be true or false.` }; f[name] = v === 'true'; }
  const so = one(qs.sort); if (so !== undefined) { if (!SORTS.includes(so)) return { error: `sort must be one of ${SORTS.join(', ')}.` }; f.sort = so; }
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

// One row per record, per domain: [alias, table, code column or null, date column or null, end-date column or null, own text column or null]
const DOMAINS = [['dx', 'fhir_diagnosis', 'code', 'onset_date', null, null], ['ob', 'fhir_observation', 'code', 'effective_date', null, null],
  ['rx', 'fhir_medication', 'medication_code', 'prescribed_date', null, null], ['pr', 'fhir_procedure', 'code', 'performed_date', null, null],
  ['im', 'fhir_immunization', 'vaccine_code', 'occurrence_date', null, null], ['en', 'fhir_encounter', null, 'start_date', 'end_date', null],
  ['al', 'fhir_allergy', null, null, null, 'substance']];
const CODABLE = ['dx', 'ob', 'rx', 'pr', 'im'];
const NARR = "COALESCE(json_content->'text'->>'div', '')";

// suffixes: batch suffixes the scope covers (already filtered by the caller). Returns { sql, params }.
function buildListSql(suffixes, f) {
  if (!Array.isArray(suffixes) || !suffixes.length || !suffixes.every(s => typeof s === 'string' && SUFFIX_RE.test(s))) throw new Error('Invalid batch suffix');
  const params = [], where = [];
  const add = v => { params.push(v); return '$' + params.length; };
  if (f.q) where.push(`patient_id ILIKE ${add('%' + likeEscape(f.q) + '%')} ESCAPE '\\'`);
  if (f.gender) where.push(`LOWER(gender) = ${add(f.gender)}`);
  if (f.ageMin != null) where.push(`age_years >= ${add(f.ageMin)}`);
  if (f.ageMax != null) where.push(`age_years <= ${add(f.ageMax)}`);
  if (f.hasDates !== null && f.hasDates !== undefined) where.push(f.hasDates ? 'dated > 0' : 'dated = 0');
  if (f.hasCodes !== null && f.hasCodes !== undefined) where.push(f.hasCodes ? 'coded > 0' : 'coded = 0');
  let hit = 'FALSE';
  if (f.concept) {
    const exact = add(f.concept.toLowerCase()), like = add('%' + likeEscape(f.concept) + '%');
    hit = d => '(' + [d[2] ? `LOWER(${d[2]}) = ${exact}` : null, d[5] ? `${d[5]} ILIKE ${like} ESCAPE '\\'` : null, `${NARR} ILIKE ${like} ESCAPE '\\'`].filter(Boolean).join(' OR ') + ')';
    where.push('concept_hit');
  }
  const rec = [];
  for (const s of suffixes) for (const d of DOMAINS) {
    const dt = d[3] ? `(${d[3]})::date` : 'NULL::date', hi = d[4] ? `(${d[4]})::date` : 'NULL::date';
    rec.push(`SELECT patient_id, '${s}'::text AS batch, '${d[0]}'::text AS dom, ${d[2] ? `COALESCE(${d[2]}, '') <> ''` : 'FALSE'} AS has_code, ${d[3] ? `${d[3]} IS NOT NULL` : 'FALSE'} AS has_date, ` +
      `${NARR} <> '' AS has_text, ${dt} AS dt, ${hi} AS dt_hi, ${typeof hit === 'function' ? hit(d) : 'FALSE'} AS hit FROM "${d[1]}_${s}"`);
  }
  const cnt = a => `COUNT(*) FILTER (WHERE dom = '${a}')`;
  const agg = `SELECT patient_id, batch, ${DOMAINS.map(d => `${cnt(d[0])} AS n_${d[0]}`).join(', ')}, ` +
    `COUNT(*) FILTER (WHERE dom IN (${CODABLE.map(c => `'${c}'`).join(', ')})) AS codable, COUNT(*) FILTER (WHERE has_code) AS coded, ` +
    `COUNT(*) FILTER (WHERE dom <> 'al') AS datable, COUNT(*) FILTER (WHERE has_date) AS dated, COUNT(*) AS n_records, COUNT(*) FILTER (WHERE has_text) AS texted, ` +
    `COUNT(*) FILTER (WHERE has_code AND has_date) AS coded_dated, to_char(MIN(dt), 'YYYY-MM-DD') AS first_date, to_char(MAX(COALESCE(dt_hi, dt)), 'YYYY-MM-DD') AS last_date, ` +
    `BOOL_OR(hit) AS concept_hit FROM (${rec.join(' UNION ALL ')}) r GROUP BY patient_id, batch`;
  const pats = suffixes.map(s => `SELECT patient_id, gender, birth_date, '${s}'::text AS batch FROM "fhir_patient_${s}"`).join(' UNION ALL ');
  const z = c => `COALESCE(a.${c}, 0) AS ${c}`;
  const cols = ['n_dx', 'n_ob', 'n_rx', 'n_pr', 'n_im', 'n_en', 'n_al', 'codable', 'coded', 'datable', 'dated', 'n_records', 'texted', 'coded_dated'];
  const sql = `SELECT patient_id, gender, age_years, batch, n_ids > 1 AS in_multiple_batches, ${cols.join(', ')}, first_date, last_date, COUNT(*) OVER () AS total FROM (` +
    `SELECT p.patient_id, p.gender, p.batch, CASE WHEN p.birth_date IS NULL THEN NULL ELSE date_part('year', age(CURRENT_DATE, p.birth_date))::int END AS age_years, ` +
    `COUNT(*) OVER (PARTITION BY p.patient_id) AS n_ids, ${cols.map(z).join(', ')}, a.first_date, a.last_date, COALESCE(a.concept_hit, FALSE) AS concept_hit ` +
    `FROM (${pats}) p LEFT JOIN (${agg}) a ON a.patient_id = p.patient_id AND a.batch = p.batch) t` +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    ` ORDER BY ${f.sort === 'richness' ? 'n_records DESC, ' : ''}patient_id, batch LIMIT ${add(f.limit)} OFFSET ${add(f.offset)}`;
  return { sql, params };
}

const pct = (a, b) => (Number(b) > 0 ? Math.round(Number(a) / Number(b) * 100) : null);
function shapeRows(rows, scope) {
  return rows.map(r => {
    const ok = C.validPatientId(r.patient_id), n = k => Number(r[k] || 0);
    return { caseKey: ok ? C.caseKey(scope, r.patient_id) : null, patientId: r.patient_id, batch: r.batch, gender: r.gender || null,
      ageYears: r.age_years === null || r.age_years === undefined ? null : Number(r.age_years), inMultipleBatches: !!r.in_multiple_batches, basketable: ok,
      counts: { conditions: n('n_dx'), medications: n('n_rx'), labs: n('n_ob'), encounters: n('n_en'), allergies: n('n_al'), procedures: n('n_pr'), immunizations: n('n_im'), records: n('n_records') },
      dateRange: { first: r.first_date || null, last: r.last_date || null },
      codedPct: pct(r.coded, r.codable), datedPct: pct(r.dated, r.datable), narrativePct: pct(r.texted, r.n_records),
      modeFit: { v1: n('texted') > 0, v2: n('coded') > 0, v4: n('coded_dated') > 0 } };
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

module.exports = { MAX_LIMIT, DEFAULT_LIMIT, DOMAINS, parseListQuery, buildListSql, shapeRows, register };

module.exports.selftest = () => {
  const assert = require('assert'), M = module.exports;
  let f = M.parseListQuery({ batchId: 'Demo 1' }); assert.deepStrictEqual(f, { scope: 'batch:demo_1', q: null, concept: null, gender: null, ageMin: null, ageMax: null, hasDates: null, hasCodes: null, sort: 'id', limit: 50, offset: 0 });
  f = M.parseListQuery({ batchGroup: 'demo', q: ' p1 ', gender: 'Female', ageMin: '18', ageMax: '65', limit: '10', offset: '20' });
  assert.deepStrictEqual(f, { scope: 'group:demo', q: 'p1', concept: null, gender: 'female', ageMin: 18, ageMax: 65, hasDates: null, hasCodes: null, sort: 'id', limit: 10, offset: 20 });
  f = M.parseListQuery({ batchId: 'a', concept: ' 44054006 ', hasDates: 'true', hasCodes: 'false', sort: 'richness' }); assert.deepStrictEqual([f.concept, f.hasDates, f.hasCodes, f.sort], ['44054006', true, false, 'richness']);
  for (const q of [{ batchId: 'a', hasDates: 'yes' }, { batchId: 'a', hasCodes: '1' }, { batchId: 'a', sort: 'name' }, { batchId: 'a', concept: 'x'.repeat(65) }, {}, { batchId: 'a', batchGroup: 'b' }, { batchId: '___' }, { batchId: ['a', 'b'] }, { batchId: 'a', gender: 'x' }, { batchId: 'a', ageMin: '-1' }, { batchId: 'a', ageMin: '131' },
    { batchId: 'a', ageMin: '50', ageMax: '40' }, { batchId: 'a', limit: '0' }, { batchId: 'a', limit: '201' }, { batchId: 'a', limit: '1e2' }, { batchId: 'a', offset: '1000001' }, { batchId: 'a', q: 'x'.repeat(65) }, { batchId: 'a', q: ['x'] }])
    assert.ok(M.parseListQuery(q).error, JSON.stringify(q));
  const evil = "p1'; DROP TABLE fhir_patient_demo;--";
  const b = M.buildListSql(['demo', 'demo_2'], { q: evil, gender: 'male', ageMin: 1, ageMax: 9, limit: 5, offset: 0 });
  assert.ok(!b.sql.includes('DROP') && !b.sql.includes('p1'), 'values are never in the SQL'); assert.strictEqual(b.params.length, 6); assert.ok(!/concept_hit/.test(b.sql.split(' WHERE ')[1] || ''), 'no concept filter unless asked'); assert.strictEqual(b.params[0], '%' + evil.replace(/_/g, '\\_') + '%');
  assert.ok(b.sql.includes('"fhir_patient_demo_2"') && b.sql.startsWith('SELECT patient_id, gender, age_years, batch,') && !/json_content[^-]/.test(b.sql.slice(0, b.sql.indexOf(' FROM (')).replace(/COALESCE\(json_content/g, '')) && /LIMIT \$5 OFFSET \$6/.test(b.sql));
  const cs = M.buildListSql(['d'], { concept: "E11.9'; DROP--", hasDates: true, hasCodes: false, sort: 'richness', limit: 1, offset: 0 });
  assert.ok(!/DROP|E11/.test(cs.sql) && cs.params[0] === "e11.9'; drop--" && /WHERE dated > 0 AND coded = 0 AND concept_hit ORDER BY n_records DESC/.test(cs.sql), cs.sql.slice(-160));
  assert.ok(!/ILIKE \$\d+ ESCAPE '\\' OR/.test(M.buildListSql(['d'], { limit: 1, offset: 0 }).sql), 'no concept tests without a concept');
  assert.strictEqual(M.buildListSql(['d'], { q: '50%_\\', limit: 1, offset: 0 }).params[0], '%50\\%\\_\\\\%');
  for (const s of [[], null, ['x"; DROP'], ['A'], ['x'.repeat(31)], [5]]) assert.throws(() => M.buildListSql(s, { limit: 1, offset: 0 }), /suffix/);
  const full = { patient_id: 'p1', gender: 'male', age_years: 40, batch: 'd', in_multiple_batches: false, n_dx: '2', n_ob: '5', n_rx: '1', n_en: '1', n_al: '0', n_pr: '0', n_im: '0', codable: '8', coded: '6', datable: '9', dated: '9', n_records: '9', texted: '3', coded_dated: '6', first_date: '2020-01-02', last_date: '2025-06-30' };
  const rows = M.shapeRows([full, { patient_id: 'bad id', gender: null, age_years: null, batch: 'd' }], 'batch:d');
  assert.deepStrictEqual(rows[0], { caseKey: 'batch:d/p1', patientId: 'p1', batch: 'd', gender: 'male', ageYears: 40, inMultipleBatches: false, basketable: true,
    counts: { conditions: 2, medications: 1, labs: 5, encounters: 1, allergies: 0, procedures: 0, immunizations: 0, records: 9 }, dateRange: { first: '2020-01-02', last: '2025-06-30' },
    codedPct: 75, datedPct: 100, narrativePct: 33, modeFit: { v1: true, v2: true, v4: true } });
  assert.ok(rows[1].caseKey === null && rows[1].basketable === false && rows[1].ageYears === null && rows[1].codedPct === null && rows[1].datedPct === null && rows[1].narrativePct === null);
  assert.deepStrictEqual(rows[1].modeFit, { v1: false, v2: false, v4: false }); assert.deepStrictEqual(rows[1].dateRange, { first: null, last: null });
  const tx = M.shapeRows([{ ...full, coded: '0', coded_dated: '0', texted: '9' }], 'batch:d')[0].modeFit; assert.deepStrictEqual(tx, { v1: true, v2: false, v4: false });
  const nd = M.shapeRows([{ ...full, dated: '0', coded_dated: '0' }], 'batch:d')[0].modeFit; assert.deepStrictEqual(nd, { v1: true, v2: true, v4: false });
  console.log('explorer.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
