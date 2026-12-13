'use strict';
// Checks for row C4c: case context form saved with the loaded case set, and the mode selector wiring. The page scripts run against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const CTX = ['ctxReason', 'ctxConcepts', 'ctxIndex', 'ctxBefore', 'ctxAfter', 'ctxAsOf', 'ctxThresholds', 'ctxBpGoal', 'ctxHba1c', 'ctxThrBanner', 'ctxMode', 'ctxSave', 'ctxClear', 'ctxMsg'];
const IDS = [...CTX, 'modeSelect', 'basketChip', 'bkLoaded', 'bkEmpty', 'bkList', 'bkName', 'bkSave', 'bkUpdate', 'bkClear', 'bkMsg', 'bkSetsMsg', 'bkBody'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], hidden: false, attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t, ev) { for (const f of this.listeners[t] || []) await f({ preventDefault() {}, ...ev }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  els.modeSelect.value = 'v2';
  const doc = { getElementById: id => els[id], createElement: () => mk(), querySelector: () => mk(), addEventListener(t, f) { (doc.l = doc.l || []).push([t, f]); },
    dispatchEvent(ev) { for (const [t, f] of doc.l || []) if (t === ev.type) f(ev); },
    querySelectorAll: sel => (sel.includes('data-tab') ? ['connect', 'workspace'].map(n => ({ dataset: { tab: n }, setAttribute() {} })) : []) };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const sets = [{ id: 7, name: 'Diabetes', scope: 'batch:demo_1', patientCount: 1, updatedAt: null }];
const caseOf = context => ({ success: true, scopeExists: true, case: { id: 7, name: 'Diabetes', keys: ['batch:demo_1/p1'], context, orphans: [] } });

async function boot(opts = {}) {
  const d = makeDom(), calls = []; let context = opts.context === undefined ? null : opts.context;
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async (p, init = {}) => {
      const m = init.method || 'GET'; calls.push({ p, method: m, body: init.body ? JSON.parse(init.body) : undefined });
      if (p === '/api/cases' && m === 'GET') return reply(200, { success: true, cases: sets });
      if (p === '/api/cases/7' && m === 'GET') return reply(200, caseOf(context));
      if (p === '/api/cases/7' && m === 'PUT') return opts.putError ? reply(500, { error: opts.putError }) : reply(200, { success: true });
      return reply(200, { success: true });
    } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('ctxReason') || x.includes('bkSave'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const ctx = () => JSON.parse(JSON.stringify(vm.runInContext('S.context', sb)));   // plain copy: the vm makes its own objects
  const puts = () => calls.filter(c => c.method === 'PUT');
  const type = async (id, v) => { d.els[id].value = v; await d.els[id].fire('input'); };
  const loadSet = async () => { const row = d.els.bkBody.children[0]; await row.children[4].children.find(n => n.textContent === 'Load').fire('click'); };
  return { d, calls, ctx, puts, type, loadSet, vmRun: code => vm.runInContext(code, sb) };
}

test('static: the context form sits inside the workspace markers, with no storage or innerHTML', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  assert.strictEqual((block.match(/<section /g) || []).length, 1);
  for (const id of CTX) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('start: Save and Clear are off until a case set is loaded; the mode chip shows V2', async () => {
  const { d, ctx } = await boot();
  assert.strictEqual(d.els.ctxSave.disabled, true); assert.strictEqual(d.els.ctxClear.disabled, true);
  assert.strictEqual(d.els.ctxMode.textContent, 'Mode: V2 Codes'); assert.deepStrictEqual(ctx(), { mode: 'v2' });
});

test('typing builds the context from the filled fields only', async () => {
  const { ctx, type } = await boot();
  await type('ctxReason', '  HbA1c review  '); await type('ctxConcepts', ' E11 , hypertension,, '); await type('ctxIndex', 'Admission 2026-01'); await type('ctxAsOf', '2026-03-31');
  assert.deepStrictEqual(ctx(), { mode: 'v2', reason: 'HbA1c review', focusConcepts: ['E11', 'hypertension'], indexEvent: 'Admission 2026-01', asOf: '2026-03-31' });
  await type('ctxBefore', '30'); assert.deepStrictEqual(ctx().window, { daysBefore: 30 });
  await type('ctxAfter', '0'); assert.deepStrictEqual(ctx().window, { daysBefore: 30, daysAfter: 0 });
  await type('ctxBefore', ''); assert.deepStrictEqual(ctx().window, { daysAfter: 0 });
});

test('bad values give no context and no save: days, impossible date, too many concepts', async () => {
  const { d, ctx, type, puts, loadSet } = await boot();
  await loadSet();
  for (const [id, v, re] of [['ctxBefore', '-1', /Days before/], ['ctxBefore', '1.5', /Days before/], ['ctxAfter', 'abc', /Days after/], ['ctxAfter', '36501', /Days after/], ['ctxAsOf', '2026-02-31', /As of/], ['ctxConcepts', Array.from({ length: 21 }, (_, i) => 'c' + i).join(','), /at most 20/]]) {
    await type(id, v); assert.strictEqual(ctx(), null, id + ' ' + v);
    await d.els.ctxSave.fire('click'); assert.match(d.els.ctxMsg.textContent, re); assert.match(d.els.ctxMsg.className, /bad/); assert.strictEqual(puts().length, 0);
    await type(id, '');
  }
});

test('Save context sends only the context to the loaded set; without a loaded set it only explains', async () => {
  const { d, puts, type, loadSet } = await boot();
  await d.els.ctxSave.fire('click'); assert.strictEqual(puts().length, 0); assert.match(d.els.ctxMsg.textContent, /Load or save a case set first/);
  await loadSet(); assert.strictEqual(d.els.ctxSave.disabled, false); assert.strictEqual(d.els.ctxClear.disabled, false);
  await type('ctxReason', 'r'); await type('ctxBefore', '7'); await d.els.ctxSave.fire('click');
  assert.deepStrictEqual(puts(), [{ p: '/api/cases/7', method: 'PUT', body: { context: { mode: 'v2', reason: 'r', window: { daysBefore: 7 } } } }]);
  assert.strictEqual(d.els.ctxMsg.textContent, 'Saved the context with "Diabetes".'); assert.doesNotMatch(d.els.ctxMsg.className, /bad/);
});

test('loading a set fills the form and switches the mode; a set without context clears the form', async () => {
  const stored = { reason: 'Check kidneys', focusConcepts: ['N18'], indexEvent: 'CKD dx', window: { daysBefore: 90, daysAfter: 30 }, asOf: '2026-06-30', mode: 'v4' };
  const { d, ctx, loadSet, vmRun } = await boot({ context: stored });
  await loadSet();
  assert.deepStrictEqual([d.els.ctxReason.value, d.els.ctxConcepts.value, d.els.ctxIndex.value, d.els.ctxBefore.value, d.els.ctxAfter.value, d.els.ctxAsOf.value], ['Check kidneys', 'N18', 'CKD dx', '90', '30', '2026-06-30']);
  assert.strictEqual(vmRun('S.mode'), 'v4'); assert.strictEqual(d.els.modeSelect.value, 'v4'); assert.strictEqual(d.els.ctxMode.textContent, 'Mode: V4 Codes + time');
  assert.deepStrictEqual(ctx(), stored);
});

test('a loaded set with no context empties the form but keeps the chosen mode', async () => {
  const { d, ctx, type, loadSet } = await boot({ context: null });
  await type('ctxReason', 'old'); await type('ctxAfter', '5'); await loadSet();
  assert.strictEqual(d.els.ctxReason.value, ''); assert.strictEqual(d.els.ctxAfter.value, ''); assert.deepStrictEqual(ctx(), { mode: 'v2' });
});

test('Clear saved context sends null and empties the form; a server error is shown and the form stays', async () => {
  const a = await boot({ context: { reason: 'x', mode: 'v2' } }); await a.loadSet(); await a.d.els.ctxClear.fire('click');
  assert.deepStrictEqual(a.puts(), [{ p: '/api/cases/7', method: 'PUT', body: { context: null } }]);
  assert.strictEqual(a.d.els.ctxReason.value, ''); assert.match(a.d.els.ctxMsg.textContent, /Cleared the saved context of "Diabetes"/);
  const b = await boot({ context: { reason: 'x', mode: 'v2' }, putError: 'The case set could not be saved or read.' }); await b.loadSet(); await b.d.els.ctxClear.fire('click');
  assert.strictEqual(b.d.els.ctxReason.value, 'x'); assert.strictEqual(b.d.els.ctxMsg.textContent, 'The case set could not be saved or read.'); assert.match(b.d.els.ctxMsg.className, /bad/);
});

test('changing the mode in the header updates the chip and the context; deleting the loaded set turns Save off', async () => {
  const { d, ctx, loadSet, vmRun } = await boot();
  await loadSet(); vmRun("S.mode = 'v5'"); d.doc.dispatchEvent({ type: 'mode-changed', detail: 'v5' });
  assert.strictEqual(d.els.ctxMode.textContent, 'Mode: V5 Enriched codes + time'); assert.strictEqual(ctx().mode, 'v5');
  const act = d.els.bkBody.children[0].children[4];
  await act.children.find(n => n.textContent === 'Delete').fire('click');
  await d.els.bkBody.children[0].children[4].children.find(n => n.textContent === 'Confirm delete').fire('click');
  assert.strictEqual(d.els.ctxSave.disabled, true); assert.strictEqual(d.els.ctxClear.disabled, true);
});

// Row IR10c: demo thresholds switch, blood pressure goal and HbA1c target.
test('threshold settings: off by default, sent when set, banner follows the switch', async () => {
  const { d, ctx, type, loadSet, puts } = await boot();
  assert.strictEqual(d.els.ctxThrBanner.hidden, true); assert.deepStrictEqual(ctx(), { mode: 'v2' });
  await loadSet();
  d.els.ctxThresholds.checked = true; await d.els.ctxThresholds.fire('change');
  await type('ctxBpGoal', '140/90'); await type('ctxHba1c', '6.5');
  assert.strictEqual(d.els.ctxThrBanner.hidden, false);
  await d.els.ctxSave.fire('click');
  assert.deepStrictEqual(puts()[0].body.context, { mode: 'v2', demoThresholds: true, bpGoal: '140/90', hba1cTarget: 6.5 });
  await type('ctxHba1c', '30'); assert.strictEqual(ctx(), null);
});

test('threshold settings: a saved context fills them, an empty one switches them off', async () => {
  const a = await boot({ context: { demoThresholds: true, hba1cTarget: 7.5, mode: 'v2' } }); await a.loadSet();
  assert.strictEqual(a.d.els.ctxThresholds.checked, true); assert.strictEqual(a.d.els.ctxHba1c.value, '7.5'); assert.strictEqual(a.d.els.ctxThrBanner.hidden, false);
  await a.d.els.ctxClear.fire('click');
  assert.strictEqual(a.d.els.ctxThresholds.checked, false); assert.strictEqual(a.d.els.ctxHba1c.value, ''); assert.strictEqual(a.d.els.ctxThrBanner.hidden, true);
});
