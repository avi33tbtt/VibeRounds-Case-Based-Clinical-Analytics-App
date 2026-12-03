'use strict';
// Checks for row E5b2: Report tab. The page script runs against a tiny fake DOM; the server call is a stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['repBuild', 'repPrint', 'repHtml', 'repJson', 'repMsg', 'repView'];
const REPORT = { title: 'Generic case review', mode: 'v4', asOf: '2026-01-31', cases: ['batch:demo/p1'], incomplete: true, summary: 'Line one.\nLine two <b>',
  sections: [{ id: 's1', title: 'Snapshot', kind: 'table', cols: ['A', 'B'], rows: [['x', null], ['<i>', 2]] }, { id: 's2', title: 'Trend', kind: 'series' }, { id: 's3', title: 'Note', kind: 'text', text: 'hi' }],
  skipped: [{ Step: 2, Analytic: 'lab-trends', Required: 'yes', Outcome: 'skipped', Reason: 'No dates.' }], notes: ['n1'], egress: { sent: false, categories: [], bytes: 0 }, prototypeNote: 'Prototype note.' };
const RESULT = { runId: 'run/1', sections: [] };

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, click() { downloads.push(this); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const downloads = [], els = {}; for (const id of IDS) els[id] = mk();
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  return { doc, els, downloads };
}
async function boot(responder, state = { result: RESULT }) {
  const d = makeDom(), calls = [], printed = [], blobs = [];
  const sb = { document: d.doc, window: { print() { printed.push(1); } }, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams, location: { hash: '', assign() {} },
    Blob: class { constructor(parts, o) { blobs.push({ text: parts.join(''), type: o.type }); } }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    fetch: async (p, init) => { const body = JSON.parse(init.body); calls.push({ path: p, method: init.method, body }); return responder(body); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  vm.runInContext(`S.result = ${JSON.stringify(state.result === undefined ? null : state.result)};`, sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('repBuild'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  const tick = () => new Promise(r => setImmediate(r));
  const texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
  return { d, calls, printed, blobs, tick, texts };
}
const reply = (status, body, text) => ({ status, ok: status < 400, json: async () => body, text: async () => text !== undefined ? text : JSON.stringify(body) });
const ok = body => body.format === 'report' ? reply(200, { success: true, report: REPORT }) : reply(200, {}, body.format === 'html' ? '<html>r</html>' : '{"r":1}');

test('static: the tab sits in its markers; text is set with textContent, no innerHTML or storage; print hides the chrome', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:report -->'), index.indexOf('<!-- END:report -->'));
  for (const id of IDS) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|localStorage|sessionStorage|eval\(/); assert.match(block, /@media print/);
});

test('start state: only Build is on; no Output result gives a message and no request', async () => {
  const b = await boot(ok, { result: null });
  assert.deepStrictEqual(['repPrint', 'repHtml', 'repJson'].map(i => b.d.els[i].disabled), [true, true, true]); assert.strictEqual(b.d.els.repBuild.disabled, false);
  await b.d.els.repBuild.fire('click'); assert.match(b.d.els.repMsg.textContent, /no result in Output/); assert.match(b.d.els.repMsg.className, /chip bad/); assert.strictEqual(b.calls.length, 0);
});

test('build posts the Output result and shows title, warnings, tables, other kinds, skipped steps, notes and data use', async () => {
  const b = await boot(ok); await b.d.els.repBuild.fire('click'); await b.tick();
  assert.deepStrictEqual(b.calls, [{ path: '/api/report', method: 'POST', body: { result: RESULT, format: 'report' } }]);
  const all = b.texts(b.d.els.repView).join('\n');
  assert.match(all, /Generic case review/); assert.match(all, /Mode V4; as of 2026-01-31; 1 case\(s\): batch:demo\/p1\./); assert.match(all, /Prototype note\./); assert.match(all, /Incomplete: at least one required step did not run\./);
  assert.match(all, /Line one\./); assert.match(all, /Line two <b>/);
  assert.match(all, /<i>/); assert.match(all, /This series section is drawn in the Output tab/); assert.match(all, /Step 2 \(lab-trends\), required: skipped\. No dates\./);
  assert.match(all, /n1/); assert.match(all, /No data left this server/);
  assert.deepStrictEqual(['repPrint', 'repHtml', 'repJson'].map(i => b.d.els[i].disabled), [false, false, false]);
});

test('a null cell shows as empty, and a long table stops at 500 rows with a note', async () => {
  const rows = Array.from({ length: 503 }, (_, i) => [i, null]);
  const b = await boot(() => reply(200, { success: true, report: { ...REPORT, sections: [{ id: 's', title: 'Big', kind: 'table', cols: ['N', 'M'], rows }] } }));
  await b.d.els.repBuild.fire('click'); await b.tick();
  const table = b.d.els.repView.children.find(c => c.children.length > 100);
  assert.strictEqual(table.children.length, 501); assert.strictEqual(table.children[1].children[1].textContent, '');
  assert.match(b.texts(b.d.els.repView).join('\n'), /3 more row\(s\) are in the JSON download\./);
});

test('a server refusal is shown and nothing is built', async () => {
  const b = await boot(() => reply(400, { success: false, error: 'result is not valid: mode must be one of v1' }));
  await b.d.els.repBuild.fire('click'); await b.tick();
  assert.match(b.d.els.repMsg.textContent, /result is not valid/); assert.match(b.d.els.repMsg.className, /chip bad/); assert.strictEqual(b.d.els.repPrint.disabled, true); assert.strictEqual(b.d.els.repView.children.length, 0);
});

test('Print calls the browser print; downloads post the same result and save the server text with a safe name', async () => {
  const b = await boot(ok); await b.d.els.repBuild.fire('click'); await b.tick();
  await b.d.els.repPrint.fire('click'); assert.strictEqual(b.printed.length, 1);
  await b.d.els.repHtml.fire('click'); await b.tick(); await b.d.els.repJson.fire('click'); await b.tick();
  assert.deepStrictEqual(b.calls.slice(1).map(c => c.body), [{ result: RESULT, format: 'html' }, { result: RESULT, format: 'json' }]);
  assert.deepStrictEqual(b.blobs, [{ text: '<html>r</html>', type: 'text/html' }, { text: '{"r":1}', type: 'application/json' }]);
  assert.deepStrictEqual(b.d.downloads.map(a => a.attrs.download === undefined ? a.download : a.attrs.download), ['case-report-run_1.html', 'case-report-run_1.json']);
});

test('a new result in Output clears the old report and turns the buttons off', async () => {
  const b = await boot(ok); await b.d.els.repBuild.fire('click'); await b.tick();
  b.d.doc.dispatchEvent({ type: 'result-ready', detail: { runId: 'r2' } });
  assert.strictEqual(b.d.els.repView.children.length, 0); assert.deepStrictEqual(['repPrint', 'repHtml', 'repJson'].map(i => b.d.els[i].disabled), [true, true, true]); assert.match(b.d.els.repMsg.textContent, /Build the report again/);
});

test('a reply that arrives after a new result is dropped', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const b = await boot(async body => { await gate; return ok(body); });
  const pending = b.d.els.repBuild.fire('click'); b.d.doc.dispatchEvent({ type: 'result-ready', detail: { runId: 'r2' } }); release(); await pending; await b.tick();
  assert.strictEqual(b.d.els.repView.children.length, 0); assert.strictEqual(b.d.els.repPrint.disabled, true);
});
