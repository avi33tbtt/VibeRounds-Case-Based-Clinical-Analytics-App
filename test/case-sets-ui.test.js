'use strict';
// Checks for row C4b: basket panel and saved case sets in the Case workspace. The page script runs against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['bkLoaded', 'bkEmpty', 'bkList', 'bkName', 'bkSave', 'bkUpdate', 'bkClear', 'bkMsg', 'bkSetsMsg', 'bkBody', 'basketChip'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], hidden: false, attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t, ev) { for (const f of this.listeners[t] || []) await f({ preventDefault() {}, ...ev }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  const tabBtn = mk();
  const doc = { getElementById: id => els[id], createElement: () => mk(), querySelector: () => tabBtn, addEventListener(t, f) { (doc.l = doc.l || []).push([t, f]); },
    dispatchEvent(ev) { for (const [t, f] of doc.l || []) if (t === ev.type) f(ev); },
    querySelectorAll: sel => (sel.includes('data-tab') ? ['connect', 'explorer', 'workspace'].map(n => ({ dataset: { tab: n }, setAttribute() {} })) : []) };
  return { doc, els, tabBtn };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const sets = [{ id: 7, name: 'Diabetes <b>review</b>', scope: 'batch:demo_1', patientCount: 2, updatedAt: '2026-12-02T10:00:00.000Z' }, { id: 8, name: 'Other', scope: 'group:demo', patientCount: 1, updatedAt: null }];
const full = (over = {}) => ({ success: true, scopeExists: true, case: { id: 7, name: 'Diabetes', keys: ['batch:demo_1/p1', 'batch:demo_1/p2'], context: { reason: 'r' }, orphans: [], ...over } });

async function boot(responder) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async (p, init = {}) => { calls.push({ p, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined }); return responder(p, init.method || 'GET', calls); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('bkSave'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l) if (t === 'DOMContentLoaded') await f();
  const walk = n => [n, ...n.children.flatMap(walk)], S = () => { const s = vm.runInContext('S', sb); return { ...s, basket: [...s.basket] }; };   // copy: arrays made inside the vm are not the same realm
  const button = (text, row = 0) => walk(d.els.bkBody.children[row]).find(n => n.textContent === text);
  const setBasket = keys => vm.runInContext(`setBasket(${JSON.stringify(keys)})`, sb);
  return { d, calls, S, button, setBasket, walk };
}
const ok = (p, m, calls) => (p === '/api/cases' && m === 'GET' ? reply(200, { success: true, cases: sets }) : reply(200, { success: true }));
const mutating = calls => calls.filter(c => c.method !== 'GET');

test('static: workspace keeps one section inside its markers, no storage, no innerHTML; the chip is a keyboard button', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  assert.strictEqual((block.match(/<section /g) || []).length, 1);
  assert.match(block, /id="tab-workspace"/);
  for (const id of IDS.filter(x => x !== 'basketChip')) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|localStorage|sessionStorage|eval\(/);
  assert.match(index, /<span id="basketChip"[^>]*role="button"[^>]*tabindex="0"/);
});

test('start: the saved sets are listed with text only; empty basket disables Save and Clear', async () => {
  const { d, calls } = await boot(ok);
  assert.deepStrictEqual(calls.map(c => c.p), ['/api/cases']);
  assert.strictEqual(d.els.bkBody.children[0].children[0].textContent, 'Diabetes <b>review</b>');
  assert.deepStrictEqual(d.els.bkBody.children.map(tr => tr.children.slice(1, 4).map(td => td.textContent)), [['batch:demo_1', '2', '2026-12-02'], ['group:demo', '1', '']]);
  assert.strictEqual(d.els.bkSave.disabled, true); assert.strictEqual(d.els.bkClear.disabled, true); assert.strictEqual(d.els.bkEmpty.hidden, false);
});

test('Save as new needs cases and a name (no call otherwise), then sends only name and keys', async () => {
  const { d, calls, setBasket, S } = await boot((p, m) => (m === 'POST' ? reply(201, { success: true, case: { id: 9, name: 'Mine' } }) : ok(p, m)));
  await d.els.bkSave.fire('click'); assert.strictEqual(mutating(calls).length, 0);
  setBasket(['batch:demo_1/p1', 'batch:demo_1/p2']); await d.els.bkSave.fire('click');
  assert.strictEqual(mutating(calls).length, 0); assert.match(d.els.bkMsg.textContent, /name/); assert.match(d.els.bkMsg.className, /bad/);
  d.els.bkName.value = '  Mine  '; await d.els.bkSave.fire('click');
  assert.deepStrictEqual(mutating(calls), [{ p: '/api/cases', method: 'POST', body: { name: 'Mine', keys: ['batch:demo_1/p1', 'batch:demo_1/p2'] } }]);
  assert.strictEqual(d.els.bkLoaded.textContent, 'Loaded case set: Mine.'); assert.strictEqual(d.els.bkUpdate.disabled, false);
  assert.strictEqual(calls.filter(c => c.p === '/api/cases' && c.method === 'GET').length, 2);
  assert.deepStrictEqual(S().basket, ['batch:demo_1/p1', 'batch:demo_1/p2']);
});

