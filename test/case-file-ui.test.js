'use strict';
// Checks for S3.08c: the "Check a case file" card in the Import tab and its script. The browser check (headless Chromium) is in the tracker row.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../server');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('index.html'), ui = read('case-file-ui.js'), imp = read('import-ui.js');

test('the card sits in the Import tab and every id the script uses exists once', () => {
  const block = html.slice(html.indexOf('<!-- BEGIN:import -->'), html.indexOf('<!-- END:import -->'));
  assert.ok(block.includes('src="/case-file-ui.js"'));
  for (const id of ['cfFile', 'cfCheck', 'cfMsg', 'cfResult', 'cfSpecs', 'cfImport', 'cfOpen']) assert.strictEqual((block.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, id);
  assert.ok(block.indexOf('id="cfCard"') < block.indexOf('id="impAttest"'), 'the check comes before the import');
});

test('the screen never confirms the data-use rule, never writes to the browser, and uses text only', () => {
  assert.ok(!/impAttest['"]\)\.checked\s*=/.test(ui) && !/\.checked\s*=\s*true/.test(ui));
  assert.ok(!/localStorage|sessionStorage|innerHTML|insertAdjacentHTML/.test(ui));
  assert.ok(/\/api\/case-file\/check/.test(ui) && /emr/.test(ui));
});

test('import-ui hands over addFiles and announces a finished import', () => {
  assert.ok(imp.includes('window.ImportUI = { addFiles }'));
  assert.ok(imp.includes("'import-done'"));
});

test('the script is served', async () => {
  const app = S.createApp({ pool: { async query() { return { rows: [] }; } }, env: { AUTH_DISABLED: 'true' }, logger: { log() {}, warn() {}, error() {} }, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/case-file-ui.js`);
    assert.strictEqual(res.status, 200);
    assert.ok((await res.text()).includes('Check a case file'));
  } finally { await new Promise(r => srv.close(r)); }
});
