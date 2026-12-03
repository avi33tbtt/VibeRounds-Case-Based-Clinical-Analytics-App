'use strict';
// Checks for row H3c: the case-set report box in the Report tab. The page script runs against a tiny fake DOM; the server is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['csId', 'csBuild', 'csPrint', 'csHtml', 'csJson', 'csMsg', 'csView'];
const CAT = { success: true, analytics: [{ id: 'problem-list', title: 'Problems', modes: ['v1', 'v2', 'v4'] }, { id: 'case-pathway', title: 'Pathway', modes: ['v4'] }] };
const MULTI = { mode: 'v2', cases: [], shared: { sections: [], notes: [] }, differences: [] };
const CMP = { mode: 'v2', a: 'CASE-1', b: 'CASE-2', tables: [], notes: [], differences: [] };
const REPORT = { kind: 'case-set', title: 'Case set report (2 cases)', mode: 'v2', prototypeNote: 'Prototype note.', aliasNote: 'Labels only.', differences: [{ mode: 'v4', ready: ['CASE-1'], notReady: ['CASE-2'] }],
  cases: [{ alias: 'CASE-1', key: 'batch:demo/p1', fit: 'data fits this mode', ready: true, sections: [{ id: 'p', title: 'Problems', kind: 'table', cols: ['Case', 'Code'], rows: [['CASE-1', '<b>c1</b>'], ['CASE-1', null]] }, { id: 's', title: 'Trend', kind: 'series' }], notes: ['CASE-1: note'] },
    { alias: 'CASE-2', key: 'batch:demo/p2', fit: 'data does not fit this mode', ready: false, sections: [], notes: [] }],
  shared: { sections: [{ id: 'n', title: 'Shared note', kind: 'text', text: 'Line <i>one</i>\nLine two' }], notes: ['A shared note'] },
  comparison: { given: true, a: 'CASE-1', b: 'CASE-2', note: '', differences: [], tables: [{ id: 'p', title: 'Problems', cols: ['Code'], same: 3, onlyA: [['c1']], onlyB: [['<u>x</u>']], changed: [{ key: ['c9'], cells: [{ col: 'Records', a: 1, b: 2 }] }] }], notes: ['Compare note'] }, notes: [] };
const NOCMP = { ...REPORT, comparison: { given: false, a: undefined, note: 'No comparison was made: it is made for exactly two cases.', differences: [], tables: [], notes: [] } };
const reply = (status, body, text) => ({ status, ok: status < 400, json: async () => body, text: async () => (text !== undefined ? text : JSON.stringify(body)) });

async function boot(handler, basket = ['batch:demo/p1', 'batch:demo/p2'], mode = 'v2') {
  const downloads = [], blobs = [], printed = [], calls = [];
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, click() { downloads.push(this); }, async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk(); els.csBuild.disabled = true; els.csMsg.textContent = 'Add at least two cases to the basket.';   // as in the page's HTML
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const sb = { document: doc, window: { print() { printed.push(1); } }, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams,
    Blob: class { constructor(parts, o) { blobs.push({ text: parts.join(''), type: o.type }); } }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    fetch: async (p, init = {}) => { const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ path: p, body }); return handler(p, body); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  vm.runInContext(`S.basket = ${JSON.stringify(basket)}; S.mode = ${JSON.stringify(mode)}; S.context = { asOf: '2026-01-01' };`, sb);
  doc.l = []; vm.runInContext(scripts.find(x => x.includes('csBuild')), sb);
  const tick = () => new Promise(r => setImmediate(r)), texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') f();
  await tick(); await tick();
  return { els, calls, sb, tick, downloads, blobs, printed, out: () => texts(els.csView).join('\n'),
    click: async () => { els.csBuild.fire('click'); for (let i = 0; i < 6; i++) await tick(); },
    event: async (type, basketNow) => { if (basketNow) vm.runInContext(`S.basket = ${JSON.stringify(basketNow)};`, sb); doc.dispatchEvent({ type }); await tick(); await tick(); } };
}
const ok = (rep = REPORT) => (p, body) => /catalog/.test(p) ? reply(200, CAT) : /compare-cases/.test(p) ? reply(200, { success: true, result: CMP }) : /\/multi$/.test(p) ? reply(200, { success: true, result: MULTI })
  : body.format === 'report' ? reply(200, { success: true, report: rep }) : reply(200, {}, body.format === 'html' ? '<html>r</html>' : '{"r":1}');

test('static: the box sits in the Report markers, text only, no storage, print hides the chrome', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:report -->'), index.indexOf('<!-- END:report -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|eval\(|document\.write/);
});

test('start: with two cases the analytic list holds only analytics that offer the header mode and Build is on; with one case it is off', async () => {
  const b = await boot(ok());
  assert.deepStrictEqual(b.els.csId.children.map(o => o.value), ['problem-list']); assert.strictEqual(b.els.csBuild.disabled, false);
  assert.deepStrictEqual([b.els.csPrint.disabled, b.els.csHtml.disabled, b.els.csJson.disabled], [true, true, true]);
  const one = await boot(ok(), ['batch:demo/p1']); assert.strictEqual(one.els.csBuild.disabled, true); assert.match(one.els.csMsg.textContent, /at least two cases/); assert.strictEqual(one.calls.length, 0);
});

