'use strict';
// Checks for row H2b3c: window.drawSection(section, host) draws series and timeline sections with the Output drawers.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['outFile', 'outFileMsg', 'outDownload', 'outMsg', 'outHead', 'outMeta', 'outEgress', 'outToggleAll', 'outNotes', 'outSections'];

function mk(tag) {
  const cls = new Set();
  return { tag, value: '', textContent: '', className: '', disabled: false, children: [], attrs: {}, listeners: {}, type: '', cls,
    classList: { toggle(c, on) { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); }, add(...c) { c.forEach(x => cls.add(x)); }, remove(...c) { c.forEach(x => cls.delete(x)); }, contains: c => cls.has(c) },
    setAttribute(k, x) { this.attrs[k] = x; }, appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
    get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); } };
}
const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
const texts = n => walk(n).filter(x => x.textContent !== '' && x.children.length === 0).map(x => x.textContent);

function boot() {
  const els = {}; for (const id of IDS) els[id] = mk('div');
  const doc = { l: [], getElementById: id => els[id], createElement: t => mk(t), createElementNS: (ns, t) => mk(t), addEventListener(t, f) { doc.l.push([t, f]); } };
  const sb = { document: doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, location: { hash: '', assign() {} }, fetch: async () => ({}), Blob: class {}, URL: { createObjectURL() { return 'blob:x'; }, revokeObjectURL() {} } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $; this.setBadge = setBadge;', sb);
  for (const code of scripts.filter(x => x.includes('showOutput'))) vm.runInContext(code, sb);
  return { sb, draw: (s, h) => sb.window.drawSection(s, h) };
}
const tl = () => ({ kind: 'timeline', title: 'Pathway', asOf: '2025-12-31', lanes: [{ name: 'First recorded', events: [{ date: '2020-01-05', label: 'A' }, { date: '2021-03-01', label: 'B' }] }, { name: 'First prescribed', events: [{ date: '2020-06-01', label: 'C' }] }] });
const ser = () => ({ kind: 'series', title: 'S', chart: 'line', xLabel: 'x', yLabel: 'y', series: [{ name: 'one', points: [{ x: 1, y: 2 }, { x: 2, y: 4 }] }] });

test('static: drawSection is exposed once inside the Output markers, text only', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:output -->'), index.indexOf('<!-- END:output -->'));
  assert.strictEqual((block.match(/window\.drawSection\s*=/g) || []).length, 1);
  assert.doesNotMatch(block, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|eval\(|document\.write/);
});

test('timeline: drawn into the given host, true returned, same SVG as the Output tab', () => {
  const { draw } = boot(); const host = mk('div');
  assert.strictEqual(draw(tl(), host), true);
  const svg = walk(host).find(x => x.tag === 'svg');
  assert.ok(svg); assert.strictEqual(svg.attrs['aria-label'], 'Pathway (swimlane)');
  assert.strictEqual(walk(svg).filter(x => x.tag === 'circle').length, 3);
});

test('series: drawn into the given host, true returned', () => {
  const { draw } = boot(); const host = mk('div');
  assert.strictEqual(draw(ser(), host), true);
  assert.ok(walk(host).some(x => x.tag === 'svg'));
});

test('other kinds and bad input: false, nothing drawn, no throw', () => {
  const { draw } = boot();
  for (const s of [{ kind: 'table', title: 't', cols: ['a'], rows: [] }, { kind: 'text', text: 'x' }, { kind: 'graph' }, null, undefined, 'x', {}]) {
    const host = mk('div'); assert.strictEqual(draw(s, host), false); assert.strictEqual(host.children.length, 0);
  }
  assert.strictEqual(draw(tl(), null), false); assert.strictEqual(draw(tl(), {}), false);
});

test('markup in lane names and labels stays text; bad dates are counted, not drawn', () => {
  const { draw } = boot(); const host = mk('div');
  const s = tl(); s.lanes[0].name = '<b>x</b>'; s.lanes[0].events.push({ date: '2020-02-30', label: 'bad' });
  assert.strictEqual(draw(s, host), true);
  assert.ok(texts(host).some(t => t.includes('<b>x</b>')));
  assert.ok(texts(host).some(t => /1 event\(s\) without a valid date not drawn/.test(t)));
});

test('Output tab still draws a timeline section as before', () => {
  const { sb } = boot();
  const r = { provider: 'p', mode: 'v4', scope: { cases: ['batch:x/p1'] }, sections: [tl()], notes: [], evidence: [], egress: { sent: false } };
  assert.strictEqual(sb.window.showOutput(r), true);
  const list = sb.document.getElementById('outSections');
  assert.ok(walk(list).some(x => x.tag === 'svg'));
});
