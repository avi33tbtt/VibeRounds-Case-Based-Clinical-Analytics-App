'use strict';
// Row L6a: pattern-blocks.js and pattern-query.js are pinned byte copies of the cohort app. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const v = require('../scripts/sync-from-cohort.js');

test('each extra file is pinned at their own cohort commit and match the pin', () => {
  const pin = v.readPin();
  assert.deepStrictEqual(Object.keys(pin.extra).sort(), [...v.EXTRA].sort());
  for (const rec of Object.values(pin.extra)) assert.ok(/^[0-9a-f]{40}$/.test(rec.commit) && rec.local === rec.upstream);
  assert.deepStrictEqual(v.check(pin), []);
  assert.deepStrictEqual(Object.keys(pin.files).sort(), [...v.FILES].sort());   // the five files and their commit are untouched
});

test('an edited copy is reported', () => {
  const pin = v.readPin(), d = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-'));
  for (const f of [...v.FILES, ...v.EXTRA]) fs.copyFileSync(path.join(__dirname, '..', f), path.join(d, f));
  fs.appendFileSync(path.join(d, 'pattern-query.js'), '\n// edit');
  const problems = v.check(pin, d);
  assert.ok(problems.some(p => /pattern-query\.js/.test(p)) && !problems.some(p => /pattern-blocks\.js/.test(p)));
});

test('the query model validator loads and accepts one sample model', () => {
  const Q = require('../pattern-query');
  const r = Q.validate({ version: 1, mode: 'v2', root: { op: 'and', children: [{ block: 'condition', id: 'a', codes: [{ sys: 'snomed', code: '44054006' }] }] } });
  assert.deepStrictEqual(r.errors, []); assert.ok(r.ok);
  assert.ok(!Q.validate({ version: 1, mode: 'v9', root: { op: 'and', children: [] } }).ok);
});
