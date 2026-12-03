'use strict';
// Checks for row I4b: the Capabilities and About tabs are static text, and the README says how to run, test and deploy.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('index.html');
const block = n => html.slice(html.indexOf(`<!-- BEGIN:${n} -->`), html.indexOf(`<!-- END:${n} -->`));

test('both tabs are static sections with no script, link or placeholder text', () => {
  for (const n of ['capabilities', 'about']) {
    assert.strictEqual((block(n).match(/<section /g) || []).length, 1);
    assert.doesNotMatch(block(n), /Arrives with row|<script|innerHTML|https?:\/\//);
  }
});

test('capabilities lists the five modes and says what is not available', () => {
  const b = block('capabilities');
  assert.deepStrictEqual([...b.split('id="capModes"')[1].split('</table>')[0].matchAll(/<tr><td>(V\d)<\/td>/g)].map(m => m[1]), ['V1', 'V2', 'V3', 'V4', 'V5']);
  assert.match(b, /Marketplace \(a disabled placeholder\)/); assert.match(b, /Off by default/); assert.match(b, /not clinician reviewed/);
});

test('about gives the steps, the data-use rule and the not-for-clinical-use line', () => {
  const b = block('about');
  assert.match(b, /id="aboutSteps"/); assert.match(b, /de-identified data that is ethically approved and legally permitted/); assert.match(b, /Not for clinical use/);
});

test('README covers run, test and deploy with files and commands that exist', () => {
  const r = read('README.md');
  for (const h of ['## Run', '## Test', '## Deploy']) assert.ok(r.includes('\n' + h + '\n'), h);
  for (const f of ['.env.example', 'db-readonly.sql', 'e2e-case.js', 'docs/SECURITY-REVIEW.md']) { assert.ok(r.includes(f), f); assert.ok(fs.existsSync(path.join(__dirname, '..', f)), f); }
  const scripts = JSON.parse(read('package.json')).scripts; assert.ok(scripts.start && scripts.test && scripts.smoke);
});
