'use strict';
// S34.24c1: llm-nextsteps-browser.js answers exactly as llm-nextsteps.js does (same prompt, same reply check, same errors).
const test = require('node:test');
const assert = require('node:assert');
const B = require('../llm-nextsteps-browser'), S = require('../llm-nextsteps');
const catalog = [{ id: 'a', title: 'A', modes: ['v2'] }, { id: 'b', title: 'B', modes: ['v4'] }, { id: 'c', title: 'C', modes: ['v2', 'v4'] }];
const same = (f, ...args) => { const r = fn => { try { return { ok: fn(...args) }; } catch (e) { return { err: [e.name === 'LlmError', e.code, e.status, e.message] }; } }; assert.deepStrictEqual(r(B[f]), r(S[f])); };

test('cleanTried agrees, including every refusal', () => {
  for (const t of [undefined, {}, { analytics: ['c', ' zebra '], questions: ['Seen before?'] }, 'x', [], { analytics: 'a' }, { analytics: [''] }, { questions: ['q'.repeat(201)] }, { analytics: new Array(31).fill('a') }]) same('cleanTried', t);
});
test('buildInstructions agrees; tried questions and unknown ids never reach the prompt', () => {
  const tried = B.cleanTried({ analytics: ['c', 'zebra'], questions: ['Seen before?'] });
  same('buildInstructions', catalog, tried); same('buildInstructions', catalog, B.cleanTried());
  const p = B.buildInstructions(catalog, tried); assert.ok(p.includes('a: A') && !p.includes('c: C') && !p.includes('zebra') && !p.includes('Seen before'));
});
test('parseSuggestions agrees: catalog ids in the mode only, nothing repeats, at most four, a bad reply is an error without the text', () => {
  const tried = B.cleanTried({ analytics: ['c'], questions: ['Seen before?'] });
  const R = x => '```json\n' + JSON.stringify({ suggestions: x }) + '\n```';
  const many = [{ kind: 'analytic', id: 'a', reason: 'r' }, { kind: 'analytic', id: 'a' }, { kind: 'analytic', id: 'b' }, { kind: 'analytic', id: 'c' }, { kind: 'question', question: 'seen  BEFORE' }, { kind: 'question', question: 'New?', reason: '<b>x</b>' }, { kind: 'question', question: 'Q2' }, { kind: 'question', question: 'Q3' }, { kind: 'question', question: 'Q4' }, { kind: 'nope' }, null];
  for (const text of [R(many), R([]), 'free text', '{"x":1}', null]) for (const mode of ['v2', 'v4']) same('parseSuggestions', text, { catalog, mode, tried });
  assert.throws(() => B.parseSuggestions('free text', { catalog, mode: 'v2', tried }), e => e.code === 'LLM_BAD_REPLY' && e.status === 502 && !/free text/.test(e.message));
});
