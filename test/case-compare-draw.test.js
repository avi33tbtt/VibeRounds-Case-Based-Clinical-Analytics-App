'use strict';
// Checks for row H2b3d: the Compare tab draws the two cases side by side from `views`, marks events present in one case only, and re-runs on a mode change.
// window.drawSection is a recording stub here; the real drawers are tested in output-draw.test.js (H2b3c).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const mine = scripts.find(x => x.includes('compare-cases'));
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const CAT = { success: true, analytics: [{ id: 'problem-list', title: 'Problems', modes: ['v1', 'v2', 'v4'] }, { id: 'case-pathway', title: 'Pathway', modes: ['v4'] }] };
const RES = { success: true, result: { mode: 'v2', a: 'CASE-1', b: 'CASE-2', notes: ['A note.'], differences: [{ mode: 'v4', ready: ['CASE-1'], notReady: ['CASE-2'] }], tables: [
  { id: 'problems', title: 'Problems', cols: ['Code', 'Records'], keyCols: ['Code'], onlyA: [['c2', 1]], onlyB: [['<b>c3</b>', 1]], changed: [{ key: ['c1'], cells: [{ col: 'Records', a: 2, b: 3 }] }], same: 4 }] } };

async function boot(compare = async () => reply(200, RES), basket = ['batch:demo/p1', 'batch:demo/p2']) {
  const mk = () => ({ style: {}, value: '', textContent: '', className: '', disabled: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of ['ccA', 'ccB', 'ccId', 'ccMode', 'ccRun', 'ccMsg', 'ccOut']) els[id] = mk();
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const drawn = [], calls = [], sb = { window: { drawSection: (sec, host) => { drawn.push(sec); host.drawn = sec; return true; } }, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class {},
    fetch: async (p, init = {}) => { calls.push({ path: p, body: init.body ? JSON.parse(init.body) : undefined }); return /catalog/.test(p) ? reply(200, CAT) : compare(); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine, sb);
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') f();
  await tick(); await tick();
  const change = async basketNow => { vm.runInContext(`S.basket = ${JSON.stringify(basketNow)};`, sb); sb.document.dispatchEvent({ type: 'basket-changed' }); await tick(); await tick(); };
  return { els, calls, drawn, sb, tick, change, click: async () => { await els.ccRun.fire('click'); await tick(); }, out: () => texts(els.ccOut).join('\n') };
}


const lane = (name, events) => ({ name, events });
const VIEWS = { timelines: [
  { alias: 'CASE-1', section: { id: 'timeline-case-1', title: 'CASE-1: dated records', kind: 'timeline', lanes: [lane('Problems', [{ date: '2020-01-01', label: 'Asthma' }, { date: '2021-02-02', label: 'Gout' }]), lane('Drugs', [{ date: '2020-03-03', label: 'X' }])] } },
  { alias: 'CASE-2', section: { id: 'timeline-case-2', title: 'CASE-2: dated records', kind: 'timeline', lanes: [lane('Problems', [{ date: '2020-01-01', label: 'Asthma' }]), lane('Drugs', [{ date: '2020-03-04', label: '<i>X</i>' }])] } }], notes: ['Drawing note.'] };
const withViews = views => ({ success: true, result: { ...RES.result, views } });

test('static: the Compare script draws only through window.drawSection, text only, no storage', () => {
  assert.match(mine, /window\.drawSection\(/);
  assert.doesNotMatch(mine, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|eval\(|document\.write/);
});

test('two columns, one per case, each drawn from its section on the same lanes', async () => {
  const b = await boot(async () => reply(200, withViews(VIEWS))); await b.click();
  assert.strictEqual(b.drawn.length, 2);
  assert.deepStrictEqual(b.drawn.map(s => s.title), ['CASE-1: dated records', 'CASE-2: dated records']);
  assert.deepStrictEqual(b.drawn.map(s => s.lanes.map(l => l.name)), [['Problems', 'Drugs'], ['Problems', 'Drugs']]);
  assert.match(b.out(), /Drawing note\./);
});

test('events in one case only are marked in the drawing and listed as text; shared events are not', async () => {
  const b = await boot(async () => reply(200, withViews(VIEWS))); await b.click();
  const [a, c] = b.drawn;
  assert.deepStrictEqual(a.lanes[0].events.map(e => e.label), ['Asthma', 'Gout (not in the other case)']);
  assert.deepStrictEqual(a.lanes[1].events.map(e => e.label), ['X (not in the other case)']);
  assert.deepStrictEqual(c.lanes[0].events.map(e => e.label), ['Asthma']);
  assert.strictEqual(c.lanes[1].events[0].label, '<i>X</i> (not in the other case)');
  const o = b.out();
  assert.match(o, /CASE-1: 2 event\(s\) not in the other case/); assert.match(o, /CASE-2: 1 event\(s\) not in the other case/);
  assert.match(o, /Only here: Problems, 2021-02-02: Gout/); assert.ok(o.includes('<i>X</i>'));
  assert.deepStrictEqual(a.lanes[0].events[0], { date: '2020-01-01', label: 'Asthma' });
});

test('no timelines: nothing drawn, the note is shown, tables still shown', async () => {
  const b = await boot(async () => reply(200, withViews({ timelines: null, notes: ['Nothing to draw.'] }))); await b.click();
  assert.strictEqual(b.drawn.length, 0); assert.match(b.out(), /Nothing to draw\./); assert.match(b.out(), /Problems: 4 the same/);
  const none = await boot(); await none.click(); assert.strictEqual(none.drawn.length, 0); assert.match(none.out(), /Problems: 4 the same/);
});

test('without window.drawSection the tables are still shown and nothing throws', async () => {
  const b = await boot(async () => reply(200, withViews(VIEWS)));
  b.sb.window.drawSection = undefined; await b.click();
  assert.match(b.out(), /Problems: 4 the same/); assert.strictEqual(b.drawn.length, 0);
});

test('a mode change re-runs a comparison that is on screen, with the new mode', async () => {
  const b = await boot(async () => reply(200, withViews(VIEWS))); await b.click();
  assert.strictEqual(b.calls.filter(c => /compare-cases/.test(c.path)).length, 1);
  b.els.ccMode.value = 'v4'; await b.els.ccMode.fire('change'); await b.tick(); await b.tick();
  const runs = b.calls.filter(c => /compare-cases/.test(c.path));
  assert.strictEqual(runs.length, 2); assert.strictEqual(runs[1].body.mode, 'v4');
  assert.strictEqual(b.drawn.length, 4);
});

test('a mode change with nothing on screen does not run; a case change drops without re-running', async () => {
  const b = await boot(async () => reply(200, withViews(VIEWS)));
  b.els.ccMode.value = 'v4'; await b.els.ccMode.fire('change'); await b.tick();
  assert.strictEqual(b.calls.filter(c => /compare-cases/.test(c.path)).length, 0);
  await b.click(); await b.change(['batch:demo/p2', 'batch:demo/p3']); await b.tick();
  assert.strictEqual(b.out(), ''); assert.strictEqual(b.calls.filter(c => /compare-cases/.test(c.path)).length, 1);
});
