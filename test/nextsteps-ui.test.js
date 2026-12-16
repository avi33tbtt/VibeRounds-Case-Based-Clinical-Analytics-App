'use strict';
// S34.24c2: the Next steps button on the Output tab. The page script runs against a tiny fake DOM; the server is a stub; the prompt and the reply check run in the page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const InsightPrompt = require('../insight-prompt'), LLMNextSteps = require('../llm-nextsteps-browser');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const mine = () => scripts.find(x => x.includes('NEXTSTEPS-UI'));
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const RESULT = { provider: 'a', runId: 'r1', mode: 'v4', scope: { cases: ['batch:b/p1'], asOf: '2026-01-31' }, notes: [], egress: { sent: false, categories: [], bytes: 0 },
  sections: [{ id: 't1', title: 'Problems', kind: 'table', cols: ['patient_id', 'Condition', 'n'], rows: [['batch:b/p1', 'Diabetes', 3]] }] };
const CATALOG = { success: true, analytics: [{ id: 'a', title: 'A analytic', modes: ['v4'] }, { id: 'b', title: 'B analytic', modes: ['v4'] }, { id: 'c', title: 'C analytic', modes: ['v2'] }] };
const TEXT = JSON.stringify({ suggestions: [{ kind: 'analytic', id: 'a', reason: 'tried' }, { kind: 'analytic', id: 'b', reason: '<b>Try.</b>' }, { kind: 'analytic', id: 'c', reason: 'wrong mode' }, { kind: 'question', question: 'Which age group?', reason: 'Why not.' }] });
const AIAudit = require('../ai-audit-browser');
const { sha256 } = require('../llm-payload-browser');
const flow = (over = {}) => p => (over[p] ? over[p]() : reply(200, CATALOG));

async function boot(responder, { result = RESULT, unset = false, failChat = '', text = TEXT, consented = true } = {}) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {}, attrs: {}, style: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = { outNextAll: mk(), outNextTop: mk() };
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const sent = [], LLMBrowser = { isConfigured: () => !unset, settings: () => ({ model: 'stub/model' }), chat: async m => { sent.push(m); if (failChat) throw new Error(failChat); return { text, model: 'stub/model' }; } };
  const calls = [], sb = { aiConsent: { status: () => ({ disclaimerVersion: 'DISC-1', consented }) }, LLMBrowser, InsightPrompt, LLMNextSteps, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } },
    fetch: async (p, init = {}) => { calls.push({ path: p, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined }); return responder(p); } };
  const posted = [], audit = { down: false };
  sb.aiAudit = AIAudit.create({ sha256, post: async (p, b) => { if (audit.down) throw new Error('503'); posted.push(b); } });
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb); vm.runInContext(`S.result = ${JSON.stringify(result)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  doc.dispatchEvent({ type: 'output-drawn' });
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  const go = async () => { await els.outNextAll.fire('click'); await tick(); };
  const find = (n, label) => { for (const c of n.children) { if (c.textContent === label && c.listeners.click) return c; const f = find(c, label); if (f) return f; } return null; };
  return { els, calls, posted, audit, sent, tick, go, doc, sb, out: () => texts(els.outNextTop).join('\n'), send: async () => { await find(els.outNextTop, 'Send to my AI model').fire('click'); await tick(); } };
}

test('static: the button and the result area are on the Output tab, text only, no model route', () => {
  assert.match(index, /id="outNextAll" class="ai-ui"/); assert.match(index, /id="outNextTop"/);
  assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(|\/api\/llm\/(next-steps|case|insights)/);
  assert.deepStrictEqual([...new Set([...mine().matchAll(/'(\/api\/[a-z/-]+)'/g)].map(m => m[1]))].sort(), ['/api/case-analytics/catalog']);
});

test('the button needs a result with a section; clicking previews the exact text and sends nothing', async () => {
  const a = await boot(flow(), { result: { ...RESULT, sections: [] } }); assert.strictEqual(a.els.outNextAll.disabled, true);
  const b = await boot(flow()); assert.strictEqual(b.els.outNextAll.disabled, false); await b.go();
  assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/case-analytics/catalog']); assert.strictEqual(b.sent.length, 0);
  const o = b.out(); assert.match(o, /Next steps: preview/); assert.match(o, /Diabetes/); assert.ok(!o.includes('batch:b/p1') && !o.includes('patient_id\n'));
});

test('Send posts only the instructions (untried catalog ids) and the preview text to your model; suggestions are checked here and shown as text', async () => {
  const b = await boot(flow()); await b.go(); await b.send();
  assert.strictEqual(b.sent.length, 1); assert.strictEqual(b.sent[0][0].role, 'system'); assert.match(b.sent[0][0].content, /b: B analytic/); assert.doesNotMatch(b.sent[0][0].content, /a: A analytic/); assert.match(b.sent[0][0].content, /Already tried, do not suggest: a\./);
  assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/case-analytics/catalog']);   // the reply is not posted back
  assert.deepStrictEqual(b.posted.map(p => [p.feature, p.mode]), [['next-steps', String(RESULT.mode).toLowerCase()]]);
  const d = await boot(flow()); await d.go(); d.audit.down = true; await d.send(); assert.strictEqual(d.sent.length, 0); assert.match(d.out(), /nothing was sent/);
  const o = b.out(); assert.match(o, /AI suggestions: ideas to check/); assert.match(o, /Analytic B analytic \(b\): <b>Try\.<\/b>/); assert.match(o, /Question: Which age group\?/);
  assert.ok(!o.includes('wrong mode') && !o.includes('A analytic') && !o.includes('C analytic')); assert.match(o, /2 suggestion\(s\) were left out/);
});

test('gates and failures are said plainly: no AI settings, no consent, a failed model call, an unreadable reply, a result that changed', async () => {
  const a = await boot(flow(), { unset: true }); await a.go(); assert.strictEqual(a.calls.length, 0); assert.match(a.out(), /Connect tab/);
  const c = await boot(flow(), { consented: false }); await c.go(); assert.match(c.out(), /Accept the AI data disclaimer/);
  const f = await boot(flow(), { failChat: 'No answer.' }); await f.go(); await f.send(); assert.match(f.out(), /No answer\./);
  const g = await boot(flow(), { text: 'free text' }); await g.go(); await g.send(); assert.match(g.out(), /did not answer in the expected format/);
  const m = await boot(flow(), { result: { ...RESULT, mode: 'v3' } }); await m.go(); assert.match(m.out(), /V1, V2 or V4/); assert.strictEqual(m.calls.length, 0);
  const h = await boot(flow()); await h.go(); vm.runInContext(`S.result = ${JSON.stringify({ ...RESULT, runId: 'r2' })};`, h.sb); await h.send(); assert.doesNotMatch(h.out(), /ideas to check/);
});
