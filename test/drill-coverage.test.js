'use strict';
// IMPROVE_PLAN D01: the open drill-down gaps are exactly those in the allowlist. Later tasks shrink it (node scripts/drill-coverage.js --write).
const test = require('node:test');
const assert = require('node:assert');
const D = require('../scripts/drill-coverage');
const allow = require('./drill-coverage.allow.json');

test('no new drill-down gap, and no stale allowlist entry', async () => {
  assert.deepStrictEqual(D.open(await D.coverage()), allow);
});
