'use strict';
// Case analytics engine. Part 1 (tracker row D1a): the contracts and mode rules, pure. Part 2 (row D1b): the runner at the bottom (read-only database).
//   - MODES / FN / modesOf / hasMode: the five user-facing modes and the internal function each one runs (same map as the cohort app).
//   - parseMode: a missing mode means V2; an unknown or not-yet-offered mode is refused (the route answers 400 with `error`).
//   - validateProvider: the Provider contract (plan section 7). Templates, the LLM and the future library all fit it.
//   - validateAnalytic: the shape of one catalog analytic (plan section 5.1): an id, a title and the v1 / v3 / v4 functions it has.
//   - validateResult: the Result shape every provider returns. Output, report and compare views render only this.
// V3 and V5 (enriched codes) are offered only by an analytic that declares `enrich: [domains]` (row G3a2); the engine then joins the separate lookup of
// case-enrich.js (CTEs `enr_<d>`, `<d>_e`) and the analytic reads it itself. Source codes always win. Other analytics refuse V3/V5 (MODE_NOT_OFFERED).
// Part 3 (row D1c1): result cache. Part 4 (row D1c2): the catalog and run routes. Later: D1c3 adds the first analytic.
// Self-test:  node case-analytics.js --selftest

const MODES = ['v1', 'v2', 'v3', 'v4', 'v5'];
const FN = { v1: 'v1', v2: 'v3', v3: 'v3', v4: 'v4', v5: 'v4' };   // internal function per mode: V2 runs `v3`, V5 runs `v4` (enrichment joined in)
const ENRICHED = new Set(['v3', 'v5']);
const NOT_READY = new Set(['v3', 'v5']);                            // modes not offered in general: parseMode refuses them unless the engine asks (allowEnriched); per analytic see hasMode
const DEFAULT_MODE = 'v2';
const PROVIDER_KINDS = ['template', 'llm', 'library'];
const EGRESS_LEVELS = ['none', 'query-only', 'case-data', 'declared'];
const SECTION_KINDS = ['table', 'series', 'timeline', 'text', 'graph'];
const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isCount = v => Number.isInteger(v) && v >= 0;

// Does this analytic offer this mode? Its function for the mode must exist, and `only` (optional) can narrow the list further.
// V3 and V5 also need `enrich` (a non-empty list of enrichment domains) on the analytic.
const hasEnrich = a => isObj(a) && Array.isArray(a.enrich) && a.enrich.length > 0;
const hasMode = (a, m) => MODES.includes(m) && isObj(a) && typeof a[FN[m]] === 'function' && (!Array.isArray(a.only) || a.only.includes(m)) && (!ENRICHED.has(m) || hasEnrich(a));
const modesOf = a => MODES.filter(m => hasMode(a, m));

// Mode text from a request or a saved context. undefined or null means V2. Anything else must be one of the five, lower case.
function parseMode(v, allowEnriched = false) {
  if (v === undefined || v === null) return { mode: DEFAULT_MODE, fn: FN[DEFAULT_MODE], status: 200 };
  if (typeof v !== 'string' || !MODES.includes(v)) return { error: `mode must be one of ${MODES.filter(m => !NOT_READY.has(m)).join(', ')}.`, status: 400 };
  if (NOT_READY.has(v) && allowEnriched !== true) return { error: `Mode ${v.toUpperCase()} (enriched codes) is not available yet.`, status: 400 };
  return { mode: v, fn: FN[v], enriched: ENRICHED.has(v), status: 200 };
}

function validateProvider(p) {
  const errors = [], bad = m => errors.push(m);
  if (!isObj(p)) return { ok: false, errors: ['provider must be an object.'] };
  if (!(typeof p.id === 'string' && ID_RE.test(p.id))) bad('id must be 1 to 64 letters, digits, _ . -');
  if (!PROVIDER_KINDS.includes(p.kind)) bad(`kind must be one of ${PROVIDER_KINDS.join(', ')}`);
  if (!isText(p.label)) bad('label is required');
  if (!isText(p.version, 40)) bad('version is required');
  if (!EGRESS_LEVELS.includes(p.dataEgress)) bad(`dataEgress must be one of ${EGRESS_LEVELS.join(', ')}`);
  if (typeof p.supports !== 'function') bad('supports must be a function');
  if (typeof p.run !== 'function') bad('run must be a function');
  // Honesty rule: a template never sends data out, and an LLM provider must say so (it cannot claim 'none').
  if (p.kind === 'template' && p.dataEgress !== undefined && p.dataEgress !== 'none') bad("a template provider must declare dataEgress 'none'");
  if (p.kind === 'llm' && p.dataEgress === 'none') bad("an llm provider cannot declare dataEgress 'none'");
  return { ok: errors.length === 0, errors };
}

function validateAnalytic(a) {
  const errors = [], bad = m => errors.push(m);
  if (!isObj(a)) return { ok: false, errors: ['analytic must be an object.'] };
  if (!(typeof a.id === 'string' && ID_RE.test(a.id))) bad('id must be 1 to 64 letters, digits, _ . -');
  if (!isText(a.title)) bad('title is required');
  for (const f of ['v1', 'v3', 'v4']) if (a[f] !== undefined && typeof a[f] !== 'function') bad(`${f} must be a function`);
  if (!['v1', 'v3', 'v4'].some(f => typeof a[f] === 'function')) bad('at least one of v1, v3, v4 is required');
  if (a.text !== undefined && typeof a.text !== 'boolean' && !(Array.isArray(a.text) && a.text.length > 0 && a.text.every(m => MODES.includes(m)))) bad('text must be true, false or a list of modes');
  if (a.ranges !== undefined && !(Array.isArray(a.ranges) && a.ranges.length > 0 && a.ranges.every(m => MODES.includes(m)))) bad('ranges must be a list of modes');
  if (a.enrich !== undefined) {
    const known = Object.keys(require('./enrichment').DOMAINS);
    if (!Array.isArray(a.enrich) || a.enrich.length === 0 || a.enrich.some(d => typeof d !== 'string' || !known.includes(d)) || new Set(a.enrich).size !== a.enrich.length) bad(`enrich must be a non-empty list of distinct domains from: ${known.join(', ')}`);
  }
  if (a.only !== undefined && (!Array.isArray(a.only) || a.only.some(m => !MODES.includes(m)))) bad('only must be a list of modes');
  if (errors.length === 0 && modesOf(a).length === 0) bad('no offered mode: check the functions and `only`');
  return { ok: errors.length === 0, errors };
}

