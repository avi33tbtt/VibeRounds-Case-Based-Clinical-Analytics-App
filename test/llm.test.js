'use strict';
// Checks for llm.js after TASKS.md A6: the master switch and the pure payload code stay; the server holds no AI key and makes no model call.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../llm');

// ---- master switch ----
test('case-data master switch is on only for the exact text "true"', () => {
  assert.strictEqual(L.caseDataEnabled({ LLM_CASE_DATA_ENABLED: 'true' }), true);
  for (const v of [undefined, '', 'TRUE', 'True', '1', 'yes', 'false', ' true', 'true ']) assert.strictEqual(L.caseDataEnabled({ LLM_CASE_DATA_ENABLED: v }), false, String(v));
  assert.strictEqual(L.caseDataEnabled({}), false);
});

test('llm.js no longer exports a client, settings or key handling', () => {
  for (const k of ['createClient', 'getConfig', 'publicView', 'cleanSave', 'saveSettings', 'OR_URL', 'HTTP_MSG']) assert.strictEqual(L[k], undefined, k);
  for (const k of ['buildPayload', 'caseDataEnabled', 'serialize', 'sha256', 'LlmError', 'FEATURES', 'PAYLOAD_MODES']) assert.ok(L[k], k);
});

test('selftest passes', () => {
  const r = require('node:child_process').spawnSync(process.execPath, [require('node:path').join(__dirname, '..', 'llm.js'), '--selftest'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr); assert.match(r.stdout, /llm selftest ok/);
});
