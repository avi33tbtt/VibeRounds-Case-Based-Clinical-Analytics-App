'use strict';
// Expected versus done, core (tracker row L12). For each diagnosis of a case that the demo dictionary knows, the drugs, labs and screening that the
// dictionary LINKS to it, and whether the case has a record with that exact code. DEMO DATA ONLY: the links in terminology.js (treated_by, monitored_by,
// screened_by) are hand-written demo links, not a clinical reference (CD-8). Nothing is judged: "no record found" is not "not done".
//
//   POST /api/case-expected  body { cases: [case key, ...] } or { scope, patientIds }
//     -> { success, scope, demo: true, note, cases: [{ key, diagnoses: [{ condition, display, code, expected: [{ kind: 'drug'|'lab'|'screening', key, display,
//          code, line?, done }], noLinks }], otherProblems }] }
// Rules: a diagnosis is known when a record has the dictionary's SNOMED code exactly and a code system that is empty or the SNOMED system. A drug, lab or
// procedure is "done" when the case has any record with its exact dictionary code (drug: medication code; lab: observation code, LOINC or empty system;
// screening: procedure code). No dates: whether it was recent or in time is not read here. otherProblems counts the case's other diagnosis codes (not in
// the dictionary). Read-only pool, scoped views, parameterised SQL. Audit: phi.view (counts only, rule in security.js).
// Self-test:  node case-expected.js --selftest

const CS = require('./case-scope');
const T = require('./terminology');
const { parseBasketInput } = require('./cases');

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";
const NOTE = 'Demo links from the shared dictionary, not a reviewed clinical reference. A record with the exact code is looked for; dates are not read, and "no record found" does not mean the care was not given. Exact codes only: "Include subtypes" does not apply here.';
const KINDS = [['treated_by', 'drug', T.MEDICATIONS], ['monitored_by', 'lab', T.LABS], ['screened_by', 'screening', T.PROCEDURES]];

// condition key -> [{ kind, key, display, code, line? }] from the dictionary links (pure)
function expectedFor(condKey) {
  const out = [];
  for (const [type, kind, dict] of KINDS) {
    for (const l of T.graph.neighbors(condKey, { types: [type], direction: 'out' })) {
      const d = dict[l.key]; if (!d) continue;
      out.push(Object.assign({ kind, key: l.key, display: d.display, code: String(d.code) }, l.line ? { line: l.line } : {}));
    }
  }
  return out;
}
// every code the answer can look for
function wantedCodes() {
  const s = new Set();
  for (const [k, d] of Object.entries(T.CONDITIONS)) { s.add(String(d.code)); for (const e of expectedFor(k)) s.add(e.code); }
  return [...s];
}
const sysOk = (sys, want) => sys === null || sys === undefined || sys === '' || sys === want;

// records: [{ kind: 'dx'|'rx'|'ob'|'pr', patient_id, code, code_system, n }] -> cases
function shapeCases(scope, patientIds, records, dxTotals) {
  const by = new Map();
  for (const r of records) { const k = `${r.patient_id}\u0000${r.kind}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  const has = (pid, kind, code, sys) => (by.get(`${pid}\u0000${kind}`) || []).some(r => String(r.code) === code && (sys === undefined || sysOk(r.code_system, sys)));
  return patientIds.map(pid => {
    const diagnoses = []; let known = 0;
    for (const [key, d] of Object.entries(T.CONDITIONS)) {
      if (!has(pid, 'dx', String(d.code), T.SYSTEMS.snomed)) continue;
      known++;
      const expected = expectedFor(key).map(e => Object.assign({}, e, { done: e.kind === 'drug' ? has(pid, 'rx', e.code) : e.kind === 'lab' ? has(pid, 'ob', e.code, T.SYSTEMS.loinc) : has(pid, 'pr', e.code) }));
      diagnoses.push({ condition: key, display: d.display, code: String(d.code), expected, noLinks: !expected.length });
    }
    return { key: CS.caseKey(scope, pid), diagnoses, otherProblems: Math.max(0, Number((dxTotals && dxTotals[pid]) || 0) - known) };
  }).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function register(app, { pool } = {}) {
  const logErr = (m, e) => { const l = app.locals && app.locals.logger; if (l && l.error) l.error(m, e && e.message); };
  app.post('/api/case-expected', async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const basket = parseBasketInput(body); if (basket.error) return res.status(400).json({ success: false, error: basket.error, code: 'BAD_REQUEST' });
    try {
      const db = app.locals.readonly && app.locals.readonly.pool ? app.locals.readonly.pool : pool;
      const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
      if (!CS.scopeSuffixes(basket.scope, names).length) return res.status(404).json({ success: false, error: 'That batch or group does not exist.', code: 'SCOPE_NOT_FOUND' });
      const v = CS.buildScopedViews(basket.scope, names, basket.patientIds, { aliases: ['dx', 'rx', 'ob', 'pr'] });
      const p = `$${v.params.length + 1}::text[]`;
      const rows = (await db.query(`${v.with} SELECT DISTINCT 'dx'::text AS kind, patient_id, code, code_system FROM dx WHERE code = ANY(${p})
        UNION ALL SELECT DISTINCT 'rx', patient_id, medication_code, NULL FROM rx WHERE medication_code = ANY(${p})
        UNION ALL SELECT DISTINCT 'ob', patient_id, code, code_system FROM ob WHERE code = ANY(${p})
        UNION ALL SELECT DISTINCT 'pr', patient_id, code, NULL FROM pr WHERE code = ANY(${p})`, v.params.concat([wantedCodes()]))).rows;
      const tot = {}; for (const r of (await db.query(`${v.with} SELECT patient_id, COUNT(DISTINCT code)::int AS n FROM dx WHERE code IS NOT NULL GROUP BY patient_id`, v.params)).rows) tot[r.patient_id] = r.n;
      res.json({ success: true, scope: basket.scope, demo: true, note: NOTE, cases: shapeCases(basket.scope, basket.patientIds, rows, tot) });
    } catch (e) { logErr('case expected failed:', e); res.status(500).json({ success: false, error: 'The expected-versus-done check failed.', code: 'INTERNAL' }); }
  });
}

module.exports = { NOTE, expectedFor, wantedCodes, shapeCases, register };

module.exports.selftest = () => {
  const assert = require('assert');
  const e = expectedFor('diabetes');
  assert.ok(e.some(x => x.kind === 'drug' && x.key === 'metformin' && x.line === 1) && e.some(x => x.kind === 'lab' && x.key === 'hba1c'));
  assert.ok(wantedCodes().includes(String(T.CONDITIONS.diabetes.code)));
  const dm = String(T.CONDITIONS.diabetes.code), met = String(T.MEDICATIONS.metformin.code);
  const out = shapeCases('batch:demo', ['p1', 'p2'], [{ kind: 'dx', patient_id: 'p1', code: dm, code_system: T.SYSTEMS.snomed }, { kind: 'rx', patient_id: 'p1', code: met, code_system: null },
    { kind: 'dx', patient_id: 'p2', code: dm, code_system: 'http://other' }], { p1: 3, p2: 1 });
  const c1 = out[0], c2 = out[1];
  assert.strictEqual(c1.diagnoses.length, 1); assert.strictEqual(c1.otherProblems, 2);
  assert.ok(c1.diagnoses[0].expected.find(x => x.key === 'metformin').done && !c1.diagnoses[0].expected.find(x => x.key === 'hba1c').done);
  assert.strictEqual(c2.diagnoses.length, 0);   // the wrong code system does not count as the dictionary's diagnosis
  console.log('case-expected selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
