'use strict';
// Case versus cohort, server (tracker row L4). Where each case's LATEST value of a lab sits among the latest values of every patient in the
// same batch scope. Unadjusted: no age, sex or diagnosis matching (that is row L10). Prototype; synthetic or approved data only.
//
//   POST /api/case-vs-cohort  body { cases: [case key, ...] } or { scope, patientIds }, optional { codes: [lab code, ...] } (at most 30;
//                             without it, the 30 codes the basket has most results for)
//     -> { success, scope, minGroup: 5, unadjusted: true, labs: [{ code, unit, groupSize, hidden, q1, median, q3,
//          cases: [{ key, value, date, percentile }] }] }
// Rules:
//   - One patient counts once per (code, unit): the latest dated result (undated results lose to dated ones). Only numeric values.
//   - Groups are by code AND unit; values in different units are never mixed (no conversion here).
//   - A group of fewer than MIN_GROUP (5) patients is hidden: no quartiles, no percentile, only a note. The case's own value is still shown.
//   - The percentile is the mid-rank: (patients below + half of patients equal) / group size x 100, the case itself included.
//   - The cohort side returns aggregates only. Read-only pool, parameterised SQL, table names only from validated batch suffixes.
// Audit: phi.view (counts only, rule in security.js). Permission: app:access like the other case routes.
// Self-test:  node case-vs-cohort.js --selftest

const CS = require('./case-scope');
const { parseBasketInput } = require('./cases');

const MIN_GROUP = 5, MAX_CODES = 30;
const CODE_RE = /^[A-Za-z0-9._:-]{1,100}$/;
const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";

const num = v => (v === null || v === undefined ? null : Number(v));   // pg returns NUMERIC as text
const r1 = v => (v === null ? null : Math.round(v * 10) / 10);
const r3 = v => (v === null ? null : Math.round(v * 1000) / 1000);

function parseCodes(v) {
  if (v === undefined) return { codes: null };
  if (!Array.isArray(v) || !v.length || v.length > MAX_CODES) return { error: `codes: a list of 1 to ${MAX_CODES} lab codes.` };
  if (!v.every(c => typeof c === 'string' && CODE_RE.test(c))) return { error: 'codes: letters, digits, . _ : - only.' };
  return { codes: [...new Set(v)] };
}

// the "latest value per patient" part, shared by both queries; $1 = codes, $2 = basket patient ids
function latestSql(suffixes) {
  const parts = suffixes.map(x => `SELECT '${x}'::text AS b, patient_id, code, unit, value, effective_date FROM "fhir_observation_${x}" WHERE code = ANY($1::text[]) AND value IS NOT NULL`);
  return `WITH allob AS (${parts.join(' UNION ALL ')}), latest AS (SELECT DISTINCT ON (b, patient_id, code, unit) b, patient_id, code, unit, value, effective_date FROM allob ORDER BY b, patient_id, code, unit, effective_date DESC NULLS LAST)`;
}

// rows: group rows { code, unit, n, q1, med, q3 }, case rows { patient_id, code, unit, value, effective_date, below, equal, n } -> labs
function shapeLabs(scope, groups, caseRows) {
  const gk = (c, u) => `${c}\u0000${u === null || u === '' ? '' : u}`;
  const map = new Map();
  for (const g of groups) {
    const n = Number(g.n), hidden = n < MIN_GROUP;
    map.set(gk(g.code, g.unit), { code: g.code, unit: g.unit === null || g.unit === '' ? null : String(g.unit).slice(0, 40), groupSize: hidden ? null : n, hidden,
      q1: hidden ? null : r3(num(g.q1)), median: hidden ? null : r3(num(g.med)), q3: hidden ? null : r3(num(g.q3)), cases: [] });
  }
  for (const c of caseRows) {
    const lab = map.get(gk(c.code, c.unit)); if (!lab) continue;
    const n = Number(c.n), pct = lab.hidden || !n ? null : r1(((Number(c.below) + 0.5 * Number(c.equal)) / n) * 100);
    lab.cases.push({ key: CS.caseKey(scope, c.patient_id), value: num(c.value), date: c.effective_date ? new Date(c.effective_date).toISOString().slice(0, 10) : null, percentile: pct });
  }
  const labs = [...map.values()].filter(l => l.cases.length);
  labs.forEach(l => l.cases.sort((a, b) => (a.key < b.key ? -1 : 1)));
  return labs.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : String(a.unit) < String(b.unit) ? -1 : 1));
}

