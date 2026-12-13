'use strict';
// Row L16b: the snapshot lists readmission and risk flags with their factors. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('async function flags(key, t) {'), html.indexOf("// Row L5: where this case's latest labs"));

const el = (tag, text) => ({ tag, textContent: text || '', style: {}, children: [], appendChild(c) { this.children.push(c); } });
const textOf = n => [n.textContent, ...n.children.map(textOf)].join(' ');
async function draw(api) {
  const body = el('div'), ctx = { el, api, sn: { token: 1 }, $: () => body };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  await ctx.flags('batch:demo/p1', 1);
  return textOf(body);
}

test('each flag is shown with its factors and the demo note', async () => {
  const out = await draw(async () => ({ note: 'DEMO NOTE', asOf: '2026-06-30', cases: [{ undatedEncounters: 1, flags: [{ title: 'Readmission', factors: [{ text: 'FACTOR ONE' }] }] }] }));
  for (const s of ['Readmission', 'FACTOR ONE', 'DEMO NOTE', '2026-06-30', 'without a start date']) assert.ok(out.includes(s), s);
});

test('no flags and a failed call both say so', async () => {
  assert.ok((await draw(async () => ({ note: '', asOf: 'x', cases: [{ flags: [], undatedEncounters: 0 }] }))).includes('No flags raised'));
  assert.ok((await draw(async () => { throw new Error('down'); })).includes('Flags are not available: down'));
});

test('called for the shown case; no innerHTML', () => {
  assert.ok(html.includes('flags(key, t); compareLabs(d, key, t);'));
  assert.ok(!/innerHTML/.test(source));
});
