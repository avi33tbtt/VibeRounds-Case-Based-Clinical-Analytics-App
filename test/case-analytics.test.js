'use strict';
// Checks for row D1a: mode rules, Provider contract, analytic shape and Result shape (all pure; no database).
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const M = require('../case-analytics');

const analytic = { id: 'snapshot', title: 'Case snapshot', v1() {}, v3() {}, v4() {} };
const provider = { id: 'templates', kind: 'template', label: 'Templates', version: '1', dataEgress: 'none', supports() { return { ok: true, reasons: [] }; }, run() {} };
const result = () => ({ provider: 'templates', runId: 'run-1', mode: 'v4', scope: { cases: ['p1', 'p2'], asOf: '2026-01-31' },
  sections: [{ id: 'a', title: 'A', kind: 'table', cols: ['x', 'y'], rows: [[1, 2], [3, 4]] }, { id: 'b', title: 'B', kind: 'text', text: 'ok' }],
  notes: ['n'], evidence: [{ resource: 'Condition', id: 'c1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });

test('self-test passes when the module is run directly', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'case-analytics.js'), '--selftest'], { encoding: 'utf8' });
  assert.match(out, /all checks passed/);
});

test('the internal function map is the cohort map: V2 runs v3, V5 runs v4', () => {
  assert.deepStrictEqual(M.FN, { v1: 'v1', v2: 'v3', v3: 'v3', v4: 'v4', v5: 'v4' });
  assert.deepStrictEqual(M.MODES, ['v1', 'v2', 'v3', 'v4', 'v5']);
});

test('a missing mode is V2; V1, V2 and V4 parse to their function', () => {
  for (const v of [undefined, null]) assert.deepStrictEqual(M.parseMode(v), { mode: 'v2', fn: 'v3', status: 200 });
  assert.strictEqual(M.parseMode('v1').fn, 'v1');
  assert.strictEqual(M.parseMode('v4').fn, 'v4');
  assert.strictEqual(M.parseMode('v4').enriched, false);
});

test('an unknown mode is refused with 400 and no mode comes back', () => {
  for (const v of ['v9', 'V2', '', ' v2', 'v2 ', 2, true, {}, [], 'v2\n']) {
    const r = M.parseMode(v);
    assert.strictEqual(r.status, 400, JSON.stringify(v));
    assert.strictEqual(r.mode, undefined, JSON.stringify(v));
    assert.ok(r.error, JSON.stringify(v));
  }
});

test('V3 and V5 are refused by parseMode and offered only by an analytic that declares `enrich` (G3a2)', () => {
  for (const v of ['v3', 'v5']) {
    const r = M.parseMode(v);
    assert.strictEqual(r.status, 400);
    assert.match(r.error, /not available yet/);
    assert.strictEqual(r.mode, undefined);
  }
  assert.match(M.parseMode('v9').error, /v1, v2, v4/, 'the allowed list names only the offered modes');
  assert.deepStrictEqual(M.modesOf(analytic), ['v1', 'v2', 'v4']);
  assert.deepStrictEqual(M.modesOf({ ...analytic, enrich: ['dx'] }), ['v1', 'v2', 'v3', 'v4', 'v5']);
  assert.strictEqual(M.parseMode('v5', true).status, 200);
});

test('modesOf follows the functions an analytic has, and `only`', () => {
  assert.deepStrictEqual(M.modesOf({ id: 'x', title: 'x', v4() {} }), ['v4']);
  assert.deepStrictEqual(M.modesOf({ id: 'x', title: 'x', v1() {} }), ['v1']);
  assert.deepStrictEqual(M.modesOf({ id: 'x', title: 'x', v3() {} }), ['v2']);
  assert.deepStrictEqual(M.modesOf({ ...analytic, only: ['v4'] }), ['v4']);
  assert.strictEqual(M.hasMode(analytic, 'v9'), false);
  assert.strictEqual(M.hasMode(null, 'v1'), false);
});

test('validateAnalytic accepts a good analytic and refuses broken ones', () => {
  assert.ok(M.validateAnalytic(analytic).ok);
  for (const b of [null, [], {}, { ...analytic, id: 'has space' }, { ...analytic, id: 'x'.repeat(65) }, { ...analytic, title: '' },
    { id: 'x', title: 'x' }, { ...analytic, v1: 'text' }, { ...analytic, only: 'v1' }, { ...analytic, only: ['v9'] }, { ...analytic, only: ['v3'] }]) {
    assert.strictEqual(M.validateAnalytic(b).ok, false, JSON.stringify(b));
  }
});

test('validateProvider checks fields and the egress honesty rules', () => {
  assert.ok(M.validateProvider(provider).ok);
  assert.ok(M.validateProvider({ ...provider, kind: 'llm', dataEgress: 'case-data' }).ok);
  assert.ok(M.validateProvider({ ...provider, kind: 'llm', dataEgress: 'query-only' }).ok);
  assert.ok(M.validateProvider({ ...provider, kind: 'library', dataEgress: 'declared' }).ok);
  for (const b of [null, { ...provider, id: 'a b' }, { ...provider, kind: 'plugin' }, { ...provider, label: ' ' }, { ...provider, version: '' },
    { ...provider, dataEgress: 'maybe' }, { ...provider, dataEgress: undefined }, { ...provider, run: undefined }, { ...provider, supports: 'yes' }]) {
    assert.strictEqual(M.validateProvider(b).ok, false, JSON.stringify(b));
  }
  assert.strictEqual(M.validateProvider({ ...provider, dataEgress: 'case-data' }).ok, false, 'a template cannot send data out');
  assert.strictEqual(M.validateProvider({ ...provider, kind: 'llm', dataEgress: 'none' }).ok, false, 'an llm provider cannot claim none');
});

