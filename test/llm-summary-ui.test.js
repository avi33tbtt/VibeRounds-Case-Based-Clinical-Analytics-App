'use strict';
// Checks for row F4c2: the summary box in the LLM panel. The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmSum', 'llmSumBtn', 'llmSumMsg', 'llmSumOut'];
const mine = () => scripts.find(x => x.includes('llmSumBtn') && x.includes('DOMContentLoaded'));
const HELD = { previewId: 'a'.repeat(32), case: 'batch:demo/pat-77', feature: 'case-summary', mode: 'v2' };
const EGRESS = { model: 'stub/model', sentAt: '2026-12-03T00:00:00.000Z', disclaimerVersion: 'DISC-1' };
const ANSWER = { success: true, egress: EGRESS, notes: ['A note.'], counts: { total: 2, verified: 1, unverified: 1 }, findings: [
  { text: '<b>one</b>', verified: true, evidence: [{ resource: 'conditions', id: '1', found: true }] },
  { text: 'two', verified: false, evidence: [{ resource: 'conditions', id: '9', found: false }] }] };
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });

const GIVEN = { success: true, ticket: 't1', messages: [{ role: 'user', content: 'M' }], maxTokens: 2000, egress: EGRESS };
const flow = p => reply(200, p.endsWith('/check') ? ANSWER : GIVEN);

async function boot(responder, opts = {}) {
  const sent = [], LLMBrowser = { isConfigured: () => !opts.unset, settings: () => ({ model: 'stub/model' }), chat: async m => { sent.push(m); if (opts.fail) throw new Error(opts.fail); return { text: 'REPLY', model: 'stub/model' }; } };
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const calls = [], app = { send: async o => {   // stands in for llm-case-browser.js: release, your model, check (S34.21)
      calls.push({ path: '/send', body: { previewId: o.previewId, model: o.model } });
      const g = await responder('/release', calls.length); if (g.status >= 400) throw Object.assign(new Error((await g.json()).error), { status: g.status });
      o.onRelease(EGRESS); await LLMBrowser.chat(GIVEN.messages);
      const c = await responder('/check', calls.length); const j = await c.json(); if (c.status >= 400) throw Object.assign(new Error(j.error), { status: c.status }); return j; } },
    sb = { LLMBrowser, window: { llmCaseApp: app }, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } },
    fetch: async () => { throw new Error('the page must not call the app server'); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r));
  const hold = p => { vm.runInContext(`S.llmPreview = ${JSON.stringify(p)};`, sb); doc.dispatchEvent({ type: p ? 'llm-preview-ready' : 'llm-preview-cleared' }); };
  const send = async () => { await els.llmSumBtn.fire('click'); await tick(); };
  const texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  return { els, calls, sent, tick, hold, send, out: () => texts(els.llmSumOut).join('\n'), state: () => vm.runInContext('S.llmPreview', sb) };
}

test('static: the box is inside the LLM panel, shown by consent, text only, no server route', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.ok(block.indexOf('id="llmPanel"') < block.indexOf('id="llmSum"') && block.indexOf('id="llmSum"') < block.indexOf('</section>'));
  assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(/); assert.doesNotMatch(mine(), /\/api\//);
  assert.match(scripts.find(x => x.includes('llmToggle')), /\$\('llmSum'\)/);
});

test('Send is off without a case-summary preview', async () => {
  const b = await boot(() => reply(200, ANSWER));
  await b.send(); assert.strictEqual(b.calls.length, 0);
  b.hold({ ...HELD, feature: 'case-ask' }); await b.send(); assert.strictEqual(b.calls.length, 0); assert.strictEqual(b.els.llmSumBtn.disabled, true);
});

test('Send posts only the preview id once, shows the badge and marks findings; the preview is used up', async () => {
  const b = await boot(flow); b.hold(HELD); await b.send(); await b.send();
  assert.deepStrictEqual(b.calls, [{ path: '/send', body: { previewId: HELD.previewId, model: 'stub/model' } }]);
  assert.deepStrictEqual(b.sent, [GIVEN.messages]);
  const o = b.out(); assert.match(o, /Case data was sent to stub\/model/); assert.ok(o.includes('<b>one</b>') && o.includes('References found') && o.includes('Unverified') && o.includes('conditions 9 (not in what was sent)') && o.includes('A note.'));
  assert.strictEqual(b.state(), null); assert.strictEqual(b.els.llmSumBtn.disabled, true);
});

test('without browser AI settings nothing is released; a failed model call shows that the data was released', async () => {
  const a = await boot(flow, { unset: true }); a.hold(HELD); await a.send();
  assert.strictEqual(a.calls.length, 0); assert.ok(a.state()); assert.match(a.els.llmSumMsg.textContent, /Connect tab/);
  const b = await boot(flow, { fail: 'No answer.' }); b.hold(HELD); await b.send();
  assert.strictEqual(b.calls.length, 1); assert.strictEqual(b.state(), null); assert.match(b.out(), /Case data was sent/); assert.match(b.els.llmSumMsg.textContent, /No answer\. The preview is used up/);
});

test('a 400 keeps the preview; a failure after sending drops it and still shows the badge', async () => {
  const a = await boot(() => reply(400, { success: false, code: 'LLM_NO_KEY', error: 'No key.' })); a.hold(HELD); await a.send();
  assert.ok(a.state()); assert.strictEqual(a.els.llmSumMsg.textContent, 'No key.'); assert.strictEqual(a.els.llmSumBtn.disabled, false);
  const b = await boot(p => (p.endsWith('/check') ? reply(422, { success: false, error: 'Bad reply.' }) : flow(p))); b.hold(HELD); await b.send();
  assert.strictEqual(b.state(), null); assert.match(b.out(), /Case data was sent/); assert.match(b.els.llmSumMsg.textContent, /^Bad reply\./);
});

test('a summary that arrives after the preview was cleared is not shown', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const b = await boot(async p => { await gate; return flow(p); }); b.hold(HELD);
  const going = b.els.llmSumBtn.fire('click'); await b.tick();
  b.hold(null); release(); await going; await b.tick();
  assert.strictEqual(b.out(), ''); assert.match(b.els.llmSumMsg.textContent, /already being sent/);
});
