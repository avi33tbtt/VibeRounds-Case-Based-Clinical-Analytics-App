'use strict';
// TASKS.md B3: the "Knowledge graph" view inside the patient preview drawer. The Explorer script runs against a small fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);

async function boot({ broken = false } = {}) {
  const mk = () => ({ value: '', textContent: '', className: '', hidden: false, disabled: false, children: [], style: {}, attrs: {}, listeners: {}, classList: { toggle() {}, add() {}, remove() {} },
    setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t, ev) { for (const f of this.listeners[t] || []) await f({ preventDefault() {}, stopPropagation() {}, ...ev }); } });
  const els = {}, doc = { getElementById: id => (els[id] = els[id] || mk()), createElement: () => mk(), createElementNS: () => mk(), querySelector: () => mk(), querySelectorAll: () => [], dispatchEvent() {}, addEventListener(t, f) { (doc.l = doc.l || []).push(f); } };
  doc.getElementById('exScope').children.push(mk());
  const built = [], destroyed = [], calls = [];
  const window = {
    TerminologyData: {},
    PatientGraph: { build: rec => { if (broken) throw new Error('x'); return rec.patient.id; } },
    PatientGraphView: { create: (host, g) => { built.push(g); return { destroy: () => destroyed.push(g) }; } },
  };
  const reply = body => ({ status: 200, ok: true, json: async () => body });
  const sb = { document: doc, window, history: { replaceState() {} }, CustomEvent: class {}, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async p => {
      calls.push(p);
      if (p.startsWith('/api/explorer/patients')) return reply({ success: true, total: 2, patients: ['p1', 'p2'].map(id => ({ patientId: id, batch: 'd', counts: { records: 1 } })) });
      if (p.startsWith('/api/explorer/patient?')) { const id = new URL('http://x' + p).searchParams.get('id'); return reply({ success: true, patient: { id }, counts: {}, timeline: [], undated: {} }); }
      return reply({ success: true, batches: [], batchGroups: [] });
    } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  doc.l = [];
  for (const code of scripts.filter(x => x.includes('exScope'))) vm.runInContext(code, sb);
  for (const f of doc.l) await f();
  els.exScope.value = 'batch:d'; await els.exSearch.fire('click');
  const open = async i => { await els.exBody.children[i].fire('click'); await new Promise(r => setImmediate(r)); };
  return { els, built, destroyed, calls, open };
}

test('static: the drawer has the two views, inside the Explorer section', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:explorer -->'), index.indexOf('<!-- END:explorer -->'));
  for (const id of ['exViewRecord', 'exViewGraph', 'exRecordView', 'exGraphView', 'exGraphMsg', 'exGraph']) assert.ok(block.includes(`id="${id}"`), id);
  assert.match(block, /id="exViewGraph"[^>]*role="tab"[^>]*>Knowledge graph</);
});

test('the graph is drawn only when its view is open, redraws for another patient, and is removed on close; no extra request', async () => {
  const t = await boot();
  await t.open(0);
  assert.deepStrictEqual(t.built, []);
  const n = t.calls.length;
  await t.els.exViewGraph.fire('click');
  assert.deepStrictEqual(t.built, ['p1']); assert.strictEqual(t.els.exGraphView.hidden, false); assert.strictEqual(t.els.exRecordView.hidden, true); assert.strictEqual(t.calls.length, n);
  await t.els.exViewRecord.fire('click'); await t.els.exViewGraph.fire('click');
  assert.deepStrictEqual(t.built, ['p1'], 'switching views keeps the same graph (and its layout)');
  await t.open(1);
  assert.deepStrictEqual(t.built, ['p1', 'p2']); assert.deepStrictEqual(t.destroyed, ['p1']);
  await t.els.exClose.fire('click');
  assert.deepStrictEqual(t.destroyed, ['p1', 'p2']);
});

test('arrow keys move between the views; a failure shows a message', async () => {
  const t = await boot({ broken: true });
  await t.open(0);
  await t.els.exViewRecord.fire('keydown', { key: 'ArrowRight' });
  assert.strictEqual(t.els.exViewGraph.attrs['aria-selected'], 'true');
  assert.match(t.els.exGraphMsg.textContent, /could not be drawn/);
});
