'use strict';
// Suggested problems and drug links, accept or reject (tracker row L18). Suggestions come from the demo dictionary's treated_by links and exact codes
// (DEMO DATA, not a clinical reference, CD-8). A decision is the signed-in user's own note: it never changes the source data or any analytic.
//
//   POST /api/case-suggestions         body { cases: [case key, ...] } or { scope, patientIds }
//     -> { success, scope, demo: true, note, cases: [{ key, suggestions: [{ item, kind: 'problem'|'link', condition, conditionCode, drugs: [{ key, display }], decision }] }] }
//   POST /api/case-suggestions/decide  body { cases: [one case key], item, decision: 'accepted'|'rejected'|'none' } ('none' removes the decision)
// Items: 'problem:<condition>' = a recorded drug is linked to the condition and none of that drug's linked conditions is recorded.
//        'link:<drug>:<condition>' = the drug and the condition are both recorded and linked. Only an item that is suggested now can be decided.
// Scoped views and parameterised SQL; records are read with the read-only pool, decisions are kept with the main pool (table case_suggestions, not
// readable by the read-only role: it holds patient ids). Every query on it carries the caller's user id. Audit: rules in security.js (no patient ids).
// Self-test:  node case-suggest.js --selftest

const CS = require('./case-scope');
const T = require('./terminology');
const { parseBasketInput } = require('./cases');

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";
const NOTE = 'Suggestions come from demo links in the shared dictionary, not a reviewed clinical reference. Accepting or rejecting saves your own note only: the patient data and the analyses do not change.';
const ITEM_RE = /^(problem:[a-z_]{1,40}|link:[a-z_]{1,40}:[a-z_]{1,40})$/;
const DECISIONS = ['accepted', 'rejected', 'none'];

// records of one case: dx [{ code, code_system }], rx [{ code }] -> suggestions (pure)
function suggestionsFor(dx, rx) {
  const hasDx = d => dx.some(r => String(r.code) === String(d.code) && (!r.code_system || r.code_system === T.SYSTEMS.snomed));
  const hasRx = d => rx.some(r => String(r.code) === String(d.code));
  const recorded = new Set(Object.keys(T.CONDITIONS).filter(k => hasDx(T.CONDITIONS[k])));
  const links = [], problems = new Map();
  for (const [drug, m] of Object.entries(T.MEDICATIONS).filter(([, d]) => hasRx(d))) {
    const conds = Object.keys(T.CONDITIONS).filter(c => T.graph.neighbors(c, { types: ['treated_by'], direction: 'out' }).some(l => l.key === drug));
    const known = conds.filter(c => recorded.has(c));
    const d = { key: drug, display: m.display };
    for (const c of known) links.push({ item: `link:${drug}:${c}`, kind: 'link', condition: T.CONDITIONS[c].display, conditionCode: String(T.CONDITIONS[c].code), drugs: [d] });
    if (!known.length) for (const c of conds) { if (!problems.has(c)) problems.set(c, []); problems.get(c).push(d); }
  }
  return [...[...problems].map(([c, drugs]) => ({ item: `problem:${c}`, kind: 'problem', condition: T.CONDITIONS[c].display, conditionCode: String(T.CONDITIONS[c].code), drugs })), ...links];
}

