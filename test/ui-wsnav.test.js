'use strict';
// UI_PLAN U16: workspace sub-navigation.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = index.match(/<script id="ui-wsnav">([\s\S]*?)<\/script>/)[1];
const TARGETS = ['wsSnapshot', 'wsBasket', 'wsRun', 'llmPanel'];

function boot() {
  const seen = [], els = {};
  for (const id of [...TARGETS, 'llmToggle']) els[id] = { hidden: id === 'llmPanel', focus() {}, scrollIntoView() { seen.push(id); } };
  const buttons = TARGETS.map(id => ({ dataset: { ws: id }, addEventListener(t, f) { this.click = f; } }));
  els.wsNav = { querySelectorAll: () => buttons };
  vm.runInNewContext(code, { document: { getElementById: id => els[id], addEventListener: (t, f) => f() } });
  return { els, buttons, seen };
}

test('U16: every link has its target inside the workspace section', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of TARGETS) { assert.ok(block.includes(`data-ws="${id}"`), id); assert.ok(block.includes(`id="${id}"`), id); }
});

test('U16: a link scrolls to its section; AI goes to its button while the panel is closed', () => {
  const { els, buttons, seen } = boot();
  for (const b of buttons) b.click();
  els.llmPanel.hidden = false; buttons[3].click();
  assert.deepStrictEqual(seen, ['wsSnapshot', 'wsBasket', 'wsRun', 'llmToggle', 'llmPanel']);
  assert.strictEqual(els.llmPanel.hidden, false);
});

test('U17: AI panels are folded; saved sets (D1), snapshot, basket and run are not', () => {
  for (const id of ['tpAiFold', 'llmExpFold', 'llmRevFold', 'llmEnrFold']) assert.match(index, new RegExp(`<details id="${id}" class="wsfold(?: [^"]*)?">`), id);
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  assert.strictEqual((block.match(/<details /g) || []).length, (block.match(/<\/details>/g) || []).length);
  for (const id of ['wsSnapshot', 'wsBasket', 'wsRun']) assert.match(block, new RegExp(`<h3 id="${id}"`));
});

