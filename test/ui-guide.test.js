'use strict';
// Checks for UI task U06 (getting started guide). No browser: a tiny fake DOM runs the guide script.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script id="ui-guide">([\s\S]*?)<\/script>/)[1];
const GO = { guideImport: 'import', guideExplorer: 'explorer', guideWorkspace: 'workspace', guideReport: 'report' };

function run() {
  const mk = () => {
    const set = new Set(), e = { dataset: {}, listeners: {}, addEventListener(t, f) { e.listeners[t] = f; }, focus() {},
      classList: { toggle(c, on) { if (on) set.add(c); else set.delete(c); }, contains: c => set.has(c) } };
    return e;
  };
  const els = {}, calls = [];
  for (const id of ['guideBox', 'guideHide', 'guideShow', ...Object.keys(GO)]) els[id] = mk();
  for (const [id, name] of Object.entries(GO)) els[id].dataset.go = name;
  els.guideShow.classList.toggle('hidden', true);
  let ready;
  const document = { getElementById: id => els[id], addEventListener: (t, f) => { ready = f; },
    querySelector: sel => ({ click: () => calls.push(['click', sel]) }) };
  vm.runInNewContext(script, { document, showTab: n => calls.push(['showTab', n]) });
  ready();
  return { els, calls };
}

test('the guide sits above the tab sections and lists the four steps in order', () => {
  assert.ok(html.indexOf('id="guideBox"') < html.indexOf('<!-- BEGIN:connect -->'));
  assert.deepStrictEqual([...html.matchAll(/data-go="([a-z]+)"/g)].map(m => m[1]), Object.values(GO));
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
