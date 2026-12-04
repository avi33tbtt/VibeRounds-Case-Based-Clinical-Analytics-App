'use strict';
// UI_PLAN U19: empty states for Output, Compare and Report.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = index.match(/<script id="ui-empty">([\s\S]*?)<\/script>/)[1];
const IDS = ['outEmpty', 'repEmpty', 'repBar', 'ccEmpty', 'ccBar', 'csEmpty', 'csBar'];

function boot() {
  const els = {}, doc = {}, shown = [], S = { basket: [], result: null };
  for (const id of IDS) { const set = new Set(); els[id] = { set, classList: { toggle: (c, on) => (on ? set.add(c) : set.delete(c)) } }; }
  const button = { dataset: { empty: 'explorer' }, addEventListener(t, f) { this.click = f; } };
  vm.runInNewContext(code, { S, showTab: n => shown.push(n), document: { getElementById: id => els[id], querySelector: () => null, querySelectorAll: () => [button],
    addEventListener: (t, f) => { doc[t] = f; } } });
  doc.DOMContentLoaded();
  const hidden = () => IDS.filter(id => els[id].set.has('hidden'));
  return { doc, shown, S, button, hidden };
}

test('U19: every empty card and toolbar is in the page', () => {
  for (const id of IDS) assert.ok(index.includes(`id="${id}"`), id);
});

test('U19: with nothing yet the cards show and the toolbars are hidden; they swap when ready', () => {
  const { doc, S, hidden } = boot();
  assert.deepStrictEqual(hidden(), ['repBar', 'ccBar', 'csBar']);
  S.basket = ['a', 'b']; doc['basket-changed'](); doc['result-ready']({ detail: {} });
  assert.deepStrictEqual(hidden(), ['outEmpty', 'repEmpty', 'ccEmpty', 'csEmpty']);
});

test('U19: the card button opens its tab', () => {
  const { button, shown } = boot();
  button.click(); assert.deepStrictEqual(shown, ['explorer']);
});
