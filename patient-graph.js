'use strict';
// Per-patient knowledge graph data (TASKS.md B1). Pure: no network, no storage, no DOM. Built in the browser from the record the Explorer already loaded
// (GET /api/explorer/patient), so it reads no patient data of its own.
//   PatientGraph (page) / require('./patient-graph') (tests): build(record, terminology, { maxCoLinks }) -> { patient, nodes, edges, undated, truncated, notes }
//   terminology = { SYSTEMS, CONDITIONS, MEDICATIONS, LABS, PROCEDURES, RELATIONS } (terminology.js; the page gets it from /terminology-data.js)
//   node  { id, kind, label, key, code, count, undated, first, last, ... }   kind: patient | condition | medication | lab | procedure | encounter
//         one node per concept (matched by code, or by exact text when there is no code); encounters are grouped by type, reason or class.
//         labs also: abnormal, latest { value, unit, date, flag, range }.   (flag and range come from the Explorer record, which judges with lab-ranges.js: row C9.)   conditions and medications also: statuses.
//   edge  { id, a, b, type, basis, ... }
//         basis 'record'      patient -> every node (type 'has')
//         basis 'terminology' a terminology.js relation between two concepts the patient has (type = the relation type; a -> b = from -> to; source, line, note)
//         basis 'co_timing'   type 'during': encounter -> concept dated inside it;  type 'same_day': two concepts of different kinds dated the same day.
//                             n = number of distinct days, dates = the first few of them. Timing only: it does not show that one led to the other.
(function (root) {
  const DOMAINS = [   // record field, node kind, terminology dictionary, code system key
    ['conditions', 'condition', 'CONDITIONS', 'snomed'], ['medications', 'medication', 'MEDICATIONS', 'rxnorm'],
    ['labs', 'lab', 'LABS', 'loinc'], ['procedures', 'procedure', 'PROCEDURES', 'snomed']];
  const KINDS = ['patient', 'condition', 'medication', 'lab', 'procedure', 'encounter'];
  const MAX_CO_LINKS = 1500, MAX_DATES = 5;
  const DAY_RE = /^\d{4}-\d{2}-\d{2}/;
  const day = v => (typeof v === 'string' && DAY_RE.test(v) ? v.slice(0, 10) : null);
  const text = v => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const rows = (rec, k) => (Array.isArray(rec[k]) ? rec[k].filter(r => r && typeof r === 'object') : []);
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // The terminology key of one record row, or null. A code is matched only within its own system; text is matched only when there is no code, and only exactly.
  function matcher(T, dictName, systemKey) {
    const byCode = new Map(), byText = new Map(), system = (T.SYSTEMS || {})[systemKey];
    for (const [key, d] of Object.entries(T[dictName] || {})) {
      byCode.set(String(d.code), key);
      for (const t of [d.display, ...(d.terms || [])]) if (!byText.has(String(t).toLowerCase())) byText.set(String(t).toLowerCase(), key);
    }
    return r => {
      const code = text(r.code);
      if (code) return (!r.system || !system || r.system === system) ? byCode.get(code) || null : null;
      const shown = text(r.display);
      return shown ? byText.get(shown.toLowerCase()) || null : null;
    };
  }

  function touch(node, date) {
    node.count++;
    if (!date) { node.undated++; return; }
    if (!node.first || date < node.first) node.first = date;
    if (!node.last || date > node.last) node.last = date;
  }

  function build(record, terminology, { maxCoLinks = MAX_CO_LINKS } = {}) {
    if (!record || typeof record !== 'object' || !record.patient || !record.patient.id) throw new Error('patient-graph: a loaded patient record is required');
    const T = terminology || {}, p = record.patient, nodes = new Map(), notes = [];
    const root = { id: 'patient', kind: 'patient', label: 'Patient ' + p.id, key: null, code: null, count: 1, undated: 0, first: null, last: null, gender: p.gender || null, ageYears: p.ageYears === undefined ? null : p.ageYears };
    nodes.set(root.id, root);
    const nodeFor = (id, make) => { let n = nodes.get(id); if (!n) { n = Object.assign({ id, key: null, code: null, count: 0, undated: 0, first: null, last: null }, make); nodes.set(id, n); } return n; };
    const dated = [];   // [date, node id] of every dated concept row

    for (const [field, kind, dictName, systemKey] of DOMAINS) {
      const keyOf = matcher(T, dictName, systemKey);
      for (const r of rows(record, field)) {
        const key = keyOf(r), code = text(r.code), shown = text(r.display);
        if (!key && !code && !shown) continue;
        const id = key ? `${kind}:${key}` : code ? `${kind}:code:${r.system ? r.system + '|' : ''}${code}` : `${kind}:text:${shown.toLowerCase()}`;
        const n = nodeFor(id, { kind, key, code, label: (key && T[dictName][key].display) || shown || code });
        const date = day(r.date);
        touch(n, date);
        if (!n.code && code) n.code = code;
        if (kind === 'condition' || kind === 'medication') { n.statuses = n.statuses || []; const s = text(r.status); if (s && !n.statuses.includes(s)) n.statuses.push(s); }
        if (kind === 'lab') {
          if (n.abnormal === undefined) { n.abnormal = 0; n.latest = null; }
          if (r.flag === 'high' || r.flag === 'low' || r.flag === 'abnormal') n.abnormal++;
          const value = r.value !== null && r.value !== undefined ? r.value : text(r.textValue);
          if (value !== null && (!n.latest || (date || '') >= (n.latest.date || ''))) n.latest = { value, unit: r.unit || null, date, flag: r.flag || null, range: r.range || null };
        }
        if (date) dated.push([date, id]);
      }
    }

    const visits = [];   // [start, end, node id]
    for (const e of rows(record, 'encounters')) {
      const label = text(e.type) || text(e.reason) || text(e.class) || 'Encounter', cls = text(e.class);
      const n = nodeFor(`encounter:${(cls || '').toLowerCase()}|${label.toLowerCase()}`, { kind: 'encounter', label, code: cls });
      const start = day(e.start), end = day(e.end);
      touch(n, start);
      if (start) {
        const stop = end && end > start ? end : start;
        if (stop > n.last) n.last = stop;
        visits.push([start, stop, n.id]);
      }
    }

    const edges = [];
    const edge = (a, b, type, basis, extra) => edges.push(Object.assign({ id: `${basis}:${type}:${a}>${b}`, a, b, type, basis }, extra || {}));
    for (const n of nodes.values()) if (n !== root) edge(root.id, n.id, 'has', 'record');

    const have = new Map();   // terminology key -> node id
    for (const n of nodes.values()) if (n.key) have.set(n.key, n.id);
    for (const r of Array.isArray(T.RELATIONS) ? T.RELATIONS : []) {
      const a = have.get(r.from), b = have.get(r.to);
      if (!a || !b) continue;
      const extra = { source: r.source };
      if (r.line !== undefined) extra.line = r.line;
      if (r.note !== undefined) extra.note = r.note;
      edge(a, b, r.type, 'terminology', extra);
    }

    // co-timing: one entry per pair, counting distinct days
    const pairs = new Map();
    const meet = (a, b, type, date) => { const k = `${type}\u0001${a}\u0001${b}`; let x = pairs.get(k); if (!x) pairs.set(k, x = { a, b, type, days: new Set() }); x.days.add(date); };
    const byDay = new Map();
    for (const [date, id] of dated) { let s = byDay.get(date); if (!s) byDay.set(date, s = new Set()); s.add(id); }
    const days = [...byDay.keys()].sort();
    for (const date of days) {
      const ids = [...byDay.get(date)].sort(), order = id => KINDS.indexOf(nodes.get(id).kind);
      ids.sort((x, y) => order(x) - order(y) || cmp(x, y));
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (order(ids[i]) !== order(ids[j])) meet(ids[i], ids[j], 'same_day', date);
    }
    for (const [start, stop, enc] of visits) {
      let lo = 0, hi = days.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (days[m] < start) lo = m + 1; else hi = m; }
      for (let i = lo; i < days.length && days[i] <= stop; i++) for (const id of byDay.get(days[i])) meet(enc, id, 'during', days[i]);
    }
    // when there are too many: encounter links first, then the pairs seen on most days
    const co = [...pairs.values()].sort((x, y) => (x.type === y.type ? 0 : x.type === 'during' ? -1 : 1) || y.days.size - x.days.size || cmp(x.a, y.a) || cmp(x.b, y.b));
    for (const x of co.slice(0, maxCoLinks)) { const d = [...x.days].sort(); edge(x.a, x.b, x.type, 'co_timing', { n: d.length, dates: d.slice(0, MAX_DATES) }); }

    const truncated = Object.assign({}, record.truncated || {});
    if (co.length > maxCoLinks) { truncated.coLinks = true; notes.push(`Showing ${maxCoLinks} of ${co.length} timing links (those on the most days first).`); }
    if (Object.keys(record.truncated || {}).length) notes.push('The record itself was cut at the server limit, so the graph is not complete.');
    const undated = {};
    for (const n of nodes.values()) if (n.undated) undated[n.kind] = (undated[n.kind] || 0) + n.undated;
    if (Object.keys(undated).length) notes.push('Records without a date have no timing links.');

    const list = [...nodes.values()].sort((x, y) => KINDS.indexOf(x.kind) - KINDS.indexOf(y.kind) || y.count - x.count || cmp(x.id, y.id));
    for (const n of list) if (n.statuses) n.statuses.sort();
    return { patient: { id: p.id, caseKey: p.caseKey || null }, nodes: list, edges: edges.sort((x, y) => cmp(x.id, y.id)), undated, truncated, notes };
  }

  const api = { build, KINDS, MAX_CO_LINKS };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.PatientGraph = api;
})(typeof window === 'object' ? window : globalThis);
