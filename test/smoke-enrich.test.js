'use strict';
// Checks for row G4: the V3/V5 value checks of the smoke run (pure, on made-up results) and readiness of a text-only case.
const test = require('node:test');
const assert = require('node:assert');
const M = require('../smoke');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');
const { buildReadiness } = require('../cases');

const tbl = (id, cols, rows) => ({ id, title: id, kind: 'table', cols, rows });
const base = { mode: 'v2', notes: [], sections: [tbl('overview', ['Case', 'N'], [['p1', 0]])] };
const high = (o = {}) => ({ mode: 'v3', notes: [], sections: [tbl('overview', ['Case', 'N', 'Added'], [['p1', o.n || 0, 1]]), tbl('enriched', ['Case', 'Code (enriched)', 'Date'], [['p1', 'c1', o.d || null]])] });
const opts = { asOf: '2026-03-01', ids: ['p1'] };

test('a good V3 or V5 result passes; changed source rows, dates and a missing section are reported', () => {
  assert.deepStrictEqual(M.enrichProblems(base, high(), opts), []);
  assert.match(M.enrichProblems(base, high({ n: 5 }), opts).join(), /source section overview changed/);
  assert.match(M.enrichProblems(base, high({ d: '2020-01-01' }), opts).join(), /V3 shows a date/);
  assert.deepStrictEqual(M.enrichProblems(base, { ...high({ d: '2020-01-01' }), mode: 'v5' }, opts), []);
  assert.match(M.enrichProblems(base, { ...high({ d: '2027-01-01' }), mode: 'v5' }, opts).join(), /after the as-of date/);
  assert.match(M.enrichProblems(base, { ...base, mode: 'v3' }, opts).join(), /no enriched section/);
});

test('enriched codes must be exactly those of the usable decisions', () => {
  const e = (code, o = {}) => ({ enrichment: { status: 'approved', assertion: 'confirmed', system: 's', code, ...o } });
  assert.deepStrictEqual(M.decidedCodes([e('b'), e('a'), e('a'), e('x', { status: 'proposed' }), e('y', { assertion: 'negated' }), { enrichment: null }]), ['a', 'b']);
  assert.deepStrictEqual(M.enrichedCodeProblems(high(), 'p1', ['c1']), []);
  assert.match(M.enrichedCodeProblems(high(), 'p1', ['c2']).join(), /expected \[c2\]/);
});

test('decisions come only from the demo dictionary', () => {
  assert.strictEqual(M.dictDecision('dx', T.CONDITIONS.asthma.display.toLowerCase()).code, T.CONDITIONS.asthma.code);
  assert.strictEqual(M.dictDecision('dx', 'something unknown'), null);
});

test('readiness of a text-only case: V3 is ready for analytics that declare enrichment, V5 is not', () => {
  const eng = E.createEngine({ getPool: () => null }); C.registerAll(eng);
  const rd = buildReadiness(eng.list(), E.MODES, [{ key: 'k', found: true, v1: true, v2: false, v3: true, v4: false, v5: false }]);
  const of = (m, id) => rd[m].find(x => x.id === id);
  assert.deepStrictEqual([of('v3', 'problem-list').ok, of('v5', 'problem-list').ok, of('v2', 'problem-list').ok], [true, false, false]);
  assert.strictEqual(of('v3', 'encounter-history').offered, false);
});
