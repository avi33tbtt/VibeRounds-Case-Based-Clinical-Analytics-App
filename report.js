'use strict';
// Case report (tracker row E5a). Pure: no database, no network, no clock. Turns one validated Result (usually from a template run)
// into a report object, a JSON export and a self-contained HTML export (no scripts, no external files, every value escaped).
//   assembleReport(result, { template? })  -> { title, status, mode, modeName, modeNote, asOf, cases, incomplete, summary, sections, skipped, notes, evidence, egress, prototypeNote }
//   toJson(report)  -> text (pretty JSON of the whole report, every section in full)
//   toHtml(report)  -> text (text, table, series and timeline sections drawn, the last two by `report-charts.js` (rows IR4a, IR4b); graph sections are named and left to the JSON export;
//                      with a drawn chart beside its table (`pairedWith`) a style-only Both / Tables / Charts switch is added, row IR5b)
//   register(app)   -> POST /api/report (row E5b1a; mounted by row E5b1b) and POST /api/report/case-set (row H3b)
//   assembleCaseSetReport({ multi, compare? }), caseSetToJson, caseSetToHtml (row H3a): a report for a basket of cases (see the block before `register`).
// The Result already holds the template's layout order, so the order is kept. The `steps-not-run` table becomes `skipped`, so a report
// never hides a step that did not run; a skipped REQUIRED step marks the report `incomplete` (shown at the top).
// Self-test:  node report.js --selftest

const { validateResult } = require('./case-analytics');
const PROTOTYPE = 'Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.';
const HTML_ROWS = 500;
const SKIP_ID = 'steps-not-run', SUMMARY_ID = 'summary';
// Row IR2: the mode in plain words, and in V1 / V2 a note that dates and trends need V4 (docs/REPORT-V2.md section 4).
const MODE_NAMES = { v1: 'V1 Text', v2: 'V2 Codes', v3: 'V3 Enriched codes', v4: 'V4 Codes + time', v5: 'V5 Enriched codes + time' };
const NO_TIME = { v1: 'text only', v2: 'codes, no dates' };
const modeNote = m => NO_TIME[m] ? `This report was run in ${MODE_NAMES[m]} (${NO_TIME[m]}). Dates and trends need V4: run the template again in V4 to see them.` : null;

// Row IR6d: optional source-record appendix, off unless the caller sends it. The page reads the records through POST /api/case-drill (permission and
// patient-data audit there) and posts them back; this module only checks the shape and prints them under a warning.
const APPENDIX_WARNING = 'This appendix holds case-level source records. Share and store this file only as your data-use rules allow. It is not de-identification.';
const APPENDIX_COLS = ['Case', 'Record type', 'Record id', 'Code', 'System', 'Value', 'Unit', 'Date'];
const APPENDIX_ROWS = 1000;
// D12c: provenance per source row (`info`, from D06) and, for V3 / V5, a second list of enriched values (D11b), always marked as enrichment.
const INFO_KEYS = ['batch', 'source', 'importedAt'];
const ENRICHED_COLS = ['Case', 'Record type', 'Record id', 'Original text', 'Approved system', 'Approved code', 'Approved name', 'Decision status', 'Approved by', 'Approved at', 'Date'];
const ENRICHED_TITLE = 'Enriched values: enrichment, not source data', IMPORTED = 'Imported (load time, not a clinical date)';
const COL_LABEL = { 'Approved at': 'Approved at (time of the decision, not a clinical date)' };
function checkAppendix(a, result) {
  const bad = m => { throw new TypeError('appendix is not valid: ' + m); }, text = (v, max) => typeof v === 'string' && v.length <= max;
  if (a === null || typeof a !== 'object' || !Array.isArray(a.cols) || !Array.isArray(a.rows) || !Array.isArray(a.notes)) bad('send cols, rows and notes.');
  if (a.cols[0] !== 'Case' || a.cols.some(c => !APPENDIX_COLS.includes(c)) || new Set(a.cols).size !== a.cols.length) bad('unknown columns.');
  const dated = result.mode === 'v4' || result.mode === 'v5';
  if (a.cols.includes('Date') && !dated) bad('dates belong to V4 and V5 only.');
  if (result.mode === 'v1' && a.cols.some(c => !APPENDIX_COLS.slice(0, 3).includes(c))) bad('V1 shows case, record type and record id only.');
  if (a.rows.length > APPENDIX_ROWS) bad(`at most ${APPENDIX_ROWS} rows.`);
  const cellOk = v => v === null || text(v, 200) || (typeof v === 'number' && Number.isFinite(v));
  if (a.rows.some(r => !Array.isArray(r) || r.length !== a.cols.length || !r.every(cellOk) || !result.scope.cases.includes(r[0]))) bad('each row fits the columns and names a case of this result.');
  if (a.notes.length > 50 || !a.notes.every(n => text(n, 500))) bad('notes is a short list of text.');
  const out = { warning: APPENDIX_WARNING, cols: a.cols.slice(), rows: a.rows.map(r => r.slice()), notes: a.notes.slice() };
  if (a.info !== undefined) {
    const okInfo = x => x !== null && typeof x === 'object' && !Array.isArray(x) && Object.entries(x).every(([k, v]) => INFO_KEYS.includes(k) && text(v, 500) && (k !== 'importedAt' || dated));
    if (!Array.isArray(a.info) || a.info.length !== a.rows.length || !a.info.every(okInfo)) bad('info holds batch, source and (V4, V5) import time for each row.');
    out.info = a.info.map(x => ({ ...x }));
  }
  if (a.enriched !== undefined) {
    const e = a.enriched;
    if (result.mode !== 'v3' && result.mode !== 'v5') bad('enriched values belong to V3 and V5 only.');
    if (e === null || typeof e !== 'object' || !Array.isArray(e.cols) || !Array.isArray(e.rows)) bad('enriched needs cols and rows.');
    if (e.cols[0] !== 'Case' || e.cols.some(c => !ENRICHED_COLS.includes(c)) || new Set(e.cols).size !== e.cols.length || (e.cols.includes('Date') && !dated)) bad('unknown enriched columns.');
    if (e.rows.length > APPENDIX_ROWS || e.rows.some(r => !Array.isArray(r) || r.length !== e.cols.length || !r.every(cellOk) || !result.scope.cases.includes(r[0]))) bad('each enriched row fits the columns and names a case of this result.');
    out.enriched = { title: ENRICHED_TITLE, cols: e.cols.slice(), rows: e.rows.map(r => r.slice()) };
  }
  const rules = result.sections.filter(s => s.explain).map(s => ({ section: s.title, ...s.explain }));   // D04: taken from the validated result, not from the caller's appendix
  if (rules.length) out.rules = rules;
  return out;
}

