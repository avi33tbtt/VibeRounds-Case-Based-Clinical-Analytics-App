'use strict';
// UI_PLAN U23: the page pattern (section.tab.page, .page-head, .card) on Explorer, Workspace, Output, Compare, Report.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function section(id) {
  const start = index.indexOf('<section class="tab page" id="tab-' + id + '"');
  assert.ok(start >= 0, 'tab-' + id + ' uses the page layout');
  return index.slice(start, index.indexOf('<!-- END:' + id + ' -->', start));
}
const heads = { explorer: 'Patient Data Explorer', workspace: 'Case workspace', output: 'Output', compare: 'Compare', report: 'Report' };

for (const id of Object.keys(heads)) {
  test('U23 ' + id + ' has a page head and at least one card', () => {
    const s = section(id);
    assert.match(s, /<div class="page-head[^"]*">\s*<h2>/);
    assert.ok(s.includes('<h2>' + heads[id] + '</h2>'));
    assert.match(s, /class="[^"]*\bcard\b/);
    assert.equal((s.match(/<h2>/g) || []).length, 1, 'one h2 per tab');
  });
}

test('U23 keeps the ids that scripts and tests rely on', () => {
  for (const id of ['exScope', 'exSearch', 'exBody', 'exDrawer', 'wsNav', 'wsEmpty', 'wsSnapshot', 'wsBasket', 'wsContext', 'wsRun', 'llmPanel',
    'outMsg', 'outFile', 'outHead', 'outSections', 'ccBar', 'ccRun', 'ccOut', 'repBar', 'repBuild', 'repView', 'csBar'])
    assert.ok(index.includes('id="' + id + '"'), id);
});
