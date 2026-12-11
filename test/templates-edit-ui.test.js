'use strict';
// Checks for row E4b5: edit step settings and save as a user template (Templates panel, Case workspace). Fake DOM, no network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['tpSuggest', 'tpSelect', 'tpRun', 'tpMsg', 'tpList', 'tpEdit', 'tpEditor', 'tpRunV4'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, checked: false, children: [], attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), querySelector: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const STEPS = [{ analytic: 'case-snapshot', params: {}, modes: ['v2'], optional: false }, { analytic: 'what-changed', params: { since: '{window.sinceDate}' }, modes: ['v4'], optional: true }];
const STARTER = { key: 'generic', title: 'Generic case review', status: 'starter', appliesWhen: { conditions: [], minData: [] }, steps: STEPS };
const SAVED = { id: 7, key: 'mine', title: 'My review', status: 'user', template: { ...STARTER, key: 'mine', title: 'My review', status: 'user' } };
const KEY = 'batch:demo_1/p-one';

async function boot(responder, state = {}) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async (p, init) => { calls.push({ path: p, method: (init && init.method) || 'GET', body: init && init.body ? JSON.parse(init.body) : undefined }); return responder(p, calls, init); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  sb.showTab = () => {};
  vm.runInContext(`S.basket = ${JSON.stringify(state.basket || [KEY])}; S.context = { mode: 'v2' }; S.mode = 'v2';`, sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('tpSuggest'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r)); await tick(); await tick();
  const find = (n, attr, v) => { if (n.attrs && n.attrs[attr] === v) return n; for (const c of n.children || []) { const r = find(c, attr, v); if (r) return r; } return null; };
  const texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  const buttons = n => n.children.flatMap(c => [...(c.listeners.click ? [c] : []), ...buttons(c)]);
  return { d, calls, tick, find, texts, buttons };
}
let listBody = { success: true, templates: [STARTER], errors: [], userTemplates: [] };
const ok = (p, c, init) => p === '/api/templates' ? reply(200, listBody)
  : p === '/api/templates/user' && (!init || !init.method || init.method === 'GET') ? reply(200, { success: true, templates: [SAVED] })
  : p.startsWith('/api/templates/user') ? reply(init.method === 'POST' ? 201 : 200, { success: true }) : reply(404, { error: 'no' });
const open = async b => { await b.d.els.tpEdit.fire('click'); await b.tick(); };
const saveBtn = b => b.buttons(b.d.els.tpEditor).find(x => /^Save/.test(x.textContent));