// The Result every provider returns (plan section 7). Checks shape only; whether the numbers are right is each analytic's own test.
// D04: how a section was derived. Plain text and counts only; no patient values.
const okExplain = x => isObj(x) && isText(x.rule, 600) && (x.used === undefined || (Number.isInteger(x.used) && x.used >= 0))
  && (x.excluded === undefined || (Array.isArray(x.excluded) && x.excluded.length <= 20 && x.excluded.every(e => isObj(e) && Number.isInteger(e.count) && e.count >= 0 && isText(e.reason, 200))))
  && (x.searched === undefined || (isObj(x.searched) && ['types', 'codes'].every(k => x.searched[k] === undefined || (Array.isArray(x.searched[k]) && x.searched[k].length <= 50 && x.searched[k].every(v => isText(v, 100)))) && ['from', 'to'].every(k => x.searched[k] === undefined || x.searched[k] === null || isText(x.searched[k], 20))));
const QUALITY_COUNTS = ['present', 'missing', 'unknown', 'notAssessed', 'invalid', 'conflicting', 'notApplicable', 'noRecord', 'duplicated'];
function validateQuality(q) {
  const e = [], bad = m => e.push('quality ' + m);
  if (!isObj(q)) return ['quality must be an object'];
  if (q.version !== 1) bad('version must be 1');
  if (q.status === 'not-computed') {
    if (!isText(q.reason, 200)) bad('needs a reason when not computed');
    if (Object.keys(q).some(k => !['version', 'status', 'reason'].includes(k))) bad('has numbers although it was not computed');
    return e;
  }
  if (q.status !== 'computed') return e.concat('quality status must be computed or not-computed');
  const pop = q.population, num = v => Number.isInteger(v) && v >= 0;
  if (!isObj(pop) || !['total', 'eligible', 'excluded', 'unresolved'].every(k => num(pop[k])) || pop.total !== pop.eligible + pop.excluded + pop.unresolved) bad('population must add up (total = eligible + excluded + unresolved)');
  if (!Array.isArray(q.elements) || q.elements.some(x => !isObj(x) || !isText(x.key, 64) || !QUALITY_COUNTS.every(k => num(x[k])))) bad('elements must be named lists of counts');
  else if (isObj(pop) && q.elements.some(x => (x.total !== undefined && !(num(x.total) && x.total <= pop.eligible)) || (pop.unit === 'record' && x.total === undefined))) bad('in the record unit every element needs a total that is at most the eligible records');
  else if (isObj(pop) && q.elements.some(x => QUALITY_COUNTS.filter(k => k !== 'duplicated').reduce((n, k) => n + x[k], 0) !== (x.total === undefined ? pop.eligible : x.total))) bad('element counts must add up to the eligible members (or to the element total in the record unit)');
  if (!isObj(q.output) || !num(q.output.denominator) || (isObj(pop) && q.output.denominator > pop.eligible) || !Array.isArray(q.output.excluded) || q.output.excluded.some(x => !isObj(x) || !isText(x.reason, 40) || !num(x.count))) bad('output must be { denominator, excluded: [{ reason, count }], coverage }');
  if (!isObj(q.refs) || Object.values(q.refs).some(l => !Array.isArray(l) || l.length > 50 || l.some(x => !isObj(x) || !isText(x.resource, 64) || !isText(String(x.id ?? ''), 64)))) bad('refs must be lists of at most 50 { resource, id }');
  return e;
}

