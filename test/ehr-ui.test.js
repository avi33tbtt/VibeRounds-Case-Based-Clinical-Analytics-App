'use strict';
// Checks for row B4d5: the Import tab's FHIR server (HAPI) fetch form. The page script runs against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const withoutAiGate = require('../scripts/page-without-ai-gate');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['impAttest', 'impBatch', 'impPw', 'impResult', 'ehrUrl', 'ehrCount', 'ehrRes', 'ehrGo', 'ehrCancel', 'ehrMsg', 'ehrProgress', 'ehrWarn'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, checked: false, max: '', type: '', children: [], listeners: {}, classList: { toggle() {}, add() {}, remove() {} },
    appendChild(c) { this.children.push(c); }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  els.ehrCount.value = '25';
  const doc = { getElementById: id => els[id], createElement: () => mk(), createTextNode: t => ({ text: t }), querySelector: () => mk(), querySelectorAll: () => [], dispatchEvent() {}, addEventListener(t, f) { (doc.l = doc.l || []).push([t, f]); } };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const INFO = { success: true, baseUrl: 'https://hapi.example/baseR4', resources: ['Condition', 'Observation', 'Encounter'], maxPatients: 2000 };

async function boot(responder) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: {}, CustomEvent: class {}, location: { hash: '', assign() {} }, setTimeout: f => { setImmediate(f); return 0; },   // yields to the event loop, so a polling loop can never starve the test
    fetch: async (p, init) => { calls.push([p, init || {}]); return responder(p, init || {}, calls); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];   // the shell's own DOMContentLoaded handler needs the whole page; only the import scripts run here
  for (const code of scripts.filter(x => x.includes('ehrGo'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l) if (t === 'DOMContentLoaded') await f();
  await new Promise(r => setImmediate(r));
  return { d, calls, boxes: () => d.els.ehrRes.children.map(l => l.children[0]) };
}
const job = over => ({ id: 'j1', status: 'running', phase: 'fetching', batchId: 'h1', patientsDone: 1, patientsTotal: 5, imported: 12, errors: [], server: 'hapi.example', message: null, ...over });
const standard = (statuses = ['running', 'done']) => { let i = 0; return (p) => {
  if (p === '/api/ehr/info') return reply(200, INFO);
  if (p === '/api/ehr/fetch') return reply(200, { success: true, jobId: 'j1' });
  if (p.startsWith('/api/ehr/jobs/j1/cancel')) return reply(200, { success: true });
  if (p === '/api/ehr/jobs/j1') { const st = statuses[Math.min(i++, statuses.length - 1)]; return reply(200, { success: true, job: job({ status: st, message: st === 'done' ? 'Imported 12 resources' : null, batchSuffix: 'h1' }) }); }
  return reply(404, {});
}; };
const ready = d => { d.els.impAttest.checked = true; d.els.impBatch.value = 'h1'; d.els.impPw.value = 'pw'; };
const until = async (fn, what) => { for (let i = 0; i < 500; i++) { if (fn()) return; await new Promise(r => setImmediate(r)); } throw new Error('timed out waiting for ' + what); };

test('the form is filled from /api/ehr/info and carries the synthetic-only warning', async () => {
  const { d, calls, boxes } = await boot(standard());
  assert.strictEqual(calls[0][0], '/api/ehr/info');
  assert.strictEqual(d.els.ehrUrl.value, 'https://hapi.example/baseR4');
  assert.strictEqual(d.els.ehrCount.max, '2000');
  assert.deepStrictEqual(boxes().map(b => b.value), ['Condition', 'Observation', 'Encounter']);
  assert.ok(boxes().every(b => b.checked));
  assert.match(index, /id="ehrWarn"[^>]*><strong>Synthetic data only\./);
  assert.match(index, /Do not point it at a hospital or any system with real patient records/);
});

test('Fetch is disabled until the confirmation is ticked, and the handler refuses without it', async () => {
  const { d, calls } = await boot(standard());
  assert.strictEqual(d.els.ehrGo.disabled, true);
  d.els.impAttest.checked = true; await d.els.impAttest.fire('change'); assert.strictEqual(d.els.ehrGo.disabled, false);
  d.els.impAttest.checked = false; await d.els.impAttest.fire('change'); assert.strictEqual(d.els.ehrGo.disabled, true);
  const n = calls.length; d.els.impBatch.value = 'h1'; d.els.impPw.value = 'pw';
  await d.els.ehrGo.fire('click');
  assert.strictEqual(calls.length, n, 'no request without the tick');
  assert.match(d.els.ehrMsg.textContent, /Tick the data-use confirmation/);
});

test('Fetch sends attested:true, the form values and the password header, clears the password, then shows progress until done', async () => {
  const { d, calls, boxes } = await boot(standard(['running', 'running', 'done']));
  ready(d); await d.els.impAttest.fire('change');
  d.els.ehrUrl.value = 'https://hapi.example/baseR4'; d.els.ehrCount.value = '3'; boxes()[2].checked = false;
  await d.els.ehrGo.fire('click'); await until(() => d.els.ehrMsg.textContent === 'Imported 12 resources', 'job done');
  const f = calls.find(c => c[0] === '/api/ehr/fetch');
  assert.strictEqual(f[1].headers['x-import-password'], 'pw');
  assert.deepStrictEqual(JSON.parse(f[1].body), { batchId: 'h1', connection: { baseUrl: 'https://hapi.example/baseR4' }, maxPatients: 3, resources: ['Condition', 'Observation'], attested: true });
  assert.strictEqual(d.els.impPw.value, '');
  assert.ok(calls.filter(c => c[0] === '/api/ehr/jobs/j1').length >= 3, 'polled until done');
  assert.match(d.els.ehrProgress.textContent, /done .*patients 1\/5, resources imported 12/);
  assert.strictEqual(d.els.ehrMsg.textContent, 'Imported 12 resources');
  assert.strictEqual(d.els.impResult.textContent, 'Batch h1: 12 resources from hapi.example');
  assert.strictEqual(d.els.ehrGo.disabled, false, 'ready for another fetch'); assert.strictEqual(d.els.ehrCancel.disabled, true);
});

test('Fetch checks its inputs before calling the server', async () => {
  const { d, calls, boxes } = await boot(standard());
  d.els.impAttest.checked = true; const n = calls.length;
  const set = o => { d.els.ehrUrl.value = 'https://x'; d.els.ehrCount.value = '5'; d.els.impBatch.value = 'b'; d.els.impPw.value = 'p'; boxes().forEach(b => { b.checked = true; }); o(); };
  for (const [o, re] of [[() => { d.els.ehrUrl.value = ''; }, /server URL/], [() => { d.els.ehrCount.value = '2001'; }, /Patients/], [() => { d.els.ehrCount.value = '0'; }, /Patients/], [() => { d.els.ehrCount.value = '1.5'; }, /Patients/],
    [() => { boxes().forEach(b => { b.checked = false; }); }, /at least one resource/], [() => { d.els.impBatch.value = ''; }, /batch name/], [() => { d.els.impPw.value = ''; }, /import password/]]) {
    set(o); await d.els.ehrGo.fire('click'); assert.match(d.els.ehrMsg.textContent, re);
  }
  assert.strictEqual(calls.length, n, 'no request was made');
});

test('a refused fetch shows the server message and clears the password; a failed job is shown as an error', async () => {
  let r = await boot((p) => p === '/api/ehr/fetch' ? reply(401, { success: false, code: 'IMPORT_PASSWORD_REQUIRED', error: 'Wrong import password.' }) : standard()(p));
  ready(r.d); await r.d.els.impAttest.fire('change'); await r.d.els.ehrGo.fire('click');
  assert.strictEqual(r.d.els.ehrMsg.textContent, 'Wrong import password.'); assert.strictEqual(r.d.els.impPw.value, '');
  assert.strictEqual(r.d.els.ehrGo.disabled, false);
  r = await boot((p) => p === '/api/ehr/jobs/j1' ? reply(200, { success: true, job: job({ status: 'error', message: 'The server returned no patients', errors: ['x'] }) }) : standard()(p));
  ready(r.d); await r.d.els.impAttest.fire('change'); await r.d.els.ehrGo.fire('click'); await until(() => r.d.els.ehrMsg.textContent === 'The server returned no patients', 'failed job shown');
  assert.strictEqual(r.d.els.ehrMsg.textContent, 'The server returned no patients'); assert.match(r.d.els.ehrProgress.textContent, /1 problem/);
});

test('Cancel posts to the job cancel route; a non-default server gets an extra warning; the job then ends as cancelled', async () => {
  let cancelled = false;
  const { d, calls } = await boot((p, init) => {
    if (p === '/api/ehr/jobs/j1/cancel') { cancelled = true; return reply(200, { success: true }); }
    if (p === '/api/ehr/jobs/j1') return reply(200, { success: true, job: job({ status: cancelled ? 'cancelled' : 'running', message: cancelled ? 'Cancelled.' : null }) });
    return standard()(p, init);
  });
  ready(d); await d.els.impAttest.fire('change'); d.els.ehrUrl.value = 'https://other.example/fhir';
  await d.els.ehrGo.fire('click');
  assert.match(d.els.ehrMsg.textContent, /other than the default/);
  assert.strictEqual(d.els.ehrGo.disabled, true, 'a second fetch cannot start while one runs');
  assert.strictEqual(d.els.ehrCancel.disabled, false);
  await d.els.ehrCancel.fire('click');
  assert.ok(calls.some(c => c[0] === '/api/ehr/jobs/j1/cancel' && c[1].method === 'POST'));
  await until(() => d.els.ehrMsg.textContent === 'Cancelled.', 'cancelled job shown');
  assert.strictEqual(d.els.ehrGo.disabled, false);
});

test('the FHIR form sits inside the import markers, uses no browser storage and no innerHTML', () => {
  const sec = index.slice(index.indexOf('<!-- BEGIN:import -->'), index.indexOf('<!-- END:import -->'));
  for (const id of ['ehrUrl', 'ehrCount', 'ehrRes', 'ehrGo', 'ehrCancel', 'ehrProgress']) assert.ok(sec.includes(`id="${id}"`), id);
  assert.doesNotMatch(withoutAiGate(index), /localStorage|sessionStorage|innerHTML/);
});
