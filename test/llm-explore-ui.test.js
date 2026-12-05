'use strict';
// Checks for rows F6b1 and F6b2: the explorer box in the LLM panel (rounds, and the actions on a proposed step). The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmExp', 'llmXMode', 'llmXRounds', 'llmXStart', 'llmXStop', 'llmXPreview', 'llmXSend', 'llmXMsg', 'llmXPrev', 'llmXOut', 'llmXStep', 'llmXRunA', 'llmXRev', 'llmXSql', 'llmXApprove', 'llmXReject'];
const mine = () => scripts.find(x => x.includes('llmXStart') && x.includes('DOMContentLoaded'));
const ID = 'e'.repeat(32), PID = 'a'.repeat(32), EGRESS = { model: 'stub/model', sentAt: '2026-12-03T00:00:00.000Z', disclaimerVersion: 'DISC-1' };
const session = (state = 'ready', rounds = 0) => ({ id: ID, mode: 'v2', maxRounds: 3, rounds, state, busy: false, log: [] });
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const PREVIEW = { success: true, previewId: PID, feature: 'explorer', mode: 'v2', round: 1, reminder: 'Round 1 of 3: nothing has been sent.', payload: { a: 1 }, bytes: 7, payloadHash: 'h'.repeat(8), categories: ['conditions'], notes: [] };
const ANSWER = (next, state = 'ready') => ({ success: true, round: 1, egress: EGRESS, notes: [], counts: { total: 1, verified: 0, unverified: 1 }, findings: [{ text: '<b>f</b>', verified: false, evidence: [] }], step: next ? next.kind : 'none', next: next || null, session: session(state, 1) });
const SQLSTEP = { kind: 'sql', title: 'Codes', sql: 'SELECT code FROM dx', reason: 'Because.' };

const GIVEN = { success: true, round: 1, session: session('ready', 0), ticket: 't1', messages: [{ role: 'user', content: 'M' }], maxTokens: 2000, egress: EGRESS };
const CASES = ['batch:demo/pat-77'];
async function boot(responder, { result = { sections: [] }, basket = CASES, unset = false, failChat = '' } = {}) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.llmXMode.value = 'v2'; els.llmXRounds.value = '3';
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const sent = [], LLMBrowser = { isConfigured: () => !unset, settings: () => ({ model: 'stub/model' }), chat: async m => { sent.push(m); if (failChat) throw new Error(failChat); return { text: 'REPLY', model: 'stub/model' }; } };
  const calls = [], sb = { LLMBrowser, window: {}, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } },
    fetch: async (p, init = {}) => { const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ path: p, body }); return responder(p, body); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  if (result) vm.runInContext(`S.result = ${JSON.stringify(result)};`, sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  const click = async id => { await els[id].fire('click'); await tick(); };
  return { els, calls, sent, tick, click, doc, out: () => texts(els.llmXOut).join('\n'), prev: () => texts(els.llmXPrev).join('\n') };
}
const server = (over = {}) => (p) => (over[p] || ({
  '/api/llm/explore/start': () => reply(200, { success: true, session: session(), reminder: 'Round 1 of 3: nothing has been sent.' }),
  '/api/llm/explore/stop': () => reply(200, { success: true, session: session('stopped') }),
  '/api/llm/case/preview': () => reply(200, PREVIEW),
  '/api/llm/explore/continue': () => reply(200, GIVEN),
  '/api/llm/explore/check': () => reply(200, ANSWER(SQLSTEP, 'awaiting-review'))
}[p]))();

test('static: the box is inside the LLM panel, shown by consent, text only, only the explorer routes', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.ok(block.indexOf('id="llmPanel"') < block.indexOf('id="llmExp"') && block.indexOf('id="llmExp"') < block.indexOf('</section>'));
  assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(/);
  assert.deepStrictEqual([...new Set([...mine().matchAll(/'(\/api\/[a-z/-]+)'/g)].map(m => m[1]))].sort(), ['/api/case-analytics/run', '/api/llm/case/preview', '/api/llm/explore/check', '/api/llm/explore/continue', '/api/llm/explore/review', '/api/llm/explore/start', '/api/llm/explore/stop']);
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
  assert.deepStrictEqual(b.calls[2], { path: '/api/llm/explore/continue', body: { exploreId: ID, previewId: PID, model: 'stub/model' } });
  assert.deepStrictEqual(b.calls[3], { path: '/api/llm/explore/check', body: { exploreId: ID, ticket: 't1', reply: 'REPLY' } }); assert.deepStrictEqual(b.sent, [GIVEN.messages]);
  const o = b.out(); assert.ok(o.includes('Case data was sent to stub/model') && o.includes('<b>f</b>') && o.includes('Unverified') && o.includes('Proposed query (AI-written, not run): Codes') && o.includes('SELECT code FROM dx'));
  assert.match(b.els.llmXMsg.textContent, /waiting for your review/); assert.strictEqual(b.calls.length, 4); assert.strictEqual(b.els.llmXSql.value, SQLSTEP.sql);
  assert.deepStrictEqual([b.els.llmXSend.disabled, b.els.llmXPreview.disabled, b.els.llmXStop.disabled], [true, true, false]); assert.strictEqual(b.prev(), '');
});

