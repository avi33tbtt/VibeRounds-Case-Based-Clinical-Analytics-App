'use strict';
// Readmission and risk flags (tracker row L16). For each case in the basket: flags that LIST the recorded facts behind them. No score, no level, no
// weighting, no prediction. A flag appears only when it has at least one factor; no flag is NOT a statement of low risk. Prototype; synthetic or
// approved data only. The medication pairs and allergy mapping in terminology.js are DEMO data, not a clinical reference (CD-8).
//
//   POST /api/case-flags  body { cases: [case key, ...] } or { scope, patientIds }, optional { asOf: "YYYY-MM-DD" (default today),
//                         lookbackDays (30 to 1095, default 365), readmitDays (1 to 365, default 30) }
//     -> { success, scope, asOf, lookbackDays, readmitDays, demo: true, note, cases: [{ key, flags: [{ id, title, factors: [{ id, text }] }], undatedEncounters }] }
// Rules:
//   - Encounters: class code exactly IMP (admission) or EMER (emergency visit) as stored. Identical records (class, start, end) count once.
//     Encounters that start after asOf are left out; those without a usable start date are only counted (undatedEncounters).
//   - Readmission: an admission that starts on the same day or up to readmitDays after the end of an earlier one (the rule of the Encounter history analytic).
//   - Medication pairs, allergy conflicts and chronic conditions: any record with the exact code; their dates are not read and asOf does not apply.
// Read-only pool, scoped views, parameterised SQL. Audit: phi.view (counts only, rule in security.js).
// Self-test:  node case-flags.js --selftest

const CS = require('./case-scope');
const T = require('./terminology');
const { parseBasketInput } = require('./cases');

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";
const NOTE = 'Each flag lists the recorded facts behind it. There is no score and no prediction, and no flag does not mean no risk. Medication pairs, allergy mapping and the chronic list are demo data, not a reviewed clinical reference; medication, allergy and diagnosis dates are not read.';

const validDate = s => { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; };
const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const sysOk = (sys, want) => sys === null || sys === undefined || sys === '' || sys === want;

function parseOptions(body, today = new Date()) {
  const b = body || {};
  const lookbackDays = b.lookbackDays === undefined ? 365 : b.lookbackDays, readmitDays = b.readmitDays === undefined ? 30 : b.readmitDays;
  if (!Number.isInteger(lookbackDays) || lookbackDays < 30 || lookbackDays > 1095) return { error: 'lookbackDays: a whole number from 30 to 1095.' };
  if (!Number.isInteger(readmitDays) || readmitDays < 1 || readmitDays > 365) return { error: 'readmitDays: a whole number from 1 to 365.' };
  if (b.asOf !== undefined && !validDate(b.asOf)) return { error: 'asOf must be a real date, YYYY-MM-DD.' };
  return { opts: { asOf: b.asOf === undefined ? today.toISOString().slice(0, 10) : b.asOf, lookbackDays, readmitDays } };
}

// en: [{ cls, s, e }] of one case -> { factors, undated }
function readmissionFactors(en, o) {
  let undated = 0; const used = new Map();
  for (const r of en) {
    if (!validDate(r.s)) { undated++; continue; }
    if (r.s > o.asOf) continue;
    const e = validDate(r.e) && r.e >= r.s && r.e <= o.asOf ? r.e : null;
    used.set(`${r.cls}|${r.s}|${e}`, { cls: r.cls, s: r.s, e });
  }
  const list = [...used.values()].sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
  const recent = x => days(x.s, o.asOf) <= o.lookbackDays;
  const adm = list.filter(x => x.cls === 'IMP'), factors = [];
  for (const a of adm.filter(recent)) {
    let prev = null;
    for (const d of adm) if (d.e !== null && d.s < a.s && d.e <= a.s && (prev === null || d.e > prev.e)) prev = d;
    if (prev && days(prev.e, a.s) <= o.readmitDays) factors.push({ id: 'readmitted', text: `Admitted on ${a.s}, ${days(prev.e, a.s)} day(s) after the admission that ended on ${prev.e}.` });
  }
  const n = adm.filter(recent);
  if (n.length >= 2) factors.push({ id: 'repeat_admissions', text: `${n.length} admissions in the last ${o.lookbackDays} days (started ${n.map(x => x.s).join(', ')}).` });
  const ed = list.filter(x => x.cls === 'EMER' && recent(x));
  if (ed.length) factors.push({ id: 'emergency_visits', text: `${ed.length} emergency visit(s) in the last ${o.lookbackDays} days (${ed.map(x => x.s).join(', ')}).` });
  const ended = adm.map(x => x.e).filter(Boolean).sort().pop();
  if (ended && days(ended, o.asOf) <= o.readmitDays) factors.push({ id: 'recent_discharge', text: `An admission ended on ${ended}, ${days(ended, o.asOf)} day(s) before ${o.asOf}.` });
  return { factors, undated };
}

