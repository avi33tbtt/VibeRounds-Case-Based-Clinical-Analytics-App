'use strict';
// Report charts (tracker row IR4a). Pure: no database, no network, no clock. Draws a Result `series` section as inline SVG for the exported
// HTML (docs/REPORT-V2.md section 2). No script, no external file, every text escaped, a text alternative with the values.
//   seriesHtml(section)   -> text  (a <figure> with the SVG, or null when the section has nothing drawable)
//   timelineHtml(section) -> text  (row IR4b: lanes of dated events as inline SVG; at most 8 lanes and 500 events; null when nothing is drawable)
// C8: a line chart may carry `band` { low, high, label }: the normal range drawn as a shaded, dashed-edged band (one side may be missing). The band is data given by the
// producer (a reviewer range or a labelled demo default); the chart itself still judges nothing and colours no point.
// Limits as in the Output tab: at most 6 series, 2000 points per series. A point without a number y, or with an x that is neither a real
// date nor a number (line chart), is counted, not drawn. A chart states no judgement: no band, target or colour means good or bad.
// Self-test:  node report-charts.js --selftest

const MAX_SERIES = 6, MAX_POINTS = 2000, MAX_BARS = 60, MAX_TEXT = 200, MAX_LANES = 8, MAX_EVENTS = 500;
const COLORS = ['#1f77b4', '#d95f02', '#1b9e77', '#7570b3', '#a6761d', '#666666'];
const W = 640, H = 300, L = 56, R = 16, T = 16, B = 48;
const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const num = v => (Number.isFinite(v) ? String(Number(v.toFixed(2))) : '');
const DAY = 86400000;
const dayOf = x => {                                     // a real YYYY-MM-DD date gives its day number; a finite number stays; anything else is null
  if (typeof x === 'number') return Number.isFinite(x) ? x : null;
  if (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)) { const t = Date.parse(x + 'T00:00:00Z'); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === x ? t / DAY : null; }
  return null;
};
const dayText = d => new Date(d * DAY).toISOString().slice(0, 10);

