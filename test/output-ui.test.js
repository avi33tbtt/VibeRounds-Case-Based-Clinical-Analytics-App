'use strict';
// Checks for row D8a: Output tab (text and table sections, egress badge, hide/show). The page scripts run against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['outMsg', 'outHead', 'outMeta', 'outEgress', 'outToggleAll', 'outNotes', 'outSections'];

function makeDom() {
  const mk = tag => {
    const e = { tag, value: '', textContent: '', className: '', disabled: false, children: [], attrs: {}, listeners: {}, type: '',
      setAttribute(k, x) { this.attrs[k] = x; }, appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
      get firstChild() { return this.children[0] || null; },
      addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
      click() { for (const f of this.listeners.click || []) f({ preventDefault() {} }); } };
    const cls = new Set();
    e.classList = { toggle(c, on) { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); }, add(c) { cls.add(c); }, remove(c) { cls.delete(c); }, contains: c => cls.has(c) };
    Object.defineProperty(e, 'hiddenCls', { get: () => cls.has('hidden') });
    // setBadge in the shell uses classList.remove('ok','bad') then add: support both
    const origRemove = e.classList.remove; e.classList.remove = (...cs) => cs.forEach(c => origRemove(c));
    e.cls = cls;
    return e;
  };
  const els = {}; for (const id of IDS) els[id] = mk('div');
  els.outHead.cls.add('hidden'); els.outNotes.cls.add('hidden');
  const doc = { l: [], getElementById: id => els[id], createElement: mk, addEventListener(t, f) { doc.l.push([t, f]); },
    dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  return { doc, els };
}
const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
const texts = n => walk(n).filter(x => x.textContent !== '' && x.children.length === 0).map(x => x.textContent);

async function boot() {
  const d = makeDom();
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, location: { hash: '', assign() {} }, fetch: async () => ({}) };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $; this.setBadge = setBadge;', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('showOutput'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  return { d, sb, show: r => sb.window.showOutput(r) };
}
const result = (over = {}) => ({ provider: 'case-analytics', runId: 'r1', mode: 'v2', scope: { cases: ['batch:x/p1'], asOf: null },
  sections: [{ id: 't', title: 'Problems', kind: 'table', cols: ['Code', 'Records'], rows: [['44054006', 3], ['x', null]] }, { id: 'n', title: 'Note', kind: 'text', text: 'Plain <b>text</b>' }],
  notes: ['Demo dictionary'], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, ...over });

