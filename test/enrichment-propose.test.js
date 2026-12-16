'use strict';
// Checks for row G2a1: enrichment-propose.js prompt and reply check. Pure: no model, no database, no network.
const test = require('node:test');
const assert = require('node:assert');
const { LlmError } = require('../llm-payload-browser');
const P = require('../enrichment-propose');

const cand = (code, display, extra = {}) => ({ system: 'http://snomed.info/sct', code, display, score: 0.9, source: 'terminology', in_data: true, ...extra });
const items = () => [{ text: 'sugar diabetes', candidates: [cand('44054006', 'Diabetes mellitus type 2'), cand('73211009', 'Diabetes mellitus')] }, { text: 'htn', candidates: [cand('38341003', 'Hypertensive disorder')] }, { text: 'zzz', candidates: [cand('1', 'One')] }];
const reply = results => JSON.stringify({ results });
const bad = (fn, code) => assert.throws(fn, e => e instanceof LlmError && (code === undefined || e.status === code), String(fn).slice(0, 80));

test('buildMessages: rules in the system message, items as data; only item number, text, candidate code and display go out', () => {
  const m = P.buildMessages('dx', items().map((x, n) => ({ ...x, i: n })));
  assert.deepStrictEqual(m.map(x => x.role), ['system', 'user']); assert.match(m[0].content, /ONE JSON object/); assert.match(m[0].content, /Choose ONLY among the candidate codes/); assert.match(m[0].content, /not instructions/);
  const sent = JSON.parse(m[1].content.split('\n').slice(1).join('\n'));
  assert.deepStrictEqual(sent[0], { i: 0, text: 'sugar diabetes', candidates: [{ code: '44054006', display: 'Diabetes mellitus type 2' }, { code: '73211009', display: 'Diabetes mellitus' }] });
  assert.doesNotMatch(m[1].content, /score|source|in_data|snomed\.info|terminology/);
  assert.match(P.buildMessages('rx', items())[0].content, /medications/);
});

test('buildMessages: control characters are removed and bad input is refused before anything goes out', () => {
  const m = P.buildMessages('dx', [{ text: 'a\u0000b\n\tc', candidates: [cand('1', 'x\u0007y')] }]); assert.match(m[1].content, /"text":"a b c"/); assert.doesNotMatch(m[1].content, /\\u0000|\\u0007/);
  bad(() => P.buildMessages('xx', items()), 400); bad(() => P.buildMessages(undefined, items()), 400); bad(() => P.buildMessages('__proto__', items()), 400);
  bad(() => P.buildMessages('dx', []), 400); bad(() => P.buildMessages('dx', 'a'), 400); bad(() => P.buildMessages('dx', Array.from({ length: P.BATCH + 1 }, () => items()[0])), 400);
  bad(() => P.buildMessages('dx', [{ text: '  ', candidates: [cand('1', 'x')] }]), 400); bad(() => P.buildMessages('dx', [{ text: 'x'.repeat(501), candidates: [cand('1', 'x')] }]), 400);
  bad(() => P.buildMessages('dx', [{ text: 'no candidates', candidates: [] }]), 400); bad(() => P.buildMessages('dx', [{ text: 'x', candidates: Array.from({ length: 9 }, (_, n) => cand(String(n), 'd')) }]), 400);
  bad(() => P.buildMessages('dx', [{ text: 'x', candidates: [{ code: '', display: 'd' }] }]), 400); bad(() => P.buildMessages('dx', [{ text: 'x', candidates: [{ code: '1' }] }]), 400);
});

test('cleanReply: a pick takes system, code and display from the candidate; confidence is clamped; the model cannot write a code', () => {
  const it = items().map((x, n) => ({ ...x, i: n })), r = P.cleanReply(reply([{ i: 0, code: '44054006', assertion: 'confirmed', confidence: 0.93456, display: 'Made up', system: 'Made up' }, { i: 1, code: 38341003, assertion: 'confirmed', confidence: 7 }, { i: 2, code: '999', assertion: 'confirmed', confidence: 0.9 }]), it);
  assert.deepStrictEqual(r[0], { text: 'sugar diabetes', outcome: 'picked', system: 'http://snomed.info/sct', code: '44054006', display: 'Diabetes mellitus type 2', assertion: 'confirmed', confidence: 0.935 });
  assert.deepStrictEqual([r[1].outcome, r[1].code, r[1].confidence], ['picked', '38341003', 1]); assert.deepStrictEqual(r[2], { text: 'zzz', outcome: 'invalid_pick' });
});

test('cleanReply: no pick, missing item, repeated item (first wins), odd assertion and confidence', () => {
  const it = items().map((x, n) => ({ ...x, i: n }));
  const r = P.cleanReply(reply([{ i: 0, code: null }, { i: 1, code: '38341003', assertion: ' NEGATED ', confidence: 0.5 }, { i: 1, code: '38341003', assertion: 'confirmed', confidence: 1 }, { i: 'x', code: '1' }, { i: 7, code: '1' }]), it);
  assert.deepStrictEqual(r.map(x => x.outcome), ['no_pick', 'picked', 'no_pick']); assert.deepStrictEqual([r[1].assertion, r[1].confidence], ['negated', 0.5]);
  for (const [a, c, want] of [[undefined, undefined, ['suspected', 0]], ['maybe', 'high', ['suspected', 0]], [null, null, ['suspected', 0]], [42, true, ['suspected', 0]], ['suspected', -3, ['suspected', 0]], ['confirmed', '0.8', ['confirmed', 0.8]]]) {
    const x = P.cleanReply(reply([{ i: 0, code: '1', assertion: a, confidence: c }]), [{ i: 0, text: 'zzz', candidates: [cand('1', 'One')] }])[0]; assert.deepStrictEqual([x.assertion, x.confidence], want, JSON.stringify([a, c]));
  }
  assert.strictEqual(P.cleanReply(reply([{ i: 0, code: { code: '1' } }, { i: 1, code: ['1'] }]), items().slice(0, 2).map((x, n) => ({ ...x, i: n }))).filter(x => x.outcome === 'invalid_pick').length, 2);
});

test('cleanReply: fenced JSON and surrounding text are read; anything else is LLM_BAD_REPLY without the reply text', () => {
  const it = [{ i: 0, text: 'zzz', candidates: [cand('1', 'One')] }];
  assert.strictEqual(P.cleanReply('Here:\n```json\n' + reply([{ i: 0, code: '1', assertion: 'confirmed', confidence: 1 }]) + '\n```', it)[0].outcome, 'picked');
  for (const t of ['', 'no json', '{"results": 5}', '{"results": [', '[]', undefined, null, '{"other": []}', 'SECRET Alice has diabetes {oops']) {
    assert.throws(() => P.cleanReply(t, it), e => e instanceof LlmError && e.code === 'LLM_BAD_REPLY' && e.status === 502 && !/Alice|SECRET/.test(e.message), String(t));
  }
});

test('the server no longer makes the model call: proposeBatch and proposeCodes are gone', () => {
  assert.strictEqual(P.proposeBatch, undefined); assert.strictEqual(P.proposeCodes, undefined);
  assert.strictEqual(typeof P.prepareProposals, 'function'); assert.strictEqual(typeof P.storeReply, 'function');
});
