'use strict';
// Checks for row IR2: the report names the data mode, V1 / V2 reports say dates and trends need V4, and the Report tab and the
// template panel offer "Run again in V4". report.js is pure; the page scripts run against a tiny fake DOM with stubbed calls.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { assembleReport, toHtml, MODE_NAMES } = require('../report.js');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const result = mode => ({ provider: 'template:generic', runId: 'run-1', mode, scope: { cases: ['batch:demo/p1'], asOf: '2026-01-31' },
  sections: [{ id: 't', title: 'T', kind: 'table', cols: ['A'], rows: [['x']] }], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });

test('report.js: every mode has a plain name; V1 and V2 carry the V4 note, other modes carry none', () => {
  assert.deepStrictEqual(Object.keys(MODE_NAMES), ['v1', 'v2', 'v3', 'v4', 'v5']);
  for (const m of ['v1', 'v2']) {
    const r = assembleReport(result(m));
    assert.strictEqual(r.modeName, MODE_NAMES[m]); assert.match(r.modeNote, /Dates and trends need V4/); assert.match(r.modeNote, /run the template again in V4/);
  }
  assert.match(assembleReport(result('v1')).modeNote, /text only/); assert.match(assembleReport(result('v2')).modeNote, /codes, no dates/);
  for (const m of ['v3', 'v4', 'v5']) { const r = assembleReport(result(m)); assert.strictEqual(r.modeNote, null); assert.strictEqual(r.modeName, MODE_NAMES[m]); }
});

test('report.js: the HTML export keeps the old header line, adds the data used and the note (escaped); V4 has no note', () => {
  const h2 = toHtml(assembleReport(result('v2')));
  assert.match(h2, /Mode V2; as of 2026-01-31; 1 case\(s\)/); assert.match(h2, /Data used: V2 Codes\./); assert.match(h2, /Dates and trends need V4/);
  const h4 = toHtml(assembleReport(result('v4')));
  assert.match(h4, /Data used: V4 Codes \+ time\./); assert.doesNotMatch(h4, /need V4/);
  const bad = assembleReport(result('v2')); bad.modeNote = '<script>x</script>'; assert.doesNotMatch(toHtml(bad), /<script>x/);
  const none = assembleReport(result('v2')); delete none.modeName; delete none.modeNote; assert.doesNotMatch(toHtml(none), /Data used/);
});

const mk = () => ({ value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
  appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }, async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
const texts = n => n.children.flatMap(c => [c.textContent, ...texts(c)]).filter(Boolean);
const find = (n, text) => { for (const c of n.children) { if (c.textContent === text) return c; const f = find(c, text); if (f) return f; } return null; };
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body, text: async () => JSON.stringify(body) });
const tick = () => new Promise(r => setImmediate(r));

