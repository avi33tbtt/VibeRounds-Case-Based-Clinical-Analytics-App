'use strict';
// Case patterns, core (tracker row CP1). PROTOTYPE. Synthetic or de-identified data only. Not for clinical use.
// What stands out in ONE case's own dated record. Pure functions, no database, no route (the route is CP4).
//
// The cohort app finds patterns by counting many patients; one case cannot support that. These patterns are DESCRIPTIVE: they read the Explorer record
// (explorer.js shapeDetail: timeline, labs with flags, undated counts) and say what repeats or changes. Nothing is judged or diagnosed (CD-8):
// "no record found" is not "not done".
//
//   analyze(record, { windowDays?: 30, minRepeats?: 3 }) -> { found: true, patient, counts, span, patterns, notes }
//   pattern: { id, kind, title, summary, detail, evidence: [{ date, type, label }] }   (evidence at most 12 rows)
//   kinds in this row: 'admissions' (hospital stays, readmission within windowDays of the previous stay ending, emergency visits)
//                      'lab-trend' (a lab with at least minRepeats numeric dated results in its most common unit)
//                      'after-diagnosis' (CP2: for each diagnosis the demo dictionary knows, the first linked drug and the first linked lab recorded on or after the
//                                         diagnosis date, in days; "first recorded N days after", never a judgement)
//                      'linked-care' (CP2: the dictionary links of each known diagnosis that have a record with the exact code; dates are NOT read here)
//                      'repeats' (CP3: the same coded lab, procedure or drug at least minRepeats times: median days between, longest gap, days since the last one
//                                 against its own usual gap; counted to the last dated record of the case, not to today)
//                      'busiest-period' (CP3: the windowDays window with the most records, at least 4 records of at least 3 kinds)
//                      'order' (CP3: record kinds that follow each other within windowDays, at least minRepeats times: count and median days)
//   also: out.timeline (CP3: dated records for drawing, at most 400, the most recent) and a note that counts the records without a date.
// The links are the demo links of case-expected.js (expectedFor), not a clinical reference (CD-8).
//   route (CP4): POST /api/case-patterns { cases: [1 to 5 case keys], windowDays?: 1..365, minRepeats?: 2..10 }
//        -> { success, demo: true, settings, cases: [{ key, found: true, ...analyze() } | { key, found: false }] }   (case order kept)
//        Input is checked before any read (bad input is 400 and nothing is loaded); a missing case is reported with found:false, never thrown; a failure is a
//        500 that says nothing about the data. Reads through app.locals.explorerLoadCase (the read-only Explorer record). Audit: phi.view, counts only.
//   compare (CP7): across 2 or more FOUND cases, which pattern kinds each case has (a count per case) and which kinds are shared by 2 or more cases.
//        Counts of kinds only; nothing statistical is claimed from 2 to 5 cases. The route adds it as `comparison` (null with fewer than 2 found cases).
// Self-test:  node case-patterns.js --selftest

const T = require('./terminology');
const { expectedFor, NOTE: LINKS_NOTE } = require('./case-expected');
const CS = require('./case-scope');
const EXACT_NOTE = 'Exact codes only: a record coded with a subtype is not counted as the broader code here.';

const DAY_MS = 86400000, EVIDENCE_MAX = 12;
const DEFAULTS = { windowDays: 30, minRepeats: 3 };
const MAX_CASES = 5;
const FLAGGED = ['high', 'low', 'abnormal'];

const dayOf = s => { const t = typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? Date.parse(s.slice(0, 10) + 'T00:00:00Z') : NaN; return Number.isFinite(t) ? Math.floor(t / DAY_MS) : null; };
const round = (x, n = 1) => (Number.isFinite(x) ? Math.round(x * 10 ** n) / 10 ** n : null);
const plural = (n, w, p) => `${n} ${n === 1 ? w : (p || w + 's')}`;
const clampInt = (v, lo, hi, d) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };
const evidenceOf = e => ({ date: e.date, type: e.type, label: String(e.label || e.code || e.type).slice(0, 120) });

// settings are clamped, never an error: the route (CP4) refuses bad input before it gets here
function normalizeOpts(o) {
  const x = o && typeof o === 'object' ? o : {};
  return { windowDays: clampInt(x.windowDays, 1, 365, DEFAULTS.windowDays), minRepeats: clampInt(x.minRepeats, 2, 10, DEFAULTS.minRepeats) };
}