function register(app, { pool } = {}) {
  const bad = (res, m, code = 'BAD_REQUEST') => res.status(400).json({ success: false, error: m, code });
  const logErr = (m, e) => { const l = app.locals && app.locals.logger; if (l && l.error) l.error(m, e && e.message); };
  app.post('/api/case-vs-cohort', async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const basket = parseBasketInput(body); if (basket.error) return bad(res, basket.error);
    const pc = parseCodes(body.codes); if (pc.error) return bad(res, pc.error);
    try {
      const db = app.locals.readonly && app.locals.readonly.pool ? app.locals.readonly.pool : pool;
      const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
      const sfx = CS.scopeSuffixes(basket.scope, names);
      if (!sfx.length) return res.status(404).json({ success: false, error: 'That batch or group does not exist.', code: 'SCOPE_NOT_FOUND' });
      let codes = pc.codes;
      if (!codes) {   // the codes the basket has most results for (case-scoped view)
        const v = CS.buildScopedViews(basket.scope, names, basket.patientIds, { aliases: ['ob'] });
        const r = await db.query(`${v.with} SELECT code, COUNT(*)::int AS n FROM ob WHERE value IS NOT NULL AND code IS NOT NULL GROUP BY code ORDER BY n DESC, code LIMIT ${MAX_CODES}`, v.params);
        codes = r.rows.map(x => x.code).filter(c => typeof c === 'string' && CODE_RE.test(c));
      }
      const out = { success: true, scope: basket.scope, minGroup: MIN_GROUP, unadjusted: true, labs: [] };
      if (!codes.length) return res.json(out);
      const L = latestSql(sfx);
      const groups = (await db.query(`${L} SELECT code, unit, COUNT(*)::int AS n, percentile_cont(0.25) WITHIN GROUP (ORDER BY value) AS q1, percentile_cont(0.5) WITHIN GROUP (ORDER BY value) AS med, percentile_cont(0.75) WITHIN GROUP (ORDER BY value) AS q3 FROM latest GROUP BY code, unit`, [codes, basket.patientIds])).rows;
      const cases = (await db.query(`${L} SELECT l.patient_id, l.code, l.unit, l.value, l.effective_date, COUNT(*) FILTER (WHERE o.value < l.value)::int AS below, COUNT(*) FILTER (WHERE o.value = l.value)::int AS equal, COUNT(*)::int AS n FROM latest l JOIN latest o ON o.code = l.code AND o.unit IS NOT DISTINCT FROM l.unit WHERE l.patient_id = ANY($2::text[]) GROUP BY l.patient_id, l.code, l.unit, l.value, l.effective_date`, [codes, basket.patientIds])).rows;
      out.labs = shapeLabs(basket.scope, groups, cases);
      res.json(out);
    } catch (e) { logErr('case vs cohort failed:', e); res.status(500).json({ success: false, error: 'The comparison failed.', code: 'INTERNAL' }); }
  });
}

module.exports = { MIN_GROUP, MAX_CODES, parseCodes, latestSql, shapeLabs, register };

module.exports.selftest = () => {
  const assert = require('assert');
  assert.deepStrictEqual(parseCodes(undefined), { codes: null });
  assert.ok(parseCodes([]).error && parseCodes('x').error && parseCodes(["a'; DROP"]).error && parseCodes(Array(31).fill('a')).error);
  assert.deepStrictEqual(parseCodes(['4548-4', '4548-4']).codes, ['4548-4']);
  const sql = latestSql(['demo', 'demo_2']); assert.ok(sql.includes('"fhir_observation_demo"') && sql.includes('UNION ALL') && !sql.includes('$3'));
  const g = [{ code: 'A', unit: '%', n: 10, q1: '5', med: '6', q3: '7' }, { code: 'B', unit: null, n: 4, q1: '1', med: '2', q3: '3' }];
  const c = [{ patient_id: 'p1', code: 'A', unit: '%', value: '6', effective_date: '2026-01-02T00:00:00Z', below: 4, equal: 2, n: 10 }, { patient_id: 'p1', code: 'B', unit: null, value: '2', effective_date: null, below: 1, equal: 1, n: 4 }];
  const labs = shapeLabs('batch:demo', g, c);
  assert.strictEqual(labs[0].cases[0].percentile, 50); assert.strictEqual(labs[0].median, 6); assert.strictEqual(labs[0].cases[0].date, '2026-01-02');
  assert.ok(labs[1].hidden && labs[1].median === null && labs[1].q1 === null && labs[1].groupSize === null && labs[1].cases[0].percentile === null && labs[1].cases[0].value === 2);
  console.log('case-vs-cohort selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
