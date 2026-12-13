'use strict';
// Evidence search (tracker row L17): a case question turned into PICO and a literature query. NO LLM, and the server sends nothing anywhere: it returns
// a PubMed query and link that the user may open. Prototype; synthetic or approved data only.
//
//   POST /api/case-evidence  body { cases: [one case key] } or { scope, patientIds: [one] }, optional { question (at most 500 characters) }
//     -> { success, scope, demo: true, note, pico: { population: [..], intervention, comparison, outcome: [..] }, query, url }
// No patient identifiers: every word of the query comes from the fixed lists here and in terminology.js. The question is only searched for those words;
// all other text (names, numbers, dates) is dropped and never returned. Age, sex, dates and record text are not used.
//   P: conditions named in the question, else the case's diagnoses the dictionary knows (exact SNOMED code), at most 3.
//   I and C: the first and second drug named in the question. O: outcome words named in the question.
// Read-only pool, scoped view, parameterised SQL. Audit: phi.view (counts only, rule in security.js).
// Self-test:  node case-evidence.js --selftest

const CS = require('./case-scope');
const T = require('./terminology');
const { parseBasketInput } = require('./cases');

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";
const MAX_QUESTION = 500, MAX_P = 3;
const NOTE = 'Built from fixed demo word lists, not by a model. Only listed words are read from the question; negation ("no", "without") is not understood. Check the query before searching. Nothing is sent until you open the link.';
const OUTCOMES = [['mortality', ['mortality', 'death', 'survival']], ['hospitalization', ['admission', 'readmission', 'hospitalization', 'hospitalisation']],
  ['adverse effects', ['adverse', 'side effect', 'side effects', 'safety', 'harm']], ['cardiovascular events', ['cardiovascular events', 'mace']],
  ['glycemic control', ['glycemic control', 'glycaemic control', 'hba1c']], ['blood pressure', ['blood pressure control', 'lower blood pressure']], ['quality of life', ['quality of life']]];

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// position of the first whole-word hit of any term, or -1
function at(text, terms) {
  let best = -1;
  for (const t of terms) { const m = new RegExp(`(^|[^a-z0-9])${esc(t)}(?![a-z0-9])`).exec(text); if (m && (best < 0 || m.index < best)) best = m.index; }
  return best;
}
const named = (text, list) => list.map(([v, terms]) => [v, at(text, terms)]).filter(x => x[1] >= 0).sort((a, b) => a[1] - b[1]).map(x => x[0]);

// question text and the case's dictionary condition keys -> { pico, query, url } (pure)
function build(question, caseConditions = []) {
  // "high blood pressure" is a condition, not the blood pressure outcome: the outcome terms above are longer phrases
  const q = String(question || '').toLowerCase();
  const asked = named(q, Object.entries(T.CONDITIONS).map(([k, d]) => [k, d.terms]));
  const population = (asked.length ? asked : caseConditions.filter(k => T.CONDITIONS[k])).slice(0, MAX_P).map(k => T.CONDITIONS[k].display);
  const drugs = named(q, Object.entries(T.MEDICATIONS).map(([k, d]) => [k.replace(/_/g, ' '), d.terms]));
  const pico = { population, intervention: drugs[0] || null, comparison: drugs[1] || null, outcome: named(q, OUTCOMES) };
  const or = l => (l.length ? `(${l.map(x => `"${x}"`).join(' OR ')})` : null);
  const query = [...population.map(p => `"${p}"`), or(drugs.slice(0, 2)), or(pico.outcome)].filter(Boolean).join(' AND ');
  return { pico, query, url: query ? `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(query)}` : null };
}

function register(app, { pool } = {}) {
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
  const logErr = (m, e) => { const l = app.locals && app.locals.logger; if (l && l.error) l.error(m, e && e.message); };
  app.post('/api/case-evidence', async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const basket = parseBasketInput(body); if (basket.error) return bad(res, basket.error);
    if (basket.patientIds.length !== 1) return bad(res, 'Choose one case.');
    if (body.question !== undefined && (typeof body.question !== 'string' || body.question.length > MAX_QUESTION)) return bad(res, `question: text of at most ${MAX_QUESTION} characters.`);
    try {
      const db = app.locals.readonly && app.locals.readonly.pool ? app.locals.readonly.pool : pool;
      const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
      if (!CS.scopeSuffixes(basket.scope, names).length) return res.status(404).json({ success: false, error: 'That batch or group does not exist.', code: 'SCOPE_NOT_FOUND' });
      const v = CS.buildScopedViews(basket.scope, names, basket.patientIds, { aliases: ['dx'] });
      const rows = (await db.query(`${v.with} SELECT DISTINCT code, code_system FROM dx WHERE code IS NOT NULL`, v.params)).rows;
      const keys = Object.entries(T.CONDITIONS).filter(([, d]) => rows.some(r => String(r.code) === String(d.code) && (!r.code_system || r.code_system === T.SYSTEMS.snomed))).map(([k]) => k);
      res.json(Object.assign({ success: true, scope: basket.scope, demo: true, note: NOTE }, build(body.question, keys)));
    } catch (e) { logErr('case evidence failed:', e); res.status(500).json({ success: false, error: 'The evidence query could not be built.', code: 'INTERNAL' }); }
  });
}

module.exports = { NOTE, OUTCOMES, MAX_QUESTION, build, register };

module.exports.selftest = () => {
  const assert = require('assert');
  const r = build('Mr Zed 12345: metformin vs lisinopril, mortality?', ['diabetes']);
  assert.strictEqual(r.pico.intervention, 'metformin'); assert.strictEqual(r.pico.comparison, 'lisinopril'); assert.deepStrictEqual(r.pico.outcome, ['mortality']);
  assert.ok(!/zed|12345/i.test(r.query + r.url));
  assert.strictEqual(build('', []).url, null);
  console.log('case-evidence selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
