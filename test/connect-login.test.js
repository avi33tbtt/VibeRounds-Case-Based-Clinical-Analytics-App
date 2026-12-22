'use strict';
// Checks for row B4b (Connect tab and sign-in page). No browser and no jsdom (not approved): a tiny fake DOM runs the real page scripts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const withoutAiGate = require('../scripts/page-without-ai-gate');
const vm = require('node:vm');
const S = require('../server');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const index = read('index.html'), login = read('login.html');
const scripts = html => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);

// Fake DOM: elements by id (created on demand), listeners, children, textContent.
function makeDom(ids) {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], listeners: {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, appendChild(c) { this.children.push(c); return c; },
    removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    async fire(t, ev) { for (const f of this.listeners[t] || []) await f(ev || { preventDefault() {} }); } });
  const els = {}; for (const id of ids) els[id] = mk();
  const body = mk(), tabBtn = mk();
  const doc = { getElementById: id => els[id], createElement: () => mk(), querySelector: sel => sel === '#connTable tbody' ? body : sel.includes('data-tab="connect"') ? tabBtn : null,
    querySelectorAll: () => [], dispatchEvent() {}, addEventListener(t, f) { (doc.l = doc.l || {})[t] = f; } };
  return { doc, els, body, tabBtn };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });

async function runConnect(responder) {
  const d = makeDom(['connInfo', 'connPw', 'connInit', 'connMsg', 'connRefresh', 'connBatches']);
  const calls = [];
  const sb = { document: d.doc, window: {}, history: {}, CustomEvent: class {}, location: { hash: '', assign: u => calls.push(['assign', u]) }, fetch: async (p, init) => { calls.push([p, init || {}]); return responder(p, init || {}); } };
  vm.createContext(sb);
  const connectScript = scripts(index).find(x => x.includes('loadConnect'));
  vm.runInContext(scripts(index).find(x => x.includes('async function api')) + '\nthis.api = api; this.$ = $;', sb);
  vm.runInContext(connectScript, sb);
  await d.doc.l.DOMContentLoaded();   // the Connect handler returns its load promise
  return { d, calls };
}
const ok = (p) => p === '/api/db-info' ? reply(200, { success: true, database: { name: 'casedb', user: 'app', tables: ['a', 'b'] }, readonly: { isolated: true, required: true } })
  : p === '/api/db-overview' ? reply(200, { success: true, overview: { Patients: 6, Conditions: 20 }, totalBatches: 1, totalBatchGroups: 1 })
  : p === '/api/init-schema' ? reply(200, { success: true, message: 'Database schema initialized successfully' }) : reply(200, { success: true });

test('Connect tab shows database info and the contents table', async () => {
  const { d } = await runConnect(ok);
  assert.match(d.els.connInfo.textContent, /casedb as app; 2 tables; read-only role isolated: yes \(required\)/);
  assert.strictEqual(d.body.children.length, 2);
  assert.strictEqual(d.body.children[0].children[0].textContent, 'Patients');
  assert.strictEqual(d.body.children[0].children[1].textContent, '6');
  assert.match(d.els.connBatches.textContent, /1 batch\(es\) in 1 group\(s\)/);
});

test('U11: status chip says Connected; an empty database hides the table and offers Import data', async () => {
  const ids = ['connInfo', 'connPw', 'connInit', 'connMsg', 'connRefresh', 'connBatches', 'connStatus', 'connTable', 'connEmpty', 'connImport'];
  for (const [n, tableHidden] of [[6, false], [0, true]]) {
    const d = makeDom(ids), off = {};
    for (const id of ['connTable', 'connEmpty']) d.els[id].classList = { toggle(c, on) { off[id] = on; } };
    const sb = { document: d.doc, fetch: async p => p === '/api/db-overview' ? reply(200, { success: true, overview: { Patients: n, CaseSets: 0 } }) : ok(p) };
    vm.createContext(sb);
    vm.runInContext(scripts(index).find(x => x.includes('async function api')) + '\nthis.api = api; this.$ = $;', Object.assign(sb, { window: {}, history: {}, location: { hash: '' }, CustomEvent: class {} }));
    vm.runInContext(scripts(index).find(x => x.includes('loadConnect')), sb);
    await d.doc.l.DOMContentLoaded();
    assert.strictEqual(d.els.connStatus.textContent, 'Connected');
    assert.strictEqual(off.connTable, tableHidden);
    assert.strictEqual(off.connEmpty, !tableHidden);
  }
});

