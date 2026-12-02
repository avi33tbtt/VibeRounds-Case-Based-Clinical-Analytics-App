'use strict';
// Checks for row C1a: case-scope.js (pure). Besides its own selftest, it must agree with the server's batch helpers and the
// case_sets table rules, and accept the ids the demo pack and generator really produce.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const C = require('../case-scope');
const S = require('../server');
const { buildDemoPack } = require('../demo-pack');
const { generateBundle } = require('../synthetic');

test('selftest passes when run as a program', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'case-scope.js'), '--selftest'], { encoding: 'utf8' });
  assert.match(out, /all checks passed/);
});

test('every scope key it makes is accepted by the case_sets table rule, and its suffix rules match the server', () => {
  const m = /batch_scope\s+VARCHAR\(255\)\s+NOT NULL\s+CHECK\s*\(batch_scope ~ '([^']+)'\)/.exec(S.SCHEMA_SQL);
  assert.ok(m, 'found the CHECK rule in the schema');
  const re = new RegExp(m[1]);
  for (const v of ['Demo Pack-1', 'group:Demo', 'batch:x_2', 'a', 'Z9']) { const k = C.toScopeKey(v); assert.ok(re.test(k), k); }
  assert.strictEqual(C.MAX_CASES, 20);
  assert.ok(/BETWEEN 1 AND 20/.test(S.SCHEMA_SQL), 'schema and module agree on the basket size');
  const all = ['demo', 'demo_2', 'demo_10', 'demo_pack', 'x', 'x_1'];
  for (const base of ['demo', 'x', 'nope', 'demo_pack']) assert.deepStrictEqual(C.scopeSuffixes('group:' + base, all), S.groupMembers(base, all), base);
  for (const v of ['Demo Pack-1', "a'; DROP", 'x'.repeat(31)]) {
    const sfx = S.sanitizeBatchId(v), k = C.toScopeKey(v);
    assert.strictEqual(k !== null, S.validSuffix(sfx), v);
    if (k) assert.strictEqual(k, 'batch:' + sfx);
  }
});

test('ids from the demo pack and the generator are valid patient ids and make valid baskets', () => {
  const ids = buildDemoPack().cases.map(c => c.patientId);
  assert.strictEqual(ids.length, 6);
  const b = C.basketFromSet('batch:demo_pack', ids);
  assert.ok(b.ok, b.errors.join()); assert.deepStrictEqual(b.patientIds, ids);
  const gen = generateBundle({ count: 25, seed: 'a b!', profile: 'sparse' }).bundle.entry.filter(e => e.resource.resourceType === 'Patient').map(e => e.resource.id);
  assert.ok(gen.every(C.validPatientId), gen.find(x => !C.validPatientId(x)));
  assert.ok(!C.basketFromSet('batch:x', gen).ok, '25 cases is over the limit');
  assert.ok(C.basketFromSet('batch:x', gen.slice(0, 20)).ok);
});

test('fuzz: whatever goes in, a valid case key round-trips and carries no separator, quote, space or control character', () => {
  const alphabet = ["'", '"', ';', '-', '.', '/', '\\', ' ', '\n', '\u0000', '%', 'a', 'Z', '0', ':', '_', '(', ')', '\u00e9', '\ud83d\ude00'];
  let seed = 12345; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  let accepted = 0;
  for (let i = 0; i < 4000; i++) {
    const len = 1 + rnd(12); let id = ''; for (let j = 0; j < len; j++) id += alphabet[rnd(alphabet.length)];
    const scope = ['batch:demo', 'group:demo', 'batch:', 'x'][rnd(4)], key = scope + '/' + id, c = C.parseCaseKey(key);
    if (c) { accepted++; assert.strictEqual(C.caseKey(c.scope, c.patientId), key); assert.match(c.patientId, /^[A-Za-z0-9.-]+$/); assert.ok(/^(batch|group):demo$/.test(c.scope)); }
    else assert.ok(!C.validPatientId(id) || !C.parseScope(scope));
  }
  assert.ok(accepted > 0, 'the fuzz did accept some keys');
});

test('orphans: ids that vanished from the scope are listed, in basket order', () => {
  const b = C.basketFromSet('batch:demo', ['p3', 'p1', 'p2']);
  assert.deepStrictEqual(C.findOrphans(b, ['p1']), { present: ['p1'], orphans: ['p3', 'p2'] });
});
