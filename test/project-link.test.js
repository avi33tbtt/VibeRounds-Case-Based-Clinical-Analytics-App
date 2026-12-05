'use strict';
// TASKS.md C1: the header chip that links to the project site.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('header has one project-site chip: external link, new tab, rel noopener, same chip class as the database chip', () => {
  const header = html.slice(html.indexOf('<header>'), html.indexOf('</header>'));
  const tags = header.match(/<a [^>]*id="siteChip"[^>]*>/g) || [];
  assert.strictEqual(tags.length, 1);
  const a = tags[0];
  assert.match(a, /href="https:\/\/avi33tbtt\.github\.io\/"/); assert.match(a, /target="_blank"/); assert.match(a, /rel="noopener"/); assert.match(a, /class="chip"/);
  assert.ok(header.indexOf('id="dbBadge"') < header.indexOf('id="siteChip"') && /id="dbBadge" class="chip"/.test(header));
});

test('the chip uses theme variables (light and dark) and has a larger touch target on small screens', () => {
  const css = html.slice(0, html.indexOf('</style>'));
  const rules = css.split('\n').filter(l => /siteChip|a\.chip/.test(l)).join('\n');
  assert.ok(rules.length > 0); assert.doesNotMatch(rules, /#[0-9a-f]{3,6}\b/i, 'no hard-coded colours');
  assert.match(css, /@media \(max-width: 600px\), \(pointer: coarse\) \{ header #siteChip \{ min-height:44px/);
});
