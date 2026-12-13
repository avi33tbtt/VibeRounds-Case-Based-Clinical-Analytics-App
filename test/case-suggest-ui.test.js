'use strict';
// Row L18b: suggestions with Accept / Reject / Undo in the snapshot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('async function suggestions(key, t) {'), html.indexOf('// Row L17b: evidence search'));

const el = (tag, text) => ({ tag, textContent: text || '', value: '', style: {}, children: [], on: {}, setAttribute() {}, appendChild(c) { this.children.push(c); }, addEventListener(t, f) { this.on[t] = f; } });
const all = n => [n, ...n.children.flatMap(all)];
async function draw(api) {
  const body = el('div'), ctx = { el, api, sn: { token: 1 }, $: () => body };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  await ctx.suggestions('batch:demo/p1', 1);
  return () => all(body);
}
const listed = { note: 'NOTE', cases: [{ suggestions: [{ item: 'problem:diabetes', kind: 'problem', condition: 'DM', drugs: [{ display: 'MET' }], decision: null }] }] };

test('Accept saves the decision; a failed save keeps the old state', async () => {
  const sent = []; let fail = false;
  const nodes = await draw(async (p, o) => { if (!p.endsWith('/decide')) return listed; if (fail) throw new Error('down'); sent.push(o.body); return { decision: o.body.decision }; });
  const button = label => nodes().find(n => n.tag === 'button' && n.textContent === label);
  await button('Accept').on.click();
  assert.strictEqual(sent[0].item, 'problem:diabetes'); assert.strictEqual(sent[0].decision, 'accepted');
  assert.ok(button('Accept').disabled && !button('Reject').disabled);
  fail = true; await button('Reject').on.click();
  assert.ok(nodes().some(n => n.textContent.includes('not saved: down'))); assert.ok(button('Accept').disabled);
});

test('nothing to suggest says so; no innerHTML', async () => {
  const nodes = await draw(async () => ({ note: '', cases: [{ suggestions: [] }] }));
  assert.ok(nodes().some(n => n.textContent.includes('Nothing to suggest')));
  assert.ok(!/innerHTML/.test(source));
});
