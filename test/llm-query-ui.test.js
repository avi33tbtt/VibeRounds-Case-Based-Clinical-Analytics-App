'use strict';
// Checks for row F3b5: the query box in the LLM panel. The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const AIAudit = require('../ai-audit-browser');
const { sha256 } = require('../llm-payload-browser');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmQuery', 'llmQ', 'llmQMode', 'llmPlanBtn', 'llmQMsg', 'llmQReview', 'llmQInfo', 'llmQSql', 'llmRunBtn'];
const mine = () => scripts.find(x => x.includes('llmPlanBtn') && x.includes('DOMContentLoaded'));
const PLAN = { success: true, title: 'Count', explanation: 'Counts <b>x</b>.', sql: 'SELECT count(*)::int AS n FROM dx', mode: 'v2', model: 'stub/model', repaired: false };
const RESULT = { provider: 'case-query', runId: 'r1' };
const KEY = 'batch:demo/pat-77';
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const GIVEN = { success: true, messages: [{ role: 'user', content: 'M' }], maxTokens: 800, mode: 'v2' };
const ok = p => reply(200, p.endsWith('/plan') ? GIVEN : p.endsWith('/check') ? { ...PLAN, ok: true } : { success: true, result: RESULT, rowCount: 1, truncated: false });

async function boot(responder, basket = [KEY]) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, listeners: {},
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.llmQMode.value = 'v2';
  const events = [], doc = { l: [], getElementById: id => els[id], addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { events.push(ev); for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const sent = [], LLMBrowser = { isConfigured: () => true, settings: () => ({ model: 'stub/model' }), chat: async m => { sent.push(m); return { text: 'REPLY', model: 'stub/model' }; } };
  const calls = [], jr = async (p, n) => { const x = await responder(p, n); const j = await x.json(); if (x.status >= 400) throw new Error(j.error); return j; };
  const LLMQuery = { plan: async ({ question, mode, chat }) => {   // stands in for llm-query-browser.js: plan, your model, check, one repair (S34.22a)
    calls.push({ path: '/plan', body: { question, mode } }); let g = await jr('/plan', 0), j;
    for (let repaired = false; ; repaired = true) { await chat(g.messages, { maxTokens: g.maxTokens }); j = await jr('/check', repaired ? 2 : 1); if (j.ok || repaired) break; g = j; }
    return { ...j, model: 'stub/model' }; } };
  const sb = { LLMBrowser, LLMQuery, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    fetch: async (p, init = {}) => { calls.push({ path: p, body: init.body ? JSON.parse(init.body) : undefined }); return responder(p, calls.length); } };
  sb.posted = []; sb.aiAudit = AIAudit.create({ sha256, post: async (p, b) => { if (sb.auditDown) throw new Error('503'); sb.posted.push(b); } });
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r));
  const ask = async (text = 'How many diagnoses?') => { els.llmQ.value = text; await els.llmQ.fire('input'); await els.llmPlanBtn.fire('click'); await tick(); };
  const setBasket = async list => { vm.runInContext(`S.basket = ${JSON.stringify(list)};`, sb); doc.dispatchEvent({ type: 'basket-changed' }); await tick(); };
  return { els, calls, sent, events, tick, ask, setBasket };
}

test('static: the box is inside the LLM panel, shown by consent, text only, and calls only the run route', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.ok(block.indexOf('id="llmPanel"') < block.indexOf('id="llmQuery"') && block.indexOf('id="llmQuery"') < block.indexOf('</section>'));
  assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(/); assert.doesNotMatch(mine(), /\/api\/llm\/(?!query\/run)/);
  assert.match(scripts.find(x => x.includes('llmToggle')), /\$\('llmQuery'\)/);
});

test('plan sends only question and mode, shows the SQL for review and runs nothing by itself', async () => {
  const b = await boot(ok); assert.strictEqual(b.els.llmPlanBtn.disabled, true);
  await b.ask();
  assert.deepStrictEqual(b.calls, [{ path: '/plan', body: { question: 'How many diagnoses?', mode: 'v2' } }]);
  assert.strictEqual(b.sent.length, 1);
  assert.strictEqual(b.els.llmQReview.hidden, false); assert.strictEqual(b.els.llmQSql.value, PLAN.sql); assert.ok(b.els.llmQInfo.textContent.includes('<b>x</b>'));
  assert.strictEqual(b.els.llmRunBtn.disabled, false); assert.strictEqual(b.events.length, 0);
});

test('Run posts the edited SQL, planned mode and basket, and hands the result to Output', async () => {
  const b = await boot(ok); await b.ask();
  b.els.llmQSql.value = 'SELECT 2 AS n'; await b.els.llmQSql.fire('input'); await b.els.llmRunBtn.fire('click'); await b.tick();
  assert.deepStrictEqual(b.calls[1], { path: '/api/query/run', body: { cases: [KEY], mode: 'v2', sql: 'SELECT 2 AS n' } });
  const e = b.events.find(x => x.type === 'result-ready'); assert.strictEqual(e.detail.runId, 'r1'); assert.match(b.els.llmQMsg.textContent, /Output tab/);
});

test('a changed mode or question drops the SQL; an empty basket cannot run', async () => {
  const b = await boot(ok, []); await b.ask(); assert.strictEqual(b.els.llmRunBtn.disabled, true);
  await b.setBasket([KEY]); assert.strictEqual(b.els.llmRunBtn.disabled, false);
  b.els.llmQMode.value = 'v4'; await b.els.llmQMode.fire('change');
  assert.strictEqual(b.els.llmQReview.hidden, true); assert.strictEqual(b.els.llmQSql.value, ''); assert.strictEqual(b.els.llmRunBtn.disabled, true);
});

test('errors show the message; a run reply that arrives after the basket changed is dropped', async () => {
  const bad = await boot(() => reply(422, { success: false, code: 'LLM_QUERY_REFUSED', error: 'Refused.' })); await bad.ask();
  assert.strictEqual(bad.els.llmQMsg.textContent, 'Refused.'); assert.strictEqual(bad.els.llmRunBtn.disabled, true); assert.strictEqual(bad.els.llmPlanBtn.disabled, false);
  let release; const gate = new Promise(r => { release = r; });
  const b = await boot(async p => { if (p.endsWith('/run')) await gate; return ok(p); }); await b.ask();
  const running = b.els.llmRunBtn.fire('click'); await b.tick();
  await b.setBasket(['batch:demo/p2']); release(); await running; await b.tick();
  assert.strictEqual(b.events.filter(x => x.type === 'result-ready').length, 0); assert.strictEqual(b.els.llmRunBtn.disabled, false);
});

test('a refused query gets exactly one repair round', async () => {
  const refused = { success: true, ok: false, error: 'No.', messages: [{ role: 'user', content: 'FIX' }], maxTokens: 800 };
  const b = await boot((p, n) => (p === '/plan' ? reply(200, GIVEN) : n === 1 ? reply(200, refused) : reply(200, { ...PLAN, ok: true, repaired: true })));
  await b.ask();
  assert.deepStrictEqual(b.sent, [GIVEN.messages, refused.messages]); assert.match(b.els.llmQInfo.textContent, /corrected once/);
});
