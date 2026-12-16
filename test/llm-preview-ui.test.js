'use strict';
// Checks for row F2c5: LLM panel part 2 (Preview what will be sent). The page script runs against a tiny fake DOM; the server is a stub. Nothing is sent to a model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['llmPrev', 'llmCase', 'llmFeat', 'llmMode', 'llmNarr', 'llmShift', 'llmPreviewBtn', 'llmPrevMsg', 'llmPrevOut'];
const PAYLOAD = { alias: 'CASE-1', mode: 'v2', age: 61, records: { conditions: [{ code: '44054006' }] } };
const PREVIEW = { success: true, previewId: 'a'.repeat(32), feature: 'case-summary', mode: 'v2', alias: 'CASE-1', payload: PAYLOAD, bytes: 90, payloadHash: 'h'.repeat(64), categories: ['age', 'conditions'], counts: { conditions: 1 }, notes: ['One note.'], cases: 1 };

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, checked: false, children: [], listeners: {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  els.llmMode.value = 'v2'; els.llmFeat.value = 'case-summary';
  const events = [], doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { events.push(ev); for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  return { doc, els, events };
}
async function boot(responder, basket = []) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    fetch: async () => { throw new Error('the page must not call fetch for a preview'); },
    // S34.25b1: the preview is built in the page by window.llmCaseApp.preview (no server route); the stub records the call and turns a stub reply into a result or a thrown error.
    window: { llmCaseApp: { preview: async a => { const body = { case: a.caseKey, feature: a.feature, mode: a.mode, narratives: a.narratives, dateShift: a.dateShift }; calls.push({ via: 'llmCaseApp.preview', body }); const r = await responder(body, calls.length); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; } } } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)};`, sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('llmPreviewBtn') && x.includes('DOMContentLoaded'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r));
  const texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  const setBasket = async list => { vm.runInContext(`S.basket = ${JSON.stringify(list)};`, sb); d.doc.dispatchEvent({ type: 'basket-changed' }); await tick(); };
  const state = () => vm.runInContext('S.llmPreview', sb);
  return { d, calls, tick, texts, setBasket, state };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const KEY = 'batch:demo/pat-77';

test('static: the preview block sits inside the LLM panel in the workspace; text only; no innerHTML or storage; no send control or send route', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.ok(block.indexOf('id="llmPanel"') < block.indexOf('id="llmPrev"') && block.indexOf('id="llmPrev"') < block.indexOf('</section>'));
  const js = scripts.find(x => x.includes('llmPreviewBtn') && x.includes('DOMContentLoaded'));
  assert.doesNotMatch(js, /innerHTML|localStorage|sessionStorage|eval\(/); assert.doesNotMatch(js, /\/api\/llm\//);
  assert.doesNotMatch(block, /id="llmSend"/);
  assert.match(scripts.find(x => x.includes("'llmToggle'") || x.includes('llmToggle')), /\$\('llmPrev'\)/, 'consent shows the block');
});

test('empty basket: Preview is off and says why; nothing is requested', async () => {
  const b = await boot(() => reply(200, PREVIEW));
  assert.strictEqual(b.d.els.llmPreviewBtn.disabled, true); assert.match(b.d.els.llmPrevMsg.textContent, /Add a case to the basket/);
  await b.d.els.llmPreviewBtn.fire('click'); assert.strictEqual(b.calls.length, 0);
});

test('Preview posts the chosen case, feature, mode and the two ticks (false by default), then shows the exact JSON, size, hash, categories and notes', async () => {
  const b = await boot(() => reply(200, PREVIEW), [KEY, 'batch:demo/p2']);
  assert.strictEqual(b.d.els.llmCase.children.length, 2); assert.strictEqual(b.d.els.llmCase.value, KEY); assert.strictEqual(b.d.els.llmPreviewBtn.disabled, false);
  await b.d.els.llmPreviewBtn.fire('click'); await b.tick();
  assert.deepStrictEqual(b.calls, [{ via: 'llmCaseApp.preview', body: { case: KEY, feature: 'case-summary', mode: 'v2', narratives: false, dateShift: false } }]);
  const all = b.texts(b.d.els.llmPrevOut).join('\n');
  assert.ok(all.includes(JSON.stringify(PAYLOAD, null, 2)), 'exact payload'); assert.match(all, /Preview only, nothing has been sent/); assert.ok(all.includes('90 bytes') && all.includes('h'.repeat(64)));
  assert.ok(all.includes('age, conditions') && all.includes('One note.') && /Send it with the Case summary button below/.test(all));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b.state())), { previewId: PREVIEW.previewId, case: KEY, feature: 'case-summary', mode: 'v2', payloadHash: 'h'.repeat(64) });
  assert.ok(b.d.events.some(e => e.type === 'llm-preview-ready' && e.detail.previewId === PREVIEW.previewId));
});

test('mode gates the ticks: narratives only in V1, date shift only in V4; a tick is unticked when its mode goes away and the body carries it', async () => {
  const b = await boot(() => reply(200, PREVIEW), [KEY]), E = b.d.els;
  assert.strictEqual(E.llmNarr.disabled, true); assert.strictEqual(E.llmShift.disabled, true);
  E.llmMode.value = 'v1'; await E.llmMode.fire('change'); assert.strictEqual(E.llmNarr.disabled, false); assert.strictEqual(E.llmShift.disabled, true);
  E.llmNarr.checked = true; await E.llmPreviewBtn.fire('click'); await b.tick(); assert.deepStrictEqual([b.calls[0].body.mode, b.calls[0].body.narratives, b.calls[0].body.dateShift], ['v1', true, false]);
  E.llmMode.value = 'v4'; await E.llmMode.fire('change'); assert.strictEqual(E.llmNarr.checked, false); assert.strictEqual(E.llmNarr.disabled, true); assert.strictEqual(E.llmShift.disabled, false);
  E.llmShift.checked = true; E.llmFeat.value = 'case-ask'; await E.llmPreviewBtn.fire('click'); await b.tick();
  assert.deepStrictEqual(b.calls[1].body, { case: KEY, feature: 'case-ask', mode: 'v4', narratives: false, dateShift: true });
  E.llmMode.value = 'v2'; await E.llmMode.fire('change'); assert.strictEqual(E.llmShift.checked, false);
});

test('changing any setting or the basket clears the shown preview and the held preview id; the case choice survives while it is still in the basket', async () => {
  const b = await boot(() => reply(200, PREVIEW), [KEY, 'batch:demo/p2']);
  b.d.els.llmCase.value = 'batch:demo/p2'; await b.d.els.llmPreviewBtn.fire('click'); await b.tick(); assert.ok(b.state());
  b.d.els.llmFeat.value = 'case-ask'; await b.d.els.llmFeat.fire('change');
  assert.strictEqual(b.d.els.llmPrevOut.children.length, 0); assert.strictEqual(b.state(), null); assert.match(b.d.els.llmPrevMsg.textContent, /preview again/);
  await b.d.els.llmPreviewBtn.fire('click'); await b.tick(); assert.ok(b.state());
  await b.setBasket(['batch:demo/p2', 'batch:demo/p3']); assert.strictEqual(b.d.els.llmCase.value, 'batch:demo/p2'); assert.strictEqual(b.state(), null); assert.strictEqual(b.d.els.llmPrevOut.children.length, 0);
  await b.setBasket(['batch:demo/p9']); assert.strictEqual(b.d.els.llmCase.value, 'batch:demo/p9');
  await b.setBasket([]); assert.strictEqual(b.d.els.llmPreviewBtn.disabled, true); assert.strictEqual(b.d.els.llmCase.children.length, 0);
});

test('a late reply for an earlier request is dropped', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const b = await boot(async (body, n) => { if (n === 1) { await gate; return reply(200, { ...PREVIEW, previewId: 'b'.repeat(32) }); } return reply(200, PREVIEW); }, [KEY]);
  const first = b.d.els.llmPreviewBtn.fire('click'); await b.tick();
  b.d.els.llmFeat.value = 'case-ask'; await b.d.els.llmFeat.fire('change');   // settings changed while it was in flight
  release(); await first; await b.tick();
  assert.strictEqual(b.state(), null); assert.strictEqual(b.d.els.llmPrevOut.children.length, 0);
});

test('errors: no consent, AI switch off, a missing case or a failed build shows the message, no preview is shown or held', async () => {
  for (const [status, code, error] of [[403, 'LLM_NO_CONSENT', 'Accept the AI data disclaimer in this session first.'], [403, 'AI_OFF', 'The AI switch is off in this browser.'], [404, 'CASE_NOT_FOUND', 'That case was not found.'], [500, 'PREVIEW_FAILED', 'The preview could not be built, so nothing was prepared.']]) {
    const b = await boot(() => reply(status, { success: false, code, error }), [KEY]);
    await b.d.els.llmPreviewBtn.fire('click'); await b.tick();
    assert.strictEqual(b.d.els.llmPrevMsg.textContent, error); assert.match(b.d.els.llmPrevMsg.className, /bad/); assert.strictEqual(b.d.els.llmPrevOut.children.length, 0); assert.strictEqual(b.state(), null);
  }
});

// ---- row I6b2b: mobile and accessibility, disclaimer, preview, ask and summary ----
test('I6b2b static: visible labels name the controls, status lines can take focus, long outputs are not live regions', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  const tag = id => block.match(new RegExp(`id="${id}"[^>]*>`))[0];
  for (const id of ['llmCase', 'llmFeat', 'llmMode', 'llmAskQ']) assert.doesNotMatch(tag(id), /aria-label/, id);
  for (const id of ['llmState', 'llmPrevMsg', 'llmAskMsg', 'llmSumMsg']) { assert.match(tag(id), /role="status"/, id); assert.match(tag(id), /tabindex="-1"/, id); }
  for (const id of ['llmPrevOut', 'llmAskOut', 'llmSumOut']) assert.doesNotMatch(tag(id), /aria-live/, id);
  for (const id of ['llmNarr', 'llmShift']) assert.match(block, new RegExp(`<label class="llmtick"><input id="${id}"`), id);
});

test('I6b2b: the exact payload can be reached and named by keyboard users', async () => {
  const b = await boot(() => reply(200, PREVIEW), [KEY]);
  const make = b.d.doc.createElement;
  b.d.doc.createElement = tag => { const e = make(tag); e.tag = tag; e.attrs = {}; e.setAttribute = (k, v) => { e.attrs[k] = v; }; return e; };
  await b.d.els.llmPreviewBtn.fire('click'); await b.tick();
  const pre = b.d.els.llmPrevOut.children.find(c => c.tag === 'pre');
  assert.strictEqual(pre.attrs.tabindex, '0'); assert.strictEqual(pre.attrs.role, 'region'); assert.match(pre.attrs['aria-label'], /payload/);
});

