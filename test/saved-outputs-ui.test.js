'use strict';
// TASKS.md F4: the Saved outputs card on the Output tab. The page script runs against a tiny fake DOM; the server is an in-memory stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const row = (id, name, extra) => Object.assign({ id, name, mode: 'v2', caseCount: 2, sectionCount: 3, hasInsights: false, bytes: 2048, updatedAt: '2026-01-02T10:00:00Z' }, extra);

function node(tag) {
  const n = { tag, value: '', textContent: '', className: '', disabled: false, hidden: false, children: [], listeners: {}, dataset: {}, attrs: {}, focused: 0, type: '',
    classList: { toggle(c, on) { n.className = n.className.split(' ').filter(x => x && x !== c).concat(on ? [c] : []).join(' '); }, contains: c => n.className.split(' ').includes(c) },
    appendChild(c) { n.children.push(c); return c; }, removeChild(c) { n.children.splice(n.children.indexOf(c), 1); }, get firstChild() { return n.children[0] || null; },
    setAttribute(k, v) { n.attrs[k] = v; }, addEventListener(t, f) { (n.listeners[t] = n.listeners[t] || []).push(f); }, focus() { n.focused++; }, select() {},
    all: t => n.children.flatMap(c => [c, ...c.all(t)]).filter(x => !t || x.tag === t),
    querySelectorAll: t => n.all(t), querySelector(sel) { const m = /li\[data-id="(.+?)"\] input/.exec(sel); return m ? (n.children.find(l => l.dataset.id === m[1]) || node()).all('input')[0] || null : null; },
    async fire(t, ev) { for (const f of n.listeners[t] || []) await f(ev || { preventDefault() {} }); } };
  return n;
}
async function boot({ rows = [], result = null, handler } = {}) {
  const els = {}; for (const id of ['savOutCard', 'savOutCount', 'savOutName', 'savOutSave', 'savOutUpdate', 'savOutMsg', 'savOutEmpty', 'savOutList']) els[id] = node(id === 'savOutName' ? 'input' : 'x');
  els.savOutUpdate.className = 'hidden';
  const doc = { l: [], getElementById: id => els[id], createElement: node, querySelector: () => null, addEventListener(t, f) { doc.l.push([t, f]); }, dispatchEvent(ev) { for (const [t, f] of doc.l) if (t === ev.type) f(ev); } };
  let list = rows.slice(); const calls = [], opened = [];
  const sb = { document: doc, location: { assign() {} }, history: { replaceState() {} }, CustomEvent: class {}, setTimeout, window: {
    outputFileObject: () => ({ version: 1, result: { runId: 'r1' } }), openOutputFile: (o, src) => { opened.push([o, src]); return { ok: true, errors: [] }; } },
  fetch: async (p, init = {}) => { const body = init.body ? JSON.parse(init.body) : undefined, method = init.method || 'GET'; calls.push({ path: p, method, body });
    const h = handler && handler(p, method, body); if (h) return h;
    if (method === 'GET' && p === '/api/saved-outputs') return reply(200, { success: true, outputs: list });
    if (method === 'GET') return reply(200, { success: true, output: { version: 1, result: { runId: 'r2' } } });
    if (method === 'POST') { list = [row(9, body.name)].concat(list); return reply(200, { success: true, saved: row(9, body.name) }); }
    if (method === 'DELETE') { list = list.filter(o => '/api/saved-outputs/' + o.id !== p); return reply(200, { success: true }); }
    return reply(200, { success: true, saved: row(1, 'x') }); } };
  vm.createContext(sb); vm.runInContext(scripts.find(x => x.includes('async function api')), sb);
  if (result) vm.runInContext(`S.result = ${JSON.stringify(result)};`, sb);
  doc.l = []; vm.runInContext(scripts.find(x => x.includes('SAVED-OUTPUTS-UI')), sb);
  for (const [t, f] of doc.l.slice()) if (t === 'DOMContentLoaded') f();
  const tick = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };
  await tick();
  const btn = (li, text) => els.savOutList.children[li].all('button').find(b => b.textContent === text);
  return { els, calls, opened, doc, sb, tick, btn, press: async (b) => { await b.fire('click'); await tick(); }, setResult: async r => { vm.runInContext(`S.result = ${JSON.stringify(r)};`, sb); doc.dispatchEvent({ type: 'output-drawn' }); await tick(); } };
}

test('list: names are shown as text, the count and empty note follow the list, Save needs a result on screen', async () => {
  const b = await boot({ rows: [row(1, '<b>one</b>', { hasInsights: true }), row(2, 'two', { caseCount: 1 })] });
  assert.strictEqual(b.els.savOutCount.textContent, '2'); assert.strictEqual(b.els.savOutCount.attrs['aria-label'], '2 saved outputs'); assert.strictEqual(b.els.savOutEmpty.hidden, true);
  const li = b.els.savOutList.children[0]; assert.strictEqual(li.children[0].textContent, '<b>one</b>');
  assert.match(li.children[1].textContent, /V2 · 2 cases · 3 sections · AI notes · 2 KB · 2026-01-02/);
  assert.match(b.els.savOutList.children[1].children[1].textContent, /1 case ·/);
  assert.strictEqual(b.els.savOutSave.disabled, true);
  const e = await boot(); assert.strictEqual(e.els.savOutEmpty.hidden, false); assert.strictEqual(e.els.savOutCount.textContent, '0');
});

