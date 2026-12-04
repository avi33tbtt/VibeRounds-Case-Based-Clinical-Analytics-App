'use strict';
// Checks for row IR11a: dm2-htn writes old drug courses as completed; the demo pack is unchanged.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { generateBundle } = require('../synthetic');
const { buildDemoPack } = require('../demo-pack');

const sha = x => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const END = '2026-01-01', opts = { count: 30, seed: 'walk1', endDate: END, profile: 'dm2-htn' };
const meds = r => r.bundle.entry.map(e => e.resource).filter(x => x.resourceType === 'MedicationStatement');
const ageDays = x => (Date.parse(END) - Date.parse(x.effectiveDateTime)) / 864e5;

test('dm2-htn: courses that ended over a year ago are completed; recent records stay active', () => {
  const all = meds(generateBundle(opts)), done = all.filter(x => x.status === 'completed');
  assert.ok(done.length > 0); assert.ok(done.length < all.length);
  assert.ok(done.every(x => ageDays(x) > 365)); assert.ok(all.filter(x => ageDays(x) <= 365).every(x => x.status === 'active'));
});

test('dm2-htn: only the status differs from the earlier output', () => {
  const now = generateBundle(opts), before = generateBundle({ ...opts, courseStatus: false });
  assert.ok(meds(before).every(x => x.status === 'active'));
  for (const x of meds(now)) x.status = 'active';
  assert.strictEqual(sha(now.bundle), sha(before.bundle));
});

test('other profiles keep every drug record active', () => {
  assert.ok(meds(generateBundle({ ...opts, profile: 'rich-chronic' })).every(x => x.status === 'active'));
});

test('demo pack is unchanged, with and without the DM2 + HTN case', () => {
  assert.strictEqual(sha(buildDemoPack().bundle), 'a70729810780b085f8fa433c5eeedad0a0b1616b7485774fd0a4866fb698d7a3');
  assert.strictEqual(sha(buildDemoPack({ includeDm2Htn: true }).bundle), '3ccc0e26911258f620312e1b42ef99e10608b47219ef0b1e1b5c3c9f7a8be98d');
});
