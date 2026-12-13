'use strict';
// Checks for row D8a: Output tab (text and table sections, egress badge, hide/show). The page scripts run against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['outFile', 'outFileMsg', 'outDownload', 'outMsg', 'outHead', 'outMeta', 'outEgress', 'outToggleAll', 'outView', 'outNotes', 'outNotesFold', 'outNotesSum', 'outSections'];

function makeDom() {
  const mk = (tag, ns) => {
    const e = { tag, value: '', textContent: '', className: '', disabled: false, children: [], attrs: {}, listeners: {}, type: '',
      setAttribute(k, x) { this.attrs[k] = x; }, appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
      get firstChild() { return this.children[0] || null; },
      addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
      click() { for (const f of this.listeners.click || []) f({ preventDefault() {} }); } };
    const cls = new Set();
    e.classList = { toggle(c, on) { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); }, add(c) { cls.add(c); }, remove(c) { cls.delete(c); }, contains: c => cls.has(c) };
    Object.defineProperty(e, 'hiddenCls', { get: () => cls.has('hidden') });
    // setBadge in the shell uses classList.remove('ok','bad') then add: support both
    const origRemove = e.classList.remove; e.classList.remove = (...cs) => cs.forEach(c => origRemove(c));
    e.cls = cls;
    return e;
  };
  const els = {}; for (const id of IDS) els[id] = mk('div');
  els.outHead.cls.add('hidden'); els.outNotes.cls.add('hidden'); els.outDownload.disabled = true;
  const doc = { l: [], getElementById: id => els[id], createElement: mk, createElementNS: (ns, tag) => mk(tag, ns), addEventListener(t, f) { doc.l.push([t, f]); },
    dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  return { doc, els };
}
const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
const texts = n => walk(n).filter(x => x.textContent !== '' && x.children.length === 0).map(x => x.textContent);

async function boot() {
  const d = makeDom();
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, location: { hash: '', assign() {} }, fetch: async () => ({}), Blob: class { constructor(parts, o) { this.parts = parts; this.type = o && o.type; } }, URL: { made: [], revoked: [], createObjectURL(b) { this.made.push(b); return 'blob:x' + this.made.length; }, revokeObjectURL(u) { this.revoked.push(u); } } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $; this.setBadge = setBadge;', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('showOutput'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const anchors = []; const mkA = d.doc.createElement; d.doc.createElement = tag => { const e = mkA(tag); if (tag === 'a') { e.click = () => anchors.push({ href: e.href, download: e.download }); } return e; };
  return { d, sb, anchors, show: (r, s) => sb.window.showOutput(r, s) };
}
// D02: opening rows without a reference is covered in drill-panel.test.js.
const result = (over = {}) => ({ provider: 'case-analytics', runId: 'r1', mode: 'v2', scope: { cases: ['batch:x/p1'], asOf: null },
  sections: [{ id: 't', title: 'Problems', kind: 'table', cols: ['Code', 'Records'], rows: [['44054006', 3], ['x', null]] }, { id: 'n', title: 'Note', kind: 'text', text: 'Plain <b>text</b>' }],
  notes: ['Demo dictionary'], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, ...over });

