'use strict';
// Checks for row IR6c: rows, points and events with references open the source-record panel; stale replies are dropped. Page scripts on a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const part = (a, b) => index.slice(index.indexOf(a), index.indexOf(b));

function boot() {
  const mk = tag => {
    const cls = new Set(), e = { tag, value: '', textContent: '', className: '', hidden: false, children: [], attrs: {}, listeners: {},
      setAttribute(k, x) { this.attrs[k] = x; }, appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
      get firstChild() { return this.children[0] || null; }, addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
      fire(t, ev = {}) { return Promise.all((this.listeners[t] || []).map(f => f({ preventDefault() {}, ...ev }))); },
      classList: { toggle(c, on) { if (on) cls.add(c); else cls.delete(c); }, add(c) { cls.add(c); }, remove(...c) { c.forEach(x => cls.delete(x)); }, contains: c => cls.has(c) } };
    return e;
  };
  const els = {}, heard = [];
  const doc = { getElementById: id => (els[id] = els[id] || mk('div')), createElement: mk, createElementNS: (ns, t) => mk(t), querySelector: () => mk('div'), querySelectorAll: () => [],
    addEventListener(t, f) { heard.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of heard) if (t === ev.type) f(ev); } };
  const calls = [], replies = [], opened = [];
  const sb = { document: doc, window: { addEventListener() {} }, history: { replaceState() {} }, location: { hash: '', assign() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    fetch: (url, init) => new Promise(done => { calls.push({ url, body: init.body && JSON.parse(init.body) }); replies.push(r => done({ ok: true, status: 200, json: async () => ({ success: true, result: r }) })); }) };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $; this.S = S; this.api = api; this.setBadge = setBadge; this.setBasket = setBasket;', sb);
  heard.length = 0;
  vm.runInContext(scripts.find(x => x.includes('window.showOutput =')), sb);
  vm.runInContext(scripts.find(x => x.includes('/api/case-drill')), sb);
  for (const [t, f] of heard.slice()) if (t === 'DOMContentLoaded') f();
  sb.window.openExplorerRecord = k => opened.push(k);
  sb.S.basket = ['batch:x/p1', 'batch:x/p2'];
  return { sb, els, calls, replies, opened };
}
const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
const ref = id => ({ resource: 'Observation', id });
const result = (over = {}) => ({ provider: 'case-analytics', runId: 'r', mode: 'v4', scope: { cases: ['p1', 'p2'], asOf: '2024-07-01' }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0 },
  sections: [{ id: 't', title: 'T', kind: 'table', cols: ['Case'], rows: [['p1'], ['p2']], drill: [[ref('o1')], []] },
    { id: 's', title: 'S', kind: 'series', chart: 'line', series: [{ name: 'p1', points: [{ x: '2024-01-01', y: 1, ref: [ref('o2')] }] }] },
    { id: 'l', title: 'L', kind: 'timeline', lanes: [{ name: 'a', events: [{ date: '2024-01-01', label: 'x', ref: ref('o3') }] }] }], ...over });
const openers = x => walk(x.els.outSections).filter(n => n.attrs.tabindex === '0' && n.listeners.click);
const reply = { cols: ['Case', 'Record type', 'Record id'], rows: [['CASE-2', 'Observation', '<b>o1</b>']], notes: ['n1'] };
const tick = () => new Promise(r => setImmediate(r));


// D08: the source panel answers four questions, has a breadcrumb, Previous / Next, the original record, Explorer and copy. Boot code is the one of drill-panel.test.js.
const EXPL = { rule: 'latest value on or before the as-of date', used: 2, excluded: [{ count: 1, reason: 'dated after the as-of date' }], searched: { types: ['Observation'], codes: ['4548-4'], from: '2020-01-01', to: '2024-07-01' } };
const withExplain = () => { const r = result(); r.sections[0].explain = EXPL; return r; };
const two = { cols: ['Case', 'Record type', 'Record id', 'Code', 'System', 'Value', 'Unit', 'Date'], rows: [['CASE-1', 'Observation', 'o1', '4548-4', 'LOINC', '9.1', '%', '2024-03-01'], ['CASE-2', 'Observation', 'o2', '4548-4', 'LOINC', '7', '%', '2024-04-01']],
  info: [{ display: 'HbA1c', batch: 'demo', source: 'labs.csv', importedAt: '2026-12-01T10:00:00.000Z' }, { display: 'HbA1c', batch: 'demo', source: 'not recorded', importedAt: 'not recorded' }], infoLabels: { display: 'Code name' }, notes: [] };
const dd = x => walk(x.els.drQ).filter(n => n.tag === 'dt' || n.tag === 'dd').map(n => n.textContent);
const click = (x, id) => x.els[id].fire('click');