test('static: Output sits inside its markers, text only, no storage', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:output -->'), index.indexOf('<!-- END:output -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|eval\(|document\.write/);
  assert.doesNotMatch(block, /fetch\(|api\(/);   // rendering only; no request from this part
});

test('no result: prompt shown, header and notes hidden, bad input is refused', async () => {
  const { d, show } = await boot();
  assert.strictEqual(show(null), false); assert.strictEqual(show({}), false); assert.strictEqual(show({ sections: 'x' }), false);
  assert.strictEqual(d.els.outHead.cls.has('hidden'), true); assert.strictEqual(d.els.outMsg.cls.has('hidden'), false);
  assert.strictEqual(d.els.outSections.children.length, 0);
});

test('table section: header, rows in order, null shown empty, values as text', async () => {
  const { d, show } = await boot();
  assert.strictEqual(show(result()), true);
  const secs = d.els.outSections.children; assert.strictEqual(secs.length, 2);
  const table = walk(secs[0]).find(x => x.tag === 'table');
  const rows = walk(table).filter(x => x.tag === 'tr').map(tr => tr.children.map(c => c.textContent));
  assert.deepStrictEqual(rows, [['Code', 'Records'], ['44054006', '3'], ['x', '']]);
  assert.ok(texts(secs[0]).includes('Problems'));
});

test('text section keeps markup as plain text; notes and meta shown', async () => {
  const { d, show } = await boot();
  show(result({ scope: { cases: ['a', 'b'], asOf: '2026-01-01' }, mode: 'v4' }));
  const pre = walk(d.els.outSections.children[1]).find(x => x.tag === 'pre');
  assert.strictEqual(pre.textContent, 'Plain <b>text</b>');
  assert.deepStrictEqual(d.els.outNotes.children.map(c => c.textContent), ['Demo dictionary']);
  assert.strictEqual(d.els.outNotes.cls.has('hidden'), false);
  assert.strictEqual(d.els.outMeta.textContent, 'case-analytics \u00b7 mode V4 \u00b7 2 case(s) \u00b7 as of 2026-01-01');
});

test('egress badge: none is ok; sent shows categories, bytes, short hash and is flagged', async () => {
  const { d, show } = await boot();
  show(result());
  assert.match(d.els.outEgress.textContent, /egress: none/); assert.strictEqual(d.els.outEgress.cls.has('ok'), true); assert.strictEqual(d.els.outEgress.cls.has('bad'), false);
  show(result({ egress: { sent: true, categories: ['conditions', 'drugs'], bytes: 1234, payloadHash: 'ab'.repeat(32) } }));
  assert.match(d.els.outEgress.textContent, /case data sent \(conditions, drugs; 1234 bytes \u00b7 abababababab\)/);
  assert.strictEqual(d.els.outEgress.cls.has('bad'), true); assert.strictEqual(d.els.outEgress.cls.has('ok'), false);
  show(result());   // back to none: flag cleared
  assert.strictEqual(d.els.outEgress.cls.has('bad'), false);
});

test('hide and show one section, then all', async () => {
  const { d, show } = await boot();
  show(result());
  const [s0, s1] = d.els.outSections.children;
  const btn = x => x.children[0].children[1], bodyOf = x => x.children[1];
  assert.strictEqual(btn(s0).textContent, 'Hide');
  btn(s0).click();
  assert.strictEqual(bodyOf(s0).cls.has('hidden'), true); assert.strictEqual(bodyOf(s1).cls.has('hidden'), false); assert.strictEqual(btn(s0).textContent, 'Show'); assert.strictEqual(btn(s0).attrs['aria-expanded'], 'false');
  d.els.outToggleAll.click();   // one still shown, so hide all
  assert.strictEqual(bodyOf(s1).cls.has('hidden'), true); assert.strictEqual(d.els.outToggleAll.textContent, 'Show all');
  d.els.outToggleAll.click();
  assert.strictEqual(bodyOf(s0).cls.has('hidden'), false); assert.strictEqual(bodyOf(s1).cls.has('hidden'), false); assert.strictEqual(d.els.outToggleAll.textContent, 'Hide all');
});

test('series, timeline and graph sections are listed with a not-drawn-yet note', async () => {
  const { d, show } = await boot();
  show(result({ sections: [{ id: 'a', title: 'Trend', kind: 'series' }, { id: 'b', title: 'Line', kind: 'timeline' }, { id: 'c', title: 'Net', kind: 'graph' }] }));
  const t = d.els.outSections.children.map(s => texts(s).join('|'));
  assert.match(t[0], /series section is drawn by row D8b/); assert.match(t[1], /timeline section is drawn by row D8c/); assert.match(t[2], /graph section is drawn by row D8c/);
});

test('a new result replaces the old one; result-ready event feeds the renderer and S.result', async () => {
  const { d, sb } = await boot();
  d.doc.dispatchEvent({ type: 'result-ready', detail: result() });
  assert.strictEqual(d.els.outSections.children.length, 2); assert.strictEqual(vm.runInContext('S.result.runId', sb), 'r1');
  d.doc.dispatchEvent({ type: 'result-ready', detail: result({ runId: 'r2', sections: [result().sections[1]] }) });
  assert.strictEqual(d.els.outSections.children.length, 1); assert.strictEqual(vm.runInContext('S.result.runId', sb), 'r2');
  d.doc.dispatchEvent({ type: 'result-ready', detail: null });
  assert.strictEqual(d.els.outSections.children.length, 0); assert.strictEqual(d.els.outMsg.cls.has('hidden'), false);
});