// hospital stays and emergency visits. A stay "follows" the previous one when it begins within windowDays of the previous stay's end (or start, with no end).
function admissions(timeline, P, span) {
  const cls = e => String(e.code || '').toUpperCase();
  const enc = timeline.filter(e => e.type === 'encounter'), stays = enc.filter(e => cls(e) === 'IMP'), ed = enc.filter(e => cls(e) === 'EMER');
  if (stays.length < 2 && ed.length < 2) return null;
  const gaps = [];
  for (let i = 1; i < stays.length; i++) { const prevEnd = dayOf(stays[i - 1].end); gaps.push(stays[i].day - (prevEnd !== null && prevEnd >= stays[i - 1].day ? prevEnd : stays[i - 1].day)); }
  const quick = gaps.filter(g => g <= P.windowDays).length, parts = [];
  if (stays.length) parts.push(plural(stays.length, 'hospital stay'));
  if (quick) parts.push(`${quick} began within ${plural(P.windowDays, 'day')} of the previous stay ending`);
  if (ed.length) parts.push(plural(ed.length, 'emergency visit'));
  return { id: 'admissions', kind: 'admissions', title: 'Hospital and emergency use', summary: `${parts.join('; ')}, between ${span.first} and ${span.last}.`,
    detail: { stays: stays.length, emergencyVisits: ed.length, followingWithinWindow: quick, windowDays: P.windowDays, gapsBetweenStaysDays: gaps },
    evidence: stays.concat(ed).sort((a, b) => a.day - b.day).slice(0, EVIDENCE_MAX).map(evidenceOf) };
}

