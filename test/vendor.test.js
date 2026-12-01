// Staleness and safety tests for scripts/sync-from-cohort.js (row A3). No network.
// The real-repo checks always run; the comparison with a live cohort checkout runs only when COHORT_CHECKOUT is set.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const v = require('../scripts/sync-from-cohort.js');

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vend-'));
const sh = (d, ...a) => execFileSync('git', ['-C', d, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' });
function fakeCohort(files) {            // a tiny clean git repo standing in for the cohort app
  const d = mk(); sh(d, 'init', '-q');
  for (const f of files) fs.writeFileSync(path.join(d, f), 'content of ' + f + '\n');
  sh(d, 'add', '-A'); sh(d, 'commit', '-q', '-m', 'x');
  return d;
}
const NAMES = ['a.js', 'b.sql'];

test('the vendored file list is exactly the five named in the plan', () => {
  assert.deepStrictEqual(v.FILES, ['security.js', 'synthetic.js', 'terminology.js', 'knowledge.js', 'db-readonly.sql']);
});

test('sync copies files, records the commit and equal upstream/local hashes', () => {
  const c = fakeCohort(NAMES), d = mk();
  const pin = v.sync(c, d, NAMES);
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  for (const f of NAMES) {
    assert.ok(fs.existsSync(path.join(d, f)));
    assert.strictEqual(pin.files[f].upstream, pin.files[f].local);
  }
  assert.deepStrictEqual(v.check(pin, d, c), []);
});

test('sync refuses a dirty cohort checkout and a missing file', () => {
  const c = fakeCohort(NAMES), d = mk();
  fs.appendFileSync(path.join(c, 'a.js'), 'uncommitted\n');
  assert.throws(() => v.sync(c, d, NAMES), /uncommitted/);
  const c2 = fakeCohort(['a.js']);
  assert.throws(() => v.sync(c2, d, NAMES), /missing in cohort checkout: b\.sql/);
});

test('check fails on drift, passes once the local edit is accepted with a reason', () => {
  const c = fakeCohort(NAMES), d = mk(), pin = v.sync(c, d, NAMES);
  fs.appendFileSync(path.join(d, 'a.js'), '// case app edit\n');
  assert.ok(v.check(pin, d).some(p => /a\.js: local file changed/.test(p)));
  assert.throws(() => v.acceptLocal(pin, 'a.js', '', d), /reason is required/);
  v.acceptLocal(pin, 'a.js', 'add case audit actions', d);
  assert.deepStrictEqual(v.check(pin, d), []);
});

test('check reports a missing local file and a local hash that differs without a reason', () => {
  const c = fakeCohort(NAMES), d = mk(), pin = v.sync(c, d, NAMES);
  fs.unlinkSync(path.join(d, 'b.sql'));
  assert.ok(v.check(pin, d).some(p => /b\.sql: file is missing/.test(p)));
  fs.writeFileSync(path.join(d, 'b.sql'), 'changed\n');
  pin.files['b.sql'].local = v.sha256(Buffer.from('changed\n'));   // hash updated but no reason recorded
  assert.ok(v.check(pin, d).some(p => /no localEdit reason/.test(p)));
});

test('re-sync will not overwrite a recorded local edit unless forced; a moved cohort is reported', () => {
  const c = fakeCohort(NAMES), d = mk(), pin = v.sync(c, d, NAMES);
  fs.appendFileSync(path.join(d, 'a.js'), '// edit\n'); v.acceptLocal(pin, 'a.js', 'intentional edit', d);
  assert.throws(() => v.sync(c, d, NAMES, pin), /recorded local edit/);
  assert.doesNotThrow(() => v.sync(c, d, NAMES, pin, true));
  fs.appendFileSync(path.join(c, 'a.js'), 'new upstream\n'); sh(c, 'commit', '-q', '-am', 'move');
  const pin2 = v.sync(fakeCohort(NAMES), mk(), NAMES);              // a different commit than c's new head
  assert.ok(v.check(pin2, d, c).some(p => /cohort has moved/.test(p)));
});

test('REAL REPO: vendor-pin.json exists, lists the five files, and every local file matches it', () => {
  const pin = v.readPin();
  assert.ok(pin, 'vendor-pin.json missing: run node scripts/sync-from-cohort.js --cohort <checkout>');
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  assert.deepStrictEqual(Object.keys(pin.files).sort(), [...v.FILES].sort());
  assert.deepStrictEqual(v.check(pin), [], 'vendored files drifted from vendor-pin.json');
});

test('REAL REPO vs cohort checkout (only when COHORT_CHECKOUT is set): pinned commit and content still match upstream', { skip: !process.env.COHORT_CHECKOUT }, () => {
  assert.deepStrictEqual(v.check(v.readPin(), path.join(__dirname, '..'), process.env.COHORT_CHECKOUT), []);
});
