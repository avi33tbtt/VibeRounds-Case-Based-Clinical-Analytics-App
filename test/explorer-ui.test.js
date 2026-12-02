'use strict';
// Checks for row C3a: Explorer tab (scope picker, filters, paged table). The page script runs against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['exScope', 'exQ', 'exConcept', 'exGender', 'exAgeMin', 'exAgeMax', 'exHasDates', 'exHasCodes', 'exSearch', 'exMsg', 'exBody', 'exPrev', 'exNext', 'exPage'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], listeners: {}, classList: { toggle() {}, add() {}, remove() {} },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
    get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  els.exScope.children.push(mk());   // the placeholder option
  const tabBtn = mk();
  const doc = { getElementById: id => els[id], createElement: () => mk(), querySelector: () => tabBtn, querySelectorAll: () => [], dispatchEvent() {}, addEventListener(t, f) { (doc.l = doc.l || []).push([t, f]); } };
  return { doc, els, tabBtn };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const OVERVIEW = { success: true, batches: [{ batchId: 'demo_1' }, { batchId: 'demo_2' }], batchGroups: [{ baseName: 'demo', batchCount: 2, batches: ['demo_1', 'demo_2'] }] };
const row = (id, over = {}) => ({ patientId: id, batch: 'demo_1', gender: 'female', ageYears: 40, inMultipleBatches: false, counts: { records: 12 }, ...over });

async function boot(responder) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: {}, CustomEvent: class {}, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async (p, init) => { calls.push(p); return responder(p, calls); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('exScope'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l) if (t === 'DOMContentLoaded') await f();
  return { d, calls };
}
const cellsOf = d => d.els.exBody.children.map(tr => tr.children.map(td => td.textContent));

test('static: explorer section keeps one section inside its markers, no storage, no innerHTML', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:explorer -->'), index.indexOf('<!-- END:explorer -->'));
  assert.strictEqual((block.match(/<section /g) || []).length, 1);
  assert.match(block, /id="tab-explorer"/);
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('scope picker lists groups then batches from db-overview', async () => {
  const { d } = await boot(p => reply(200, OVERVIEW));
  assert.deepStrictEqual(d.els.exScope.children.slice(1).map(o => o.value), ['group:demo', 'batch:demo_1', 'batch:demo_2']);
});

test('search sends scope and only the filters that are filled, and renders the rows with text only', async () => {
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 2, patients: [row('p1'), row('p2<b>', { gender: null, ageYears: null, inMultipleBatches: true })] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; d.els.exQ.value = ' p1 '; d.els.exGender.value = 'female'; d.els.exAgeMin.value = '18'; d.els.exHasCodes.value = 'true';
  await d.els.exSearch.fire('click');
  const url = new URL('http://x' + calls.find(c => c.startsWith('/api/explorer/patients')));
  assert.deepStrictEqual([...url.searchParams].sort(), [['ageMin', '18'], ['batchId', 'demo_1'], ['gender', 'female'], ['hasCodes', 'true'], ['limit', '25'], ['offset', '0'], ['q', 'p1']]);
  assert.deepStrictEqual(cellsOf(d), [['p1', 'demo_1', '40', 'female', '12'], ['p2<b> (several batches)', 'demo_1', '', '', '12']]);
  assert.strictEqual(d.els.exPage.textContent, '1 to 2 of 2');
});

test('a group scope uses batchGroup; no scope chosen makes no call', async () => {
  const { d, calls } = await boot(p => reply(200, { total: 0, patients: [], ...OVERVIEW }));
  await d.els.exSearch.fire('click');
  assert.ok(!calls.some(c => c.startsWith('/api/explorer/patients')));
  d.els.exScope.value = 'group:demo'; await d.els.exSearch.fire('click');
  const last = calls[calls.length - 1];
  assert.match(last, /batchGroup=demo/); assert.doesNotMatch(last, /batchId=/);
  assert.strictEqual(d.els.exMsg.textContent, 'No patients match these filters.');
});

test('paging: Next and Previous move the offset by 25 and the buttons follow the total', async () => {
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 60, patients: [row('p')] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  assert.strictEqual(d.els.exPrev.disabled, true); assert.strictEqual(d.els.exNext.disabled, false);
  await d.els.exNext.fire('click');
  assert.match(calls[calls.length - 1], /offset=25/); assert.strictEqual(d.els.exPrev.disabled, false);
  await d.els.exPrev.fire('click');
  assert.match(calls[calls.length - 1], /offset=0/);
});

test('a new search starts again at offset 0, and a server error is shown, not thrown', async () => {
  let fail = false;
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patients') ? (fail ? reply(400, { error: 'ageMin cannot be above ageMax.' }) : reply(200, { total: 60, patients: [row('p')] })) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click'); await d.els.exNext.fire('click');
  fail = true; await d.els.exSearch.fire('click');
  assert.match(calls[calls.length - 1], /offset=0/);
  assert.strictEqual(d.els.exMsg.textContent, 'ageMin cannot be above ageMax.');
  assert.match(d.els.exMsg.className, /bad/);
});

test('on the last page Next is disabled', async () => {
  const { d } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: [row('p')] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  assert.strictEqual(d.els.exNext.disabled, true); assert.strictEqual(d.els.exPrev.disabled, true);
});
