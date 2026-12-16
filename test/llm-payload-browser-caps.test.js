'use strict';
// S34.20a: copy of test/llm-caps.test.js run against the browser module llm-payload-browser.js (same cases).
// Checks for row F1d: llm.js caps (records, bytes) with truncation notes, and the SHA-256 payload hash. Pure: no network, no model, no database.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const L = require('../llm-payload-browser'); L.configure({ validateResult: require('../case-analytics').validateResult });  // the page gets its own validator in S34.20c

const labs = n => Array.from({ length: n }, (_, i) => ({ code: 'L' + String(i).padStart(4, '0'), system: 'loinc', value: i, unit: 'u', date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10) }));
const rec = (nLabs, nCond = 3) => ({ patient: { ageYears: 50, gender: 'male' }, labs: labs(nLabs), conditions: Array.from({ length: nCond }, (_, i) => ({ code: 'C' + i, date: '2019-01-0' + (i + 1) })) });
const b = (mode, r, o = {}) => L.buildPayload({ feature: 'case-ask', mode, caseRecord: r, ...o });
const sha = t => crypto.createHash('sha256').update(t, 'utf8').digest('hex');

test('small input is not cut: no truncated field, no cap notes, counts as before', () => {
  const r = b('v4', rec(5));
  assert.ok(!('truncated' in r.payload)); assert.deepStrictEqual(r.counts, { conditions: 3, labs: 5 }); assert.ok(!r.notes.some(n => /^Sent /.test(n)));
});

test('records per domain are capped: V4 keeps the NEWEST, with a note and a truncated list inside the payload', () => {
  const r = b('v4', rec(1350), { caps: { maxRecords: 200 } });
  assert.strictEqual(r.payload.records.labs.length, 200); assert.strictEqual(r.payload.records.labs[0].code, 'L1150'); assert.strictEqual(r.payload.records.labs[199].code, 'L1349');
  assert.deepStrictEqual(r.payload.truncated, [{ name: 'labs', sent: 200, of: 1350 }]);
  assert.ok(r.notes.includes('Sent 200 of 1,350 labs (the newest).'));
  assert.strictEqual(r.counts.labs, 200); assert.strictEqual(r.counts.conditions, 3);
});

test('V1 and V2 keep the first records in their fixed order, and the note does not say newest', () => {
  const r = b('v2', rec(300), { caps: { maxRecords: 50 } });
  assert.strictEqual(r.payload.records.labs.length, 50); assert.strictEqual(r.payload.records.labs[0].code, 'L0000');
  assert.ok(r.notes.includes('Sent 50 of 300 labs.'));
  assert.ok(!/20\d\d-/.test(JSON.stringify(r.payload)), 'still no dates in V2');
});

test('the byte cap halves the longest list until the payload fits; the final size is within the cap', () => {
  const r = b('v4', rec(1000, 40), { caps: { maxRecords: 1000, maxBytes: 5000 } });
  assert.ok(r.bytes <= 5000 && r.bytes === Buffer.byteLength(JSON.stringify(r.payload), 'utf8'));
  assert.ok(r.payload.records.labs.length < 1000 && r.payload.records.labs.length > 0);
  assert.ok(r.payload.truncated.some(t => t.name === 'labs')); assert.ok(r.notes.some(n => /^Sent \d+ of 1,000 labs/.test(n)));
  assert.strictEqual(r.counts.labs, r.payload.records.labs.length);
});

test('a domain cut to nothing disappears from the records, the counts and the categories', () => {
  const r = b('v4', rec(400, 2), { caps: { maxRecords: 1000, maxBytes: 1000 } });
  assert.ok(r.bytes <= 1000);
  for (const k of Object.keys(r.counts)) assert.ok(r.payload.records[k] && r.counts[k] > 0);
  for (const c of r.categories) assert.ok(['age', 'sex'].includes(c) || r.counts[c] > 0, c);
});