// D12a: source markers. Only with an appendix: a table row of the report that has references gets `marks[i]`, the numbers (1-based appendix rows) of its records;
// a row with none gets [] and is named, with the reason, in `appendix.unlinked`. Numbers follow the appendix order, so they are stable within one report.
const NO_TABLE_REFS = 'this table does not carry record references', NO_ROW_REFS = 'the row is a count or derived value, or no record id was returned for it', NOT_LISTED = 'its records are not listed in this appendix (see the appendix notes)';
const ranges = list => list.reduce((out, n) => { const l = out[out.length - 1]; if (l && n === l[1] + 1) l[1] = n; else out.push([n, n]); return out; }, []).map(([a, b]) => (a === b ? String(a) : `${a} to ${b}`)).join(', ');
const refList = x => [].concat(x || []).filter(r => r && r.resource && r.id);
function numberer(appendix, first = 0) {   // one numbering for table rows, chart points and timeline events: references -> appendix row numbers (after `first`)
  const type = appendix.cols.indexOf('Record type'), id = appendix.cols.indexOf('Record id'), at = new Map();
  if (type >= 0 && id >= 0) appendix.rows.forEach((r, i) => { const k = r[type] + '/' + r[id]; if (!at.has(k)) at.set(k, []); at.get(k).push(first + i + 1); });
  return refs => [...new Set(refList(refs).flatMap(r => at.get(r.resource + '/' + r.id) || []))].sort((a, b) => a - b);
}
// D12b: points and events are copied (the caller's objects are never changed); `marks` sent by the caller is dropped; it is set only where a number exists.
function markItems(s, numsFor) {
  const item = x => { if (!x || typeof x !== 'object') return x; const { marks, ...o } = x, n = numsFor ? numsFor(o.ref) : []; return n.length ? { ...o, marks: n } : o; };
  const group = (list, key) => (Array.isArray(list) ? list.map(g => (g && Array.isArray(g[key]) ? { ...g, [key]: g[key].map(item) } : g)) : list);
  if (s.kind === 'series') s.series = group(s.series, 'points');
  if (s.kind === 'timeline') s.lanes = group(s.lanes, 'events');
}
function markSources(sections, appendix) {
  const numsFor = numberer(appendix), unlinked = [];
  const addedFor = appendix.enriched ? numberer(appendix.enriched, appendix.rows.length) : () => [];   // enriched entries are numbered after the source rows
  for (const s of sections) {
    markItems(s, numsFor);
    if (s.kind !== 'table') continue;
    const none = new Map();
    s.marks = s.rows.map((_, i) => {
      const src = refList(Array.isArray(s.drill) && s.drill[i]), added = refList(Array.isArray(s.enriched) && s.enriched[i]), refs = [...src, ...added], nums = [...numsFor(src), ...addedFor(added)];
      if (!nums.length) { const why = refs.length ? NOT_LISTED : Array.isArray(s.drill) || Array.isArray(s.enriched) ? NO_ROW_REFS : NO_TABLE_REFS; if (!none.has(why)) none.set(why, []); none.get(why).push(i + 1); }
      return nums;
    });
    for (const [why, rows] of none) unlinked.push(`${s.title}: No source record linked for row(s) ${ranges(rows)}: ${why}.`);
  }
  appendix.unlinked = unlinked;
  appendix.without = withoutMarkers(sections);
}
// D12d: the export says which sections have no source markers at all, and how many marks of a chart or timeline have none.
function withoutMarkers(sections) {
  const none = [], some = [], KIND = { table: 'table', series: 'chart', timeline: 'timeline' };
  for (const s of sections) {
    if (!KIND[s.kind]) continue;
    const groups = s.kind === 'series' ? s.series : s.lanes, key = s.kind === 'series' ? 'points' : 'events';
    const items = s.kind === 'table' ? s.marks : [].concat(groups || []).flatMap(g => (g && Array.isArray(g[key]) ? g[key] : [])).map(x => x && x.marks);
    if (!items.length) continue;
    const bare = items.filter(m => !m || !m.length).length;
    if (bare === items.length) none.push(`${s.title} (${KIND[s.kind]})`);
    else if (bare && s.kind !== 'table') some.push(`${s.title}: ${bare} of ${items.length} ${s.kind === 'series' ? 'point(s)' : 'event(s)'} have no source marker.`);
  }
  return [...(none.length ? [`Sections with no source markers: ${none.join('; ')}.`] : []), ...some];
}

