'use strict';
// Row L5: the snapshot shows the batch comparison, labelled unadjusted. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const section = html.slice(html.indexOf('async function compareLabs'), html.indexOf('function sync() {   // after any basket change'));

test('the snapshot calls the L4 route for the shown case only, after it is drawn', () => {
  assert.ok(html.includes('render(d); say(\'\'); flags(key, t); compareLabs(d, key, t);'));
  assert.ok(section.includes("api('/api/case-vs-cohort', { method: 'POST', body: { cases: [key] } })"));
});

test('labelled unadjusted, hidden groups say so, text is set with textContent', () => {
  assert.ok(section.includes('(unadjusted)') && section.includes('Not matched on age, sex or diagnosis'));
  assert.ok(section.includes('fewer than 5 patients in the batch, not shown') && section.includes("'not shown'"));
  assert.ok(!/innerHTML/.test(section));
});

test('a stale or failed comparison never replaces the snapshot', () => {
  assert.ok(section.includes('if (t !== sn.token) return;') && section.includes('Comparison with the batch is not available'));
});