function validateResult(r) {
  const errors = [], bad = m => errors.push(m);
  if (!isObj(r)) return { ok: false, errors: ['result must be an object.'] };
  if (!isText(r.provider, 64)) bad('provider is required');
  if (!isText(r.runId, 100)) bad('runId is required');
  if (!MODES.includes(r.mode)) bad(`mode must be one of ${MODES.join(', ')}`);
  if (!isObj(r.scope) || !Array.isArray(r.scope.cases) || r.scope.cases.length === 0 || r.scope.cases.some(c => !isText(c, 64))) bad('scope.cases must be a non-empty list of case ids');
  else if (r.scope.asOf !== undefined && r.scope.asOf !== null && !(typeof r.scope.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.scope.asOf) && new Date(r.scope.asOf + 'T00:00:00Z').toISOString().slice(0, 10) === r.scope.asOf)) bad('scope.asOf must be a real YYYY-MM-DD date or null');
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
        const realDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
        if (s.asOf !== undefined && s.asOf !== null && !realDay(s.asOf)) bad(`sections[${i}].asOf must be a real YYYY-MM-DD date`);
        if (s.lanes !== undefined && (!Array.isArray(s.lanes) || s.lanes.some(l => !isObj(l) || !isText(String(l.name ?? ''), 100) || !Array.isArray(l.events) || l.events.some(e => !isObj(e) || !realDay(e.date) || !isText(String(e.label ?? ''), 200) || !okOne(e.ref)))))
          bad(`sections[${i}].lanes must be named lanes of events { date, label } with a real YYYY-MM-DD date`);
        if (s.pairedWith !== undefined && !(isText(s.pairedWith, 64) && r.sections.some(t => isObj(t) && t.kind === 'table' && t.id === s.pairedWith))) bad(`sections[${i}].pairedWith must be the id of a table section of this result`);
      }
    });
  }
  if (!Array.isArray(r.notes) || r.notes.some(n => typeof n !== 'string')) bad('notes must be a list of text');
  if (!Array.isArray(r.evidence) || r.evidence.some(e => !isObj(e) || !isText(e.resource, 64) || !isText(String(e.id ?? ''), 64))) bad('evidence must be a list of { resource, id }');
  if (r.quality !== undefined) validateQuality(r.quality).forEach(bad);   // S34.31b: the data quality object (docs/DATA_QUALITY.md section 1)
  const g = r.egress;
  if (!isObj(g) || typeof g.sent !== 'boolean' || !Array.isArray(g.categories) || g.categories.some(c => typeof c !== 'string') || !isCount(g.bytes)) bad('egress must be { sent, categories, bytes, payloadHash }');
  else {
    if (g.payloadHash !== null && g.payloadHash !== undefined && !(typeof g.payloadHash === 'string' && /^[0-9a-f]{64}$/.test(g.payloadHash))) bad('egress.payloadHash must be a SHA-256 hex or null');
    if (g.sent && (g.bytes === 0 || g.categories.length === 0)) bad('egress says data was sent but lists no bytes or categories');
    if (!g.sent && (g.bytes !== 0 || g.categories.length !== 0)) bad('egress says nothing was sent but lists bytes or categories');
  }
  return { ok: errors.length === 0, errors };
}

// ---- Part 2 (tracker row D1b): the runner. It is the only code here that touches the database, and only through the READ-ONLY pool. ----
// createEngine({ getPool, timeoutMs = 60000, now = Date.now, newRunId }) -> { register, list, run }
//   getRanges() optional, async: { ranges, useDemo } for lab analytics (row C4); without it ctx.labRanges is { ranges: [], useDemo: true }.
//   getPool()  returns the read-only pool (server.js passes app.locals.readonly.pool, or the main pool when no read-only role is configured).
//   run({ analyticId, scope, patientIds, mode, asOf, params }) opens ONE read-only transaction for the whole run, builds the case-scoped
//   views (case-scope.js: p dx ob rx pr en al im ref, restricted to patientIds as the single bound parameter $1) and calls the analytic's
//   function for the mode:  fn(params, ctx)  ->  { sections, notes?, evidence? }.
//   ctx = { mode, asOf, scope, cases, params, query(select, values?) }. query() runs `WITH <views> <select>` in that transaction: one SELECT only
//   (no WITH, no semicolon), values bind from $2 up. A 60 s budget covers the whole run (SET LOCAL statement_timeout before each query).
//   The engine wraps the analytic's output into a Result (egress: nothing sent), checks it with validateResult, and always rolls back.
// Failures throw EngineError { status, code }: 400 BAD_REQUEST / BAD_MODE / MODE_NOT_OFFERED, 404 UNKNOWN_ANALYTIC / SCOPE_NOT_FOUND, 504 TIMEOUT, 500 INTERNAL.
const crypto = require('crypto');
const CS = require('./case-scope');
const DQ = require('./data-quality');
const QR = require('./case-quality-read');
const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIX_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";

class EngineError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const validDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;

