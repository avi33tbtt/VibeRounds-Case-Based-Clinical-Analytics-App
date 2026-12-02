'use strict';
// npm run smoke (tracker D9a; D9b adds analytics 4, 5, 6, 10, 11, 12, 13). Runs the case analytics over the six-case demo pack
// on a real PostgreSQL database and checks the VALUES, not just the shape: counts add up, timelines are ordered, nothing is dated
// past the as-of date, V1/V2 show no dates, no patient name leaks. Needs SMOKE_DATABASE_URL (a database you can write to: it
// creates the app tables if missing and imports the pack as one temporary batch, which it deletes again; it never drops tables).
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PART1 = ['case-snapshot', 'problem-list', 'medication-history', 'medication-safety', 'allergy-profile', 'comorbidity-burden'];
const MODES = ['v1', 'v2', 'v4'], ASOFS = ['2026-03-01', '2022-06-01'];
const NAMES = ['Demo Case', 'Demo'];   // the pack's patient name parts (alias text) must never appear in a result

// [overview column, detail section]: for each case the overview number equals the number of detail rows of that case.
const COUNTS = {
  'case-snapshot': { v2: [['Coded problems', 'problems'], ['Coded drugs', 'drugs']], v4: [['Coded problems', 'problems'], ['Coded drugs', 'drugs']] },
  'problem-list': { v2: [['Coded problems', 'problems']], v4: [['Coded problems', 'chronology']] },
  'medication-history': { v2: [['Coded drugs', 'drugs']], v4: [['Coded drugs', 'drugs']] },
  'medication-safety': { v1: [['Risky pairs found', 'pairs']], v2: [['Risky pairs found', 'pairs']], v4: [['Risky pairs listed', 'pairs']] },
  'allergy-profile': { v2: [['Coded allergens', 'allergens']], v4: [['Coded allergens', 'chronology']] },
  'comorbidity-burden': { v1: [['Pairs', 'pairs']], v2: [['Pairs', 'pairs']] },
};
// [section, order column, first-date column, last-date column or null]: ordered timelines (V4)
const ORDERED = { 'problem-list': [['chronology', 'Order', 'First recorded', 'Last recorded']], 'medication-history': [['drugs', 'Order', 'First prescribed', 'Last prescribed']],
  'allergy-profile': [['chronology', 'Order', 'First recorded', 'Last recorded']], 'comorbidity-burden': [['accrual', 'Order', 'First recorded', 'Last recorded']] };
// [analytic A mode, A section, A column, analytic B mode, B section, B column]: the same fact reported by two analytics
const CROSS = [['case-snapshot', 'v2', 'overview', 'Coded problems', 'problem-list', 'v2', 'overview', 'Coded problems'], ['case-snapshot', 'v2', 'overview', 'Coded drugs', 'medication-history', 'v2', 'overview', 'Coded drugs'],
  ['case-snapshot', 'v4', 'overview', 'Coded problems', 'problem-list', 'v4', 'overview', 'Coded problems'], ['case-snapshot', 'v4', 'overview', 'Coded drugs', 'medication-history', 'v4', 'overview', 'Coded drugs']];

const sec = (r, id) => (r.sections || []).find(s => s.id === id);
const colOf = (s, name) => s.cols.indexOf(name);
const caseRows = (s, c) => s.rows.filter(x => x[0] === c);
const nPairs = n => n * (n - 1) / 2;