test('two cases: multi, then compare-cases, then the report route; the report is shown as text', async () => {
  const b = await boot(ok()); await b.click();
  assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/case-analytics/catalog', '/api/case-analytics/multi', '/api/case-analytics/compare-cases', '/api/report/case-set']);
  const body = { id: 'problem-list', cases: ['batch:demo/p1', 'batch:demo/p2'], mode: 'v2', context: { asOf: '2026-01-01' } };
  assert.deepStrictEqual(b.calls[1].body, body); assert.deepStrictEqual(b.calls[2].body, body);
  assert.deepStrictEqual(b.calls[3].body, { multi: MULTI, compare: CMP, format: 'report' });
  const o = b.out();
  for (const t of ['Case set report (2 cases)', 'Prototype note.', 'Labels only.', 'data does not fit this mode', '<b>c1</b>', 'Line <i>one</i>', 'A shared note', 'Compare note', '<u>x</u>', 'CASE-1: note']) assert.ok(o.includes(t), t);
  assert.match(o, /In V4 data fits CASE-1; it does not fit CASE-2/); assert.match(o, /Problems: 3 the same, 1 only in CASE-1, 1 only in CASE-2, 1 changed/); assert.match(o, /No section for this case/); assert.match(o, /Trend|series section is in the JSON/);
  assert.match(b.els.csMsg.textContent, /built/); assert.strictEqual(b.els.csPrint.disabled, false);
});

test('three cases: no comparison is asked for and none is sent', async () => {
  const b = await boot(ok(NOCMP), ['batch:demo/p1', 'batch:demo/p2', 'batch:demo/p3']); await b.click();
  assert.deepStrictEqual(b.calls.map(c => c.path), ['/api/case-analytics/catalog', '/api/case-analytics/multi', '/api/report/case-set']);
  assert.deepStrictEqual(b.calls[2].body, { multi: MULTI, format: 'report' }); assert.match(b.out(), /No comparison was made/);
});

test('a failed comparison leaves the comparison out, says why, and the report is still built', async () => {
  const h = ok(NOCMP), b = await boot((p, body) => /compare-cases/.test(p) ? reply(422, { success: false, error: 'Tables cannot be lined up.', code: 'NOT_COMPARABLE' }) : h(p, body)); await b.click();
  assert.deepStrictEqual(b.calls[b.calls.length - 1].body, { multi: MULTI, format: 'report' });
  assert.match(b.out(), /The comparison was left out: Tables cannot be lined up\./); assert.strictEqual(b.els.csPrint.disabled, false);
});

test('a failed run or report shows the message, builds nothing and keeps Build on', async () => {
  const h = ok(), a = await boot((p, body) => /\/multi$/.test(p) ? reply(409, { success: false, error: 'Data does not fit.' }) : h(p, body)); await a.click();
  assert.strictEqual(a.els.csMsg.textContent, 'Data does not fit.'); assert.strictEqual(a.out(), ''); assert.ok(!a.calls.some(c => /report/.test(c.path))); assert.strictEqual(a.els.csBuild.disabled, false);
  const r = await boot((p, body) => /report\/case-set/.test(p) ? reply(400, { success: false, error: 'Not a case set.' }) : h(p, body)); await r.click();
  assert.strictEqual(r.els.csMsg.textContent, 'Not a case set.'); assert.strictEqual(r.els.csPrint.disabled, true);
});

test('no context: a message and no request; a basket change while building drops the late reply', async () => {
  const b = await boot(ok()); vm.runInContext('S.context = null;', b.sb); const n = b.calls.length; await b.click();
  assert.match(b.els.csMsg.textContent, /context form/); assert.strictEqual(b.calls.length, n);
  let release; const h = ok(), slow = await boot((p, body) => (/\/multi$/.test(p) ? new Promise(r => { release = () => r(reply(200, { success: true, result: MULTI })); }) : h(p, body)));
  slow.els.csBuild.fire('click'); await slow.tick(); await slow.event('basket-changed', ['batch:demo/p2', 'batch:demo/p3']); release(); await slow.tick(); await slow.tick(); await slow.tick();
  assert.strictEqual(slow.out(), ''); assert.ok(!slow.calls.some(c => /report\/case-set/.test(c.path))); assert.match(slow.els.csMsg.textContent, /Choose an analytic/);
});

test('downloads post the same two bodies with the format; Print prints; the file is the server text', async () => {
  const b = await boot(ok()); await b.click();
  b.els.csHtml.fire('click'); await b.tick(); await b.tick(); b.els.csJson.fire('click'); await b.tick(); await b.tick(); b.els.csPrint.fire('click'); await b.tick();
  const last = b.calls.slice(-2); assert.deepStrictEqual(last.map(c => c.body.format), ['html', 'json']); assert.deepStrictEqual(last[0].body.multi, MULTI); assert.deepStrictEqual(last[0].body.compare, CMP);
  assert.deepStrictEqual(b.blobs.map(x => [x.text, x.type]), [['<html>r</html>', 'text/html'], ['{"r":1}', 'application/json']]);
  assert.ok(b.downloads.some(d => d.download === 'case-set-report.html') && b.downloads.some(d => d.download === 'case-set-report.json')); assert.strictEqual(b.printed.length, 1);
});

test('a mode change refilters the analytics and clears the report; a basket change clears it too', async () => {
  const b = await boot(ok()); await b.click(); assert.ok(b.out().length);
  vm.runInContext("S.mode = 'v4';", b.sb); await b.event('mode-changed');
  assert.deepStrictEqual(b.els.csId.children.map(o => o.value), ['problem-list', 'case-pathway']); assert.strictEqual(b.out(), ''); assert.strictEqual(b.els.csPrint.disabled, true);
  await b.click(); assert.ok(b.out().length); await b.event('basket-changed', ['batch:demo/p1']); assert.strictEqual(b.out(), ''); assert.strictEqual(b.els.csBuild.disabled, true);
});