// one pattern per lab code that has enough numeric dated results; a different unit is never mixed in (the most common unit is used)
function labTrends(labs, P) {
  const groups = new Map();
  for (const l of labs || []) {
    if (!l || l.value === null || l.value === undefined || !Number.isFinite(Number(l.value)) || dayOf(l.date) === null) continue;
    const k = l.code || l.display; if (!k) continue;
    if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l);
  }
  const out = [];
  for (const [k, rows] of groups) {
    const units = new Map(); for (const r of rows) units.set(r.unit || '', (units.get(r.unit || '') || 0) + 1);
    const unit = [...units].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
    const s = rows.filter(r => (r.unit || '') === unit).map(r => ({ day: dayOf(r.date), v: Number(r.value), flag: r.flag || null, date: r.date })).sort((a, b) => a.day - b.day);
    const n = s.length; if (n < P.minRepeats || s[n - 1].day === s[0].day) continue;
    const mx = s.reduce((a, r) => a + r.day, 0) / n, my = s.reduce((a, r) => a + r.v, 0) / n, sxx = s.reduce((a, r) => a + (r.day - mx) ** 2, 0);
    const slope = sxx ? s.reduce((a, r) => a + (r.day - mx) * (r.v - my), 0) / sxx : 0;
    const change = s[n - 1].v - s[0].v, rel = Math.abs(change) / Math.max(Math.abs(s[0].v), 1e-9);
    const direction = rel < 0.05 ? 'steady' : change > 0 ? 'rising' : 'falling';
    const flagged = s.filter(r => FLAGGED.includes(r.flag)).length, name = rows[0].display || k, u = unit ? ' ' + unit : '';
    out.push({ id: 'lab-trend:' + k, kind: 'lab-trend', title: `${name}: ${direction}`,
      summary: `${plural(n, 'result')} over ${round((s[n - 1].day - s[0].day) / 365.25, 1)} years: ${round(s[0].v, 2)}${u} then ${round(s[n - 1].v, 2)}${u}${flagged ? `; ${flagged} of ${n} flagged outside range` : ''}.`,
      detail: { unit: unit || null, results: n, first: round(s[0].v, 2), last: round(s[n - 1].v, 2), change: round(change, 2), slopePerYear: round(slope * 365.25, 2), mean: round(my, 2),
        min: round(Math.min(...s.map(r => r.v)), 2), max: round(Math.max(...s.map(r => r.v)), 2), flagged, direction, series: s.map(r => ({ date: r.date, value: round(r.v, 2), flag: r.flag })) },
      evidence: s.slice(-EVIDENCE_MAX).map(r => ({ date: r.date, type: 'lab', label: `${name}: ${round(r.v, 2)}${u}` })) });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

// ---- CP2: diagnoses the dictionary knows, and the care linked to them ----
const sysOk = (sys, want) => sys === null || sys === undefined || sys === '' || sys === want;
const CODE_FIELD = { drug: 'medications', lab: 'labs', screening: 'procedures' };
const KIND_NAME = { drug: 'drug', lab: 'lab', screening: 'screening' };
const codeOf = r => (r && r.code !== null && r.code !== undefined ? String(r.code) : '');
const rowsFor = (rec, kind) => (Array.isArray(rec[CODE_FIELD[kind]]) ? rec[CODE_FIELD[kind]] : []).filter(r => r && typeof r === 'object' && (kind !== 'lab' || sysOk(r.system, T.SYSTEMS.loinc)));

// a diagnosis is known when a condition row has the dictionary's SNOMED code exactly (code system empty or SNOMED), as in case-expected.js
function knownConditions(rec) {
  const rows = (Array.isArray(rec.conditions) ? rec.conditions : []).filter(r => r && typeof r === 'object' && sysOk(r.system, T.SYSTEMS.snomed));
  const out = [];
  for (const [key, d] of Object.entries(T.CONDITIONS)) {
    const mine = rows.filter(r => codeOf(r) === String(d.code));
    if (!mine.length) continue;
    const days = mine.map(r => dayOf(r.date)).filter(x => x !== null);
    out.push({ key, display: d.display, firstDay: days.length ? Math.min(...days) : null, firstDate: days.length ? mine.map(r => String(r.date).slice(0, 10)).sort()[0] : null, links: expectedFor(key) });
  }
  return out;
}

// first linked drug and first linked lab on or after the diagnosis date (a record before it is not counted here)
function afterDiagnosis(rec, known) {
  const out = [];
  for (const c of known) {
    if (c.firstDay === null) continue;
    const first = {}, ev = [];
    for (const kind of ['drug', 'lab']) {
      const codes = new Set(c.links.filter(l => l.kind === kind).map(l => l.code));
      const hit = rowsFor(rec, kind).filter(r => codes.has(codeOf(r)) && dayOf(r.date) !== null && dayOf(r.date) >= c.firstDay).sort((a, b) => dayOf(a.date) - dayOf(b.date))[0];
      first[kind] = hit ? { display: String(hit.display || hit.code).slice(0, 120), date: String(hit.date).slice(0, 10), days: dayOf(hit.date) - c.firstDay } : null;
      if (hit) ev.push({ date: first[kind].date, type: kind === 'drug' ? 'medication' : 'lab', label: first[kind].display });
    }
    if (!first.drug && !first.lab) continue;
    const when = f => (f.days === 0 ? 'on the same day' : `${plural(f.days, 'day')} after`);
    const parts = ['drug', 'lab'].filter(k => first[k]).map(k => `the first linked ${KIND_NAME[k]} (${first[k].display}) was recorded ${when(first[k])}`);
    out.push({ id: 'after-diagnosis:' + c.key, kind: 'after-diagnosis', title: `After the diagnosis of ${c.display}`,
      summary: `Recorded from ${c.firstDate}: ${parts.join('; ')}.`,
      detail: { condition: c.key, diagnosisDate: c.firstDate, firstDrug: first.drug, firstLab: first.lab },
      evidence: [{ date: c.firstDate, type: 'condition', label: c.display }].concat(ev).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(0, EVIDENCE_MAX) });
  }
  return out;
}

// the dictionary links of each known diagnosis, and whether the record has any row with that exact code (no dates read)
function linkedCare(rec, known) {
  const conds = [], ev = [], parts = [];
  for (const c of known) {
    if (!c.links.length) continue;
    const items = c.links.map(l => ({ kind: l.kind, key: l.key, display: l.display, code: l.code, found: rowsFor(rec, l.kind).some(r => codeOf(r) === l.code) }));
    const found = items.filter(i => i.found).length;
    conds.push({ condition: c.key, display: c.display, found, total: items.length, items });
    const by = k => { const a = items.filter(i => i.kind === k); return a.length ? `${k} ${a.filter(i => i.found).length} of ${a.length}` : null; };
    parts.push(`${c.display}: ${found} of ${items.length} linked items have a record (${['drug', 'lab', 'screening'].map(by).filter(Boolean).join(', ')})`);
    for (const i of items) if (i.found) ev.push({ date: null, type: i.kind, label: `${c.display}: ${String(i.display).slice(0, 100)}` });
  }
  if (!conds.length) return null;
  return { id: 'linked-care', kind: 'linked-care', title: 'Linked care found in the record', summary: `${parts.join('; ')}. Dates are not read here.`,
    detail: { datesRead: false, conditions: conds }, evidence: ev.slice(0, EVIDENCE_MAX) };
}

// ---- CP3: repeats, busiest period, what follows what ----
const TIMELINE_MAX = 400, REPEATS_MAX = 8, PAIRS_MAX = 6, BUSY_MIN_RECORDS = 4, BUSY_MIN_KINDS = 3;
const median = a => { const x = a.slice().sort((p, q) => p - q), m = x.length >> 1; return x.length ? (x.length % 2 ? x[m] : (x[m - 1] + x[m]) / 2) : null; };
const dateOnly = d => String(d).slice(0, 10);
const daysText = n => (n === 0 ? 'on the same day' : `${plural(n, 'day')}`);

// the same coded lab, procedure or drug seen again and again: its own rhythm, read only from its own dates
function repeats(rec, P, span) {
  const groups = new Map();
  for (const [type, rows] of [['lab', rec.labs], ['medication', rec.medications], ['procedure', rec.procedures]]) {
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r || typeof r !== 'object' || !codeOf(r) || dayOf(r.date) === null) continue;
      const k = type + '\u0000' + codeOf(r); if (!groups.has(k)) groups.set(k, { type, code: codeOf(r), rows: [] });
      groups.get(k).rows.push(r);
    }
  }
  const lastDay = dayOf(span.last), out = [];
  for (const g of groups.values()) {
    const n = g.rows.length; if (n < P.minRepeats) continue;
    const rows = g.rows.slice().sort((a, b) => dayOf(a.date) - dayOf(b.date)), days = rows.map(r => dayOf(r.date));
    if (days[n - 1] === days[0]) continue;
    const gaps = days.slice(1).map((d, i) => d - days[i]), med = median(gaps), longest = Math.max(...gaps), since = lastDay - days[n - 1];
    const name = String(rows[0].display || g.code).slice(0, 120), lab = r => (g.type === 'lab' && r.value !== null && r.value !== undefined && Number.isFinite(Number(r.value)) ? `${name}: ${round(Number(r.value), 2)}${r.unit ? ' ' + r.unit : ''}` : name);
    out.push({ id: `repeats:${g.type}:${g.code}`, kind: 'repeats', title: `${name}: recorded ${n} times`,
      summary: `${plural(n, 'record')} between ${dateOnly(rows[0].date)} and ${dateOnly(rows[n - 1].date)}; usually ${daysText(med)} apart, longest gap ${plural(longest, 'day')}; the last one is ${since === 0 ? 'on the last dated day of the record' : `${plural(since, 'day')} before the last dated record`}, against a usual gap of ${plural(round(med, 1), 'day')}.`,
      detail: { recordKind: g.type, code: g.code, records: n, medianGapDays: round(med, 1), longestGapDays: longest, daysSinceLast: since, firstDate: dateOnly(rows[0].date), lastDate: dateOnly(rows[n - 1].date),
        sinceLastVsUsual: med > 0 ? round(since / med, 1) : null, countedTo: span.last },
      evidence: rows.slice(-EVIDENCE_MAX).map(r => ({ date: dateOnly(r.date), type: g.type, label: lab(r).slice(0, 120) })) });
  }
  return out.sort((a, b) => b.detail.records - a.detail.records || (a.id < b.id ? -1 : 1)).slice(0, REPEATS_MAX);
}

