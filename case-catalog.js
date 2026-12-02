'use strict';
// Case analytic catalog (tracker row D1c3). The analytics themselves; the engine, routes and cache live in case-analytics.js.
//   - ANALYTICS: the list registered at start. Today: 1 "Case snapshot" in V2 (codes, no record dates). V1 and V4 follow in row D1d.
//   - registerAll(engine): puts every analytic into the engine (server.js calls it once, right after case-analytics `register`).
// An analytic is { id, title, version, v1?, v3?, v4? }. V2 runs the `v3` function (internal map in case-analytics.js: V2 -> v3).
// It gets (params, ctx) and reads ONLY through ctx.query(select, values) over the case-scoped views p dx ob rx pr en al im ref
// (one SELECT, no semicolon, values bind from $2). It returns { sections, notes }; the engine wraps that into a Result.
// V2 rules: codes only. No record date is read or shown. Age is whole years (birth date is used inside the query, never returned).
// Names come from the demo dictionary in terminology.js (demo data, CD-8); a code the dictionary does not know shows an empty name.
// Self-test:  node case-catalog.js --selftest

const T = require('./terminology');

const MAX_ROWS = 2000;                                           // per section; a query asks for one more row so truncation can be told
const hasCode = c => typeof c === 'string' && c.trim() !== '';
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const text = v => (v === null || v === undefined || v === '' ? null : String(v));

function nameMap(kind) {                                          // code -> demo display name, one map per kind (code spaces differ)
  const m = new Map();
  for (const d of Object.values(T[kind] || {})) if (d && d.code && d.display && !m.has(String(d.code))) m.set(String(d.code), d.display);
  return m;
}
const NAMES = { dx: nameMap('CONDITIONS'), rx: nameMap('MEDICATIONS'), al: nameMap('ALLERGENS') };

const SQL = {
  p:  "SELECT patient_id, gender, CASE WHEN birth_date IS NULL THEN NULL ELSE date_part('year', age(COALESCE($2::date, CURRENT_DATE), birth_date))::int END AS age_years FROM p ORDER BY patient_id",
  dx: `SELECT patient_id, code, code_system, COUNT(*)::int AS n FROM dx GROUP BY patient_id, code, code_system ORDER BY patient_id, code, code_system LIMIT ${MAX_ROWS + 1}`,
  rx: `SELECT patient_id, medication_code AS code, COUNT(*)::int AS n FROM rx GROUP BY patient_id, medication_code ORDER BY patient_id, medication_code LIMIT ${MAX_ROWS + 1}`,
  al: `SELECT patient_id, substance, reaction, severity, COUNT(*)::int AS n FROM al GROUP BY patient_id, substance, reaction, severity ORDER BY patient_id, substance, reaction, severity LIMIT ${MAX_ROWS + 1}`
};

