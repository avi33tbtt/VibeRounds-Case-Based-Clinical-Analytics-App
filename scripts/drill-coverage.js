'use strict';
// IMPROVE_PLAN D01: which parts of each analytic result can be traced to source records. Runs every registered analytic in every offered mode
// against a stub pool (made-up rows, no database) and counts table rows, chart points and timeline events with and without `drill` / `ref`.
//   node scripts/drill-coverage.js --write    rewrites docs/DRILL-COVERAGE.md and test/drill-coverage.allow.json
// A section the made-up rows leave empty is reported as "not exercised": nothing is claimed about it.
const fs = require('node:fs');
const path = require('node:path');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');

const DATE = '2024-01-01', LATER = '2024-05-01';
const base = (p, i, o) => ({ patient_id: p, gender: 'female', age_years: 50, n: 2, n_num: 2, lo: 7, hi: 8, v: 7 + i % 3, value: 7 + i % 3, d: i % 2 ? LATER : DATE,
  n_asof: 2, n_undated: 0, n_after: 0, n_active: 1, n_ended: 0, n_total: 2, first_date: DATE, last_date: LATER, first: DATE, last: LATER, recorded_date: DATE,
  date: DATE, start_date: DATE, end_date: LATER, status: 'active', source: 'name', reaction: 'rash', severity: 'mild', flag: 'H', min_gap: 30, max_gap: 90,
  n_after_supply: 0, n_overlap: 0, id: `f${i}`, ids: [`x${i}`, `y${i}`], ...o });
const list = o => Object.values(o || {}).filter(x => x && x.code);
const withText = (x, o) => ({ code: String(x.code), label: String(x.display || x.code).toLowerCase(), display: x.display, ...o });
const KINDS = {
  dx: list(T.CONDITIONS).map(x => withText(x, { code_system: T.SYSTEMS.snomed })),
  ob: list(T.LABS).flatMap(x => [withText(x, { code_system: T.SYSTEMS.loinc, unit: x.unit || '%' })]),
  rx: list(T.MEDICATIONS).map(x => withText(x, { medication_code: String(x.code), code_system: T.SYSTEMS.rxnorm })),
  al: list(T.ALLERGENS).map(x => withText(x, { code_system: T.SYSTEMS.snomed, substance: x.display })),
  pr: [{ code: '274795007', label: 'retinal exam' }, ...Object.values(T.SCREENINGS || {}).map(d => T.PROCEDURES && T.PROCEDURES[d.proc]).filter(x => x && x.code).map(x => ({ code: String(x.code), label: String((x.terms && x.terms[0]) || x.display || x.code).toLowerCase() }))], en: [{ code: 'AMB', encounter_type: 'AMB', label: 'office visit' }], im: [{ code: '140', vaccine_code: '140', label: 'influenza' }]
};
// `bare` (D11d): the source views of drugs, allergies and procedures answer nothing, so that findings which exist only through enrichment appear.
function stub(bare) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: true }] };   // D11d: V3 / V5 read the enrichment table
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    const from = [...sql.matchAll(/\bFROM (p|dx|ob|rx|pr|en|al|im)(?:_e)?\b/g)].pop();
    if (!from || (bare && ['rx', 'al', 'pr'].includes(from[1]) && !/_e$/.test(from[0]))) return { rows: [] };
    const kinds = from[1] === 'p' ? [{}] : from[0].endsWith('pr_e') ? KINDS.pr.map(k => ({ code_system: T.SYSTEMS.snomed, ...k })) : KINDS[from[1]];
    return { rows: kinds.flatMap((k, i) => [base('p1', i, k), base('p1', i + 1, { ...k, d: LATER })]) };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
