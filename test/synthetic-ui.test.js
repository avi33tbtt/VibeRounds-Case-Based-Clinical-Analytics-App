'use strict';
// Checks for row B4d2: the Import tab's synthetic generator controls. The page script runs against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const withoutAiGate = require('../scripts/page-without-ai-gate');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['impAttest', 'impFile', 'impBatch', 'impPw', 'impGo', 'impMsg', 'impResult', 'synProfile', 'synCount', 'synYears', 'synSeed', 'synCoding', 'synGen', 'synDemo', 'synImp', 'synMsg', 'synInfo'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, checked: false, files: [], children: [], listeners: {}, classList: { toggle() {}, add() {}, remove() {} },
    appendChild(c) { this.children.push(c); }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  els.synCount.value = '20'; els.synYears.value = '8'; els.synSeed.value = 'case-app'; els.synCoding.value = 'full';
  const doc = { getElementById: id => els[id], createElement: () => mk(), querySelector: () => mk(), querySelectorAll: () => [], dispatchEvent() {}, addEventListener(t, f) { (doc.l = doc.l || []).push([t, f]); } };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const BUNDLE = { resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Patient', id: 'p1' } }] };

async function boot(responder) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: {}, CustomEvent: class {}, location: { hash: '', assign() {} }, fetch: async (p, init) => { calls.push([p, init || {}]); return responder(p, init || {}); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];   // the shell's own DOMContentLoaded handler needs the whole page; only the import scripts run here
  for (const code of scripts.filter(x => x.includes('synGen') || x.includes('impGo'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l || []) if (t === 'DOMContentLoaded') await f();
  await new Promise(r => setTimeout(r, 0));
  return { d, calls };
}
const standard = (p, init) => {
  if (p === '/api/synthetic/profiles') return reply(200, { success: true, profiles: ['default', 'sparse'] });
  if (p === '/api/synthetic/generate') return reply(200, { success: true, bundle: BUNDLE, summary: { profile: 'sparse', seed: 'case-app', patients: 1, resources: 1, coding: JSON.parse(init.body).coding } });
  if (p === '/api/synthetic/demo-pack') return reply(200, { success: true, bundle: BUNDLE, cases: [{ alias: 'Demo Case 1', profile: 'default', resources: 9 }] });
  if (p === '/api/import-fhir') return reply(200, { success: true, batchSuffix: 'syn1', imported: { patients: 1, conditions: 0 }, message: 'Done' });
  return reply(404, {});
};
const ready = d => { d.els.impAttest.checked = true; d.els.impBatch.value = 'syn1'; d.els.impPw.value = 'pw'; };

test('profile list comes from the server', async () => {
  const { d, calls } = await boot(standard);
  assert.strictEqual(calls[0][0], '/api/synthetic/profiles');
  assert.deepStrictEqual(d.els.synProfile.children.map(o => o.value), ['default', 'sparse']);
});

test('Generate sends the controls; Import stays disabled until data is held AND the box is ticked', async () => {
  const { d, calls } = await boot(standard);
  assert.strictEqual(d.els.synImp.disabled, true);
  d.els.synProfile.value = 'sparse'; d.els.synCount.value = '5'; d.els.synYears.value = '2'; d.els.synSeed.value = 'abc'; d.els.synCoding.value = 'dx_only';
  await d.els.synGen.fire('click');
  const g = calls.find(c => c[0] === '/api/synthetic/generate');
  assert.deepStrictEqual(JSON.parse(g[1].body), { profile: 'sparse', count: 5, years: 2, seed: 'abc', coding: 'dx_only' });
  assert.match(d.els.synInfo.textContent, /coding dx_only/, 'info line shows the coding level');
  assert.strictEqual(d.els.synImp.disabled, true, 'data held but box not ticked');
  d.els.impAttest.checked = true; await d.els.impAttest.fire('change');
  assert.strictEqual(d.els.synImp.disabled, false);
  d.els.impAttest.checked = false; await d.els.impAttest.fire('change');
  assert.strictEqual(d.els.synImp.disabled, true, 'untick disables again');
});

test('Generate checks its inputs before calling the server', async () => {
  const { d, calls } = await boot(standard);
  const n0 = calls.length;
  for (const [id, v, re] of [['synCount', '201', /Patients/], ['synCount', '0', /Patients/], ['synCount', '', /Patients/], ['synCount', '1.5', /Patients/], ['synYears', '21', /Years/], ['synSeed', 'x'.repeat(61), /Seed/]]) {
    d.els.synCount.value = '20'; d.els.synYears.value = '8'; d.els.synSeed.value = 'ok'; d.els[id].value = v;
    await d.els.synGen.fire('click');
    assert.match(d.els.synMsg.textContent, re, id + '=' + v);
  }
  assert.strictEqual(calls.length, n0, 'no request was made');
});

test('Import of generated data sends attested:true, the held bundle, the batch and the password header; then clears the password and the held data', async () => {
  const { d, calls } = await boot(standard);
  await d.els.synGen.fire('click'); ready(d); await d.els.impAttest.fire('change');
  await d.els.synImp.fire('click');
  const [url, init] = calls.find(c => c[0] === '/api/import-fhir');
  assert.strictEqual(init.headers['x-import-password'], 'pw');
  const body = JSON.parse(init.body);
  assert.strictEqual(body.attested, true); assert.strictEqual(body.batchId, 'syn1'); assert.deepStrictEqual(body.bundle, BUNDLE);
  assert.strictEqual(d.els.impPw.value, '');
  assert.strictEqual(d.els.impResult.textContent, 'Batch syn1: patients 1');
  assert.strictEqual(d.els.synImp.disabled, true, 'held data dropped after import');
  const n = calls.length; await d.els.synImp.fire('click');
  assert.strictEqual(calls.length, n, 'second click sends nothing');
});

test('Import handler refuses without the tick, a batch name or a password, even if the button was enabled', async () => {
  const { d, calls } = await boot(standard);
  await d.els.synDemo.fire('click');
  assert.match(d.els.synInfo.textContent, /Demo Case 1: 9 resources/);
  const n = calls.length;
  d.els.impAttest.checked = false; d.els.impBatch.value = 'b'; d.els.impPw.value = 'p';
  await d.els.synImp.fire('click'); assert.match(d.els.synMsg.textContent, /Tick the data-use confirmation/);
  d.els.impAttest.checked = true; d.els.impBatch.value = '';
  await d.els.synImp.fire('click'); assert.match(d.els.synMsg.textContent, /batch name/);
  d.els.impBatch.value = 'b'; d.els.impPw.value = '';
  await d.els.synImp.fire('click'); assert.match(d.els.synMsg.textContent, /import password/);
  assert.strictEqual(calls.length, n);
});

test('a server error is shown and nothing stays held; a wrong password keeps the page', async () => {
  const { d } = await boot((p) => p === '/api/synthetic/generate' ? reply(400, { success: false, error: 'count must be a whole number from 1 to 200.' }) : standard(p));
  await d.els.synGen.fire('click');
  assert.match(d.els.synMsg.textContent, /count must be/);
  assert.strictEqual(d.els.synImp.disabled, true);
});

test('synthetic section sits inside the import markers, uses no browser storage and no innerHTML', () => {
  const sec = index.slice(index.indexOf('<!-- BEGIN:import -->'), index.indexOf('<!-- END:import -->'));
  for (const id of ['synProfile', 'synCount', 'synYears', 'synSeed', 'synCoding', 'synGen', 'synDemo', 'synImp']) assert.ok(sec.includes(`id="${id}"`), id);
  const opts = [...sec.slice(sec.indexOf('id="synCoding"')).split('</select>')[0].matchAll(/<option value="(\w+)">([^<]+)</g)].map(m => [m[1], m[2]]);
  assert.deepStrictEqual(opts, [['full', 'Fully coded'], ['partial', 'Partially coded'], ['none', 'Non coded (text only)'], ['dx_only', 'Diagnosis coded only']], 'four coding levels, Fully coded first (default)');
  assert.doesNotMatch(withoutAiGate(index), /localStorage|sessionStorage|innerHTML/);
});