// the windowDays window that holds the most dated records; it must hold at least 4 records of at least 3 kinds to count as a period
function busiestPeriod(timeline, P) {
  let best = null;
  for (let i = 0, j = 0; i < timeline.length; i++) {
    if (j < i) j = i;
    while (j + 1 < timeline.length && timeline[j + 1].day <= timeline[i].day + P.windowDays - 1) j++;
    const n = j - i + 1; if (n < BUSY_MIN_RECORDS || (best && n <= best.n)) continue;
    const kinds = {}; for (let k = i; k <= j; k++) kinds[timeline[k].type] = (kinds[timeline[k].type] || 0) + 1;
    if (Object.keys(kinds).length >= BUSY_MIN_KINDS) best = { i, j, n, kinds };
  }
  if (!best) return null;
  const rows = timeline.slice(best.i, best.j + 1), start = rows[0].date.slice(0, 10), end = rows[rows.length - 1].date.slice(0, 10);
  const mix = Object.entries(best.kinds).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, c]) => `${c} ${k}`).join(', ');
  return { id: 'busiest-period', kind: 'busiest-period', title: 'Busiest period', summary: `${plural(best.n, 'record')} of ${Object.keys(best.kinds).length} kinds between ${start} and ${end} (${mix}), within a ${plural(P.windowDays, 'day')} window.`,
    detail: { start, end, records: best.n, kinds: best.kinds, windowDays: P.windowDays }, evidence: rows.slice(0, EVIDENCE_MAX).map(evidenceOf) };
}

