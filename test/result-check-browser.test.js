'use strict';
// S34.20c2: the server validateResult test cases (test/case-analytics.test.js) run against result-check-browser.js, plus a side-by-side check with the server function.
const test = require('node:test');
const assert = require('node:assert');
const M = require('../result-check-browser');
const S = require('../case-analytics');
const result = () => ({ provider: 'templates', runId: 'run-1', mode: 'v4', scope: { cases: ['p1', 'p2'], asOf: '2026-01-31' },
  sections: [{ id: 'a', title: 'A', kind: 'table', cols: ['x', 'y'], rows: [[1, 2], [3, 4]] }, { id: 'b', title: 'B', kind: 'text', text: 'ok' }],
  notes: ['n'], evidence: [{ resource: 'Condition', id: 'c1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });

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
  const { validateResult } = M, r = (e, d) => ({ provider: 'p', runId: 'r', mode: 'v3', scope: { cases: ['p1'], asOf: null }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
    sections: [{ id: 'a', title: 't', kind: 'table', cols: ['x'], rows: [['1'], ['2']], ...(d ? { drill: d } : {}), enriched: e }] }), ref = id => ({ resource: 'Condition', id });
  assert.ok(validateResult(r([[], [ref('b')]], [[ref('a')], []])).ok);
  assert.ok(!validateResult(r([[ref('z')], [ref('b')]], [[ref('a')], []])).ok);
  assert.ok(!validateResult(r([[]])).ok); assert.ok(!validateResult(r([[], [{ resource: 'Condition' }]])).ok);
});


test('side by side: the browser check and the server check agree on a set of good and broken Results', () => {
  const r = result(), s0 = r.sections[0], ref = x => ({ resource: 'Condition', id: x });
  const cases = [r, { ...r, provider: '' }, { ...r, mode: 'v9' }, { ...r, scope: { cases: [] } }, { ...r, scope: { cases: ['p1'], asOf: '2026-02-30' } }, { ...r, notes: 'x' }, { ...r, evidence: [{ id: 1 }] },
    { ...r, egress: { sent: true, categories: [], bytes: 0, payloadHash: null } }, { ...r, egress: { sent: false, categories: ['a'], bytes: 3 } }, { ...r, egress: { sent: false, categories: [], bytes: 0, payloadHash: 'z' } },
    { ...r, sections: [{ ...s0, rows: [[1]] }] }, { ...r, sections: [{ ...s0, drill: [[ref('a')], [ref('b')]] }] }, { ...r, sections: [{ ...s0, drill: [[ref('a')]] }] },
    { ...r, sections: [s0, s0] }, { ...r, sections: [{ id: 'x', title: 'X', kind: 'series', chart: 'pie' }] },
    { ...r, sections: [{ id: 'x', title: 'X', kind: 'text', text: 5 }] }, { ...r, sections: [{ ...s0, explain: { rule: 'r', used: -1 } }] }, null, 5, [], {}];
  for (const c of cases) assert.deepStrictEqual(M.validateResult(c), S.validateResult(c));
});

test('an impossible date is a validation error in the browser check (the server check throws a RangeError on it: LATER)', () => {
  const r = result(), tl = d => ({ ...r, sections: [{ id: 'x', title: 'X', kind: 'timeline', lanes: [{ name: 'a', events: [{ date: d, label: 'e' }] }] }] });
  for (const d of ['2020-13-01', '2020-02-30', '2020-00-10', '9999-99-99']) { assert.strictEqual(M.validateResult(tl(d)).ok, false, d); assert.strictEqual(M.validateResult({ ...r, scope: { cases: ['p1'], asOf: d } }).ok, false, d); }
  assert.ok(M.validateResult(tl('2020-02-29')).ok, 'a real leap day is fine');
  assert.throws(() => S.validateResult(tl('2020-13-01')), RangeError);
});

test('loading the browser check makes it the validator of the browser payload builder', () => {
  const P = require('../llm-payload-browser'), r = result();
  const b = P.buildPayload({ feature: 'insights', mode: 'v4', result: { ...r, egress: { sent: false, categories: [], bytes: 0, payloadHash: null } } });
  assert.strictEqual(b.feature, 'insights'); assert.ok(b.payload.sections.length >= 1);
});