const has = r => (Array.isArray(r) ? r.length > 0 : !!r);
function measure(s) {
  if (s.kind === 'table') return [s.rows.length, s.rows.filter((r, i) => has(s.drill && s.drill[i]) || has(s.enriched && s.enriched[i])).length];
  const items = s.kind === 'series' ? (s.series || []).flatMap(x => x.points) : s.kind === 'timeline' ? (s.lanes || []).flatMap(x => x.events) : null;
  return items && [items.length, items.filter(x => has(x.ref)).length];
}
async function coverage() {
  const eng = stub(), bare = stub(true), out = [];
  for (const a of eng.list()) for (const mode of a.modes) {
    let r;
    const req = { analyticId: a.id, scope: 'batch:demo', patientIds: ['p1'], mode, asOf: '2024-07-01', params: a.id === 'what-changed' ? { since: '2024-02-01' } : {} };
    try {
      r = await eng.run(req);
      if (mode === 'v3' || mode === 'v5') {   // a section the first run leaves empty is taken from the run without source drugs, allergies and procedures
        const other = (await bare.run(req)).sections, empty = s => { const m = measure(s); return m && !m[0]; };
        r = { ...r, sections: r.sections.map(s => (empty(s) && other.find(x => x.id === s.id)) || s) };
      }
    }
    catch (e) { out.push({ analytic: a.id, mode, section: '*', status: 'not run', total: 0, linked: 0 }); continue; }
    for (const s of r.sections) {
      const m = measure(s); if (!m) continue;
      const [total, linked] = m;
      out.push({ analytic: a.id, mode, section: s.id, total, linked, status: !total ? 'not exercised' : linked === total ? 'covered' : linked ? 'partial' : 'gap' });
    }
  }
  return out;
}
const keyOf = x => `${x.analytic}|${x.mode}|${x.section}`;
const open = rows => rows.filter(x => x.status !== 'covered').map(x => `${keyOf(x)}|${x.status}`).sort();
const isEnriched = x => x.mode === 'v3' || x.mode === 'v5';
const counts = rows => { const n = s => rows.filter(x => x.status === s).length; return `Sections: ${n('covered')} covered, ${n('partial')} partial, ${n('gap')} gap, ${n('not exercised')} not exercised, ${n('not run')} not run.`; };
const table = rows => ['| Analytic | Mode | Section | Status | Linked / items |', '|---|---|---|---|---|', ...rows.map(x => `| ${x.analytic} | ${x.mode.toUpperCase()} | ${x.section} | ${x.status} | ${x.linked} / ${x.total} |`)];
function report(rows) {
  const source = rows.filter(x => !isEnriched(x)), enriched = rows.filter(isEnriched);
  return ['# Drill-down coverage', '', 'Written by `node scripts/drill-coverage.js --write` (IMPROVE_PLAN D01). Do not edit by hand.', '',
    'Made-up rows from a stub pool; no database. First part: V1, V2 and V4. Second part: V3 and V5 (task D11d).', '',
    '## V1, V2 and V4', '', counts(source), '',
    'A summary table with one row per case holds counts, so it has no references; since task D04c it carries an `explain` (rule, what was searched) instead.', '',
    '`explain` today (V1, V2, V4): the overview of every per-case summary, care gaps (screenings, with codes searched), data quality (all tables), HbA1c and blood pressure detail tables.',
    'Still without `explain` (open): row-level explain, the other DM2 / HTN tables (treatment, screening, complications, metformin safety), and the what-changed / case-pathway event tables.', '',
    ...table(source), '', '## V3 and V5', '', counts(enriched), '',
    'A row is linked by `drill` (a source-coded record) or `enriched` (a record that used an approved decision).', '', ...table(enriched), ''].join('\n');
}
module.exports = { coverage, open, report };
if (require.main === module) coverage().then(rows => {
  if (!process.argv.includes('--write')) { console.log(report(rows)); return; }
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'DRILL-COVERAGE.md'), report(rows));
  fs.writeFileSync(path.join(__dirname, '..', 'test', 'drill-coverage.allow.json'), JSON.stringify(open(rows), null, 1) + '\n');
});
