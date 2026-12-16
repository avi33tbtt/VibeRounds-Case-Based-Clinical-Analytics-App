'use strict';
// Checks for row F7a3: the AI template suggestions box in the Templates panel. The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const AIAudit = require('../ai-audit-browser');
const { sha256 } = require('../llm-payload-browser');
const LLMRecommend = require('../llm-recommend-browser');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['tpAi', 'tpAiConcepts', 'tpAiBtn', 'tpAiMsg', 'tpAiOut'];
const mine = () => scripts.find(x => x.includes('tpAiBtn') && x.includes('DOMContentLoaded'));
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const DIAB = { key: 'diabetes', title: 'Diabetes review', appliesWhen: { conditions: ['diabetes'] }, steps: [{ analytic: 'lab-trends' }] };
const TEXT = JSON.stringify({ recommendations: [{ key: 'diabetes', reason: '<b>Fits.</b>' }, { key: 'user:mine', reason: 'Ok.' }, { key: 'nope', reason: 'x' }] });
const flow = (over = {}) => p => (over[p] ? over[p]() : p === '/api/templates' ? reply(200, { templates: [DIAB] }) : reply(200, { templates: [{ key: 'mine', title: 'Mine', template: { steps: [] } }] }));

async function boot(responder, { mode = 'v2', known = ['diabetes', 'user:mine'], unset = false, failChat = '', text = TEXT } = {}) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {}, attrs: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of [...IDS, 'tpSelect']) els[id] = mk();
  let sel = ''; Object.defineProperty(els.tpSelect, 'value', { get: () => sel, set: v => { sel = known.includes(v) ? v : ''; } });   // like a real select: an unknown option leaves it empty
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent() {} };
  const sent = [], LLMBrowser = { isConfigured: () => !unset, settings: () => ({ model: 'stub/model' }), chat: async m => { sent.push(m); if (failChat) throw new Error(failChat); return { text, model: 'stub/model' }; } };
  const calls = [], sb = { LLMBrowser, LLMRecommend, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } },
    fetch: async (p, init = {}) => { calls.push({ path: p, body: init.body ? JSON.parse(init.body) : undefined }); return responder(p); } };
  sb.aiAudit = AIAudit.create({ sha256, post: async () => {} });
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb); vm.runInContext(`S.mode = ${JSON.stringify(mode)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  const type = async v => { els.tpAiConcepts.value = v; await els.tpAiConcepts.fire('input'); };
  const go = async () => { await els.tpAiBtn.fire('click'); await tick(); };
  return { els, calls, sent, tick, type, go, out: () => texts(els.tpAiOut).join('\n') };
}

test('static: the box is in the Templates panel (before the AI panel), shown by consent, text only, one route', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.ok(block.indexOf('id="tpList"') < block.indexOf('id="tpAi"') && block.indexOf('id="tpAi"') < block.indexOf('id="llmPanel"'));
  assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(/); assert.deepStrictEqual([...new Set([...mine().matchAll(/'(\/api\/[a-z/-]+)'/g)].map(m => m[1]))].sort(), ['/api/templates', '/api/templates/user']);
  assert.match(scripts.find(x => x.includes('llmToggle')), /\$\('tpAi'\)/);
});

test('the button needs concepts; the request carries the cleaned list and the header mode, and nothing else', async () => {
  const b = await boot(flow()); assert.strictEqual(b.els.tpAiBtn.disabled, true); await b.go(); assert.strictEqual(b.calls.length, 0);
  await b.type(' type 2 diabetes, ,hypertension\nasthma '); assert.strictEqual(b.els.tpAiBtn.disabled, false); await b.go();
  assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/templates', '/api/templates/user']); assert.ok(b.calls.every(c => c.body === undefined));
  assert.strictEqual(b.sent.length, 1); const u = b.sent[0][1].content; assert.match(u, /Topics: type 2 diabetes; hypertension; asthma/); assert.match(u, /Mode: v2/); assert.match(u, /key=diabetes \| title=Diabetes review \| conditions=diabetes \| analytics=lab-trends/); assert.match(u, /key=user:mine/);
});

test('answers are marked as AI suggestions, shown as text, and Use only selects the template', async () => {
  const b = await boot(flow()); await b.type('diabetes'); await b.go();
  const o = b.out(); assert.ok(o.includes('stub/model') && o.includes('No case data') && o.includes('AI suggestion, not reviewed') && o.includes('Diabetes review') && o.includes('<b>Fits.</b>') && o.includes('1 suggestion(s) were left out'));
  const li = b.els.tpAiOut.children[1].children[0], use = li.children[2]; assert.strictEqual(use.textContent, 'Use'); await use.fire('click');
  assert.strictEqual(b.els.tpSelect.value, 'diabetes'); assert.match(b.els.tpAiMsg.textContent, /Selected "Diabetes review" \(an AI suggestion\)/); assert.strictEqual(b.calls.length, 2);
});

test('a template missing from the list is not selected; an empty answer, an error and a mode without the feature are said plainly', async () => {
  const a = await boot(flow(), { known: ['user:mine'] }); await a.type('diabetes'); await a.go(); await a.els.tpAiOut.children[1].children[0].children[2].fire('click');
  assert.strictEqual(a.els.tpSelect.value, ''); assert.match(a.els.tpAiMsg.textContent, /not in the list/); assert.strictEqual(a.els.tpAiMsg.className, 'chip bad');
  const e = await boot(flow(), { text: '{"recommendations":[]}' }); await e.type('x y'); await e.go(); assert.match(e.out(), /did not recommend/);
  const f = await boot(flow(), { text: 'free text' }); await f.type('diabetes'); await f.go(); assert.match(f.els.tpAiMsg.textContent, /did not answer in the expected format/); assert.strictEqual(f.out(), '');
  const m = await boot(flow(), { mode: 'v3' }); await m.type('diabetes'); await m.go(); assert.strictEqual(m.calls.length, 0); assert.match(m.els.tpAiMsg.textContent, /V1, V2 or V4/);
});

test('an answer that arrives after the words were changed is not shown', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const b = await boot(async p => { await gate; return flow()(p); }); await b.type('diabetes');
  const going = b.els.tpAiBtn.fire('click'); await b.tick(); await b.type('asthma'); release(); await going; await b.tick();
  assert.strictEqual(b.out(), ''); assert.strictEqual(b.els.tpAiBtn.disabled, false);
});

test('A5d: without browser AI settings nothing is requested; a failed model call is shown and nothing is written', async () => {
  const a = await boot(flow(), { unset: true }); await a.type('diabetes'); await a.go(); assert.strictEqual(a.calls.length, 0); assert.match(a.els.tpAiMsg.textContent, /Connect tab/);
  const b = await boot(flow(), { failChat: 'No answer.' }); await b.type('diabetes'); await b.go();
  assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/templates', '/api/templates/user']); assert.strictEqual(b.els.tpAiMsg.textContent, 'No answer.'); assert.strictEqual(b.out(), '');
});

test('S34.24b: a saved-templates failure never stops the starters, and the page calls no /api/llm route', async () => {
  const b = await boot(flow({ '/api/templates/user': () => reply(500, { success: false, error: 'x' }) })); await b.type('diabetes'); await b.go();
  assert.match(b.out(), /Diabetes review/); assert.doesNotMatch(b.sent[0][1].content, /user:mine/); assert.doesNotMatch(mine(), /\/api\/llm\//);
});
