'use strict';
// UI_PLAN U18: workspace empty state.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = index.match(/<script id="ui-wsempty">([\s\S]*?)<\/script>/)[1];

function boot() {
  const mk = () => { const set = new Set(), l = {}; return { set, l, classList: { toggle: (c, on) => (on ? set.add(c) : set.delete(c)) }, addEventListener: (t, f) => { l[t] = f; } }; };
  const els = { 'tab-workspace': mk(), wsEmpty: mk(), wsGoExplorer: mk() }, doc = {}, shown = [], S = { basket: [] };
  vm.runInNewContext(code, { S, showTab: n => shown.push(n), document: { getElementById: id => els[id], querySelector: () => null,
    addEventListener: (t, f) => { if (t === 'DOMContentLoaded') doc.ready = f; else doc[t] = f; } } });
  doc.ready();
  return { els, doc, shown, S };
}

test('U18: the card shows only while the basket is empty', () => {
  const { els, doc, S } = boot();
  assert.ok(els['tab-workspace'].set.has('ws-empty')); assert.ok(!els.wsEmpty.set.has('hidden'));
  S.basket = ['batch:demo/p1']; doc['basket-changed']();
  assert.ok(!els['tab-workspace'].set.has('ws-empty')); assert.ok(els.wsEmpty.set.has('hidden'));
});

test('U18: the button opens the Explorer, and saved case sets are never hidden', () => {
  const { els, shown } = boot();
  els.wsGoExplorer.l.click(); assert.deepStrictEqual(shown, ['explorer']);
  assert.match(index, /<div id="wsSaved" class="card sets-card"/);   // D1: a visible card, not a fold
  assert.doesNotMatch(index, /<details id="wsSaved"/);
  assert.match(index, /id="bkSetsCount"/);   // the count badge
});
