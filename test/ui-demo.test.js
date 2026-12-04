'use strict';
// Checks for UI task U13 (one-click demo). The Import tab scripts run against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(x => x.includes('loadDemo'));

async function boot(failImport) {
  const els = {}, calls = [];
  const $ = id => els[id] || (els[id] = { value: '', textContent: '', className: '', checked: false, disabled: false, children: [], listeners: {},
    appendChild() {}, addEventListener(t, f) { this.listeners[t] = f; } });
  let ready;
  const api = async (p, o) => {
    calls.push([p, o]);
    if (p === '/api/synthetic/demo-pack') return { bundle: { resourceType: 'Bundle' }, cases: [] };
    if (p === '/api/import-fhir') { if (failImport) throw new Error('Wrong import password.'); return { batchSuffix: 'demo', imported: { patients: 6 }, message: 'Done' }; }
    return { profiles: [] };
  };
  vm.runInNewContext(script, { $, api, document: { addEventListener: (t, f) => { ready = f; }, createElement: () => ({}) } });
  ready();
  calls.length = 0;
  return { $, calls, click: () => $('demoLoad').listeners.click() };
}
const fill = $ => { $('impAttest').checked = true; $('impBatch').value = 'demo'; $('impPw').value = 'pw'; };

test('says what is missing and sends nothing', async () => {
  const { $, calls, click } = await boot();
  await click();
  assert.strictEqual($('demoMsg').textContent, 'First tick the data-use confirmation, enter a batch name, enter the import password.');
  fill($); $('impAttest').checked = false;
  await click();
  assert.strictEqual($('demoMsg').textContent, 'First tick the data-use confirmation.');
  assert.strictEqual(calls.length, 0);
});

test('generates the demo pack, then imports it with the attestation and password', async () => {
  const { $, calls, click } = await boot();
  fill($);
  await click();
  assert.deepStrictEqual(calls.map(c => c[0]), ['/api/synthetic/demo-pack', '/api/import-fhir']);
  assert.strictEqual(calls[1][1].headers['x-import-password'], 'pw');
  assert.strictEqual(calls[1][1].body.attested, true);
  assert.strictEqual($('demoMsg').textContent, 'Done');
  assert.strictEqual($('synMsg').textContent, '', 'the same text is not shown twice');
  assert.strictEqual($('impResult').className, 'hidden', 'the counts line is not shown beside it');
  assert.strictEqual($('impPw').value, '');
  assert.strictEqual($('demoLoad').disabled, false);
});

test('an import failure is shown next to the button', async () => {
  const { $, click } = await boot(true);
  fill($);
  await click();
  assert.strictEqual($('demoMsg').textContent, 'Wrong import password.');
  assert.strictEqual($('demoMsg').className, 'chip bad');
  assert.strictEqual($('synMsg').textContent, '');
  assert.strictEqual($('demoLoad').disabled, false);
});

test('U25: a normal import after the demo shows its counts line again', async () => {
  const { $, click } = await boot();
  fill($);
  await click();
  assert.strictEqual($('impResult').className, 'hidden');
  await $('synDemo').listeners.click();
  fill($);
  await $('synImp').listeners.click();
  assert.strictEqual($('impResult').className, 'muted');
  assert.match($('impResult').textContent, /^Batch demo: patients 6/);
  assert.strictEqual($('synMsg').textContent, 'Done');
});