test('save: a default name, one POST with the output file object, the list refreshed, and the open output can be updated', async () => {
  const b = await boot({ result: { runId: 'r1', provider: 'case-analytics', mode: 'v2' } }); await b.setResult({ runId: 'r1', provider: 'case-analytics', mode: 'v2' });
  assert.strictEqual(b.els.savOutSave.disabled, false); assert.match(b.els.savOutName.value, /^case-analytics V2 \d{4}-\d{2}-\d{2}$/);
  b.els.savOutName.value = '  My run  '; await b.press(b.els.savOutSave);
  const post = b.calls.find(c => c.method === 'POST'); assert.deepStrictEqual(post.body, { name: 'My run', output: { version: 1, result: { runId: 'r1' } } });
  assert.match(b.els.savOutMsg.textContent, /Saved "My run"/); assert.strictEqual(b.els.savOutCount.textContent, '1');
  assert.ok(!b.els.savOutUpdate.classList.contains('hidden') && /Save changes to "My run"/.test(b.els.savOutUpdate.textContent));
  await b.press(b.els.savOutUpdate); assert.deepStrictEqual(b.calls.filter(c => c.method === 'PUT').map(c => c.path), ['/api/saved-outputs/9']);
  await b.setResult({ runId: 'other', provider: 'x', mode: 'v4' }); assert.ok(b.els.savOutUpdate.classList.contains('hidden'), 'another result on screen: no update of the old one');
});

test('save: an empty name and a server error are shown as messages and Save is usable again', async () => {
  const b = await boot({ result: { runId: 'r1', mode: 'v2' }, handler: (p, m) => (m === 'POST' ? reply(413, { error: 'Too large.' }) : null) }); await b.setResult({ runId: 'r1', mode: 'v2' });
  b.els.savOutName.value = '   '; await b.press(b.els.savOutSave); assert.strictEqual(b.els.savOutMsg.textContent, 'Give the output a name.'); assert.ok(!b.calls.some(c => c.method === 'POST'));
  b.els.savOutName.value = 'n'; await b.press(b.els.savOutSave);
  assert.strictEqual(b.els.savOutMsg.textContent, 'Too large.'); assert.strictEqual(b.els.savOutMsg.className, 'chip bad'); assert.strictEqual(b.els.savOutSave.disabled, false);
});

test('delete takes two clicks, starts on the safe choice, and Cancel changes nothing', async () => {
  const b = await boot({ rows: [row(1, 'one'), row(2, 'two')] });
  await b.press(b.btn(0, 'Delete')); assert.ok(!b.calls.some(c => c.method === 'DELETE'));
  assert.ok(b.btn(0, 'Confirm delete') && b.btn(0, 'Cancel')); assert.ok(b.btn(0, 'Cancel').focused > 0, 'focus on Cancel'); assert.ok(b.btn(1, 'Delete'), 'other rows keep one Delete');
  await b.press(b.btn(0, 'Cancel')); assert.ok(b.btn(0, 'Delete') && !b.btn(0, 'Confirm delete'));
  await b.press(b.btn(0, 'Delete')); await b.press(b.btn(0, 'Confirm delete'));
  assert.deepStrictEqual(b.calls.filter(c => c.method === 'DELETE').map(c => c.path), ['/api/saved-outputs/1']);
  assert.strictEqual(b.els.savOutCount.textContent, '1'); assert.match(b.els.savOutMsg.textContent, /Deleted "one"\. The output on screen was not changed/);
});

test('rename: an empty name is refused, a new name is sent alone; open uses the same checker as Load .json and reports a refusal', async () => {
  const b = await boot({ rows: [row(1, 'one')], result: { runId: 'r2', mode: 'v2' } });
  await b.press(b.btn(0, 'Rename')); const inp = b.els.savOutList.children[0].all('input')[0]; assert.ok(inp && inp.value === 'one');
  inp.value = '  '; await b.press(b.btn(0, 'Save name')); assert.strictEqual(b.els.savOutMsg.textContent, 'Give the output a name.'); assert.ok(!b.calls.some(c => c.method === 'PUT'));
  inp.value = 'New name'; await b.press(b.btn(0, 'Save name')); assert.deepStrictEqual(b.calls.find(c => c.method === 'PUT').body, { name: 'New name' });
  await b.press(b.btn(0, 'Open')); assert.strictEqual(b.opened.length, 1); assert.strictEqual(b.opened[0][1], 'saved'); assert.match(b.els.savOutMsg.textContent, /Opened "one"/);
  b.sb.window.openOutputFile = () => ({ ok: false, errors: ['bad version', 'x', 'y', 'z'] }); await b.press(b.btn(0, 'Open'));
  assert.match(b.els.savOutMsg.textContent, /"one" could not be opened: bad version; x; y\./);
});
