'use strict';
// IMPROVE_PLAN T01: Sign out in the header. Fake DOM runs the real base script; no browser, no database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(x => x.includes('async function api'));

async function boot(me, logout) {
  const els = {}, calls = [], ready = [];
  const mk = () => {
    const cls = new Set(), on = {};
    return { textContent: '', on, cls, addEventListener(t, f) { on[t] = f; },
      classList: { add: c => cls.add(c), remove: (...c) => c.forEach(x => cls.delete(x)), toggle: (c, v) => (v ? cls.add(c) : cls.delete(c)) } };
  };
  const el = id => els[id] || (els[id] = mk());
  el('hdrSignout').cls.add('hidden');
  const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
  const sb = {
    document: { getElementById: el, querySelectorAll: () => [], dispatchEvent() {}, addEventListener(t, f) { if (t === 'DOMContentLoaded') ready.push(f); } },
    window: { addEventListener() {} }, history: { replaceState() {} }, CustomEvent: class {}, location: { hash: '', assign: u => calls.push(['assign', u]) },
    fetch: async (p, init) => {
      calls.push([p, init]);
      if (p === '/api/auth/me') return me ? reply(200, { success: true, user: me }) : reply(500, { error: 'down' });
      if (p === '/api/auth/logout' && logout) return logout(reply);
      return reply(200, { success: true });
    },
  };
  vm.createContext(sb);
  vm.runInContext(script, sb);
  ready.forEach(f => f());
  await new Promise(r => setImmediate(r));
  return { els, calls };
}

test('the button follows the basket chip in the header, starts hidden, and Connect has no Session card', () => {
  const header = index.slice(index.indexOf('<header>'), index.indexOf('</header>'));
  assert.match(header, /id="basketChip"[^\n]*\n\s*<button id="hdrSignout" class="hidden" type="button">Sign out<\/button>/);
  assert.doesNotMatch(index, /connSignout|<h3>Session<\/h3>/);
});

test('shown only for a real signed-in user', async () => {
  for (const [me, shown] of [[{ email: 'a@b.org' }, true], [{ email: 'auth-disabled@localhost' }, false], [null, false]]) {
    const { els } = await boot(me);
    assert.strictEqual(!els.hdrSignout.cls.has('hidden'), shown, JSON.stringify(me));
  }
});

test('Sign out calls logout then goes to /login, also when logout fails', async () => {
  for (const logout of [null, reply => reply(500, { error: 'no' })]) {
    const { els, calls } = await boot({ email: 'a@b.org' }, logout);
    await els.hdrSignout.on.click();
    assert.ok(calls.some(c => c[0] === '/api/auth/logout' && c[1].method === 'POST'));
    assert.deepStrictEqual(calls.at(-1), ['assign', '/login']);
  }
});

test('styles: far right on desktop, on the Mode row with a 44px target on phones, not printed', () => {
  assert.match(index, /header #hdrSignout \{ order:1;/);
  assert.match(index, /header label\.mode, header #basketChip, header #hdrSignout \{ order:2; \}/);
  assert.match(index, /header #basketChip, header #hdrSignout \{ min-height:44px; \}/);
  assert.match(index, /@media print \{ header,/);
});
