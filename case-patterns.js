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
//   later rows add: after a diagnosis, linked care (CP2); repeats, busiest period, order of events, undated note (CP3).
// Self-test:  node case-patterns.js --selftest

const DAY_MS = 86400000, EVIDENCE_MAX = 12;
const DEFAULTS = { windowDays: 30, minRepeats: 3 };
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

function analyze(record, opts) {
  const P = normalizeOpts(opts), rec = record && typeof record === 'object' ? record : {};
  const timeline = (Array.isArray(rec.timeline) ? rec.timeline : []).map(e => ({ ...e, day: dayOf(e && e.date) })).filter(e => e.day !== null).sort((a, b) => a.day - b.day);
  const undated = Object.values(rec.undated || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  const out = { found: true, patient: rec.patient ? { ageYears: rec.patient.ageYears === undefined ? null : rec.patient.ageYears, gender: rec.patient.gender || null } : null,
    counts: { dated: timeline.length, undated, byType: {} }, span: null, patterns: [], notes: [] };
  for (const e of timeline) out.counts.byType[e.type] = (out.counts.byType[e.type] || 0) + 1;
  if (rec.truncated && Object.keys(rec.truncated).length) out.notes.push('Some records were cut at the Explorer limit, so patterns may be incomplete.');
  if (timeline.length < 2) { out.notes.push(timeline.length ? 'Only one dated record: there is no sequence to read.' : 'No dated records: patterns need dates.'); return out; }
  out.span = { first: timeline[0].date.slice(0, 10), last: timeline[timeline.length - 1].date.slice(0, 10), days: timeline[timeline.length - 1].day - timeline[0].day };
  const adm = admissions(timeline, P, out.span);
  out.patterns = (adm ? [adm] : []).concat(labTrends(rec.labs, P));
  return out;
}

module.exports = { DEFAULTS, EVIDENCE_MAX, dayOf, normalizeOpts, admissions, labTrends, analyze };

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
  console.log('case-patterns selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