// ---- Part 3 (tracker row D1c1): the result cache. In memory only (a Result holds patient-derived values, so it is never written to disk). ----
// createResultCache({ max = 200, ttlMs = 600000, maxBytes = 1000000, now }) -> { get, set, delete, clear, size, stats }
//   Least-recently-used with a time limit. get() and set() copy the value (structuredClone), so a caller can never change what is cached.
//   A Result bigger than maxBytes (as JSON) is not cached. Only successful runs are ever stored.
// cacheKey({ analyticId, version, scope, cases, mode, params, asOf, enrich, stamp, ranges }) -> SHA-256 hex over a canonical form: object keys sorted,
//   case ids sorted. `enrich` is the enrichment version (V3/V5 results change when approved codes change); `stamp` is the data stamp the
//   engine reads from the scoped tables inside the run's own transaction, so an import or delete makes the old entry unreachable.
function stableStringify(v) {
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
function cacheKey({ analyticId, version = null, scope, cases, mode, params = {}, asOf = null, enrich = 'none', stamp = '', ranges = '', match = '' }) {
  return crypto.createHash('sha256').update(stableStringify({ analyticId, version, scope, cases: [...cases].sort(), mode, params, asOf, enrich, stamp, ranges, ...(match ? { match } : {}) })).digest('hex');
}
function createResultCache({ max = 200, ttlMs = 600000, maxBytes = 1000000, now = Date.now } = {}) {
  if (!Number.isInteger(max) || max < 1 || max > 10000) throw new Error('max must be 1 to 10000');
  if (!Number.isInteger(ttlMs) || ttlMs < 1) throw new Error('ttlMs must be a positive integer');
  const m = new Map(), st = { hits: 0, misses: 0 };
  const get = key => {
    const e = m.get(key);
    if (!e || e.at + ttlMs <= now()) { if (e) m.delete(key); st.misses++; return undefined; }
    m.delete(key); m.set(key, e); st.hits++;                       // most recently used goes last
    return structuredClone(e.value);
  };
  const set = (key, value) => {
    if (JSON.stringify(value).length > maxBytes) return false;
    m.delete(key); m.set(key, { at: now(), value: structuredClone(value) });
    while (m.size > max) m.delete(m.keys().next().value);          // oldest unused goes first
    return true;
  };
  return { get, set, delete: k => m.delete(k), clear: () => m.clear(), size: () => m.size, stats: () => ({ ...st }) };
}
const STAMP_SQL = 'SELECT ' + ['p', 'dx', 'ob', 'rx', 'pr', 'en', 'al', 'im'].map(v => `(SELECT count(*) FROM ${v})::int AS ${v}`).join(', ');

// Row C4: reference ranges for lab analytics. The engine asks `getRanges()` (the main pool: lab_ranges is settings, and the read-only role cannot read it)
// once per run and hands the answer to the analytic as ctx.labRanges = { ranges: [reviewer ranges], useDemo }. The answer is part of the result cache key
// (rangeStamp), so saving, deleting or switching ranges never serves an older result.
const DEFAULT_RANGES = Object.freeze({ ranges: Object.freeze([]), useDemo: true, useConvert: false });
function cleanRanges(x) {
  const o = x && typeof x === 'object' && !Array.isArray(x) ? x : null;
  if (!o || !Array.isArray(o.ranges)) throw new Error('getRanges() must return { ranges: [...], useDemo }');
  const ranges = o.ranges.map(r => Object.freeze({ code: r.code, unit: r.unit, sex: r.sex || null, ageMin: r.ageMin === undefined ? null : r.ageMin, ageMax: r.ageMax === undefined ? null : r.ageMax, low: r.low === undefined ? null : r.low, high: r.high === undefined ? null : r.high, reviewedBy: r.reviewedBy || null }));
  return Object.freeze({ ranges: Object.freeze(ranges), useDemo: o.useDemo !== false, useConvert: o.useConvert === true });   // D1: unit conversion is off unless the switch is on
}
const rangeStamp = cfg => crypto.createHash('sha256').update(stableStringify(cfg)).digest('hex').slice(0, 16);

function createEngine({ getPool, timeoutMs = 60000, now = Date.now, newRunId = () => crypto.randomUUID(), cache = null, enrichVersion = () => 'none', getRanges = null } = {}) {
  if (cache !== null && !(cache && typeof cache.get === 'function' && typeof cache.set === 'function')) throw new Error('cache must have get and set');
  if (typeof getPool !== 'function') throw new Error('createEngine needs getPool');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) throw new Error('timeoutMs must be 1 to 600000');
  const catalog = new Map();
  const qualityRules = new Map();
  // S34.31b: setQualityRule(analyticId, rule). rule({ mode, asOf, params, cases }) -> { unit, eligible(member), elements } (see data-quality.js withQuality), or { notComputed: 'reason' } for a mode with no check. An analytic with no rule gets quality not-computed.
  const setQualityRule = (id, fn) => { if (typeof id !== 'string' || typeof fn !== 'function') throw new Error('setQualityRule needs an analytic id and a function'); qualityRules.set(id, fn); };
  const register = a => {
    const v = validateAnalytic(a); if (!v.ok) throw new Error('Invalid analytic: ' + v.errors.join('; '));
    if (catalog.has(a.id)) throw new Error(`Analytic "${a.id}" is already registered`);
    catalog.set(a.id, a);
  };
  // S13.06c3: setGate(fn): fn() -> isHidden(id), read on each call. A hidden analytic is not listed and cannot run (as if unknown).
  let gate = () => () => false;
  const setGate = fn => { gate = fn; };
  // L3: setExtra(fn): fn() -> analytics made from the installed profiles, read on each call, so an install or switch-on applies with no restart. A registered id wins.
  let extra = () => [];
  const setExtra = fn => { extra = fn; };
  const find = id => catalog.get(id) || extra().find(a => a.id === id && validateAnalytic(a).ok);
  const all = () => [...catalog.values(), ...extra().filter(a => !catalog.has(a.id) && validateAnalytic(a).ok)];
  const list = () => { const hidden = gate(); return all().filter(a => !hidden(a.id)).map(a => ({ id: a.id, title: a.title, modes: modesOf(a) })) };

  async function qualityFor(a, client, views, ctx, deadline) {
    const rule = qualityRules.get(a.id);
    if (!rule) return DQ.notComputed('no data quality rule for this output');
    try {
      const left = deadline - now();
      if (left <= 0) return DQ.notComputed('ran out of time before the data quality check');
      await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(left))}`);
      const parts = rule({ mode: ctx.mode, asOf: ctx.asOf, params: ctx.params, cases: views.params[0].slice() });
      if (parts && typeof parts.notComputed === 'string' && parts.notComputed) return DQ.notComputed(parts.notComputed.slice(0, 200));   // the rule says this mode has no check (no records are read)
      const read = await QR.readCaseRecords(client, { suffixes: views.suffixes, patientIds: views.params[0] });
      if (read.tooMany) return DQ.notComputed(`more than ${QR.MAX_RECORDS} records; not checked, not sampled`);
      return DQ.withQuality({}, { ...parts, members: read.members, asOf: ctx.asOf ? `${ctx.asOf}T23:59:59Z` : new Date(now()).toISOString() }).quality;
    } catch (e) {
      return DQ.notComputed('the data quality check could not be completed');
    }
  }

  async function run(req) {
    const r = req && typeof req === 'object' ? req : {};
    const a = typeof r.analyticId === 'string' ? find(r.analyticId) : undefined;
    if (!a || gate()(a.id)) throw new EngineError(404, 'UNKNOWN_ANALYTIC', 'Unknown analytic.');
    const m = parseMode(r.mode, true); if (m.error) throw new EngineError(400, 'BAD_MODE', m.error);
    if (!hasMode(a, m.mode)) throw new EngineError(400, 'MODE_NOT_OFFERED', `${a.title} is not offered in mode ${m.mode.toUpperCase()}. It offers: ${modesOf(a).map(x => x.toUpperCase()).join(', ')}.`);
    const asOf = r.asOf === undefined || r.asOf === null ? null : r.asOf;
    if (asOf !== null && !validDate(asOf)) throw new EngineError(400, 'BAD_REQUEST', 'asOf must be a real YYYY-MM-DD date.');
    const params = r.params === undefined ? {} : r.params;
    if (!isObj(params)) throw new EngineError(400, 'BAD_REQUEST', 'params must be an object.');
    if (stableStringify(params).length > 8192) throw new EngineError(400, 'BAD_REQUEST', 'params are too large.');
    // HC3: include subtypes. Only analytics that search the built-in codes take it (`subtypes: true`); the others say they stay exact.
    if (r.match !== undefined && r.match !== 'exact' && r.match !== 'subtypes') throw new EngineError(400, 'BAD_REQUEST', 'match must be exact or subtypes.');
    const asked = r.match === 'subtypes';
    const wanted = asked || !!a.rollUp;                                 // HM1: a profile may ask for subtypes of its condition
    const exactWhy = !wanted ? null : m.mode === 'v1' ? 'V1 searches text' : a.subtypes !== true && !a.rollUp ? 'this analytic has its own code lists' : null;
    let labRanges = DEFAULT_RANGES;
    if (typeof getRanges === 'function') {
      try { labRanges = cleanRanges(await getRanges()); }
      catch (e) { throw new EngineError(500, 'INTERNAL', 'The reference ranges could not be read.'); }   // never run with ranges silently left out
    }
    const pool = getPool(), client = await pool.connect();
    let views, caught = null;
    try {
      const names = (await client.query(SUFFIX_SQL)).rows.map(x => x.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
      if (!CS.parseScope(r.scope)) throw new EngineError(400, 'BAD_REQUEST', 'Invalid scope.');
      if (!CS.scopeExists(r.scope, names)) throw new EngineError(404, 'SCOPE_NOT_FOUND', 'That batch or group does not exist.');
      const viewOptions = { text: m.enriched === true || a.text === true || (Array.isArray(a.text) && a.text.includes(m.mode)), ranges: Array.isArray(a.ranges) && a.ranges.includes(m.mode) };
      try { views = CS.buildScopedViews(r.scope, names, r.patientIds, viewOptions); } catch (e) { throw new EngineError(400, 'BAD_REQUEST', e.message); }
      const deadline = now() + timeoutMs;
      await client.query('BEGIN READ ONLY');
      let match = null;
      if (wanted && !exactWhy) {
        await client.query(`SET LOCAL statement_timeout = ${timeoutMs}`);
        match = await require('./case-match').resolveMatch(client, r.scope, names, a.rollUp ? { anchors: a.rollUp, onlyAsked: true } : {});
        views = CS.buildScopedViews(r.scope, names, r.patientIds, { ...viewOptions, match });
      }
      let withSql = views.with;                                      // V3 / V5: the scoped views plus the separate enrichment lookup (never a view change)
      if (m.enriched === true) { const CE = require('./case-enrich'); try { withSql = CE.withEnrichment(views.with, a.enrich, { table: await CE.tablePresent(client) }); } catch (e) { if (e && e.status === 400) throw new EngineError(500, 'INTERNAL', 'The enrichment lookup could not be built.'); throw e; } }
      const query = async (select, values = []) => {
        if (typeof select !== 'string' || !/^\s*SELECT\b/i.test(select) || select.includes(';')) throw new Error('query() takes one SELECT, no semicolon, no WITH.');
        if (!Array.isArray(values) || values.length > 50) throw new Error('query() values must be a short list.');
        const left = deadline - now(); if (left <= 0) throw new EngineError(504, 'TIMEOUT', 'The analytic ran out of time.');
        await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(left))}`);
        return (await client.query(`${withSql} ${select}`, [views.params[0], ...values])).rows;
      };
      if (r.requireCases === true) {                                // opt-in: every chosen patient must exist in the scope (the route sets it)
        const have = new Set((await query('SELECT DISTINCT patient_id FROM p')).map(x => x.patient_id));
        const missing = views.params[0].filter(id => !have.has(id));
        if (missing.length) throw new EngineError(404, 'CASES_NOT_FOUND', `${missing.length} case(s) not found in ${r.scope}: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}.`);
      }
      let key = null;
      if (cache) {                                                  // the stamp is read in this same transaction, so key and result describe one snapshot
        const row = (await query(STAMP_SQL))[0] || {};
        key = cacheKey({ analyticId: a.id, version: a.version, scope: r.scope, cases: views.params[0], mode: m.mode, params, asOf, match: !wanted ? '' : exactWhy || stableStringify(match), enrich: m.enriched === true ? await require('./case-enrich').stamp(client) : String(enrichVersion()), stamp: Object.values(row).join('.'), ranges: rangeStamp(labRanges) });
        const hit = r.refresh === true ? undefined : cache.get(key);
        if (hit) return { ...hit, cached: true };
      }
      const out = await a[FN[m.mode]](params, { mode: m.mode, asOf, scope: r.scope, cases: views.params[0].slice(), params, query, enrich: m.enriched === true ? a.enrich.slice() : [], labRanges });
      const o = isObj(out) ? { ...out } : {};
      if (wanted) {                                                  // before the step's own tables, so a report's last table of a step stays its own
        const used = match ? await require('./case-match').codesUsed(query, match, { enriched: m.enriched === true }) : { sections: [], notes: [`Include subtypes: exact codes only here, because ${exactWhy}.`] };
        o.sections = [...used.sections, ...(o.sections || [])]; o.notes = [...(a.rollUp && match ? ['This disease profile asks for subtypes of its condition.'] : []), ...used.notes, ...(o.notes || [])];
      }
      // D11a1: V3 / V5 keep `drill` (source rows) and `enriched` (rows that used an approved decision); the drill route decides what it shows (D11b).
      // S34.31b: the quality object, built here on the server in the same read-only transaction; the page only shows it. It never makes the analytic fail.
      const quality = await qualityFor(a, client, views, { mode: m.mode, asOf, params }, deadline);
      const result = { provider: 'case-analytics', runId: newRunId(), mode: m.mode, scope: { cases: views.params[0].slice(), asOf },
        sections: o.sections === undefined ? [] : o.sections, notes: o.notes === undefined ? [] : o.notes, evidence: o.evidence === undefined ? [] : o.evidence,
        egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, quality };
      const v = validateResult(result);
      if (!v.ok) throw new EngineError(500, 'INTERNAL', `Analytic "${a.id}" returned a bad result: ${v.errors.slice(0, 3).join('; ')}`);
      if (cache) cache.set(key, result);
      return { ...result, cached: false };
    } catch (e) {
      caught = e;
      if (e instanceof EngineError) throw e;
      if (e && e.code === '57014') throw new EngineError(504, 'TIMEOUT', 'The analytic ran out of time.');
      throw new EngineError(500, 'INTERNAL', 'The analytic failed.');
    } finally {
      try { if (views) await client.query('ROLLBACK'); } catch { /* the connection is released below either way */ }
      client.release(caught && !(caught instanceof EngineError && caught.status < 500) ? caught : undefined);
    }
  }
  return { register, list, run, setGate, setExtra, setQualityRule };
}