function clean(sec, line) {
  const raw = Array.isArray(sec.series) ? sec.series.filter(s => s && Array.isArray(s.points)) : [];
  let skipped = 0;
  const series = raw.slice(0, MAX_SERIES).map(s => {
    const pts = [];
    for (const p of s.points.slice(0, MAX_POINTS)) {
      const ok = p && Number.isFinite(p.y) && (line ? dayOf(p.x) !== null : p.x !== undefined && p.x !== null);
      if (ok) pts.push({ x: p.x, d: line ? dayOf(p.x) : null, y: p.y, marks: p.marks }); else skipped++;
    }
    return { name: String(s.name ?? ''), pts };
  }).filter(s => s.pts.length);
  return { series, skipped, cutSeries: Math.max(0, raw.length - MAX_SERIES) };
}
// D12b: source markers. `marks` (appendix row numbers) is put on a point or event by report.js only; nothing here makes or guesses a number.
const MARKS_SHOWN = 3, MAX_MARKED = 40;   // D12d: with more marked marks than this, numbers beside them would overlap, so none is drawn on the chart
const tooDense = items => items.filter(x => numsOf(x.marks).length).length > MAX_MARKED;
const denseNote = listed => `More than ${MAX_MARKED} marked points: source numbers are not drawn on the chart; they are ${listed ? 'in the text list below' : 'in the JSON export'}.`;
const numsOf = m => (Array.isArray(m) ? m.filter(n => Number.isInteger(n) && n > 0) : []);
const link = n => `<a href="#src-${n}">[${n}]</a>`;
const markHtml = m => { const n = numsOf(m); return n.length ? ` <sup>${n.map(link).join('')}</sup>` : ''; };
const svgMark = (m, x, y) => {   // beside a drawn mark: the first few numbers; the rest are counted here and all listed in the text alternative
  const n = numsOf(m); if (!n.length) return '';
  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="middle" font-size="9" fill="#222">${n.slice(0, MARKS_SHOWN).map(k => `<a href="#src-${k}">[${k}]</a>`).join('')}${n.length > MARKS_SHOWN ? `+${n.length - MARKS_SHOWN}` : ''}</text>`;
};
const ticks = (lo, hi, n) => Array.from({ length: n + 1 }, (_, i) => lo + (hi - lo) * i / n);

// C8: the normal band. Only finite numbers count; a band with neither side is ignored. Drawn first (behind the lines), clipped to the plot area, edges dashed so it also reads in print.
const bandOf = b => {
  if (!b || typeof b !== 'object') return null;
  const low = Number.isFinite(b.low) ? b.low : null, high = Number.isFinite(b.high) ? b.high : null;
  return low === null && high === null ? null : { low, high, label: typeof b.label === 'string' ? b.label.slice(0, 120) : '' };
};
const bandSvg = (b, sy, x0, x1, top, bottom) => {
  if (!b) return '';
  const yTop = b.high === null ? top : Math.max(top, Math.min(bottom, sy(b.high))), yBot = b.low === null ? bottom : Math.max(top, Math.min(bottom, sy(b.low)));
  if (yBot <= yTop) return '';
  const edge = y => `<line x1="${x0}" x2="${x1}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#2a7f62" stroke-width="1" stroke-dasharray="5 3"/>`;
  return `<rect x="${x0}" y="${yTop.toFixed(1)}" width="${x1 - x0}" height="${(yBot - yTop).toFixed(1)}" fill="#2a7f62" fill-opacity="0.12"><title>${esc(bandText(b))}</title></rect>${b.high !== null ? edge(yTop) : ''}${b.low !== null ? edge(yBot) : ''}`;
};
const bandText = (b, unit) => `Shaded band: ${b.low !== null && b.high !== null ? `${num(b.low)} to ${num(b.high)}` : b.low !== null ? `${num(b.low)} and above` : `up to ${num(b.high)}`}${unit ? ' ' + unit : ''}${b.label ? ` (${b.label})` : ''}.`;

function seriesHtml(sec) {
  if (!sec || sec.kind !== 'series') return null;
  const line = sec.chart !== 'bar', { series, skipped, cutSeries } = clean(sec, line);
  if (!series.length) return null;
  const all = series.flatMap(s => s.pts), ys = all.map(p => p.y);
  const bd = line ? bandOf(sec.band) : null;
  let y0 = Math.min(...ys, ...(line ? [] : [0]), ...(bd && bd.low !== null ? [bd.low] : [])), y1 = Math.max(...ys, ...(line ? [] : [0]), ...(bd && bd.high !== null ? [bd.high] : [])); if (y0 === y1) { y0 -= 1; y1 += 1; }
  const pw = W - L - R, ph = H - T - B, sy = y => T + ph - (y - y0) / (y1 - y0) * ph;
  let body = '', cutBars = 0;
  const dense = tooDense(all), mark = (m, x, y) => (dense ? '' : svgMark(m, x, y));
  const axisY = ticks(y0, y1, 4).map(v => `<line x1="${L}" x2="${W - R}" y1="${sy(v).toFixed(1)}" y2="${sy(v).toFixed(1)}" stroke="#ddd"/><text x="${L - 6}" y="${(sy(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#444">${esc(num(v))}</text>`).join('');
  if (line) {
    const ds = all.map(p => p.d); let x0 = Math.min(...ds), x1 = Math.max(...ds); if (x0 === x1) { x0 -= 1; x1 += 1; }
    const sx = d => L + (d - x0) / (x1 - x0) * pw;
    body = series.map((s, i) => {
      const c = COLORS[i], pts = s.pts.slice().sort((a, b) => a.d - b.d);
      return `<polyline fill="none" stroke="${c}" stroke-width="2" points="${pts.map(p => `${sx(p.d).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ')}"/>` + pts.map(p => `<circle cx="${sx(p.d).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="2.5" fill="${c}"/>${mark(p.marks, sx(p.d), sy(p.y) - 6)}`).join('');
    }).join('');
    body += [x0, x1].map((d, i) => `<text x="${i ? W - R : L}" y="${H - B + 16}" text-anchor="${i ? 'end' : 'start'}" font-size="11" fill="#444">${esc(Number.isInteger(d) && series[0].pts.some(p => typeof p.x === 'string') ? dayText(d) : num(d))}</text>`).join('');
  } else {
    const cats = []; for (const p of all) if (!cats.includes(String(p.x))) cats.push(String(p.x));
    const shown = cats.slice(0, MAX_BARS); cutBars = cats.length - shown.length;
    const gw = pw / shown.length, bw = Math.max(1, gw * 0.8 / series.length);
    body = series.map((s, i) => s.pts.filter(p => shown.includes(String(p.x))).map(p => {
      const k = shown.indexOf(String(p.x)), x = L + k * gw + gw * 0.1 + i * bw, top = sy(Math.max(p.y, 0)), base = sy(0);
      return `<rect x="${x.toFixed(1)}" y="${Math.min(top, base).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.abs(base - top).toFixed(1)}" fill="${COLORS[i]}"/>${mark(p.marks, x + bw / 2, Math.min(top, base) - 3)}`;
    }).join('')).join('');
    const step = Math.max(1, Math.ceil(shown.length / 12));
    body += shown.map((c, k) => (k % step ? '' : `<text x="${(L + k * gw + gw / 2).toFixed(1)}" y="${H - B + 16}" text-anchor="middle" font-size="11" fill="#444">${esc(c)}</text>`)).join('');
  }
  const unit = sec.unit ? ` (${sec.unit})` : '';
  const label = `${line ? 'Line' : 'Bar'} chart: ${sec.title}${unit}. ${series.length} series, ${all.length} point(s).`;
  const axes = `<text x="${(L + pw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="12" fill="#222">${esc(sec.xLabel || '')}</text>`
    + `<text transform="translate(12 ${(T + ph / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" font-size="12" fill="#222">${esc(sec.yLabel || sec.unit || '')}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>${bandSvg(bd, sy, L, W - R, T, T + ph)}${axisY}<line x1="${L}" x2="${L}" y1="${T}" y2="${T + ph}" stroke="#888"/><line x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}" stroke="#888"/>${body}${axes}</svg>`;
  const legend = series.length > 1 || series[0].name ? `<p class="note">${series.map((s, i) => `<span style="color:${COLORS[i]}">&#9632;</span> ${esc(s.name)}`).join(' &nbsp; ')}</p>` : '';
  const vals = all.length <= MAX_TEXT ? series.flatMap(s => s.pts.map(p => esc(`${s.name ? s.name + ': ' : ''}${p.x} = ${num(p.y)}`) + markHtml(p.marks))) : null;
  const text = `<details><summary>Values as text</summary>${vals ? `<ul>${vals.map(v => `<li>${v}</li>`).join('')}</ul>` : `<p class="note">${esc(all.length)} values: too many to list here; they are in the JSON export.</p>`}</details>`;
  const notes = [skipped ? `${skipped} point(s) without a usable value or date were not drawn.` : '', cutSeries ? `Only the first ${MAX_SERIES} series are drawn.` : '', cutBars > 0 ? `Only the first ${MAX_BARS} bars are drawn.` : '',
    bd ? bandText(bd, sec.unit) : '', line ? '' : 'Bars count records; they have no time order and show no trend.', dense ? denseNote(!!vals) : '', sec.pairedWith ? 'The same numbers are in the table of this section\'s pair.' : ''].filter(Boolean);
  return `<figure>${svg}${legend}${notes.length ? `<p class="note">${notes.map(esc).join(' ')}</p>` : ''}${text}</figure>`;
}

