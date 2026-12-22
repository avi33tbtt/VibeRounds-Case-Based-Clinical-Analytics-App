'use strict';
// npm run smoke (tracker D9a: analytics 1, 2, 3, 7, 8, 9; D9b: analytics 4, 5, 6, 10, 11, 12, 13). Runs the case analytics over the six-case demo pack
// on a real PostgreSQL database and checks the VALUES, not just the shape: counts add up, timelines are ordered, nothing is dated
// past the as-of date, V1/V2 show no dates, no patient name leaks. Needs SMOKE_DATABASE_URL (a database you can write to: it
// creates the app tables if missing and imports the pack as one temporary batch, which it deletes again; it never drops tables).
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PART1 = ['case-snapshot', 'problem-list', 'medication-history', 'medication-safety', 'allergy-profile', 'comorbidity-burden'];
const PART2 = ['lab-trends', 'chronic-control', 'encounter-history', 'care-gaps', 'case-pathway', 'what-changed', 'data-quality'];
const MODES = ['v1', 'v2', 'v4'], ASOFS = ['2026-03-01', '2022-06-01'];
const V4_ONLY = ['case-pathway', 'what-changed'];            // these two are offered in V4 only
const SINCE = { '2026-03-01': '2024-01-01', '2022-06-01': '2020-01-01' };   // params.since for what-changed, per as-of date
const modesOf = id => (V4_ONLY.includes(id) ? ['v4'] : MODES);
const paramsOf = (id, asOf) => (id === 'what-changed' ? { since: SINCE[asOf] } : {});
const NAMES = ['Demo Case', 'Demo'];   // the pack's patient name parts (alias text) must never appear in a result

// [overview column, detail section]: for each case the overview number equals the number of detail rows of that case.
const COUNTS = {
  'case-snapshot': { v2: [['Coded problems', 'problems'], ['Coded drugs', 'drugs']], v4: [['Coded problems', 'problems'], ['Coded drugs', 'drugs']] },
  'problem-list': { v2: [['Coded problems', 'problems']], v4: [['Coded problems', 'chronology']] },
  'medication-history': { v2: [['Coded drugs', 'drugs']], v4: [['Coded drugs', 'drugs']] },
  'medication-safety': { v1: [['Risky pairs found', 'pairs']], v2: [['Risky pairs found', 'pairs']], v4: [['Risky pairs listed', 'pairs']] },
  'allergy-profile': { v2: [['Coded allergens', 'allergens']], v4: [['Coded allergens', 'chronology']] },
  'comorbidity-burden': { v1: [['Pairs', 'pairs']], v2: [['Pairs', 'pairs']] },
  'lab-trends': { v2: [['Test code and unit rows', 'tests']], v4: [['Test code and unit rows', 'tests']] },
  'case-pathway': { v4: [['Events placed', 'events']] },
  'what-changed': { v4: [['New problems', 'problems'], ['Lab or vital codes with a value since', 'results']] },
};
// D9b: [overview column, detail section, detail column to add up (null = count the rows), filter column, filter value]: for each case the overview number equals the sum.
const SUMS = {
  'lab-trends': { v2: [['Coded records with a number', 'tests', 'Numeric values']], v4: [['Numeric records used', 'tests', 'Numeric records used']] },
  'encounter-history': {
    v2: [['Encounter records', 'classes', 'Records']],
    v4: [['Encounters (start on or before as-of)', 'timeline', 'Records'], ['Encounters (start on or before as-of)', 'classes', 'Records'],
      ['Emergency visits (class EMER)', 'classes', 'Records', 'Class code (as stored)', 'EMER'], ['Admissions (class IMP)', 'classes', 'Records', 'Class code (as stored)', 'IMP'],
      ['Admissions that are readmissions (within 30 days)', 'readmissions', 'Records']] },
  'care-gaps': {
    v2: [['Screenings eligible (demo rules)', 'screenings', null, 'Eligible', 'yes']],
    v4: [['Screenings eligible (demo rules)', 'screenings', null, 'Eligible', 'yes'], ['Inside interval', 'screenings', null, 'Status', 'inside interval'], ['Overdue', 'screenings', null, 'Status', 'overdue'],
      ['Only undated records', 'screenings', null, 'Status', 'only undated records'], ['Eligibility unknown', 'screenings', null, 'Status', 'eligibility unknown']] },
  'what-changed': { v4: [['New drugs', 'drugs', null, 'Change', 'New since'], ['Drugs with no record since', 'drugs', null, 'Change', 'No record since']] },
  'data-quality': {
    v1: [['Records rated (problems, observations, medications, procedures, encounters)', 'domains', 'Records'], ['With a name', 'domains', 'With a name'], ['With a narrative', 'domains', 'With a narrative'], ['With neither', 'domains', 'With neither']],
    v2: [['Records', 'domains', 'Records'], ['Records with a code', 'domains', 'With a code'], ['Records without a code', 'domains', 'Without a code'], ['Coded records with an unknown code system', 'domains', 'Coded, other system']],
    v4: [['Records', 'domains', 'Records'], ['Dated records', 'domains', 'Dated']] },
};
// [section, order column, first-date column, last-date column or null]: ordered timelines (V4)
const ORDERED = { 'problem-list': [['chronology', 'Order', 'First recorded', 'Last recorded']], 'medication-history': [['drugs', 'Order', 'First prescribed', 'Last prescribed']],
  'allergy-profile': [['chronology', 'Order', 'First recorded', 'Last recorded']], 'comorbidity-burden': [['accrual', 'Order', 'First recorded', 'Last recorded']],
  'encounter-history': [['timeline', 'Order', 'Start', null]], 'case-pathway': [['events', 'Order', 'Date', null]] };