// ---- Compare (tracker row G3b9) ----
// compareResults(base, enriched) takes two Results of ONE analytic (V2 and V3, or V4 and V5) and says, per table, which rows the enriched mode adds.
// A table only the enriched mode has: every row is added. A table both have: rows are matched on the base columns only (V3/V5 may append columns).
// Only counts and identifying cells (case, kind, code, system, screening, measure, drug, allergen) leave here; no values, dates or names.
const KEY_COL = /^(Kind|Code|System|Screening|Measure|Drug|Drug A|Drug B|Allergen)( \(.*\))?$/;
const MAX_KEYS = 2000;
function compareResults(base, enriched) {
  const tables = new Map(base.sections.filter(s => s.kind === 'table').map(s => [s.id, s])), counts = [], keys = [];
  let total = 0;
  for (const s of enriched.sections.filter(x => x.kind === 'table')) {
    const b = tables.get(s.id);
    let added = s.rows;
    if (b) {
      const at = b.cols.map(c => s.cols.indexOf(c)), left = new Map();
      for (const row of b.rows) { const k = stableStringify(row); left.set(k, (left.get(k) || 0) + 1); }
      added = s.rows.filter(row => { const k = stableStringify(at.map(i => (i < 0 ? null : row[i]))), n = left.get(k) || 0; if (n > 0) left.set(k, n - 1); return n === 0; });
    }
    counts.push([s.id, s.title, b ? b.rows.length : 0, s.rows.length, added.length]);
    total += added.length;
    const who = s.cols.indexOf('Case'), idx = s.cols.map((c, i) => (KEY_COL.test(c) ? i : -1)).filter(i => i >= 0);
    for (const row of added) if (keys.length < MAX_KEYS) keys.push([s.id, who < 0 ? null : row[who], idx.map(i => String(row[i] ?? '')).join(' | ')]);
  }
  const notes = [`${enriched.mode.toUpperCase()} compared with ${base.mode.toUpperCase()}: rows that appear only with approved enrichment. They depend on enrichment and are not source findings. Only counts and keys are listed. Columns that ${enriched.mode.toUpperCase()} appends to a shared table are not compared.`,
    'The two modes are run one after the other, so an import between them could also change rows.'];
  if (total > keys.length) notes.push(`Only the first ${MAX_KEYS} keys are listed; the counts cover all rows.`);
  for (const [r, other] of [[base, 'base'], [enriched, 'enriched']]) for (const n of r.notes) if (/^Only the first \d+ /.test(n)) notes.push(`In the ${other} run: ${n}`);
  return { sections: [
    { id: 'counts', title: 'Rows added by enrichment, per table', kind: 'table', cols: ['Table', 'Title', `Rows in ${base.mode.toUpperCase()}`, `Rows in ${enriched.mode.toUpperCase()}`, 'Rows added'], rows: counts },
    { id: 'added', title: 'Keys of the added rows', kind: 'table', cols: ['Table', 'Case', 'Key'], rows: keys }], notes };
}

