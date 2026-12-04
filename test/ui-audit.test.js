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
  const els = {}; for (const id of ['auRefresh', 'auMsg', 'auTable', 'auBody', 'auMore', 'auFrom', 'auTo', 'auUser', 'auAction', 'auCsv', 'auVerify', 'auVerifyMsg']) els[id] = mk();
  const links = [];
  const calls = [];
  vm.runInNewContext(code, { URLSearchParams, S: { tab: 'connect' }, api: async p => { calls.push(p); return api(p); },
    document: { getElementById: id => els[id], createElement: tag => (tag === 'a' ? { click() { links.push(this.href); } } : mk()), querySelector: () => null, addEventListener: (t, f) => f() } });
  return { els, calls, links };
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

test('U21: filters go to the list, Load more and the CSV export', async () => {
  const { els, calls, links } = boot(() => ({ rows: [row(2)], nextBefore: 2 }));
  els.auFrom.value = '2026-12-01'; els.auTo.value = '2026-12-05'; els.auUser.value = ' a@example.org '; els.auAction.value = 'phi.';
  await els.auRefresh.l.click();
  const q = new URL('http://x' + calls[0]).searchParams;
  assert.deepStrictEqual([q.get('from'), q.get('to'), q.get('actor'), q.get('action')], ['2026-12-01T00:00:00.000Z', '2026-12-05T23:59:59.999Z', 'a@example.org', 'phi.']);
  els.auUser.value = 'typed but not applied';
  await els.auMore.l.click(); els.auCsv.l.click();
  assert.match(calls[1], /actor=a%40example\.org.*&before=2$/);
  assert.match(links[0], /^\/api\/audit\/export\.csv\?from=.*actor=a%40example\.org/);
});

test('U21: verify reports an intact or a broken chain', async () => {
  let ok = true;
  const { els } = boot(() => (ok ? { ok: true, checked: 3 } : { ok: false, checked: 1, firstBad: { id: 2, reason: 'this row was changed' } }));
  await els.auVerify.l.click(); assert.match(els.auVerifyMsg.textContent, /intact \(3 entries/);
  ok = false; await els.auVerify.l.click(); assert.match(els.auVerifyMsg.textContent, /entry 2: this row was changed/);
});
