'use strict';
// Checks for row F2b: LLM panel (DISC-1 disclaimer, attestation gate, header badge). The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const ref = fs.readFileSync(path.join(__dirname, '..', 'docs', 'PLAN_REFERENCE.md'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmToggle', 'llmPanel', 'llmState', 'llmDisc', 'llmVer', 'llmAttest', 'llmAccept', 'llmNext', 'llmBadge'];
const ST = (o = {}) => ({ success: true, caseDataEnabled: true, disclaimerVersion: 'DISC-1', consented: false, configured: true, ...o });

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, checked: false, attrs: {}, listeners: {},
    classList: { s: new Set(['hidden']), toggle(c, on) { on ? this.s.add(c) : this.s.delete(c); }, contains(c) { return this.s.has(c); } },
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  els.llmPanel.hidden = true; els.llmDisc.hidden = true; els.llmNext.hidden = true;
  const doc = { l: [], getElementById: id => els[id], addEventListener(t, f) { doc.l.push([t, f]); } };
  return { doc, els };
}
const AIConsent = require('../ai-consent-browser');
async function boot(responder, { preConsent = false } = {}) {
  const d = makeDom(), calls = [];
  const sb = { AIConsent, document: d.doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class {},
    fetch: async (p, init = {}) => { const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ path: p, method: init.method || 'GET', body }); return responder(p, body); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $; this.setLlmBadge = setLlmBadge;\nthis.aiConsent = AIConsent.create({ post: (p, b) => api(p, { method: \'POST\', body: b }) });\nthis.api = api;', sb);
  if (preConsent) { await vm.runInContext('aiConsent.accept()', sb); calls.length = 0; }
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('llmToggle') && x.includes('DOMContentLoaded'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r));
  return { d, calls, tick, sb };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });

test('static: the panel sits inside the workspace section and markers; no innerHTML or storage; the old disabled button is gone', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS.filter(x => x !== 'llmBadge')) assert.ok(block.includes(`id="${id}"`), id);
  const panel = block.slice(block.indexOf('id="llmPanel"'));
  assert.ok(block.indexOf('</section>') > block.indexOf('id="llmPanel"'), 'panel is before the section closes');
  assert.doesNotMatch(panel, /innerHTML|localStorage|sessionStorage|eval\(/);
  assert.doesNotMatch(index, /LLM \(later\)/);
});

test('static: the disclaimer on the page carries the DISC-1 text from the plan', () => {
  const sec = ref.slice(ref.indexOf('### 9.1'), ref.indexOf('### 9.2'));
  const strip = t => t.replace(/<[^>]*>/g, '').replace(/\*\*/g, '').replace(/[\s]+/g, ' ');
  const page = strip(index.slice(index.indexOf('id="llmDisc"'), index.indexOf('class="llmtick"')));
  const plan = strip(sec);
  for (const line of ['Data leaves this app when you use the AI features in this section.', 'Use only de-identified data that is ethically approved and legally permitted for this use.',
    'AI output can be wrong, incomplete or invented. It is not medical advice, not a diagnosis and not a treatment recommendation.', 'This is a prototype for synthetic data and has not been clinically reviewed.']) {
    assert.ok(plan.includes(line), 'plan has: ' + line); assert.ok(page.includes(line), 'page has: ' + line);
  }
  assert.ok(page.includes("The app's own de-identification options reduce what is sent"));
  const tick = strip(index.slice(index.indexOf('class="llmtick"'), index.indexOf('</label>', index.indexOf('class="llmtick"'))));
  assert.ok(tick.includes('I confirm the loaded data is de-identified and its use here is ethically approved and legally permitted, I understand that case data will be sent to an external AI service, and I accept this for this session.'));
});

