'use strict';
// S34.20a: copy of test/llm-deid.test.js run against the browser module llm-payload-browser.js (same cases).
// Checks for row F1c: llm.js de-identification in buildPayload (scrubbed text, date shift, identifiers). Pure: no network, no model, no database.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../llm-payload-browser'); L.configure({ validateResult: require('../case-analytics').validateResult });  // the page gets its own validator in S34.20c

const REC = {
  patient: { id: 'pat-77', caseKey: 'batch:demo/pat-77', gender: 'female', ageYears: 61 },
  conditions: [{ code: '44054006', display: 'Type 2 diabetes', date: '2020-05-01', status: 'active', note: 'Seen 2020-05-01 and 3/4/2021. Call 555 123 4567 or jane@example.org. MRN: A99812. File 12345678. Patient pat-77 stable.' }],
  medications: [{ code: '860975', display: 'Metformin', date: '2020-05-10', status: 'active', dosage: '500 mg twice daily' }],
  labs: [{ code: '4548-4', display: 'HbA1c', value: 7.1, unit: '%', date: '2021-02-03' }],
  encounters: [{ class: 'IMP', start: '2021-01-01', end: '2021-01-04', status: 'finished' }],
};
const b = (mode, o = {}) => L.buildPayload({ feature: 'case-summary', mode, caseRecord: REC, ...o });
const dates = x => JSON.stringify(x.payload).match(/\d{4}-\d{2}-\d{2}/g) || [];
const days = (a, c) => Math.round((Date.parse(c) - Date.parse(a)) / 864e5);

test('V1 narratives are scrubbed of dates, phone, e-mail, long numbers, MRN and the case ids', () => {
  const t = JSON.stringify(b('v1', { narratives: true }).payload);
  assert.ok(!/2020|2021|555|jane@|example\.org|A99812|12345678|pat-77/.test(t), t);
  assert.ok(/Type 2 diabetes/.test(t) && /Patient \[removed\] stable/.test(t), 'the rest of the text stays');
  assert.ok(/500 mg twice daily/.test(t), 'short numbers such as a dose stay');
});

test('V1 scrub is counted in the notes, and the names warning is always there', () => {
  const r = b('v1', { narratives: true });
  assert.ok(r.notes.some(n => /identifier-like pieces/.test(n)) && r.notes.some(n => /Names in free text/.test(n)));
  assert.ok(!b('v2').notes.some(n => /Names in free text/.test(n)));
});

test('extra identifiers are removed from text, longest first; a one-letter identifier is ignored', () => {
  const rec = { ...REC, conditions: [{ display: 'Dr Smith Jones reviewed; Smith agrees' }] };
  const t = JSON.stringify(L.buildPayload({ feature: 'case-ask', mode: 'v1', caseRecord: rec, identifiers: ['Smith', 'Smith Jones', 'r'] }).payload);
  assert.ok(!/Smith|Jones/.test(t) && /reviewed/.test(t));
  assert.throws(() => L.buildPayload({ feature: 'case-ask', mode: 'v1', caseRecord: REC, identifiers: 'Smith' }), e => e.status === 400);
  assert.throws(() => L.buildPayload({ feature: 'case-ask', mode: 'v1', caseRecord: REC, identifiers: [5] }), e => e.status === 400);
});

test('date shift moves every V4 date by the same offset, so intervals stay', () => {
  const plain = b('v4'), s = b('v4', { dateShift: true, offsetDays: 100 }), p = plain.payload.records, q = s.payload.records;
  assert.strictEqual(q.conditions[0].date, '2020-08-09'); assert.strictEqual(q.encounters[0].start, '2021-04-11'); assert.strictEqual(q.encounters[0].end, '2021-04-14');
  assert.strictEqual(days(q.conditions[0].date, q.labs[0].date), days(p.conditions[0].date, p.labs[0].date));
  assert.strictEqual(days(q.encounters[0].start, q.encounters[0].end), 3);
  assert.ok(!dates(s).some(d => dates(plain).includes(d)), 'no original date is left');
  assert.deepStrictEqual(b('v4', { dateShift: true, offsetDays: -100 }).payload.records.encounters[0].start, '2020-09-23');
});

test('date shift handles month ends and leap days; an unreal date is dropped and counted, not sent', () => {
  const rec = { patient: {}, conditions: [{ code: '1', date: '2020-02-29' }, { code: '2', date: '2020-02-30' }, { code: '3', date: 'soon' }] };
  const r = L.buildPayload({ feature: 'case-ask', mode: 'v4', caseRecord: rec, dateShift: true, offsetDays: 366 });
  assert.deepStrictEqual(r.payload.records.conditions.map(c => [c.code, c.date]), [['1', '2021-03-01'], ['2', undefined], ['3', undefined]]);
  assert.ok(r.notes.some(n => /2 dates that could not be shifted/.test(n)));
});

