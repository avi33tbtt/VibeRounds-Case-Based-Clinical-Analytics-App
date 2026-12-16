'use strict';
// S34.20c3: llm-case-load-browser.js and the page's script tags. No browser, no database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../llm-case-load-browser'), P = require('../llm-payload-browser'), E = require('../explorer');
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });

test('parseKey accepts batch and group keys and nothing else', () => {
  assert.deepStrictEqual(L.parseKey('batch:demo_1/p-1.a'), { kind: 'batch', name: 'demo_1', id: 'p-1.a', key: 'batch:demo_1/p-1.a' });
  assert.strictEqual(L.parseKey('group:demo/p1').kind, 'group');
  for (const k of ['', 'p1', 'batch:Demo/p1', 'batch:d/', 'batch:d/p 1', 'batch:d/p1/x', 'x:d/p1', "batch:d/p1'; DROP", 'batch:' + 'a'.repeat(31) + '/p1', 'batch:d/' + 'a'.repeat(65), 5, null, undefined, {}]) assert.strictEqual(L.parseKey(k), null, String(k));
});

test('loadCase asks the read-only Explorer route with the right query and gives back the record without the success flag', async () => {
  const calls = []; const rec = { success: true, patient: { id: 'p1', ageYears: 60, gender: 'female' }, conditions: [{ code: '1' }] };
  const r = await L.loadCase('batch:demo_1/p1', { fetchImpl: async (u, o) => { calls.push([u, o]); return reply(200, rec); } });
  assert.strictEqual(calls[0][0], '/api/explorer/patient?batchId=demo_1&id=p1'); assert.strictEqual(calls[0][1].method, 'GET'); assert.strictEqual(calls[0][1].credentials, 'same-origin');
  assert.ok(!('success' in r)); assert.strictEqual(r.conditions[0].code, '1');
  await L.loadCase('group:demo/p9', { fetchImpl: async u => { calls.push([u]); return reply(200, rec); } }); assert.strictEqual(calls[1][0], '/api/explorer/patient?batchGroup=demo&id=p9');
});

test('failures are fixed, safe messages with a code; nothing is fetched for a bad key', async () => {
  let n = 0; const f = (s, b) => async () => { n++; return reply(s, b); };
  const code = async (k, fi) => (await L.loadCase(k, { fetchImpl: fi }).catch(e => e)).code;
  assert.strictEqual(await code('nope', f(200, {})), 'BAD_KEY'); assert.strictEqual(n, 0);
  assert.strictEqual(await code('batch:d/p1', f(404, { success: false, error: 'secret detail' })), 'NOT_FOUND');
  assert.strictEqual(await code('group:d/p1', f(409, { success: false, code: 'AMBIGUOUS_BATCH' })), 'AMBIGUOUS');
  assert.strictEqual(await code('batch:d/p1', f(500, { success: false })), 'UNAVAILABLE'); assert.strictEqual(await code('batch:d/p1', f(200, { success: false })), 'UNAVAILABLE'); assert.strictEqual(await code('batch:d/p1', f(200, null)), 'UNAVAILABLE');
  assert.strictEqual(await code('batch:d/p1', async () => { throw new Error('net down: secret'); }), 'UNAVAILABLE');
  const e = await L.loadCase('batch:d/p1', { fetchImpl: async () => { throw new Error('net down: secret'); } }).catch(x => x); assert.ok(!/secret/.test(e.message)); assert.ok(e instanceof L.CaseLoadError);
});

test('the route record (with its success flag) builds the same payload and hash as the same record without it', async () => {
  const d = { patient_id: 'p1', conditions: [], medications: [], labs: [], procedures: [], encounters: [], allergies: [], immunizations: [] };
  const shaped = E.shapeDetail(d, { scope: 'batch:demo', id: 'p1', batch: 'demo', gender: 'female', age: 61, labRanges: null });
  const loaded = await L.loadCase('batch:demo/p1', { fetchImpl: async () => reply(200, { success: true, ...shaped }) });
  const a = P.buildPayload({ feature: 'case-summary', mode: 'v2', caseRecord: shaped }), b = P.buildPayload({ feature: 'case-summary', mode: 'v2', caseRecord: loaded });
  assert.strictEqual(a.payloadHash, b.payloadHash); assert.deepStrictEqual(a.payload, b.payload);
});

test('static: no storage, no inner markup, no other network call', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'llm-case-load-browser.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|document\.cookie|innerHTML|XMLHttpRequest|require\(/);
  assert.strictEqual((src.match(/\/api\//g) || []).length, 1);
});

test('index.html loads the five browser modules in order, after llm-browser.js and before the page code that will use them', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const order = ['/llm-browser.js', '/llm-payload-browser.js', '/result-check-browser.js', '/llm-prepare-browser.js', '/llm-evidence-browser.js', '/llm-case-load-browser.js'].map(s => html.indexOf(`src="${s}"`));
  assert.ok(order.every(i => i > 0), 'all tags present'); assert.deepStrictEqual([...order].sort((a, b) => a - b), order, 'in order');
  assert.ok(order[5] < html.indexOf("id=\"insight-prompt\""), 'before insight-prompt'); assert.ok(html.includes('src="/insight-prompt.js"'));
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  for (const f of ['llm-payload-browser.js', 'result-check-browser.js', 'llm-prepare-browser.js', 'llm-evidence-browser.js', 'llm-case-load-browser.js']) assert.ok(srv.includes(`'${f}'`), f + ' is served');
});
