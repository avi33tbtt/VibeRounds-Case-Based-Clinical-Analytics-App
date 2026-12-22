'use strict';
// Checks for row B4a (index.html shell). No browser and no new dependency: static checks, a vm run of the api() helper, and GET /.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const withoutAiGate = require('../scripts/page-without-ai-gate');
const vm = require('node:vm');
const S = require('../server');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const TABS = ['connect', 'import', 'explorer', 'workspace', 'output', 'compare', 'report', 'ranges', 'audit', 'architecture', 'capabilities', 'about'];
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(x => x.includes('async function api'));

test('every tab has a button and one section wrapped in BEGIN/END markers, in the same order', () => {
  const buttons = [...html.matchAll(/<button role="tab" data-tab="([a-z]+)"/g)].map(m => m[1]);
  // `patterns` is a sub-section inside the workspace tab, not a tab of its own
  const sub = html.slice(html.indexOf('<!-- BEGIN:workspace -->'), html.indexOf('<!-- END:workspace -->'));
  assert.ok(sub.includes('<!-- BEGIN:patterns -->') && sub.includes('<!-- END:patterns -->'), 'patterns sits inside workspace');
  const begins = [...html.matchAll(/<!-- BEGIN:([a-z]+) -->/g)].map(m => m[1]).filter(x => x !== 'patterns');
  const ends = [...html.matchAll(/<!-- END:([a-z]+) -->/g)].map(m => m[1]).filter(x => x !== 'patterns');
  assert.deepStrictEqual(buttons, TABS);
  assert.deepStrictEqual(begins, TABS);
  assert.deepStrictEqual(ends, TABS);
  for (const t of TABS) {
    const block = html.slice(html.indexOf(`<!-- BEGIN:${t} -->`), html.indexOf(`<!-- END:${t} -->`));
    assert.ok(block.includes(`id="tab-${t}"`), 'section for ' + t + ' sits inside its markers');
    assert.strictEqual((block.match(/<section /g) || []).length, 1);
  }
});

test('header has the db badge, user, mode selector V1 to V5 (V2 default), basket chip and a hidden LLM badge', () => {
  for (const id of ['dbBadge', 'userBadge', 'modeSelect', 'basketChip', 'llmBadge']) assert.ok(html.includes(`id="${id}"`), id);
  const hdr = html.split('id="modeSelect"')[1].split('</select>')[0], opts = [...hdr.matchAll(/<option value="(v\d)"( selected)?>/g)];
  assert.deepStrictEqual(opts.map(m => m[1]), ['v1', 'v2', 'v3', 'v4', 'v5']);
  assert.strictEqual(opts.find(m => m[2]).at(1), 'v2');
  assert.match(html, /id="llmBadge" class="chip llm hidden ai-ui"/, 'LLM badge starts hidden');
});

test('safe by construction: no browser storage, no external resources, prototype banner present, page is self-contained', () => {
  assert.doesNotMatch(withoutAiGate(html), /localStorage|sessionStorage|indexedDB/);
  // C1: the one allowed external reference is the project-site link (navigation, not a loaded resource)
  assert.doesNotMatch(html.replace(/<a id="siteChip"[^>]*>/, ''), /(src|href)="https?:/);
  assert.doesNotMatch(html, /innerHTML|document\.write|eval\(/);
  assert.match(html, /Not for clinical use/);
});

test('api(): sends JSON, returns data, reports the server error message, and sends only the sign-in 401 to /login', async () => {
  const calls = [];
  const queue = [];
  const sandbox = {
    document: { getElementById() { return {}; }, addEventListener() {} }, window: { addEventListener() {} }, history: {}, CustomEvent: class {},
    location: { assign: u => calls.push(['assign', u]), hash: '' },
    fetch: async (p, init) => { calls.push([p, init]); return queue.shift(); },
  };
  vm.createContext(sandbox);
  vm.runInContext(script + '\nthis.api = api;', sandbox);
  const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
  queue.push(reply(200, { success: true }));
  assert.deepStrictEqual(await sandbox.api('/api/x', { method: 'POST', body: { a: 1 } }), { success: true });
  assert.strictEqual(calls[0][1].credentials, 'same-origin');
  assert.strictEqual(calls[0][1].body, '{"a":1}');
  assert.strictEqual(calls[0][1].headers['content-type'], 'application/json');
  queue.push(reply(400, { error: 'Bad thing' }));
  await assert.rejects(() => sandbox.api('/api/x'), e => e.message === 'Bad thing' && e.status === 400);
  queue.push(reply(401, { code: 'AUTH_REQUIRED', error: 'Sign in required.' }));
  await assert.rejects(() => sandbox.api('/api/x'), /Not signed in/);
  assert.deepStrictEqual(calls.at(-1), ['assign', '/login']);
  calls.length = 0;
  queue.push(reply(401, { code: 'IMPORT_PASSWORD_REQUIRED', error: 'Wrong import password.' }));   // other 401s stay on the page
  await assert.rejects(() => sandbox.api('/api/init-schema', { method: 'POST', body: {} }), /Wrong import password/);
  queue.push(reply(401, { code: 'BAD_CREDENTIALS', error: 'Wrong email or password.' }));
  await assert.rejects(() => sandbox.api('/api/auth/login', { method: 'POST', body: {} }), /Wrong email/);
  assert.ok(!calls.some(c => c[0] === 'assign'));
});

test('GET / serves the shell', async () => {
  const boom = { query() { throw new Error('no db'); }, connect() { throw new Error('no db'); } };
  const app = S.createApp({ pool: boom, env: { AUTH_DISABLED: 'true' }, logger: { log() {}, warn() {}, error() {} }, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/`);
    assert.strictEqual(res.status, 200);
    assert.match(await res.text(), /BEGIN:explorer/);
  } finally { await new Promise(r => srv.close(r)); }
});