// ---- pure checks: each returns a list of problem texts ----
function genericProblems(r, { mode, asOf, ids }) {
  const p = [], text = JSON.stringify(r);
  for (const n of NAMES) if (text.includes(n)) p.push(`the result contains "${n}" (a patient name part)`);
  const dated = [];
  for (const s of r.sections || []) if (s.kind === 'table') for (const row of s.rows) for (const v of row) if (typeof v === 'string' && DATE.test(v)) dated.push(v);
  if (mode !== 'v4' && dated.length) p.push(`${mode.toUpperCase()} shows a date (${dated[0]}); only V4 may`);
  if (mode === 'v4') for (const v of dated) if (v > asOf) { p.push(`a date ${v} is after the as-of date ${asOf}`); break; }
  const ov = sec(r, 'overview');
  if (!ov) p.push('no overview section');
  else { if (ov.rows.length !== ids.length) p.push(`overview has ${ov.rows.length} rows, expected ${ids.length}`); for (const c of ids) if (caseRows(ov, c).length !== 1) p.push(`overview has ${caseRows(ov, c).length} rows for ${c}`); }
  for (const s of r.sections || []) if (s.kind === 'table') for (const row of s.rows) if (!ids.includes(row[0])) { p.push(`section ${s.id} has a row for an unknown case "${row[0]}"`); break; }
  return p;
}
function countProblems(id, mode, r) {
  const p = [], ov = sec(r, 'overview'); if (!ov) return ['no overview section'];
  for (const [col, det] of (COUNTS[id] || {})[mode] || []) {
    const d = sec(r, det), i = colOf(ov, col);
    if (!d || i < 0) { p.push(`missing ${!d ? 'section ' + det : 'column ' + col}`); continue; }
    for (const row of ov.rows) if (row[i] !== caseRows(d, row[0]).length) p.push(`${row[0]}: ${col} says ${row[i]} but ${det} lists ${caseRows(d, row[0]).length}`);
  }
  if (id === 'comorbidity-burden') {
    const cc = ov.cols.findIndex(c => /^Chronic conditions/.test(c)), pc = colOf(ov, 'Pairs');
    if (cc < 0 || pc < 0) p.push('missing the chronic condition or pairs column');
    else for (const row of ov.rows) if (row[pc] !== nPairs(row[cc])) p.push(`${row[0]}: ${row[cc]} conditions should give ${nPairs(row[cc])} pairs, not ${row[pc]}`);
    if (mode === 'v4') { const a = sec(r, 'accrual'), i = colOf(ov, 'Chronic conditions'); if (a && i >= 0) for (const row of ov.rows) if (row[i] !== caseRows(a, row[0]).length) p.push(`${row[0]}: ${row[i]} chronic conditions but ${caseRows(a, row[0]).length} accrual rows`); }
  }
  if (id === 'problem-list' && mode === 'v4') { const [n, a, e, x] = ['Coded problems', 'Active', 'Resolved', 'No status'].map(c => colOf(ov, c)); for (const row of ov.rows) if (row[a] + row[e] + row[x] !== row[n]) p.push(`${row[0]}: active + resolved + no status is ${row[a] + row[e] + row[x]}, not ${row[n]}`); }
  return p;
}
function orderProblems(id, mode, r) {
  const p = []; if (mode !== 'v4') return p;
  for (const [sid, oc, fc, lc] of ORDERED[id] || []) {
    const s = sec(r, sid); if (!s) { p.push(`missing section ${sid}`); continue; }
    const [o, f, l] = [oc, fc, lc].map(c => c ? colOf(s, c) : -1); if (o < 0 || f < 0) { p.push(`missing column in ${sid}`); continue; }
    for (const c of [...new Set(s.rows.map(x => x[0]))]) {
      const rows = caseRows(s, c); let prev = null, seenNull = false, k = 0;   // dated rows are numbered 1, 2, 3 ...; an undated row has no order
      rows.forEach(row => {
        if (row[f] === null) { if (row[o] !== null) p.push(`${c}: ${sid} gives an undated row the order ${row[o]}`); }
        else if (row[o] !== ++k) p.push(`${c}: ${sid} order is ${row[o]} where ${k} was expected`);
        if (row[f] === null) seenNull = true; else { if (seenNull) p.push(`${c}: ${sid} has a dated row after an undated one`); if (prev !== null && row[f] < prev) p.push(`${c}: ${sid} dates go backwards (${prev} then ${row[f]})`); prev = row[f]; }
        if (l >= 0 && row[f] !== null && row[l] !== null && row[l] < row[f]) p.push(`${c}: ${sid} last date ${row[l]} is before first date ${row[f]}`);
      });
    }
  }
  return p;
}
function crossProblems(res, onlyMode = null) {   // res[analytic][mode] = result; onlyMode limits the checks to rows of one mode
  const p = [];
  for (const [a, am, as, ac, b, bm, bs, bc] of CROSS) {
    if (onlyMode && am !== onlyMode) continue;
    const A = res[a] && res[a][am] && sec(res[a][am], as), B = res[b] && res[b][bm] && sec(res[b][bm], bs); if (!A || !B) { p.push(`cross check ${a} ${am} / ${b} ${bm}: result missing`); continue; }
    const i = colOf(A, ac), j = colOf(B, bc); if (i < 0 || j < 0) { p.push(`cross check ${a} / ${b}: column missing`); continue; }
    for (const row of A.rows) { const o = B.rows.find(x => x[0] === row[0]); if (!o || o[j] !== row[i]) p.push(`${row[0]}: ${a} ${am} ${ac} = ${row[i]} but ${b} ${bm} ${bc} = ${o && o[j]}`); }
  }
  return p;
}

