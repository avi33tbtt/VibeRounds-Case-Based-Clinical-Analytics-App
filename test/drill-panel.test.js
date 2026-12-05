'use strict';
// Checks for row IR6c: rows, points and events with references open the source-record panel; stale replies are dropped. Page scripts on a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const part = (a, b) => index.slice(index.indexOf(a), index.indexOf(b));

function boot() {
  const mk = tag => {
    const cls = new Set(), e = { tag, value: '', textContent: '', className: '', hidden: false, children: [], attrs: {}, listeners: {},
      setAttribute(k, x) { this.attrs[k] = x; }, appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
      get firstChild() { return this.children[0] || null; }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
      fire(t, ev = {}) { return Promise.all((this.listeners[t] || []).map(f => f({ preventDefault() {}, ...ev }))); },
      classList: { toggle(c, on) { if (on) cls.add(c); else cls.delete(c); }, add(c) { cls.add(c); }, remove(...c) { c.forEach(x => cls.delete(x)); }, contains: c => cls.has(c) } };
    return e;
  };
  const els = {}, heard = [];
  const doc = { getElementById: id => (els[id] = els[id] || mk('div')), createElement: mk, createElementNS: (ns, t) => mk(t), querySelector: () => mk('div'), querySelectorAll: () => [],
    addEventListener(t, f) { heard.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of heard) if (t === ev.type) f(ev); } };
  const calls = [], replies = [], opened = [];
  const sb = { document: doc, window: { addEventListener() {} }, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    fetch: (url, init) => new Promise(done => { calls.push({ url, body: init.body && JSON.parse(init.body) }); replies.push(r => done({ ok: true, status: 200, json: async () => ({ success: true, result: r }) })); }) };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $; this.S = S; this.api = api; this.setBadge = setBadge; this.setBasket = setBasket;', sb);
  heard.length = 0;
  vm.runInContext(scripts.find(x => x.includes('window.showOutput =')), sb);
  vm.runInContext(scripts.find(x => x.includes('/api/case-drill')), sb);
  for (const [t, f] of heard.slice()) if (t === 'DOMContentLoaded') f();
  sb.window.openExplorerRecord = k => opened.push(k);
  sb.S.basket = ['batch:x/p1', 'batch:x/p2'];
  return { sb, els, calls, replies, opened };
}
const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
const ref = id => ({ resource: 'Observation', id });
const result = (over = {}) => ({ provider: 'case-analytics', runId: 'r', mode: 'v4', scope: { cases: ['p1', 'p2'], asOf: '2024-07-01' }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0 },
  sections: [{ id: 't', title: 'T', kind: 'table', cols: ['Case'], rows: [['p1'], ['p2']], drill: [[ref('o1')], []] },
    { id: 's', title: 'S', kind: 'series', chart: 'line', series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 1, ref: [ref('o2')] }] }] },
    { id: 'l', title: 'L', kind: 'timeline', lanes: [{ name: 'a', events: [{ date: '2024-01-01', label: 'x', ref: ref('o3') }] }] }], ...over });
const openers = x => walk(x.els.outSections).filter(n => n.attrs.tabindex === '0' && n.listeners.click);
const reply = { cols: ['Case', 'Record type', 'Record id'], rows: [['CASE-2', 'Observation', '<b>o1</b>']], notes: ['n1'] };
const tick = () => new Promise(r => setImmediate(r));