function register(app, { pool } = {}) {
  const bad = (res, m, code = 'BAD_REQUEST', status = 400) => res.status(status).json({ success: false, error: m, code });
  const logErr = (m, e) => { const l = app.locals && app.locals.logger; if (l && l.error) l.error(m, e && e.message); };
  const owner = req => (req.user && Number.isInteger(req.user.id) ? req.user.id : null);
  const bodyOf = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  // -> Map(patient id -> suggestions), or null when the scope does not exist
  async function compute(basket) {
    const db = app.locals.readonly && app.locals.readonly.pool ? app.locals.readonly.pool : pool;
    const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
    if (!CS.scopeSuffixes(basket.scope, names).length) return null;
    const v = CS.buildScopedViews(basket.scope, names, basket.patientIds, { aliases: ['dx', 'rx'] });
    const rows = (await db.query(`${v.with} SELECT DISTINCT 'dx'::text AS kind, patient_id, code, code_system FROM dx WHERE code IS NOT NULL
      UNION ALL SELECT DISTINCT 'rx', patient_id, medication_code, NULL FROM rx WHERE medication_code IS NOT NULL`, v.params)).rows;
    const of = (pid, kind) => rows.filter(r => r.patient_id === pid && r.kind === kind);
    return new Map(basket.patientIds.map(pid => [pid, suggestionsFor(of(pid, 'dx'), of(pid, 'rx'))]));
  }
  const missing = res => bad(res, 'That batch or group does not exist.', 'SCOPE_NOT_FOUND', 404);

  app.post('/api/case-suggestions', async (req, res) => {
    const basket = parseBasketInput(bodyOf(req)); if (basket.error) return bad(res, basket.error);
    try {
      const found = await compute(basket); if (!found) return missing(res);
      const saved = (await pool.query('SELECT patient_id, item, decision FROM case_suggestions WHERE owner_id IS NOT DISTINCT FROM $1 AND scope = $2 AND patient_id = ANY($3::text[])', [owner(req), basket.scope, basket.patientIds])).rows;
      const mine = new Map(saved.map(r => [`${r.patient_id}\u0000${r.item}`, r.decision]));
      const cases = basket.patientIds.map(pid => ({ key: CS.caseKey(basket.scope, pid), suggestions: found.get(pid).map(s => Object.assign({}, s, { decision: mine.get(`${pid}\u0000${s.item}`) || null })) }));
      res.json({ success: true, scope: basket.scope, demo: true, note: NOTE, cases });
    } catch (e) { logErr('case suggestions failed:', e); res.status(500).json({ success: false, error: 'The suggestions could not be read.', code: 'INTERNAL' }); }
  });

  app.post('/api/case-suggestions/decide', async (req, res) => {
    const body = bodyOf(req);
    const basket = parseBasketInput(body); if (basket.error) return bad(res, basket.error);
    if (basket.patientIds.length !== 1) return bad(res, 'Choose one case.');
    if (typeof body.item !== 'string' || !ITEM_RE.test(body.item)) return bad(res, 'item: not a suggestion id.');
    if (!DECISIONS.includes(body.decision)) return bad(res, `decision: one of ${DECISIONS.join(', ')}.`);
    const pid = basket.patientIds[0];
    try {
      const found = await compute(basket); if (!found) return missing(res);
      if (!found.get(pid).some(s => s.item === body.item)) return bad(res, 'That is not a current suggestion for this case.', 'NOT_SUGGESTED', 404);
      const key = [owner(req), basket.scope, pid, body.item];
      if (body.decision === 'none') await pool.query('DELETE FROM case_suggestions WHERE owner_id IS NOT DISTINCT FROM $1 AND scope = $2 AND patient_id = $3 AND item = $4', key);
      else await pool.query('INSERT INTO case_suggestions (owner_id, scope, patient_id, item, decision) VALUES ($1, $2, $3, $4, $5) ON CONFLICT ((COALESCE(owner_id, 0)), scope, patient_id, item) DO UPDATE SET decision = EXCLUDED.decision, decided_at = NOW()', key.concat(body.decision));
      res.json({ success: true, item: body.item, decision: body.decision === 'none' ? null : body.decision });
    } catch (e) { logErr('case suggestion decision failed:', e); res.status(500).json({ success: false, error: 'The decision could not be saved.', code: 'INTERNAL' }); }
  });
}

module.exports = { NOTE, DECISIONS, suggestionsFor, register };

module.exports.selftest = () => {
  const assert = require('assert');
  const met = { code: T.MEDICATIONS.metformin.code }, dm = { code: T.CONDITIONS.diabetes.code, code_system: T.SYSTEMS.snomed };
  assert.deepStrictEqual(suggestionsFor([], [met]).map(s => s.item), ['problem:diabetes']);
  assert.deepStrictEqual(suggestionsFor([dm], [met]).map(s => s.item), ['link:metformin:diabetes']);
  assert.deepStrictEqual(suggestionsFor([dm], []), []);
  console.log('case-suggest selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
