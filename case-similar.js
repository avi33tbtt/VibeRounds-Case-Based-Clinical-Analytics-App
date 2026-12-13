'use strict';
// Similar patients, server (tracker row L10). For each case in the basket: how many OTHER patients in the same batch scope are alike, and what
// happened to them. Unadjusted: a plain match on four facts, no weighting, no risk model, no confounder adjustment. Prototype; synthetic or approved data only.
//
//   POST /api/case-similar  body { cases: [case key, ...] } or { scope, patientIds }, optional { ageYears (0 to 20, default 5), minProblems (1 to 10,
//                           default 1), minDrugs (0 to 10, default 0), asOf: "YYYY-MM-DD" (age is worked out at this day; default today) }
//     -> { success, scope, asOf, minGroup: 5, unadjusted: true, rules: { sameSex: true, ageYears, minProblems, minDrugs },
//          cases: [{ key, age, sex, problems, drugs, matched, hidden, withEncounters, outcomes: [{ id, label, n, pct }],
//                   sharedProblems: [{ code, n }], sharedDrugs: [{ code, n }], note }] }
// A similar patient (not in the basket) has: the same sex as stored; an age within ageYears whole years of the case at asOf; at least minProblems of the
// case's diagnosis codes (code and code system exactly as stored); at least minDrugs of the case's medication codes (exactly as stored).
// Outcomes are read from encounter class codes exactly as stored, nothing interpreted: admission = IMP, emergency visit = EMER. The share is among
// similar patients that have at least one encounter record (withEncounters); the others are not counted as "no admission".
// Privacy: the answer holds counts only, never an id or a record of another patient. Fewer than MIN_GROUP (5) similar patients hides every count and
// share for that case (matched is null, hidden is true); a shared code is listed only when at least 5 similar patients share it. The case's own age,
// sex and code counts are its own data. Read-only pool, parameterised SQL, table names only from validated batch suffixes.
// Audit: phi.view (counts only, rule in security.js). Permission: app:access like the other case routes.
// Self-test:  node case-similar.js --selftest

const CS = require('./case-scope');
const { parseBasketInput } = require('./cases');

const MIN_GROUP = 5, MAX_SHARED = 10;
const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";
const OUTCOMES = [{ id: 'admission', label: 'Admission (encounter class IMP)', col: 'adm' }, { id: 'emergency', label: 'Emergency visit (encounter class EMER)', col: 'emer' }];

const r1 = v => Math.round(v * 10) / 10;
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const validDate = s => { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; };

// body -> { opts: { ageYears, minProblems, minDrugs, asOf } } or { error }
function parseOptions(body, today = new Date()) {
  const b = body || {};
  const ageYears = b.ageYears === undefined ? 5 : b.ageYears, minProblems = b.minProblems === undefined ? 1 : b.minProblems, minDrugs = b.minDrugs === undefined ? 0 : b.minDrugs;
  if (!isInt(ageYears, 0, 20)) return { error: 'ageYears: a whole number from 0 to 20.' };
  if (!isInt(minProblems, 1, 10)) return { error: 'minProblems: a whole number from 1 to 10.' };
  if (!isInt(minDrugs, 0, 10)) return { error: 'minDrugs: a whole number from 0 to 10.' };
  if (b.asOf !== undefined && !validDate(b.asOf)) return { error: 'asOf must be a real date, YYYY-MM-DD.' };
  return { opts: { ageYears, minProblems, minDrugs, asOf: b.asOf === undefined ? today.toISOString().slice(0, 10) : b.asOf } };
}

