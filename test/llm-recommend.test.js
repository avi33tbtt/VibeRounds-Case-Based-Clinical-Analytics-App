'use strict';
// Checks for row F7a1: llm-recommend.js (concept cleaning, prompt, reply check, one model call with the F0 stub). No case data, no database.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../llm-recommend');
const { createStub } = require('../llm-stub');
const { createClient } = require('../llm');

const CATALOG = [
  { key: 'diabetes', title: 'Diabetes review', appliesWhen: { conditions: ['diabetes', 't2dm'], minData: ['problems'] }, steps: [{ analytic: 'case-snapshot' }, { analytic: 'lab-trends' }, { analytic: 'lab-trends' }], narrative: 'SECRET-NARRATIVE' },
  { key: 'user:mine', title: 'My saved template', appliesWhen: { conditions: [], minData: [] }, steps: [{ analytic: 'problem-list', params: { x: 'SECRET-PARAM' } }] },
  { key: 'generic', title: 'Generic review', steps: [] },
  { key: 'ckd', title: 'CKD review', steps: [{ analytic: 'case-snapshot' }] }
];
const CFG = { apiKey: 'sk-test-12345678', model: 'vendor/model-x' };
const reply = (...keys) => JSON.stringify({ recommendations: keys.map(key => ({ key, reason: 'Fits.' })) });

test('cleanConcepts trims, collapses spaces, drops repeats and refuses identifiers and bad shapes', () => {
  assert.deepStrictEqual(R.cleanConcepts(['  type 2   diabetes ', 'Type 2 Diabetes', 'hypertension']), ['type 2 diabetes', 'hypertension']);
  const bad = [[], 'diabetes', [1], [''], ['MRN 12345678'], ['call 5551234567'], ['a@b.org'], ['one two three four five six'], ['x'.repeat(41)], new Array(11).fill('a').map((a, i) => a + i)];
  for (const b of bad) assert.throws(() => R.cleanConcepts(b), e => e.name === 'LlmError' && e.status === 400 && e.code === 'BAD_REQUEST', JSON.stringify(b));
});

test('buildMessages sends concepts, mode, and per template only key, title, conditions and analytic ids', () => {
  const m = R.buildMessages({ concepts: ['zebrafish disease'], mode: 'v2', catalog: CATALOG }), all = JSON.stringify(m);
  assert.deepStrictEqual(m.map(x => x.role), ['system', 'user']);
  assert.match(m[1].content, /zebrafish disease/); assert.match(m[1].content, /Mode: v2/);
  assert.match(m[1].content, /key=diabetes \| title=Diabetes review \| conditions=diabetes, t2dm \| analytics=case-snapshot, lab-trends$/m);
  assert.match(m[1].content, /key=user:mine/);
  assert.ok(!/SECRET/.test(all)); assert.ok(!/patient|narrative/i.test(all));
});

test('buildMessages refuses a mode that is not v1, v2 or v4, and an empty catalog', () => {
  for (const mode of ['v3', 'v5', '', undefined, 'V2']) assert.throws(() => R.buildMessages({ concepts: ['a'], mode, catalog: CATALOG }), e => e.status === 400);
  assert.throws(() => R.buildMessages({ concepts: ['a'], mode: 'v2', catalog: [] }), e => e.status === 400);
});

test('parseReply keeps only listed keys, once each, at most three, marked ai, with a note for what was left out', () => {
  const r = R.parseReply('Here you go:\n```json\n' + reply('diabetes', 'bogus', 'diabetes', 'user:mine', 'generic', 'ckd') + '\n```', { catalog: CATALOG });
  assert.deepStrictEqual(r.recommendations.map(x => x.key), ['diabetes', 'user:mine', 'generic']);
  assert.ok(r.recommendations.every(x => x.source === 'ai' && x.reason === 'Fits.'));
  assert.strictEqual(r.recommendations[0].title, 'Diabetes review'); assert.strictEqual(r.notes.length, 1);
  const long = R.parseReply(JSON.stringify({ recommendations: [{ key: 'ckd', reason: 'x'.repeat(500) }] }), { catalog: CATALOG });
  assert.strictEqual(long.recommendations[0].reason.length, 300); assert.deepStrictEqual(long.notes, []);
});

test('parseReply throws LLM_BAD_REPLY 502 on an unreadable reply and never echoes it', () => {
  for (const t of ['free text SECRET', '{"recommendations": "no"}', '{"other": []}', '', null, undefined, '{not json}']) {
    assert.throws(() => R.parseReply(t, { catalog: CATALOG }), e => e.code === 'LLM_BAD_REPLY' && e.status === 502 && !/SECRET/.test(e.message));
  }
});

test('recommend makes one model call with the stub and returns keys, mode and model; bad input makes no call', async t => {
  const stub = await createStub(); t.after(() => stub.close());
  const client = createClient({ fetchImpl: stub.fetch });
  await assert.rejects(R.recommend({ client, cfg: CFG, concepts: [], catalog: CATALOG, mode: 'v2' }), e => e.status === 400);
  await assert.rejects(R.recommend({ client, cfg: CFG, concepts: ['a'], catalog: CATALOG, mode: 'v3' }), e => e.status === 400);
  assert.strictEqual(stub.calls.length, 0);
  stub.queue(reply('generic', 'nope'));
  const r = await R.recommend({ client, cfg: CFG, concepts: ['diabetes'], catalog: CATALOG, mode: 'v1' });
  assert.deepStrictEqual([r.recommendations.map(x => x.key), r.mode, r.model, r.notes.length], [['generic'], 'v1', 'vendor/model-x', 1]);
  assert.strictEqual(stub.calls.length, 1); assert.ok(stub.calls[0].maxTokens > 0);
  stub.queue('free text'); await assert.rejects(R.recommend({ client, cfg: CFG, concepts: ['diabetes'], catalog: CATALOG, mode: 'v2' }), e => e.code === 'LLM_BAD_REPLY');
});