// record kind A followed by a different kind B: for each record, the first later record of each other kind within windowDays (same-day records have no order and are left out)
function order(timeline, P) {
  const pairs = new Map();
  for (let i = 0; i < timeline.length; i++) {
    const seen = new Set();
    for (let j = i + 1; j < timeline.length && timeline[j].day - timeline[i].day <= P.windowDays; j++) {
      const a = timeline[i], b = timeline[j];
      if (b.day === a.day || b.type === a.type || seen.has(b.type)) continue;
      seen.add(b.type); const k = a.type + '\u0000' + b.type; if (!pairs.has(k)) pairs.set(k, { from: a.type, to: b.type, gaps: [], at: [] });
      const e = pairs.get(k); e.gaps.push(b.day - a.day); e.at.push([i, j]);
    }
  }
  const list = [...pairs.values()].filter(e => e.gaps.length >= P.minRepeats)
    .map(e => ({ from: e.from, to: e.to, count: e.gaps.length, medianDays: round(median(e.gaps), 1), at: e.at }))
    .sort((a, b) => b.count - a.count || a.medianDays - b.medianDays || (a.from + a.to < b.from + b.to ? -1 : 1)).slice(0, PAIRS_MAX);
  if (!list.length) return null;
  const say = e => `a ${e.from} record was followed by a ${e.to} record within ${plural(P.windowDays, 'day')} ${plural(e.count, 'time')} (median ${plural(e.medianDays, 'day')})`;
  const top = list[0], ev = []; for (const [i, j] of top.at.slice(-EVIDENCE_MAX / 2)) ev.push(evidenceOf(timeline[i]), evidenceOf(timeline[j]));
  return { id: 'order', kind: 'order', title: 'What follows what', summary: `${list.slice(0, 3).map(say).join('; ')}.`.replace(/^./, c => c.toUpperCase()),
    detail: { windowDays: P.windowDays, minCount: P.minRepeats, pairs: list.map(({ at, ...e }) => e) }, evidence: ev };
}

function analyze(record, opts) {
  const P = normalizeOpts(opts), rec = record && typeof record === 'object' ? record : {};
  const timeline = (Array.isArray(rec.timeline) ? rec.timeline : []).map(e => ({ ...e, day: dayOf(e && e.date) })).filter(e => e.day !== null).sort((a, b) => a.day - b.day);
  const undated = Object.values(rec.undated || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  const undatedNote = () => (undated ? `${plural(undated, 'record')} ${undated === 1 ? 'has' : 'have'} no date and ${undated === 1 ? 'is' : 'are'} not part of the patterns.` : null);
  const out = { found: true, patient: rec.patient ? { ageYears: rec.patient.ageYears === undefined ? null : rec.patient.ageYears, gender: rec.patient.gender || null } : null,
    counts: { dated: timeline.length, undated, byType: {} }, span: null, patterns: [], notes: [] };
  for (const e of timeline) out.counts.byType[e.type] = (out.counts.byType[e.type] || 0) + 1;
  if (rec.truncated && Object.keys(rec.truncated).length) out.notes.push('Some records were cut at the Explorer limit, so patterns may be incomplete.');
  if (timeline.length < 2) { out.notes.push(timeline.length ? 'Only one dated record: there is no sequence to read.' : 'No dated records: patterns need dates.'); if (undatedNote()) out.notes.push(undatedNote()); return out; }
  out.span = { first: timeline[0].date.slice(0, 10), last: timeline[timeline.length - 1].date.slice(0, 10), days: timeline[timeline.length - 1].day - timeline[0].day };
  const adm = admissions(timeline, P, out.span);
  const known = knownConditions(rec), care = linkedCare(rec, known);
  const busy = busiestPeriod(timeline, P), seq = order(timeline, P);
  out.patterns = (adm ? [adm] : []).concat(afterDiagnosis(rec, known), care ? [care] : [], labTrends(rec.labs, P), repeats(rec, P, out.span), busy ? [busy] : [], seq ? [seq] : []);
  out.timeline = timeline.slice(-TIMELINE_MAX).map(evidenceOf);
  if (timeline.length > TIMELINE_MAX) out.notes.push(`Only the most recent ${TIMELINE_MAX} of ${timeline.length} dated records are kept for drawing; the patterns use all of them.`);
  if (undatedNote()) out.notes.push(undatedNote());
  if (care) out.notes.push(LINKS_NOTE);
  out.notes.push(EXACT_NOTE);                                       // HC4: this path reads recorded codes, not the views
  return out;
}


// Row CP7: which pattern kinds each case has, and which are shared. Counts of kinds only (no rates, no tests): 2 to 5 cases cannot support a claim.
const KINDS = ['admissions', 'after-diagnosis', 'linked-care', 'lab-trend', 'repeats', 'busiest-period', 'order'];
const COMPARE_NOTE = 'Counts of pattern kinds only. A kind that is missing here means no such pattern was found in that record with these settings, not that nothing happened.';
function compare(cases) {
  const found = (Array.isArray(cases) ? cases : []).filter(c => c && c.found === true);
  if (found.length < 2) return null;
  const rows = [];
  for (const kind of KINDS) {
    const counts = found.map(c => (Array.isArray(c.patterns) ? c.patterns : []).filter(p => p && p.kind === kind).length), withKind = counts.filter(n => n > 0).length;
    if (withKind) rows.push({ kind, counts, casesWith: withKind, shared: withKind >= 2 });
  }
  return { keys: found.map(c => c.key), rows, sharedKinds: rows.filter(r => r.shared).map(r => r.kind), note: COMPARE_NOTE };
}

// Route input (CP4). Returns { error } (a readable string) or { keys, opts }. Never throws, never reads anything.
function parseInput(body) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!b) return { error: 'Send a JSON object with a list of cases.' };
  if (!Array.isArray(b.cases) || b.cases.length < 1 || b.cases.length > MAX_CASES) return { error: `cases must be a list of 1 to ${MAX_CASES} case keys.` };
  const seen = new Set();
  for (const k of b.cases) {
    if (!CS.parseCaseKey(k)) return { error: 'Every case must be a valid case key.' };
    if (seen.has(k)) return { error: 'A case key can be listed only once.' };
    seen.add(k);
  }
  const num = (v, lo, hi, name) => (v === undefined || v === null ? undefined : (Number.isInteger(v) && v >= lo && v <= hi ? v : `${name} must be a whole number from ${lo} to ${hi}.`));
  const w = num(b.windowDays, 1, 365, 'windowDays'), r = num(b.minRepeats, 2, 10, 'minRepeats');
  if (typeof w === 'string') return { error: w };
  if (typeof r === 'string') return { error: r };
  return { keys: b.cases.slice(), opts: normalizeOpts({ windowDays: w, minRepeats: r }) };
}