test('D08 static: the new panel parts exist, use text only and keep the old ids', () => {
  const p = part('<!-- PANEL:drill -->', '<!-- /PANEL:drill -->');
  for (const id of ['drCrumb', 'drDetail', 'drPrev', 'drNext', 'drPos', 'drQ', 'drOrigBtn', 'drOrig', 'drExp', 'drCopy', 'drHead', 'drBody', 'drNotes', 'drMsg']) assert.ok(p.includes(`id="${id}"`), id);
  assert.doesNotMatch(p, /innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|eval\(|document\.write/);
});
test('D08: the four questions, the breadcrumb and the position are filled from the reply and the section explain', async () => {
  const x = boot(); x.sb.window.showOutput(withExplain()); openers(x)[0].fire('click'); x.replies[0](two); await tick(); await tick();
  const t = dd(x); for (const q of ['Which record?', 'Where from?', 'How was it derived?', 'Can I check the original?']) assert.ok(t.includes(q), q);
  assert.ok(t.includes('CASE-1, Observation/o1') && t.includes('Code name: HbA1c') && t.includes('Value: 9.1') && t.includes('Source: labs.csv'));
  assert.ok(t.includes('Rule: latest value on or before the as-of date') && t.includes('Records used: 2.') && t.some(s => /dated after the as-of date/.test(s)) && t.some(s => /codes 4548-4/.test(s)));
  assert.strictEqual(x.els.drCrumb.textContent, 'Result V4 > T > T, row 1 > Observation/o1'); assert.strictEqual(x.els.drPos.textContent, 'Record 1 of 2'); assert.strictEqual(x.els.drPrev.disabled, true);
});
test('D08: Next and Previous move through the records; an older import says "not recorded"', async () => {
  const x = boot(); x.sb.window.showOutput(withExplain()); openers(x)[0].fire('click'); x.replies[0](two); await tick(); await tick();
  await click(x, 'drNext'); assert.strictEqual(x.els.drPos.textContent, 'Record 2 of 2'); assert.strictEqual(x.els.drNext.disabled, true); assert.ok(dd(x).includes('Source: not recorded'));
  await click(x, 'drPrev'); assert.strictEqual(x.els.drPos.textContent, 'Record 1 of 2');
  const tr2 = x.els.drBody.children[1], cell = tr2.children[tr2.children.length - 1]; await cell.children[cell.children.length - 1].fire('click');   // the Details button is the last child of the last cell assert.strictEqual(x.els.drPos.textContent, 'Record 2 of 2');
});
test('D08: the original record is asked for one reference at a time and shown as text; a stale reply is dropped', async () => {
  const x = boot(); x.sb.window.showOutput(result()); openers(x)[0].fire('click'); x.replies[0](two); await tick(); await tick();
  click(x, 'drOrigBtn'); assert.deepStrictEqual(x.calls[1].body, { cases: ['batch:x/p1', 'batch:x/p2'], mode: 'v4', record: true, refs: [ref('o1')], context: { asOf: '2024-07-01' } });
  await click(x, 'drNext'); x.replies[1]({ fields: [{ label: 'Value', value: '9.1' }], notes: ['n'] }); await tick(); await tick();
  assert.strictEqual(walk(x.els.drOrig).some(n => n.textContent === 'Value: 9.1'), false, 'the answer for the first record is not shown under the second');
  click(x, 'drOrigBtn'); x.replies[2]({ fields: [{ label: 'Value', value: '7' }], notes: [] }); await tick(); await tick();
  assert.ok(walk(x.els.drOrig).some(n => n.textContent === 'Value: 7'));
});
test('D08: Open in Explorer and Copy source reference; an item without a record shows what was searched', async () => {
  const x = boot(); x.sb.window.showOutput(withExplain()); openers(x)[0].fire('click'); x.replies[0](two); await tick(); await tick();
  await click(x, 'drCopy'); assert.match(x.els.drMsg.textContent, /Observation\/o1/);
  await click(x, 'drExp'); assert.deepStrictEqual(x.opened, ['batch:x/p1']); assert.strictEqual(x.els.drPanel.hidden, true);
  const y = boot(); y.sb.window.showOutput(withExplain()); openers(y)[1].fire('click');
  assert.match(y.els.drMsg.textContent, /^No source record linked/); assert.strictEqual(y.calls.length, 0); assert.strictEqual(y.els.drNav.hidden, true);
  assert.ok(dd(y).some(s => /Searched: record types Observation; codes 4548-4/.test(s)));
});

// D09a: one result of every section kind; every drawn value of a run result opens the panel (with a reason when it has no record); only an unknown kind says "not drawn yet"
test('D09a: text, table, chart and timeline values all open; an unknown section kind is a note, not a value', async () => {
  const x = boot(), r = result(); r.sections.unshift({ id: 'x', title: 'Note', kind: 'text', text: 'Explained here.' }); r.sections.push({ id: 'g', title: 'G', kind: 'graph' });
  x.sb.window.showOutput(r);
  assert.deepStrictEqual(openers(x).map(n => n.tag), ['pre', 'tr', 'tr', 'circle', 'circle']);
  openers(x)[0].fire('click'); assert.match(x.els.drMsg.textContent, /^No source record linked\. This is a text section/); assert.strictEqual(x.calls.length, 0);
  assert.ok(walk(x.els.outSections).some(n => /not drawn yet/.test(n.textContent)));
  assert.ok(openers(x).every(n => n.attrs['aria-label'] && n.attrs.tabindex === '0'));
});

// D09b: the Compare drawer's timelines open the same panel, each with the mode of the comparison; drawing without a context opens nothing
test('D09b: drawSection with a result context makes events openable and sends the basket, mode and references; without one nothing opens', async () => {
  const x = boot(), sec = { id: 't', title: 'CASE-1: dated records', kind: 'timeline', lanes: [{ name: 'a', events: [{ date: '2024-01-01', label: 'x', ref: [ref('o9')] }, { date: '2024-02-01', label: 'y (not in the other case)' }] }] };
  const host = x.sb.document.createElement('div'), none = x.sb.document.createElement('div');
  assert.strictEqual(x.sb.window.drawSection(sec, host, { result: { mode: 'v2', scope: { cases: ['p1', 'p2'], asOf: '2024-07-01' } } }), true); x.sb.window.drawSection(sec, none);
  const ops = walk(host).filter(n => n.attrs.tabindex === '0' && n.listeners.click); assert.strictEqual(ops.length, 2); assert.strictEqual(walk(none).filter(n => n.attrs.tabindex === '0').length, 0);
  ops[0].fire('click'); assert.deepStrictEqual(x.calls[0].body, { cases: ['batch:x/p1', 'batch:x/p2'], mode: 'v2', refs: [ref('o9')], context: { asOf: '2024-07-01' } });
  ops[1].fire('click'); assert.match(x.els.drMsg.textContent, /^No source record linked/); assert.strictEqual(x.calls.length, 1);
  assert.strictEqual(x.sb.window.drawSection({ kind: 'table' }, host), false);
});

// D09c / D09d: other views make their rows openable with window.makeOpenable({ result, section }); the Compare tab and the case-set view use it
test('D09c/D09d: makeOpenable needs a context; a row with references opens the panel with the view\'s mode and section; a row without says so', () => {
  const x = boot(), mkTr = () => x.sb.document.createElement('tr'), ctx = { result: { mode: 'v4', scope: { cases: ['p1', 'p2'], asOf: '2024-07-01' } }, section: { title: 'Problems', explain: EXPL } };
  const a = mkTr(), b = mkTr(), c = mkTr();
  assert.strictEqual(x.sb.window.makeOpenable(a, [ref('o1')], 'Problems, row 1', 'n/a'), false); assert.ok(!a.attrs.tabindex);
  assert.strictEqual(x.sb.window.makeOpenable(b, [ref('o1')], 'Problems, row 1', 'n/a', ctx), true); x.sb.window.makeOpenable(c, undefined, 'Problems, row 2', 'This row carries no record reference.', ctx);
  assert.strictEqual(b.attrs.class, 'outopen'); assert.strictEqual(c.attrs.class, 'outopen outnosrc');
  b.fire('click'); assert.deepStrictEqual(x.calls[0].body, { cases: ['batch:x/p1', 'batch:x/p2'], mode: 'v4', refs: [ref('o1')], context: { asOf: '2024-07-01' } });
  c.fire('click'); assert.match(x.els.drMsg.textContent, /^No source record linked\. This row carries no record reference/); assert.ok(dd(x).some(s => /Rule: latest value/.test(s))); assert.strictEqual(x.calls.length, 1);
});
test('D09c/D09d static: the Compare tab and the case-set view call makeOpenable and keep text-only drawing', () => {
  for (const [a, b] of [['// Compare two cases (row H2b2)', '    const drop = m => { v.token++; v.busy = false; v.shown = false;'], ['  const viewCtx = ', "    $('csBuild').addEventListener('click', build)"]]) { const q = part(a, b); assert.match(q, /makeOpenable/); assert.doesNotMatch(q, /innerHTML|insertAdjacentHTML|localStorage|sessionStorage/); }
});
