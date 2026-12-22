'use strict';
// Row L13: Expected versus done shows inside the Care gaps result. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const section = html.slice(html.indexOf('// Row L13:'), html.indexOf("document.addEventListener('output-drawn', draw);", html.indexOf('// Row L13:')));

test('drawn under the Care gaps screenings section, for the result cases still in the basket', () => {
  assert.ok(section.includes("s.id === 'screenings'") && section.includes('ids.has(') && section.includes('S.basket'));
  assert.ok(section.includes("api('/api/case-expected', { method: 'POST', body: { cases: keys } })"));
  assert.ok(html.includes("document.addEventListener('output-drawn', draw);"));
});

test('demo wording, "no record found" never "not done", text set with textContent only', () => {
  assert.ok(section.includes('Expected versus done (demo links)') && section.includes('no record found') && section.includes('j.note'));
  assert.ok(!/not done/i.test(section) && !/innerHTML/.test(section));
});

test('a stale or failed call never leaves a half answer', () => {
  assert.ok(section.includes('if (t !== token) return;') && section.includes('Expected versus done is not available') && section.includes('no longer in the basket'));
});