test('S34.25a2: turning the AI master switch off forgets the consent, closes the panel and turns the badge off; nothing is requested', async () => {
  const b = await boot(() => reply(200, { success: true }), { preConsent: true });
  await b.d.els.llmToggle.fire('click'); await b.tick(); assert.strictEqual(b.d.els.llmBadge.classList.contains('hidden'), false);
  for (const [t, f] of b.d.doc.l.slice()) if (t === 'ai-gate-changed') await f({ detail: { enabled: false } });
  assert.strictEqual(b.d.els.llmPanel.hidden, true); assert.strictEqual(b.d.els.llmBadge.classList.contains('hidden'), true);
  assert.strictEqual(vm.runInContext('aiConsent.status().consented', b.sb), false); assert.strictEqual(b.calls.length, 0);
});

test('not consented: disclaimer shown, Accept stays off until the box is ticked, badge off, nothing posted', async () => {
  const b = await boot(() => reply(200, { success: true }));
  await b.d.els.llmToggle.fire('click'); await b.tick();
  assert.strictEqual(b.d.els.llmDisc.hidden, false); assert.strictEqual(b.d.els.llmVer.textContent, 'DISC-1');
  assert.strictEqual(b.d.els.llmAccept.disabled, true);
  b.d.els.llmAttest.checked = true; await b.d.els.llmAttest.fire('change'); assert.strictEqual(b.d.els.llmAccept.disabled, false);
  b.d.els.llmAttest.checked = false; await b.d.els.llmAttest.fire('change'); assert.strictEqual(b.d.els.llmAccept.disabled, true);
  assert.strictEqual(b.d.els.llmBadge.classList.contains('hidden'), true);
  assert.strictEqual(b.calls.length, 0, 'nothing is requested: the consent step is in the page');
});

test('accept: records one consent audit row; then the badge is on, the disclaimer is hidden, the box is cleared', async () => {
  const b = await boot(() => reply(200, { success: true }));
  await b.d.els.llmToggle.fire('click'); await b.tick();
  b.d.els.llmAttest.checked = true; await b.d.els.llmAttest.fire('change');
  await b.d.els.llmAccept.fire('click'); await b.tick();
  const post = b.calls.find(c => c.method === 'POST');
  assert.deepStrictEqual(post.body, { event: 'consent', disclaimerVersion: 'DISC-1' }); assert.strictEqual(post.path, '/api/ai/audit'); assert.strictEqual(b.calls.length, 1);
  assert.strictEqual(b.d.els.llmBadge.classList.contains('hidden'), false); assert.strictEqual(b.d.els.llmDisc.hidden, true);
  assert.strictEqual(b.d.els.llmAttest.checked, false); assert.strictEqual(b.d.els.llmNext.hidden, false);
});

test('accept without the tick sends nothing', async () => {
  const b = await boot(() => reply(200, { success: true }));
  await b.d.els.llmToggle.fire('click'); await b.tick();
  await b.d.els.llmAccept.fire('click'); await b.tick();
  assert.ok(!b.calls.some(c => c.method === 'POST'));
  assert.match(b.d.els.llmState.textContent, /Tick the confirmation box/);
});

test('already consented in this page: badge on at load, no disclaimer; a failed audit keeps the badge off, the panel closed to the AI boxes and shows the error', async () => {
  const a = await boot(() => reply(200, { success: true }), { preConsent: true });
  await a.tick(); assert.strictEqual(a.d.els.llmBadge.classList.contains('hidden'), false); assert.strictEqual(a.d.els.llmDisc.hidden, true);
  const b = await boot(() => reply(503, { success: false, code: 'AUDIT_FAILED', error: 'The consent could not be saved.' }));
  await b.d.els.llmToggle.fire('click'); await b.tick();
  b.d.els.llmAttest.checked = true; await b.d.els.llmAttest.fire('change'); await b.d.els.llmAccept.fire('click'); await b.tick();
  assert.strictEqual(b.d.els.llmBadge.classList.contains('hidden'), true); assert.match(b.d.els.llmState.textContent, /could not be saved/);
});
