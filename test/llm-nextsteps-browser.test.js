'use strict';
// S34.24c1: llm-nextsteps-browser.js, the next-step prompt and reply check in the page.
const test = require('node:test');
const assert = require('node:assert');
const B = require('../llm-nextsteps-browser');
const catalog = [{ id: 'a', title: 'A', modes: ['v2'] }, { id: 'b', title: 'B', modes: ['v4'] }, { id: 'c', title: 'C', modes: ['v2', 'v4'] }];

test('cleanTried keeps good lists and refuses bad ones', () => {
  assert.deepStrictEqual(B.cleanTried(), { analytics: [], questions: [] });
  assert.deepStrictEqual(B.cleanTried({ analytics: ['c', ' zebra '] }).analytics, ['c', 'zebra']);
  for (const t of ['x', [], { analytics: 'a' }, { analytics: [''] }, { questions: ['q'.repeat(201)] }, { analytics: new Array(31).fill('a') }]) assert.throws(() => B.cleanTried(t), e => e.name === 'LlmError' && e.status === 400, JSON.stringify(t));
});
test('buildInstructions lists untried analytics; tried questions and unknown ids never reach the prompt', () => {
  const p = B.buildInstructions(catalog, B.cleanTried({ analytics: ['c', 'zebra'], questions: ['Seen before?'] }));
  assert.ok(p.includes('a: A') && !p.includes('c: C') && !p.includes('zebra') && !p.includes('Seen before'));
});
test('parseSuggestions: catalog ids in the mode only, nothing repeats, at most four, a bad reply is an error without the text', () => {
  const tried = B.cleanTried({ analytics: ['c'], questions: ['Seen before?'] });
  const R = x => '```json\n' + JSON.stringify({ suggestions: x }) + '\n```';
  const many = [{ kind: 'analytic', id: 'a', reason: 'r' }, { kind: 'analytic', id: 'a' }, { kind: 'analytic', id: 'b' }, { kind: 'analytic', id: 'c' }, { kind: 'question', question: 'seen  BEFORE' }, { kind: 'question', question: 'New?' }, { kind: 'question', question: 'Q2' }, { kind: 'question', question: 'Q3' }, { kind: 'question', question: 'Q4' }, { kind: 'nope' }, null];
  const out = B.parseSuggestions(R(many), { catalog, mode: 'v2', tried }).suggestions;
  assert.deepStrictEqual(out.map(s => s.id || s.question), ['a', 'New?', 'Q2', 'Q3']);
  assert.throws(() => B.parseSuggestions('free text', { catalog, mode: 'v2', tried }), e => e.code === 'LLM_BAD_REPLY' && e.status === 502 && !/free text/.test(e.message));
});