// $1 basket ids, $2 as-of date, $3 age window, $4 min shared problems, $5 min shared drugs. Ends with the CTE `matched` (cb, cid = the case; ob_, oid = the match).
function baseSql(suffixes) {
  const un = (tbl, cols, where = '') => suffixes.map(x => `SELECT '${x}'::text AS b, ${cols} FROM "fhir_${tbl}_${x}"${where}`).join(' UNION ALL ');
  return `WITH pt AS (SELECT b, patient_id, gender, CASE WHEN birth_date IS NOT NULL AND birth_date <= $2::date THEN date_part('year', age($2::date, birth_date))::int END AS age FROM (${un('patient', 'patient_id, gender, birth_date')}) u),
dxs AS (SELECT DISTINCT b, patient_id, code, code_system FROM (${un('diagnosis', 'patient_id, code, code_system', ' WHERE code IS NOT NULL')}) u),
rxs AS (SELECT DISTINCT b, patient_id, medication_code AS code FROM (${un('medication', 'patient_id, medication_code', ' WHERE medication_code IS NOT NULL')}) u),
cs AS (SELECT * FROM pt WHERE patient_id = ANY($1::text[]) AND age IS NOT NULL AND gender IS NOT NULL),
pairs AS (SELECT c.b AS cb, c.patient_id AS cid, o.b AS ob_, o.patient_id AS oid,
  (SELECT COUNT(*) FROM dxs a JOIN dxs d ON d.code = a.code AND d.code_system IS NOT DISTINCT FROM a.code_system WHERE a.b = c.b AND a.patient_id = c.patient_id AND d.b = o.b AND d.patient_id = o.patient_id)::int AS sdx,
  (SELECT COUNT(*) FROM rxs a JOIN rxs d ON d.code = a.code WHERE a.b = c.b AND a.patient_id = c.patient_id AND d.b = o.b AND d.patient_id = o.patient_id)::int AS srx
  FROM cs c JOIN pt o ON o.gender = c.gender AND o.age IS NOT NULL AND abs(o.age - c.age) <= $3::int AND o.patient_id <> ALL($1::text[])),
matched AS (SELECT * FROM pairs WHERE sdx >= $4::int AND srx >= $5::int)`;
}
// one row per basket patient: their own facts and the aggregate over their matches
function aggregateSql(suffixes) {
  const enc = suffixes.map(x => `SELECT '${x}'::text AS b, patient_id, encounter_type FROM "fhir_encounter_${x}"`).join(' UNION ALL ');
  return `${baseSql(suffixes)},
encf AS (SELECT b, patient_id, bool_or(encounter_type = 'IMP') AS adm, bool_or(encounter_type = 'EMER') AS emer FROM (${enc}) u GROUP BY b, patient_id),
g AS (SELECT m.cb, m.cid, COUNT(*)::int AS n, COUNT(f.patient_id)::int AS with_enc, (COUNT(*) FILTER (WHERE f.adm))::int AS adm, (COUNT(*) FILTER (WHERE f.emer))::int AS emer
  FROM matched m LEFT JOIN encf f ON f.b = m.ob_ AND f.patient_id = m.oid GROUP BY m.cb, m.cid)
SELECT p.patient_id, p.age, p.gender,
  (SELECT COUNT(*) FROM dxs d WHERE d.b = p.b AND d.patient_id = p.patient_id)::int AS ndx,
  (SELECT COUNT(*) FROM rxs d WHERE d.b = p.b AND d.patient_id = p.patient_id)::int AS nrx,
  COALESCE(g.n, 0) AS n, COALESCE(g.with_enc, 0) AS with_enc, COALESCE(g.adm, 0) AS adm, COALESCE(g.emer, 0) AS emer
FROM pt p LEFT JOIN g ON g.cb = p.b AND g.cid = p.patient_id WHERE p.patient_id = ANY($1::text[])`;
}
// which of the case's own codes the matches share, counted (aggregates only)
function whySql(suffixes) {
  return `${baseSql(suffixes)}
SELECT m.cid AS case_id, 'dx'::text AS kind, d.code, COUNT(*)::int AS n FROM matched m JOIN dxs d ON d.b = m.ob_ AND d.patient_id = m.oid
  JOIN dxs a ON a.b = m.cb AND a.patient_id = m.cid AND a.code = d.code AND a.code_system IS NOT DISTINCT FROM d.code_system GROUP BY m.cid, d.code
UNION ALL
SELECT m.cid, 'rx'::text, d.code, COUNT(*)::int FROM matched m JOIN rxs d ON d.b = m.ob_ AND d.patient_id = m.oid
  JOIN rxs a ON a.b = m.cb AND a.patient_id = m.cid AND a.code = d.code GROUP BY m.cid, d.code`;
}

