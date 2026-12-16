'use strict';
// S34.25a3: one audit row before every send; a failed audit blocks it. The posted body must pass the server route's own check.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../ai-audit-browser');
const route = require('../ai-audit-route');
const { sha256 } = require('../llm-payload-browser');

const boot = (fail = false) => { const calls = []; return { calls, a: A.create({ sha256, post: async (p, b) => { calls.push([p, b]); if (fail) throw new Error('503'); } }) }; };

test('every feature and result mode gives a body the route accepts, with no message text in it', async () => {
  for (const feature of route.FEATURES) for (const mode of ['v1', 'v2', 'v3', 'v4', 'v5']) {
    const t = boot();
    await t.a.releaseMessages({ feature, mode, cases: 0, model: 'm/x', categories: ['question'], messages: [{ role: 'user', content: 'SECRET é' }] });
    const [p, b] = t.calls[0];
    assert.strictEqual(p, '/api/ai/audit'); assert.strictEqual(route.check(b).action, 'ai.data_release');
    assert.doesNotMatch(JSON.stringify(b), /SECRET/); assert.strictEqual(b.bytes, Buffer.byteLength(JSON.stringify([{ role: 'user', content: 'SECRET é' }])));
  }
});
test('release keeps only the audit fields, replaces an unusable model name, and a failed post rejects', async () => {
  const d = { feature: 'explorer', mode: 'v2', cases: 2, model: 'chosen in the browser', categories: ['labs'], bytes: 5, payloadHash: 'a'.repeat(64), payload: 'never' };
  const t = boot(); await t.a.release(d);
  assert.strictEqual(t.calls[0][1].model, 'unknown'); assert.ok(!('payload' in t.calls[0][1])); assert.ok(route.check(t.calls[0][1]).action);
  await assert.rejects(boot(true).a.release(d), /nothing was sent/);
});
test('page: no send skips the audit', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(index, /<script id="ai-audit-browser" src="\/ai-audit-browser\.js">/);
  assert.doesNotMatch(index, /audit: async \(\) => \{\}/);
  const sends = index.split('\n').filter(l => l.includes('LLMBrowser.chat('));
  const viaPreview = l => /window\.llm(Case|Explore)App = |g\.messages/.test(l);   // those release through LLMPrepare, which awaits `audit` first
  assert.strictEqual(sends.filter(l => !viaPreview(l)).length, 5);
  assert.strictEqual(index.split('await aiAudit.releaseMessages(').length - 1, 5);
});
