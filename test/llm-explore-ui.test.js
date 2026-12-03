'use strict';
// Checks for row F6b1: the explorer box in the LLM panel. The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmExp', 'llmXMode', 'llmXRounds', 'llmXStart', 'llmXStop', 'llmXPreview', 'llmXSend', 'llmXMsg', 'llmXPrev', 'llmXOut'];
const mine = () => scripts.find(x => x.includes('llmXStart') && x.includes('DOMContentLoaded'));
const ID = 'e'.repeat(32), PID = 'a'.repeat(32), EGRESS = { model: 'stub/model', sentAt: '2026-12-03T00:00:00.000Z', disclaimerVersion: 'DISC-1' };
const session = (state = 'ready', rounds = 0) => ({ id: ID, mode: 'v2', maxRounds: 3, rounds, state, busy: false, log: [] });
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const PREVIEW = { success: true, previewId: PID, feature: 'explorer', mode: 'v2', round: 1, reminder: 'Round 1 of 3: nothing has been sent.', payload: { a: 1 }, bytes: 7, payloadHash: 'h'.repeat(8), categories: ['conditions'], notes: [] };
const ANSWER = (next, state = 'ready') => ({ success: true, round: 1, egress: EGRESS, notes: [], counts: { total: 1, verified: 0, unverified: 1 }, findings: [{ text: '<b>f</b>', verified: false, evidence: [] }], step: next ? next.kind : 'none', next: next || null, session: session(state, 1) });
const SQLSTEP = { kind: 'sql', title: 'Codes', sql: 'SELECT code FROM dx', reason: 'Because.' };

