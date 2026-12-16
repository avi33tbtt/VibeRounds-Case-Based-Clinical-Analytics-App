'use strict';
// Checks for rows G2b4a to G2b4c: the code review box in the LLM panel (the list, Propose, Approve, Edit, Reject, bulk approve, stored decisions). The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const AIAudit = require('../ai-audit-browser');
const { sha256 } = require('../llm-payload-browser');
const EnrichPropose = require('../enrichment-propose-browser');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmRev', 'llmRvDom', 'llmRvLoad', 'llmRvMsg', 'llmRvOut', 'llmRvProp', 'llmRvEdit', 'llmRvEditFor', 'llmRvSys', 'llmRvCode', 'llmRvDisp', 'llmRvEditSave', 'llmRvEditCancel', 'llmRvConf', 'llmRvTick', 'llmRvBulk', 'llmRvSt', 'llmRvShow', 'llmRvPrev', 'llmRvNext', 'llmRvSMsg', 'llmRvSOut'];
const mine = () => scripts.find(x => x.includes('llmRvLoad') && x.includes('DOMContentLoaded'));
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const COV = { success: true, domain: 'dx', coverage: { cases: [], totals: { cases: 2, records: 9, codedBySource: 3, codedByEnrichment: 1, stillUncoded: 4, uncodedWithoutText: 1 },
  strings: [{ text: '<b>sugar</b> diabetes', records: 3, cases: 2, enrichment: null }, { text: 'htn', records: 1, cases: 1, enrichment: { status: 'proposed', assertion: 'confirmed', system: 'S', code: '38341003' } },
    { text: 'done', records: 1, cases: 1, enrichment: { status: 'approved', assertion: 'confirmed', system: 'S', code: '1' } }, { text: 'zzz', records: 1, cases: 1, enrichment: null }], stringsTotal: 6, truncated: true, notes: ['A note.'] },
  candidates: { counts: { notListed: 1 }, strings: [{ text: '<b>sugar</b> diabetes', candidates: [{ system: 'SNOMED', code: '44054006', display: 'Diabetes mellitus type 2' }] }, { text: 'htn', candidates: [{ system: 'SNOMED', code: '38341003', display: 'Hypertensive disorder' }] }, { text: 'zzz', candidates: [] }] } };

async function boot(responder, basket = ['batch:demo/p1', 'batch:demo/p2'], { unset = false, failChat = '' } = {}) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.llmRvDom.value = 'dx'; els.llmRvEdit.hidden = true; els.llmRvConf.value = '0.9'; els.llmRvSt.value = ''; els.llmRvPrev.disabled = els.llmRvNext.disabled = true;
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const REPLY_JSON = JSON.stringify({ results: [{ i: 0, code: '44054006', assertion: 'confirmed', confidence: 0.9 }] });
  const sent = [], LLMBrowser = { isConfigured: () => !unset, settings: () => ({ model: 'stub/model' }), chat: async m => { sent.push(m); if (failChat) throw new Error(failChat); return { text: REPLY_JSON, model: 'stub/model' }; } };
  const calls = [], sb = { LLMBrowser, EnrichPropose, document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } },
    fetch: async (p, init = {}) => { calls.push({ path: p, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined }); return responder(p, init.method || 'GET'); } };
  sb.posted = []; sb.aiAudit = AIAudit.create({ sha256, post: async (p, b) => { if (sb.auditDown) throw new Error('503'); sb.posted.push(b); } });
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  return { els, calls, sent, tick, doc, sb, click: async () => { await els.llmRvLoad.fire('click'); await tick(); }, out: () => texts(els.llmRvOut).join('\n') };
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


