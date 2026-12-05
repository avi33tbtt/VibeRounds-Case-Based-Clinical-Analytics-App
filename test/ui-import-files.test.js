'use strict';
// IMPROVE_PLAN T07 to T09: choose several files, check them in the browser, import in chunks. Fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const file = (name, text) => Object.assign(new Blob([text]), { name });

function boot(reply = () => ({ imported: { patients: 1 }, batchSuffix: 'b' })) {
  const els = {}, calls = [];
  const mk = () => {
    const cls = new Set();
    return { value: '', textContent: '', className: '', checked: false, disabled: false, files: [], children: [], on: {}, cls,
      classList: { add: c => cls.add(c), remove: c => cls.delete(c) }, appendChild(c) { this.children.push(c); return c; },
      removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
      addEventListener(t, f) { this.on[t] = f; }, click() {} };
  };
  const el = id => els[id] || (els[id] = mk());
  let ready;
  const sb = { document: { getElementById: el, createElement: mk, addEventListener: (t, f) => { ready = f; } }, ImportCore: require('../import-core'),
    api: async (p, o) => { calls.push([p, o]); return reply(calls.length); } };
  vm.runInNewContext(read('import-ui.js'), sb);
  ready();
  const pick = (...files) => { el('impFile').files = files; el('impFile').on.change(); };
  const fill = () => { el('impAttest').checked = true; el('impBatch').value = 'b'; el('impPw').value = 'pw'; };
  return { el, calls, pick, fill };
}
const text = n => n.textContent + n.children.map(text).join(' ');

test('markup: several files, a separate folder input, drop zone and buttons', () => {
  const html = read('index.html');
  assert.match(html, /id="impFile" multiple accept="[^"]*\.csv/);
  assert.doesNotMatch(html.match(/<input[^>]*id="impFile"[^>]*>/)[0], /webkitdirectory/);
  assert.match(html, /id="impDir" webkitdirectory/);
  for (const id of ['impDrop', 'impList', 'impCheck', 'impSummary', 'impBar', 'impPreview']) assert.ok(html.includes(`id="${id}"`), id);
});

test('file list: ignores hidden and unsupported files, removes one', () => {
  const t = boot();
  t.pick(file('a.json', '{}'), file('.hidden.json', '{}'), file('notes.txt', 'x'), file('claims.csv', 'a'));
  assert.strictEqual(t.el('impList').children.length, 2);
  assert.match(t.el('impSkipped').textContent, /^2 hidden or unsupported/);
  assert.match(text(t.el('impList')), /unknown name: not imported/);
  t.el('impList').children[0].children[0].on.click();
  assert.strictEqual(t.el('impList').children.length, 1);
});

test('Check files sends nothing and reports counts and problems', async () => {
  const t = boot();
  t.pick(file('a.ndjson', '{"resourceType":"Patient","id":"p"}\nbad\n'), file('conditions.csv', 'PATIENT,CODE\np,1\n'));
  await t.el('impCheck').on.click();
  assert.strictEqual(t.calls.length, 0);
  const out = text(t.el('impPreview'));
  assert.match(out, /Total: 2 resource\(s\) in 2 file\(s\), 1 patient\(s\)/);
  assert.match(out, /1 bad line\(s\) skipped/);
  assert.ok(!t.el('impSummary').cls.has('hidden'));
});

test('Import sends every file, patients table first, then clears the password and unlocks', async () => {
  const t = boot();
  t.pick(file('conditions.csv', 'PATIENT,CODE\np,1\n'), file('patients.csv', 'Id\np\n'));
  t.fill();
  await t.el('impGo').on.click();
  assert.deepStrictEqual(t.calls.map(c => c[1].body.bundle.entry[0].resource.resourceType), ['Patient', 'Condition']);
  assert.strictEqual(t.el('impPw').value, '');
  assert.strictEqual(t.el('impGo').disabled, false);
  assert.strictEqual(t.el('impResult').textContent, 'Batch b: patients 2');
});

test('a wrong password stops after one request', async () => {
  const t = boot(() => { throw Object.assign(new Error('Wrong import password.'), { status: 401 }); });
  t.pick(file('a.json', '{"resourceType":"Patient"}'), file('b.json', '{"resourceType":"Patient","id":"2"}'));
  t.fill();
  await t.el('impGo').on.click();
  assert.strictEqual(t.calls.length, 1);
  assert.strictEqual(t.el('impMsg').textContent, 'Wrong import password.');
  assert.strictEqual(t.el('impResult').textContent, '');
});

test('Cancel stops after the current chunk and says what was saved', async () => {
  let t;
  t = boot(() => { t.el('impCancel').on.click(); return { imported: { patients: 1 }, batchSuffix: 'b' }; });
  t.pick(file('a.json', '{"resourceType":"Patient","id":"1"}'), file('b.json', '{"resourceType":"Patient","id":"2"}'));
  t.fill();
  await t.el('impGo').on.click();
  assert.strictEqual(t.calls.length, 1);
  assert.match(t.el('impMsg').textContent, /^Cancelled\. 1 resource/);
  assert.match(text(t.el('impReport')), /Import report: cancelled/);
});

test('Retry failed sends only the failed file and needs the password again', async () => {
  const t = boot(n => { if (n === 2) throw Object.assign(new Error('boom'), { status: 500 }); return { imported: { patients: 1 }, batchSuffix: 'b' }; });
  t.pick(file('a.json', '{"resourceType":"Patient","id":"1"}'), file('b.json', '{"resourceType":"Patient","id":"2"}'));
  t.fill();
  await t.el('impGo').on.click();
  assert.ok(!t.el('impRetry').cls.has('hidden'));
  await t.el('impRetry').on.click();
  assert.strictEqual(t.calls.length, 2);
  t.el('impPw').value = 'pw';
  await t.el('impRetry').on.click();
  assert.strictEqual(t.calls.length, 3);
  assert.strictEqual(t.calls[2][1].body.bundle.entry[0].resource.id, '2');
  assert.ok(t.el('impRetry').cls.has('hidden'));
  assert.strictEqual(t.el('impResult').textContent, 'Batch b: patients 2');
});