function register(app) {
  const logErr = (m, e) => { const l = app.locals && app.locals.logger; if (l && l.error) l.error(m, e && e.message); };
  app.post('/api/case-patterns', async (req, res) => {
    const input = parseInput(req.body); if (input.error) return res.status(400).json({ success: false, error: input.error, code: 'BAD_REQUEST' });
    try {
      const load = app.locals && app.locals.explorerLoadCase;
      if (typeof load !== 'function') throw new Error('case loader is not available');
      const cases = [];
      for (const key of input.keys) {
        const rec = await load(key);
        cases.push(rec ? { key, ...analyze(rec, input.opts) } : { key, found: false });
      }
      res.json({ success: true, demo: true, settings: input.opts, cases, comparison: compare(cases) });
    } catch (e) { logErr('case patterns failed:', e); res.status(500).json({ success: false, error: 'The patterns could not be worked out.', code: 'INTERNAL' }); }
  });
}

module.exports = { DEFAULTS, MAX_CASES, KINDS, compare, parseInput, register, EVIDENCE_MAX, dayOf, normalizeOpts, admissions, labTrends, knownConditions, afterDiagnosis, linkedCare, repeats, busiestPeriod, order, TIMELINE_MAX, analyze };

module.exports.selftest = () => {
  const assert = require('assert');
  const lab = (date, v, flag, unit = '%') => ({ code: '4548-4', display: 'HbA1c', value: v, unit, date, flag: flag || null });
  const labs = [lab('2022-01-10', 9.1, 'high'), lab('2022-07-10', 8.2, 'high'), lab('2023-01-10', 7.4), lab('2023-07-10', 6.9)];
  const stay = (date, end) => ({ date, type: 'encounter', label: 'Admission', code: 'IMP', end });
  const rec = { patient: { ageYears: 61, gender: 'female' }, labs, undated: { allergy: 1 }, truncated: {},
    timeline: [stay('2022-03-01', '2022-03-05'), stay('2022-03-20', '2022-03-24'), stay('2023-02-01', '2023-02-03'), { date: '2022-04-02', type: 'encounter', label: 'ED', code: 'EMER' },
      ...labs.map(l => ({ date: l.date, type: 'lab', label: `HbA1c: ${l.value} %`, code: l.code }))] };
  const r = analyze(rec), adm = r.patterns.find(p => p.kind === 'admissions'), tr = r.patterns.find(p => p.kind === 'lab-trend');
  assert.ok(r.found && r.span.first === '2022-01-10' && r.counts.dated === 8 && r.counts.undated === 1 && r.counts.byType.lab === 4);
  assert.deepStrictEqual([adm.detail.stays, adm.detail.emergencyVisits, adm.detail.followingWithinWindow], [3, 1, 1]);   // 2022-03-05 end, next stay 2022-03-20: 15 days
  assert.deepStrictEqual(adm.detail.gapsBetweenStaysDays, [15, 314]);
  assert.strictEqual(analyze(rec, { windowDays: 10 }).patterns[0].detail.followingWithinWindow, 0, 'a shorter window changes the count');
  assert.deepStrictEqual([tr.detail.direction, tr.detail.flagged, tr.detail.results, tr.detail.first, tr.detail.last], ['falling', 2, 4, 9.1, 6.9]);
  assert.ok(tr.detail.slopePerYear < 0 && tr.evidence.length === 4 && tr.detail.series.length === 4 && /falling/.test(tr.title));
  assert.ok(analyze(rec, { minRepeats: 5 }).patterns.every(p => p.kind !== 'lab-trend'), 'four results do not reach a threshold of five');
  // a different unit is not mixed in: the most common unit is used
  const mixed = analyze({ ...rec, labs: labs.concat([lab('2023-09-01', 52, null, 'mmol/mol')]) }).patterns.find(p => p.kind === 'lab-trend');
  assert.strictEqual(mixed.detail.unit, '%'); assert.strictEqual(mixed.detail.results, 4);
  // steady, one stay only is not a pattern, evidence is capped
  const flat = labTrends(Array.from({ length: 20 }, (_, i) => lab(`2023-01-${String(i + 1).padStart(2, '0')}`, 5 + (i % 2) * 0.01)), normalizeOpts())[0];
  assert.strictEqual(flat.detail.direction, 'steady'); assert.strictEqual(flat.evidence.length, EVIDENCE_MAX);
  assert.strictEqual(analyze({ timeline: [stay('2022-03-01', '2022-03-05'), { date: '2022-04-01', type: 'lab', label: 'x' }] }).patterns.length, 0);
  // too little to read: a note, never an error; garbage in is safe
  assert.ok(analyze({ timeline: [], undated: {} }).notes[0].includes('No dated'));
  assert.ok(analyze({ timeline: [{ date: '2022-01-01', type: 'lab' }] }).notes[0].includes('Only one'));
  for (const bad of [null, undefined, 'x', 5, [], { timeline: 'no' }, { timeline: [null, {}, { date: 'bad' }] }]) assert.strictEqual(analyze(bad).found, true);
  assert.deepStrictEqual(normalizeOpts({ windowDays: 0, minRepeats: 99 }), DEFAULTS); assert.deepStrictEqual(normalizeOpts({ windowDays: '45', minRepeats: 4 }), { windowDays: 45, minRepeats: 4 });
  assert.ok(analyze({ ...rec, truncated: { labs: true } }).notes[0].includes('cut'));
  // CP2: after a diagnosis, linked care found
  const dm = T.CONDITIONS.diabetes, met = T.MEDICATIONS.metformin;
  const rec2 = { ...rec, conditions: [{ code: String(dm.code), system: null, display: dm.display, date: '2022-01-05' }, { code: '999', display: 'Unknown', date: '2022-01-05' }],
    medications: [{ code: String(met.code), display: 'Metformin', date: '2022-02-04' }, { code: String(met.code), display: 'Metformin', date: '2022-01-01' }],
    procedures: [] };
  const r2 = analyze(rec2), ad = r2.patterns.find(p => p.kind === 'after-diagnosis'), lc = r2.patterns.find(p => p.kind === 'linked-care');
  assert.deepStrictEqual([ad.detail.firstDrug.days, ad.detail.firstLab.days, ad.detail.diagnosisDate], [30, 5, '2022-01-05'], 'a drug before the diagnosis date is not counted');
  assert.ok(/30 days after/.test(ad.summary) && /5 days after/.test(ad.summary) && ad.evidence[0].type === 'condition');
  assert.strictEqual(lc.detail.datesRead, false); assert.deepStrictEqual([lc.detail.conditions[0].found, lc.detail.conditions[0].total], [2, 3]);   // metformin and HbA1c have a record, insulin glargine has none
  assert.ok(r2.notes.some(n => n.includes('Demo links')));
  assert.strictEqual(analyze({ ...rec2, conditions: [{ code: String(dm.code), system: 'http://other', date: '2022-01-05' }] }).patterns.filter(p => /diagnosis|linked/.test(p.kind)).length, 0, 'the wrong code system is not the dictionary diagnosis');
  assert.strictEqual(analyze({ ...rec2, conditions: [{ code: String(dm.code), date: null }] }).patterns.some(p => p.kind === 'after-diagnosis'), false, 'an undated diagnosis has no day to count from');
  assert.ok(analyze({ ...rec2, conditions: [{ code: String(dm.code), date: null }] }).patterns.some(p => p.kind === 'linked-care'));
  assert.strictEqual(analyze({ ...rec2, medications: [{ code: String(met.code), display: 'Metformin', date: '2022-01-05' }] }).patterns.find(p => p.kind === 'after-diagnosis').detail.firstDrug.days, 0);
  assert.ok(r2.patterns.map(p => p.kind).join().startsWith('admissions,after-diagnosis,linked-care,lab-trend'), 'order is stable');
  // CP3: repeats, busiest period, what follows what, undated note, drawing timeline
  const rp = r.patterns.find(p => p.kind === 'repeats');
  assert.deepStrictEqual([rp.detail.records, rp.detail.medianGapDays, rp.detail.longestGapDays, rp.detail.daysSinceLast, rp.detail.recordKind], [4, 181, 184, 0, 'lab']);   // four HbA1c results, 181 days apart at the median; the last one is the last dated record
  assert.ok(/4 records/.test(rp.summary) && rp.evidence.length === 4);
  const flatLabs = (n) => Array.from({ length: n }, (_, i) => ({ code: 'X', display: 'X', value: 1, unit: 'u', date: `2023-01-${String(i + 1).padStart(2, '0')}` }));
  assert.strictEqual(repeats({ labs: flatLabs(2) }, normalizeOpts(), { last: '2023-01-02' }).length, 0, 'two records do not reach three');
  assert.strictEqual(repeats({ labs: Array(5).fill({ code: 'X', date: '2023-01-01' }) }, normalizeOpts(), { last: '2023-01-01' }).length, 0, 'all on one day has no rhythm');
  const late = repeats({ labs: flatLabs(4) }, normalizeOpts(), { last: '2023-02-04' })[0];
  assert.deepStrictEqual([late.detail.medianGapDays, late.detail.daysSinceLast, late.detail.sinceLastVsUsual], [1, 31, 31]);
  const ev = (d, t) => ({ date: d, type: t, label: t, code: null });
  const tl = [ev('2023-05-01', 'condition'), ev('2023-05-03', 'lab'), ev('2023-05-05', 'medication'), ev('2023-05-07', 'lab'), ev('2023-08-01', 'lab')].map(e => ({ ...e, day: dayOf(e.date) }));
  const bp = busiestPeriod(tl, normalizeOpts());
  assert.deepStrictEqual([bp.detail.records, bp.detail.start, bp.detail.end, Object.keys(bp.detail.kinds).length], [4, '2023-05-01', '2023-05-07', 3]);
  assert.strictEqual(busiestPeriod(tl, normalizeOpts({ windowDays: 5 })), null, 'five days hold only three records');
  assert.strictEqual(busiestPeriod(tl.filter(e => e.type !== 'medication'), normalizeOpts()), null, 'two kinds are not enough');
  const seq = [0, 100, 200, 300].flatMap(o => [ev(`2023-0${1 + o / 100}-01`, 'condition'), ev(`2023-0${1 + o / 100}-05`, 'lab')]).map(e => ({ ...e, day: dayOf(e.date) }));
  const od = order(seq, normalizeOpts());
  assert.deepStrictEqual([od.detail.pairs[0].from, od.detail.pairs[0].to, od.detail.pairs[0].count, od.detail.pairs[0].medianDays], ['condition', 'lab', 4, 4]);
  assert.strictEqual(order(seq, normalizeOpts({ minRepeats: 5 })), null); assert.strictEqual(order(seq.map(e => ({ ...e, day: seq[0].day })), normalizeOpts()), null, 'same-day records have no order');
  assert.ok(analyze({ ...rec, undated: { allergy: 2 } }).notes.some(n => /2 records have no date/.test(n)) && analyze({ timeline: [], undated: { allergy: 1 } }).notes.some(n => /1 record has no date/.test(n)));
  const big = { timeline: Array.from({ length: 450 }, (_, i) => ({ date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10), type: 'lab', label: 'x' })) };
  const bigOut = analyze(big); assert.strictEqual(bigOut.timeline.length, TIMELINE_MAX); assert.strictEqual(bigOut.counts.dated, 450); assert.ok(bigOut.notes.some(n => /most recent 400 of 450/.test(n)));
  // CP7: compare across cases (kinds and counts only)
  const fc = (key, kinds) => ({ key, found: true, patterns: kinds.map(kind => ({ kind })) });
  const cmp = compare([fc('a', ['admissions', 'lab-trend', 'lab-trend']), { key: 'gone', found: false }, fc('b', ['lab-trend', 'order']), fc('c', [])]);
  assert.deepStrictEqual(cmp.keys, ['a', 'b', 'c'], 'a missing case is left out and the order is kept');
  assert.deepStrictEqual(cmp.rows.map(r => [r.kind, r.counts, r.shared]), [['admissions', [1, 0, 0], false], ['lab-trend', [2, 1, 0], true], ['order', [0, 1, 0], false]]);
  assert.deepStrictEqual(cmp.sharedKinds, ['lab-trend']); assert.ok(/not that nothing happened/.test(cmp.note));
  assert.strictEqual(compare([fc('a', ['order'])]), null); assert.strictEqual(compare([fc('a', []), { key: 'x', found: false }]), null); assert.strictEqual(compare(null), null);
  console.log('case-patterns selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
