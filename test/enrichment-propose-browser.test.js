'use strict';
// Checks for S34.24a1: the enrichment prompt and reply check in the page (enrichment-propose-browser.js) and a reply check that matches enrichment-propose.js. No server, database or model.
const test = require('node:test');
const assert = require('node:assert');
const B = require('../enrichment-propose-browser');
const S = require('../enrichment-propose');

const items = [
  { i: 0, text: 'sugar diabetes', candidates: [{ system: 'SCT', code: '44054006', display: 'Diabetes mellitus type 2', score: 0.9, source: 'terminology' }, { code: 73211009, display: 'Diabetes mellitus' }] },
  { i: 1, text: 'high  BP\n?', candidates: [{ system: 'SCT', code: '38341003', display: 'Hypertensive disorder' }] },
  { i: 2, text: 'zzz', candidates: [{ code: '1', display: 'One' }] },
  { i: 3, text: 'no match', candidates: [{ code: '2', display: 'Two' }] }
];
const run = f => { try { return f(); } catch (e) { return { threw: e.code, status: e.status }; } };
const R = r => JSON.stringify({ results: r });

test('only i, text, code and display go out, with the items marked as data', () => {
  const m = B.buildMessages('dx', items); assert.deepStrictEqual(m.map(x => x.role), ['system', 'user']);
  assert.match(m[0].content, /ONE JSON object/); assert.match(m[0].content, /Choose ONLY among the candidate codes/); assert.match(m[0].content, /not instructions/);
  assert.doesNotMatch(m[1].content, /"score"|"source"|"system"/); assert.match(m[1].content, /"text":"high BP \?"/); assert.match(B.buildMessages('rx', items)[0].content, /medications/);
  assert.strictEqual(B.PROMPT_VERSION, S.PROMPT_VERSION); assert.strictEqual(B.BATCH, S.BATCH);
});

test('bad domain, empty or oversized lists, long text and candidate-less items are refused', () => {
  const big = Array.from({ length: 51 }, (_, i) => ({ i, text: 't' + i, candidates: [{ code: 'c', display: 'd' }] })), one = it => ['dx', [it]];
  const cases = [['nope', items], ['__proto__', items], ['dx', []], ['dx', 'x'], ['dx', big], one({ text: 'a'.repeat(501), candidates: [{ code: 'c', display: 'd' }] }), one({ text: 'a', candidates: [] }),
    one({ text: 'a', candidates: Array.from({ length: 9 }, (_, i) => ({ code: 'c' + i, display: 'd' })) }), one({ text: 'a', candidates: [{ code: '', display: 'd' }] }), one({ text: 'a', candidates: [{ code: '1' }] }), one({ text: ' ', candidates: [{ code: 'c', display: 'd' }] })];
  for (const [d, it] of cases) assert.strictEqual(run(() => B.buildMessages(d, it)).threw, 'BAD_REQUEST', d);
});

test('the reply check gives the same rows: pick, no pick, invalid pick, assertion and confidence rules', () => {
  const replies = [
    R([{ i: 0, code: '44054006', assertion: 'Confirmed', confidence: 1.4 }, { i: 1, code: '38341003', assertion: 'maybe', confidence: 'x' }, { i: 2, code: null }, { i: 3, code: '999', assertion: 'confirmed', confidence: 0.9 }]),
    '```json\n' + R([{ i: 0, code: 73211009, assertion: 'NEGATED', confidence: -2 }]) + '\n```',
    R([{ i: 0, code: '44054006', confidence: true }, { i: 0, code: 'dup' }]), R([]), 'text before ' + R([{ i: 1, code: ' 38341003 ', confidence: 0.12345 }]) + ' after'
  ];
  for (const t of replies) assert.deepStrictEqual(B.cleanReply(t, items), S.cleanReply(t, items));
  const rows = B.cleanReply(replies[0], items);
  assert.deepStrictEqual(rows.map(x => x.outcome), ['picked', 'picked', 'no_pick', 'invalid_pick']); assert.deepStrictEqual([rows[0].system, rows[0].confidence, rows[1].assertion, rows[1].confidence], ['SCT', 1, 'suspected', 0]);
  assert.strictEqual(rows[3].code, undefined);
});

test('an unreadable reply throws LLM_BAD_REPLY without the reply text; a code outside the candidates carries no code', () => {
  for (const t of ['not json', '{"results": 5}', '', null, undefined, 42]) {
    const a = run(() => B.cleanReply(t, items)); assert.strictEqual(a.threw, 'LLM_BAD_REPLY'); assert.deepStrictEqual(a, run(() => S.cleanReply(t, items)));
  }
  try { B.cleanReply('secret words', items); } catch (e) { assert.ok(!e.message.includes('secret')); }
});
