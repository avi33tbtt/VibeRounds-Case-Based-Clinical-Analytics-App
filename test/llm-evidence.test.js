'use strict';
// Checks for row F4a: the evidence verifier. Pure: no model, no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const { buildPayload, serialize } = require('../llm');
const E = require('../llm-evidence');

const rec = { patient: { id: 'pat-77', ageYears: 61, gender: 'female' }, conditions: [{ code: '44054006', system: 'snomed', display: 'Type 2 diabetes' }, { code: '38341003', system: 'snomed', display: 'Hypertension' }] };
const built = () => buildPayload({ feature: 'case-ask', mode: 'v2', caseRecord: rec });
const reply = findings => JSON.stringify({ findings });
const f = (...evidence) => ({ text: 't', evidence });
const ref = (resource, id) => ({ resource, id });

test('references to sent rows and sent patient fields are verified, from the object or the exact sent text', () => {
  const b = built(), r = reply([f(ref('conditions', 1), ref('conditions', '2')), f(ref('patient', 'age'), ref('patient', 'sex'))]);
  for (const p of [b.payload, serialize(b.payload)]) assert.deepStrictEqual(E.verifyFindings(r, p).counts, { total: 2, verified: 2, unverified: 0 });
});

test('anything not in the payload is unverified, and one bad reference spoils the finding', () => {
  const bad = [ref('conditions', 0), ref('conditions', 3), ref('conditions', 1.5), ref('conditions', 'pat-77'), ref('medications', 1), ref('__proto__', 1), ref('constructor', 1), ref('patient', 'name'), ref('section1', 1), null];
  const out = E.verifyFindings(reply([...bad.map(x => f(x)), f(ref('conditions', 1), ref('conditions', 9)), f(), { text: 'no list' }]), built().payload);
  assert.strictEqual(out.counts.verified, 0); assert.strictEqual(out.counts.total, bad.length + 3);
  assert.deepStrictEqual(out.findings[bad.length].evidence.map(e => e.found), [true, false]);
  assert.match(out.notes[0], /does not mean they support/);
});

test('result payloads are cited by section and row number', () => {
  const p = { sections: [{ title: 'a', cols: ['n'], rows: [[1]] }, { title: 'b', cols: ['n'], rows: [] }] };
  const out = E.verifyFindings(reply([f(ref('section1', 1)), f(ref('section2', 1)), f(ref('section3', 1)), f(ref('patient', 'age'))]), p);
  assert.deepStrictEqual(out.findings.map(x => x.verified), [true, false, false, false]);
});

test('limits: extra findings are dropped, too many references means unverified, text is cleaned and cut', () => {
  const many = Array.from({ length: E.MAX_REFS + 1 }, () => ref('conditions', 1));
  const list = [{ text: 'x\u0000' + 'y'.repeat(1000), evidence: many }, ...Array.from({ length: E.MAX_FINDINGS }, () => f(ref('conditions', 1)))];
  const out = E.verifyFindings('```json\n' + reply(list) + '\n```', built().payload);
  assert.strictEqual(out.findings.length, E.MAX_FINDINGS); assert.strictEqual(out.findings[0].verified, false);
  assert.strictEqual(out.findings[0].text.length, E.MAX_TEXT); assert.ok(!out.findings[0].text.includes('\u0000'));
  assert.strictEqual(out.notes.length, 3);
});

test('a bad reply is LLM_BAD_REPLY; an empty list is allowed; a missing payload is an error', () => {
  for (const t of [undefined, 'hello', '{"findings": 3}', '{"findings":[{"evidence":[]}]}', '{broken']) assert.throws(() => E.verifyFindings(t, built().payload), e => e.code === 'LLM_BAD_REPLY', String(t));
  assert.strictEqual(E.verifyFindings(reply([]), built().payload).counts.total, 0);
  for (const p of [undefined, 'nope', {}]) assert.throws(() => E.verifyFindings(reply([]), p), e => e.code === 'LLM_BAD_PAYLOAD');
});
