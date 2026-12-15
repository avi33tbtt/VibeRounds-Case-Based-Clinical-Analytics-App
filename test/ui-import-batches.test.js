'use strict';
// IMPROVE_PLAN T11: imported batches card, default batch name and the "already exists" warning. Fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

async function boot(reply) {
  const els = {};
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], on: {}, classList: { add() {}, remove() {} },
    appendChild(c) { this.children.push(c); return c; }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
    get firstChild() { return this.children[0] || null; }, setAttribute() {}, focus() {}, addEventListener(t, f) { this.on[t] = f; } });
  const el = id => els[id] || (els[id] = mk());
  let ready;
  const calls = [], fired = [];
  const sb = { document: { getElementById: el, createElement: mk, createTextNode: t => ({ textContent: t, children: [] }), dispatchEvent: e => fired.push(e), addEventListener: (t, f) => { if (t === 'DOMContentLoaded') ready = f; } }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } }, location: { hash: '' }, api: async (p, o) => { calls.push([(o && o.method) || 'GET', p, o && o.headers && o.headers['x-import-password']]); return reply(p, o); } };
  vm.runInNewContext(read('import-ui.js'), sb);
  ready();
  return { el, calls, fired };
}
const text = n => n.textContent + n.children.map(text).join(' ');

test('markup', () => {
  const html = read('index.html');
  for (const id of ['impBatches', 'impBatchesRefresh', 'impBatchWarn', 'impCancel', 'impRetry', 'impReport', 'impReportDl']) assert.ok(html.includes(`id="${id}"`), id);
});

test('default batch name, table of batches and the warning for an existing name', async () => {
  const t = await boot(() => ({ batches: [{ batchId: 'demo_1', overview: { Patients: 3, Conditions: 4 } }] }));
  assert.match(t.el('impBatch').value, /^import_\d{4}_\d{2}_\d{2}$/);
  await t.el('impBatchesRefresh').on.click();
  assert.match(text(t.el('impBatches')), /demo_1\s+3\s+7/);
  t.el('impBatch').value = 'Demo-1';
  t.el('impBatch').on.input();
  assert.match(t.el('impBatchWarn').textContent, /will update matching records/);
  t.el('impBatch').value = 'other';
  t.el('impBatch').on.input();
  assert.strictEqual(t.el('impBatchWarn').textContent, '');
});

test('overview failure is reported', async () => {
  const t = await boot(() => { throw new Error('down'); });
  await t.el('impBatchesRefresh').on.click();
  assert.strictEqual(t.el('impBatchesMsg').textContent, 'Batches unavailable: down');
});

const walk = (n, f) => { f(n); (n.children || []).forEach(c => walk(c, f)); };
const find = (root, pred) => { let r = null; walk(root, n => { if (!r && pred(n)) r = n; }); return r; };

test('delete a batch: confirm first (with the saved case sets that go too), then DELETE, then the list reloads', async () => {
  let deleted = false;
  const t = await boot((p, o) => {
    if (o && o.method === 'DELETE') { deleted = true; return { success: true, deleted: ['demo_1'], message: 'Batch demo_1 deleted' }; }
    if (/case-sets/.test(p)) return { success: true, caseSets: [{ id: 1, name: 'My set' }] };
    return { success: true, batches: deleted ? [] : [{ batchId: 'demo_1', overview: { Patients: 3, Observations: 4 } }, { batchId: 'emr', overview: { Patients: 1 } }], batchGroups: [] };
  });
  await t.el('impBatchesRefresh').on.click();
  const tbl = t.el('impBatches');
  assert.match(text(tbl), /EMR feed: kept/);   // the EMR feed batch has no delete button
  const del = find(tbl, n => n.textContent === 'Delete batch'); assert.ok(del, 'a Delete batch button');
  await del.on.click();
  assert.deepStrictEqual(t.calls.filter(c => c[0] === 'DELETE'), [], 'nothing is deleted before the confirmation');
  assert.match(text(t.el('impBatches')), /permanently deletes its 3 patient\(s\)/);
  assert.match(text(t.el('impBatches')), /My set/);
  const yes = find(t.el('impBatches'), n => n.textContent === 'Yes, delete');
  await yes.on.click(); assert.deepStrictEqual(t.calls.filter(c => c[0] === 'DELETE'), [], 'no password, no delete');
  const pw = find(t.el('impBatches'), n => n.type === 'password'); pw.value = 'secret'; await yes.on.click();
  assert.deepStrictEqual(t.calls.filter(c => c[0] === 'DELETE'), [['DELETE', '/api/batches/demo_1', 'secret']]); assert.strictEqual(pw.value, '');
  assert.strictEqual(t.fired[0].type, 'batches-deleted'); assert.deepStrictEqual(t.fired[0].detail.deleted, ['demo_1']);
});

test('delete a group uses the group route; Cancel deletes nothing', async () => {
  const t = await boot((p, o) => /case-sets/.test(p) ? { success: true, caseSets: [] }
    : { success: true, batches: [{ batchId: 'g', overview: { Patients: 1 } }, { batchId: 'g_2', overview: { Patients: 2 } }], batchGroups: [{ baseName: 'g', batchCount: 2, batches: ['g', 'g_2'], overview: { Patients: 3 } }] });
  await t.el('impBatchesRefresh').on.click();
  const dg = find(t.el('impBatches'), n => n.textContent === 'Delete group'); assert.ok(dg);
  await dg.on.click();
  assert.match(text(t.el('impBatches')), /group g \(2 batches\)/);
  await find(t.el('impBatches'), n => n.textContent === 'Cancel').on.click();
  assert.deepStrictEqual(t.calls.filter(c => c[0] === 'DELETE'), []);
});