function assembleReport(result, { template, appendix } = {}) {
  const v = validateResult(result); if (!v.ok) throw new TypeError('result is not valid: ' + v.errors[0]);
  const summary = result.sections.find(s => s.id === SUMMARY_ID && s.kind === 'text');
  const skip = result.sections.find(s => s.id === SKIP_ID && s.kind === 'table');
  const skipped = skip ? skip.rows.map(r => Object.fromEntries(skip.cols.map((c, i) => [c, r[i]]))) : [];
  const sections = result.sections.filter(s => s !== summary && s !== skip).map(({ marks, ...s }) => ({ ...s }));   // `marks` is only ever made here
  const title = (template && typeof template.title === 'string' && template.title) || (summary && summary.title) || 'Case report';
  const extra = appendix === undefined ? {} : { appendix: checkAppendix(appendix, result) };
  if (extra.appendix) markSources(sections, extra.appendix); else for (const s of sections) markItems(s, null);
  return {
    ...extra,
    title: title.slice(0, 200), status: template && template.status ? template.status : null, mode: result.mode, modeName: MODE_NAMES[result.mode] || String(result.mode).toUpperCase(), modeNote: modeNote(result.mode), asOf: result.scope.asOf || null,
    cases: result.scope.cases.slice(), incomplete: skipped.some(s => s.Required === 'yes'), summary: summary ? summary.text : '',
    sections, skipped, notes: result.notes.slice(), evidence: result.evidence.map(e => ({ resource: e.resource, id: String(e.id) })),
    egress: { sent: result.egress.sent, categories: result.egress.categories.slice(), bytes: result.egress.bytes }, prototypeNote: PROTOTYPE,
  };
}

const toJson = report => JSON.stringify(report, null, 2);

const { seriesHtml, timelineHtml, markHtml } = require('./report-charts');
const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const para = t => String(t).split('\n').map(l => `<p>${esc(l)}</p>`).join('');

// Row IR5b: which sections the Tables / Charts / Both switch can hide (docs/REPORT-V2.md section 4). A chart counts only when it is drawn and its
// `pairedWith` names a table of the same report; the table then counts too. Anything else has one form only and is always shown.
const figOf = s => (s.kind === 'series' ? seriesHtml(s) : s.kind === 'timeline' ? timelineHtml(s) : '');
function viewPairs(sections) {
  const tables = new Set(sections.filter(s => s.kind === 'table').map(s => s.id)), withChart = new Set(), charts = new Set();
  for (const s of sections) if ((s.kind === 'series' || s.kind === 'timeline') && typeof s.pairedWith === 'string' && tables.has(s.pairedWith) && figOf(s)) { charts.add(s); withChart.add(s.pairedWith); }
  return { charts, withChart };
}

// C8: flag and range-source cells. A Low / High / Abnormal flag gets a letter (L, H, A) as well as a colour, so it reads in print and without colour vision; a "Range source" that is
// the built-in demo default is tagged UNREVIEWED. Only the text of the cell is read; nothing else changes. "not judged: ..." and the raw source flags are left as they are.
const RANGE_CSS = '.fl{white-space:nowrap}.fl b{display:inline-block;min-width:1.2em;text-align:center;border:1px solid currentColor;border-radius:3px;margin-right:3px}.fl-l{color:#0b5394}.fl-h,.fl-a{color:#a61c00}.unrev{border:1px dashed #7a5b00;padding:0 3px;color:#7a5b00}';
const DEMO_TEXT = 'demo default, not clinician reviewed';
const flagCellHtml = v => {
  const t = String(v ?? ''); if (!/(^| \/ )(Low|High|Abnormal)/.test(t)) return null;
  return t.split(' / ').map(p => { const m = /^(Low|High|Abnormal)/.exec(p); return m ? `<span class="fl fl-${m[1][0].toLowerCase()}"><b>${m[1][0]}</b>${esc(p)}</span>` : esc(p); }).join(' / ');
};
const rangeCellHtml = (col, v) => {
  if (/^Flag\b/.test(col)) return flagCellHtml(v);
  if (/^Range source/.test(col) && String(v ?? '').includes(DEMO_TEXT)) return `<span class="unrev">UNREVIEWED</span> ${esc(v)}`;
  return null;
};
const hasDemo = s => { const k = s.cols.findIndex(c => /^Range source/.test(c)); return k >= 0 && s.rows.some(r => String(r[k] ?? '').includes(DEMO_TEXT)); };