test('the hash is the SHA-256 of exactly serialize(payload); any change to the payload changes it', () => {
  const r = b('v4', rec(30)); assert.match(r.payloadHash, /^[0-9a-f]{64}$/);
  assert.strictEqual(r.payloadHash, sha(L.serialize(r.payload))); assert.strictEqual(L.serialize(r.payload), JSON.stringify(r.payload));
  assert.strictEqual(L.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const again = b('v4', rec(30)); assert.strictEqual(again.payloadHash, r.payloadHash, 'same input, same hash');
  assert.notStrictEqual(b('v4', rec(31)).payloadHash, r.payloadHash);
  const t = JSON.parse(L.serialize(r.payload)); t.alias = 'CASE-2'; assert.notStrictEqual(sha(JSON.stringify(t)), r.payloadHash);
});

test('the hash and bytes cover the truncated payload, including the truncated list', () => {
  const r = b('v4', rec(500), { caps: { maxRecords: 20 } });
  assert.strictEqual(r.payloadHash, sha(JSON.stringify(r.payload))); assert.ok(/truncated/.test(JSON.stringify(r.payload)));
  assert.strictEqual(r.bytes, Buffer.byteLength(JSON.stringify(r.payload), 'utf8'));
});

test('result tables: rows are capped per table (first rows kept), noted by table title, hash covers it', () => {
  const rows = Array.from({ length: 120 }, (_, i) => ['CASE-x', 'r' + i, i]);
  const result = { provider: 'case-analytics', runId: 'r1', mode: 'v2', scope: { cases: ['batch:d/p1'], asOf: null }, sections: [{ id: 't', title: 'Big table', kind: 'table', cols: ['a', 'b', 'c'], rows }], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  const r = L.buildPayload({ feature: 'insights', mode: 'v2', result, caps: { maxRecords: 25 } });
  assert.strictEqual(r.payload.sections[0].rows.length, 25); assert.strictEqual(r.payload.sections[0].rows[0][1], 'r0');
  assert.deepStrictEqual(r.payload.truncated, [{ name: 'Big table', sent: 25, of: 120 }]); assert.ok(r.notes.includes('Sent 25 of 120 Big table.'));
  assert.strictEqual(r.payloadHash, sha(JSON.stringify(r.payload)));
  const r2 = L.buildPayload({ feature: 'insights', mode: 'v2', result, caps: { maxRecords: 1000, maxBytes: 1500 } });
  assert.ok(r2.bytes <= 1500 && r2.payload.sections[0].rows.length < 120);
});

test('bad caps are refused with a safe 400: wrong type, out of range, unknown name', () => {
  for (const caps of ['x', [], null, { maxRecords: 0 }, { maxRecords: 1001 }, { maxRecords: 2.5 }, { maxRecords: '5' }, { maxBytes: 999 }, { maxBytes: 500001 }, { maxBytes: NaN }, { maxRecord: 5 }, { sendAll: true }]) {
    assert.throws(() => b('v2', rec(3), { caps }), e => e instanceof L.LlmError && e.status === 400 && e.code === 'LLM_BAD_PAYLOAD', JSON.stringify(caps));
  }
});

test('a cap too small for even an empty payload is refused, not sent over the limit', () => {
  const r = rec(2); r.patient = { ageYears: 50, gender: 'male' };
  assert.doesNotThrow(() => b('v2', r, { caps: { maxBytes: 1000 } }));
  const result = { provider: 'p'.repeat(60), runId: 'r1', mode: 'v2', scope: { cases: ['k/1'], asOf: null }, sections: [{ id: 't', title: 'T'.repeat(190), kind: 'table', cols: ['c'.repeat(90)], rows: [['x']] }], notes: ['n'.repeat(2000)], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  assert.throws(() => L.buildPayload({ feature: 'insights', mode: 'v2', result, caps: { maxBytes: 1000 } }), /raise caps\.maxBytes/);
});

test('capping does not change the input and never calls the network', () => {
  const real = globalThis.fetch; let called = 0; globalThis.fetch = () => { called++; };
  try { const r = rec(300), c = JSON.stringify(r); b('v4', r, { caps: { maxRecords: 5 } }); assert.strictEqual(JSON.stringify(r), c); assert.strictEqual(called, 0); } finally { globalThis.fetch = real; }
});