// [analytic A mode, A section, A column, analytic B mode, B section, B column]: the same fact reported by two analytics
const CROSS = [['case-snapshot', 'v2', 'overview', 'Coded problems', 'problem-list', 'v2', 'overview', 'Coded problems'], ['case-snapshot', 'v2', 'overview', 'Coded drugs', 'medication-history', 'v2', 'overview', 'Coded drugs'],
  ['case-snapshot', 'v4', 'overview', 'Coded problems', 'problem-list', 'v4', 'overview', 'Coded problems'], ['case-snapshot', 'v4', 'overview', 'Coded drugs', 'medication-history', 'v4', 'overview', 'Coded drugs']];

const sec = (r, id) => (r.sections || []).find(s => s.id === id);
const colOf = (s, name) => s.cols.indexOf(name);
const caseRows = (s, c) => s.rows.filter(x => x[0] === c);
const nPairs = n => n * (n - 1) / 2;

// ---- pure checks: each returns a list of problem texts ----
function genericProblems(r, { mode, asOf, ids }) {
  const p = [], text = JSON.stringify(r).replace(/Demo (?=thresholds)/g, '');   // that fixed note wording is not a patient name
  for (const n of NAMES) if (text.includes(n)) p.push(`the result contains "${n}" (a patient name part)`);
  const dated = [];
  for (const s of r.sections || []) if (s.kind === 'table') for (const row of s.rows) row.forEach((v, i) => { if (s.cols[i] !== 'Next due' && typeof v === 'string' && DATE.test(v)) dated.push(v); });   // "Next due" is a computed future date, not a record date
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
// D9b: an overview number equals the sum (or the filtered row count) of a detail column, per case.
function sumProblems(id, mode, r) {
  const rules = (SUMS[id] || {})[mode] || []; if (!rules.length) return [];
  const p = [], ov = sec(r, 'overview'); if (!ov) return ['no overview section'];
  for (const [col, det, add, fcol, fval] of rules) {
    const d = sec(r, det), i = colOf(ov, col), a = add === null || add === undefined ? -1 : d ? colOf(d, add) : -1, f = fcol ? (d ? colOf(d, fcol) : -1) : -1;
    if (!d || i < 0 || (add && a < 0) || (fcol && f < 0)) { p.push(`missing ${!d ? 'section ' + det : i < 0 ? 'column ' + col : 'column in ' + det}`); continue; }
    for (const row of ov.rows) {
      const got = caseRows(d, row[0]).filter(x => !fcol || x[f] === fval).reduce((s, x) => s + (add ? (typeof x[a] === 'number' ? x[a] : 0) : 1), 0);
      if (row[i] !== got) p.push(`${row[0]}: ${col} says ${row[i]} but ${det}${fcol ? ' (' + fcol + ' = ' + fval + ')' : ''} ${add ? 'adds up to' : 'lists'} ${got}`);
    }
  }
  return p;
}
// D9b: data quality. Each row of the domain table adds up by itself, and the years table adds up to the dated records.
function dqProblems(mode, r) {
  const p = [], d = sec(r, 'domains'); if (!d) return ['missing section domains'];
  const c = n => colOf(d, n), n = v => (typeof v === 'number' ? v : 0);
  const need = { v1: ['Records', 'With a name', 'With a narrative', 'With both', 'With neither'], v2: ['Records', 'With a code', 'Without a code', 'Coded, known system', 'Coded, other system', 'Coded, no system stated'], v4: ['Records', 'Dated', 'Undated', 'Date not a real date (allergies)'] }[mode] || [];
  const gap = need.find(x => c(x) < 0); if (gap) return [`missing column ${gap}`];
  for (const row of d.rows) {
    const who = `${row[0]} ${row[1]}`;
    if (mode === 'v1' && n(row[c('With a name')]) + n(row[c('With a narrative')]) - n(row[c('With both')]) + n(row[c('With neither')]) !== row[c('Records')]) p.push(`${who}: name + narrative - both + neither is not ${row[c('Records')]}`);
    if (mode === 'v2') {
      if (n(row[c('With a code')]) + n(row[c('Without a code')]) !== row[c('Records')]) p.push(`${who}: with a code + without a code is not ${row[c('Records')]}`);
      const k = row[c('Coded, known system')];
      if (k !== null && n(k) + n(row[c('Coded, other system')]) + n(row[c('Coded, no system stated')]) !== row[c('With a code')]) p.push(`${who}: known + other + no system is not ${row[c('With a code')]}`);
    }
    if (mode === 'v4' && n(row[c('Dated')]) + n(row[c('Undated')]) + n(row[c('Date not a real date (allergies)')]) !== row[c('Records')]) p.push(`${who}: dated + undated + not a real date is not ${row[c('Records')]}`);
  }
  if (mode === 'v4') {
    const y = sec(r, 'years'); if (!y) return [...p, 'missing section years'];
    for (const row of d.rows) { const got = y.rows.filter(x => x[0] === row[0] && x[1] === row[1]).reduce((s, x) => s + n(x[3]), 0); if (got !== n(row[c('Dated')])) p.push(`${row[0]} ${row[1]}: years add up to ${got} but ${n(row[c('Dated')])} records are dated`); }
    const ov = sec(r, 'overview'), un = ov && colOf(ov, 'Records without a usable date'), dt = ov && colOf(ov, 'Dated records'), tot = ov && colOf(ov, 'Records');
    if (ov && un >= 0 && dt >= 0 && tot >= 0) for (const row of ov.rows) if (row[dt] + row[un] !== row[tot]) p.push(`${row[0]}: dated + without a usable date is ${row[dt] + row[un]}, not ${row[tot]}`);
  }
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

// CP7: case patterns over the demo pack. The comparison table must agree with the cases it summarises (counts of kinds only), and no patient name leaks.
function patternsProblems(status, j, keys) {
  const p = []; if (status !== 200 || !j || j.success !== true) return [`HTTP ${status}: ${JSON.stringify(j).slice(0, 120)}`];
  if (!Array.isArray(j.cases) || j.cases.length !== keys.length) return [`expected ${keys.length} cases, got ${(j.cases || []).length}`];
  j.cases.forEach((c, i) => { if (c.key !== keys[i]) p.push(`case ${i} is ${c.key}, expected ${keys[i]} (order lost)`); if (!c.found) p.push(`${c.key} was not found`); });
  const cmp = j.comparison; if (!cmp) return [...p, 'no comparison for 2 or more found cases'];
  const found = j.cases.filter(c => c.found); if (JSON.stringify(cmp.keys) !== JSON.stringify(found.map(c => c.key))) p.push('comparison keys differ from the found cases');
  const seen = new Set();
  for (const r of cmp.rows || []) {
    seen.add(r.kind);
    found.forEach((c, i) => { const n = (c.patterns || []).filter(x => x.kind === r.kind).length; if (r.counts[i] !== n) p.push(`${r.kind}: table says ${r.counts[i]} for ${c.key} but the case has ${n}`); });
    const w = r.counts.filter(n => n > 0).length; if (r.casesWith !== w || r.shared !== (w >= 2) || w === 0) p.push(`${r.kind}: casesWith ${r.casesWith} / shared ${r.shared} does not match the counts`);
  }
  for (const c of found) for (const x of c.patterns || []) if (!seen.has(x.kind)) p.push(`${c.key}: kind ${x.kind} is missing from the table`);
  if (JSON.stringify(cmp.sharedKinds) !== JSON.stringify((cmp.rows || []).filter(r => r.shared).map(r => r.kind))) p.push('sharedKinds does not match the rows');
  const text = JSON.stringify(j).replace(/Demo (?=links from)/g, '');   // that fixed note wording is not a patient name
  for (const n of NAMES) if (text.includes(n)) p.push(`the result contains "${n}" (a patient name part)`);
  return p;
}

// ---- G4: V3 and V5 on the text-only demo case ----
// Codes come only from the demo dictionary, for a string that IS one of its terms (or starts with one). Nothing clinical is made up here.
const ENR_DICTS = { dx: ['CONDITIONS', 'snomed'], rx: ['MEDICATIONS', 'rxnorm'] };
function dictDecision(domain, text) {
  const T = require('./terminology'), [dict, system] = ENR_DICTS[domain], t = String(text).toLowerCase();
  const d = Object.values(T[dict]).find(x => (x.terms || []).some(w => t === w.toLowerCase() || t.startsWith(w.toLowerCase() + ' ')));
  return d ? { system: T.SYSTEMS[system], code: d.code, display: d.display } : null;
}
// The codes that approved or edited, confirmed decisions give to the strings of a coverage reply.
const decidedCodes = strings => [...new Set(strings.map(s => s.enrichment).filter(e => e && ['approved', 'edited'].includes(e.status) && e.assertion === 'confirmed' && e.system && e.code).map(e => String(e.code)))].sort();
// base = the V2 (or V4) result, r = the V3 (or V5) result of one analytic.
function enrichProblems(base, r, { asOf, ids }) {
  const dated = r.mode === 'v5', p = genericProblems(r, { mode: dated ? 'v4' : 'v2', asOf, ids }).map(x => x.replace(/^V2 shows/, 'V3 shows'));
  const extra = (r.sections || []).filter(s => /^enriched/.test(s.id));
  if (!extra.length) p.push('no enriched section');
  const had = new Set((base.sections || []).map(s => s.id));
  for (const id of had) if (!sec(r, id)) p.push(`source section ${id} is missing`);
  for (const row of require('./case-analytics').compareResults(base, r).sections[0].rows) if (had.has(row[0]) && (row[4] !== 0 || row[2] !== row[3])) p.push(`source section ${row[0]} changed under enrichment`);
  return p;
}
// The enriched problem list of one case names exactly the codes the decisions give.
function enrichedCodeProblems(r, pid, expected) {
  const s = sec(r, 'enriched'), i = s ? colOf(s, 'Code (enriched)') : -1;
  if (!s || i < 0) return ['no enriched problem section'];
  const got = [...new Set(caseRows(s, pid).map(x => String(x[i])))].sort();
  return JSON.stringify(got) === JSON.stringify(expected) ? [] : [`enriched codes are [${got.join(', ')}], expected [${expected.join(', ')}]`];
}
// Decisions are shared by the whole database: only strings with no decision get one, and only the rows added here are deleted again (the caller does that).
async function enrichmentChecks({ pool, base, batch, pid, have, report, added }) {
  const key = `batch:${batch}/${pid}`, asOf = ASOFS[0];
  const coverage = async domain => (await (await fetch(`${base}/api/enrichment/coverage?cases=${encodeURIComponent(key)}&domain=${domain}`)).json()).coverage;
  const expected = {};
  for (const domain of Object.keys(ENR_DICTS)) {
    const before = await coverage(domain);
    if (!before) { report(`enrichment: ${domain} coverage of the text-only case`, ['no coverage in the reply']); return; }
    for (const s of before.strings) {
      const d = s.enrichment ? null : dictDecision(domain, s.text); if (!d) continue;
      const q = await pool.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ($1, $2, $3, $4, $5, 'confirmed', 'approved', 'smoke', NOW()) ON CONFLICT (domain, text_key) DO NOTHING RETURNING id", [domain, s.text, d.system, d.code, d.display]);
      added.push(...q.rows.map(x => x.id));
    }
    expected[domain] = decidedCodes((await coverage(domain)).strings);
    report(`enrichment: ${domain} strings of the text-only case have decisions`, expected[domain].length ? [] : ['no string has a usable decision']);
  }
  const run = async (id, mode) => { const r = await fetch(base + '/api/case-analytics/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, mode, cases: [key], context: { asOf } }) }); const j = await r.json(); if (r.status !== 200) throw new Error(`${id} ${mode}: HTTP ${r.status}`); return j.result; };
  for (const [id, modes] of have) for (const [low, high] of [['v2', 'v3'], ['v4', 'v5']]) {
    if (!modes.includes(high)) continue;
    try {
      const b = await run(id, low), r = await run(id, high), p = enrichProblems(b, r, { asOf, ids: [pid] });
      if (id === 'problem-list') p.push(...enrichedCodeProblems(r, pid, expected.dx));
      report(`enrichment: ${id} ${high} on the text-only case`, p);
    } catch (e) { report(`enrichment: ${id} ${high} on the text-only case`, [e.message]); }
  }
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
  const added = [];                                                // enrichment decisions this run inserted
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
      for (const id of [...PART1, ...PART2]) for (const mode of modesOf(id)) {
        if (!(have.get(id) || []).includes(mode)) { report(`${id} ${mode} is offered`, [`not in the catalog`]); continue; }
        if (mode !== 'v4' && asOf !== ASOFS[0]) continue;
        const r = await call('/api/case-analytics/run', { id, mode, cases: ids, context: { asOf }, args: paramsOf(id, asOf) }), j = await r.json();
        if (r.status !== 200) { report(`${id} ${mode} as of ${asOf}`, [`HTTP ${r.status}: ${JSON.stringify(j).slice(0, 120)}`]); continue; }
        (res[id] = res[id] || {})[mode] = j.result;
        const v = validateResult(j.result);
        report(`${id} ${mode} as of ${asOf}`, [...(v.ok ? [] : v.errors), ...genericProblems(j.result, { mode, asOf, ids: pids }), ...countProblems(id, mode, j.result), ...sumProblems(id, mode, j.result), ...(id === 'data-quality' ? dqProblems(mode, j.result) : []), ...orderProblems(id, mode, j.result)]);
      }
      report(`analytics agree with each other as of ${asOf}`, crossProblems(res, asOf === ASOFS[0] ? null : 'v4'));
    }
    { const keys = ids.slice(0, 5), r = await call('/api/case-patterns', { cases: keys }); report(`case patterns compare ${keys.length} demo cases`, patternsProblems(r.status, await r.json().catch(() => null), keys)); }
    await enrichmentChecks({ pool, base, batch, pid: pack.cases.find(c => c.profile === 'text-only').patientId, have, report, added });
  } finally {
    if (added.length) { try { await pool.query('DELETE FROM code_enrichment WHERE id = ANY($1::int[])', [added]); out(`ok   ${added.length} temporary enrichment decision(s) deleted`); } catch { failed++; out(`FAIL temporary enrichment decisions were not deleted (ids ${added.join(', ')})`); } }
    if (imported) { const d = await call(`/api/batches/${batch}`, undefined, 'DELETE'); out(d.status === 200 ? `ok   temporary batch ${batch} deleted` : `WARN temporary batch ${batch} was not deleted (HTTP ${d.status})`); }
    await new Promise(r => srv.close(r)); await pool.end();
  }
  out(`smoke: ${passed} ok, ${failed} failed`);
  return failed ? 1 : 0;
}

module.exports = { main, dictDecision, decidedCodes, enrichProblems, enrichedCodeProblems, genericProblems, countProblems, sumProblems, dqProblems, orderProblems, crossProblems, patternsProblems, PART1, PART2, MODES, ASOFS, COUNTS, SUMS, ORDERED, CROSS, V4_ONLY, SINCE, modesOf, paramsOf };
if (require.main === module) main().then(c => process.exit(c), e => { console.error('smoke: ' + (e && e.message || e)); process.exit(1); });
