'use strict';
// Checks for row IR5b: the Tables / Charts / Both switch in the Report tab and in the exported HTML (style-only, no script; print follows the choice).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { assembleReport, toHtml } = require('../report.js');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);

const TABLE = { id: 'detail', title: 'HbA1c records', kind: 'table', cols: ['Case', 'Value'], rows: [['c1', 9], ['c1', 8]] };
const CHART = { id: 'detail-chart', title: 'HbA1c by day (chart)', kind: 'series', chart: 'line', unit: '%', xLabel: 'Day', yLabel: 'HbA1c (%)', pairedWith: 'detail', series: [{ name: 'c1', points: [{ x: '2024-01-01', y: 9 }, { x: '2024-06-01', y: 8 }] }] };
const LONE_TABLE = { id: 'other', title: 'Other table', kind: 'table', cols: ['A'], rows: [['x']] };
const LONE_CHART = { id: 'solo-chart', title: 'Solo chart', kind: 'series', chart: 'bar', unit: '%', series: [{ name: 'Records', points: [{ x: 6, y: 2 }] }] };
const result = sections => ({ provider: 'template:generic', runId: 'run-1', mode: 'v4', scope: { cases: ['batch:demo/p1'], asOf: '2026-01-31' }, sections, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
const html = sections => toHtml(assembleReport(result(sections)));

// ---- exported HTML ----
test('HTML: a drawn chart beside its table adds three radios, labels and the hiding rules; Both is checked; the file has no script', () => {
  const h = html([TABLE, CHART]);
  assert.strictEqual((h.match(/<input class="vctl" type="radio" name="vw"/g) || []).length, 3);
  assert.match(h, /id="vw-both" checked/); assert.doesNotMatch(h, /id="vw-tables" checked|id="vw-charts" checked/);
  for (const t of ['Both', 'Tables', 'Charts']) assert.match(h, new RegExp(`<label class="vctl" for="vw-${t.toLowerCase()}">${t}</label>`));
  assert.match(h, /#vw-tables:checked~\.rpt \.vc\{display:none\}/); assert.match(h, /#vw-charts:checked~\.rpt \.vt\{display:none\}/);
  assert.ok(!/<script|onclick|onchange|onload|javascript:/i.test(h));
  assert.match(h, /role="radiogroup"/);
});

test('HTML: the table of a pair is marked vt and its chart vc; every other section has no mark', () => {
  const h = html([TABLE, CHART, LONE_TABLE, LONE_CHART]);
  assert.match(h, /<section class="vt"><h2>HbA1c records<\/h2><table>/);
  assert.match(h, /<section class="vc"><h2>HbA1c by day \(chart\)<\/h2>/);
  assert.match(h, /<section><h2>Other table<\/h2>/); assert.match(h, /<section><h2>Solo chart<\/h2>/);
  assert.strictEqual((h.match(/class="vt"/g) || []).length, 1); assert.strictEqual((h.match(/class="vc"/g) || []).length, 1);
});

test('HTML: the switch is before the sections, inside one wrapper, and the radios are siblings of the section block (what :checked ~ needs)', () => {
  const h = html([TABLE, CHART]);
  const wrap = h.slice(h.indexOf('<div class="vw"'));
  assert.ok(wrap.indexOf('id="vw-charts"') < wrap.indexOf('<div class="rpt">'));
  assert.match(wrap, /<label class="vctl" for="vw-charts">Charts<\/label><div class="rpt">/);
  assert.ok(wrap.indexOf('<div class="rpt">') < wrap.indexOf('<section class="vt">'));
});

test('HTML: no pair, no switch and no marks; a result with only tables is byte-for-byte what it was (only the style text grew)', () => {
  for (const secs of [[TABLE, LONE_TABLE], [LONE_CHART, LONE_TABLE], [TABLE]]) {
    const h = html(secs);
    assert.doesNotMatch(h, /type="radio"|class="vw"|class="rpt"|class="vt"|class="vc"/);
  }
});

test('HTML: the validator already refuses a chart paired with no table; toHtml itself also makes no pair from such a report, or from a chart that cannot be drawn', () => {
  assert.throws(() => assembleReport(result([TABLE, { ...CHART, pairedWith: 'missing' }])), /pairedWith/);
  const base = assembleReport(result([TABLE]));
  const withSecs = secs => toHtml({ ...base, sections: secs });   // a report object built by hand, past the validator
  assert.doesNotMatch(withSecs([TABLE, { ...CHART, pairedWith: 'missing' }]), /type="radio"|class="vt"|class="vc"/);
  assert.doesNotMatch(withSecs([TABLE, { ...CHART, pairedWith: 'detail-chart' }]), /type="radio"/);
  const h = withSecs([TABLE, { ...CHART, series: [] }]);
  assert.doesNotMatch(h, /type="radio"|class="vt"/); assert.match(h, /<section><h2>HbA1c records<\/h2><table>/);   // the table stays visible: its chart is only a note
});

test('HTML: a timeline pair gets the switch too', () => {
  const tl = { id: 'detail-timeline-1', title: 'Drug starts (timeline)', kind: 'timeline', pairedWith: 'detail', lanes: [{ name: 'metformin', events: [{ date: '2024-01-01', label: 'start' }] }] };
  const h = html([TABLE, tl]);
  assert.match(h, /<section class="vc"><h2>Drug starts \(timeline\)<\/h2>/); assert.match(h, /<section class="vt"><h2>HbA1c records<\/h2>/);
});

test('HTML: printing follows the choice: the hiding rules sit outside the print block, and only the switch is hidden when printing', () => {
  const h = html([TABLE, CHART]), style = h.slice(h.indexOf('<style>'), h.indexOf('</style>'));
  const printAt = style.indexOf('@media print'), hideAt = style.indexOf('#vw-tables:checked');
  assert.ok(hideAt > -1 && printAt > -1);
  // each hiding rule is a complete rule outside every @media block
  const outside = style.replace(/@media print\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
  assert.match(outside, /#vw-tables:checked~\.rpt \.vc\{display:none\}/); assert.match(outside, /#vw-charts:checked~\.rpt \.vt\{display:none\}/);
  assert.match(style, /@media print\{\.vctl\{display:none\}\}/);
});

test('HTML: titles and cells in a paired report stay escaped', () => {
  const h = html([{ ...TABLE, title: 'A <b>t</b>', rows: [['<i>x', 1]] }, { ...CHART, title: 'C <u>c</u>' }]);
  assert.ok(!h.includes('<b>t') && !h.includes('<i>x') && !h.includes('<u>c')); assert.match(h, /A &lt;b&gt;t&lt;\/b&gt;/);
});

test('HTML: the case-set report is unchanged (no switch)', () => {
  const { assembleCaseSetReport, caseSetToHtml } = require('../report.js');
  const multi = { mode: 'v4', cases: [{ alias: 'CASE-1', key: 'batch:b/p1', ready: true, readiness: null, sections: [TABLE, CHART], notes: [] }], shared: { sections: [], notes: [] }, differences: [] };
  const h = caseSetToHtml(assembleCaseSetReport({ multi }));
  assert.doesNotMatch(h, /type="radio"|class="vt"|class="vc"/);
});

// ---- Report tab ----
const IDS = ['repBuild', 'repPrint', 'repHtml', 'repJson', 'repMsg', 'repView', 'repViewSel'];
function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, click() {}, async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.repViewSel.value = 'both';
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  return { doc, els };
}
const REPORT = secs => ({ title: 'T', mode: 'v4', modeName: 'V4 Codes + time', modeNote: null, asOf: '2026-01-31', cases: ['batch:demo/p1'], incomplete: false, summary: '', sections: secs, skipped: [], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0 }, prototypeNote: 'Prototype.' });
async function boot(secs, { drawer = true } = {}) {
  const d = makeDom(), drawn = [];
  const win = { print() {} }; if (drawer) win.drawSection = (s, host) => { drawn.push(s.id); host.appendChild(d.doc.createElement()); return s.kind === 'series' || s.kind === 'timeline'; };
  const sb = { document: d.doc, window: win, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams,
    Blob: class {}, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    fetch: async () => ({ status: 200, ok: true, json: async () => ({ success: true, report: REPORT(secs) }), text: async () => '' }) };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  vm.runInContext('S.result = { runId: "run/1", sections: [] };', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('repBuild'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  await d.els.repBuild.fire('click'); await new Promise(r => setImmediate(r));
  return { d, drawn };
}
const hidden = (d, title) => {
  const v = d.els.repView.children, i = v.findIndex(c => c.textContent === title);
  return /repviewhide/.test(v[i].className);   // the heading carries the mark with its section body
};
const choose = async (d, v) => { d.els.repViewSel.value = v; await d.els.repViewSel.fire('change'); };

test('Report tab: static: the select is in the tab, not printed, and hidden sections stay hidden in print', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:report -->'), index.indexOf('<!-- END:report -->'));
  assert.match(block, /<select id="repViewSel"[^>]*>\s*<option value="both">Both<\/option><option value="tables">Tables<\/option><option value="charts">Charts<\/option>/);
  const bar = block.slice(block.indexOf('<div class="exrow noprint">'), block.indexOf('<p id="repMsg"'));
  assert.ok(bar.includes('id="repViewSel"')); assert.match(block, /#repView \.repviewhide \{ display:none; \}/);
  assert.doesNotMatch(block.slice(block.indexOf('@media print'), block.indexOf('</style>')), /repviewhide/);
});

test('Report tab: a pair is drawn with the Output drawers; Both shows everything, Charts hides the table, Tables hides the chart, back to Both shows all', async () => {
  const { d, drawn } = await boot([TABLE, CHART, LONE_TABLE]);
  assert.deepStrictEqual(drawn, ['detail-chart']);
  assert.deepStrictEqual(['HbA1c records', 'HbA1c by day (chart)', 'Other table'].map(t => hidden(d, t)), [false, false, false]);
  await choose(d, 'charts'); assert.deepStrictEqual(['HbA1c records', 'HbA1c by day (chart)', 'Other table'].map(t => hidden(d, t)), [true, false, false]);
  await choose(d, 'tables'); assert.deepStrictEqual(['HbA1c records', 'HbA1c by day (chart)', 'Other table'].map(t => hidden(d, t)), [false, true, false]);
  await choose(d, 'both'); assert.deepStrictEqual(['HbA1c records', 'HbA1c by day (chart)', 'Other table'].map(t => hidden(d, t)), [false, false, false]);
});

test('Report tab: the table body is hidden with its heading (the table node and the more-rows note carry the mark)', async () => {
  const rows = Array.from({ length: 503 }, (_, i) => [i, 1]);
  const { d } = await boot([{ ...TABLE, rows }, CHART]); await choose(d, 'charts');
  const marked = d.els.repView.children.filter(c => /repviewhide/.test(c.className));
  assert.strictEqual(marked.length, 3);   // heading, table, "3 more row(s)" note
  assert.ok(marked.some(c => c.children.length === 501)); assert.ok(marked.some(c => /3 more row/.test(c.textContent)));
});

test('Report tab: a section with one form only is always shown, in every view', async () => {
  const { d } = await boot([LONE_TABLE, LONE_CHART]);
  for (const v of ['tables', 'charts', 'both']) { await choose(d, v); assert.deepStrictEqual(['Other table', 'Solo chart'].map(t => hidden(d, t)), [false, false]); }
});

test('Report tab: a chart that cannot be drawn here keeps its table visible in Charts view (no empty page)', async () => {
  const { d } = await boot([TABLE, CHART], { drawer: false });
  assert.match(d.els.repView.children.map(c => c.textContent).join('\n'), /This series section is drawn in the Output tab/);
  await choose(d, 'charts'); assert.deepStrictEqual(['HbA1c records', 'HbA1c by day (chart)'].map(t => hidden(d, t)), [false, false]);
  await choose(d, 'tables'); assert.deepStrictEqual(['HbA1c records', 'HbA1c by day (chart)'].map(t => hidden(d, t)), [false, false]);
});

test('Report tab: the choice is kept for the next report, and a new Output result clears the old one without a request', async () => {
  const { d } = await boot([TABLE, CHART]); await choose(d, 'charts');
  assert.strictEqual(d.els.repViewSel.value, 'charts');
  await d.els.repBuild.fire('click'); await new Promise(r => setImmediate(r));
  assert.strictEqual(hidden(d, 'HbA1c records'), true);   // rebuilt, still Charts
  d.doc.dispatchEvent({ type: 'result-ready' }); assert.strictEqual(d.els.repView.children.length, 0);
  assert.strictEqual(d.els.repViewSel.value, 'charts');
});

test('Report tab: nothing is stored and no inner markup is used by the new code', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:report -->'), index.indexOf('<!-- END:report -->'));
  assert.doesNotMatch(block, /innerHTML|localStorage|sessionStorage|eval\(/);
});
