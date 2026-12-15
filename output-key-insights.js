'use strict';
// Key insights (plain words) for the Output tab. Rule-based: no AI, nothing is sent anywhere. Reads a Result and returns short sentences.
//   KeyInsights.summarize(result, { max }) -> { headline, points: [string], more: number }
(function (root) {
  const num = v => (typeof v === 'number' && isFinite(v)) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)) ? Number(v) : null);
  const fmt = n => Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
  const clip = (t, n) => { t = String(t == null ? '' : t).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '\u2026' : t; };
  function table(s) {
    const rows = Array.isArray(s.rows) ? s.rows : [], cols = Array.isArray(s.cols) ? s.cols : [];
    if (!rows.length) return `${s.title}: nothing found.`;
    let best = null;   // the numeric column whose values are all numbers, and its largest row
    for (let c = 0; c < cols.length; c++) {
      const vals = rows.map(r => num(Array.isArray(r) ? r[c] : null));
      if (vals.every(v => v !== null) && rows.length > 1 && /count|n\b|number|total|records|patients|cases|value|mean|median|%|rate/i.test(String(cols[c]))) {
        let i = 0; vals.forEach((v, k) => { if (v > vals[i]) i = k; });
        best = { c, i, v: vals[i] }; break;
      }
    }
    let t = `${s.title}: ${rows.length} row${rows.length === 1 ? '' : 's'}.`;
    if (best) { const lab = rows[best.i].find((x, k) => k !== best.c && num(x) === null); t += ` Highest ${clip(cols[best.c], 30)}: ${lab !== undefined ? clip(lab, 40) + ' ' : ''}(${fmt(best.v)}).`; }
    return t;
  }
  function series(s) {
    const ys = []; for (const l of Array.isArray(s.series) ? s.series : []) for (const p of Array.isArray(l.points) ? l.points : []) { const y = num(Array.isArray(p) ? p[1] : p && (p.y !== undefined ? p.y : p.value)); if (y !== null) ys.push(y); }
    if (!ys.length) return null;
    const lo = Math.min(...ys), hi = Math.max(...ys), u = s.unit ? ' ' + s.unit : '';
    return `${clip(s.title.replace(/\s*\(chart\)\s*$/i, ''), 70)}: ${ys.length} value${ys.length === 1 ? '' : 's'}, from ${fmt(lo)}${u} to ${fmt(hi)}${u}.`;
  }
  function summarize(result, opts) {
    const max = opts && opts.max > 0 ? opts.max : 8, secs = result && Array.isArray(result.sections) ? result.sections : [];
    if (!secs.length) return { headline: '', points: [], more: 0 };
    const cases = result.scope && Array.isArray(result.scope.cases) ? result.scope.cases.length : 0;
    const headline = `This output covers ${cases} case${cases === 1 ? '' : 's'} and has ${secs.length} section${secs.length === 1 ? '' : 's'}. Here is what stands out.`;
    const all = [];
    for (const s of secs) {
      let t = null;
      if (s.kind === 'table') t = table(s);
      else if (s.kind === 'series') t = series(s);
      else if (s.kind === 'timeline') t = `${clip(s.title.replace(/\s*\(timeline\)\s*$/i, ''), 70)}: ${Array.isArray(s.lanes) ? s.lanes.length : 0} line${Array.isArray(s.lanes) && s.lanes.length === 1 ? '' : 's'} of events over time.`;
      else if (s.kind === 'text' && s.text) t = `${clip(s.title, 50)}: ${clip(String(s.text).split(/(?<=[.!?])\s/)[0], 160)}`;
      if (t) all.push(t);
    }
    return { headline, points: all.slice(0, max), more: Math.max(0, all.length - max) };
  }
  const api = { summarize };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.KeyInsights = api;
})(typeof window === 'object' ? window : globalThis);
