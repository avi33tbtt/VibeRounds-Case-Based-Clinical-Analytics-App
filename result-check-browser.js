'use strict';
// Browser Result check (S34.20c2 / BL2c2). The same pure code as validateResult in case-analytics.js (which is server-only: it needs the database layer).
//   LLMResultCheck (page) / require('./result-check-browser') (tests): { validateResult }  ->  { ok, errors }
//   Registers itself as the validator of the browser payload builder (llm-payload-browser.js) when that is loaded, so insights, next-steps and explorer payloads work.
// case-analytics.js keeps its own copy until S34.25 (the engine still uses it); test/result-check-browser.test.js runs the server validateResult cases against this file.
(function (root) {
  const MODES = ['v1', 'v2', 'v3', 'v4', 'v5'];
  const SECTION_KINDS = ['table', 'series', 'timeline', 'text', 'graph'];
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isText = (v, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
  // a real calendar day: an impossible date such as 2020-13-45 is a validation error here (the server copy throws a RangeError on it)
  const sameDay = d => { const t = new Date(d + 'T00:00:00Z'); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; };
  const isCount = v => Number.isInteger(v) && v >= 0;
  // D04: how a section was derived. Plain text and counts only; no patient values.
  const okExplain = x => isObj(x) && isText(x.rule, 600) && (x.used === undefined || (Number.isInteger(x.used) && x.used >= 0))
    && (x.excluded === undefined || (Array.isArray(x.excluded) && x.excluded.length <= 20 && x.excluded.every(e => isObj(e) && Number.isInteger(e.count) && e.count >= 0 && isText(e.reason, 200))))
    && (x.searched === undefined || (isObj(x.searched) && ['types', 'codes'].every(k => x.searched[k] === undefined || (Array.isArray(x.searched[k]) && x.searched[k].length <= 50 && x.searched[k].every(v => isText(v, 100)))) && ['from', 'to'].every(k => x.searched[k] === undefined || x.searched[k] === null || isText(x.searched[k], 20))));
  function validateResult(r) {
    const errors = [], bad = m => errors.push(m);
    if (!isObj(r)) return { ok: false, errors: ['result must be an object.'] };
    if (!isText(r.provider, 64)) bad('provider is required');
    if (!isText(r.runId, 100)) bad('runId is required');
    if (!MODES.includes(r.mode)) bad(`mode must be one of ${MODES.join(', ')}`);
    if (!isObj(r.scope) || !Array.isArray(r.scope.cases) || r.scope.cases.length === 0 || r.scope.cases.some(c => !isText(c, 64))) bad('scope.cases must be a non-empty list of case ids');
    else if (r.scope.asOf !== undefined && r.scope.asOf !== null && !(typeof r.scope.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.scope.asOf) && sameDay(r.scope.asOf))) bad('scope.asOf must be a real YYYY-MM-DD date or null');
    if (!Array.isArray(r.sections)) bad('sections must be a list');
    else {
      const seen = new Set();
      // row IR6b1 (docs/REPORT-V2.md section 6): a reference names one source record; a row, point or event may carry one or a short list
      const okRef = e => isObj(e) && isText(e.resource, 64) && isText(String(e.id ?? ''), 64);
      const okRefs = l => Array.isArray(l) && l.length <= 50 && l.every(okRef);
      const okOne = e => e === undefined || okRef(e) || okRefs(e);
      r.sections.forEach((s, i) => {
        if (!isObj(s)) return bad(`sections[${i}] must be an object`);
        if (!isText(s.id, 64)) bad(`sections[${i}].id is required`); else if (seen.has(s.id)) bad(`sections[${i}].id repeats "${s.id}"`); else seen.add(s.id);
        if (!isText(s.title, 200)) bad(`sections[${i}].title is required`);
        if (!SECTION_KINDS.includes(s.kind)) bad(`sections[${i}].kind must be one of ${SECTION_KINDS.join(', ')}`);
        if (s.kind === 'table') {
          if (!Array.isArray(s.cols) || s.cols.length === 0 || s.cols.some(c => !isText(c, 100))) bad(`sections[${i}].cols must be a non-empty list of names`);
          else if (!Array.isArray(s.rows) || s.rows.some(row => !Array.isArray(row) || row.length !== s.cols.length)) bad(`sections[${i}].rows must be lists as long as cols`);
        }
        if (s.kind === 'table' && s.drill !== undefined && !(Array.isArray(s.drill) && Array.isArray(s.rows) && s.drill.length === s.rows.length && s.drill.every(okRefs))) bad(`sections[${i}].drill must be one list of { resource, id } per row (at most 50 each)`);
        if (s.kind === 'table' && s.enriched !== undefined && !(Array.isArray(s.enriched) && Array.isArray(s.rows) && s.enriched.length === s.rows.length && s.enriched.every(okRefs) && (s.drill === undefined || s.enriched.every((l, k) => !l.length || !(s.drill[k] || []).length)))) bad(`sections[${i}].enriched must be one list of { resource, id } per row (at most 50 each), and never on a row that also has drill`);
        if (s.kind === 'table' && s.explain !== undefined && !okExplain(s.explain)) bad(`sections[${i}].explain must be { rule, used?, excluded?: [{ count, reason }], searched?: { types?, codes?, from?, to? } }`);
        if (s.kind === 'text' && typeof s.text !== 'string') bad(`sections[${i}].text must be text`);
        if (s.kind === 'series') {   // row IR3a (docs/REPORT-V2.md section 2); every field is optional, but a given one must have the right shape
          if (s.chart !== undefined && s.chart !== 'line' && s.chart !== 'bar') bad(`sections[${i}].chart must be line or bar`);
          if (s.unit !== undefined && !isText(s.unit, 20)) bad(`sections[${i}].unit must be short text`);
          if (s.band !== undefined && !(isObj(s.band) && (s.band.low === undefined || s.band.low === null || Number.isFinite(s.band.low)) && (s.band.high === undefined || s.band.high === null || Number.isFinite(s.band.high)) && (s.band.low != null || s.band.high != null) && (s.band.label === undefined || isText(String(s.band.label), 120)))) bad(`sections[${i}].band must be { low?, high?, label? } with a number on at least one side`);   // C8
          if (s.series !== undefined) {
            const okPt = p => isObj(p) && Number.isFinite(p.y) && (typeof p.x === 'string' || Number.isFinite(p.x)) && okOne(p.ref);
            if (!Array.isArray(s.series) || s.series.some(x => !isObj(x) || !isText(String(x.name ?? ''), 100) || !Array.isArray(x.points) || !x.points.every(okPt))) bad(`sections[${i}].series must be lists of named points { x, y } with a number y`);
          }
          if (s.pairedWith !== undefined && !(isText(s.pairedWith, 64) && r.sections.some(t => isObj(t) && t.kind === 'table' && t.id === s.pairedWith))) bad(`sections[${i}].pairedWith must be the id of a table section of this result`);
        }
        if (s.kind === 'timeline') {   // row IR3d1 (docs/REPORT-V2.md section 2): lanes of named events with a real YYYY-MM-DD date
          const realDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && sameDay(d);
          if (s.asOf !== undefined && s.asOf !== null && !realDay(s.asOf)) bad(`sections[${i}].asOf must be a real YYYY-MM-DD date`);
          if (s.lanes !== undefined && (!Array.isArray(s.lanes) || s.lanes.some(l => !isObj(l) || !isText(String(l.name ?? ''), 100) || !Array.isArray(l.events) || l.events.some(e => !isObj(e) || !realDay(e.date) || !isText(String(e.label ?? ''), 200) || !okOne(e.ref)))))
            bad(`sections[${i}].lanes must be named lanes of events { date, label } with a real YYYY-MM-DD date`);
          if (s.pairedWith !== undefined && !(isText(s.pairedWith, 64) && r.sections.some(t => isObj(t) && t.kind === 'table' && t.id === s.pairedWith))) bad(`sections[${i}].pairedWith must be the id of a table section of this result`);
        }
      });
    }
    if (!Array.isArray(r.notes) || r.notes.some(n => typeof n !== 'string')) bad('notes must be a list of text');
    if (!Array.isArray(r.evidence) || r.evidence.some(e => !isObj(e) || !isText(e.resource, 64) || !isText(String(e.id ?? ''), 64))) bad('evidence must be a list of { resource, id }');
    const g = r.egress;
    if (!isObj(g) || typeof g.sent !== 'boolean' || !Array.isArray(g.categories) || g.categories.some(c => typeof c !== 'string') || !isCount(g.bytes)) bad('egress must be { sent, categories, bytes, payloadHash }');
    else {
      if (g.payloadHash !== null && g.payloadHash !== undefined && !(typeof g.payloadHash === 'string' && /^[0-9a-f]{64}$/.test(g.payloadHash))) bad('egress.payloadHash must be a SHA-256 hex or null');
      if (g.sent && (g.bytes === 0 || g.categories.length === 0)) bad('egress says data was sent but lists no bytes or categories');
      if (!g.sent && (g.bytes !== 0 || g.categories.length !== 0)) bad('egress says nothing was sent but lists bytes or categories');
    }
    return { ok: errors.length === 0, errors };
  }
  const api = { validateResult };
  const P = typeof module === 'object' && module.exports ? require('./llm-payload-browser') : root.LLMPayload;
  if (P && typeof P.configure === 'function') P.configure({ validateResult });
  if (typeof module === 'object' && module.exports) module.exports = api; else root.LLMResultCheck = api;
})(typeof window === 'object' ? window : globalThis);
