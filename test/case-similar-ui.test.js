'use strict';
// Row L11: the snapshot shows similar patients, labelled unadjusted. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const section = html.slice(html.indexOf('async function similar('), html.indexOf('function sync() {   // after any basket change'));

test('the snapshot calls the L10 route for the shown case only, after it is drawn', () => {
  assert.ok(html.includes('compareLabs(d, key, t); similar(key, t); }'));
  assert.ok(section.includes("api('/api/case-similar', { method: 'POST', body: { cases: [key] } })"));
});

test('says who matched and why, shows outcomes, warns unadjusted, hidden groups say so', () => {
  assert.ok(section.includes('Matched on the same sex') && section.includes('Why they matched') && section.includes('What happened to them'));
  assert.ok(section.includes('Unadjusted: no weighting, no risk adjustment, not a prediction') && section.includes('Other patients are never listed'));
  assert.ok(section.includes('if (c.hidden) return;') && section.includes('c.note'));
});

test('text is set with textContent only; a stale or failed call never replaces the snapshot', () => {
  assert.ok(!/innerHTML/.test(section));
  assert.ok(section.includes('if (t !== sn.token) return;') && section.includes('Similar patients are not available'));
});
