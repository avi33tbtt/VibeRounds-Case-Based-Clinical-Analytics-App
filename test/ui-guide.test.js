'use strict';
// Checks for UI tasks U06 and U07 (getting started guide and its progress). No browser: a tiny fake DOM runs the guide script.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script id="ui-guide">([\s\S]*?)<\/script>/)[1];
const GO = { guideImport: 'import', guideExplorer: 'explorer', guideWorkspace: 'workspace', guideReport: 'report' };

function run(patients = 0, phone = false) {
  const mk = () => {
    const set = new Set(), e = { dataset: {}, listeners: {}, attrs: {}, textContent: '', firstChild: null, addEventListener(t, f) { e.listeners[t] = f; }, focus() {},
      setAttribute(k, v) { e.attrs[k] = v; }, removeAttribute(k) { delete e.attrs[k]; },
      classList: { toggle(c, on) { if (on) set.add(c); else set.delete(c); }, contains: c => set.has(c) } };
    return e;
  };
  const els = {}, calls = [];
  for (const id of ['guideBox', 'guideHide', 'guideShow', 'guideCount', 'guideStep1', 'guideStep2', 'guideStep3', 'guideStep4', 'repView', 'csView', 'tabBar', ...Object.keys(GO)]) els[id] = mk();
  for (const [id, name] of Object.entries(GO)) els[id].dataset.go = name;
  els.guideShow.classList.toggle('hidden', true);
  const on = {}, S = { basket: [], result: null };
  const document = { getElementById: id => els[id], addEventListener: (t, f) => { on[t] = f; },
    querySelector: sel => ({ click: () => calls.push(['click', sel]) }) };
  vm.runInNewContext(script, { document, S, matchMedia: phone ? () => ({ matches: true }) : undefined, setTimeout: f => f(), api: async () => ({ overview: { Patients: patients } }), showTab: n => calls.push(['showTab', n]) });
  const ready = on.DOMContentLoaded();
  return { els, calls, on, S, ready };
}

test('the guide sits above the tab sections and lists the four steps in order', () => {
  assert.ok(html.indexOf('id="guideBox"') < html.indexOf('<!-- BEGIN:connect -->'));
  const box = html.slice(html.indexOf('id="guideBox"'), html.indexOf('id="guideShow"'));
  assert.deepStrictEqual([...box.matchAll(/data-go="([a-z]+)"/g)].map(m => m[1]), Object.values(GO));
});

test('each step button opens its tab and runs the tab loaders', () => {
  const { els, calls } = run();
  for (const [id, name] of Object.entries(GO)) {
    calls.length = 0;
    els[id].listeners.click();
    assert.deepStrictEqual(calls, [['showTab', name], ['click', '#tabBar [data-tab="' + name + '"]']]);
  }
});

test('the guide can be hidden and shown again, without browser storage', () => {
  const { els } = run();
  els.guideHide.listeners.click();
  assert.ok(els.guideBox.classList.contains('hidden'));
  assert.ok(!els.guideShow.classList.contains('hidden'));
  els.guideShow.listeners.click();
  assert.ok(!els.guideBox.classList.contains('hidden'));
  assert.ok(els.guideShow.classList.contains('hidden'));
  assert.doesNotMatch(script, /localStorage|sessionStorage|innerHTML/);
});

const marks = els => [1, 2, 3, 4].map(i => { const c = els['guideStep' + i].classList; return c.contains('is-done') ? 'done' : c.contains('is-next') ? 'next' : '-'; });

test('with no data the first step is next', async () => {
  const { els, ready } = run(0);
  await ready;
  assert.deepStrictEqual(marks(els), ['next', '-', '-', '-']);
  assert.strictEqual(els.guideCount.textContent, '0 of 4 done');
});

test('steps follow patients, basket, result and report', async () => {
  const { els, on, S, ready } = run(6);
  await ready;
  assert.deepStrictEqual(marks(els), ['done', 'next', '-', '-']);
  S.basket = ['batch:demo/p1']; on['basket-changed']();
  assert.deepStrictEqual(marks(els), ['done', 'done', 'next', '-']);
  assert.strictEqual(els.guideStep3.attrs['aria-current'], 'step');
  S.result = {}; on['result-ready']();
  assert.deepStrictEqual(marks(els), ['done', 'done', 'done', 'next']);
  els.repView.firstChild = {}; els.tabBar.listeners.click();
  assert.deepStrictEqual(marks(els), ['done', 'done', 'done', 'done']);
  assert.strictEqual(els.guideCount.textContent, 'All steps done');
});

// U24: phone header and collapsed guide.
test('the guide starts collapsed on phones and open on wide screens', () => {
  const phone = run(0, true), wide = run();
  assert.ok(phone.els.guideBox.classList.contains('hidden'));
  assert.ok(!phone.els.guideShow.classList.contains('hidden'));
  assert.ok(!wide.els.guideBox.classList.contains('hidden'));
});

test('on phones the title takes its own row and Mode sits beside the basket chip', () => {
  const css = html.slice(html.indexOf('U24: phone header'), html.indexOf('</style>', html.indexOf('U24: phone header')));
  assert.match(css, /max-width: 600px/);
  assert.match(css, /header h1 \{ flex:1 0 100%/);
  assert.match(css, /header label\.mode, header #basketChip, header #hdrSignout \{ order:2/);
});