function sectionHtml(s, cls) {
  const head = `<h2>${esc(s.title)}</h2>`, open = cls ? `<section class="${cls}">` : '<section>';
  if (s.kind === 'text') return `${open}${head}${para(s.text)}</section>`;
  if (s.kind === 'table') {
    const rows = s.rows.slice(0, HTML_ROWS), more = s.rows.length - rows.length;
    return `${open}${head}<table><thead><tr>${s.cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r, i) => `<tr>${r.map((c, k) => `<td>${rangeCellHtml(s.cols[k], c) ?? esc(c)}${k === 0 ? markHtml(s.marks && s.marks[i]) : ''}</td>`).join('')}</tr>`).join('')}</tbody></table>${hasDemo(s) ? `<p class=\"note\">Ranges tagged UNREVIEWED are built-in demo values ("${DEMO_TEXT}"): they are not clinical advice. L and H mark a result below or above its range.</p>` : ''}${more > 0 ? `<p class=\"note\">${more} more row(s) are in the JSON export.</p>` : ''}</section>`;
  }
  if (s.kind === 'series' || s.kind === 'timeline') { const fig = figOf(s); if (fig) return `${open}${head}${fig}</section>`; }
  return `<section>${head}<p class=\"note\">This ${esc(s.kind)} section is drawn in the Output tab and is in the JSON export; it is not drawn here.</p></section>`;
}

// Row IR5b: the switch is style-only. Three radio buttons sit before the sections; `:checked ~` rules hide the table or the chart of a pair. Nothing runs, so the
// file stays script-free, and the hiding rules are not in a print-only block, so printing follows the choice (only the switch itself is hidden when printing).
const VIEW_CSS = '.vw .vctl{margin:0 4px 0 0}.vw input.vctl{margin-left:10px}.vw input:checked+label.vctl{font-weight:700;text-decoration:underline}#vw-tables:checked~.rpt .vc{display:none}#vw-charts:checked~.rpt .vt{display:none}@media print{.vctl{display:none}}';
const VIEW_SWITCH = '<span class="vctl">View:</span>' + [['both', 'Both'], ['tables', 'Tables'], ['charts', 'Charts']].map(([v, t]) => `<input class="vctl" type="radio" name="vw" id="vw-${v}"${v === 'both' ? ' checked' : ''}><label class="vctl" for="vw-${v}">${t}</label>`).join('');
// Row IR8b: a section marked `stepNotes: [first, count]` gets those notes in a closed block under it, and the list at the end leaves them out.
// A mark that does not fit the notes (or claims a note twice) is ignored, so no note is ever lost. `report.notes` itself is not changed.
function foldNotes(sections, notes) {
  const under = new Map(), taken = new Set();
  for (const s of sections) {
    const m = s.stepNotes; if (!Array.isArray(m) || m.length !== 2 || !m.every(Number.isInteger)) continue;
    const [first, count] = m; if (first < 0 || count < 1 || first + count > notes.length) continue;
    const at = Array.from({ length: count }, (_, i) => first + i); if (at.some(i => taken.has(i))) continue;
    for (const i of at) taken.add(i); under.set(s, at.map(i => notes[i]));
  }
  return { under, rest: notes.filter((_, i) => !taken.has(i)) };
}
// A closed block is not printed by every browser, so print gets its own plain copy (`snp`).
const NOTES_CSS = '.sn{color:#555}.snp{display:none}@media print{.sn{display:none}.snp{display:block;color:#555}}';
function notesHtml(list) {
  if (!list) return '';
  const ul = `<ul>${list.map(n => `<li>${esc(n)}</li>`).join('')}</ul>`;
  return `<details class="sn"><summary>Notes for this step (${list.length})</summary>${ul}</details><div class="snp"><p>Notes for this step:</p>${ul}</div>`;
}
function sectionsHtml(sections, under = new Map()) {
  const { charts, withChart } = viewPairs(sections);
  const body = sections.map(s => sectionHtml(s, charts.has(s) ? 'vc' : s.kind === 'table' && withChart.has(s.id) ? 'vt' : '') + notesHtml(under.get(s))).join('');
  return charts.size ? `<div class="vw" role="radiogroup" aria-label="Show tables, charts or both">${VIEW_SWITCH}<div class="rpt">${body}</div></div>` : body;
}

