'use strict';
// Checks for row IR6d: the optional source-record appendix in the HTML and JSON export. report.js is pure; the page script runs on a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const R = require('../report');

const result = (over = {}) => ({ provider: 'case-analytics', runId: 'r', mode: 'v4', scope: { cases: ['p1'], asOf: null }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
  sections: [{ id: 't', title: 'T', kind: 'table', cols: ['Case'], rows: [['p1']], drill: [[{ resource: 'Observation', id: 'o1' }]] }], ...over });
const app = (over = {}) => ({ cols: ['Case', 'Record type', 'Record id', 'Date'], rows: [['p1', 'Observation', '<o1>', '2024-01-01']], notes: ['n1'], ...over });

test('off by default; when sent it is in HTML (escaped, with the warning) and JSON', () => {
  const plain = R.assembleReport(result());
  assert.strictEqual(plain.appendix, undefined); assert.ok(!R.toHtml(plain).includes('Appendix'));
  const r = R.assembleReport(result(), { appendix: app() }), html = R.toHtml(r);
  assert.match(html, /Appendix: source records/); assert.match(html, /case-level source records/); assert.ok(html.includes('&lt;o1&gt;') && !html.includes('<o1>'));
  assert.deepStrictEqual(JSON.parse(R.toJson(r)).appendix.rows, app().rows);
});

test('a bad appendix is refused: another case, a date outside V4, V1 codes, unknown column, too many rows', () => {
  const no = (a, over) => assert.throws(() => R.assembleReport(result(over), { appendix: a }), TypeError);
  no(app({ rows: [['p9', 'Observation', 'o1', null]] })); no(app(), { mode: 'v2' }); no(app({ cols: ['Case', 'Code'], rows: [['p1', 'x']] }), { mode: 'v1' });
  no(app({ cols: ['Case', 'Name'], rows: [['p1', 'x']] })); no(app({ rows: Array(1001).fill(app().rows[0]) })); no(null);
});

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
async function boot(drillOk = true) {
  const mk = () => ({ value: '', textContent: '', className: '', checked: false, disabled: false, children: [], listeners: {}, setAttribute() {}, appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
    get firstChild() { return this.children[0] || null; }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, click() {}, async fire(t) { for (const f of this.listeners[t] || []) await f({}); } });
  const els = {}, heard = [], calls = [], blobs = [];
  const doc = { getElementById: id => (els[id] = els[id] || mk()), createElement: mk, addEventListener(t, f) { heard.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of heard) if (t === ev.type) f(ev); } };
  const res = (status, body) => ({ status, ok: status < 400, json: async () => body, text: async () => 'file' });
  const sb = { document: doc, window: {}, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t) { this.type = t; } }, Blob: class { constructor() { blobs.push(1); } }, URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    fetch: async (url, init) => { const body = JSON.parse(init.body); calls.push({ url, body });
      if (url === '/api/case-drill') return drillOk ? res(200, { success: true, result: { cols: ['Case', 'Record type', 'Record id'], rows: [['CASE-1', 'Observation', 'o1']], notes: ['d'] } }) : res(403, { error: 'No permission.' });
      return res(200, { success: true, report: { title: 'x', mode: 'v4', cases: ['p1'], sections: [], skipped: [], notes: [], egress: { sent: false }, prototypeNote: 'p' } }); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $; this.S = S;', sb);
  heard.length = 0;
  vm.runInContext(scripts.find(x => x.includes('repBuild')), sb);
  for (const [t, f] of heard.slice()) if (t === 'DOMContentLoaded') await f();
  sb.S.basket = ['batch:x/p1']; sb.S.result = result();
  await doc.getElementById('repBuild').fire('click'); await new Promise(r => setImmediate(r)); calls.length = 0;
  const dl = async () => { await els.repJson.fire('click'); await new Promise(r => setImmediate(r)); };
  return { sb, els, calls, blobs, dl, doc };
}

test('page: unticked downloads read no records; ticked reads them and sends the appendix with case ids; a new result unticks', async () => {
  const b = await boot(); await b.dl();
  assert.deepStrictEqual(b.calls.map(c => c.url), ['/api/report']); assert.strictEqual(b.calls[0].body.appendix, undefined);
  b.calls.length = 0; b.doc.getElementById('repSrc').checked = true; await b.dl();
  assert.deepStrictEqual(b.calls.map(c => c.url), ['/api/case-drill', '/api/report']);
  assert.deepStrictEqual(b.calls[1].body.appendix, { cols: ['Case', 'Record type', 'Record id'], rows: [['p1', 'Observation', 'o1']], notes: ['d'] });
  b.doc.dispatchEvent({ type: 'result-ready' }); assert.strictEqual(b.els.repSrc.checked, false);
});

test('page: if the records cannot be read, or the basket changed, nothing is downloaded', async () => {
  const a = await boot(false); a.doc.getElementById('repSrc').checked = true; await a.dl();
  assert.strictEqual(a.blobs.length, 0); assert.match(a.els.repMsg.textContent, /No permission/);
  const b = await boot(); b.doc.getElementById('repSrc').checked = true; b.sb.S.basket = []; await b.dl();
  assert.strictEqual(b.calls.length, 0); assert.strictEqual(b.blobs.length, 0);
});
