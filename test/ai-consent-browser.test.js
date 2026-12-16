'use strict';
// S34.25a2: the browser consent step. Accepting posts one consent audit event first; a failed audit accepts nothing; the state lives in memory only.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../ai-consent-browser');

test('starts not consented; accept posts the consent event, then status says consented', async () => {
  const calls = []; const c = C.create({ post: async (p, b) => { calls.push([p, b]); return { success: true }; } });
  assert.deepStrictEqual(c.status(), { disclaimerVersion: 'DISC-1', consented: false });
  assert.deepStrictEqual(await c.accept(), { disclaimerVersion: 'DISC-1', consented: true });
  assert.deepStrictEqual(calls, [['/api/ai/audit', { event: 'consent', disclaimerVersion: 'DISC-1' }]]);
  await c.accept(); assert.strictEqual(calls.length, 1, 'accepted once: no second audit row');
});
test('a failed audit call accepts nothing and can be tried again', async () => {
  let fail = true, n = 0; const c = C.create({ post: async () => { n++; if (fail) throw new Error('The consent could not be saved.'); return {}; } });
  await assert.rejects(c.accept(), /could not be saved/); assert.strictEqual(c.isConsented(), false);
  fail = false; await c.accept(); assert.strictEqual(c.isConsented(), true); assert.strictEqual(n, 2);
});
test('two quick clicks make one audit call; revoke forgets the consent; a new instance (a reload) asks again', async () => {
  let n = 0; const post = async () => { n++; await new Promise(r => setImmediate(r)); };
  const c = C.create({ post }); await Promise.all([c.accept(), c.accept()]); assert.strictEqual(n, 1);
  c.revoke(); assert.strictEqual(c.isConsented(), false); assert.strictEqual(C.create({ post }).isConsented(), false);
  assert.throws(() => C.create({}), /post/);
});
test('the file keeps nothing in browser storage', () => { assert.doesNotMatch(require('node:fs').readFileSync(require.resolve('../ai-consent-browser'), 'utf8').replace(/^\s*\/\/.*$/gm, ''), /localStorage|sessionStorage|indexedDB|document\.cookie/); });
