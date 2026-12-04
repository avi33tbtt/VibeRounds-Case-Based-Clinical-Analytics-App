'use strict';
// Checks for row IR8b: each step's notes are folded under its last section in the HTML export and the Report tab; run and JSON notes are unchanged.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const R = require('../template-runner');
const { assembleReport, toHtml, toJson } = require('../report.js');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const table = id => ({ id, title: id, kind: 'table', cols: ['Case'], rows: [['c1']] });
async function make() {
  const t = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'templates', 'diabetes.json'), 'utf8'));
  const readiness = t.steps.map(s => ({ id: s.analytic, offered: true, ok: true }));
  let n = 0;
  const run = async q => { const k = ++n; return { sections: [table('a'), table('b')], notes: k === 2 ? [] : [`note <${k}>`], evidence: [] }; };
  return R.runTemplateResult(t, { mode: 'v2', ctx: {}, readiness, cases: ['c1'], run });
}
const marked = r => r.sections.filter(s => s.stepNotes);

test('runner: only the last section of a step with notes is marked, and the mark points at that step\'s notes', async () => {
  const r = await make(), m = marked(r);
  assert.ok(m.length > 0); assert.ok(m.every(s => s.id.endsWith('-b'))); assert.ok(!m.some(s => s.id === 's2-b'));
  for (const s of m) { const [first, count] = s.stepNotes; assert.strictEqual(count, 1); assert.ok(r.notes[first].endsWith(`note <${s.id.slice(1).split('-')[0]}>`)); }
});

test('HTML: step notes sit in a closed block with a print copy and leave the end list; JSON notes are unchanged', async () => {
  const r = await make(), rep = assembleReport(r), h = toHtml(rep);
  assert.deepStrictEqual(JSON.parse(toJson(rep)).notes, r.notes);
  assert.strictEqual(h.split('<details class="sn">').length - 1, marked(r).length); assert.doesNotMatch(h, /<details class="sn" open/);
  const end = h.slice(h.indexOf('<h2>Notes</h2>'));
  assert.ok(end.includes('ran in V2') && !end.includes('note &lt;1&gt;'));
  assert.strictEqual(h.split('note &lt;1&gt;').length - 1, 2); assert.ok(!h.includes('note <1>'));   // screen block and print copy, escaped
});

test('HTML: a mark that does not fit the notes is ignored and the note stays in the end list', async () => {
  const r = await make();
  for (const bad of [[99, 1], [-1, 1], [0, 0], 'x']) {
    const h = toHtml(assembleReport({ ...r, notes: ['keep me'], sections: [{ ...table('t'), stepNotes: bad }] }));
    assert.doesNotMatch(h, /<details class="sn">/); assert.match(h, /<h2>Notes<\/h2><ul><li>keep me<\/li>/);
  }
});

test('Report tab: step notes are in a closed block under the section and not repeated in the end list', async () => {
  const mk = tag => ({ tag, value: '', textContent: '', className: '', children: [], listeners: {}, setAttribute() {},
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of ['repBuild', 'repPrint', 'repHtml', 'repJson', 'repMsg', 'repView', 'repViewSel']) els[id] = mk(id);
  const doc = { l: [], getElementById: id => els[id], createElement: mk, addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent() {} };
  const report = assembleReport({ provider: 'templates', runId: 'r1', mode: 'v2', scope: { cases: ['c1'], asOf: null }, evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
    notes: ['run note', 'step note'], sections: [{ ...table('t'), stepNotes: [1, 1] }] });
  const sb = { document: doc, window: { print() {} }, history: { replaceState() {} }, CustomEvent: class {}, URLSearchParams, Blob: class {}, URL: {},
    fetch: async () => ({ status: 200, ok: true, json: async () => ({ success: true, report }), text: async () => '' }) };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  vm.runInContext('S.result = { runId: "r1", sections: [] };', sb);
  doc.l = [];
  for (const code of scripts.filter(x => x.includes('repBuild'))) vm.runInContext(code, sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  await els.repBuild.fire('click'); await new Promise(r => setImmediate(r));
  const all = n => [n.textContent, ...n.children.flatMap(all)];
  const kids = els.repView.children, d = kids.find(c => c.tag === 'details');
  assert.ok(d && !d.open); assert.deepStrictEqual(all(d).filter(Boolean), ['Notes for this step (1)', 'step note']);
  const end = kids[kids.findIndex(c => c.textContent === 'Notes') + 1];
  assert.deepStrictEqual(all(end).filter(Boolean), ['run note']);
});
