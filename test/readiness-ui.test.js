'use strict';
// Checks for row C5c: readiness strip in the Case workspace. The page scripts run against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['rdRefresh', 'rdMsg', 'rdStrip', 'rdDetail'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); },
    dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const an = (id, title, offered, ok, over = {}) => ({ id, title, offered, ok, ready: ok ? 2 : 1, total: 2, missing: [], reasons: ok ? [] : [`1 of 2 case(s) have no dates, so V4 cannot run for them.`], ...over });
const readiness = (modes, over = {}) => ({ success: true, caseSetId: 7, scope: 'batch:demo_1', defaultMode: 'v2', cases: [], orphans: [], modes, ...over });

async function boot(responder) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async p => { calls.push(p); return responder(p, calls); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];   // drop the shell's own listeners; only the strip is under test
  for (const code of scripts.filter(x => x.includes('rdStrip'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r));
  const setSet = async cs => { vm.runInContext(`S.caseSet = ${JSON.stringify(cs)}`, sb); d.doc.dispatchEvent({ type: 'case-set-changed', detail: cs }); await tick(); await tick(); };
  const chips = () => d.els.rdStrip.children.map(b => ({ text: b.textContent, cls: b.className, tip: b.attrs.title, aria: b.attrs['aria-label'], b }));
  const detail = () => d.els.rdDetail.children.flatMap(c => (c.children.length ? c.children.map(x => x.textContent) : [c.textContent]));
  return { d, calls, setSet, chips, detail, tick };
}

test('static: strip sits inside the workspace markers, no storage or innerHTML', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('no case set loaded: prompt, Refresh off, no request', async () => {
  const { d, calls, chips } = await boot(() => reply(200, readiness({})));
  assert.strictEqual(calls.length, 0); assert.strictEqual(d.els.rdRefresh.disabled, true); assert.strictEqual(chips().length, 0);
  assert.match(d.els.rdMsg.textContent, /Load or save a case set/);
});

test('a loaded set requests its readiness and shows five chips V1 to V5', async () => {
  const modes = { v1: [an('a', 'Case snapshot', false, false, { reasons: ['Case snapshot is not offered in V1; it offers V2.'] })], v2: [an('a', 'Case snapshot', true, true)], v4: [an('a', 'Case snapshot', true, false)] };
  const { d, calls, setSet, chips } = await boot(() => reply(200, readiness(modes)));
  await setSet({ id: 7, name: 'Review' });
  assert.deepStrictEqual(calls, ['/api/cases/7/readiness']); assert.strictEqual(d.els.rdRefresh.disabled, false);
  assert.deepStrictEqual(chips().map(c => c.text), ['V1 none', 'V2 \u2713', 'V3 later', 'V4 \u2717', 'V5 later']);
  const c = chips(); assert.strictEqual(c[1].cls, 'chip ok'); assert.strictEqual(c[3].cls, 'chip bad'); assert.strictEqual(c[0].cls, 'chip');
});

test('V3 and V5 chips show like the others when the server returns them (no "later")', async () => {
  const modes = { v1: [], v2: [], v3: [an('a', 'Problem list', true, true)], v4: [], v5: [an('a', 'Problem list', true, false)] };
  const { setSet, chips } = await boot(() => reply(200, readiness(modes)));
  await setSet({ id: 7, name: 'Review' });
  const c = chips(); assert.deepStrictEqual([c[2].text, c[2].cls, c[4].text, c[4].cls], ['V3 \u2713', 'chip ok', 'V5 \u2717', 'chip bad']);
  assert.doesNotMatch(c.map(x => x.text).join(), /later/);
});

test('hover text and aria label carry the reasons; a partial mode shows ready/total analytics', async () => {
  const modes = { v1: [], v2: [], v4: [an('a', 'Case snapshot', true, true), an('b', 'Problem list', true, false)] };
  const { setSet, chips } = await boot(() => reply(200, readiness(modes)));
  await setSet({ id: 7, name: 'Review' });
  const v4 = chips()[3]; assert.strictEqual(v4.text, 'V4 1/2'); assert.strictEqual(v4.cls, 'chip');
  assert.match(v4.tip, /Problem list: 1 of 2 case\(s\) have no dates/); assert.doesNotMatch(v4.tip, /Case snapshot:/);
  assert.match(v4.aria, /V4 1\/2\. Problem list/);
  assert.match(chips()[2].tip, /not available yet/);
});

test('clicking a chip lists the reasons below the strip; clicking again hides them', async () => {
  const modes = { v1: [], v2: [], v4: [an('b', 'Problem list', true, false)] };
  const { setSet, chips, detail, d } = await boot(() => reply(200, readiness(modes)));
  await setSet({ id: 7, name: 'Review' });
  await chips()[3].b.fire('click'); assert.deepStrictEqual(detail().slice(0, 1), ['V4: V4 \u2717']); assert.ok(detail().some(t => /Problem list: 1 of 2/.test(t)));
  await chips()[3].b.fire('click'); assert.strictEqual(d.els.rdDetail.children.length, 0);
});

test('orphans are mentioned and not counted; the message names the saved set', async () => {
  const { d, setSet } = await boot(() => reply(200, readiness({ v1: [], v2: [], v4: [] }, { orphans: ['batch:demo_1/x'] })));
  await setSet({ id: 7, name: 'Review' });
  assert.match(d.els.rdMsg.textContent, /"Review"/); assert.match(d.els.rdMsg.textContent, /1 case\(s\) are no longer in the data/);
});

test('an error shows in the message and leaves no chips; unloading the set clears the strip', async () => {
  let fail = true;
  const { d, setSet, chips, calls } = await boot(() => (fail ? reply(404, { success: false, error: 'No such case set.' }) : reply(200, readiness({ v1: [], v2: [], v4: [] }))));
  await setSet({ id: 7, name: 'Review' });
  assert.strictEqual(d.els.rdMsg.textContent, 'No such case set.'); assert.strictEqual(d.els.rdMsg.className, 'chip bad'); assert.strictEqual(chips().length, 0);
  fail = false; await d.els.rdRefresh.fire('click'); assert.strictEqual(chips().length, 5); assert.strictEqual(calls.length, 2);
  await setSet(null); assert.strictEqual(chips().length, 0); assert.strictEqual(d.els.rdRefresh.disabled, true); assert.strictEqual(calls.length, 2);
});

test('a stale reply is dropped when another set loads meanwhile', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const { setSet, chips, tick } = await boot(async p => { if (p.includes('/7/')) { await gate; return reply(200, readiness({ v1: [], v2: [an('a', 'Old', true, true)], v4: [] })); } return reply(200, readiness({ v1: [], v2: [an('a', 'New', true, false)], v4: [] })); });
  const first = setSet({ id: 7, name: 'One' }); await tick();
  await setSet({ id: 8, name: 'Two' }); release(); await first; await tick();
  assert.strictEqual(chips()[1].text, 'V2 \u2717');
});
