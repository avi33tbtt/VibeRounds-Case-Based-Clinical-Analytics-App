'use strict';
// Checks for row H2b2: the Compare tab (two cases, analytic, mode, differences as text). The page script runs against a tiny fake DOM; the server is a stub.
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
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of ['ccA', 'ccB', 'ccId', 'ccMode', 'ccRun', 'ccMsg', 'ccOut']) els[id] = mk();
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const calls = [], sb = { window: {}, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class {},
    fetch: async (p, init = {}) => { calls.push({ path: p, body: init.body ? JSON.parse(init.body) : undefined }); return /catalog/.test(p) ? reply(200, CAT) : compare(); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine, sb);
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') f();
  await tick(); await tick();
  const change = async basketNow => { vm.runInContext(`S.basket = ${JSON.stringify(basketNow)};`, sb); sb.document.dispatchEvent({ type: 'basket-changed' }); await tick(); await tick(); };
  return { els, calls, sb, tick, change, click: async () => { await els.ccRun.fire('click'); await tick(); }, out: () => texts(els.ccOut).join('\n') };
}

test('the controls are in the Compare tab; no storage, innerHTML or eval', () => {
  const tab = index.slice(index.indexOf('id="tab-compare"'), index.indexOf('</section>', index.indexOf('id="tab-compare"')));
  for (const id of ['ccA', 'ccB', 'ccId', 'ccMode', 'ccRun', 'ccMsg', 'ccOut']) assert.ok(tab.includes(`id="${id}"`), id);
  assert.doesNotMatch(mine, /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('with fewer than two cases nothing is read and Compare is off; with two the lists are filled', async () => {
  const one = await boot(undefined, ['batch:demo/p1']);
  assert.deepStrictEqual([one.calls.length, one.els.ccRun.disabled], [0, true]);
  const b = await boot();
  assert.strictEqual(b.calls.filter(c => /catalog/.test(c.path)).length, 1);
  assert.deepStrictEqual(b.els.ccId.children.map(o => o.value), ['problem-list', 'case-pathway']);
  assert.deepStrictEqual(b.els.ccMode.children.map(o => o.value), ['v1', 'v2', 'v4']); assert.strictEqual(b.els.ccMode.value, 'v2');
  assert.deepStrictEqual([b.els.ccA.value, b.els.ccB.value, b.els.ccRun.disabled], ['batch:demo/p1', 'batch:demo/p2', false]);
  b.els.ccId.value = 'case-pathway'; await b.els.ccId.fire('change');
  assert.deepStrictEqual([b.els.ccMode.children.map(o => o.value), b.els.ccMode.value], [['v4'], 'v4']);
});

test('the same case twice keeps Compare off', async () => {
  const b = await boot(); b.els.ccB.value = b.els.ccA.value; await b.els.ccB.fire('change');
  assert.strictEqual(b.els.ccRun.disabled, true);
});

test('Compare posts the two cases, analytic and mode, and shows the differences as text', async () => {
  const b = await boot(); vm.runInContext("S.context = { asOf: '2026-01-01' };", b.sb); b.els.ccMode.value = 'v4';
  await b.click();
  assert.deepStrictEqual(b.calls[1], { path: '/api/case-analytics/compare-cases', body: { id: 'problem-list', cases: ['batch:demo/p1', 'batch:demo/p2'], mode: 'v4', context: { asOf: '2026-01-01' } } });
  const o = b.out();
  assert.match(o, /Problems: 4 the same, 1 only in CASE-1, 1 only in CASE-2, 1 changed/); assert.ok(o.includes('<b>c3</b>'));
  assert.match(o, /Records/); assert.match(o, /A note\./); assert.match(o, /In V4 data fits CASE-1; it does not fit CASE-2/);
  assert.match(b.els.ccMsg.textContent, /3 difference\(s\) found/);
});

test('no difference, an error, and a stale reply', async () => {
  const none = await boot(async () => reply(200, { success: true, result: { mode: 'v2', a: 'CASE-1', b: 'CASE-2', notes: [], differences: [], tables: [{ id: 't', title: 'T', cols: ['Code'], onlyA: [], onlyB: [], changed: [], same: 2 }] } }));
  await none.click(); assert.match(none.els.ccMsg.textContent, /No difference found/);
  const bad = await boot(async () => reply(400, { success: false, error: 'Not offered.' })); await bad.click();
  assert.deepStrictEqual([bad.els.ccMsg.textContent, bad.out(), bad.els.ccRun.disabled], ['Not offered.', '', false]);
  let release; const slow = await boot(() => new Promise(r => { release = () => r(reply(200, RES)); }));
  slow.els.ccRun.fire('click'); await slow.tick(); await slow.els.ccMode.fire('change');   // the click is not awaited: its reply is still held release(); await slow.tick(); await slow.tick();
  assert.strictEqual(slow.out(), ''); assert.match(slow.els.ccMsg.textContent, /choice changed/);
});

test('a basket change drops the shown comparison and refills the cases', async () => {
  const b = await boot(); await b.click(); assert.ok(b.out().length > 0);
  await b.change(['batch:demo/p2', 'batch:demo/p3']);
  assert.strictEqual(b.out(), ''); assert.deepStrictEqual([b.els.ccA.value, b.els.ccB.value], ['batch:demo/p2', 'batch:demo/p3']);
  await b.change(['batch:demo/p2']); assert.strictEqual(b.els.ccRun.disabled, true);
});