test('Initialize schema: no password means no request; with one it sends the header, clears the field and reports', async () => {
  const { d, calls } = await runConnect(ok);
  const before = calls.length;
  await d.els.connInit.fire('click');
  assert.strictEqual(calls.length, before, 'nothing sent without a password');
  assert.match(d.els.connMsg.textContent, /Enter the import password/);
  d.els.connPw.value = 'secret-pw';
  await d.els.connInit.fire('click');
  const post = calls.find(c => c[0] === '/api/init-schema');
  assert.strictEqual(post[1].method, 'POST');
  assert.strictEqual(post[1].headers['x-import-password'], 'secret-pw');
  assert.strictEqual(d.els.connPw.value, '', 'password cleared');
  assert.match(d.els.connMsg.textContent, /initialized/);
});

test('Initialize schema failure shows the server message, and a wrong password does not bounce to /login', async () => {
  const { d, calls } = await runConnect((p, i) => p === '/api/init-schema' ? reply(401, { success: false, code: 'IMPORT_PASSWORD_REQUIRED', error: 'Wrong import password.' }) : ok(p, i));
  d.els.connPw.value = 'nope';
  await d.els.connInit.fire('click');
  assert.strictEqual(d.els.connMsg.textContent, 'Wrong import password.');
  assert.strictEqual(d.els.connPw.value, '');
  assert.ok(!calls.some(c => c[0] === 'assign'), 'no redirect on import-password 401');
});

async function runLogin(responder, loc = {}) {
  const d = makeDom(['loginForm', 'email', 'password', 'submitBtn', 'err']);
  const calls = [];
  const sb = { document: d.doc, location: { ...loc, assign: u => calls.push(['assign', u]) }, fetch: async (p, init) => { calls.push([p, init]); return responder(); } };
  vm.createContext(sb); vm.runInContext(scripts(login)[0], sb);
  d.els.email.value = 'a@b.org'; d.els.password.value = 'pw';
  await d.els.loginForm.fire('submit');
  return { d, calls };
}

test('login page: success goes to /, failure shows the message, clears the password and re-enables the button', async () => {
  let r = await runLogin(() => reply(200, { success: true, user: {} }));
  assert.strictEqual(r.calls[0][0], '/api/auth/login');
  assert.deepStrictEqual(JSON.parse(r.calls[0][1].body), { email: 'a@b.org', password: 'pw' });
  assert.deepStrictEqual(r.calls.at(-1), ['assign', '/']);
  r = await runLogin(() => reply(401, { success: false, error: 'Wrong email or password.' }));
  assert.strictEqual(r.d.els.err.textContent, 'Wrong email or password.');
  assert.strictEqual(r.d.els.password.value, '');
  assert.strictEqual(r.d.els.submitBtn.disabled, false);
  assert.ok(!r.calls.some(c => c[0] === 'assign'));
  r = await runLogin(() => { throw new Error('down'); });
  assert.match(r.d.els.err.textContent, /Could not reach the server/);
});

test('login page and Connect section are safe by construction', () => {
  // the one allowed external link is the 'project site' chip (a plain anchor, noopener, loads nothing); every other external src or href still fails
  const noChip = html => html.replace(/<a id="siteChip"[^>]*>/, '<a id="siteChip">');
  for (const f of [login, noChip(withoutAiGate(index))]) assert.doesNotMatch(f, /localStorage|sessionStorage|innerHTML|(src|href)="https?:/);
  assert.match(login, /type="password"/);
  assert.match(login, /autocomplete="current-password"/);
});

test('GET /login serves the sign-in page', async () => {
  const boom = { query() { throw new Error('no db'); }, connect() { throw new Error('no db'); } };
  const app = S.createApp({ pool: boom, env: { AUTH_DISABLED: 'true' }, logger: { log() {}, warn() {}, error() {} }, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/login`);
    assert.strictEqual(res.status, 200);
    assert.match(await res.text(), /id="loginForm"/);
  } finally { await new Promise(r => srv.close(r)); }
});

test('CP8b: after sign-in only ?next=/patterns goes to /patterns; everything else goes to /; handoff kept', async () => {
  const dest = async loc => (await runLogin(() => reply(200, { success: true }), loc)).calls.find(c => c[0] === 'assign')[1];
  assert.strictEqual(await dest({ search: '?next=/patterns' }), '/patterns');
  for (const search of ['?next=/', '?next=/patterns/x', '?next=/patterns?a=1', '?next=%2Fpatterns', '?next=//evil.example', '?next=https://evil.example/patterns', '?next=/Patterns', '?next=/patterns&x=1', '?x=1&next=/patterns', '?next=/patterns%00', '?next=', '']) {
    assert.strictEqual(await dest({ search }), '/', search);
  }
  assert.strictEqual(await dest({ search: '', hash: '#handoff=abc' }), '/#handoff=abc');
  assert.strictEqual(await dest({ search: '?next=/patterns', hash: '#handoff=abc' }), '/patterns', 'handoff only travels to /');
  assert.ok(!/localStorage|sessionStorage/.test(login));
});
