'use strict';
// Checks for row G3b10: Compare in the Enrichment box. The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const mine = scripts.find(x => x.includes('llmCmpRun'));
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const CAT = { success: true, analytics: [{ id: 'problem-list', title: 'Problems', modes: ['v2', 'v3'] }, { id: 'data-quality', title: 'Quality', modes: ['v2'] }] };
const RES = { success: true, result: { mode: 'v3', notes: ['A note.'], sections: [
  { id: 'counts', title: 'Counts', kind: 'table', cols: ['Table', 'Title', 'Rows in V2', 'Rows in V3', 'Rows added'], rows: [['enriched', 'e', 0, 1, 1]] },
  { id: 'added', title: 'Keys', kind: 'table', cols: ['Table', 'Case', 'Key'], rows: [['enriched', 'p1', '<b>c9</b>']] }] } };

async function boot(compare = async () => reply(200, RES), basket = ['batch:demo/p1']) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of ['llmCmpId', 'llmCmpPair', 'llmCmpRun', 'llmCmpMsg', 'llmCmpOut']) els[id] = mk(); els.llmCmpPair.value = 'v3';
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const calls = [], sb = { document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class {},
    fetch: async (p, init = {}) => { calls.push({ path: p, body: init.body ? JSON.parse(init.body) : undefined }); return /catalog/.test(p) ? reply(200, CAT) : compare(); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine, sb);
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') f();
  await tick(); await tick();
  return { els, calls, doc, sb, tick, click: async () => { await els.llmCmpRun.fire('click'); await tick(); }, out: () => texts(els.llmCmpOut).join('\n') };
}

test('the compare controls are inside the Enrichment box; no storage or innerHTML', () => {
  const box = index.slice(index.indexOf('id="llmEnr"'));
  assert.ok(box.indexOf('id="llmCmpRun"') > 0);
  assert.doesNotMatch(mine, /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('only analytics with V3 or V5 are offered; without a basket nothing is read and Compare is off', async () => {
  const b = await boot();
  assert.deepStrictEqual(b.els.llmCmpId.children.map(o => o.value), ['problem-list']);
  assert.strictEqual(b.els.llmCmpRun.disabled, false);
  const n = await boot(undefined, []);
  assert.deepStrictEqual([n.calls.length, n.els.llmCmpRun.disabled], [0, true]);
});

test('Compare posts the analytic, basket and mode pair, and shows counts and keys as text', async () => {
  const b = await boot(); vm.runInContext("S.context = { asOf: '2026-01-01', mode: 'v1' };", b.sb); b.els.llmCmpPair.value = 'v5';
  await b.click();
  assert.deepStrictEqual(b.calls[1], { path: '/api/case-analytics/compare', body: { id: 'problem-list', cases: ['batch:demo/p1'], context: { asOf: '2026-01-01', mode: 'v5' } } });
  assert.match(b.out(), /ENRICHED/); assert.ok(b.out().includes('Key: <b>c9</b>')); assert.match(b.out(), /A note\./);
  assert.match(b.els.llmCmpMsg.textContent, /1 row\(s\) added/);
});

test('an error is shown and Compare is on again', async () => {
  const b = await boot(async () => reply(400, { success: false, error: 'Not offered.' })); await b.click();
  assert.deepStrictEqual([b.els.llmCmpMsg.textContent, b.out(), b.els.llmCmpRun.disabled], ['Not offered.', '', false]);
});

test('a reply after the basket changed is dropped', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const b = await boot(async () => { await gate; return reply(200, RES); });
  const pending = b.els.llmCmpRun.fire('click'); await b.tick();
  b.doc.dispatchEvent({ type: 'basket-changed' }); release(); await pending; await b.tick();
  assert.strictEqual(b.out(), ''); assert.match(b.els.llmCmpMsg.textContent, /basket changed/);
});