test('a server refusal on save is shown and nothing counts as loaded', async () => {
  const { d, setBasket } = await boot((p, m) => (m === 'POST' ? reply(409, { error: 'You can keep at most 200 case sets. Delete one first.' }) : ok(p, m)));
  setBasket(['batch:demo_1/p1']); d.els.bkName.value = 'X'; await d.els.bkSave.fire('click');
  assert.strictEqual(d.els.bkMsg.textContent, 'You can keep at most 200 case sets. Delete one first.'); assert.match(d.els.bkMsg.className, /bad/);
  assert.strictEqual(d.els.bkLoaded.textContent, 'No saved case set loaded.'); assert.strictEqual(d.els.bkUpdate.disabled, true);
});

test('Load replaces the basket, fills the name and tells the page; the chip count follows', async () => {
  const { d, S, button } = await boot((p, m) => (p === '/api/cases/7' ? reply(200, full()) : ok(p, m)));
  await button('Load').fire('click');
  assert.deepStrictEqual(S().basket, ['batch:demo_1/p1', 'batch:demo_1/p2']); assert.strictEqual(d.els.basketChip.textContent, '2 cases');
  assert.strictEqual(d.els.bkName.value, 'Diabetes'); assert.strictEqual(d.els.bkMsg.textContent, 'Loaded "Diabetes" (2 case(s)).'); assert.doesNotMatch(d.els.bkMsg.className, /bad/);
  assert.deepStrictEqual(d.els.bkList.children.map(li => li.children[0].textContent), ['p1', 'p2']);
});

test('Load warns about patients no longer present and about a scope that is gone', async () => {
  let r = full({ orphans: ['p2', 'p9'] });
  const { d, button } = await boot((p, m) => (p === '/api/cases/7' ? reply(200, r) : ok(p, m)));
  await button('Load').fire('click');
  assert.strictEqual(d.els.bkMsg.textContent, 'Loaded "Diabetes". 2 patient(s) are no longer in the data: p2, p9.'); assert.match(d.els.bkMsg.className, /bad/);
  r = { ...full(), scopeExists: false }; await button('Load').fire('click');
  assert.match(d.els.bkMsg.textContent, /no longer in the database/); assert.match(d.els.bkMsg.className, /bad/);
});

test('a slow earlier Load does not overwrite a later one', async () => {
  let release; const slow = new Promise(r => { release = r; });
  const { d, S, button } = await boot((p, m) => (p === '/api/cases/7' ? slow.then(() => reply(200, full())) : p === '/api/cases/8' ? reply(200, full({ id: 8, name: 'Other', keys: ['group:demo/q1'] })) : ok(p, m)));
  const first = button('Load', 0).fire('click'); await button('Load', 1).fire('click'); release(); await first;
  assert.deepStrictEqual(S().basket, ['group:demo/q1']); assert.strictEqual(d.els.bkName.value, 'Other');
});

test('Update sends only keys; a 404 means the set is gone and nothing stays loaded', async () => {
  let gone = false;
  const { d, calls, button, setBasket } = await boot((p, m) => (p === '/api/cases/7' && m === 'GET' ? reply(200, full()) : p === '/api/cases/7' && m === 'PUT' ? (gone ? reply(404, { error: 'No such case set.' }) : reply(200, { success: true })) : ok(p, m)));
  await button('Load').fire('click'); setBasket(['batch:demo_1/p1']);
  assert.match(d.els.bkLoaded.textContent, /changed since/);
  await d.els.bkUpdate.fire('click'); assert.deepStrictEqual(mutating(calls), [{ p: '/api/cases/7', method: 'PUT', body: { keys: ['batch:demo_1/p1'] } }]);
  assert.strictEqual(d.els.bkLoaded.textContent, 'Loaded case set: Diabetes.');
  gone = true; await d.els.bkUpdate.fire('click');
  assert.strictEqual(d.els.bkMsg.textContent, 'No such case set.'); assert.strictEqual(d.els.bkLoaded.textContent, 'No saved case set loaded.');
});

test('Rename is inline: an empty name makes no call, Cancel makes none, Save name sends only the name', async () => {
  const { d, calls, button, walk } = await boot(ok);
  const input = () => walk(d.els.bkBody.children[0]).find(n => n.attrs['aria-label'] === 'New name for ' + sets[0].name);
  await button('Rename').fire('click'); assert.strictEqual(input().value, sets[0].name);
  input().value = '   '; await button('Save name').fire('click'); assert.strictEqual(mutating(calls).length, 0); assert.match(d.els.bkMsg.textContent, /name/);
  await button('Cancel').fire('click'); assert.ok(button('Rename')); assert.strictEqual(mutating(calls).length, 0);
  await button('Rename').fire('click'); input().value = ' Better '; await button('Save name').fire('click');
  assert.deepStrictEqual(mutating(calls), [{ p: '/api/cases/7', method: 'PUT', body: { name: 'Better' } }]);
});

