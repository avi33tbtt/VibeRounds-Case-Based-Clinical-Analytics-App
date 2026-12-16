'use strict';
// S34.24b: llm-recommend-browser.js answers exactly as llm-recommend.js does (same prompt, same reply check, same errors).
const test = require('node:test');
const assert = require('node:assert');
const B = require('../llm-recommend-browser'), S = require('../llm-recommend');
const catalog = [{ key: 'diabetes', title: 'Diabetes review', appliesWhen: { conditions: ['diabetes'] }, steps: [{ analytic: 'case-snapshot' }, { analytic: 'lab-trends' }] }, { key: 'generic', title: 'Generic', steps: [] }, { key: 'user:a', title: 'Mine' }];
const same = (f, ...args) => { const r = fn => { try { return { ok: fn(...args) }; } catch (e) { return { err: [e.name === 'LlmError', e.code, e.status, e.message] }; } }; assert.deepStrictEqual(r(B[f]), r(S[f])); };

test('cleanConcepts agrees, including every refusal', () => {
  for (const c of [[' type 2   diabetes ', 'Type 2 Diabetes'], [], 'x', ['MRN 12345678'], ['a@b.c'], ['one two three four five six'], [''], new Array(11).fill('a'), ['asthma', 'copd']]) same('cleanConcepts', c);
});
test('buildMessages agrees and sends no case data', () => {
  for (const mode of ['v1', 'v2', 'v4', 'v3']) same('buildMessages', { concepts: ['diabetes'], mode, catalog });
  same('buildMessages', { concepts: ['a'], mode: 'v2', catalog: [] }); same('buildMessages', { concepts: [], mode: 'v2', catalog });
  assert.ok(!/patient|narrative/i.test(JSON.stringify(B.buildMessages({ concepts: ['diabetes'], mode: 'v2', catalog }))));
});
test('parseReply agrees: only listed keys, three at most, each once, a bad reply is an error without the text', () => {
  const R = recs => '```json\n' + JSON.stringify({ recommendations: recs }) + '\n```';
  for (const text of [R([{ key: 'diabetes', reason: 'Fits.' }, { key: 'diabetes' }, { key: 'nope' }, { key: 'generic' }]), R([{ key: 'diabetes' }, { key: 'generic' }, { key: 'user:a' }, { key: 'x' }]), R([]), 'free text', '{"x":1}', null]) same('parseReply', text, { catalog });
  assert.throws(() => B.parseReply('free text', { catalog }), e => e.code === 'LLM_BAD_REPLY' && e.status === 502 && !/free text/.test(e.message));
});