test('a 409 keeps the preview; a failure after sending drops it and still shows the badge', async () => {
  const a = await boot(server({ '/api/llm/explore/continue': () => reply(409, { success: false, code: 'PREVIEW_NOT_FOUND', error: 'Preview first.' }) }));
  await a.click('llmXStart'); await a.click('llmXPreview'); await a.click('llmXSend'); assert.strictEqual(a.els.llmXMsg.textContent, 'Preview first.'); assert.strictEqual(a.els.llmXSend.disabled, false);
  const b = await boot(server({ '/api/llm/explore/check': () => reply(422, { success: false, error: 'Bad reply.', sent: true, egress: EGRESS, session: session('ready', 1) }) }));
  await b.click('llmXStart'); await b.click('llmXPreview'); await b.click('llmXSend');
  assert.match(b.out(), /Case data was sent/); assert.strictEqual(b.els.llmXSend.disabled, true); assert.strictEqual(b.els.llmXMsg.textContent, 'Bad reply.');
});

test('A5c: without browser AI settings nothing is released; a failed model call is reported with failed: true and shows the badge', async () => {
  const a = await boot(server(), { unset: true }); await a.click('llmXStart'); await a.click('llmXPreview'); await a.click('llmXSend');
  assert.strictEqual(a.calls.length, 2); assert.match(a.els.llmXMsg.textContent, /Connect tab/); assert.strictEqual(a.els.llmXSend.disabled, false);
  const b = await boot(server({ '/api/llm/explore/check': () => reply(200, { success: true, round: 1, session: session('ready', 1), sent: true, egress: EGRESS }) }), { failChat: 'No answer.' });
  await round(b); assert.deepStrictEqual(b.calls[3], { path: '/api/llm/explore/check', body: { exploreId: ID, ticket: 't1', failed: true } });
  assert.match(b.out(), /Case data was sent/); assert.match(b.els.llmXMsg.textContent, /^No answer\. This round was used/); assert.strictEqual(b.els.llmXPreview.disabled, false); assert.strictEqual(b.els.llmXStep.hidden, true);
});

test('a new Output result drops the held preview; Stop posts the id and ends the exploration; a late answer after Stop is not shown', async () => {
  const b = await boot(server()); await b.click('llmXStart'); await b.click('llmXPreview');
  b.doc.dispatchEvent({ type: 'result-ready' }); assert.strictEqual(b.prev(), ''); assert.strictEqual(b.els.llmXSend.disabled, true);
  await b.click('llmXPreview'); await b.click('llmXStop');
  assert.deepStrictEqual(b.calls.at(-1), { path: '/api/llm/explore/stop', body: { exploreId: ID } }); assert.deepStrictEqual([b.els.llmXStart.disabled, b.els.llmXStop.disabled, b.els.llmXSend.disabled], [false, true, true]);
  let release; const gate = new Promise(r => { release = r; });
  const c = await boot(server({ '/api/llm/explore/check': async () => { await gate; return reply(200, ANSWER(null)); } })); await c.click('llmXStart'); await c.click('llmXPreview');
  const going = c.els.llmXSend.fire('click'); await c.tick(); await c.els.llmXStop.fire('click'); release(); await going; await c.tick();
  assert.strictEqual(c.out(), '');
});

const round = async b => { await b.click('llmXStart'); await b.click('llmXPreview'); await b.click('llmXSend'); };
const ANA = { kind: 'analytic', id: 'problem-list', title: 'Problem list', reason: 'r' };
const RAN = { success: true, result: { sections: [] }, rowCount: 1, truncated: false, edited: true, session: session('ready', 1) };

