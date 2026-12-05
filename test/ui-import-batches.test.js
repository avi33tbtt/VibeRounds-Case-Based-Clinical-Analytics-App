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
    get firstChild() { return this.children[0] || null; }, addEventListener(t, f) { this.on[t] = f; } });
  const el = id => els[id] || (els[id] = mk());
  let ready;
  const sb = { document: { getElementById: el, createElement: mk, addEventListener: (t, f) => { ready = f; } }, location: { hash: '' }, api: async () => reply() };
  vm.runInNewContext(read('import-ui.js'), sb);
  ready();
  return { el };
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
