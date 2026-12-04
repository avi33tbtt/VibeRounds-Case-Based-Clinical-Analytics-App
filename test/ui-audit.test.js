'use strict';
// UI_PLAN U20: audit viewer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = index.match(/<script id="ui-audit">([\s\S]*?)<\/script>/)[1];

function boot(api) {
  const mk = () => { const set = new Set(); return { set, textContent: '', children: [], l: {}, classList: { toggle: (c, on) => (on ? set.add(c) : set.delete(c)) },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { this.l[t] = f; } }; };
  const els = {}; for (const id of ['auRefresh', 'auMsg', 'auTable', 'auBody', 'auMore']) els[id] = mk();
  const calls = [];
  vm.runInNewContext(code, { S: { tab: 'connect' }, api: async p => { calls.push(p); return api(p); },
    document: { getElementById: id => els[id], createElement: () => mk(), querySelector: () => null, addEventListener: (t, f) => f() } });
  return { els, calls };
}
const row = id => ({ id, ts: '2026-12-05T01:02:03.000Z', actor_email: 'a@example.org', action: 'phi.list<b>', outcome: 'success', details: { n: 2 } });

test('U20: nothing is read until asked; rows are shown as text and Load more sends before', async () => {
  const { els, calls } = boot(p => (p.includes('before') ? { rows: [row(1)], nextBefore: null } : { rows: [row(2)], nextBefore: 2 }));
  assert.strictEqual(calls.length, 0);
  await els.auRefresh.l.click(); await els.auMore.l.click();
  assert.deepStrictEqual(calls, ['/api/audit?limit=100', '/api/audit?limit=100&before=2']);
  assert.deepStrictEqual(els.auBody.children[0].children.map(c => c.textContent), ['2026-12-05 01:02:03', 'a@example.org', 'phi.list<b>', 'success', 'n: 2']);
  assert.strictEqual(els.auMsg.textContent, '2 entries shown.'); assert.ok(els.auMore.set.has('hidden'));
});

test('U20: a 403 says it is for administrators', async () => {
  const { els } = boot(() => { throw Object.assign(new Error('Forbidden'), { status: 403 }); });
  await els.auRefresh.l.click();
  assert.match(els.auMsg.textContent, /Only an administrator/); assert.ok(els.auTable.set.has('hidden'));
});