// ---- Analytic 1: Case snapshot, V2 ----
async function snapshotV2(params, ctx) {
  const ids = ctx.cases, order = new Map(ids.map((id, i) => [id, i]));
  const asOf = ctx.asOf || null, notes = [], by = (rows) => rows.slice().sort((a, b) => (order.get(a.patient_id) ?? 1e9) - (order.get(b.patient_id) ?? 1e9) || cmp(String(a.code ?? a.substance ?? ''), String(b.code ?? b.substance ?? '')));
  const pRows = await ctx.query(SQL.p, [asOf]);
  const dxRows = await ctx.query(SQL.dx), rxRows = await ctx.query(SQL.rx), alRows = await ctx.query(SQL.al);

  const pat = new Map(), dup = new Set();
  for (const r of pRows) { if (pat.has(r.patient_id)) dup.add(r.patient_id); else pat.set(r.patient_id, r); }
  const cut = (rows, label) => { if (rows.length > MAX_ROWS) { notes.push(`Only the first ${MAX_ROWS} ${label} rows are listed; more exist.`); return rows.slice(0, MAX_ROWS); } return rows; };
  const dx = by(cut(dxRows, 'problem')), rx = by(cut(rxRows, 'drug')), al = by(cut(alRows, 'allergy'));

  const stat = new Map(ids.map(id => [id, { dx: 0, dxNo: 0, rx: 0, rxNo: 0, al: 0 }]));
  const problems = [], drugs = [], allergies = [];
  for (const r of dx) { const s = stat.get(r.patient_id); if (!s) continue; if (hasCode(r.code)) { s.dx++; problems.push([r.patient_id, String(r.code), text(r.code_system), NAMES.dx.get(String(r.code)) || null, r.n]); } else s.dxNo += r.n; }
  for (const r of rx) { const s = stat.get(r.patient_id); if (!s) continue; if (hasCode(r.code)) { s.rx++; drugs.push([r.patient_id, String(r.code), NAMES.rx.get(String(r.code)) || null, r.n]); } else s.rxNo += r.n; }
  for (const r of al) { const s = stat.get(r.patient_id); if (!s) continue; s.al += r.n; allergies.push([r.patient_id, text(r.substance), (r.substance && NAMES.al.get(String(r.substance))) || null, text(r.reaction), text(r.severity), r.n]); }

  const overview = ids.map(id => {
    const p = pat.get(id), s = stat.get(id);
    if (!p) notes.push(`${id}: not found in this scope.`);
    if (dup.has(id)) notes.push(`${id}: appears in more than one batch of this scope; its records are combined.`);
    if (s.dxNo > 0) notes.push(`${id}: ${s.dxNo} problem record(s) have no code, so V2 cannot list them (V1 reads their text).`);
    if (s.rxNo > 0) notes.push(`${id}: ${s.rxNo} drug record(s) have no code, so V2 cannot list them (V1 reads their text).`);
    const age = p && Number.isInteger(p.age_years) && p.age_years >= 0 ? p.age_years : null;
    return [id, age, p ? text(p.gender) : null, s.dx, s.dxNo, s.rx, s.rxNo, s.al];
  });
  notes.unshift(`V2 uses codes only: no record dates are read. Problem and drug status (active or resolved) is not part of V2. Age is whole years as of ${asOf || 'today'}.`);

  return { sections: [
    { id: 'overview', title: 'Case snapshot', kind: 'table', cols: ['Case', 'Age (years)', 'Sex', 'Coded problems', 'Problem records without a code', 'Coded drugs', 'Drug records without a code', 'Allergy records'], rows: overview },
    { id: 'problems', title: 'Coded problems', kind: 'table', cols: ['Case', 'Code', 'System', 'Name (demo dictionary)', 'Records'], rows: problems },
    { id: 'drugs', title: 'Coded drugs', kind: 'table', cols: ['Case', 'Code', 'Name (demo dictionary)', 'Records'], rows: drugs },
    { id: 'allergies', title: 'Allergies', kind: 'table', cols: ['Case', 'Allergen (as stored)', 'Name (demo dictionary)', 'Reaction', 'Severity', 'Records'], rows: allergies }
  ], notes };
}

const ANALYTICS = [
  { id: 'case-snapshot', title: 'Case snapshot', version: '1', v3: snapshotV2 }
];

function registerAll(engine) {
  if (!engine || typeof engine.register !== 'function') throw new Error('registerAll needs an engine with register()');
  for (const a of ANALYTICS) engine.register(a);
}

module.exports = { ANALYTICS, MAX_ROWS, registerAll, snapshotV2 };

module.exports.selftest = async () => {
  const assert = require('assert'), A = require('./case-analytics');
  for (const a of ANALYTICS) { const v = A.validateAnalytic(a); assert.ok(v.ok, a.id + ': ' + v.errors.join('; ')); }
  assert.deepStrictEqual(A.modesOf(ANALYTICS[0]), ['v2']);
  const rows = { p: [{ patient_id: 'p1', gender: 'female', age_years: 41 }], dx: [{ patient_id: 'p1', code: '44054006', code_system: 'http://snomed.info/sct', n: 2 }, { patient_id: 'p1', code: null, code_system: null, n: 1 }], rx: [], al: [] };
  const query = async sql => rows[Object.keys(SQL).find(k => SQL[k] === sql)];
  const out = await snapshotV2({}, { cases: ['p1'], asOf: null, query });
  const res = { provider: 'case-analytics', runId: 'r', mode: 'v2', scope: { cases: ['p1'], asOf: null }, sections: out.sections, notes: out.notes, evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  assert.ok(A.validateResult(res).ok, A.validateResult(res).errors.join('; '));
  assert.deepStrictEqual(out.sections[0].rows[0], ['p1', 41, 'female', 1, 1, 0, 0, 0]);
  assert.strictEqual(out.sections[1].rows[0][3], 'Diabetes mellitus type 2');
  console.log('case-catalog selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
