'use strict';
// Checks for row G2b4a: the code review list in the LLM panel (read only). The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmRev', 'llmRvDom', 'llmRvLoad', 'llmRvMsg', 'llmRvOut'];
const mine = () => scripts.find(x => x.includes('llmRvLoad') && x.includes('DOMContentLoaded'));
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const COV = { success: true, domain: 'dx', coverage: { cases: [], totals: { cases: 2, records: 9, codedBySource: 3, codedByEnrichment: 1, stillUncoded: 4, uncodedWithoutText: 1 },
  strings: [{ text: '<b>sugar</b> diabetes', records: 3, cases: 2, enrichment: null }, { text: 'htn', records: 1, cases: 1, enrichment: { status: 'proposed', assertion: 'confirmed', system: 'S', code: '38341003' } },
    { text: 'done', records: 1, cases: 1, enrichment: { status: 'approved', assertion: 'confirmed', system: 'S', code: '1' } }, { text: 'zzz', records: 1, cases: 1, enrichment: null }], stringsTotal: 6, truncated: true, notes: ['A note.'] },
  candidates: { counts: { notListed: 1 }, strings: [{ text: '<b>sugar</b> diabetes', candidates: [{ system: 'SNOMED', code: '44054006', display: 'Diabetes mellitus type 2' }] }, { text: 'htn', candidates: [{ system: 'SNOMED', code: '38341003', display: 'Hypertensive disorder' }] }, { text: 'zzz', candidates: [] }] } };

async function boot(responder, basket = ['batch:demo/p1', 'batch:demo/p2']) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.llmRvDom.value = 'dx';
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const calls = [], sb = { document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } },
    fetch: async (p, init = {}) => { calls.push({ path: p, method: init.method || 'GET', body: init.body }); return responder(p); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  return { els, calls, tick, doc, sb, click: async () => { await els.llmRvLoad.fire('click'); await tick(); }, out: () => texts(els.llmRvOut).join('\n') };
}

test('the box exists in the LLM panel and is shown only with the other case-data boxes', () => {
  assert.match(index, /id="llmRev" hidden/); assert.match(index, /const rb = \$\('llmRev'\); if \(rb\) rb\.hidden = !on;/);
});

test('Load is off without a basket and on with one', async () => {
  assert.strictEqual((await boot(() => reply(200, COV))).els.llmRvLoad.disabled, false);
  assert.strictEqual((await boot(() => reply(200, COV), [])).els.llmRvLoad.disabled, true);
});

test('Load calls the coverage route once with the basket keys and the domain; nothing else is called', async () => {
  const b = await boot(() => reply(200, COV)); b.els.llmRvDom.value = 'rx'; await b.click();
  assert.strictEqual(b.calls.length, 1); assert.strictEqual(b.calls[0].method, 'GET');
  assert.strictEqual(b.calls[0].path, '/api/enrichment/coverage?cases=' + encodeURIComponent('batch:demo/p1,batch:demo/p2') + '&domain=rx');
});

test('strings, counts, stored status, candidates and notes are shown as text; markup in a string stays text', async () => {
  const b = await boot(() => reply(200, COV)); await b.click(); const o = b.out();
  assert.match(o, /2 case\(s\), 9 record\(s\): 3 coded by the source, 1 by an approved decision, 4 still uncoded, 1 without text/);
  assert.ok(o.includes('<b>sugar</b> diabetes')); assert.match(o, /No stored decision/); assert.match(o, /Stored: proposed, S 38341003 \(AI proposal, not reviewed\)/); assert.match(o, /Stored: approved, S 1\./);
  assert.match(o, /SNOMED 44054006: Diabetes mellitus type 2/); assert.match(o, /Unverified: no candidate code found\./); assert.match(o, /A note\./); assert.match(o, /Only 4 of 6 strings are listed/); assert.match(o, /1 string\(s\) are listed without candidates/);
  assert.match(b.els.llmRvMsg.textContent, /Loaded 4 string/);
});

test('an error is shown and the list stays empty', async () => {
  const b = await boot(() => reply(404, { success: false, code: 'SCOPE_NOT_FOUND', error: 'That batch or group does not exist.' })); await b.click();
  assert.strictEqual(b.els.llmRvMsg.textContent, 'That batch or group does not exist.'); assert.strictEqual(b.els.llmRvMsg.className, 'chip bad'); assert.strictEqual(b.out(), ''); assert.strictEqual(b.els.llmRvLoad.disabled, false);
});

test('a reply that arrives after the basket changed is dropped, and the list is cleared when the basket or domain changes', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const b = await boot(async () => { await gate; return reply(200, COV); });
  const pending = b.els.llmRvLoad.fire('click'); await b.tick();
  b.doc.dispatchEvent({ type: 'basket-changed' }); release(); await pending; await b.tick();
  assert.strictEqual(b.out(), ''); assert.strictEqual(b.els.llmRvLoad.disabled, false);
  const c = await boot(() => reply(200, COV)); await c.click(); assert.ok(c.out());
  c.doc.dispatchEvent({ type: 'basket-changed' }); assert.strictEqual(c.out(), ''); assert.match(c.els.llmRvMsg.textContent, /basket changed/);
  await c.click(); await c.els.llmRvDom.fire('change'); assert.strictEqual(c.out(), ''); assert.match(c.els.llmRvMsg.textContent, /Domain changed/);
});

test('the script is read only: no write method and no model route', () => {
  const src = mine(); assert.doesNotMatch(src, /method:\s*'(POST|PUT|DELETE)'/); assert.doesNotMatch(src, /\/api\/llm\//); assert.doesNotMatch(src, /innerHTML|localStorage|sessionStorage/);
});
