'use strict';
// TASKS.md A3: the browser AI settings card. The real client runs with fake storage and fetch against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { create, PRESETS } = require('../llm-browser');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const mine = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(x => x.includes('aiSetSave'));
const IDS = ['aiSetNow', 'aiSetPreset', 'aiSetUrl', 'aiSetKey', 'aiSetModel', 'aiSetSave', 'aiSetTest', 'aiSetClear', 'aiSetMsg'];

async function boot(fetchImpl) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, listeners: {}, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  const m = new Map(), storage = { getItem: k => m.get(k) || null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) };
  const ready = [], tab = mk(), LLMBrowser = Object.assign(create({ storage, fetchImpl }), { PRESETS });
  vm.runInNewContext(mine, { LLMBrowser, $: id => els[id], document: { querySelector: () => tab, addEventListener: (t, f) => ready.push(f) } });
  ready.forEach(f => f());
  return { els, m };
}

test('static: the card is on the Connect tab, the key is a password field, the server settings routes are not used', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:connect -->'), index.indexOf('<!-- END:connect -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.match(block, /id="aiSetKey" type="password"/); assert.ok(block.includes('src="/llm-browser.js"'));
  assert.doesNotMatch(index, /api\('\/api\/llm\/(settings|test)'/); assert.doesNotMatch(mine, /innerHTML|api\(/);
});

test('save clears the key field and shows the last 4; test reports; clear removes everything', async () => {
  const b = await boot(async () => ({ ok: false, status: 401 }));
  b.els.aiSetKey.value = 'sk-new-key-129876'; b.els.aiSetModel.value = 'v/m'; await b.els.aiSetSave.fire('click');
  assert.strictEqual(b.els.aiSetKey.value, ''); assert.match(b.els.aiSetNow.textContent, /ends in 9876.*v\/m/); assert.ok(!b.els.aiSetNow.textContent.includes('sk-new'));
  await b.els.aiSetTest.fire('click'); assert.match(b.els.aiSetMsg.textContent, /Test failed: Unauthorized/); assert.strictEqual(b.els.aiSetTest.disabled, false);
  await b.els.aiSetClear.fire('click'); assert.strictEqual(b.m.size, 0); assert.match(b.els.aiSetNow.textContent, /API key: none/);
});

test('choosing a preset fills in its endpoint', async () => {
  const b = await boot(); b.els.aiSetPreset.value = 'ollama'; await b.els.aiSetPreset.fire('change');
  assert.strictEqual(b.els.aiSetUrl.value, PRESETS.ollama.endpoint);
});