// ---- Routes (tracker row D1c2) ----
//   GET  /api/case-analytics/catalog   { analytics: [{ id, title, modes }], modes, defaultMode }
//   POST /api/case-analytics/compare   { id, cases, context? }  ->  { success, result }   context.mode v4 / v5 compares V4 with V5, v2 / v3 (default) V2 with V3.
//   POST /api/case-analytics/run       { id, cases: ["batch:x/p1", ...], mode?, args?, context?: { asOf, mode, ... }, refresh? }  ->  { success, result }
// `cases` is a basket of case keys (same rules as the Explorer and /api/cases: 1 to 20, one batch or group). Every patient must exist now (404 otherwise).
// The mode comes from the body, else from context.mode, else V2. Reads go through the read-only pool; the audit rule `case.run` (security.js) records
// the analytic, mode, scalar args and the NUMBER of cases, never patient ids. Failures from the engine keep their status; anything else is a plain 500.
function register(app, { pool, engine } = {}) {
  const eng = engine || createEngine({ getPool: () => (app.locals.readonly && app.locals.readonly.pool) || pool, cache: createResultCache(), getRanges: () => require('./range-routes').getRangeConfig(pool) });
  app.locals.caseAnalytics = eng;
  const { parseBasketInput, parseContext } = require('./cases');
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });

  app.get('/api/case-analytics/catalog', (req, res) => res.json({ success: true, analytics: eng.list(), modes: MODES.slice(), defaultMode: DEFAULT_MODE }));   // V3 and V5 are listed; each analytic's own `modes` says whether it offers them (G3a4)

  const failed = (res, e) => {
    if (e instanceof EngineError) return res.status(e.status).json({ success: false, error: e.message, code: e.code });
    const l = app.locals.logger || console; if (l.error) l.error('case analytic failed:', e && e.message);
    res.status(500).json({ success: false, error: 'The analytic failed.', code: 'INTERNAL' });
  };
  // The checks that run and compare share: the analytic id, the basket of case keys and the optional context.
  const readRequest = b => {
    if (!isObj(b)) return { error: 'Send a JSON object.' };
    if (typeof b.id !== 'string' || !b.id) return { error: 'id (the analytic id) is required.' };
    if (!Array.isArray(b.cases)) return { error: 'cases must be a list of case keys.' };
    const basket = parseBasketInput({ keys: b.cases }); if (basket.error) return { error: basket.error };
    if (b.context === undefined || b.context === null) return { basket, ctx: {} };
    const c = parseContext(b.context); return c.error ? { error: c.error } : { basket, ctx: c.context };
  };

  app.post('/api/case-analytics/compare', async (req, res) => {
    const b = req.body, q = readRequest(b); if (q.error) return bad(res, q.error);
    const asked = q.ctx.mode === undefined || q.ctx.mode === null ? DEFAULT_MODE : q.ctx.mode;
    const pair = ['v2', 'v3'].includes(asked) ? ['v2', 'v3'] : ['v4', 'v5'].includes(asked) ? ['v4', 'v5'] : null;
    if (!pair) return res.status(400).json({ success: false, error: 'Compare needs context.mode v2 or v3 (V2 with V3), or v4 or v5 (V4 with V5).', code: 'BAD_MODE' });
    try {
      const go = mode => eng.run({ analyticId: b.id, scope: q.basket.scope, patientIds: q.basket.patientIds, mode, asOf: q.ctx.asOf, requireCases: true });
      const enriched = await go(pair[1]), base = await go(pair[0]);   // enriched first: an analytic without V3/V5 is refused before anything else runs
      const result = { provider: 'case-analytics', runId: crypto.randomUUID(), mode: pair[1], scope: enriched.scope, ...compareResults(base, enriched), evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
      const v = validateResult(result); if (!v.ok) throw new Error('bad compare result: ' + v.errors.slice(0, 3).join('; '));
      res.json({ success: true, result });
    } catch (e) { failed(res, e); }
  });

  app.post('/api/case-analytics/run', async (req, res) => {
    const b = req.body, q = readRequest(b); if (q.error) return bad(res, q.error);
    const { basket, ctx } = q;
    try {
      const result = await eng.run({ analyticId: b.id, scope: basket.scope, patientIds: basket.patientIds, mode: b.mode !== undefined ? b.mode : ctx.mode, asOf: ctx.asOf, match: b.match, params: b.args, refresh: b.refresh === true, requireCases: true });
      res.json({ success: true, result: await require('./term-names').addTermNames(result, { db: app.locals.readonly && app.locals.readonly.pool, scope: basket.scope, patientIds: basket.patientIds, logger: app.locals.logger }) });
    } catch (e) { failed(res, e); }
  });
}

