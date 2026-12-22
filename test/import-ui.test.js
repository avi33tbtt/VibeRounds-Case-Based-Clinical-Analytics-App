'use strict';
// Checks for row B4c: the server refuses imports without attested:true (CD-11), and the Import tab enforces it too.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const withoutAiGate = require('../scripts/page-without-ai-gate');
const vm = require('node:vm');
const S = require('../server');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const PW = 'test-import-password';
const quiet = { log() {}, warn() {}, error() {} };

async function serve(pool) {
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: PW }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const call = async body => {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/import-fhir`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': PW }, body: JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch (e) { /* an unhandled error page is HTML */ }
    return { status: res.status, json };
  };
  return { call, close: () => new Promise(r => srv.close(r)) };
}

test('server: import without attested:true is refused before any database work', async () => {
  let connects = 0;
  const pool = { connect() { connects++; throw new Error('db reached'); } };
  const s = await serve(pool);
  try {
    const bundle = { resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Patient', id: 'p1' } }] };
    for (const extra of [{}, { attested: false }, { attested: 'true' }, { attested: 1 }, { attested: null }]) {
      const r = await s.call({ batchId: 'ok', bundle, ...extra });
      assert.strictEqual(r.status, 400, JSON.stringify(extra));
      assert.strictEqual(r.json.code, 'ATTESTATION_REQUIRED');
    }
    assert.strictEqual(connects, 0, 'database untouched');
    const r = await s.call({ batchId: 'ok', bundle, attested: true });
    assert.strictEqual(connects, 1, 'with attested:true the import proceeds to the database');
    assert.strictEqual(r.status, 500);
    // validation errors still come first, so their messages are unchanged
    assert.match((await s.call({ batchId: 'x'.repeat(S.MAX_SUFFIX + 1), bundle })).json.error, /30 characters/);
  } finally { await s.close(); }
});

// ---- the page script, run against a tiny fake DOM
function makeDom(ids) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, checked: false, files: [], children: [], listeners: {}, classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of ids) els[id] = mk();
  const doc = { getElementById: id => els[id], querySelector: () => mk(), querySelectorAll: () => [], dispatchEvent() {}, addEventListener(t, f) { (doc.l = doc.l || {})[t] = f; } };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const file = (name, text) => ({ name, text: async () => text });

async function boot(responder) {
  const d = makeDom(['impAttest', 'impFile', 'impBatch', 'impPw', 'impGo', 'impMsg', 'impResult']);
  const calls = [];
  const window = {};
  const sb = { document: d.doc, window, history: {}, CustomEvent: class {}, location: { hash: '', assign() {} }, fetch: async (p, init) => { calls.push([p, init || {}]); return responder(p, init || {}); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  vm.runInContext(scripts.find(x => x.includes('parseFhirText')), sb);
  sb.ImportCore = require('../import-core');
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'import-ui.js'), 'utf8'), sb);
  await d.doc.l.DOMContentLoaded();
  return { d, calls, parse: window.parseFhirText };
}
const fill = (d, over = {}) => { d.els.impFile.files = [over.file || file('b.json', JSON.stringify({ resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Patient', id: 'p1' } }] }))]; d.els.impBatch.value = 'demo1'; d.els.impPw.value = 'pw'; };

test('Import button is disabled until the attestation box is ticked, and the handler refuses without it', async () => {
  const { d, calls } = await boot(() => reply(200, { success: true }));
  assert.strictEqual(d.els.impGo.disabled, true);
  d.els.impAttest.checked = true; await d.els.impAttest.fire('change');
  assert.strictEqual(d.els.impGo.disabled, false);
  d.els.impAttest.checked = false; await d.els.impAttest.fire('change');
  assert.strictEqual(d.els.impGo.disabled, true);
  fill(d);
  await d.els.impGo.fire('click');   // clicked anyway (e.g. button re-enabled by dev tools)
  assert.strictEqual(calls.length, 0, 'no request without the tick');
  assert.match(d.els.impMsg.textContent, /Tick the data-use confirmation/);
});

test('Import sends attested:true, the batch, the bundle and the password header, then clears the password and reports counts', async () => {
  const { d, calls } = await boot(() => reply(200, { success: true, batchSuffix: 'demo1', imported: { patients: 1, conditions: 0 }, message: 'Done' }));
  d.els.impAttest.checked = true; fill(d);
  await d.els.impGo.fire('click');
  const [url, init] = calls[0];
  assert.strictEqual(url, '/api/import-fhir');
  assert.strictEqual(init.headers['x-import-password'], 'pw');
  const body = JSON.parse(init.body);
  assert.strictEqual(body.attested, true); assert.strictEqual(body.batchId, 'demo1'); assert.strictEqual(body.bundle.resourceType, 'Bundle');
  assert.strictEqual(d.els.impPw.value, '');
  assert.strictEqual(d.els.impMsg.textContent, 'Done');
  assert.strictEqual(d.els.impResult.textContent, 'Batch demo1: patients 1');
});

test('Import checks its inputs first and shows server errors without leaving the page', async () => {
  const { d, calls } = await boot(() => reply(401, { success: false, code: 'IMPORT_PASSWORD_REQUIRED', error: 'Wrong import password.' }));
  d.els.impAttest.checked = true;
  await d.els.impGo.fire('click'); assert.match(d.els.impMsg.textContent, /Choose a file/);
  fill(d); d.els.impBatch.value = ''; await d.els.impGo.fire('click'); assert.match(d.els.impMsg.textContent, /batch name/);
  fill(d); d.els.impPw.value = ''; await d.els.impGo.fire('click'); assert.match(d.els.impMsg.textContent, /import password/);
  assert.strictEqual(calls.length, 0);
  fill(d); await d.els.impGo.fire('click');
  assert.strictEqual(d.els.impMsg.textContent, 'Wrong import password.');
  fill(d, { file: file('bad.json', '{nope') }); await d.els.impGo.fire('click');
  assert.match(d.els.impMsg.textContent, /Not valid JSON/);
});

test('parseFhirText: Bundle, array, single resource, NDJSON, BOM, and readable errors', async () => {
  const { parse } = await boot(() => reply(200, {}));
  const P = { resourceType: 'Patient', id: 'a' };
  assert.strictEqual(parse(JSON.stringify({ resourceType: 'Bundle', entry: [{ resource: P }, { resource: P }] }), 'x.json').count, 2);
  assert.strictEqual(parse(JSON.stringify([P, P, P]), 'x.json').count, 3);
  assert.strictEqual(parse(JSON.stringify(P), 'x.json').count, 1);
  const nd = JSON.stringify(P) + '\n\n' + JSON.stringify({ ...P, id: 'b' }) + '\r\n';
  const r = parse(nd, 'x.ndjson'); assert.strictEqual(r.count, 2); assert.ok(Array.isArray(r.bundle));
  assert.strictEqual(parse(nd, 'x.json').count, 2, 'NDJSON content under a .json name still works');
  assert.strictEqual(parse('\uFEFF' + JSON.stringify([P]), 'x.json').count, 1);
  assert.throws(() => parse(JSON.stringify(P) + '\n{bad', 'x.ndjson'), /Line 2 is not valid JSON/);
  assert.throws(() => parse('{"a":1}', 'x.ndjson'), /Line 1 is not a FHIR resource/);
  assert.throws(() => parse('  ', 'x.json'), /empty/);
});

test('Import section keeps the data-use notice and uses no browser storage', () => {
  assert.match(index, /Only de-identified, ethically approved and legally permitted data/);
  assert.match(index, /id="impAttest"/);
  assert.doesNotMatch(withoutAiGate(index), /localStorage|sessionStorage|innerHTML/);
});
