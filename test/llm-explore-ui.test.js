'use strict';
// Checks for rows F6b1, F6b2 and S34.23b3: the explorer box in the LLM panel (rounds, and the actions on a proposed step). The page script runs against a tiny fake DOM.
// The explorer itself is the real llm-explore-browser.js (as window.llmExploreApp); only the model (`chat`), the audit, the query run and the analytic run are stubs. No /api/llm/* route is used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const P = require('../llm-payload-browser'), Prep = require('../llm-prepare-browser'), Ev = require('../llm-evidence-browser'), X = require('../llm-explore-browser');
P.configure({ validateResult: require('../result-check-browser').validateResult });

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmExp', 'llmXMode', 'llmXRounds', 'llmXStart', 'llmXStop', 'llmXPreview', 'llmXSend', 'llmXMsg', 'llmXPrev', 'llmXOut', 'llmXStep', 'llmXRunA', 'llmXRev', 'llmXSql', 'llmXApprove', 'llmXReject'];
const mine = () => scripts.find(x => x.includes('llmXStart') && x.includes('DOMContentLoaded'));
const CATALOG = [{ id: 'problem-list', title: 'Problem list', modes: ['v1', 'v2', 'v4'] }];
const table = rows => ({ id: 't', title: 'Problems', kind: 'table', cols: ['patient_id', 'code'], rows });
const RESULT = () => ({ provider: 'case-query', runId: 'run-1', mode: 'v2', scope: { cases: ['pat-77', 'pat-78'], asOf: null }, sections: [table([['pat-77', '44054006']])], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
const REPLY = next => JSON.stringify({ findings: [{ text: '<b>f</b>', evidence: [] }], next });
const SQL = 'SELECT code FROM dx', SQLSTEP = { kind: 'sql', title: 'Codes', sql: SQL, reason: 'Because.' }, ANA = { kind: 'analytic', id: 'problem-list', reason: 'r' };
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const CASES = ['batch:demo/pat-77'];

// opts: next (what the model proposes), text (raw reply), result, basket, unset, failChat, auditFail, run (query run stub), gate (promise the model waits for)
async function boot({ next = SQLSTEP, text, result = RESULT(), basket = CASES, unset = false, failChat = '', auditFail = false, run, analytic, gate } = {}) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.llmXMode.value = 'v2'; els.llmXRounds.value = '3';
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const sent = [], audits = [], calls = [];
  const LLMBrowser = { isConfigured: () => !unset, settings: () => ({ model: 'stub/model' }), chat: async m => { sent.push(m); if (gate) await gate; if (failChat) throw new Error(failChat); return { text: text !== undefined ? text : REPLY(next), model: 'stub/model' }; } };
  const app = X.create({ payload: P, prepare: Prep, evidence: Ev, chat: LLMBrowser.chat, disclaimerVersion: 'DISC-1', getCatalog: () => CATALOG,
    audit: async d => { if (auditFail) throw new Error('down'); audits.push(d); },
    runQuery: async a => { calls.push({ path: '/api/query/run', body: a }); const r = run ? run(a) : { result: RESULT(), rowCount: 1, truncated: false }; if (r.error) throw Object.assign(new Error(r.error), { status: 422 }); return r; } });
  const sb = { LLMBrowser, window: { llmExploreApp: app, llmExploreCatalog: async () => {} }, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } },
    fetch: async (p, init = {}) => { const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ path: p, body }); return analytic ? analytic(p, body) : reply(200, { success: true, result: RESULT() }); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  if (result) vm.runInContext(`S.result = ${JSON.stringify(result)};`, sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  const click = async id => { await els[id].fire('click'); await tick(); };
  return { els, calls, sent, audits, app, tick, click, doc, out: () => texts(els.llmXOut).join('\n'), prev: () => texts(els.llmXPrev).join('\n') };
}
const round = async b => { await b.click('llmXStart'); await b.click('llmXPreview'); await b.click('llmXSend'); };

