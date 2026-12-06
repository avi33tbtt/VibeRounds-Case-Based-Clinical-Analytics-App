'use strict';
// TASKS.md B5: size limits, relation names and untrusted text in the patient graph.
const test = require('node:test');
const assert = require('node:assert');
const T = require('../terminology');
const G = require('../patient-graph');
const V = require('../patient-graph-view');
const { shapeDetail, MAX_ROWS } = require('../explorer');

const ctx = { scope: 'batch:d', id: 'p1', batch: 'd' };

test('layout rounds shrink as the graph grows, so the work stays bounded', () => {
  assert.strictEqual(V.iterationsFor(1), 260); assert.strictEqual(V.iterationsFor(100), 260);
  assert.ok(V.iterationsFor(1200) < 60); assert.strictEqual(V.iterationsFor(4000), 20);
  for (const n of [500, 1000, 1500]) assert.ok(V.iterationsFor(n) * n * (n - 1) / 2 <= 3e7, String(n));
});

test('a record at the server limit builds with capped timing links and lays out with finite positions', () => {
  const many = p => Array.from({ length: MAX_ROWS + 1 }, (_, i) => ({ code: p + i, display: p + i, date: '2020-01-' + String(i % 28 + 1).padStart(2, '0') }));
  const g = G.build(shapeDetail({ conditions: many('c'), labs: many('l') }, ctx), T);
  assert.strictEqual(g.nodes.length, 1 + 2 * MAX_ROWS);
  assert.strictEqual(g.edges.filter(e => e.basis === 'co_timing').length, G.MAX_CO_LINKS);
  assert.ok(g.truncated.coLinks && g.truncated.conditions); assert.ok(g.notes.some(n => /not complete/.test(n)));
  const pos = V.layout(g, { iterations: 2 });
  assert.ok(Object.values(pos).every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('every relation type in the terminology has a readable name in the view', () => {
  for (const r of T.RELATIONS) {
    const g = { nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ a: 'a', b: 'b', type: r.type, basis: 'terminology', source: r.source }] };
    assert.ok(!V.describeLinks(g, 'a')[0].includes('_'), r.type);
  }
});

test('record text stays text, and broken rows are skipped', () => {
  const g = G.build({ patient: { id: 'p1' }, conditions: [null, 5, {}, { display: '<img src=x onerror=alert(1)>', date: 'not a date' }], encounters: [{}] }, T);
  const n = g.nodes.find(x => x.kind === 'condition');
  assert.strictEqual(n.label, '<img src=x onerror=alert(1)>'); assert.strictEqual(n.first, null);
  assert.deepStrictEqual(g.nodes.map(x => x.kind), ['patient', 'condition', 'encounter']);
});