test('the random offset is 30 to 3650 days, differs between calls over time, and never appears in the payload, JSON or notes', () => {
  const seen = new Set();
  for (let i = 0; i < 40; i++) { const r = b('v4', { dateShift: true }); assert.ok(Math.abs(r.shiftDays) >= 30 && Math.abs(r.shiftDays) <= 3650 && Number.isInteger(r.shiftDays)); seen.add(r.shiftDays); assert.ok(!('shiftDays' in JSON.parse(JSON.stringify(r)))); assert.ok(!Object.keys(r).includes('shiftDays')); }
  assert.ok(seen.size > 10, 'offsets are random');
  const r = b('v4', { dateShift: true, offsetDays: 777 }); assert.strictEqual(r.shiftDays, 777); assert.ok(!/777/.test(JSON.stringify(r)));
  assert.strictEqual(b('v4').shiftDays, null, 'no shift unless asked for');
  assert.strictEqual(b('v4', { dateShift: 'yes' }).shiftDays, null, 'only exactly true turns it on');
});

test('date shift needs V4: in V1 and V2 it changes nothing and says so', () => {
  for (const m of ['v1', 'v2']) { const r = b(m, { dateShift: true, offsetDays: 100 }); assert.strictEqual(r.shiftDays, null); assert.deepStrictEqual(r.payload, b(m).payload); assert.ok(r.notes.some(n => /sends no dates/.test(n))); }
});

test('bad offsetDays is refused: 0, fraction, too large, text', () => {
  for (const o of [0, 1.5, 3651, -3651, '100', NaN]) assert.throws(() => b('v4', { dateShift: true, offsetDays: o }), e => e.status === 400 && e.code === 'LLM_BAD_PAYLOAD', String(o));
});

test('V2 and V4 still carry no identifiers or free text after F1c', () => {
  for (const m of ['v2', 'v4']) { const t = JSON.stringify(b(m, { narratives: true, dateShift: true, offsetDays: 50 }).payload); assert.ok(!/pat-77|jane@|555|Seen|Metformin|Type 2/.test(t), m); }
  assert.ok(!dates(b('v2')).length, 'V2 has no dates');
});

// ---- Result features ----
const RESULT = (mode, extra = {}) => ({ provider: 'case-analytics', runId: 'r1', mode, scope: { cases: ['batch:demo/pat-77'], asOf: '2021-06-01' },
  sections: [{ id: 't1', title: 'Events', kind: 'table', cols: ['Case', 'What', 'Date'], rows: [['batch:demo/pat-77', 'Admission', '2021-01-01'], ['batch:demo/pat-77', 'Visit 2021-02-03 by Dr Smith', '2021-02-03']] }],
  notes: ['Cut at 2021-06-01'], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, ...extra });
const rb = (mode, o = {}) => L.buildPayload({ feature: 'insights', mode, result: RESULT(mode), ...o });

test('result V4: dates in cells, text and notes shift together; names given as identifiers are removed', () => {
  const r = rb('v4', { dateShift: true, offsetDays: 10, identifiers: ['Dr Smith'] }), t = JSON.stringify(r.payload);
  assert.deepStrictEqual(r.payload.sections[0].rows[0], ['CASE-1', 'Admission', '2021-01-11']);
  assert.strictEqual(r.payload.sections[0].rows[1][1], 'Visit 2021-02-13 by [removed]'); assert.deepStrictEqual(r.payload.notes, ['Cut at 2021-06-11']);
  assert.ok(!/2021-01-01|2021-02-03|Smith|pat-77/.test(t));
});

test('result V1: dates in text are scrubbed; V2 keeps cell values as they are (codes are not scrubbed)', () => {
  const t1 = JSON.stringify(rb('v1').payload); assert.ok(!/2021/.test(t1));
  const res = RESULT('v2'); res.sections[0].rows = [['batch:demo/pat-77', '44054006', 12345678]];
  assert.strictEqual(L.buildPayload({ feature: 'insights', mode: 'v2', result: res }).payload.sections[0].rows[0][1], '44054006');
});

test('builder with F1c options still only builds: no fetch, input unchanged', () => {
  const real = globalThis.fetch; let called = 0; globalThis.fetch = () => { called++; };
  try { const c = JSON.stringify(REC); b('v4', { dateShift: true }); b('v1', { narratives: true, identifiers: ['x1'] }); assert.strictEqual(JSON.stringify(REC), c); assert.strictEqual(called, 0); } finally { globalThis.fetch = real; }
});

test('an impossible date such as month 13 is dropped by date shifting, not a crash', () => {
  const { buildPayload } = require('../llm-payload-browser');
  const out = buildPayload({ feature: 'case-summary', mode: 'v4', dateShift: true, offsetDays: 10, caseRecord: { patient: { id: 'p1' }, conditions: [{ code: '1', date: '2020-13-40' }] } });
  assert.ok(!JSON.stringify(out.payload).includes('2020-13-40')); assert.ok(out.notes.some(n => /could not be shifted/.test(n)));
});
