'use strict';
// Checks for row E4a4: Templates panel in the Case workspace. The page scripts run against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['tpSuggest', 'tpSelect', 'tpRun', 'tpMsg', 'tpList', 'tpEdit', 'tpEditor', 'tpRunV4', 'tpParts', 'tpPartsAll', 'tpPartsNone'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), querySelector: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); },
    dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const TEMPLATES = [{ key: 'generic', title: 'Generic case review', status: 'starter' }, { key: 'diabetes', title: 'Diabetes review', status: 'starter' }];
const SUGGEST = { success: true, asOf: '2026-01-31', errors: [], cases: [{ case: 'batch:demo_1/p-one', data: {}, suggestions: [{ key: 'diabetes', title: 'Diabetes review', status: 'starter', reasons: ['Matches type 2 diabetes.'] }],
  notSuggested: [{ key: 'generic', reasons: ['No reason'] }], notes: ['Condition names come from text.'] }] };
const RESULT = { title: 'Generic case review', sections: [] };

async function boot(responder, state = {}) {
  const d = makeDom(), calls = [], shown = [], ready = [];
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async (p, init) => { calls.push({ path: p, method: (init && init.method) || 'GET', body: init && init.body ? JSON.parse(init.body) : undefined }); return responder(p, calls); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  sb.showTab = n => shown.push(n);
  vm.runInContext(`S.basket = ${JSON.stringify(state.basket || [])}; S.context = ${JSON.stringify(state.context === undefined ? { mode: 'v2' } : state.context)}; S.mode = ${JSON.stringify(state.mode || 'v2')};`, sb);
  d.doc.l = [];
  d.doc.addEventListener('result-ready', e => ready.push(e.detail));
  for (const code of scripts.filter(x => x.includes('tpSuggest'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r));
  await tick(); await tick();
  const setBasket = async list => { vm.runInContext(`S.basket = ${JSON.stringify(list)}`, sb); d.doc.dispatchEvent({ type: 'basket-changed', detail: list }); await tick(); };
  const texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  return { d, calls, shown, ready, setBasket, tick, texts };
}
const ok = (p, c) => p === '/api/templates' ? reply(200, { success: true, templates: TEMPLATES, errors: [] })
  : p === '/api/templates/suggest' ? reply(200, SUGGEST) : p === '/api/templates/run' ? reply(200, { success: true, result: RESULT }) : reply(404, { error: 'no' });
const KEY = 'batch:demo_1/p-one';

test('static: panel sits inside the workspace markers, no storage or innerHTML', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block.slice(block.indexOf('id="tpSuggest"')), /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('the template list loads once and fills the select; no basket keeps buttons off', async () => {
  const { d, calls } = await boot(ok);
  assert.deepStrictEqual(calls.map(c => c.path), ['/api/templates']);
  assert.deepStrictEqual(d.els.tpSelect.children.map(o => o.textContent), ['Generic case review (starter)', 'Diabetes review (starter)']);
  assert.strictEqual(d.els.tpSelect.value, 'generic');
  assert.strictEqual(d.els.tpSuggest.disabled, true); assert.strictEqual(d.els.tpRun.disabled, true);
  assert.match(index, /id="tpMsg"[^>]*>Add cases to the basket/);   // the page starts with this text; loading the list must not replace it
  assert.strictEqual(d.els.tpMsg.textContent, '');
});

test('a failed list load shows the message and keeps Run off', async () => {
  const { d } = await boot(p => reply(500, { error: 'The templates request failed.' }), { basket: [KEY] });
  assert.match(d.els.tpMsg.textContent, /templates request failed/); assert.strictEqual(d.els.tpMsg.className, 'chip bad');
  assert.strictEqual(d.els.tpRun.disabled, true); assert.strictEqual(d.els.tpSuggest.disabled, false);
});

test('suggest sends the basket and the live context, then lists suggestions per case', async () => {
  const { d, calls, texts } = await boot(ok, { basket: [KEY], context: { mode: 'v2', asOf: '2026-01-31' } });
  await d.els.tpSuggest.fire('click'); await new Promise(r => setImmediate(r));
  const c = calls.find(x => x.path === '/api/templates/suggest');
  assert.strictEqual(c.method, 'POST'); assert.deepStrictEqual(c.body, { cases: [KEY], context: { mode: 'v2', asOf: '2026-01-31' } });
  const all = texts(d.els.tpList).join('\n');
  assert.match(all, /Case p-one/); assert.match(all, /Diabetes review \(starter\): Matches type 2 diabetes\./);
  assert.match(all, /Not suggested: Generic case review \(No reason\)/); assert.match(all, /Condition names come from text\./);
  assert.match(d.els.tpMsg.textContent, /cut at 2026-01-31/);
});

test('Use selects the suggested template in the list', async () => {
  const { d } = await boot(ok, { basket: [KEY] });
  await d.els.tpSuggest.fire('click'); await new Promise(r => setImmediate(r));
  const li = d.els.tpList.children[1].children[0], use = li.children[0];
  await use.fire('click');
  assert.strictEqual(d.els.tpSelect.value, 'diabetes'); assert.match(d.els.tpMsg.textContent, /Selected "Diabetes review"/);
});

test('run posts id, basket, header mode and context, hands the Result to Output and opens that tab', async () => {
  const { d, calls, shown, ready } = await boot(ok, { basket: [KEY], mode: 'v4', context: { mode: 'v4', asOf: '2026-01-31' } });
  d.els.tpSelect.value = 'diabetes';
  await d.els.tpRun.fire('click'); await new Promise(r => setImmediate(r));
  const c = calls.find(x => x.path === '/api/templates/run');
  assert.deepStrictEqual(c.body, { id: 'diabetes', cases: [KEY], mode: 'v4', context: { mode: 'v4', asOf: '2026-01-31' } });
  assert.deepStrictEqual(ready, [RESULT]); assert.deepStrictEqual(shown, ['output']);
  assert.match(d.els.tpMsg.textContent, /Ran "Diabetes review" on 1 case\(s\) in V4/);
  assert.strictEqual(d.els.tpRun.disabled, false);
});

test('a server error is shown and nothing reaches Output', async () => {
  const { d, shown, ready } = await boot((p) => p === '/api/templates' ? reply(200, { success: true, templates: TEMPLATES, errors: [] }) : reply(400, { success: false, error: 'That mode is not available.', code: 'BAD_MODE' }), { basket: [KEY], mode: 'v3' });
  await d.els.tpRun.fire('click'); await new Promise(r => setImmediate(r));
  assert.match(d.els.tpMsg.textContent, /That mode is not available/); assert.strictEqual(d.els.tpMsg.className, 'chip bad');
  assert.deepStrictEqual(ready, []); assert.deepStrictEqual(shown, []); assert.strictEqual(d.els.tpRun.disabled, false);
});

test('an invalid context form or an empty basket blocks the request', async () => {
  const a = await boot(ok, { basket: [KEY], context: null });
  await a.d.els.tpRun.fire('click'); await a.d.els.tpSuggest.fire('click');
  assert.deepStrictEqual(a.calls.map(c => c.path), ['/api/templates']); assert.match(a.d.els.tpMsg.textContent, /context form/);
  const b = await boot(ok);
  await b.d.els.tpRun.fire('click'); assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/templates']); assert.match(b.d.els.tpMsg.textContent, /basket first/);
});

test('a basket change clears the suggestions and drops a reply still on its way', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const { d, setBasket, tick, texts } = await boot(async p => { if (p === '/api/templates/suggest') { await gate; return reply(200, SUGGEST); } return ok(p); }, { basket: [KEY] });
  const pending = d.els.tpSuggest.fire('click'); await tick();
  await setBasket([KEY, 'batch:demo_1/p-two']); release(); await pending; await tick();
  assert.deepStrictEqual(texts(d.els.tpList), []); assert.match(d.els.tpMsg.textContent, /basket changed/);
  assert.strictEqual(d.els.tpSuggest.disabled, false);
});

test('Run is off while a run is in progress (no double run)', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const { d, calls, tick } = await boot(async p => { if (p === '/api/templates/run') { await gate; return reply(200, { success: true, result: RESULT }); } return ok(p); }, { basket: [KEY] });
  const first = d.els.tpRun.fire('click'); await tick();
  assert.strictEqual(d.els.tpRun.disabled, true); await d.els.tpRun.fire('click');
  release(); await first; await tick();
  assert.strictEqual(calls.filter(c => c.path === '/api/templates/run').length, 1); assert.strictEqual(d.els.tpRun.disabled, false);
});

test('unticked components are left out of the run; clearing all turns Run off', async () => {
  const steps = ['case-snapshot', 'problem-list', 'lab-trends'].map(analytic => ({ analytic, modes: ['v2'] }));
  const list = [{ key: 'generic', title: 'Generic case review', status: 'starter', steps, layout: [{ step: 1, title: 'Problems' }] }];
  const { d, calls, texts } = await boot(p => p === '/api/templates' ? reply(200, { success: true, templates: list, errors: [] }) : ok(p), { basket: [KEY] });
  assert.match(texts(d.els.tpParts).join(), /Problems \(problem-list\), V2/);
  const box = d.els.tpParts.children[1].children[0];
  box.checked = false; await box.fire('change');
  assert.strictEqual(d.els.tpRun.textContent, 'Run selected (2 of 3)');
  await d.els.tpRun.fire('click');
  assert.deepStrictEqual(calls.find(c => c.path === '/api/templates/run').body.steps, [0, 2]);
  await d.els.tpPartsNone.fire('click');
  assert.strictEqual(d.els.tpRun.disabled, true);
});