async function boot(responder, { result = { sections: [] } } = {}) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.llmXMode.value = 'v2'; els.llmXRounds.value = '3';
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const calls = [], sb = { document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } },
    fetch: async (p, init = {}) => { const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ path: p, body }); return responder(p, body); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  if (result) vm.runInContext(`S.result = ${JSON.stringify(result)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  const click = async id => { await els[id].fire('click'); await tick(); };
  return { els, calls, tick, click, doc, out: () => texts(els.llmXOut).join('\n'), prev: () => texts(els.llmXPrev).join('\n') };
}
const server = (over = {}) => (p) => (over[p] || ({
  '/api/llm/explore/start': () => reply(200, { success: true, session: session(), reminder: 'Round 1 of 3: nothing has been sent.' }),
  '/api/llm/explore/stop': () => reply(200, { success: true, session: session('stopped') }),
  '/api/llm/case/preview': () => reply(200, PREVIEW),
  '/api/llm/explore/continue': () => reply(200, ANSWER(SQLSTEP, 'awaiting-review'))
}[p]))();

test('static: the box is inside the LLM panel, shown by consent, text only, only the explorer routes', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.ok(block.indexOf('id="llmPanel"') < block.indexOf('id="llmExp"') && block.indexOf('id="llmExp"') < block.indexOf('</section>'));
  assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(/);
  assert.deepStrictEqual([...new Set([...mine().matchAll(/'(\/api\/[a-z/-]+)'/g)].map(m => m[1]))].sort(), ['/api/llm/case/preview', '/api/llm/explore/continue', '/api/llm/explore/start', '/api/llm/explore/stop']);
  assert.match(scripts.find(x => x.includes('llmToggle')), /\$\('llmExp'\)/);
});

test('nothing is sent or previewed without Start; Preview needs a result in Output', async () => {
  const a = await boot(server()); assert.deepStrictEqual([a.els.llmXPreview.disabled, a.els.llmXSend.disabled, a.els.llmXStop.disabled], [true, true, true]);
  const b = await boot(server(), { result: null }); await b.click('llmXStart'); assert.strictEqual(b.els.llmXPreview.disabled, true); assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/llm/explore/start']);
});

test('Start posts mode and rounds; a bad round count is refused in the page', async () => {
  const b = await boot(server()); b.els.llmXRounds.value = '25'; await b.click('llmXStart'); assert.strictEqual(b.calls.length, 0);
  b.els.llmXRounds.value = '3'; await b.click('llmXStart');
  assert.deepStrictEqual(b.calls, [{ path: '/api/llm/explore/start', body: { mode: 'v2', rounds: 3 } }]);
  assert.match(b.els.llmXMsg.textContent, /nothing has been sent/); assert.deepStrictEqual([b.els.llmXStart.disabled, b.els.llmXStop.disabled, b.els.llmXPreview.disabled], [true, false, false]);
});

test('Preview shows the exact payload; Send posts ids only, shows badge, marks findings and the step as text, and never runs it', async () => {
  const b = await boot(server()); await b.click('llmXStart'); await b.click('llmXPreview');
  assert.deepStrictEqual(b.calls[1], { path: '/api/llm/case/preview', body: { feature: 'explorer', exploreId: ID, mode: 'v2', result: { sections: [] } } });
  assert.ok(b.prev().includes('Preview only, nothing has been sent') && b.prev().includes('"a": 1') && b.prev().includes('Round 1 of 3')); assert.strictEqual(b.els.llmXSend.disabled, false);
  await b.click('llmXSend');
  assert.deepStrictEqual(b.calls[2], { path: '/api/llm/explore/continue', body: { exploreId: ID, previewId: PID } });
  const o = b.out(); assert.ok(o.includes('Case data was sent to stub/model') && o.includes('<b>f</b>') && o.includes('Unverified') && o.includes('Proposed query (AI-written, not run): Codes') && o.includes('SELECT code FROM dx'));
  assert.match(b.els.llmXMsg.textContent, /waiting for review/); assert.strictEqual(b.calls.length, 3);
  assert.deepStrictEqual([b.els.llmXSend.disabled, b.els.llmXPreview.disabled, b.els.llmXStop.disabled], [true, true, false]); assert.strictEqual(b.prev(), '');
});

test('a 409 keeps the preview; a failure after sending drops it and still shows the badge', async () => {
  const a = await boot(server({ '/api/llm/explore/continue': () => reply(409, { success: false, code: 'PREVIEW_NOT_FOUND', error: 'Preview first.' }) }));
  await a.click('llmXStart'); await a.click('llmXPreview'); await a.click('llmXSend'); assert.strictEqual(a.els.llmXMsg.textContent, 'Preview first.'); assert.strictEqual(a.els.llmXSend.disabled, false);
  const b = await boot(server({ '/api/llm/explore/continue': () => reply(502, { success: false, error: 'Bad reply.', sent: true, egress: EGRESS }) }));
  await b.click('llmXStart'); await b.click('llmXPreview'); await b.click('llmXSend');
  assert.match(b.out(), /Case data was sent/); assert.strictEqual(b.els.llmXSend.disabled, true); assert.strictEqual(b.els.llmXMsg.textContent, 'Bad reply.');
});

test('a new Output result drops the held preview; Stop posts the id and ends the exploration; a late answer after Stop is not shown', async () => {
  const b = await boot(server()); await b.click('llmXStart'); await b.click('llmXPreview');
  b.doc.dispatchEvent({ type: 'result-ready' }); assert.strictEqual(b.prev(), ''); assert.strictEqual(b.els.llmXSend.disabled, true);
  await b.click('llmXPreview'); await b.click('llmXStop');
  assert.deepStrictEqual(b.calls.at(-1), { path: '/api/llm/explore/stop', body: { exploreId: ID } }); assert.deepStrictEqual([b.els.llmXStart.disabled, b.els.llmXStop.disabled, b.els.llmXSend.disabled], [false, true, true]);
  let release; const gate = new Promise(r => { release = r; });
  const c = await boot(server({ '/api/llm/explore/continue': async () => { await gate; return reply(200, ANSWER(null)); } })); await c.click('llmXStart'); await c.click('llmXPreview');
  const going = c.els.llmXSend.fire('click'); await c.tick(); await c.els.llmXStop.fire('click'); release(); await going; await c.tick();
  assert.strictEqual(c.out(), '');
});
