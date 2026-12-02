'use strict';
// Case analytics engine, part 1 (tracker row D1a): the contracts and mode rules. Pure: no database, no network, no clock.
//   - MODES / FN / modesOf / hasMode: the five user-facing modes and the internal function each one runs (same map as the cohort app).
//   - parseMode: a missing mode means V2; an unknown or not-yet-offered mode is refused (the route answers 400 with `error`).
//   - validateProvider: the Provider contract (plan section 7). Templates, the LLM and the future library all fit it.
//   - validateAnalytic: the shape of one catalog analytic (plan section 5.1): an id, a title and the v1 / v3 / v4 functions it has.
//   - validateResult: the Result shape every provider returns. Output, report and compare views render only this.
// V3 and V5 (enriched codes) are listed but refused until phase G joins approved enrichment (NOT_READY below); source codes always win.
// Later parts: D1b runs an analytic over case-scoped views, D1c adds the result cache and the catalog endpoint.
// Self-test:  node case-analytics.js --selftest

const MODES = ['v1', 'v2', 'v3', 'v4', 'v5'];
const FN = { v1: 'v1', v2: 'v3', v3: 'v3', v4: 'v4', v5: 'v4' };   // internal function per mode: V2 runs `v3`, V5 runs `v4` (enrichment joined in)
const ENRICHED = new Set(['v3', 'v5']);
const NOT_READY = new Set(['v3', 'v5']);                            // phase G (rows G3a, G3b) removes these
const DEFAULT_MODE = 'v2';
const PROVIDER_KINDS = ['template', 'llm', 'library'];
const EGRESS_LEVELS = ['none', 'query-only', 'case-data', 'declared'];
const SECTION_KINDS = ['table', 'series', 'timeline', 'text', 'graph'];
const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isCount = v => Number.isInteger(v) && v >= 0;

// Does this analytic offer this mode? Its function for the mode must exist, and `only` (optional) can narrow the list further.
const hasMode = (a, m) => MODES.includes(m) && isObj(a) && typeof a[FN[m]] === 'function' && (!Array.isArray(a.only) || a.only.includes(m));
const modesOf = a => MODES.filter(m => !NOT_READY.has(m) && hasMode(a, m));

// Mode text from a request or a saved context. undefined or null means V2. Anything else must be one of the five, lower case.
function parseMode(v) {
  if (v === undefined || v === null) return { mode: DEFAULT_MODE, fn: FN[DEFAULT_MODE], status: 200 };
  if (typeof v !== 'string' || !MODES.includes(v)) return { error: `mode must be one of ${MODES.filter(m => !NOT_READY.has(m)).join(', ')}.`, status: 400 };
  if (NOT_READY.has(v)) return { error: `Mode ${v.toUpperCase()} (enriched codes) is not available yet.`, status: 400 };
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
  if (a.only !== undefined && (!Array.isArray(a.only) || a.only.some(m => !MODES.includes(m)))) bad('only must be a list of modes');
  if (errors.length === 0 && modesOf(a).length === 0) bad('no offered mode: check the functions and `only`');
  return { ok: errors.length === 0, errors };
}

// The Result every provider returns (plan section 7). Checks shape only; whether the numbers are right is each analytic's own test.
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
    r.sections.forEach((s, i) => {
      if (!isObj(s)) return bad(`sections[${i}] must be an object`);
      if (!isText(s.id, 64)) bad(`sections[${i}].id is required`); else if (seen.has(s.id)) bad(`sections[${i}].id repeats "${s.id}"`); else seen.add(s.id);
      if (!isText(s.title, 200)) bad(`sections[${i}].title is required`);
      if (!SECTION_KINDS.includes(s.kind)) bad(`sections[${i}].kind must be one of ${SECTION_KINDS.join(', ')}`);
      if (s.kind === 'table') {
        if (!Array.isArray(s.cols) || s.cols.length === 0 || s.cols.some(c => !isText(c, 100))) bad(`sections[${i}].cols must be a non-empty list of names`);
        else if (!Array.isArray(s.rows) || s.rows.some(row => !Array.isArray(row) || row.length !== s.cols.length)) bad(`sections[${i}].rows must be lists as long as cols`);
      }
      if (s.kind === 'text' && typeof s.text !== 'string') bad(`sections[${i}].text must be text`);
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

module.exports = { MODES, FN, ENRICHED, NOT_READY, DEFAULT_MODE, PROVIDER_KINDS, EGRESS_LEVELS, SECTION_KINDS, hasMode, modesOf, parseMode, validateProvider, validateAnalytic, validateResult };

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
  assert.ok(M.hasMode(a, 'v5') && !M.hasMode(a, 'v9') && !M.hasMode(null, 'v1'));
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
  console.log('case-analytics.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