test('static: Output sits inside its markers, text only, no storage', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:output -->'), index.indexOf('<!-- END:output -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|eval\(|document\.write/);
  assert.doesNotMatch(block, /fetch\(|api\(/);   // rendering only; no request from this part
});

test('no result: prompt shown, header and notes hidden, bad input is refused', async () => {
  const { d, show } = await boot();
  assert.strictEqual(show(null), false); assert.strictEqual(show({}), false); assert.strictEqual(show({ sections: 'x' }), false);
  assert.strictEqual(d.els.outHead.cls.has('hidden'), true); assert.strictEqual(d.els.outMsg.cls.has('hidden'), false);
  assert.strictEqual(d.els.outSections.children.length, 0);
});

test('table section: header, rows in order, null shown empty, values as text', async () => {
  const { d, show } = await boot();
  assert.strictEqual(show(result()), true);
  const secs = d.els.outSections.children; assert.strictEqual(secs.length, 2);
  const table = walk(secs[0]).find(x => x.tag === 'table');
  const rows = walk(table).filter(x => x.tag === 'tr').map(tr => tr.children.map(c => c.textContent));
  assert.deepStrictEqual(rows, [['Code', 'Records'], ['44054006', '3'], ['x', '']]);
  assert.ok(texts(secs[0]).includes('Problems'));
});

test('text section keeps markup as plain text; notes and meta shown', async () => {
  const { d, show } = await boot();
  show(result({ scope: { cases: ['a', 'b'], asOf: '2026-01-01' }, mode: 'v4' }));
  const pre = walk(d.els.outSections.children[1]).find(x => x.tag === 'pre');
  assert.strictEqual(pre.textContent, 'Plain <b>text</b>');
  assert.deepStrictEqual(d.els.outNotes.children.map(c => c.textContent), ['Demo dictionary']);
  assert.strictEqual(d.els.outNotes.cls.has('hidden'), false);
  assert.strictEqual(d.els.outMeta.textContent, 'case-analytics \u00b7 mode V4 \u00b7 2 case(s) \u00b7 as of 2026-01-01');
});

test('egress badge: none is ok; sent shows categories, bytes, short hash and is flagged', async () => {
  const { d, show } = await boot();
  show(result());
  assert.match(d.els.outEgress.textContent, /egress: none/); assert.strictEqual(d.els.outEgress.cls.has('ok'), true); assert.strictEqual(d.els.outEgress.cls.has('bad'), false);
  show(result({ egress: { sent: true, categories: ['conditions', 'drugs'], bytes: 1234, payloadHash: 'ab'.repeat(32) } }));
  assert.match(d.els.outEgress.textContent, /case data sent \(conditions, drugs; 1234 bytes \u00b7 abababababab\)/);
  assert.strictEqual(d.els.outEgress.cls.has('bad'), true); assert.strictEqual(d.els.outEgress.cls.has('ok'), false);
  show(result());   // back to none: flag cleared
  assert.strictEqual(d.els.outEgress.cls.has('bad'), false);
});

test('sections start collapsed; expand one, then all, then collapse all', async () => {
  const { d, show } = await boot();
  show(result());
  const [s0, s1] = d.els.outSections.children;
  const btn = x => x.children[0].children[1], bodyOf = x => x.children[1];
  assert.strictEqual(btn(s0).textContent, 'Expand'); assert.strictEqual(bodyOf(s0).cls.has('hidden'), true); assert.strictEqual(bodyOf(s1).cls.has('hidden'), true);
  assert.strictEqual(btn(s0).attrs['aria-expanded'], 'false'); assert.strictEqual(d.els.outToggleAll.textContent, 'Expand all');
  btn(s0).click();
  assert.strictEqual(bodyOf(s0).cls.has('hidden'), false); assert.strictEqual(bodyOf(s1).cls.has('hidden'), true); assert.strictEqual(btn(s0).textContent, 'Collapse'); assert.strictEqual(btn(s0).attrs['aria-expanded'], 'true');
  d.els.outToggleAll.click();   // one is open, so this collapses all
  assert.strictEqual(bodyOf(s0).cls.has('hidden'), true); assert.strictEqual(bodyOf(s1).cls.has('hidden'), true); assert.strictEqual(d.els.outToggleAll.textContent, 'Expand all');
  d.els.outToggleAll.click();
  assert.strictEqual(bodyOf(s0).cls.has('hidden'), false); assert.strictEqual(bodyOf(s1).cls.has('hidden'), false); assert.strictEqual(d.els.outToggleAll.textContent, 'Collapse all');
});

test('graph sections are listed with a not-drawn-yet note', async () => {
  const { d, show } = await boot();
  show(result({ sections: [{ id: 'c', title: 'Net', kind: 'graph' }] }));
  const t = d.els.outSections.children.map(s => texts(s).join('|'));
  assert.match(t[0], /graph section is drawn by row no row yet/);
});

test('a new result replaces the old one; result-ready event feeds the renderer and S.result', async () => {
  const { d, sb } = await boot();
  d.doc.dispatchEvent({ type: 'result-ready', detail: result() });
  assert.strictEqual(d.els.outSections.children.length, 2); assert.strictEqual(vm.runInContext('S.result.runId', sb), 'r1');
  d.doc.dispatchEvent({ type: 'result-ready', detail: result({ runId: 'r2', sections: [result().sections[1]] }) });
  assert.strictEqual(d.els.outSections.children.length, 1); assert.strictEqual(vm.runInContext('S.result.runId', sb), 'r2');
  d.doc.dispatchEvent({ type: 'result-ready', detail: null });
  assert.strictEqual(d.els.outSections.children.length, 0); assert.strictEqual(d.els.outMsg.cls.has('hidden'), false);
});

// ---- D8b: line and bar charts as plain SVG ----
const chartOf = (d, i = 0) => walk(d.els.outSections.children[i]).find(x => x.tag === 'svg');
const of = (svg, tag) => walk(svg).filter(x => x.tag === tag);
const ser = (over = {}) => result({ sections: [{ id: 's', title: 'HbA1c', kind: 'series', chart: 'line', xLabel: 'Day', yLabel: 'Value', series: [{ name: 'A', points: [{ x: '2025-01-01', y: 7 }, { x: '2025-03-01', y: 8 }, { x: '2025-02-01', y: 7.5 }] }], ...over }] });

test('line chart: svg with label, one polyline, points sorted by date, circles carry values', async () => {
  const { d, show } = await boot(); show(ser());
  const svg = chartOf(d); assert.ok(svg); assert.strictEqual(svg.attrs['aria-label'], 'HbA1c (line chart)'); assert.strictEqual(svg.attrs.role, 'group'); // D08: a run result has openable points, so the svg is a group (a loaded file or drawer keeps 'img')
  const pl = of(svg, 'polyline'); assert.strictEqual(pl.length, 1);
  const xs = pl[0].attrs.points.split(' ').map(p => Number(p.split(',')[0])); assert.deepStrictEqual(xs, [...xs].sort((a, b) => a - b));
  const ys = pl[0].attrs.points.split(' ').map(p => Number(p.split(',')[1])); assert.ok(ys[0] > ys[1] && ys[1] > ys[2], 'higher value is higher on screen (smaller y)'); // 7, 7.5, 8 after sorting
  assert.strictEqual(of(svg, 'circle').length, 3);
  assert.ok(texts(svg).includes('2025-01-01') && texts(svg).includes('2025-03-01') && texts(svg).includes('Day') && texts(svg).includes('Value'));
  assert.ok(of(svg, 'title').some(t => t.textContent === 'A: 2025-02-01, 7.5'));
});

test('line chart: numeric x axis, two series with legend and dashes, y labels span the data', async () => {
  const { d, show } = await boot();
  show(ser({ series: [{ name: 'A', points: [{ x: 1, y: 10 }, { x: 5, y: 20 }] }, { name: 'B', points: [{ x: 2, y: 15 }, { x: 4, y: 12 }] }] }));
  const svg = chartOf(d), pl = of(svg, 'polyline');
  assert.strictEqual(pl.length, 2); assert.notStrictEqual(pl[0].attrs.stroke, pl[1].attrs.stroke); assert.notStrictEqual(pl[0].attrs['stroke-dasharray'], pl[1].attrs['stroke-dasharray']);
  assert.ok(texts(svg).includes('10') && texts(svg).includes('20') && texts(svg).includes('1') && texts(svg).includes('5'));
  assert.ok(texts(d.els.outSections.children[0]).some(t => /B \(dashed\)/.test(t)));
});

test('bar chart: bars start at zero, negatives go below, grouped by category', async () => {
  const { d, show } = await boot();
  show(ser({ chart: 'bar', series: [{ name: 'A', points: [{ x: 'a', y: 4 }, { x: 'b', y: -2 }] }, { name: 'B', points: [{ x: 'a', y: 2 }] }] }));
  const rects = of(chartOf(d), 'rect'); assert.strictEqual(rects.length, 3);
  const r = rects.map(x => ({ y: Number(x.attrs.y), h: Number(x.attrs.height), x: Number(x.attrs.x) }));
  assert.ok(r[0].h > r[2].h, 'value 4 is taller than 2'); assert.ok(Math.abs(r[0].h / r[2].h - 2) < 0.05);
  assert.ok(r[1].y > r[0].y + r[0].h - 0.2, 'negative bar hangs below the zero line'); assert.ok(r[0].x < r[2].x, 'second series is beside the first');
});

test('bad points: no number is skipped and counted; nothing to draw says so; extra series capped', async () => {
  const { d, show } = await boot();
  show(ser({ series: [{ name: 'A', points: [{ x: 1, y: 1 }, { x: 2, y: null }, { x: 3, y: '5' }, { x: 4 }, null] }] }));
  assert.strictEqual(of(chartOf(d), 'circle').length, 1); assert.ok(texts(d.els.outSections.children[0]).some(t => /4 point\(s\) without a number not drawn/.test(t)));
  show(ser({ series: [{ name: 'A', points: [{ x: 1, y: NaN }] }] }));
  assert.strictEqual(chartOf(d), undefined); assert.ok(texts(d.els.outSections.children[0]).includes('No numeric points to draw.'));
  show(ser({ series: 'x' })); assert.ok(texts(d.els.outSections.children[0]).includes('No numeric points to draw.'));
  show(ser({ series: Array.from({ length: 8 }, (_, i) => ({ name: 's' + i, points: [{ x: i, y: i }] })) }));
  assert.strictEqual(of(chartOf(d), 'circle').length, 6); assert.ok(texts(d.els.outSections.children[0]).some(t => /Only the first 6 series/.test(t)));
});

test('chart text is plain text (a markup name is not interpreted); one flat value does not divide by zero', async () => {
  const { d, show } = await boot();
  show(ser({ title: 'T', series: [{ name: '<img onerror=x>', points: [{ x: 1, y: 5 }, { x: 2, y: 5 }] }] }));
  const svg = chartOf(d); assert.ok(of(svg, 'title').some(t => t.textContent.startsWith('<img onerror=x>:')));
  for (const c of of(svg, 'circle')) assert.ok(Number.isFinite(Number(c.attrs.cy)) && Number.isFinite(Number(c.attrs.cx)));
});

test('static: chart code builds nodes, no innerHTML', () => { assert.doesNotMatch(index.slice(index.indexOf('<!-- BEGIN:output -->'), index.indexOf('<!-- END:output -->')), /innerHTML|insertAdjacentHTML/); });

test('bar chart: bars of 100 and 110 are nearly the same height (axis starts at zero, not at the minimum)', async () => {
  const { d, show } = await boot();
  show(ser({ chart: 'bar', series: [{ name: 'A', points: [{ x: 'a', y: 100 }, { x: 'b', y: 110 }] }] }));
  const h = of(chartOf(d), 'rect').map(x => Number(x.attrs.height)); assert.ok(h[0] > 0 && Math.abs(h[1] / h[0] - 1.1) < 0.02, String(h));
});

test('bar chart: every bar stays inside the plot area (nothing drawn below the axis)', async () => {
  const { d, show } = await boot();
  show(ser({ chart: 'bar', series: [{ name: 'A', points: [{ x: 'a', y: 100 }, { x: 'b', y: 110 }] }] }));
  for (const r of of(chartOf(d), 'rect')) { const y = Number(r.attrs.y), h = Number(r.attrs.height); assert.ok(y >= 12 - 0.1 && y + h <= 216 + 0.1, `y=${y} h=${h}`); }
});

// ---- D8c: timeline and swimlane as plain SVG ----
const tl = (over = {}) => result({ sections: [{ id: 'tl', title: 'Pathway', kind: 'timeline', asOf: '2025-12-31', lanes: [
  { name: 'Problem', events: [{ date: '2025-01-01', label: 'Diabetes' }] },
  { name: 'Drug', events: [{ date: '2025-07-01', label: 'Metformin' }, { date: '2025-04-01', label: 'x' }] }], ...over }] });

test('swimlane: one row per lane, a dot per dated event, dot position follows the date', async () => {
  const { d, show } = await boot(); show(tl());
  const svg = chartOf(d); assert.strictEqual(svg.attrs['aria-label'], 'Pathway (swimlane)');
  const dots = of(svg, 'circle'); assert.strictEqual(dots.length, 3);
  const [p, m1, m2] = dots.map(c => ({ x: Number(c.attrs.cx), y: Number(c.attrs.cy) }));
  assert.ok(p.x < m2.x && m2.x < m1.x, 'Jan < Apr < Jul'); assert.ok(m1.y === m2.y && m1.y > p.y, 'same lane same row, second lane lower');
  const span = 120 + 0; assert.ok(p.x === 120, 'earliest event sits at the left edge');
  const t = texts(svg); assert.ok(t.includes('Problem') && t.includes('Drug') && t.includes('2025-01-01'));
  assert.ok(of(svg, 'title').some(x => x.textContent === 'Drug: 2025-07-01: Metformin'));
});

test('timeline: single lane label; as-of line drawn at its date and extends the axis', async () => {
  const { d, show } = await boot(); show(tl({ lanes: [{ name: 'A', events: [{ date: '2025-01-01', label: '' }] }] }));
  const svg = chartOf(d); assert.strictEqual(svg.attrs['aria-label'], 'Pathway (timeline)');
  assert.ok(texts(svg).includes('as of 2025-12-31') && texts(svg).includes('2025-12-31'));
  const asOfLine = of(svg, 'line').find(x => x.attrs['stroke-dasharray'] === '4 3'); assert.ok(asOfLine);
  assert.ok(Number(asOfLine.attrs.x1) > Number(of(svg, 'circle')[0].attrs.cx) + 400, 'as-of is far right of the January event');
  assert.ok(of(svg, 'title').some(x => x.textContent === 'A: 2025-01-01'), 'no empty label suffix');
});

test('timeline: invalid or missing dates are skipped and counted; nothing dated says so; lanes capped', async () => {
  const { d, show } = await boot();
  show(tl({ asOf: undefined, lanes: [{ name: 'A', events: [{ date: '2025-01-01' }, { date: '2025-13-40' }, { date: null }, {}, null, { date: '2025-02-30' }] }] }));
  assert.strictEqual(of(chartOf(d), 'circle').length, 1); assert.ok(texts(d.els.outSections.children[0]).some(x => /5 event\(s\) without a valid date not drawn/.test(x)));
  show(tl({ lanes: [{ name: 'A', events: [{ date: 'x' }] }] })); assert.strictEqual(chartOf(d), undefined); assert.ok(texts(d.els.outSections.children[0]).includes('No dated events to draw.'));
  show(tl({ lanes: 'x' })); assert.ok(texts(d.els.outSections.children[0]).includes('No dated events to draw.'));
  show(tl({ lanes: Array.from({ length: 10 }, (_, i) => ({ name: 'L' + i, events: [{ date: '2025-01-0' + (i % 9 + 1) }] })) }));
  assert.strictEqual(of(chartOf(d), 'circle').length, 8); assert.ok(texts(d.els.outSections.children[0]).some(x => /Only the first 8 lanes/.test(x)));
});

test('timeline: markup in names and labels stays text; one date and a lone event do not divide by zero', async () => {
  const { d, show } = await boot(); show(tl({ asOf: undefined, lanes: [{ name: '<b>x</b>', events: [{ date: '2025-01-01', label: '<img onerror=x>' }] }] }));
  const svg = chartOf(d); assert.ok(texts(svg).includes('<b>x</b>')); assert.ok(of(svg, 'title').some(x => x.textContent.includes('<img onerror=x>')));
  for (const c of of(svg, 'circle')) assert.ok(Number.isFinite(Number(c.attrs.cx)));
});

test('line chart: a date that does not exist (30 February) is not treated as a date', async () => {
  const { d, show } = await boot();
  show(ser({ series: [{ name: 'A', points: [{ x: '2025-01-01', y: 1 }, { x: '2025-02-30', y: 2 }] }] }));
  const svg = chartOf(d); assert.ok(!texts(svg).includes('2025-03-02'), 'no rolled-over date label'); assert.ok(texts(svg).includes('2025-01-01'));
});

// ---- D8d: download and upload of the output JSON ----
const file = (text, over = {}) => ({ name: 'saved.json', size: text.length, text: async () => text, ...over });
const pick = async (h, f) => { const t = { files: [f], value: 'x' }; for (const fn of h.d.els.outFile.listeners.change) await fn({ target: t }); return t; };
const S_ = (h, code) => vm.runInContext(code, h.sb);

test('download: disabled with no result, enabled after one; file holds the exact result under a safe name', async () => {
  const h = await boot(); assert.strictEqual(h.d.els.outDownload.disabled, true);
  h.d.els.outDownload.click(); assert.strictEqual(h.anchors.length, 0, 'nothing to download');
  const r = result({ runId: 'a/b c..json' }); h.d.doc.dispatchEvent({ type: 'result-ready', detail: r });
  assert.strictEqual(h.d.els.outDownload.disabled, false);
  h.d.els.outDownload.click();
  assert.strictEqual(h.anchors.length, 1); assert.strictEqual(h.anchors[0].download, 'case-output-a_b_c..json.json'); assert.match(h.anchors[0].href, /^blob:x1/);
  const blob = S_(h, 'URL').made[0]; assert.strictEqual(blob.type, 'application/json'); assert.deepStrictEqual(JSON.parse(blob.parts[0]), r);
  assert.deepStrictEqual(S_(h, 'URL').revoked, ['blob:x1']);
  h.d.doc.dispatchEvent({ type: 'result-ready', detail: null }); assert.strictEqual(h.d.els.outDownload.disabled, true);
});

test('upload: a valid file is shown, marked as loaded from a file, egress marked as the file states it', async () => {
  const h = await boot(); const r = result({ egress: { sent: true, categories: ['drugs'], bytes: 10, payloadHash: null } });
  const t = await pick(h, file(JSON.stringify(r)));
  assert.strictEqual(h.d.els.outSections.children.length, 2); assert.match(h.d.els.outMeta.textContent, /loaded from a file/);
  assert.match(h.d.els.outEgress.textContent, /as stated in the file/); assert.strictEqual(h.d.els.outEgress.cls.has('bad'), true);
  assert.strictEqual(h.d.els.outFileMsg.textContent, 'Loaded saved.json.'); assert.strictEqual(S_(h, 'S.result.runId'), 'r1'); assert.strictEqual(t.value, '', 'picker cleared so the same file can be chosen again');
  assert.strictEqual(h.d.els.outDownload.disabled, false);
});

test('upload: round trip of a download gives the same sections', async () => {
  const h = await boot(); const r = ser(); h.d.doc.dispatchEvent({ type: 'result-ready', detail: r }); h.d.els.outDownload.click();
  const text = S_(h, 'URL').made[0].parts[0]; h.show(null);
  await pick(h, file(text)); assert.ok(chartOf(h.d)); assert.deepStrictEqual(S_(h, 'S.result.sections[0].series[0].points.length'), 3);
});

test('upload: bad JSON, wrong shape and oversize are refused with a message and change nothing', async () => {
  const h = await boot(); h.show(result());
  const keep = () => assert.strictEqual(h.d.els.outSections.children.length, 2);
  await pick(h, file('{nope')); assert.match(h.d.els.outFileMsg.textContent, /not valid JSON/); keep();
  await pick(h, file('[]')); assert.match(h.d.els.outFileMsg.textContent, /Not a case output file/); keep();
  await pick(h, file(JSON.stringify({ ...result(), mode: 'v9' }))); assert.match(h.d.els.outFileMsg.textContent, /mode is not V1 to V5/); keep();
  await pick(h, file('x', { size: 6 * 1024 * 1024 })); assert.match(h.d.els.outFileMsg.textContent, /over 5 MB/); keep();
  await pick(h, file('x', { size: 5 * 1024 * 1024 + 1 })); assert.match(h.d.els.outFileMsg.textContent, /over 5 MB/);
  await pick(h, null); assert.strictEqual(h.d.els.outFileMsg.textContent, ''); keep();
});

test('checkOutputFile: each rule of the server check is enforced', async () => {
  const h = await boot(), chk = h.sb.window.checkOutputFile, ok = result();
  assert.strictEqual(chk(ok).length, 0);
  const bad = [{ ...ok, provider: '' }, { ...ok, runId: undefined }, { ...ok, scope: { cases: [] } }, { ...ok, scope: { cases: ['a'], asOf: '2025-02-30' } }, { ...ok, sections: 'x' },
    { ...ok, sections: [ok.sections[0], ok.sections[0]] }, { ...ok, sections: [{ id: 'a', title: 't', kind: 'pie' }] }, { ...ok, sections: [{ ...ok.sections[0], rows: [[1]] }] }, { ...ok, sections: [{ id: 'x', title: 't', kind: 'text' }] },
    { ...ok, notes: [1] }, { ...ok, evidence: [{ resource: 'C' }] }, { ...ok, egress: undefined }, { ...ok, egress: { sent: false, categories: ['x'], bytes: 0 } },
    { ...ok, egress: { sent: true, categories: [], bytes: 5 } }, { ...ok, egress: { sent: false, categories: [], bytes: 0, payloadHash: 'abc' } }, { ...ok, egress: { sent: false, categories: [], bytes: -1 } }, null, 'x'];
  for (const b of bad) assert.ok(chk(b).length > 0, JSON.stringify(b));
  assert.strictEqual(chk({ ...ok, scope: { cases: ['a'], asOf: '2025-02-28' }, egress: { sent: true, categories: ['c'], bytes: 3, payloadHash: 'a'.repeat(64) } }).length, 0);
});

test('upload: a file with markup in text is shown as text; static: no innerHTML or storage in the new code', async () => {
  const h = await boot(); await pick(h, file(JSON.stringify(result({ notes: ['<script>x</script>'] }))));
  assert.strictEqual(h.d.els.outNotes.children[0].textContent, '<script>x</script>');
  assert.doesNotMatch(index.slice(index.indexOf('<!-- BEGIN:output -->'), index.indexOf('<!-- END:output -->')), /innerHTML|localStorage|sessionStorage|fetch\(|api\(/);
});

// ---- row I6b4: mobile and accessibility, Output ----
test('I6b4: section headings and buttons are named and keep their state; tables are keyboard regions with column headers', async () => {
  const { d, show } = await boot(); show(result());
  const first = d.els.outSections.children[0], all = walk(first);
  const btn = all.find(x => x.tag === 'button'), head = all.find(x => x.tag === 'strong');
  assert.strictEqual(head.attrs.role, 'heading'); assert.strictEqual(btn.attrs['aria-label'], 'Expand section: Problems'); assert.strictEqual(btn.attrs['aria-expanded'], 'false');
  btn.click(); assert.strictEqual(btn.attrs['aria-label'], 'Collapse section: Problems'); assert.strictEqual(btn.attrs['aria-expanded'], 'true');
  assert.ok(all.filter(x => x.tag === 'th').every(x => x.attrs.scope === 'col'));
  assert.ok(all.some(x => x.attrs.role === 'region' && x.attrs.tabindex === '0'));
});

test('I6b4: chart values are also listed as text', async () => {
  const { d, show } = await boot();
  show(result({ sections: [{ id: 's', title: 'HbA1c', kind: 'series', chart: 'line', series: [{ name: 'HbA1c', points: [{ x: '2026-01-01', y: 7.1 }] }] }] }));
  assert.ok(walk(d.els.outSections).some(x => x.tag === 'li' && x.textContent === 'HbA1c: 2026-01-01, 7.1'));
});


// Row IR5a: Tables / Charts / Both.
const paired = () => result({ mode: 'v4', sections: [
  { id: 'detail', title: 'Detail', kind: 'table', cols: ['Case', 'Day', 'HbA1c'], rows: [['p1', '2024-01-01', 9]] },
  { id: 'detail-chart', title: 'HbA1c by day (chart)', kind: 'series', chart: 'line', pairedWith: 'detail', series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }] }] },
  { id: 'lonely', title: 'Table without a chart', kind: 'table', cols: ['A'], rows: [['1']] },
  { id: 'tl', title: 'Chart without a table', kind: 'timeline', lanes: [{ name: 'a', events: [{ date: '2024-01-01', label: 'x' }] }] },
  { id: 'orphan', title: 'Chart whose table is not here', kind: 'series', chart: 'bar', pairedWith: 'gone', series: [{ name: 'n', points: [{ x: 1, y: 1 }] }] },
  { id: 'n', title: 'Note', kind: 'text', text: 'hello' }] });
