'use strict';
// Checks for row G3a5: the Enrichment view in the LLM panel (what V3 and V5 added). The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmEnr', 'llmEnMode', 'llmEnRun', 'llmEnMsg', 'llmEnOut'];
const mine = () => scripts.find(x => x.includes('llmEnRun') && x.includes('DOMContentLoaded'));
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const RES = (mode, rows) => ({ success: true, result: { provider: 'case-analytics', mode, scope: { cases: ['p1', 'p2'], asOf: null }, notes: ['ENRICHED note.'],
  sections: [{ id: 'overview', title: 'o', kind: 'table', cols: ['Case'], rows: [['p1']] }, { id: 'enriched', title: 'e', kind: 'table', cols: ['Case', 'Code (enriched)', 'Name (from the decision)', 'First recorded'], rows }] } });

async function boot(responder, basket = ['batch:demo/p1', 'batch:demo/p2']) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.llmEnMode.value = 'v3';
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const calls = [], sb = { document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    fetch: async (p, init = {}) => { calls.push({ path: p, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined }); return responder(p, init.method || 'GET'); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  return { els, calls, tick, doc, sb, click: async () => { await els.llmEnRun.fire('click'); await tick(); }, out: () => texts(els.llmEnOut).join('\n') };
}

test('the box exists in the LLM panel and is shown with the other case-data boxes; no storage or innerHTML', () => {
  assert.match(index, /id="llmEnr" hidden/); assert.match(index, /const eb = \$\('llmEnr'\); if \(eb\) eb\.hidden = !on;/);
  assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('Run is off without a basket and on with one', async () => {
  assert.strictEqual((await boot(() => reply(200, RES('v3', [])))).els.llmEnRun.disabled, false);
  assert.strictEqual((await boot(() => reply(200, RES('v3', [])), [])).els.llmEnRun.disabled, true);
});

test('Run posts problem-list in the chosen mode on the basket (with the live context) and nothing else', async () => {
  const b = await boot(() => reply(200, RES('v5', []))); b.els.llmEnMode.value = 'v5'; vm_ctx(b, { asOf: '2026-01-01' }); await b.click();
  assert.strictEqual(b.calls.length, 1); assert.deepStrictEqual(b.calls[0], { path: '/api/case-analytics/run', method: 'POST', body: { id: 'problem-list', cases: ['batch:demo/p1', 'batch:demo/p2'], mode: 'v5', context: { asOf: '2026-01-01' } } });
  const c = await boot(() => reply(200, RES('v3', []))); await c.click(); assert.deepStrictEqual(c.calls[0].body, { id: 'problem-list', cases: ['batch:demo/p1', 'batch:demo/p2'], mode: 'v3' });
});
function vm_ctx(b, ctx) { require('node:vm').runInContext(`S.context = ${JSON.stringify(ctx)};`, b.sb); }

test('only the enriched section is shown, marked as enriched, as text; markup stays text; notes shown', async () => {
  const b = await boot(() => reply(200, RES('v3', [['p1', '38341003', '<b>Hypertension</b>', null]]))); await b.click(); const o = b.out();
  assert.match(o, /Mode V3, 2 case\(s\)\. ENRICHED: not source data\./); assert.ok(o.includes('Case: p1; Code (enriched): 38341003; Name (from the decision): <b>Hypertension</b>; First recorded: -'));
  assert.match(o, /ENRICHED note\./); assert.match(b.els.llmEnMsg.textContent, /1 enriched problem code\(s\) shown/);
  const n = await boot(() => reply(200, RES('v3', []))); await n.click(); assert.match(n.out(), /No problem was coded by an approved decision/);
});

test('a result without an enriched section or in another mode is refused with a message', async () => {
  const b = await boot(() => reply(200, { success: true, result: { mode: 'v2', sections: [] } })); await b.click();
  assert.strictEqual(b.out(), ''); assert.match(b.els.llmEnMsg.textContent, /no enrichment section/); assert.strictEqual(b.els.llmEnMsg.className, 'chip bad');
});

test('an error is shown and the list stays empty; Run is on again', async () => {
  const b = await boot(() => reply(400, { success: false, code: 'MODE_NOT_OFFERED', error: 'Not offered.' })); await b.click();
  assert.strictEqual(b.els.llmEnMsg.textContent, 'Not offered.'); assert.strictEqual(b.out(), ''); assert.strictEqual(b.els.llmEnRun.disabled, false);
});

test('a reply after the basket or mode changed is dropped; the list clears on a basket change', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const b = await boot(async () => { await gate; return reply(200, RES('v3', [['p1', '1', 'x', null]])); });
  const pending = b.els.llmEnRun.fire('click'); await b.tick(); assert.strictEqual(b.els.llmEnRun.disabled, true, 'off while running');
  b.doc.dispatchEvent({ type: 'basket-changed' }); release(); await pending; await b.tick();
  assert.strictEqual(b.out(), ''); assert.match(b.els.llmEnMsg.textContent, /basket changed/);
  const c = await boot(() => reply(200, RES('v3', [['p1', '1', 'x', null]]))); await c.click(); assert.ok(c.out());
  c.doc.dispatchEvent({ type: 'basket-changed' }); assert.strictEqual(c.out(), '');
  await c.click(); c.els.llmEnMode.fire && await c.els.llmEnMode.fire('change'); assert.strictEqual(c.out(), ''); assert.match(c.els.llmEnMsg.textContent, /Mode changed/);
});

test('a V3 or V5 Result that arrives by result-ready is shown the same way; others are ignored', async () => {
  const b = await boot(() => reply(200, {})); const r = RES('v5', [['p2', '9', 'y', '2020-01-01']]).result;
  b.doc.dispatchEvent({ type: 'result-ready', detail: r }); assert.match(b.out(), /Mode V5/); assert.ok(b.out().includes('First recorded: 2020-01-01')); assert.strictEqual(b.calls.length, 0);
  const c = await boot(() => reply(200, {})); c.doc.dispatchEvent({ type: 'result-ready', detail: { mode: 'v2', sections: [] } }); assert.strictEqual(c.out(), '');
});
