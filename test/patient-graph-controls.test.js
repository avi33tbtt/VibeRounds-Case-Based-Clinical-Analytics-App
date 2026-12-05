'use strict';
// TASKS.md B4: filters, downloads, keyboard and touch behaviour of the patient graph view.
const test = require('node:test');
const assert = require('node:assert');
const T = require('../terminology');
const G = require('../patient-graph');
const V = require('../patient-graph-view');
const { shapeDetail } = require('../explorer');

const graph = () => G.build(shapeDetail({
  conditions: [{ code: '44054006', display: 'DM2', date: '2020-05-01' }],
  medications: [{ code: '861007', display: 'Metformin', date: '2020-05-01' }],
  encounters: [{ class: 'AMB', type: 'Visit', start: '2020-05-01' }],
}, { scope: 'batch:d', id: 'p1', batch: 'd' }), T);

function boot() {
  const saved = [];
  const el = tag => {
    const e = { tag, children: [], style: {}, attrs: {}, on: {}, textContent: '', clientWidth: 400, clientHeight: 300,
      appendChild(c) { c.parentNode = e; e.children.push(c); return c; }, removeChild(c) { e.children.splice(e.children.indexOf(c), 1); },
      get firstChild() { return e.children[0]; }, setAttribute(k, v) { e.attrs[k] = v; }, addEventListener(t, f) { e.on[t] = f; }, getBoundingClientRect: () => ({ left: 0, top: 0 }),
      click() { if (e.tag === 'a') saved.push({ name: e.download, url: e.href }); else if (e.on.click) e.on.click(); } };
    return e;
  };
  const blobs = [], host = el('div');
  host.ownerDocument = { createElement: el, defaultView: { Blob: class { constructor(p, o) { this.text = p.join(''); this.type = o.type; } }, URL: { createObjectURL: b => 'blob:' + blobs.push(b), revokeObjectURL() {} } } };
  const c = V.create(host, graph()), all = e => [e, ...e.children.flatMap(all)];
  const button = t => all(host).find(e => e.tag === 'button' && e.textContent === t);
  const box = text => all(host).find(e => e.tag === 'label' && e.children.some(x => x.textContent === text)).children[0];
  const toggle = (text, on) => { const b = box(text); b.checked = on; b.on.change(); };
  const key = k => { const ev = { key: k, prevented: false, stopped: false, preventDefault() { ev.prevented = true; }, stopPropagation() { ev.stopped = true; } }; c.canvas.on.keydown(ev); return ev; };
  const text = () => all(host).map(e => e.textContent).join('\n');
  return { c, S: c.state, saved, blobs, button, box, toggle, key, text };
}

test('filtered() drops hidden node types, their links, and hidden link types', () => {
  const g = graph(), f = V.filtered(g, { hiddenKinds: new Set(['encounter']), hiddenBases: new Set(['record']) });
  assert.ok(!f.nodes.some(n => n.kind === 'encounter'));
  assert.deepStrictEqual([...new Set(f.edges.map(e => e.basis))].sort(), ['co_timing', 'terminology']);
  assert.ok(f.edges.every(e => !e.a.startsWith('encounter') && !e.b.startsWith('encounter')));
});

test('tick boxes filter the view, drop a hidden selection, and Reset layout shows everything again', () => {
  const t = boot();
  t.c.focus('medication:metformin');
  t.toggle('drug', false);
  assert.deepStrictEqual([t.S.focus, t.S.selected], [null, null]); assert.match(t.text(), /3 nodes/);
  for (const k of ['patient', 'condition', 'encounter']) t.toggle(k, false);
  assert.match(t.text(), /Every node type is hidden/);
  t.button('Reset layout').click();
  assert.strictEqual(t.box('drug').checked, true); assert.match(t.text(), /4 nodes/);
  t.toggle('known relations', false); t.c.select('condition:diabetes');
  assert.doesNotMatch(t.text(), /treated by/);
});

test('Download JSON saves what is shown, with the filters, under the patient name', () => {
  const t = boot();
  t.toggle('encounter', false); t.button('Download JSON').click();
  assert.strictEqual(t.saved[0].name, 'patient-graph-p1.json');
  const out = JSON.parse(t.blobs[0].text);
  assert.deepStrictEqual([out.format, out.version, out.patient.id, out.filters.hiddenNodeTypes], ['viberounds-patient-graph', 1, 'p1', ['encounter']]);
  assert.strictEqual(out.nodes.length, 3); assert.ok(out.edges.every(e => !e.id.includes('encounter')));
});

test('Download PNG saves the canvas', () => {
  const t = boot(), drawn = [];
  const ctx = new Proxy({}, { get: (o, k) => (k === 'measureText' ? s => ({ width: s.length * 6 }) : k in o ? o[k] : (...a) => { if (k === 'fillText') drawn.push(a[0]); }) });
  t.c.canvas.getContext = () => ctx; t.c.canvas.toBlob = done => done({ png: true });
  t.button('Download PNG').click();
  assert.strictEqual(t.saved[0].name, 'patient-graph-p1.png'); assert.ok(drawn.some(s => /not for clinical use/.test(s)));
});

test('keyboard: step, focus, pan, zoom, and Escape only while there is something to clear', () => {
  const t = boot();
  t.key('n'); assert.strictEqual(t.S.selected, 'patient'); t.key('n'); assert.strictEqual(t.S.selected, 'condition:diabetes'); t.key('p'); assert.strictEqual(t.S.selected, 'patient');
  t.key('n'); t.key('Enter'); assert.strictEqual(t.S.focus, 'condition:diabetes');
  const { tx, k } = t.S.view; t.key('ArrowLeft'); assert.strictEqual(t.S.view.tx, tx + 40); t.key('+'); assert.ok(t.S.view.k > k);
  assert.ok(t.key('Escape').stopped); assert.strictEqual(t.S.focus, null); assert.ok(t.key('Escape').stopped); assert.strictEqual(t.S.selected, null);
  const last = t.key('Escape'); assert.deepStrictEqual([last.stopped, last.prevented], [false, false]);
  assert.strictEqual(t.key('Tab').prevented, false);
});

test('touch: two fingers zoom without selecting or moving a node; a near tap still hits', () => {
  const t = boot(), fire = (type, id, x, y) => t.c.canvas.on[type]({ pointerId: id, button: 0, pointerType: 'touch', clientX: x, clientY: y });
  const k = t.S.view.k;
  fire('pointerdown', 1, 100, 150); fire('pointerdown', 2, 200, 150); fire('pointermove', 2, 300, 150);
  assert.ok(Math.abs(t.S.view.k - k * 2) < 1e-9);
  fire('pointerup', 2, 300, 150); fire('pointerup', 1, 100, 150);
  assert.deepStrictEqual([t.S.selected, t.S.pinned.size, t.S.pointers.size, t.S.pinch], [null, 0, 0, null]);
  t.c.fit(); const p = t.S.pos.patient, x = p.x * t.S.view.k + t.S.view.tx, y = p.y * t.S.view.k + t.S.view.ty;
  fire('pointerdown', 3, x, y); fire('pointerup', 3, x, y); assert.strictEqual(t.S.selected, 'patient');
});

test('labels near an edge are pulled inside; off-screen ones stay with their node', () => {
  assert.strictEqual(V.labelX(10, 100, 400), 54); assert.strictEqual(V.labelX(395, 100, 400), 346);
  assert.strictEqual(V.labelX(200, 100, 400), 200); assert.strictEqual(V.labelX(-30, 100, 400), -30);
});