const btns = (b, label) => { const all = []; const walk = n => { for (const c of n.children) { if (c.textContent === label && c.listeners.click) all.push(c); walk(c); } }; walk(b.els.llmRvOut); return all; };
const CAND = [{ system: 'SNOMED', code: '44054006', display: 'Diabetes mellitus type 2' }];
const BATCHES = { success: true, batches: [{ index: 0, items: [{ i: 0, text: '<b>sugar</b> diabetes', candidates: CAND }] }, { index: 1, items: [{ i: 0, text: 'zzz', candidates: CAND }] }] };
const ok = (over = {}) => (p, m) => { const k = m + ' ' + p.split('?')[0]; if (over[k]) return over[k](); if (m === 'GET') return reply(200, COV); if (k === 'POST /api/enrichment/propose/prepare') return reply(200, BATCHES); return reply(200, { success: true }); };
const calls = b => b.calls;
const writes = b => b.calls.filter(c => c.method !== 'GET');

test('G2b4a part: loading alone never writes', async () => {
  const b = await boot(ok()); await b.click(); assert.strictEqual(writes(b).length, 0); assert.doesNotMatch(mine(), /\/api\/llm\//);
});

test('Propose sends only the strings without a stored decision, with the domain, then loads the list again', async () => {
  const b = await boot(ok()); assert.strictEqual(b.els.llmRvProp.disabled, true); await b.click(); assert.strictEqual(b.els.llmRvProp.disabled, false);
  await b.els.llmRvProp.fire('click'); await b.tick(); const w = writes(b);
  assert.deepStrictEqual(w.map(c => [c.method, c.path]), [['POST', '/api/enrichment/propose/prepare'], ['POST', '/api/enrichment/propose/store'], ['POST', '/api/enrichment/propose/store']]); assert.deepStrictEqual(w[0].body, { domain: 'dx', strings: ['<b>sugar</b> diabetes', 'zzz'] });
  assert.deepStrictEqual(w[1].body, { domain: 'dx', picks: [{ text: '<b>sugar</b> diabetes', code: '44054006', assertion: 'confirmed', confidence: 0.9 }], model: 'stub/model' });
  assert.deepStrictEqual(w[2].body, { domain: 'dx', picks: [{ text: 'zzz', code: '44054006', assertion: 'confirmed', confidence: 0.9 }], model: 'stub/model' });
  assert.strictEqual(b.sent.length, 2); assert.strictEqual(b.sent[0][0].role, 'system'); assert.match(b.sent[0][1].content, /sugar/);
  assert.ok(!calls(b).some(c => /\/api\/enrichment\/propose$|propose\/check|\/api\/llm\//.test(c.path)));
  assert.strictEqual(b.calls.filter(c => c.method === 'GET').length, 2); assert.match(b.els.llmRvMsg.textContent, /^Proposed codes for 2 string\(s\) \(AI proposals, not reviewed\)\. Loaded 4/);
});

test('S34.24a3: a reply with no code or a code outside the candidates is sent as a text only, never as a code', async () => {
  const b = await boot(ok()); b.sb.LLMBrowser.chat = async () => ({ text: JSON.stringify({ results: [{ i: 0, code: '999', assertion: 'confirmed', confidence: 1 }] }), model: 'stub/model' });
  await b.click(); await b.els.llmRvProp.fire('click'); await b.tick();
  assert.deepStrictEqual(writes(b)[1].body.picks, [{ text: '<b>sugar</b> diabetes' }]);
});

test('Approve and Reject send the string in the body and the decision; buttons follow the stored status', async () => {
  const b = await boot(ok()); await b.click();
  assert.strictEqual(btns(b, 'Approve').length, 1); assert.strictEqual(btns(b, 'Reject').length, 4); assert.strictEqual(btns(b, 'Edit').length, 3);   // approved row: no Approve or Edit
  await btns(b, 'Approve')[0].fire('click'); await b.tick(); await b.tick();
  assert.deepStrictEqual(writes(b)[0], { path: '/api/enrichment/dx/decision', method: 'PUT', body: { text: 'htn', decision: 'approve' } }); assert.doesNotMatch(writes(b)[0].path, /htn/);
  await btns(b, 'Reject')[1].fire('click'); await b.tick(); await b.tick(); assert.deepStrictEqual(writes(b)[1].body, { text: 'htn', decision: 'reject' });
  assert.match(b.els.llmRvMsg.textContent, /^Rejected\. Loaded/);
});

test('Edit opens the form with the stored code; Save sends system, code and name; missing code is refused; Cancel closes', async () => {
  const b = await boot(ok()); await b.click(); const edits = btns(b, 'Edit'); await edits[1].fire('click');
  assert.strictEqual(b.els.llmRvEdit.hidden, false); assert.strictEqual(b.els.llmRvEditFor.textContent, 'htn'); assert.deepStrictEqual([b.els.llmRvSys.value, b.els.llmRvCode.value], ['S', '38341003']);
  b.els.llmRvCode.value = ''; await b.els.llmRvEditSave.fire('click'); await b.tick(); assert.strictEqual(writes(b).length, 0); assert.strictEqual(b.els.llmRvMsg.className, 'chip bad');
  b.els.llmRvSys.value = ' SNOMED '; b.els.llmRvCode.value = ' 38341003 '; b.els.llmRvDisp.value = 'Hypertensive disorder'; await b.els.llmRvEditSave.fire('click'); await b.tick(); await b.tick();
  assert.deepStrictEqual(writes(b)[0].body, { text: 'htn', decision: 'edit', system: 'SNOMED', code: '38341003', display: 'Hypertensive disorder' }); assert.strictEqual(b.els.llmRvEdit.hidden, true);
  await edits[0].fire('click'); await b.els.llmRvEditCancel.fire('click'); assert.strictEqual(b.els.llmRvEdit.hidden, true);
});

test('A5d: Propose needs the browser AI settings; one failed batch is counted, all failed is an error and the list is kept', async () => {
  const a = await boot(ok(), undefined, { unset: true }); await a.click(); await a.els.llmRvProp.fire('click'); await a.tick();
  assert.strictEqual(writes(a).length, 0); assert.match(a.els.llmRvMsg.textContent, /Connect tab/);
  let n = 0; const b = await boot(ok({ 'POST /api/enrichment/propose/store': () => (n++ ? reply(200, { success: true, remaining: 0 }) : reply(422, { success: false, error: 'Bad reply.' })) })); await b.click(); await b.els.llmRvProp.fire('click'); await b.tick();
  assert.match(b.els.llmRvMsg.textContent, /1 batch\(es\) failed/);
  const c = await boot(ok(), undefined, { failChat: 'No answer.' }); await c.click(); await c.els.llmRvProp.fire('click'); await c.tick();
  assert.strictEqual(c.els.llmRvMsg.textContent, 'No answer.'); assert.strictEqual(c.els.llmRvMsg.className, 'chip bad'); assert.strictEqual(writes(c).length, 1); assert.strictEqual(c.calls.filter(x => x.method === 'GET').length, 1);
});

test('a failed write is shown, the list stays, and a second click is not blocked', async () => {
  const b = await boot(ok({ 'PUT /api/enrichment/dx/decision': () => reply(409, { success: false, code: 'NO_CODE', error: 'That string has no stored code.' }) })); await b.click();
  await btns(b, 'Reject')[0].fire('click'); await b.tick(); assert.strictEqual(b.els.llmRvMsg.textContent, 'That string has no stored code.'); assert.strictEqual(b.els.llmRvMsg.className, 'chip bad'); assert.ok(b.out()); assert.strictEqual(b.els.llmRvLoad.disabled, false);
  const p = await boot(ok({ 'POST /api/enrichment/propose/prepare': () => reply(403, { success: false, code: 'LLM_NO_CONSENT', error: 'Accept the disclaimer first.' }) })); await p.click(); await p.els.llmRvProp.fire('click'); await p.tick();
  assert.strictEqual(p.els.llmRvMsg.textContent, 'Accept the disclaimer first.'); assert.strictEqual(p.calls.filter(c => c.method === 'GET').length, 1);
});

test('when the basket changes during a write the list is not redrawn', async () => {
  let release; const gate = new Promise(r => { release = r; }), b = await boot(async (p, m) => { if (m === 'PUT') await gate; return m === 'GET' ? reply(200, COV) : reply(200, { success: true }); });
  await b.click(); const pending = btns(b, 'Reject')[0].fire('click'); await b.tick(); b.doc.dispatchEvent({ type: 'basket-changed' }); release(); await pending; await b.tick();
  assert.strictEqual(b.out(), ''); assert.strictEqual(b.calls.filter(c => c.method === 'GET').length, 1); assert.match(b.els.llmRvMsg.textContent, /basket or domain changed/);
});

const row = (text, o = {}) => ({ domain: 'dx', text, status: 'proposed', assertion: 'confirmed', system: 'S', code: '1', display: 'd', confidence: 0.9, model: 'm/x', promptVersion: 'enrich-v1', reviewedBy: null, reviewedAt: null, bulkApproved: false, ...o });
const stored = (rows, total = rows.length) => ({ success: true, rows, counts: { proposed: 2, approved: 1, edited: 0, rejected: 1 }, total, limit: 20, offset: 0 });
const tickOn = b => { b.els.llmRvTick.checked = true; return b.els.llmRvTick.fire('change'); };

test('Bulk approve needs a loaded AI proposal and the tick; it sends the domain, the confidence and only the proposed, confirmed strings with a code', async () => {
  const b = await boot(ok({ 'POST /api/enrichment/bulk-approve': () => reply(200, { success: true, domain: 'dx', minConfidence: 0.8, approved: 1 }) }));
  assert.strictEqual(b.els.llmRvBulk.disabled, true); await b.click(); assert.strictEqual(b.els.llmRvBulk.disabled, true);   // loaded, but not ticked
  await tickOn(b); assert.strictEqual(b.els.llmRvBulk.disabled, false);
  b.els.llmRvConf.value = '0.8'; await b.els.llmRvBulk.fire('click'); await b.tick(); await b.tick();
  assert.deepStrictEqual(writes(b).map(c => [c.method, c.path, c.body]), [['POST', '/api/enrichment/bulk-approve', { domain: 'dx', minConfidence: 0.8, texts: ['htn'] }]]);
  assert.match(b.els.llmRvMsg.textContent, /^Approved 1 proposal\(s\) at confidence 0\.8 or more \(bulk approved\)\. Loaded/);
});

test('Bulk approve refuses a confidence outside 0.5 to 1 without calling the server, and is off when the list has no AI proposal', async () => {
  const b = await boot(ok()); await b.click(); await tickOn(b);
  for (const v of ['0.4', '1.1', '', 'x']) { b.els.llmRvConf.value = v; await b.els.llmRvBulk.fire('click'); await b.tick(); assert.strictEqual(writes(b).length, 0, v); assert.strictEqual(b.els.llmRvMsg.className, 'chip bad'); }
  const none = await boot((p, m) => reply(200, m === 'GET' ? { ...COV, coverage: { ...COV.coverage, strings: [COV.coverage.strings[0]] } } : { success: true })); await none.click(); await tickOn(none); assert.strictEqual(none.els.llmRvBulk.disabled, true);
});

test('Stored decisions: domain and status in the query, rows shown as text with AI marking, counts and paging', async () => {
  const b = await boot(ok({ 'GET /api/enrichment/proposals': () => reply(200, stored([row('<i>a</i>', { bulkApproved: true, status: 'approved', reviewedBy: 'me@x.org' }), row('b')], 45)) }));
  b.els.llmRvDom.value = 'rx'; b.els.llmRvSt.value = 'proposed'; await b.els.llmRvShow.fire('click'); await b.tick();
  assert.strictEqual(b.calls[0].path, '/api/enrichment/proposals?domain=rx&limit=20&offset=0&status=proposed');
  const o = (n => { const all = []; const w = x => { for (const c of x.children) { if (c.textContent) all.push(c.textContent); w(c); } }; w(n); return all.join('\n'); })(b.els.llmRvSOut);
  assert.ok(o.includes('<i>a</i>')); assert.match(o, /approved, bulk approved, S 1, confidence 0\.9, by me@x\.org/); assert.match(o, /proposed \(AI proposal, not reviewed\)/); assert.match(o, /Proposed 2, approved 1, edited 0, rejected 1\./);
  assert.strictEqual(b.els.llmRvSMsg.textContent, 'Showing 1 to 2 of 45.'); assert.deepStrictEqual([b.els.llmRvPrev.disabled, b.els.llmRvNext.disabled], [true, false]);
  await b.els.llmRvNext.fire('click'); await b.tick(); assert.match(b.calls[1].path, /offset=20/); assert.strictEqual(b.els.llmRvPrev.disabled, false);
  await b.els.llmRvPrev.fire('click'); await b.tick(); assert.match(b.calls[2].path, /offset=0/); assert.strictEqual(writes(b).length, 0);
});

test('Stored decisions: an error is shown; a domain or basket change clears the view and drops a late reply', async () => {
  const e = await boot(ok({ 'GET /api/enrichment/proposals': () => reply(400, { success: false, error: 'domain must be one of dx, rx.' }) })); await e.els.llmRvShow.fire('click'); await e.tick();
  assert.strictEqual(e.els.llmRvSMsg.textContent, 'domain must be one of dx, rx.'); assert.strictEqual(e.els.llmRvSMsg.className, 'chip bad');
  let release; const gate = new Promise(r => { release = r; }), b = await boot(async (p, m) => { if (p.startsWith('/api/enrichment/proposals')) { await gate; return reply(200, stored([row('late')])); } return reply(200, COV); });
  const pending = b.els.llmRvShow.fire('click'); await b.tick(); await b.els.llmRvDom.fire('change'); release(); await pending; await b.tick();
  assert.strictEqual(b.els.llmRvSOut.children.length, 0);
});

test('the script uses no innerHTML, no browser storage and no model route; writes go only to the propose, decision and bulk-approve routes', () => {
  const src = mine(); assert.doesNotMatch(src, /innerHTML|localStorage|sessionStorage|\/api\/llm\//);
  const paths = [...src.matchAll(/api\('(\/api\/[a-z\/-]+)/g)].map(m => m[1]); assert.deepStrictEqual([...new Set(paths)].sort(), ['/api/enrichment/', '/api/enrichment/bulk-approve', '/api/enrichment/coverage', '/api/enrichment/propose/prepare', '/api/enrichment/propose/store', '/api/enrichment/proposals'].sort());
});

// ---- row I6b3: mobile and accessibility, code review and enrichment view ----
test('I6b3 static: visible labels name the controls, status lines can take focus, lists are not live regions', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  const tag = id => block.match(new RegExp(`id="${id}"[^>]*>`))[0];
  for (const id of ['llmRvDom', 'llmRvSys', 'llmRvCode', 'llmRvDisp', 'llmRvConf', 'llmRvSt', 'llmEnMode', 'llmCmpId', 'llmCmpPair']) assert.doesNotMatch(tag(id), /aria-label/, id);
  for (const id of ['llmRvMsg', 'llmRvSMsg', 'llmEnMsg', 'llmCmpMsg']) { assert.match(tag(id), /role="status"/, id); assert.match(tag(id), /tabindex="-1"/, id); }
  for (const id of ['llmRvOut', 'llmRvSOut', 'llmEnOut', 'llmCmpOut']) assert.doesNotMatch(tag(id), /aria-live/, id);
});

test('I6b3: Edit focuses the code system, a missing code is focused, Escape closes and returns to the Edit button without writing', async () => {
  const b = await boot(ok()); await b.click();
  const edit = btns(b, 'Edit')[1], seen = { edit: 0, sys: 0, code: 0 };
  edit.focus = () => seen.edit++; b.els.llmRvSys.focus = () => seen.sys++; b.els.llmRvCode.focus = () => seen.code++;
  await edit.fire('click'); assert.strictEqual(seen.sys, 1);
  b.els.llmRvCode.value = ''; await b.els.llmRvEditSave.fire('click'); assert.strictEqual(seen.code, 1);
  for (const f of b.els.llmRvEdit.listeners.keydown) f({ key: 'Escape', preventDefault() {} });
  assert.strictEqual(b.els.llmRvEdit.hidden, true); assert.strictEqual(seen.edit, 1); assert.strictEqual(writes(b).length, 0);
});