test('F6b2: an analytic step runs only on its click, on the basket, and its Result goes to Output', async () => {
  const b = await boot(server({ '/api/llm/explore/check': () => reply(200, ANSWER(ANA)), '/api/case-analytics/run': () => reply(200, { success: true, result: { sections: [] } }) }));
  let got = 0; b.doc.addEventListener('result-ready', () => { got++; }); await round(b);
  assert.strictEqual(b.calls.length, 4); assert.deepStrictEqual([b.els.llmXRunA.hidden, b.els.llmXRunA.disabled, b.els.llmXRev.hidden], [false, false, true]);
  await b.click('llmXRunA'); assert.deepStrictEqual(b.calls[4], { path: '/api/case-analytics/run', body: { id: 'problem-list', cases: CASES, mode: 'v2' } });
  assert.strictEqual(got, 1); assert.strictEqual(b.els.llmXStep.hidden, true); assert.match(b.els.llmXMsg.textContent, /Output tab/);
  const n = await boot(server({ '/api/llm/explore/check': () => reply(200, ANSWER(ANA)) }), { basket: [] }); await round(n); assert.strictEqual(n.els.llmXRunA.disabled, true);
});

test('F6b2: Approve posts the edited SQL and the basket; a refused run keeps the review open; Reject posts no SQL', async () => {
  const go = () => reply(200, ANSWER(SQLSTEP, 'awaiting-review')), bad = () => reply(422, { success: false, code: 'QUERY_REFUSED', error: 'Not allowed.' });
  const a = await boot(server({ '/api/llm/explore/check': go, '/api/llm/explore/review': bad })); await round(a);
  a.els.llmXSql.value = 'SELECT 1'; await a.els.llmXSql.fire('input'); await a.click('llmXApprove');
  assert.deepStrictEqual(a.calls[4], { path: '/api/llm/explore/review', body: { exploreId: ID, decision: 'approve', cases: CASES, sql: 'SELECT 1' } });
  assert.strictEqual(a.els.llmXMsg.textContent, 'Not allowed.'); assert.deepStrictEqual([a.els.llmXRev.hidden, a.els.llmXSql.value, a.els.llmXApprove.disabled], [false, 'SELECT 1', false]);
  const b = await boot(server({ '/api/llm/explore/check': go, '/api/llm/explore/review': () => reply(200, RAN) })); let got = 0; b.doc.addEventListener('result-ready', () => { got++; }); await round(b); await b.click('llmXApprove');
  assert.strictEqual(got, 1); assert.match(b.els.llmXMsg.textContent, /1 row\(s\).*your edited SQL/); assert.strictEqual(b.els.llmXStep.hidden, true); assert.strictEqual(b.els.llmXPreview.disabled, false);
  const c = await boot(server({ '/api/llm/explore/check': go, '/api/llm/explore/review': () => reply(200, { success: true, session: session('ready', 1) }) })); await round(c); await c.click('llmXReject');
  assert.deepStrictEqual(c.calls[4], { path: '/api/llm/explore/review', body: { exploreId: ID, decision: 'reject' } }); assert.strictEqual(c.els.llmXStep.hidden, true); assert.strictEqual(c.els.llmXPreview.disabled, false);
  const n = await boot(server({ '/api/llm/explore/check': go }), { basket: [] }); await round(n); assert.strictEqual(n.els.llmXApprove.disabled, true); assert.strictEqual(n.els.llmXReject.disabled, false);
});

// ---- row I6b2c: mobile and accessibility, query box and case explorer ----
test('I6b2c static: visible labels name the controls, status lines can take focus, long outputs are not live regions', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  const tag = id => block.match(new RegExp(`id="${id}"[^>]*>`))[0];
  for (const id of ['llmQ', 'llmQMode', 'llmQSql', 'llmXMode', 'llmXRounds', 'llmXSql']) assert.doesNotMatch(tag(id), /aria-label/, id);
  for (const id of ['llmQMsg', 'llmXMsg']) { assert.match(tag(id), /role="status"/, id); assert.match(tag(id), /tabindex="-1"/, id); }
  for (const id of ['llmXPrev', 'llmXOut']) assert.doesNotMatch(tag(id), /aria-live/, id);
});

test('I6b2c: after a request the status line takes focus, unless the person has moved to another control', async () => {
  const b = await boot(server()); let n = 0; b.els.llmXMsg.focus = () => n++;
  await b.click('llmXStart'); assert.strictEqual(n, 1);
  b.doc.activeElement = { disabled: false };
  await b.click('llmXPreview'); assert.strictEqual(n, 1);
});