// aggRows (aggregateSql), whyRows (whySql) -> cases
function shapeCases(scope, aggRows, whyRows, opts) {
  const why = new Map();
  for (const w of whyRows) { const k = w.case_id; if (!why.has(k)) why.set(k, { dx: [], rx: [] }); if (Number(w.n) >= MIN_GROUP && (w.kind === 'dx' || w.kind === 'rx')) why.get(k)[w.kind].push({ code: String(w.code).slice(0, 100), n: Number(w.n) }); }
  const top = l => l.sort((a, b) => b.n - a.n || (a.code < b.code ? -1 : 1)).slice(0, MAX_SHARED);
  return aggRows.map(r => {
    const n = Number(r.n), hidden = n < MIN_GROUP, we = Number(r.with_enc), w = why.get(r.patient_id) || { dx: [], rx: [] };
    const c = { key: CS.caseKey(scope, r.patient_id), age: r.age === null || r.age === undefined ? null : Number(r.age), sex: r.gender === null || r.gender === undefined ? null : String(r.gender).slice(0, 20),
      problems: Number(r.ndx), drugs: Number(r.nrx), matched: hidden ? null : n, hidden, withEncounters: hidden ? null : we, outcomes: [], sharedProblems: [], sharedDrugs: [], note: '' };
    if (c.age === null || c.sex === null) c.note = 'This case has no usable ' + (c.age === null && c.sex === null ? 'age or sex' : c.age === null ? 'age' : 'sex') + ' on record, so no similar patients can be found.';
    else if (c.problems < opts.minProblems) c.note = `This case has fewer than ${opts.minProblems} diagnosis code(s) on record, so no similar patients can be found.`;
    else if (c.drugs < opts.minDrugs) c.note = `This case has fewer than ${opts.minDrugs} medication code(s) on record, so no similar patients can be found.`;
    else if (hidden) c.note = `Fewer than ${MIN_GROUP} similar patients were found, so no counts are shown.`;
    if (!hidden) {
      if (we >= MIN_GROUP) c.outcomes = OUTCOMES.map(o => ({ id: o.id, label: o.label, n: Number(r[o.col]), pct: r1((Number(r[o.col]) / we) * 100) }));
      else c.note = `Fewer than ${MIN_GROUP} similar patients have an encounter record, so no outcomes are shown.`;
      c.sharedProblems = top(w.dx); c.sharedDrugs = top(w.rx);
    }
    return c;
  }).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function register(app, { pool } = {}) {
  const bad = (res, m, code = 'BAD_REQUEST') => res.status(400).json({ success: false, error: m, code });
  const logErr = (m, e) => { const l = app.locals && app.locals.logger; if (l && l.error) l.error(m, e && e.message); };
  app.post('/api/case-similar', async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const basket = parseBasketInput(body); if (basket.error) return bad(res, basket.error);
    const po = parseOptions(body); if (po.error) return bad(res, po.error);
    const o = po.opts;
    try {
      const db = app.locals.readonly && app.locals.readonly.pool ? app.locals.readonly.pool : pool;
      const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
      const sfx = CS.scopeSuffixes(basket.scope, names);
      if (!sfx.length) return res.status(404).json({ success: false, error: 'That batch or group does not exist.', code: 'SCOPE_NOT_FOUND' });
      const params = [basket.patientIds, o.asOf, o.ageYears, o.minProblems, o.minDrugs];
      const agg = (await db.query(aggregateSql(sfx), params)).rows;
      const whyRows = agg.some(r => Number(r.n) >= MIN_GROUP) ? (await db.query(whySql(sfx), params)).rows : [];
      res.json({ success: true, scope: basket.scope, asOf: o.asOf, minGroup: MIN_GROUP, unadjusted: true, rules: { sameSex: true, ageYears: o.ageYears, minProblems: o.minProblems, minDrugs: o.minDrugs }, cases: shapeCases(basket.scope, agg, whyRows, o) });
    } catch (e) { logErr('case similar failed:', e); res.status(500).json({ success: false, error: 'The similar-patient search failed.', code: 'INTERNAL' }); }
  });
}

module.exports = { MIN_GROUP, MAX_SHARED, OUTCOMES, parseOptions, baseSql, aggregateSql, whySql, shapeCases, register };

module.exports.selftest = () => {
  const assert = require('assert');
  const d = new Date('2026-12-13T10:00:00Z');
  assert.deepStrictEqual(parseOptions({}, d).opts, { ageYears: 5, minProblems: 1, minDrugs: 0, asOf: '2026-12-13' });
  assert.ok(parseOptions({ ageYears: 21 }).error && parseOptions({ ageYears: 1.5 }).error && parseOptions({ minProblems: 0 }).error && parseOptions({ minDrugs: '1' }).error && parseOptions({ asOf: '2026-02-30' }).error && parseOptions({ asOf: 'x' }).error);
  const sql = aggregateSql(['demo', 'demo_2']);
  assert.ok(sql.includes('"fhir_patient_demo"') && sql.includes('"fhir_encounter_demo_2"') && sql.includes('UNION ALL') && !sql.includes('$6') && sql.includes('<> ALL($1::text[])'));
  assert.ok(!/p1|E11/.test(whySql(['demo'])));
  const agg = [{ patient_id: 'p1', age: 60, gender: 'male', ndx: 3, nrx: 2, n: 12, with_enc: 10, adm: 3, emer: 1 }, { patient_id: 'p2', age: 40, gender: 'female', ndx: 1, nrx: 0, n: 2, with_enc: 2, adm: 1, emer: 0 }, { patient_id: 'p3', age: null, gender: 'male', ndx: 0, nrx: 0, n: 0, with_enc: 0, adm: 0, emer: 0 }];
  const why = [{ case_id: 'p1', kind: 'dx', code: 'E11.9', n: 9 }, { case_id: 'p1', kind: 'dx', code: 'I10', n: 4 }, { case_id: 'p1', kind: 'rx', code: '860975', n: 7 }];
  const out = shapeCases('batch:demo', agg, why, { ageYears: 5, minProblems: 1, minDrugs: 0 });
  const p1 = out.find(c => c.key.endsWith('/p1')), p2 = out.find(c => c.key.endsWith('/p2')), p3 = out.find(c => c.key.endsWith('/p3'));
  assert.strictEqual(p1.matched, 12); assert.strictEqual(p1.outcomes[0].pct, 30); assert.strictEqual(p1.sharedProblems.length, 1); assert.strictEqual(p1.sharedDrugs[0].n, 7);
  assert.ok(p2.hidden && p2.matched === null && p2.withEncounters === null && !p2.outcomes.length && /Fewer than 5/.test(p2.note));
  assert.ok(p3.hidden && /no usable age/.test(p3.note));
  console.log('case-similar selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
