'use strict';
// Checks for row F8b: the AI settings form on the Connect tab. The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['aiSetNow', 'aiSetKey', 'aiSetModel', 'aiSetSave', 'aiSetTest', 'aiSetMsg'];
const mine = () => scripts.find(x => x.includes('aiSetSave'));
const VIEW = { success: true, hasKey: true, keyLast4: '9876', model: 'saved/model', keySource: 'saved', modelSource: 'env' };
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });

async function boot(responder) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, listeners: {}, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  const tab = mk(), doc = { l: [], getElementById: id => els[id], querySelector: () => tab, addEventListener(t, f) { doc.l.push([t, f]); } };
  const calls = [], sb = { document: doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class {},
    fetch: async (p, init = {}) => { const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ path: p, method: init.method || 'GET', body }); return responder(p, init.method || 'GET'); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  doc.l = []; vm.runInContext(mine(), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const press = async id => { await els[id].fire('click'); await new Promise(r => setImmediate(r)); };
  return { els, calls, press };
}

test('static: the form is on the Connect tab, the key field is a password, nothing is stored', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:connect -->'), index.indexOf('<!-- END:connect -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.match(block, /id="aiSetKey" type="password"/); assert.doesNotMatch(mine(), /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('it shows the current settings, saves only filled fields and clears the key', async () => {
  const b = await boot(() => reply(200, VIEW));
  assert.match(b.els.aiSetNow.textContent, /ends in 9876 \(saved here\).*saved\/model \(from \.env\)/);
  await b.press('aiSetSave'); assert.strictEqual(b.calls.length, 1);
  b.els.aiSetKey.value = 'sk-new-key-123456'; await b.press('aiSetSave');
  assert.deepStrictEqual(b.calls[1], { path: '/api/llm/settings', method: 'POST', body: { apiKey: 'sk-new-key-123456' } });
  assert.strictEqual(b.els.aiSetKey.value, ''); assert.strictEqual(b.els.aiSetMsg.textContent, 'Saved.');
});

test('a non-admin is told so; a failed test shows the reason', async () => {
  const no = await boot(() => reply(403, { success: false, code: 'FORBIDDEN', error: 'Forbidden.' }));
  assert.match(no.els.aiSetNow.textContent, /Only an admin/);
  const b = await boot(p => (p === '/api/llm/test' ? reply(200, { success: true, ok: false, error: 'Rejected key.' }) : reply(200, VIEW)));
  await b.press('aiSetTest'); assert.strictEqual(b.els.aiSetMsg.textContent, 'Test failed: Rejected key.'); assert.strictEqual(b.els.aiSetTest.disabled, false);
});
