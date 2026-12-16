'use strict';
// S34.20c1: copy of test/llm-evidence.test.js run against the browser module llm-evidence-browser.js (same cases).
// Checks for row F4a: the evidence verifier. Pure: no model, no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const P = require('../llm-payload-browser'); P.configure({ validateResult: require('../case-analytics').validateResult });  // the page gets its own validator in S34.20c2
const { buildPayload, serialize } = P;
const E = require('../llm-evidence-browser');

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

// ---- D10a / D10b: source references next to the payload (never in it) ----
const refResult = (drill) => ({ provider: 'x', runId: 'run-1', mode: 'v4', scope: { cases: ['batch:d/p1'] }, evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, id: 'r', title: 't', asOf: null, notes: [], sections: [
  { id: 's0', title: 'Text', kind: 'text', text: 'hi' },
  { id: 's1', title: 'Labs', kind: 'table', cols: ['a', 'b'], rows: [['x', '1'], ['y', '2'], ['z', '3']], ...(drill ? { drill } : {}) }] });
const resBuilt = (drill, caps) => buildPayload({ feature: 'insights', mode: 'v4', result: refResult(drill), caps });

test('D10a refs: the k-th table section maps rows to references; not in the payload, the hash or JSON', () => {
  const plain = resBuilt(null), b = resBuilt([[{ resource: 'Observation', id: 'o1' }], [], [{ resource: 'Observation', id: 'o3' }, { resource: 'Observation', id: 'o4' }]]);
  assert.deepStrictEqual(b.refs.sections, [[[{ resource: 'Observation', id: 'o1' }], [], [{ resource: 'Observation', id: 'o3' }, { resource: 'Observation', id: 'o4' }]]]);
  assert.strictEqual(b.payloadHash, plain.payloadHash); assert.ok(!JSON.stringify(b).includes('o1') && !('refs' in JSON.parse(JSON.stringify(b))));
  assert.deepStrictEqual(plain.refs.sections, [[[], [], []]]);
  assert.throws(() => resBuilt([[{ resource: 'X', id: 'i'.repeat(65) }], [{ id: 5 }], []]), e => e.code === 'LLM_BAD_PAYLOAD', 'bad references are refused by the Result validator before they reach the payload');
  assert.strictEqual(resBuilt(null, { maxRecords: 2 }).refs.sections[0].length, 2, 'refs follow the row cut');
});

test('D10a verify: ref and linked only for a found, verified position; a bad position gets none', () => {
  const b = resBuilt([[{ resource: 'Observation', id: 'o1' }], [], [{ resource: 'Observation', id: 'o3' }]]);
  const r = E.verifyFindings(reply([f(ref('section1', 1)), f(ref('section1', 2)), f(ref('section1', 1), ref('section1', 2)), f(ref('section1', 9)), f(ref('section2', 1))]), b.payload, b.refs);
  assert.deepStrictEqual(r.findings.map(x => x.linked === true), [true, false, false, false, false]);
  assert.deepStrictEqual(r.findings[0].evidence[0].ref, [{ resource: 'Observation', id: 'o1' }]);
  assert.ok(!('ref' in r.findings[3].evidence[0]) && !('ref' in r.findings[4].evidence[0]) && !('ref' in r.findings[1].evidence[0]));
  assert.deepStrictEqual(E.verifyFindings(reply([f(ref('section1', 1))]), b.payload).findings[0], { text: 't', evidence: [{ resource: 'section1', id: '1', found: true }], verified: true }, 'without refs nothing changes');
});

test('D10b refs: case rows keep their reference through the V2 sort, dropped rows and the caps', () => {
  const row = (rid, code, date) => ({ code, date, display: code }), recR = { patient: { ageYears: 50 }, conditions: [row(0, 'C', '2018-01-01'), { code: '', display: '' }, row(0, 'A', '2019-01-01'), row(0, 'B', '2020-01-01')] };
  Object.defineProperty(recR, 'refs', { value: { conditions: ['c1', 'c2', 'c3', 'c4'].map(id => [{ resource: 'Condition', id }]) } });
  const v2 = buildPayload({ feature: 'case-ask', mode: 'v2', caseRecord: recR });
  assert.deepStrictEqual(v2.payload.records.conditions.map(x => x.code), ['A', 'B', 'C']); assert.deepStrictEqual(v2.refs.records.conditions.map(x => x[0].id), ['c3', 'c4', 'c1']);
  const v4 = buildPayload({ feature: 'case-ask', mode: 'v4', caseRecord: recR, caps: { maxRecords: 2 } });
  assert.deepStrictEqual(v4.payload.records.conditions.map(x => x.code), ['A', 'B']); assert.deepStrictEqual(v4.refs.records.conditions.map(x => x[0].id), ['c3', 'c4']);
  assert.ok(!JSON.stringify(v4.payload).includes('c3') && v4.payloadHash === buildPayload({ feature: 'case-ask', mode: 'v4', caseRecord: { ...recR }, caps: { maxRecords: 2 } }).payloadHash);
  const r = E.verifyFindings(reply([f(ref('conditions', 1)), f(ref('patient', 'age'))]), v2.payload, v2.refs);
  assert.deepStrictEqual(r.findings.map(x => x.linked === true), [true, false]);
});