function ruleText(x) {
  const s = x.searched, parts = [`Rule: ${x.rule}`];
  if (x.used !== undefined) parts.push(`Records used: ${x.used}.`);
  for (const e of x.excluded || []) parts.push(`Left out: ${e.count}, ${e.reason}.`);
  if (s) parts.push('Searched: ' + [s.types && s.types.length ? `record types ${s.types.join(', ')}` : '', s.codes && s.codes.length ? `codes ${s.codes.join(', ')}` : '', s.from || s.to ? `period ${s.from || 'start'} to ${s.to || 'the as-of date'}` : ''].filter(Boolean).join('; ') + '.');
  return parts.join(' ');
}
function appendixTable(cols, rows, first) {
  return `<table><thead><tr><th>No.</th>${cols.map(c => `<th>${esc(COL_LABEL[c] || c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r, i) => `<tr id="src-${first + i + 1}"><td>[${first + i + 1}]</td>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
function appendixHtml(a) {
  if (!a) return '';
  const keys = a.info ? INFO_KEYS.filter(k => a.info.some(x => x[k] !== undefined)) : [], heads = { batch: 'Batch', source: 'Source', importedAt: IMPORTED };
  const source = appendixTable([...a.cols, ...keys.map(k => heads[k])], a.rows.map((r, i) => [...r, ...keys.map(k => a.info[i][k])]), 0);
  const added = a.enriched ? `<h3>${esc(a.enriched.title)}</h3>${appendixTable(a.enriched.cols, a.enriched.rows, a.rows.length)}` : '';
  const rules = a.rules ? `<h3>How the values were derived</h3><ul>${a.rules.map(x => `<li><strong>${esc(x.section)}</strong>: ${esc(ruleText(x))}</li>`).join('')}</ul>` : '';
  return `<section><h2>Appendix: source records</h2><p class="warn">${esc(a.warning)}</p>${source}${added}${rules}${[...(a.without || []), ...(a.unlinked || []), ...a.notes].map(n => `<p class="note">${esc(n)}</p>`).join('')}</section>`;
}

function toHtml(report) {
  const fold = foldNotes(report.sections, report.notes);
  const eg = report.egress.sent ? `Data was sent out (${report.egress.categories.map(esc).join(', ')}; ${esc(report.egress.bytes)} bytes).` : 'No data left this server to make this report.';
  const skipped = report.skipped.length ? `<section><h2>Steps that did not run</h2><ul>${report.skipped.map(s => `<li>Step ${esc(s.Step)} (${esc(s.Analytic)}), ${s.Required === 'yes' ? 'required' : 'optional'}: ${esc(s.Outcome)}. ${esc(s.Reason)}</li>`).join('')}</ul></section>` : '';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + `<title>${esc(report.title)}</title><style>body{font:14px/1.5 system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:17px;margin-top:22px}`
    + RANGE_CSS + 'table{border-collapse:collapse;width:100%;margin:6px 0}th,td{border:1px solid #bbb;padding:4px 8px;text-align:left;vertical-align:top}.warn{border:2px solid #b00;padding:6px 10px}.note,.meta{color:#555}'
    + VIEW_CSS + NOTES_CSS + '@media print{body{max-width:none;margin:0}section{break-inside:avoid}}</style></head><body>'
    + `<h1>${esc(report.title)}</h1><p class="meta">Mode ${esc(String(report.mode).toUpperCase())}; as of ${esc(report.asOf || 'not set')}; ${esc(report.cases.length)} case(s): ${report.cases.map(esc).join(', ')}.</p>`
    + (report.modeName ? `<p class="meta">Data used: ${esc(report.modeName)}.</p>` : '')
    + (report.modeNote ? `<p class="note">${esc(report.modeNote)}</p>` : '')
    + `<p class="warn">${esc(report.prototypeNote)}</p>`
    + (report.incomplete ? '<p class="warn">Incomplete: at least one required step did not run.</p>' : '')
    + (report.summary ? `<section>${para(report.summary)}</section>` : '')
    + sectionsHtml(report.sections, fold.under) + skipped
    + (fold.rest.length ? `<section><h2>Notes</h2><ul>${fold.rest.map(n => `<li>${esc(n)}</li>`).join('')}</ul></section>` : '')
    + `<section><h2>Data use</h2><p>${eg}</p><p class="note">${esc(report.evidence.length)} evidence reference(s) are listed in the JSON export.</p></section>${appendixHtml(report.appendix)}</body></html>`;
}

// ---- H3a: case-set report (pure; no route yet, row H3b adds it) ----
//   assembleCaseSetReport({ multi, compare? }) -> { kind:'case-set', title, mode, cases, shared, comparison, notes, aliasNote, prototypeNote }
//   multi    a splitByCase result (case-multi.js): { mode, cases:[{ alias, key, ready, readiness, sections, notes }], shared:{ sections, notes }, differences }
//   compare  optional compare-cases result: { mode, a, b, tables:[{ id, title, cols, onlyA, onlyB, changed, same }], notes, differences }
//   Every case is listed, with its data fit for the mode (fits, does not fit, unknown), even when it has no rows: nothing is dropped. The comparison section says so when no
//   comparison was given. Aliases are labels for lining cases up, not de-identification (said in the report). A bad shape throws TypeError.
const ALIAS_NOTE = 'CASE-n labels only line the cases up. They are not de-identification: case keys and other cells can still identify a case.';
const FIT = v => (v === true ? 'data fits this mode' : v === false ? 'data does not fit this mode' : 'data fit unknown');
const isArr = Array.isArray;
const okSections = l => isArr(l) && l.every(x => isObj(x) && typeof x.kind === 'string' && typeof x.title === 'string' && (x.kind !== 'table' || (isArr(x.cols) && isArr(x.rows))) && (x.kind !== 'text' || typeof x.text === 'string'));

function assembleCaseSetReport({ multi, compare } = {}) {
  const bad = m => { throw new TypeError('multi is not valid: ' + m); };
  if (!isObj(multi) || typeof multi.mode !== 'string' || !isArr(multi.cases) || !multi.cases.length) bad('it needs a mode and a list of cases.');
  if (!isObj(multi.shared) || !okSections(multi.shared.sections) || !isArr(multi.shared.notes)) bad('shared needs sections and notes.');
  const cases = multi.cases.map(c => {
    if (!isObj(c) || typeof c.alias !== 'string' || typeof c.key !== 'string' || !okSections(c.sections) || !isArr(c.notes)) bad('a case needs alias, key, sections and notes.');
    return { alias: c.alias, key: c.key, fit: FIT(c.ready), ready: c.ready === true ? true : c.ready === false ? false : null, sections: c.sections.map(x => ({ ...x })), notes: c.notes.map(String) };
  });
  let comparison = { given: false, note: 'No comparison was made: it is made for exactly two cases.', differences: [], tables: [], notes: [] };
  if (compare !== undefined && compare !== null) {
    if (!isObj(compare) || typeof compare.a !== 'string' || typeof compare.b !== 'string' || !isArr(compare.tables)) throw new TypeError('compare is not valid: it needs a, b and tables.');
    if (compare.mode !== multi.mode) throw new TypeError('compare is not valid: its mode differs from the case set mode.');
    if (!cases.some(c => c.alias === compare.a) || !cases.some(c => c.alias === compare.b)) throw new TypeError('compare is not valid: a or b is not a case of the set.');
    comparison = { given: true, a: compare.a, b: compare.b, note: '', differences: (isArr(compare.differences) ? compare.differences : []).map(d => ({ mode: String(d.mode), ready: (d.ready || []).map(String), notReady: (d.notReady || []).map(String) })),
      tables: compare.tables.map(t => ({ id: String(t.id), title: String(t.title === undefined ? t.id : t.title), cols: isArr(t.cols) ? t.cols.map(String) : [], same: Number(t.same) || 0, onlyA: isArr(t.onlyA) ? t.onlyA : [], onlyB: isArr(t.onlyB) ? t.onlyB : [], ...(isArr(t.drillA) ? { drillA: t.drillA } : {}), ...(isArr(t.drillB) ? { drillB: t.drillB } : {}), changed: isArr(t.changed) ? t.changed : [] })),
      notes: (isArr(compare.notes) ? compare.notes : []).map(String) };
  }
  return { kind: 'case-set', title: `Case set report (${cases.length} case${cases.length === 1 ? '' : 's'})`, mode: multi.mode, cases, shared: { sections: multi.shared.sections.map(x => ({ ...x })), notes: multi.shared.notes.map(String) },
    differences: (isArr(multi.differences) ? multi.differences : []).map(d => ({ mode: String(d.mode), ready: (d.ready || []).map(String), notReady: (d.notReady || []).map(String) })),
    comparison, notes: [], aliasNote: ALIAS_NOTE, prototypeNote: PROTOTYPE };
}
const caseSetToJson = report => JSON.stringify(report, null, 2);

function caseSetToHtml(r) {
  const li = a => a.map(x => `<li>${esc(x)}</li>`).join(''), cap = (rows, f) => rows.slice(0, HTML_ROWS).map(f).join('');
  const cellsOf = k => k.cells.map(c => `<tr><td>${esc((k.key || []).join(' / '))}</td><td>${esc(c.col)}</td><td>${esc(c.a)}</td><td>${esc(c.b)}</td></tr>`).join('');
  const diffs = d => d.map(x => `<li>In ${esc(String(x.mode).toUpperCase())} data fits ${esc(x.ready.join(', ') || 'neither case')}; it does not fit ${esc(x.notReady.join(', ') || 'neither case')}.</li>`).join('');
  const cs = r.cases.map(c => `<section><h2>${esc(c.alias)}</h2><p class="meta">${esc(c.key)}; ${esc(c.fit)}.</p>${c.sections.map(sectionHtml).join('') || '<p class="note">No section for this case.</p>'}${c.notes.length ? `<ul>${li(c.notes)}</ul>` : ''}</section>`).join('');
  const cmp = r.comparison, cmpHtml = !cmp.given ? `<section><h2>Comparison</h2><p class="note">${esc(cmp.note)}</p></section>` : `<section><h2>Comparison: ${esc(cmp.a)} and ${esc(cmp.b)}</h2><p class="note">A difference is in what was recorded or computed, not a clinical finding.</p>`
    + (cmp.differences.length ? `<ul>${diffs(cmp.differences)}</ul>` : '') + cmp.tables.map(t => `<h3>${esc(t.title)}: ${esc(t.same)} the same, ${esc(t.onlyA.length)} only in ${esc(cmp.a)}, ${esc(t.onlyB.length)} only in ${esc(cmp.b)}, ${esc(t.changed.length)} changed</h3>`
      + (t.onlyA.length ? `<p>Only in ${esc(cmp.a)}</p><table><thead><tr>${t.cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${cap(t.onlyA, row => `<tr>${row.map(x => `<td>${esc(x)}</td>`).join('')}</tr>`)}</tbody></table>` : '')
      + (t.onlyB.length ? `<p>Only in ${esc(cmp.b)}</p><table><thead><tr>${t.cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${cap(t.onlyB, row => `<tr>${row.map(x => `<td>${esc(x)}</td>`).join('')}</tr>`)}</tbody></table>` : '')
      + (t.changed.length ? `<p>Changed</p><table><thead><tr><th>Key</th><th>Column</th><th>${esc(cmp.a)}</th><th>${esc(cmp.b)}</th></tr></thead><tbody>${cap(t.changed, cellsOf)}</tbody></table>` : '')
      + (Math.max(t.onlyA.length, t.onlyB.length, t.changed.length) > HTML_ROWS ? `<p class="note">Rows beyond ${HTML_ROWS} are in the JSON export.</p>` : '')).join('')
    + (cmp.notes.length ? `<ul>${li(cmp.notes)}</ul>` : '') + '</section>';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + `<title>${esc(r.title)}</title><style>body{font:14px/1.5 system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:17px;margin-top:22px}h3{font-size:15px}`
    + RANGE_CSS + 'table{border-collapse:collapse;width:100%;margin:6px 0}th,td{border:1px solid #bbb;padding:4px 8px;text-align:left;vertical-align:top}.warn{border:2px solid #b00;padding:6px 10px}.note,.meta{color:#555}'
    + '@media print{body{max-width:none;margin:0}section{break-inside:avoid}}</style></head><body>'
    + `<h1>${esc(r.title)}</h1><p class="meta">Mode ${esc(String(r.mode).toUpperCase())}; ${esc(r.cases.length)} case(s): ${r.cases.map(c => esc(c.alias)).join(', ')}.</p><p class="warn">${esc(r.prototypeNote)}</p><p class="note">${esc(r.aliasNote)}</p>`
    + (r.differences.length ? `<section><h2>Data fit differs between cases</h2><ul>${diffs(r.differences)}</ul></section>` : '') + cs
    + (r.shared.sections.length || r.shared.notes.length ? `<section><h2>Shared by all cases</h2>${r.shared.sections.map(sectionHtml).join('')}${r.shared.notes.length ? `<ul>${li(r.shared.notes)}</ul>` : ''}</section>` : '')
    + cmpHtml + '</body></html>';
}

// ---- E5b1a: the route handler (not mounted yet; row E5b1b mounts it, with audit and permission rules) ----
//   POST /api/report   { result, template?: { title, status }, format?: 'report' | 'html' | 'json' }   (default 'report')
//   'report' -> { success: true, report }    'html' -> the HTML text, as a download    'json' -> the JSON text, as a download
// Stateless: nothing is read from or written to the database, and the Result is only what the caller sent (the page holds it from a run).
// The Result is validated first, so a bad body is a 400 and never a half report. The posted Result is capped at 5 MB, as the Output file check is.
const MAX_RESULT = 5 * 1024 * 1024, FORMATS = ['report', 'html', 'json'], STATUSES = ['draft', 'starter', 'reviewed', 'user'];
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function register(app) {
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
  app.post('/api/report', (req, res) => {
    const b = req.body;
    if (!isObj(b) || !isObj(b.result)) return bad(res, 'Send { "result": { ... } }.');
    const format = b.format === undefined ? 'report' : b.format;
    if (!FORMATS.includes(format)) return bad(res, `format must be one of ${FORMATS.join(', ')}.`);
    let size; try { size = JSON.stringify(b.result).length; } catch { return bad(res, 'The result must be plain JSON.'); }
    if (size > MAX_RESULT) return bad(res, 'The result is larger than 5 MB.');
    let template;
    if (b.template !== undefined) {
      const t = b.template;
      if (!isObj(t) || (t.title !== undefined && (typeof t.title !== 'string' || t.title.length > 200)) || (t.status !== undefined && !STATUSES.includes(t.status))) return bad(res, 'template must be { title (text up to 200 characters), status (draft, starter, reviewed or user) }.');
      template = { title: t.title, status: t.status };
    }
    let report;
    if (b.appendix !== undefined) { let n; try { n = JSON.stringify(b.appendix).length; } catch { n = Infinity; } if (n > MAX_RESULT) return bad(res, 'The appendix is larger than 5 MB.'); }
    try { report = assembleReport(b.result, { template, appendix: b.appendix }); } catch (e) { return bad(res, e instanceof TypeError ? e.message : 'The report could not be made.'); }
    if (format === 'report') return res.json({ success: true, report });
    res.setHeader('Content-Disposition', `attachment; filename="case-report.${format}"`);
    res.type(format === 'html' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8').send(format === 'html' ? toHtml(report) : toJson(report));
  });
  // H3b: POST /api/report/case-set { multi, compare?, format? }. Same rules: stateless, shape checked first, 5 MB cap for both bodies together, nothing stored.
  app.post('/api/report/case-set', (req, res) => {
    const b = req.body;
    if (!isObj(b) || !isObj(b.multi)) return bad(res, 'Send { "multi": { ... }, "compare": { ... } (optional) }.');
    const format = b.format === undefined ? 'report' : b.format;
    if (!FORMATS.includes(format)) return bad(res, `format must be one of ${FORMATS.join(', ')}.`);
    if (b.compare !== undefined && b.compare !== null && !isObj(b.compare)) return bad(res, 'compare must be an object when it is sent.');
    let size; try { size = JSON.stringify(b.multi).length + JSON.stringify(b.compare === undefined ? null : b.compare).length; } catch { return bad(res, 'The bodies must be plain JSON.'); }
    if (size > MAX_RESULT) return bad(res, 'The bodies are larger than 5 MB.');
    let report;
    try { report = assembleCaseSetReport({ multi: b.multi, compare: b.compare === null ? undefined : b.compare }); } catch (e) { return bad(res, e instanceof TypeError ? e.message : 'The report could not be made.'); }
    if (format === 'report') return res.json({ success: true, report });
    res.setHeader('Content-Disposition', `attachment; filename="case-set-report.${format}"`);
    res.type(format === 'html' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8').send(format === 'html' ? caseSetToHtml(report) : caseSetToJson(report));
  });
}

module.exports = { MODE_NAMES, assembleReport, toJson, toHtml, esc, PROTOTYPE, register, assembleCaseSetReport, caseSetToJson, caseSetToHtml };

module.exports.selftest = () => {
  const assert = require('assert');
  const res = { provider: 'templates', runId: 'r1', mode: 'v2', scope: { cases: ['batch:b/p1'], asOf: null }, notes: ['n1'], evidence: [{ resource: 'Condition', id: 'c1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
    sections: [{ id: 'summary', title: 'T', kind: 'text', text: 'a <b>\nline2' }, { id: 's1-x', title: 'X', kind: 'table', cols: ['A'], rows: [['<i>']] },
      { id: 'steps-not-run', title: 'Steps that did not run', kind: 'table', cols: ['Step', 'Analytic', 'Required', 'Outcome', 'Reason'], rows: [[2, 'lab-trends', 'yes', 'skipped', 'No dates.']] }] };
  const r = assembleReport(res, { template: { title: 'My T', status: 'starter' } });
  assert.strictEqual(r.incomplete, true); assert.strictEqual(r.sections.length, 1); assert.strictEqual(r.skipped[0].Analytic, 'lab-trends');
  const h = toHtml(r); assert.ok(!h.includes('<b>') && !h.includes('<i>') && h.includes('&lt;i&gt;') && !h.includes('<script'));
  assert.strictEqual(JSON.parse(toJson(r)).title, 'My T');
  assert.throws(() => assembleReport({}), /not valid/);
  const multi = { mode: 'v2', cases: [{ alias: 'CASE-1', key: 'batch:b/p1', ready: true, readiness: null, sections: [{ id: 't', title: 'T', kind: 'table', cols: ['Case', 'A'], rows: [['CASE-1', '<i>']] }], notes: [] }, { alias: 'CASE-2', key: 'batch:b/p2', ready: false, readiness: null, sections: [], notes: ['CASE-2: n'] }], shared: { sections: [], notes: [] }, differences: [] };
  const cs = assembleCaseSetReport({ multi }); assert.strictEqual(cs.cases.length, 2); assert.strictEqual(cs.comparison.given, false);
  const ch = caseSetToHtml(cs); assert.ok(ch.includes('data does not fit this mode') && !ch.includes('<i>') && !ch.includes('<script'));
  console.log('report.js selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
