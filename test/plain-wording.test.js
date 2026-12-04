'use strict';
// Checks for row IR8c: notes the user sees say "setting", not the parameter names.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const code = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').split('\n').filter(l => !l.trimStart().startsWith('//')).join('\n');

for (const f of ['case-dm-htn.js', 'case-catalog.js']) {
  test(`${f}: no note names params.demoThresholds or params.bpGoal as something to send`, () => {
    const s = code(f);
    assert.doesNotMatch(s, /Send params\.|choose with params\.|optionally params\.|demoThresholds has no effect/);
    assert.match(s, /run with the demo thresholds setting on/);
  });
}