const boxes = d => d.els.outSections.children;
const shown = d => boxes(d).map(b => !b.cls.has('outviewhide'));

test('view: the select is in the markup with Both, Tables and Charts; Both is the default and shows everything', async () => {
  assert.match(index, /<select id="outView"[^>]*>\s*<option value="both">Both<\/option><option value="tables">Tables<\/option><option value="charts">Charts<\/option>/);
  const { d, show } = await boot(); show(paired());
  assert.deepStrictEqual(shown(d), [true, true, true, true, true, true]);
});

test('view: Tables hides a chart that has its table here; Charts hides a table that has its chart; single-form sections always stay', async () => {
  const { d, sb, show } = await boot(); show(paired());
  assert.strictEqual(sb.window.applyOutputView('tables'), 'tables');
  assert.deepStrictEqual(shown(d), [true, false, true, true, true, true]);
  assert.strictEqual(sb.window.applyOutputView('charts'), 'charts');
  assert.deepStrictEqual(shown(d), [false, true, true, true, true, true]);
  assert.strictEqual(sb.window.applyOutputView('nonsense'), 'charts', 'a bad value changes nothing');
  assert.strictEqual(sb.window.applyOutputView('both'), 'both'); assert.deepStrictEqual(shown(d), Array(6).fill(true));
});