// Row IR4b. Lanes of { name, events:[{ date, label }] }: one row per lane, one mark per event on a shared date axis. Events without a real date
// are counted, not drawn. Marks carry no colour meaning; a timeline states no judgement (no early, late or overdue).
function timelineHtml(sec) {
  if (!sec || sec.kind !== 'timeline') return null;
  const raw = Array.isArray(sec.lanes) ? sec.lanes.filter(l => l && Array.isArray(l.events)) : [];
  let skipped = 0, left = MAX_EVENTS, cutEvents = 0;
  const lanes = raw.slice(0, MAX_LANES).map(l => {
    const ev = [];
    for (const e of l.events) {
      const d = e ? dayOf(e.date) : null;
      if (d === null || typeof e.date !== 'string') { skipped++; continue; }
      if (left <= 0) { cutEvents++; continue; }
      left--; ev.push({ d, date: e.date, label: String(e.label ?? ''), marks: e.marks });
    }
    return { name: String(l.name ?? ''), ev };
  }).filter(l => l.ev.length);
  if (!lanes.length) return null;
  const all = lanes.flatMap(l => l.ev), asOf = typeof sec.asOf === 'string' ? dayOf(sec.asOf) : null, ds = all.map(e => e.d).concat(asOf === null ? [] : [asOf]);   // the as-of date is always on the axis
  let x0 = Math.min(...ds), x1 = Math.max(...ds); if (x0 === x1) { x0 -= 1; x1 += 1; }
  const LL = 130, rowH = 30, w = W, h = T + lanes.length * rowH + 40, pw = w - LL - R, sx = d => LL + (d - x0) / (x1 - x0) * pw;
  const dense = tooDense(all);
  const rows = lanes.map((l, i) => {
    const y = T + i * rowH + rowH / 2;
    return `<line x1="${LL}" x2="${w - R}" y1="${y}" y2="${y}" stroke="#ddd"/><text x="${LL - 6}" y="${y + 4}" text-anchor="end" font-size="11" fill="#222">${esc(l.name.slice(0, 22))}</text>`
      + l.ev.map(e => `<circle cx="${sx(e.d).toFixed(1)}" cy="${y}" r="4" fill="#1f77b4"><title>${esc(`${l.name}: ${e.label}, ${e.date}`)}</title></circle>${dense ? '' : svgMark(e.marks, sx(e.d), y - 7)}`).join('');
  }).join('');
  const base = T + lanes.length * rowH;
  const mark = asOf !== null ? `<line x1="${sx(asOf).toFixed(1)}" x2="${sx(asOf).toFixed(1)}" y1="${T}" y2="${base}" stroke="#888" stroke-dasharray="4 3"/><text x="${sx(asOf).toFixed(1)}" y="${base + 28}" text-anchor="middle" font-size="11" fill="#444">as of ${esc(sec.asOf)}</text>` : '';
  const label = `Timeline: ${sec.title}. ${lanes.length} lane(s), ${all.length} event(s).`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>${rows}<line x1="${LL}" x2="${w - R}" y1="${base}" y2="${base}" stroke="#888"/>`
    + [x0, x1].map((d, i) => `<text x="${i ? w - R : LL}" y="${base + 14}" text-anchor="${i ? 'end' : 'start'}" font-size="11" fill="#444">${esc(dayText(d))}</text>`).join('') + `${mark}</svg>`;
  const vals = all.length <= MAX_TEXT ? lanes.flatMap(l => l.ev.map(e => esc(`${l.name}: ${e.label}, ${e.date}`) + markHtml(e.marks))) : null;
  const text = `<details><summary>Events as text</summary>${vals ? `<ul>${vals.map(v => `<li>${v}</li>`).join('')}</ul>` : `<p class="note">${esc(all.length)} events: too many to list here; they are in the JSON export.</p>`}</details>`;
  const notes = [skipped ? `${skipped} event(s) without a real date were not drawn.` : '', raw.length > MAX_LANES ? `Only the first ${MAX_LANES} lanes are drawn.` : '', cutEvents ? `Only the first ${MAX_EVENTS} events are drawn.` : '', dense ? denseNote(all.length <= MAX_TEXT) : '',
    sec.pairedWith ? 'The same dates are in the table of this section\'s pair.' : ''].filter(Boolean);
  return `<figure>${svg}${notes.length ? `<p class="note">${notes.map(esc).join(' ')}</p>` : ''}${text}</figure>`;
}

module.exports = { seriesHtml, timelineHtml, markHtml, MAX_SERIES, MAX_POINTS, MAX_LANES, MAX_EVENTS };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('node:assert');
  const h = seriesHtml({ id: 'c', title: 'HbA1c <b>', kind: 'series', chart: 'line', unit: '%', series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }, { x: '2024-06-01', y: 8 }, { x: 'bad', y: 7 }] }] });
  assert.ok(h.includes('<svg') && h.includes('<polyline') && !h.includes('<script') && !h.includes('<b>') && h.includes('&lt;b&gt;'));
  assert.ok(h.includes('1 point(s) without')); assert.strictEqual(seriesHtml({ kind: 'series', series: [] }), null);
  assert.ok(timelineHtml({ kind: 'timeline', title: 'T', lanes: [{ name: 'a', events: [{ date: '2024-01-01', label: 'x' }, { date: '2024-02-30', label: 'y' }] }] }).includes('1 event(s) without'));
  const bh = seriesHtml({ id: 'c', title: 'T', kind: 'series', chart: 'line', unit: '%', band: { low: 4, high: 5.6, label: 'demo default <x>' }, series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }, { x: '2024-06-01', y: 8 }] }] });
  assert.ok(bh.includes('stroke-dasharray="5 3"') && bh.includes('Shaded band: 4 to 5.6 %') && bh.includes('demo default &lt;x&gt;') && !bh.includes('<x>'));
  assert.ok(!seriesHtml({ id: 'c', title: 'T', kind: 'series', chart: 'bar', band: { low: 1, high: 2 }, series: [{ name: 'n', points: [{ x: '7', y: 2 }] }] }).includes('Shaded band'), 'no band on a bar chart');
  assert.ok(!seriesHtml({ id: 'c', title: 'T', kind: 'series', chart: 'line', band: { low: 'x' }, series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }] }] }).includes('Shaded band'));
  assert.ok(seriesHtml({ id: 'b', title: 'B', kind: 'series', chart: 'bar', series: [{ name: 'n', points: [{ x: '7', y: 2 }, { x: '8', y: 3 }] }] }).includes('<rect'));
  console.log('report-charts self-test: all checks passed');
}