async function main(env = process.env, out = console.log) {
  const url = env.SMOKE_DATABASE_URL;
  if (!url) { out('smoke: SMOKE_DATABASE_URL is not set, so nothing was run. Point it at a PostgreSQL database you can write to (the smoke test creates the app tables if missing, imports a temporary batch and deletes it).'); return 2; }
  const { Pool } = require('pg'), S = require('./server'), { buildDemoPack } = require('./demo-pack'), { validateResult } = require('./case-analytics');
  const pool = new Pool({ connectionString: url }), quiet = { log() {}, info() {}, warn() {}, error() {} }, pw = 'smoke-' + Math.random().toString(36).slice(2);
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: pw }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const base = `http://127.0.0.1:${srv.address().port}`, batch = 'smoke_' + Date.now().toString(36);
  const call = (path, body, method = 'POST') => fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-import-password': pw }, body: method === 'DELETE' ? undefined : JSON.stringify(body) });
  let failed = 0, passed = 0, imported = false;
  const report = (name, problems) => { if (problems.length) { failed++; out(`FAIL ${name}`); for (const x of problems.slice(0, 5)) out(`     ${x}`); } else { passed++; out(`ok   ${name}`); } };
  try {
    const init = await call('/api/init-schema', {}); report('create tables', init.status === 200 ? [] : [`HTTP ${init.status}`]);
    const pack = buildDemoPack(), pids = pack.cases.map(c => c.patientId), ids = pids.map(x => `batch:${batch}/${x}`);   // results name a case by its patient id
    const imp = await call('/api/import-fhir', { attested: true, batchId: batch, bundle: pack.bundle }); imported = imp.status === 200;
    report(`import demo pack (${pack.cases.length} cases)`, imported ? [] : [`HTTP ${imp.status}`]);
    if (!imported) return 1;
    const catalog = await (await fetch(base + '/api/case-analytics/catalog')).json(), have = new Map(catalog.analytics.map(a => [a.id, a.modes]));
    for (const asOf of ASOFS) {
      const res = {};
      for (const id of PART1) for (const mode of MODES) {
        if (!(have.get(id) || []).includes(mode)) { report(`${id} ${mode} is offered`, [`not in the catalog`]); continue; }
        if (mode !== 'v4' && asOf !== ASOFS[0]) continue;
        const r = await call('/api/case-analytics/run', { id, mode, cases: ids, context: { asOf } }), j = await r.json();
        if (r.status !== 200) { report(`${id} ${mode} as of ${asOf}`, [`HTTP ${r.status}: ${JSON.stringify(j).slice(0, 120)}`]); continue; }
        (res[id] = res[id] || {})[mode] = j.result;
        const v = validateResult(j.result);
        report(`${id} ${mode} as of ${asOf}`, [...(v.ok ? [] : v.errors), ...genericProblems(j.result, { mode, asOf, ids: pids }), ...countProblems(id, mode, j.result), ...orderProblems(id, mode, j.result)]);
      }
      report(`analytics agree with each other as of ${asOf}`, crossProblems(res, asOf === ASOFS[0] ? null : 'v4'));
    }
  } finally {
    if (imported) { const d = await call(`/api/batches/${batch}`, undefined, 'DELETE'); out(d.status === 200 ? `ok   temporary batch ${batch} deleted` : `WARN temporary batch ${batch} was not deleted (HTTP ${d.status})`); }
    await new Promise(r => srv.close(r)); await pool.end();
  }
  out(`smoke: ${passed} ok, ${failed} failed`);
  return failed ? 1 : 0;
}

module.exports = { main, genericProblems, countProblems, orderProblems, crossProblems, PART1, MODES, ASOFS, COUNTS, ORDERED, CROSS };
if (require.main === module) main().then(c => process.exit(c), e => { console.error('smoke: ' + (e && e.message || e)); process.exit(1); });
