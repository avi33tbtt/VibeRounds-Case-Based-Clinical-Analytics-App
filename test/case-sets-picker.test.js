'use strict';
// TASKS.md D2: the compact saved-case-set picker on the Patient Data Explorer. Same list and actions as the Case workspace table; the page script runs against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['bkLoaded', 'bkEmpty', 'bkList', 'bkName', 'bkSave', 'bkUpdate', 'bkClear', 'bkMsg', 'bkSetsMsg', 'bkBody', 'basketChip', 'pkList', 'pkCount', 'pkEmpty', 'pkMsg', 'setPicker'];

function makeDom() {
  const mk = () => { const cls = new Set(); return { value: '', textContent: '', className: '', disabled: false, children: [], hidden: false, attrs: {}, listeners: {}, classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), has: c => cls.has(c) }, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); return c; }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t, ev) { for (const f of this.listeners[t] || []) await f({ preventDefault() {}, ...ev }); } }; };
  const els = {}; for (const id of IDS) els[id] = mk();
  const tabBtn = mk();
  const doc = { getElementById: id => els[id], createElement: () => mk(), querySelector: () => tabBtn, addEventListener(t, f) { (doc.l = doc.l || []).push([t, f]); },
    dispatchEvent(ev) { for (const [t, f] of doc.l || []) if (t === ev.type) f(ev); }, querySelectorAll: () => [] };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const sets = [{ id: 7, name: 'Diabetes <b>review</b>', scope: 'batch:demo_1', patientCount: 2, updatedAt: '2026-12-02T10:00:00.000Z' }, { id: 8, name: 'Other', scope: 'group:demo', patientCount: 1, updatedAt: '' }];
const full = { success: true, scopeExists: true, case: { id: 7, name: 'Diabetes', keys: ['batch:demo_1/p1', 'batch:demo_1/p2'], context: null, orphans: [] } };

async function boot(list = sets) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async (p, init = {}) => { const m = init.method || 'GET'; calls.push({ p, method: m }); return p === '/api/cases' && m === 'GET' ? reply(200, { success: true, cases: list }) : p === '/api/cases/7' && m === 'GET' ? reply(200, full) : reply(200, { success: true }); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('bkSave'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l) if (t === 'DOMContentLoaded') await f();
  const row = i => d.els.pkList.children[i], btn = (i, text) => row(i).children.find(n => n.textContent === text);
  return { d, calls, row, btn, S: () => vm.runInContext('S', sb) };
}

test('static: the picker sits in the Explorer, above the filters, with a count badge, an empty-state line ', () => {
  const from = index.indexOf('<section class="tab page" id="tab-explorer"'), ex = index.slice(from, index.indexOf('<section', from + 10));
  assert.ok(ex.includes('id="setPicker"') && ex.indexOf('id="setPicker"') < ex.indexOf('id="exScope"'));
  for (const id of ['pkTitle', 'pkCount', 'pkEmpty', 'pkList', 'pkMsg']) assert.ok(ex.includes(`id="${id}"`), id);
  assert.ok(from > 0); assert.doesNotMatch(ex, /innerHTML/);
  assert.match(index, /<div id="setPicker" class="card sets-card setpick" role="region"/);
});

test('the picker lists every set as text with Open, Rename and Delete in view, and shows the count', async () => {
  const { d, row, btn } = await boot();
  assert.strictEqual(d.els.pkList.children.length, 2); assert.strictEqual(d.els.pkCount.textContent, '2'); assert.strictEqual(d.els.pkEmpty.hidden, true);
  assert.strictEqual(row(0).children[0].textContent, 'Diabetes <b>review</b>'); assert.strictEqual(row(0).children[1].textContent, '2 cases'); assert.strictEqual(row(1).children[1].textContent, '1 case');
  for (const t of ['Open', 'Rename', 'Delete']) assert.ok(btn(0, t) && btn(1, t), t);
  assert.ok(d.els.setPicker.classList.has('has-sets'));
});

test('an empty list shows the empty-state text and a zero count', async () => {
  const { d } = await boot([]);
  assert.strictEqual(d.els.pkList.children.length, 0); assert.strictEqual(d.els.pkEmpty.hidden, false); assert.strictEqual(d.els.pkCount.textContent, '0'); assert.ok(!d.els.setPicker.classList.has('has-sets'));
});

test('Open loads the set into the basket and says so in the picker; the workspace list is the same', async () => {
  const { d, calls, btn, S } = await boot();
  await btn(0, 'Open').fire('click');
  assert.ok(calls.some(c => c.p === '/api/cases/7' && c.method === 'GET')); assert.deepStrictEqual([...S().basket], ['batch:demo_1/p1', 'batch:demo_1/p2']);
  assert.match(d.els.pkMsg.textContent, /Loaded/); assert.strictEqual(d.els.bkBody.children.length, 2);
});

test('Delete needs a second click and Cancel makes no call; Rename opens an inline box that Escape closes without a request', async () => {
  const { d, calls, row, btn } = await boot();
  await btn(0, 'Delete').fire('click'); assert.ok(btn(0, 'Confirm delete') && btn(0, 'Cancel')); assert.ok(!calls.some(c => c.method === 'DELETE'));
  await btn(0, 'Cancel').fire('click'); assert.ok(btn(0, 'Delete')); assert.ok(!calls.some(c => c.method === 'DELETE'));
  await btn(0, 'Delete').fire('click'); await btn(0, 'Confirm delete').fire('click'); assert.ok(calls.some(c => c.p === '/api/cases/7' && c.method === 'DELETE'));
  await btn(1, 'Rename').fire('click'); assert.ok(btn(1, 'Save name'));
  const before = calls.length; await row(1).children[0].fire('keydown', { key: 'Escape' }); assert.strictEqual(calls.length, before); assert.ok(btn(1, 'Rename'));
});