// records of one case: dx [{ code, code_system }], rx [{ code }], al [{ code, code_system }] -> flags (no readmission)
function riskFlags({ dx = [], rx = [], al = [] }) {
  const drugs = new Set(rx.map(r => String(r.code))), flags = [];
  const hasDrug = k => T.MEDICATIONS[k] && drugs.has(String(T.MEDICATIONS[k].code));
  const pairs = T.RISKY_PAIRS.filter(p => hasDrug(p.a) && hasDrug(p.b)).map(p => ({ id: `pair:${p.a}+${p.b}`, text: `${T.MEDICATIONS[p.a].display} and ${T.MEDICATIONS[p.b].display} are both recorded: ${p.note}. Records do not show they were taken together.` }));
  if (pairs.length) flags.push({ id: 'medication_pairs', title: 'Risky medication pair (demo list)', factors: pairs });
  const conflicts = T.ALLERGY_DRUGS.filter(m => T.ALLERGENS[m.allergen] && hasDrug(m.drug) && al.some(r => String(r.code) === String(T.ALLERGENS[m.allergen].code) && sysOk(r.code_system, T.SYSTEMS.snomed)))
    .map(m => ({ id: `allergy:${m.allergen}+${m.drug}`, text: `Allergy to ${T.ALLERGENS[m.allergen].display} and ${T.MEDICATIONS[m.drug].display} are both recorded.` }));
  if (conflicts.length) flags.push({ id: 'allergy_conflict', title: 'Allergy and drug conflict (demo mapping)', factors: conflicts });
  const chronic = Object.entries(T.CONDITIONS).filter(([, d]) => d.chronic && dx.some(r => String(r.code) === String(d.code) && sysOk(r.code_system, T.SYSTEMS.snomed)));
  if (chronic.length >= 2) flags.push({ id: 'multimorbidity', title: 'Two or more chronic conditions (demo list)', factors: chronic.map(([k, d]) => ({ id: `condition:${k}`, text: `${d.display} is recorded.` })) });
  return flags;
}

// rows: { kind: 'dx'|'rx'|'al'|'en', patient_id, code, code_system, s, e } -> cases
function shapeCases(scope, patientIds, rows, o) {
  return patientIds.map(pid => {
    const mine = k => rows.filter(r => r.patient_id === pid && r.kind === k);
    const re = readmissionFactors(mine('en').map(r => ({ cls: r.code, s: r.s, e: r.e })), o);
    const flags = riskFlags({ dx: mine('dx'), rx: mine('rx'), al: mine('al') });
    if (re.factors.length) flags.unshift({ id: 'readmission', title: 'Readmission', factors: re.factors });
    return { key: CS.caseKey(scope, pid), flags, undatedEncounters: re.undated };
  }).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function register(app, { pool } = {}) {
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
  const logErr = (m, e) => { const l = app.locals && app.locals.logger; if (l && l.error) l.error(m, e && e.message); };
  app.post('/api/case-flags', async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const basket = parseBasketInput(body); if (basket.error) return bad(res, basket.error);
    const po = parseOptions(body); if (po.error) return bad(res, po.error);
    try {
      const db = app.locals.readonly && app.locals.readonly.pool ? app.locals.readonly.pool : pool;
      const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
      if (!CS.scopeSuffixes(basket.scope, names).length) return res.status(404).json({ success: false, error: 'That batch or group does not exist.', code: 'SCOPE_NOT_FOUND' });
      const v = CS.buildScopedViews(basket.scope, names, basket.patientIds, { aliases: ['dx', 'rx', 'al', 'en'], text: true });
      const rows = (await db.query(`${v.with} SELECT DISTINCT 'dx'::text AS kind, patient_id, code, code_system, NULL::text AS s, NULL::text AS e FROM dx WHERE code IS NOT NULL
        UNION ALL SELECT DISTINCT 'rx', patient_id, medication_code, NULL, NULL, NULL FROM rx WHERE medication_code IS NOT NULL
        UNION ALL SELECT DISTINCT 'al', patient_id, code, code_system, NULL, NULL FROM al WHERE code IS NOT NULL
        UNION ALL SELECT DISTINCT 'en', patient_id, encounter_type, NULL, to_char(start_date::date, 'YYYY-MM-DD'), to_char(end_date::date, 'YYYY-MM-DD') FROM en WHERE encounter_type IN ('IMP', 'EMER')`, v.params)).rows;
      res.json(Object.assign({ success: true, scope: basket.scope }, po.opts, { demo: true, note: NOTE, cases: shapeCases(basket.scope, basket.patientIds, rows, po.opts) }));
    } catch (e) { logErr('case flags failed:', e); res.status(500).json({ success: false, error: 'The flag check failed.', code: 'INTERNAL' }); }
  });
}

module.exports = { NOTE, parseOptions, readmissionFactors, riskFlags, shapeCases, register };

module.exports.selftest = () => {
  const assert = require('assert');
  const o = parseOptions({ asOf: '2026-06-30' }).opts;
  const r = readmissionFactors([{ cls: 'IMP', s: '2026-05-01', e: '2026-05-05' }, { cls: 'IMP', s: '2026-05-10', e: '2026-05-12' }], o);
  assert.deepStrictEqual(r.factors.map(f => f.id), ['readmitted', 'repeat_admissions']);
  assert.strictEqual(riskFlags({}).length, 0);
  console.log('case-flags selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