test('static: editor and a disabled Marketplace placeholder sit in the workspace markers; no storage or innerHTML', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of ['tpEdit', 'tpEditor', 'tpMkt']) assert.ok(block.includes(`id="${id}"`), id);
  assert.match(block, /id="tpMkt" type="button" disabled/); assert.match(block, /Marketplace templates are not available yet/);
  assert.doesNotMatch(block.slice(block.indexOf('id="tpEdit"')), /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('saved templates join the list as "saved by you" under their user: key', async () => {
  listBody = { success: true, templates: [STARTER], errors: [], userTemplates: [{ key: 'user:mine', title: 'My review', status: 'user' }] };
  const { d } = await boot(ok);
  assert.deepStrictEqual(d.els.tpSelect.children.map(o => [o.value, o.textContent]), [['generic', 'Generic case review (starter)'], ['user:mine', 'My review (saved by you)']]);
  listBody = { success: true, templates: [STARTER], errors: [], userTemplates: [] };
});

test('editing a starter shows one JSON box per step, makes no extra request, and starts with an empty key', async () => {
  const b = await boot(ok); await open(b);
  assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/templates']);
  assert.strictEqual(b.find(b.d.els.tpEditor, 'data-params', '0').value, '{}');
  assert.strictEqual(b.find(b.d.els.tpEditor, 'data-params', '1').value, '{"since":"{window.sinceDate}"}');
  assert.strictEqual(b.find(b.d.els.tpEditor, 'data-optional', '1').checked, true);
  assert.strictEqual(b.find(b.d.els.tpEditor, 'data-field', 'key').value, '');
});

test('save as new: POST with the edited settings, no status field, then the list reloads and selects it', async () => {
  const b = await boot((p, c, init) => { if (p === '/api/templates' && c.filter(x => x.path === '/api/templates').length > 1) return reply(200, { success: true, templates: [STARTER], errors: [], userTemplates: [{ key: 'user:new-one', title: 'New one', status: 'user' }] }); return ok(p, c, init); });
  await open(b);
  b.find(b.d.els.tpEditor, 'data-params', '1').value = '{"since":"2026-01-01"}'; b.find(b.d.els.tpEditor, 'data-optional', '0').checked = true;
  b.find(b.d.els.tpEditor, 'data-field', 'key').value = 'new-one'; b.find(b.d.els.tpEditor, 'data-field', 'title').value = 'New one';
  await saveBtn(b).fire('click'); await b.tick(); await b.tick();
  const c = b.calls.find(x => x.path === '/api/templates/user');
  assert.strictEqual(c.method, 'POST'); assert.strictEqual(c.body.template.key, 'new-one'); assert.strictEqual(c.body.template.title, 'New one');
  assert.ok(!('status' in c.body.template));
  assert.deepStrictEqual(c.body.template.steps.map(s => [s.params, s.optional]), [[{}, true], [{ since: '2026-01-01' }, true]]);
  assert.strictEqual(b.d.els.tpSelect.value, 'user:new-one'); assert.match(b.d.els.tpMsg.textContent, /Saved "New one".*not reviewed/);
  assert.strictEqual(b.d.els.tpEditor.children.length, 0);
});

test('bad JSON, a non-object, a bad key or an empty title blocks the save', async () => {
  const b = await boot(ok); await open(b);
  const set = (k, v) => { b.find(b.d.els.tpEditor, 'data-field', k).value = v; };
  set('key', 'Bad Key'); await saveBtn(b).fire('click'); assert.match(b.d.els.tpMsg.textContent, /lower-case letters/);
  set('key', 'ok-key'); set('title', '  '); await saveBtn(b).fire('click'); assert.match(b.d.els.tpMsg.textContent, /Give the template a title/);
  set('title', 'T');
  b.find(b.d.els.tpEditor, 'data-params', '0').value = '{oops'; await saveBtn(b).fire('click'); assert.match(b.d.els.tpMsg.textContent, /Step 1: .*not valid JSON/);
  b.find(b.d.els.tpEditor, 'data-params', '0').value = '[1]'; await saveBtn(b).fire('click'); assert.match(b.d.els.tpMsg.textContent, /Step 1: .*JSON object/);
  b.find(b.d.els.tpEditor, 'data-params', '0').value = 'null'; await saveBtn(b).fire('click'); assert.match(b.d.els.tpMsg.textContent, /Step 1: .*JSON object/);
  assert.strictEqual(b.d.els.tpMsg.className, 'chip bad'); assert.ok(!b.calls.some(c => c.method === 'POST' || c.method === 'PUT'));
});

test('a saved template opens from the server; the same key updates it with PUT, a new key creates a copy with POST', async () => {
  listBody = { success: true, templates: [STARTER], errors: [], userTemplates: [{ key: 'user:mine', title: 'My review', status: 'user' }] };
  const b = await boot(ok); b.d.els.tpSelect.value = 'user:mine'; await open(b);
  assert.ok(b.calls.some(c => c.path === '/api/templates/user' && c.method === 'GET'));
  assert.strictEqual(b.find(b.d.els.tpEditor, 'data-field', 'key').value, 'mine'); assert.match(saveBtn(b).textContent, /Save changes/);
  await saveBtn(b).fire('click'); await b.tick();
  const put = b.calls.find(c => c.method === 'PUT'); assert.strictEqual(put.path, '/api/templates/user/7'); assert.strictEqual(put.body.template.key, 'mine');
  await open(b); b.find(b.d.els.tpEditor, 'data-field', 'key').value = 'mine-2'; await saveBtn(b).fire('click'); await b.tick();
  assert.strictEqual(b.calls.filter(c => c.method === 'POST').length, 1); assert.strictEqual(b.calls.find(c => c.method === 'POST').body.template.key, 'mine-2');
  listBody = { success: true, templates: [STARTER], errors: [], userTemplates: [] };
});

test('a server refusal (key taken) is shown and the editor stays open', async () => {
  const b = await boot((p, c, init) => init && init.method === 'POST' ? reply(409, { success: false, error: 'You already have a template with that key.' }) : ok(p, c, init));
  await open(b); b.find(b.d.els.tpEditor, 'data-field', 'key').value = 'dup'; await saveBtn(b).fire('click'); await b.tick();
  assert.match(b.d.els.tpMsg.textContent, /already have a template/); assert.strictEqual(b.d.els.tpMsg.className, 'chip bad');
  assert.ok(b.d.els.tpEditor.children.length > 0); assert.strictEqual(b.d.els.tpEdit.disabled, false);
});

// ---- row I6b2a: mobile and accessibility, template panel ----
const focusLog = node => { const seen = { n: 0 }; node.focus = () => seen.n++; return seen; };

test('I6b2a static: visible labels name the controls, the editor toggle has state, the editor is not a live region', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of ['tpSelect', 'tpAiConcepts']) assert.doesNotMatch(block.match(new RegExp(`id="${id}"[^>]*>`))[0], /aria-label/, id);
  assert.match(block, /id="tpEdit" type="button" aria-expanded="false" aria-controls="tpEditor"/);
  assert.doesNotMatch(block.match(/id="tpEditor"[^>]*>/)[0], /aria-live/);
});

test('I6b2a: Escape closes the editor, updates its state and returns focus, without a request', async () => {
  const b = await boot(ok), back = focusLog(b.d.els.tpEdit);
  await open(b); assert.strictEqual(b.d.els.tpEdit.attrs['aria-expanded'], 'true');
  const before = b.calls.length;
  for (const f of b.d.els.tpEditor.listeners.keydown) f({ key: 'Escape', preventDefault() {} });
  assert.strictEqual(b.d.els.tpEditor.children.length, 0); assert.strictEqual(b.d.els.tpEdit.attrs['aria-expanded'], 'false');
  assert.ok(back.n >= 1); assert.strictEqual(b.calls.length, before);
});

test('I6b2a: save works without the fake attrs property, and a bad field is marked and focused', async () => {
  const b = await boot(ok); await open(b);
  const key = b.find(b.d.els.tpEditor, 'data-field', 'key'), params = b.find(b.d.els.tpEditor, 'data-params', '0');
  const save = saveBtn(b), seen = focusLog(params);
  const strip = n => { delete n.attrs.id; for (const a of ['data-field', 'data-params', 'data-optional']) delete n.attrs[a]; n.children.forEach(strip); };
  strip(b.d.els.tpEditor);   // a browser element has no `attrs`, so saving must not depend on it
  key.value = 'new-one'; params.value = '{oops'; await save.fire('click');
  assert.strictEqual(params.attrs['aria-invalid'], 'true'); assert.strictEqual(seen.n, 1);
  params.value = '{}'; await save.fire('click'); await b.tick();
  assert.strictEqual(b.calls.find(c => c.method === 'POST').body.template.key, 'new-one');
});

