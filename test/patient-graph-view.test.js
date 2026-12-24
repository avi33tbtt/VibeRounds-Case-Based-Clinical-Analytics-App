'use strict';
// TASKS.md B2: canvas view of the patient graph. Pure helpers, and the component driven through a small fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const T = require('../terminology');
const G = require('../patient-graph');
const V = require('../patient-graph-view');
const { shapeDetail } = require('../explorer');

const graph = () => G.build(shapeDetail({
  conditions: [{ code: '44054006', display: 'DM2', date: '2020-05-01' }, { code: 'Z', display: 'Other', date: null }],
  medications: [{ code: '861007', display: 'Metformin', date: '2020-05-01' }],
  procedures: [{ code: 'P', display: 'Lone procedure', date: null }],
}, { scope: 'batch:d', id: 'p1', batch: 'd' }), T);

function fakeHost() {
  const el = () => {
    const e = { children: [], style: {}, attrs: {}, on: {}, textContent: '', clientWidth: 800, clientHeight: 480,
      appendChild(c) { c.parentNode = e; e.children.push(c); return c; }, removeChild(c) { e.children.splice(e.children.indexOf(c), 1); },
      get firstChild() { return e.children[0]; }, setAttribute(k, v) { e.attrs[k] = v; }, addEventListener(t, f) { e.on[t] = f; },
      getBoundingClientRect: () => ({ left: 0, top: 0 }) };
    return e;
  };
  const host = el(); host.ownerDocument = { createElement: el, defaultView: {} };
  return host;
}
const all = e => [e, ...e.children.flatMap(all)];

test('layout is deterministic, finite, and keeps pinned nodes where they are', () => {
  const g = graph(), a = V.layout(g);
  assert.deepStrictEqual(a, V.layout(g));
  assert.ok(Object.values(a).every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.strictEqual(Object.keys(a).length, g.nodes.length);
  const b = V.layout(g, { positions: { 'medication:metformin': { x: 5, y: 6 } }, pinned: new Set(['medication:metformin']) });
  assert.deepStrictEqual(b['medication:metformin'], { x: 5, y: 6 });
});

test('focus shows the node with its direct neighbours only', () => {
  const g = graph(), f = V.visible(g, 'medication:metformin');
  assert.deepStrictEqual(f.nodes.map(n => n.id).sort(), ['condition:diabetes', 'medication:metformin', 'patient']);
  assert.ok(f.edges.every(e => f.nodes.some(n => n.id === e.a) && f.nodes.some(n => n.id === e.b)));
  assert.strictEqual(V.visible(g, null).nodes.length, g.nodes.length);
  assert.strictEqual(V.visible(g, 'nope').nodes.length, g.nodes.length);
});

test('fit, zoom around a point, and hit test', () => {
  const g = graph(), pos = V.layout(g), view = V.fitView(g.nodes, pos, 800, 480);
  for (const n of g.nodes) { const x = pos[n.id].x * view.k + view.tx, y = pos[n.id].y * view.k + view.ty; assert.ok(x > 0 && x < 800 && y > 0 && y < 480, n.id); }
  const z = V.zoomAt(view, 100, 100, 2);
  assert.ok(Math.abs((100 - view.tx) / view.k - (100 - z.tx) / z.k) < 1e-9, 'the point under the cursor stays put');
  assert.strictEqual(V.zoomAt(view, 0, 0, 1e9).k, 8);
  const p = pos.patient; assert.strictEqual(V.hitTest(g.nodes, pos, view, p.x * view.k + view.tx, p.y * view.k + view.ty), 'patient');
  assert.strictEqual(V.hitTest(g.nodes, pos, view, -500, -500), null);
});

test('component: click selects, drag moves and pins a node, background drag pans, wheel zooms, double-click focuses, reset undoes', () => {
  const host = fakeHost(), c = V.create(host, graph()), S = c.state, id = 'medication:metformin';
  const screen = () => ({ clientX: S.pos[id].x * S.view.k + S.view.tx, clientY: S.pos[id].y * S.view.k + S.view.ty });
  const fire = (t, ev) => c.canvas.on[t]({ pointerId: 1, button: 0, preventDefault() {}, ...ev });
  const text = () => all(host).map(e => e.textContent).join('\n');
  fire('pointerdown', screen()); fire('pointerup', {});
  assert.strictEqual(S.selected, id); assert.match(text(), /treated by/); assert.match(text(), /timing only/);
  fire('pointermove', screen()); assert.strictEqual(S.hover, id);
  const was = { ...S.pos[id] }, from = screen();
  fire('pointerdown', from); fire('pointermove', { clientX: from.clientX + 40, clientY: from.clientY }); fire('pointerup', {});
  assert.ok(S.pos[id].x > was.x && S.pinned.has(id));
  const tx = S.view.tx;
  fire('pointerdown', { clientX: -300, clientY: -300 }); fire('pointermove', { clientX: -270, clientY: -300 }); fire('pointerup', {});
  assert.strictEqual(S.view.tx, tx + 30);
  const k = S.view.k; fire('wheel', { clientX: 10, clientY: 10, deltaY: -200 }); assert.ok(S.view.k > k);
  fire('dblclick', screen()); assert.strictEqual(S.focus, id); assert.match(text(), /focused on/);
  c.reset(); assert.deepStrictEqual([S.focus, S.selected, S.pinned.size], [null, null, 0]);
  c.destroy(); assert.strictEqual(host.children.length, 0);
});

test('safe by construction and loaded by the page after the data module', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'patient-graph-view.js'), 'utf8');
  assert.doesNotMatch(src, /innerHTML|localStorage|fetch\(|https?:\/\//);
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(html.indexOf('src="/patient-graph.js"') < html.indexOf('src="/patient-graph-view.js"'));
});

test('active only hides inactive conditions and drugs with their links; unstated status and other types stay', () => {
  const g = G.build(shapeDetail({
    conditions: [{ code: '44054006', display: 'DM2', status: 'resolved' }, { code: 'Z', display: 'Other' }],
    medications: [{ code: '861007', display: 'Metformin', status: 'stopped' }, { code: '861007', display: 'Metformin', status: 'active' }],
    procedures: [{ code: 'P', display: 'Lone procedure' }],
  }, { scope: 'batch:d', id: 'p1', batch: 'd' }), T);
  const f = V.filtered(g, { activeOnly: true }), ids = f.nodes.map(n => n.id);
  assert.ok(!ids.includes('condition:diabetes'));
  assert.strictEqual(ids.length, g.nodes.length - 1);
  assert.ok(ids.includes('medication:metformin'));
  assert.ok(f.edges.every(e => ids.includes(e.a) && ids.includes(e.b)));
  assert.strictEqual(V.filtered(g).nodes.length, g.nodes.length);

  const host = fakeHost(), view = V.create(host, g), pick = all(host).find(e => e.className === 'pgraph-status');
  pick.value = 'active'; pick.on.change();
  assert.strictEqual(view.state.activeOnly, true);
  view.reset();
  assert.strictEqual(view.state.activeOnly, false); assert.strictEqual(pick.value, 'all');
});