test('static: the panel has its own markers, text only, no storage', () => {
  assert.doesNotMatch(part('<!-- PANEL:drill -->', '<!-- /PANEL:drill -->'), /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|eval\(|document\.write/);
  assert.match(part('<!-- BEGIN:explorer -->', '<!-- END:explorer -->'), /window\.openExplorerRecord/);
});

test('every row, point and event of a run result opens; unlinked ones are marked; loaded files cannot', () => {
  const x = boot();
  x.sb.window.showOutput(result()); assert.deepStrictEqual(openers(x).map(n => n.tag), ['tr', 'tr', 'circle', 'circle']);
  assert.deepStrictEqual(openers(x).map(n => n.attrs.class), ['outopen', 'outopen outnosrc', 'outopen', 'outopen']);
  x.sb.window.showOutput(result(), 'file'); assert.strictEqual(openers(x).length, 0);
});

test('D11c: V3 source rows open the V2 drill; enriched rows open the enriched drill and are marked as enrichment, with no original-record button', async () => {
  const x = boot(), res = result({ mode: 'v3' });
  res.sections.push({ id: 'e', title: 'E', kind: 'table', cols: ['Case'], rows: [['p1']], enriched: [[ref('e1')]] });
  x.sb.window.showOutput(res);
  openers(x)[0].fire('click'); assert.strictEqual(x.calls[0].body.mode, 'v2'); assert.strictEqual(x.calls[0].body.enriched, undefined);
  openers(x)[1].fire('click'); assert.match(x.els.drMsg.textContent, /^No source record linked\./); assert.strictEqual(x.calls.length, 1);
  openers(x)[4].fire('click'); assert.deepStrictEqual(x.calls[1].body, { cases: ['batch:x/p1', 'batch:x/p2'], mode: 'v3', refs: [ref('e1')], enriched: true, context: { asOf: '2024-07-01' } });
  x.replies[1]({ enrichment: true, cols: ['Case', 'Record type', 'Record id', 'Original text', 'Approved system', 'Approved code', 'Approved name', 'Decision status', 'Approved by', 'Approved at'],
    rows: [['CASE-1', 'Observation', 'e1', '<b>sugar</b>', 'S', 'C', 'Name', 'approved', 'dr', '2026-01-01T00:00:00.000Z']], labels: { kind: 'Enrichment, not source data' }, notes: [] });
  await tick(); await tick();
  const t = walk(x.els.drQ).map(n => n.textContent);
  assert.ok(t.includes('Enrichment, not source data') && t.includes('Original text: <b>sugar</b>') && t.includes('Approved by: dr'));
  assert.strictEqual(x.els.drOrigBtn.hidden, true);
});

test('Enter opens the panel: basket, mode, as-of and refs are sent; records are text with the case id and an Explorer link', async () => {
  const x = boot(); x.sb.window.showOutput(result());
  openers(x)[0].fire('keydown', { key: 'Enter' });
  assert.deepStrictEqual(x.calls, [{ url: '/api/case-drill', body: { cases: ['batch:x/p1', 'batch:x/p2'], mode: 'v4', refs: [ref('o1')], context: { asOf: '2024-07-01' } } }]);
  x.replies[0](reply); await tick(); await tick();
  assert.strictEqual(x.els.drPanel.hidden, false);
  assert.deepStrictEqual(x.els.drBody.children[0].children.slice(0, 3).map(c => c.textContent), ['CASE-2 (p2)', 'Observation', '<b>o1</b>']);
  await x.els.drBody.children[0].children[3].children[0].fire('click');
  assert.deepStrictEqual(x.opened, ['batch:x/p2']); assert.strictEqual(x.els.drPanel.hidden, true);
});

test('stale replies are dropped: a newer click wins, and Close or a basket change discards the answer', async () => {
  const x = boot(); x.sb.window.showOutput(result());
  const [a, , b] = openers(x);
  a.fire('click'); b.fire('click');
  x.replies[1]({ ...reply, rows: [['CASE-1', 'Observation', 'new']] }); await tick(); await tick();
  x.replies[0](reply); await tick(); await tick();
  assert.deepStrictEqual(x.els.drBody.children.map(r => r.children[2].textContent), ['new']);
  a.fire('click'); x.sb.setBasket(['batch:x/p1', 'batch:x/p2']); x.replies[2](reply); await tick(); await tick();
  assert.strictEqual(x.els.drPanel.hidden, true); assert.strictEqual(x.els.drBody.children.length, 0);
  a.fire('click'); await x.els.drClose.fire('click'); x.replies[3](reply); await tick(); await tick();
  assert.strictEqual(x.els.drBody.children.length, 0);
});

test('a basket without the cases of the result sends nothing', () => {
  const x = boot(); x.sb.window.showOutput(result()); x.sb.S.basket = ['batch:x/p1'];
  openers(x)[0].fire('click');
  assert.strictEqual(x.calls.length, 0); assert.match(x.els.drMsg.textContent, /basket no longer holds/);
});