async function boot(ids, marker, fetcher, state) {
  const els = {}; for (const id of ids) els[id] = mk();
  const doc = { l: [], getElementById: id => els[id], createElement: () => mk(), querySelector: () => mk(), addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  const shown = [], modes = [], calls = [];
  const sb = { document: doc, window: { print() {} }, history: { replaceState() {} }, URLSearchParams, location: { hash: '', assign() {} },
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    fetch: async (p, init) => { calls.push({ path: p, body: init && init.body ? JSON.parse(init.body) : undefined }); return fetcher(p, init); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  sb.showTab = n => shown.push(n);
  vm.runInContext(`S.result = ${JSON.stringify(state.result || null)}; S.basket = ${JSON.stringify(state.basket || [])}; S.context = ${JSON.stringify({ mode: state.mode })}; S.mode = ${JSON.stringify(state.mode)};`, sb);
  doc.l = []; doc.addEventListener('mode-changed', e => modes.push(e.detail));
  for (const code of scripts.filter(x => x.includes(marker))) vm.runInContext(code, sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  await tick(); await tick();
  return { els, calls, shown, modes, sb };
}

const REPORT = mode => ({ title: 'Generic case review', mode, modeName: MODE_NAMES[mode], modeNote: mode === 'v2' ? assembleReport(result('v2')).modeNote : null, asOf: '2026-01-31', cases: ['c1'], incomplete: false, summary: '',
  sections: [], skipped: [], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0 }, prototypeNote: 'Prototype.' });

test('Report tab: a V2 report shows the data used, the note and a Run again in V4 button that sets the mode and opens the workspace', async () => {
  const ids = ['repBuild', 'repPrint', 'repHtml', 'repJson', 'repMsg', 'repView'];
  const b = await boot(ids, 'repBuild', () => reply(200, { success: true, report: REPORT('v2') }), { result: result('v2'), mode: 'v2' });
  await b.els.repBuild.fire('click'); await tick();
  const all = texts(b.els.repView).join('\n');
  assert.match(all, /Mode V2; as of 2026-01-31/); assert.match(all, /Data used: V2 Codes\./); assert.match(all, /Dates and trends need V4/);
  const btn = find(b.els.repView, 'Run again in V4'); assert.ok(btn); assert.match(btn.className, /noprint/);
  const before = b.calls.length; await btn.fire('click');
  assert.strictEqual(vm.runInContext('S.mode', b.sb), 'v4'); assert.deepStrictEqual(b.modes, ['v4']); assert.deepStrictEqual(b.shown, ['workspace']);
  assert.match(b.els.repMsg.textContent, /Mode is now V4/); assert.strictEqual(b.calls.length, before);
});

test('Report tab: a V4 report has no note and no button', async () => {
  const ids = ['repBuild', 'repPrint', 'repHtml', 'repJson', 'repMsg', 'repView'];
  const b = await boot(ids, 'repBuild', () => reply(200, { success: true, report: REPORT('v4') }), { result: result('v4'), mode: 'v4' });
  await b.els.repBuild.fire('click'); await tick();
  assert.match(texts(b.els.repView).join('\n'), /Data used: V4 Codes \+ time\./); assert.strictEqual(find(b.els.repView, 'Run again in V4'), null);
});

const TEMPLATES = [{ key: 'generic', title: 'Generic case review', status: 'starter' }];
const tpFetch = p => p === '/api/templates' ? reply(200, { success: true, templates: TEMPLATES, errors: [] }) : p === '/api/templates/run' ? reply(200, { success: true, result: result('v2') }) : reply(404, { error: 'no' });
const TPIDS = ['tpSuggest', 'tpSelect', 'tpRun', 'tpRunV4', 'tpMsg', 'tpList', 'tpEdit', 'tpEditor'];
const KEY = 'batch:demo_1/p-one';

test('template panel: after a V2 run the button appears; clicking it switches to V4 and runs again with mode v4', async () => {
  const b = await boot(TPIDS, 'tpSuggest', tpFetch, { basket: [KEY], mode: 'v2' });
  assert.ok(index.includes('id="tpRunV4"')); b.els.tpSelect.value = 'generic';
  await b.els.tpRun.fire('click'); await tick();
  assert.strictEqual(b.els.tpRunV4.hidden, false); assert.match(b.els.tpMsg.textContent, /in V2\. .*Dates and trends need V4\./);
  await b.els.tpRunV4.fire('click'); await tick();
  const runs = b.calls.filter(c => c.path === '/api/templates/run'); assert.strictEqual(runs.length, 2);
  assert.strictEqual(runs[0].body.mode, 'v2'); assert.strictEqual(runs[1].body.mode, 'v4'); assert.deepStrictEqual(b.modes, ['v4']);
  assert.strictEqual(b.els.tpRunV4.hidden, true); assert.doesNotMatch(b.els.tpMsg.textContent, /need V4/);
});

test('template panel: a run in V4 never shows the button', async () => {
  const b = await boot(TPIDS, 'tpSuggest', tpFetch, { basket: [KEY], mode: 'v4' });
  b.els.tpSelect.value = 'generic'; await b.els.tpRun.fire('click'); await tick();
  assert.strictEqual(b.els.tpRunV4.hidden, true);
});