test('view: the select drives it, the choice stays for the next result, and it is independent of Hide / Show', async () => {
  const { d, show } = await boot(); show(paired());
  d.els.outView.value = 'charts'; for (const f of d.els.outView.listeners.change) f({});
  assert.deepStrictEqual(shown(d), [false, true, true, true, true, true]);
  show(paired()); assert.deepStrictEqual(shown(d), [false, true, true, true, true, true], 'kept for a new result');
  boxes(d)[1].children[0].children[1].click();   // Hide the chart: the view class is untouched
  assert.deepStrictEqual(shown(d), [false, true, true, true, true, true]);
});

test('view: a result with no sections or without charts is not changed by the switch; no storage', async () => {
  const { d, sb, show } = await boot(); show(result()); sb.window.applyOutputView('charts');
  assert.deepStrictEqual(shown(d), [true, true]);
  const block = index.slice(index.indexOf('<!-- BEGIN:output -->'), index.indexOf('<!-- END:output -->'));
  assert.doesNotMatch(block.slice(block.indexOf('applyOutputView')), /localStorage|sessionStorage/);
});

test('U26: notes sit in a closed fold with a count, hidden when there are none', async () => {
  const { d, show } = await boot();
  show(result({ notes: ['One', 'Two', 'Three'] }));
  assert.strictEqual(d.els.outNotesSum.textContent, 'Notes (3)');
  assert.strictEqual(d.els.outNotesFold.cls.has('hidden'), false);
  assert.strictEqual(d.els.outNotesFold.open, false);
  assert.strictEqual(d.els.outNotes.children.length, 3);
  show(result({ notes: [] }));
  assert.strictEqual(d.els.outNotesFold.cls.has('hidden'), true);
  assert.strictEqual(d.els.outNotesSum.textContent, 'Notes (0)');
  show(null);
  assert.strictEqual(d.els.outNotesFold.cls.has('hidden'), true);
  assert.match(index, /<details id="outNotesFold"[^>]*>\s*<summary id="outNotesSum">/);
  assert.doesNotMatch(index.match(/<details id="outNotesFold"[^>]*>/)[0], /\bopen\b/);
});
