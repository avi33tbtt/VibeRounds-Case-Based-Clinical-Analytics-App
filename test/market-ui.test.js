'use strict';
// Checks for S3.10c1: the Marketplace card in the Import tab and its script. The browser check (headless Chromium) is in the tracker row.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../server');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('index.html'), ui = read('market-ui.js');

test('the card sits in the Import tab and every id the script uses exists once', () => {
  const block = html.slice(html.indexOf('<!-- BEGIN:import -->'), html.indexOf('<!-- END:import -->'));
  assert.ok(block.includes('src="/market-ui.js"'));
  for (const id of ['mkCard', 'mkSync', 'mkRefresh', 'mkMsg', 'mkList']) assert.strictEqual((block.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, id);
  for (const id of new Set([...ui.matchAll(/el\('(mk\w+)'\)|on\('(mk\w+)'/g)].map(m => m[1] || m[2]))) assert.ok(block.includes(`id="${id}"`), id + ' used but missing');
});
test('text only, nothing stored in the browser, nothing installs on load, remove asks first, no dialogs', () => {
  assert.ok(!/localStorage|sessionStorage|innerHTML|insertAdjacentHTML|confirm\(|alert\(/.test(ui));
  assert.ok(/'\/api\/market\/items', 'GET'/.test(ui) && /Yes, remove/.test(ui));
  const onLoad = ui.slice(ui.indexOf("addEventListener('DOMContentLoaded'"));
  assert.ok(!/install/.test(onLoad), 'load and sync handlers never install');
});
test('the script is served', async () => {
  const app = S.createApp({ pool: { async query() { return { rows: [] }; } }, env: { AUTH_DISABLED: 'true' }, logger: { log() {}, warn() {}, error() {} }, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  try { const res = await fetch(`http://127.0.0.1:${srv.address().port}/market-ui.js`); assert.strictEqual(res.status, 200); assert.ok((await res.text()).includes('Marketplace install, screen')); }
  finally { await new Promise(r => srv.close(r)); }
});