test('Delete needs a second click; deleting the loaded set keeps the basket but forgets the set', async () => {
  const { d, calls, S, button } = await boot((p, m) => (p === '/api/cases/7' && m === 'GET' ? reply(200, full()) : ok(p, m)));
  await button('Load').fire('click');
  await button('Delete').fire('click'); assert.strictEqual(mutating(calls).length, 0);
  await button('Cancel').fire('click'); assert.ok(button('Delete')); assert.strictEqual(mutating(calls).length, 0);
  await button('Delete').fire('click'); await button('Confirm delete').fire('click');
  assert.deepStrictEqual(mutating(calls), [{ p: '/api/cases/7', method: 'DELETE', body: undefined }]);
  assert.strictEqual(d.els.bkLoaded.textContent, 'No saved case set loaded.'); assert.deepStrictEqual(S().basket, ['batch:demo_1/p1', 'batch:demo_1/p2']);
});

test('Remove takes one case out, Clear empties the basket and forgets the loaded set', async () => {
  const { d, S, button, setBasket } = await boot((p, m) => (p === '/api/cases/7' ? reply(200, full()) : ok(p, m)));
  await button('Load').fire('click');
  await d.els.bkList.children[0].children.find(n => n.textContent === 'Remove').fire('click'); assert.deepStrictEqual(S().basket, ['batch:demo_1/p2']);
  await d.els.bkClear.fire('click');
  assert.deepStrictEqual(S().basket, []); assert.strictEqual(d.els.basketChip.textContent, '0 cases'); assert.strictEqual(d.els.bkLoaded.textContent, 'No saved case set loaded.');
  assert.strictEqual(d.els.bkEmpty.hidden, false); assert.strictEqual(d.els.bkSave.disabled, true);
  setBasket(['batch:demo_1/p1']);   // a change made elsewhere (the Explorer) reaches the panel through the basket-changed event
  assert.strictEqual(d.els.bkList.children.length, 1); assert.strictEqual(d.els.bkSave.disabled, false);
});

test('the chip opens the Case workspace with a click or Enter or Space, and refreshes the list', async () => {
  const { d, calls, S } = await boot(ok);
  await d.els.basketChip.fire('click'); assert.strictEqual(S().tab, 'workspace'); assert.strictEqual(calls.filter(c => c.p === '/api/cases').length, 2);
  await d.els.basketChip.fire('keydown', { key: 'Tab' }); assert.strictEqual(calls.filter(c => c.p === '/api/cases').length, 2);   // other keys do nothing
  await d.els.basketChip.fire('keydown', { key: 'x' }); await d.els.basketChip.fire('keydown', { key: 'Enter' }); assert.strictEqual(calls.filter(c => c.p === '/api/cases').length, 3);
  await d.els.basketChip.fire('keydown', { key: ' ' }); assert.strictEqual(calls.filter(c => c.p === '/api/cases').length, 4);
});

// ---- row I6b1: mobile and accessibility, workspace top ----
const wsBlock = () => index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));

test('I6b1 static: visible labels name the top controls, no dead toggle, touch targets and state styles are set', () => {
  const b = wsBlock(), top = b.slice(0, b.indexOf('id="tpSuggest"'));
  for (const id of ['snPick', 'bkName', 'ctxReason', 'ctxConcepts', 'ctxIndex', 'ctxBefore', 'ctxAfter', 'ctxAsOf']) {
    const m = top.match(new RegExp(`<label>([^<]+)<(?:input|select|textarea) id="${id}"([^>]*)>`));
    assert.ok(m && m[1].trim().length > 2, id); assert.doesNotMatch(m[2], /aria-label/, id);
  }
  assert.doesNotMatch(top, /<button type="button" aria-pressed="true">Templates/);
  assert.match(b, /pointer: coarse[^\n]*min-height:44px/);
  assert.match(b, /button\[aria-expanded="true"\]/);
  assert.match(b, /input:not\(\[type="checkbox"\]\)/);
});

const focusLog = node => { const seen = { n: 0 }; node.focus = () => seen.n++; return seen; };

test('I6b1: removing the last case of the basket moves focus to the case set name', async () => {
  const { d, setBasket } = await boot(ok);
  const name = focusLog(d.els.bkName);
  setBasket(['batch:demo_1/p1']); d.doc.dispatchEvent({ type: 'basket-changed' });
  await d.els.bkList.children[0].children[2].fire('click');
  assert.strictEqual(d.els.bkList.children.length, 0); assert.strictEqual(name.n, 1);
});

test('I6b1: Escape leaves renaming without a request', async () => {
  const { d, calls, button } = await boot(ok);
  await button('Rename').fire('click');
  const input = d.els.bkBody.children[0].children[0].children[0];
  await input.fire('keydown', { key: 'Escape' });
  assert.ok(button('Rename')); assert.deepStrictEqual(mutating(calls), []);
});