module.exports = { MODES, FN, ENRICHED, NOT_READY, DEFAULT_MODE, PROVIDER_KINDS, EGRESS_LEVELS, SECTION_KINDS, hasMode, modesOf, parseMode, validateProvider, validateAnalytic, validateResult, createEngine, EngineError, createResultCache, cacheKey, stableStringify, compareResults, register };

module.exports.selftest = () => {
  const assert = require('assert'), M = module.exports;
  assert.deepStrictEqual(M.FN, { v1: 'v1', v2: 'v3', v3: 'v3', v4: 'v4', v5: 'v4' });
  // modes
  for (const v of [undefined, null]) assert.strictEqual(M.parseMode(v).mode, 'v2');
  for (const m of ['v1', 'v2', 'v4']) assert.deepStrictEqual([M.parseMode(m).mode, M.parseMode(m).status, M.parseMode(m).fn], [m, 200, M.FN[m]]);
  for (const v of ['v3', 'v5']) { const r = M.parseMode(v); assert.strictEqual(r.status, 400); assert.ok(/not available yet/.test(r.error), v); }
  for (const v of ['v9', 'V2', '', ' v2', 2, {}, [], true, 'v2\n']) { const r = M.parseMode(v); assert.strictEqual(r.status, 400, JSON.stringify(v)); assert.ok(r.error && !r.mode, JSON.stringify(v)); }
  const a = { id: 'snap', title: 'Case snapshot', v1() {}, v3() {}, v4() {} };
  assert.deepStrictEqual(M.modesOf(a), ['v1', 'v2', 'v4']);
  assert.deepStrictEqual(M.modesOf({ id: 'x', title: 'x', v4() {} }), ['v4']);
  assert.deepStrictEqual(M.modesOf({ ...a, only: ['v2', 'v5'] }), ['v2']);
  assert.ok(!M.hasMode(a, 'v5') && !M.hasMode(a, 'v3') && !M.hasMode(a, 'v9') && !M.hasMode(null, 'v1'));   // V3/V5 need `enrich`
  const ea = { ...a, enrich: ['dx'] };
  assert.deepStrictEqual(M.modesOf(ea), ['v1', 'v2', 'v3', 'v4', 'v5']); assert.ok(M.validateAnalytic(ea).ok);
  assert.deepStrictEqual(M.modesOf({ id: 'x', title: 'x', v4() {}, enrich: ['dx'] }), ['v4', 'v5']);
  for (const e of [[], ['im'], ['zz'], ['dx', 'dx'], 'dx', [1]]) assert.ok(!M.validateAnalytic({ ...a, enrich: e }).ok, JSON.stringify(e));
  assert.strictEqual(M.parseMode('v3', true).status, 200); assert.strictEqual(M.parseMode('v5', true).enriched, true); assert.strictEqual(M.parseMode('v3').status, 400);
  assert.ok(M.validateAnalytic(a).ok);
  for (const b of [null, {}, { ...a, id: 'bad id' }, { ...a, title: ' ' }, { id: 'x', title: 'x' }, { ...a, v1: 'no' }, { ...a, only: ['v9'] }, { ...a, only: ['v3'] }]) assert.ok(!M.validateAnalytic(b).ok, JSON.stringify(b));
  // provider
  const p = { id: 'templates', kind: 'template', label: 'Templates', version: '1', dataEgress: 'none', supports() {}, run() {} };
  assert.ok(M.validateProvider(p).ok);
  for (const b of [null, { ...p, id: '' }, { ...p, kind: 'x' }, { ...p, label: '' }, { ...p, version: undefined }, { ...p, dataEgress: 'x' }, { ...p, run: 1 }, { ...p, supports: undefined }, { ...p, dataEgress: 'case-data' }, { ...p, kind: 'llm', dataEgress: 'none' }]) assert.ok(!M.validateProvider(b).ok, JSON.stringify(b));
  assert.ok(M.validateProvider({ ...p, kind: 'llm', dataEgress: 'case-data' }).ok && M.validateProvider({ ...p, kind: 'library', dataEgress: 'declared' }).ok);
  // result
  const r = { provider: 'templates', runId: 'run-1', mode: 'v2', scope: { cases: ['p1'], asOf: '2026-01-31' },
    sections: [{ id: 's1', title: 'T', kind: 'table', cols: ['a', 'b'], rows: [[1, 2]] }, { id: 's2', title: 'Note', kind: 'text', text: 'hi' }],
    notes: [], evidence: [{ resource: 'Condition', id: 'c1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  assert.ok(M.validateResult(r).ok, M.validateResult(r).errors.join('; '));
  assert.ok(M.validateResult({ ...r, scope: { cases: ['p1'] }, egress: { sent: true, categories: ['conditions'], bytes: 10, payloadHash: 'a'.repeat(64) } }).ok);
  const bads = [null, [], { ...r, provider: '' }, { ...r, runId: 5 }, { ...r, mode: 'v9' }, { ...r, scope: { cases: [] } }, { ...r, scope: { cases: [1] } }, { ...r, scope: { cases: ['p1'], asOf: '2026-02-30' } },
    { ...r, sections: 'x' }, { ...r, sections: [{ ...r.sections[0], kind: 'pie' }] }, { ...r, sections: [r.sections[0], r.sections[0]] }, { ...r, sections: [{ ...r.sections[0], rows: [[1]] }] },
    { ...r, sections: [{ ...r.sections[0], cols: [] }] }, { ...r, sections: [{ id: 's', title: 'x', kind: 'text' }] }, { ...r, notes: [1] }, { ...r, evidence: [{ resource: 'Condition' }] },
    { ...r, egress: { sent: false, categories: [], bytes: -1 } }, { ...r, egress: { sent: true, categories: [], bytes: 5 } }, { ...r, egress: { sent: false, categories: ['x'], bytes: 0 } },
    { ...r, egress: { sent: false, categories: [], bytes: 0, payloadHash: 'abc' } }, { ...r, egress: undefined }];
  for (const b of bads) assert.ok(!M.validateResult(b).ok, JSON.stringify(b).slice(0, 80));
  // cache
  const k = { analyticId: 'a', scope: 'batch:d', cases: ['p2', 'p1'], mode: 'v2', params: { a: 1, b: 2 } };
  assert.strictEqual(M.cacheKey(k), M.cacheKey({ ...k, cases: ['p1', 'p2'], params: { b: 2, a: 1 } })); assert.notStrictEqual(M.cacheKey(k), M.cacheKey({ ...k, mode: 'v4' })); assert.notStrictEqual(M.cacheKey(k), M.cacheKey({ ...k, ranges: 'abc' }), 'a changed range set gives another cache key');
  let t = 0; const c = M.createResultCache({ max: 1, ttlMs: 10, now: () => t }); c.set('x', { v: 1 }); c.set('y', { v: 2 });
  assert.ok(c.get('x') === undefined && c.get('y').v === 2); t = 10; assert.strictEqual(c.get('y'), undefined);
  // compare
  const tab = (id, cols, rows) => ({ id, title: id, kind: 'table', cols, rows });
  const cm = M.compareResults({ mode: 'v2', notes: [], sections: [tab('o', ['Case'], [['p1']])] }, { mode: 'v3', notes: [], sections: [tab('o', ['Case', 'Extra'], [['p1', 1]]), tab('enriched', ['Case', 'Code (enriched)', 'Records'], [['p1', 'c1', 7]])] });
  assert.deepStrictEqual(cm.sections.map(x => x.rows), [[['o', 'o', 1, 1, 0], ['enriched', 'enriched', 0, 1, 1]], [['enriched', 'p1', 'c1']]]);
  console.log('case-analytics.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