test('static: the box is inside the LLM panel, shown by consent, text only, and calls no explorer or LLM route', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.ok(block.indexOf('id="llmPanel"') < block.indexOf('id="llmExp"') && block.indexOf('id="llmExp"') < block.indexOf('</section>'));
  assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(/);
  assert.deepStrictEqual([...new Set([...mine().matchAll(/'(\/api\/[a-z/-]+)'/g)].map(m => m[1]))].sort(), ['/api/case-analytics/run']);
  assert.match(index, /window\.llmExploreApp = LLMExplore\.create\(/); assert.match(index, /runQuery: a => api\('\/api\/query\/run'/);
  assert.match(scripts.find(x => x.includes('llmToggle')), /\$\('llmExp'\)/);
});

test('nothing is sent or previewed without Start; Preview needs a result in Output', async () => {
  const a = await boot(); assert.deepStrictEqual([a.els.llmXPreview.disabled, a.els.llmXSend.disabled, a.els.llmXStop.disabled], [true, true, true]);
  const b = await boot({ result: null }); await b.click('llmXStart'); assert.strictEqual(b.els.llmXPreview.disabled, true); assert.strictEqual(b.sent.length + b.audits.length + b.calls.length, 0);
});

test('Start uses the mode and rounds; a bad round count is refused in the page', async () => {
  const b = await boot(); b.els.llmXRounds.value = '25'; await b.click('llmXStart'); assert.strictEqual(b.els.llmXStart.disabled, false);
  b.els.llmXRounds.value = '3'; await b.click('llmXStart');
  assert.match(b.els.llmXMsg.textContent, /nothing has been sent/); assert.deepStrictEqual([b.els.llmXStart.disabled, b.els.llmXStop.disabled, b.els.llmXPreview.disabled], [true, false, false]);
  assert.strictEqual(b.calls.length, 0);
});

test('Preview shows the exact payload; Send audits, sends once, shows badge, marks findings and the step as text, and never runs it', async () => {
  const b = await boot(); await b.click('llmXStart'); await b.click('llmXPreview');
  assert.ok(b.prev().includes('Preview only, nothing has been sent') && b.prev().includes('44054006') && b.prev().includes('Round 1 of 3')); assert.strictEqual(b.els.llmXSend.disabled, false);
  assert.strictEqual(b.sent.length + b.audits.length, 0);
  await b.click('llmXSend');
  assert.strictEqual(b.audits.length, 1); assert.strictEqual(b.audits[0].feature, 'explorer'); assert.strictEqual(b.audits[0].model, 'stub/model'); assert.strictEqual(b.sent.length, 1);
  const o = b.out(); assert.ok(o.includes('Case data was sent to stub/model') && o.includes('<b>f</b>') && o.includes('Unverified') && o.includes('Proposed query (AI-written, not run): Codes') && o.includes(SQL));
  assert.match(b.els.llmXMsg.textContent, /waiting for your review/); assert.strictEqual(b.calls.length, 0); assert.strictEqual(b.els.llmXSql.value, SQL);
  assert.deepStrictEqual([b.els.llmXSend.disabled, b.els.llmXPreview.disabled, b.els.llmXStop.disabled], [true, true, false]); assert.strictEqual(b.prev(), '');
});

test('a failed audit sends nothing; an unreadable reply drops the preview, uses the round and still shows the badge', async () => {
  const a = await boot({ auditFail: true }); await round(a);
  assert.strictEqual(a.sent.length, 0); assert.match(a.els.llmXMsg.textContent, /audit log, so nothing was sent/); assert.strictEqual(a.els.llmXSend.disabled, true); assert.strictEqual(a.out(), '');
  const b = await boot({ text: 'not json' }); await round(b);
  assert.match(b.out(), /Case data was sent/); assert.strictEqual(b.els.llmXSend.disabled, true); assert.strictEqual(b.els.llmXMsg.className, 'chip bad'); assert.strictEqual(b.els.llmXPreview.disabled, false);
});

test('A5c: without browser AI settings nothing is released; a failed model call uses the round and shows the badge', async () => {
  const a = await boot({ unset: true }); await round(a);
  assert.strictEqual(a.audits.length + a.sent.length, 0); assert.match(a.els.llmXMsg.textContent, /Connect tab/); assert.strictEqual(a.els.llmXSend.disabled, false);
  const b = await boot({ failChat: 'No answer.' }); await round(b);
  assert.match(b.out(), /Case data was sent/); assert.match(b.els.llmXMsg.textContent, /^No answer\. This round was used/); assert.strictEqual(b.els.llmXPreview.disabled, false); assert.strictEqual(b.els.llmXStep.hidden, true);
});

test('a new Output result drops the held preview; Stop ends the exploration; a late answer after Stop is not shown', async () => {
  const b = await boot(); await b.click('llmXStart'); await b.click('llmXPreview');
  b.doc.dispatchEvent({ type: 'result-ready' }); assert.strictEqual(b.prev(), ''); assert.strictEqual(b.els.llmXSend.disabled, true);
  await b.click('llmXPreview'); await b.click('llmXStop');
  assert.deepStrictEqual([b.els.llmXStart.disabled, b.els.llmXStop.disabled, b.els.llmXSend.disabled], [false, true, true]); assert.match(b.els.llmXMsg.textContent, /stopped/);
  let release; const gate = new Promise(r => { release = r; });
  const c = await boot({ gate, next: null }); await c.click('llmXStart'); await c.click('llmXPreview');
  const going = c.els.llmXSend.fire('click'); await c.tick(); await c.els.llmXStop.fire('click'); release(); await going; await c.tick();
  assert.strictEqual(c.out(), '');
});

test('F6b2: an analytic step runs only on its click, on the basket, and its Result goes to Output', async () => {
  const b = await boot({ next: ANA }); let got = 0; b.doc.addEventListener('result-ready', () => { got++; }); await round(b);
  assert.strictEqual(b.calls.length, 0); assert.deepStrictEqual([b.els.llmXRunA.hidden, b.els.llmXRunA.disabled, b.els.llmXRev.hidden], [false, false, true]);
  await b.click('llmXRunA'); assert.deepStrictEqual(JSON.parse(JSON.stringify(b.calls[0])), { path: '/api/case-analytics/run', body: { id: 'problem-list', cases: CASES, mode: 'v2' } });
  assert.strictEqual(got, 1); assert.strictEqual(b.els.llmXStep.hidden, true); assert.match(b.els.llmXMsg.textContent, /Output tab/);
  const n = await boot({ next: ANA, basket: [] }); await round(n); assert.strictEqual(n.els.llmXRunA.disabled, true);
});

test('F6b2: Approve runs the edited SQL on the basket through the guarded run; a refused run keeps the review open; Reject runs nothing', async () => {
  const a = await boot({ run: () => ({ error: 'Not allowed.' }) }); await round(a);
  a.els.llmXSql.value = 'SELECT 1'; await a.els.llmXSql.fire('input'); await a.click('llmXApprove');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(a.calls[0])), { path: '/api/query/run', body: { cases: CASES, mode: 'v2', sql: 'SELECT 1' } });
  assert.strictEqual(a.els.llmXMsg.textContent, 'Not allowed.'); assert.deepStrictEqual([a.els.llmXRev.hidden, a.els.llmXSql.value, a.els.llmXApprove.disabled], [false, 'SELECT 1', false]);
  const b = await boot(); let got = 0; b.doc.addEventListener('result-ready', () => { got++; }); await round(b); b.els.llmXSql.value = 'SELECT 1'; await b.els.llmXSql.fire('input'); await b.click('llmXApprove');
  assert.strictEqual(got, 1); assert.match(b.els.llmXMsg.textContent, /1 row\(s\).*your edited SQL/); assert.strictEqual(b.els.llmXStep.hidden, true); assert.strictEqual(b.els.llmXPreview.disabled, false);
  const c = await boot(); await round(c); await c.click('llmXReject');
  assert.strictEqual(c.calls.length, 0); assert.strictEqual(c.els.llmXStep.hidden, true); assert.strictEqual(c.els.llmXPreview.disabled, false);
  const n = await boot({ basket: [] }); await round(n); assert.strictEqual(n.els.llmXApprove.disabled, true); assert.strictEqual(n.els.llmXReject.disabled, false);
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
  const b = await boot(); let n = 0; b.els.llmXMsg.focus = () => n++;
  await b.click('llmXStart'); assert.strictEqual(n, 1);
  b.doc.activeElement = { disabled: false };
  await b.click('llmXPreview'); assert.strictEqual(n, 1);
});

