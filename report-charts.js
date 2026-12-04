'use strict';
// Report charts (tracker row IR4a). Pure: no database, no network, no clock. Draws a Result `series` section as inline SVG for the exported
// HTML (docs/REPORT-V2.md section 2). No script, no external file, every text escaped, a text alternative with the values.
//   seriesHtml(section) -> text  (a <figure> with the SVG, or null when the section has nothing drawable)
// Limits as in the Output tab: at most 6 series, 2000 points per series. A point without a number y, or with an x that is neither a real
// date nor a number (line chart), is counted, not drawn. A chart states no judgement: no band, target or colour means good or bad.
// Self-test:  node report-charts.js --selftest

const MAX_SERIES = 6, MAX_POINTS = 2000, MAX_BARS = 60, MAX_TEXT = 200;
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
      if (ok) pts.push({ x: p.x, d: line ? dayOf(p.x) : null, y: p.y }); else skipped++;
    }
    return { name: String(s.name ?? ''), pts };
  }).filter(s => s.pts.length);
  return { series, skipped, cutSeries: Math.max(0, raw.length - MAX_SERIES) };
}
const ticks = (lo, hi, n) => Array.from({ length: n + 1 }, (_, i) => lo + (hi - lo) * i / n);

function seriesHtml(sec) {
  if (!sec || sec.kind !== 'series') return null;
  const line = sec.chart !== 'bar', { series, skipped, cutSeries } = clean(sec, line);
  if (!series.length) return null;
  const all = series.flatMap(s => s.pts), ys = all.map(p => p.y);
  let y0 = Math.min(...ys, ...(line ? [] : [0])), y1 = Math.max(...ys, ...(line ? [] : [0])); if (y0 === y1) { y0 -= 1; y1 += 1; }
  const pw = W - L - R, ph = H - T - B, sy = y => T + ph - (y - y0) / (y1 - y0) * ph;
  let body = '', cutBars = 0;
  const axisY = ticks(y0, y1, 4).map(v => `<line x1="${L}" x2="${W - R}" y1="${sy(v).toFixed(1)}" y2="${sy(v).toFixed(1)}" stroke="#ddd"/><text x="${L - 6}" y="${(sy(v) + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#444">${esc(num(v))}</text>`).join('');
  if (line) {
    const ds = all.map(p => p.d); let x0 = Math.min(...ds), x1 = Math.max(...ds); if (x0 === x1) { x0 -= 1; x1 += 1; }
    const sx = d => L + (d - x0) / (x1 - x0) * pw;
    body = series.map((s, i) => {
      const c = COLORS[i], pts = s.pts.slice().sort((a, b) => a.d - b.d);
      return `<polyline fill="none" stroke="${c}" stroke-width="2" points="${pts.map(p => `${sx(p.d).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ')}"/>` + pts.map(p => `<circle cx="${sx(p.d).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="2.5" fill="${c}"/>`).join('');
    }).join('');
    body += [x0, x1].map((d, i) => `<text x="${i ? W - R : L}" y="${H - B + 16}" text-anchor="${i ? 'end' : 'start'}" font-size="11" fill="#444">${esc(Number.isInteger(d) && series[0].pts.some(p => typeof p.x === 'string') ? dayText(d) : num(d))}</text>`).join('');
  } else {
    const cats = []; for (const p of all) if (!cats.includes(String(p.x))) cats.push(String(p.x));
    const shown = cats.slice(0, MAX_BARS); cutBars = cats.length - shown.length;
    const gw = pw / shown.length, bw = Math.max(1, gw * 0.8 / series.length);
    body = series.map((s, i) => s.pts.filter(p => shown.includes(String(p.x))).map(p => {
      const k = shown.indexOf(String(p.x)), x = L + k * gw + gw * 0.1 + i * bw, top = sy(Math.max(p.y, 0)), base = sy(0);
      return `<rect x="${x.toFixed(1)}" y="${Math.min(top, base).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.abs(base - top).toFixed(1)}" fill="${COLORS[i]}"/>`;
    }).join('')).join('');
    const step = Math.max(1, Math.ceil(shown.length / 12));
    body += shown.map((c, k) => (k % step ? '' : `<text x="${(L + k * gw + gw / 2).toFixed(1)}" y="${H - B + 16}" text-anchor="middle" font-size="11" fill="#444">${esc(c)}</text>`)).join('');
  }
  const unit = sec.unit ? ` (${sec.unit})` : '';
  const label = `${line ? 'Line' : 'Bar'} chart: ${sec.title}${unit}. ${series.length} series, ${all.length} point(s).`;
  const axes = `<text x="${(L + pw / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="12" fill="#222">${esc(sec.xLabel || '')}</text>`
    + `<text transform="translate(12 ${(T + ph / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" font-size="12" fill="#222">${esc(sec.yLabel || sec.unit || '')}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>${axisY}<line x1="${L}" x2="${L}" y1="${T}" y2="${T + ph}" stroke="#888"/><line x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}" stroke="#888"/>${body}${axes}</svg>`;
  const legend = series.length > 1 || series[0].name ? `<p class="note">${series.map((s, i) => `<span style="color:${COLORS[i]}">&#9632;</span> ${esc(s.name)}`).join(' &nbsp; ')}</p>` : '';
  const vals = all.length <= MAX_TEXT ? series.flatMap(s => s.pts.map(p => `${s.name ? s.name + ': ' : ''}${p.x} = ${num(p.y)}`)) : null;
  const text = `<details><summary>Values as text</summary>${vals ? `<ul>${vals.map(v => `<li>${esc(v)}</li>`).join('')}</ul>` : `<p class="note">${esc(all.length)} values: too many to list here; they are in the JSON export.</p>`}</details>`;
  const notes = [skipped ? `${skipped} point(s) without a usable value or date were not drawn.` : '', cutSeries ? `Only the first ${MAX_SERIES} series are drawn.` : '', cutBars > 0 ? `Only the first ${MAX_BARS} bars are drawn.` : '',
    line ? '' : 'Bars count records; they have no time order and show no trend.', sec.pairedWith ? 'The same numbers are in the table of this section\'s pair.' : ''].filter(Boolean);
  return `<figure>${svg}${legend}${notes.length ? `<p class="note">${notes.map(esc).join(' ')}</p>` : ''}${text}</figure>`;
}

module.exports = { seriesHtml, MAX_SERIES, MAX_POINTS };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('node:assert');
  const h = seriesHtml({ id: 'c', title: 'HbA1c <b>', kind: 'series', chart: 'line', unit: '%', series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 9 }, { x: '2024-06-01', y: 8 }, { x: 'bad', y: 7 }] }] });
  assert.ok(h.includes('<svg') && h.includes('<polyline') && !h.includes('<script') && !h.includes('<b>') && h.includes('&lt;b&gt;'));
  assert.ok(h.includes('1 point(s) without')); assert.strictEqual(seriesHtml({ kind: 'series', series: [] }), null);
  assert.ok(seriesHtml({ id: 'b', title: 'B', kind: 'series', chart: 'bar', series: [{ name: 'n', points: [{ x: '7', y: 2 }, { x: '8', y: 3 }] }] }).includes('<rect'));
  console.log('report-charts self-test: all checks passed');
}
