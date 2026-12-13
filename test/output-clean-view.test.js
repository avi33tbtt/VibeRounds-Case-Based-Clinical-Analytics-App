'use strict';
// Output clean default view: all sections collapsed, case id and code system off by default, code on. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('column switches: case id off, code on, code system off by default', () => {
  assert.ok(/<input type="checkbox" id="outColCase">/.test(html) && /<input type="checkbox" id="outColCode" checked>/.test(html) && /<input type="checkbox" id="outColSys">/.test(html));
  assert.ok(html.includes('const colOn = { caseid: false, code: true, system: false };'));
});

test('columns are grouped by header text and only hidden, never removed', () => {
  assert.ok(html.includes('const colGroup = h =>') && html.includes("return 'caseid'") && html.includes("return 'system'") && html.includes("return 'code'"));
  assert.ok(html.includes('#outSections.hide-caseid .col-caseid,#outSections.hide-code .col-code,#outSections.hide-system .col-system{display:none}'));
  const fn = new Function('return ' + html.match(/const colGroup = (h => \{[^\n]*\});/)[1])();
  assert.strictEqual(fn('Case'), 'caseid'); assert.strictEqual(fn('Code system'), 'system'); assert.strictEqual(fn('System'), 'system');
  assert.strictEqual(fn('Code'), 'code'); assert.strictEqual(fn('Lab code'), 'code'); assert.strictEqual(fn('Date'), null); assert.strictEqual(fn('Name (demo dictionary)'), null);
});

test('with several cases and case id off, a short note says how to tell rows apart', () => {
  assert.ok(html.includes('Case id is hidden: with several cases, switch it on to tell the rows apart.'));
});

test('every section starts collapsed and the buttons say Expand / Collapse', () => {
  assert.ok(html.includes('for (const r of current) { r.shown = false; setShown(r, r.b, false); }'));
  assert.ok(html.includes("shown ? 'Collapse' : 'Expand'") && html.includes("hide ? 'Expand all' : 'Collapse all'") && html.includes('<button id="outToggleAll" type="button">Expand all</button>'));
});