test('validateResult accepts a good Result, including an LLM-style egress block', () => {
  const r = result();
  assert.ok(M.validateResult(r).ok, M.validateResult(r).errors.join('; '));
  assert.ok(M.validateResult({ ...r, scope: { cases: ['p1'] } }).ok, 'asOf is optional');
  assert.ok(M.validateResult({ ...r, scope: { cases: ['p1'], asOf: null } }).ok);
  assert.ok(M.validateResult({ ...r, egress: { sent: true, categories: ['conditions'], bytes: 120, payloadHash: 'f'.repeat(64) } }).ok);
  for (const kind of ['table', 'series', 'timeline', 'text', 'graph']) {
    const s = kind === 'table' ? { id: 's', title: 'S', kind, cols: ['a'], rows: [] } : kind === 'text' ? { id: 's', title: 'S', kind, text: '' } : { id: 's', title: 'S', kind };
    assert.ok(M.validateResult({ ...r, sections: [s] }).ok, kind);
  }
});

test('validateResult refuses each kind of broken Result', () => {
  const r = result(), s0 = r.sections[0];
  const bads = {
    'no provider': { ...r, provider: '' }, 'runId not text': { ...r, runId: 7 }, 'bad mode': { ...r, mode: 'v9' },
    'no cases': { ...r, scope: { cases: [] } }, 'case id not text': { ...r, scope: { cases: [5] } }, 'impossible asOf': { ...r, scope: { cases: ['p1'], asOf: '2026-02-30' } },
    'asOf format': { ...r, scope: { cases: ['p1'], asOf: '2026-2-3' } }, 'sections not a list': { ...r, sections: {} }, 'unknown section kind': { ...r, sections: [{ ...s0, kind: 'pie' }] },
    'repeated section id': { ...r, sections: [s0, s0] }, 'ragged row': { ...r, sections: [{ ...s0, rows: [[1]] }] }, 'row not a list': { ...r, sections: [{ ...s0, rows: ['x'] }] },
    'no cols': { ...r, sections: [{ ...s0, cols: [] }] }, 'text without text': { ...r, sections: [{ id: 't', title: 'T', kind: 'text' }] },
    'note not text': { ...r, notes: [1] }, 'evidence without id': { ...r, evidence: [{ resource: 'Condition' }] }, 'evidence not object': { ...r, evidence: ['Condition/c1'] },
    'negative bytes': { ...r, egress: { sent: false, categories: [], bytes: -1, payloadHash: null } }, 'fractional bytes': { ...r, egress: { sent: false, categories: [], bytes: 1.5, payloadHash: null } },
    'sent with nothing listed': { ...r, egress: { sent: true, categories: [], bytes: 5, payloadHash: null } }, 'sent with zero bytes': { ...r, egress: { sent: true, categories: ['x'], bytes: 0, payloadHash: null } },
    'not sent but bytes': { ...r, egress: { sent: false, categories: [], bytes: 3, payloadHash: null } }, 'not sent but categories': { ...r, egress: { sent: false, categories: ['x'], bytes: 0, payloadHash: null } },
    'short hash': { ...r, egress: { sent: false, categories: [], bytes: 0, payloadHash: 'abc' } }, 'no egress': { ...r, egress: undefined }, 'null': null, 'array': [],
  };
  for (const [name, b] of Object.entries(bads)) assert.strictEqual(M.validateResult(b).ok, false, name);
});

test('the payload hash must be exactly 64 lower-case hex characters', () => {
  const withHash = h => ({ ...result(), egress: { sent: true, categories: ['conditions'], bytes: 9, payloadHash: h } });
  assert.ok(M.validateResult(withHash('a'.repeat(64))).ok);
  for (const h of ['a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), '', 5]) assert.strictEqual(M.validateResult(withHash(h)).ok, false, String(h));
});

test('validateResult reports every problem it finds, not just the first', () => {
  const v = M.validateResult({ ...result(), provider: '', mode: 'v9', notes: 'x' });
  assert.strictEqual(v.ok, false);
  assert.ok(v.errors.length >= 3, v.errors.join('; '));
});

// ---- D11a1: `enriched` on a table section ----
test('D11a1 validateResult: enriched is one reference list per row and never on a row that also has drill', () => {
  const { validateResult } = require('../case-analytics'), r = (e, d) => ({ provider: 'p', runId: 'r', mode: 'v3', scope: { cases: ['p1'], asOf: null }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
    sections: [{ id: 'a', title: 't', kind: 'table', cols: ['x'], rows: [['1'], ['2']], ...(d ? { drill: d } : {}), enriched: e }] }), ref = id => ({ resource: 'Condition', id });
  assert.ok(validateResult(r([[], [ref('b')]], [[ref('a')], []])).ok);
  assert.ok(!validateResult(r([[ref('z')], [ref('b')]], [[ref('a')], []])).ok);
  assert.ok(!validateResult(r([[]])).ok); assert.ok(!validateResult(r([[], [{ resource: 'Condition' }]])).ok);
});
