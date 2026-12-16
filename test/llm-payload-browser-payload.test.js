'use strict';
// S34.20a: copy of test/llm-payload.test.js run against the browser module llm-payload-browser.js (same cases).
// Checks for row F1b: llm.js buildPayload (what would be sent, reduced by mode). Pure: no network, no model, no database.
const test = require('node:test');
const assert = require('node:assert');
const L = require('../llm-payload-browser'); L.configure({ validateResult: require('../case-analytics').validateResult });  // the page gets its own validator in S34.20c

const REC = {
  patient: { id: 'pat-77', caseKey: 'batch:demo/pat-77', gender: 'female', ageYears: 61.4 },
  conditions: [
    { code: '44054006', system: 'http://snomed.info/sct', display: 'Type 2 diabetes', date: '2020-05-01', status: 'active', note: 'Long narrative about T2D' },
    { code: '38341003', system: 'http://snomed.info/sct', display: 'Hypertension', date: '2019-01-01', status: 'resolved', note: '' },
  ],
  medications: [{ code: '860975', display: 'Metformin', date: '2020-05-02', status: 'active', dosage: '500 mg twice daily', note: 'rx note' }],
  labs: [{ code: '4548-4', system: 'http://loinc.org', display: 'HbA1c', value: 7.1, textValue: null, unit: '%', date: '2021-02-03', flag: 'high' }, { code: null, display: 'Free text lab', value: null, textValue: 'positive', unit: null, date: null, flag: null }],
  procedures: [{ code: '71651007', display: 'Mammography', date: '2018-06-06', note: '' }],
  encounters: [{ class: 'IMP', type: 'Inpatient stay', reason: 'Chest pain', start: '2021-01-01', end: '2021-01-04', status: 'finished' }],
  allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'mild' }],
  immunizations: [{ code: '140', display: 'Influenza vaccine', date: '2022-10-10' }],
};
const build = (mode, extra = {}) => L.buildPayload({ feature: 'case-summary', mode, caseRecord: REC, ...extra });
const text = x => JSON.stringify(x.payload);

test('V1 sends text only: no codes, no dates, no numbers, no narratives by default', () => {
  const t = text(build('v1'));
  assert.ok(/Type 2 diabetes/.test(t) && /Metformin/.test(t) && /Penicillin/.test(t) && /Inpatient stay/.test(t));
  assert.ok(!/44054006|860975|4548-4|snomed|loinc|IMP/.test(t), 'no codes');
  assert.ok(!/20\d\d-\d\d-\d\d/.test(t), 'no dates');
  assert.ok(!/7\.1|Long narrative|rx note/.test(t), 'no lab number, no narrative');
});

test('V1 adds narratives only when narratives is exactly true, and only for conditions, medications, procedures', () => {
  assert.ok(/Long narrative/.test(text(build('v1', { narratives: true }))));
  assert.ok(!/Long narrative/.test(text(build('v1', { narratives: 'yes' }))));
  assert.ok(!/Long narrative/.test(text(build('v2', { narratives: true }))), 'V2 never carries text narratives');
  assert.ok(!/Long narrative/.test(text(build('v4', { narratives: true }))));
});

test('V2 sends codes, values and units but no dates, no display text, no narratives', () => {
  const b = build('v2'), t = text(b);
  assert.ok(/44054006/.test(t) && /4548-4/.test(t) && /"value":7.1/.test(t) && /"flag":"high"/.test(t) && /"class":"IMP"/.test(t));
  assert.ok(!/20\d\d-\d\d-\d\d/.test(t), 'no dates');
  assert.ok(!/Type 2 diabetes|Metformin|Penicillin|Long narrative|positive|Chest pain/.test(t), 'no names or free text');
  assert.ok(!/"status"/.test(t), 'status is V4 only');
});

test('V4 sends codes with dates and status', () => {
  const t = text(build('v4'));
  assert.ok(/2020-05-01/.test(t) && /2021-02-03/.test(t) && /"start":"2021-01-01"/.test(t) && /"end":"2021-01-04"/.test(t) && /"status":"resolved"/.test(t));
  assert.ok(!/Type 2 diabetes|Metformin|Penicillin|Free text lab|positive/.test(t), 'V4 is codes with dates, not text');
});

test('V1 and V2 do not leak date order: records are sorted by content; V4 keeps the source order', () => {
  const codes = x => x.payload.records.conditions.map(c => c.code);
  assert.deepStrictEqual(codes(build('v2')), ['38341003', '44054006']);   // the source lists 44054006 first
  assert.deepStrictEqual(codes(build('v4')), ['44054006', '38341003']);
});

test('identifiers never get in: no patient id, case key, batch name; age is a whole number; alias is used', () => {
  for (const m of ['v1', 'v2', 'v4']) {
    const b = build(m, { alias: 'CASE-3' }), t = JSON.stringify(b);
    assert.ok(!/pat-77|batch:demo|demo/.test(t), m);
    assert.strictEqual(b.payload.alias, 'CASE-3'); assert.strictEqual(b.payload.age, 61); assert.strictEqual(b.payload.sex, 'female');
  }
  const odd = { ...REC, patient: { id: 'x', name: 'Jane Doe', birthDate: '1960-01-01', ageYears: null, gender: null }, conditions: [{ code: '1', name: 'Jane Doe', mrn: 'M123', date: '2020-01-01' }] };
  const t = JSON.stringify(L.buildPayload({ feature: 'case-ask', mode: 'v4', caseRecord: odd }));
  assert.ok(!/Jane|M123|1960/.test(t) && !/"age"|"sex"/.test(t), 'only whitelisted fields are copied');
});

test('records with nothing to send in the mode are dropped and counted in notes; counts and categories follow what is sent', () => {
  const rec = { patient: { ageYears: 40, gender: 'male' }, conditions: [{ display: 'Asthma' }, { code: '195967001' }], allergies: [{ substance: 'Nuts' }] };
  const b1 = L.buildPayload({ feature: 'case-ask', mode: 'v1', caseRecord: rec });
  assert.deepStrictEqual(b1.counts, { conditions: 1, allergies: 1 });
  assert.ok(b1.notes.some(n => /1 conditions record had nothing to send in V1/.test(n)));
  assert.deepStrictEqual(b1.categories, ['age', 'sex', 'conditions', 'allergies']);
  const b2 = L.buildPayload({ feature: 'case-ask', mode: 'v2', caseRecord: rec });
  assert.deepStrictEqual(b2.counts, { conditions: 1 });
  assert.ok(b2.notes.some(n => /1 allergies record had nothing/.test(n)));
});

test('bad input is refused with a safe 400: feature, mode (V3, V5, unknown), alias, missing record', () => {
  const ok = { feature: 'case-summary', mode: 'v2', caseRecord: REC };
  for (const bad of [{ feature: 'nope' }, { feature: undefined }, { feature: '__proto__' }, { mode: 'v3' }, { mode: 'v5' }, { mode: 'V2' }, { mode: undefined }, { alias: 'p1' }, { alias: 'CASE-0' }, { alias: 'CASE-1 ' }, { caseRecord: null }]) {
    assert.throws(() => L.buildPayload({ ...ok, ...bad }), e => e instanceof L.LlmError && e.status === 400 && e.code === 'LLM_BAD_PAYLOAD', JSON.stringify(bad));
  }
  assert.throws(() => L.buildPayload(), /feature must be one of/);
});

// ---- features built from a Result ----
const RESULT = (mode, extra = {}) => ({
  provider: 'case-analytics', runId: 'r1', mode, scope: { cases: ['batch:demo/pat-77', 'batch:demo/pat-78'], asOf: null },
  sections: [
    { id: 't1', title: 'Problems for batch:demo/pat-77', kind: 'table', cols: ['Case', 'Code', 'Records'], rows: [['batch:demo/pat-77', '44054006', 2], ['batch:demo/pat-78', '38341003', 1]] },
    { id: 's1', title: 'Summary', kind: 'text', text: 'free text that stays here' },
    { id: 'c1', title: 'Chart', kind: 'series' },
  ],
  notes: ['pat-78 has no dates'], evidence: [{ resource: 'Condition', id: 'c-1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, ...extra,
});

test('result features: only tables are sent; case keys and bare ids become aliases; evidence ids are not sent', () => {
  for (const f of ['insights', 'next-steps', 'explorer']) {
    const b = L.buildPayload({ feature: f, mode: 'v2', result: RESULT('v2') }), t = JSON.stringify(b.payload);
    assert.ok(!/pat-77|pat-78|batch:demo|c-1|free text/.test(t), f);
    assert.deepStrictEqual(b.payload.sections[0].rows, [['CASE-1', '44054006', 2], ['CASE-2', '38341003', 1]]);
    assert.strictEqual(b.payload.sections.length, 1); assert.strictEqual(b.payload.cases, 2); assert.deepStrictEqual(b.payload.notes, ['CASE-2 has no dates']);
    assert.deepStrictEqual(b.categories, ['result tables']); assert.ok(b.notes[0].startsWith('2 sections that are not tables'));
  }
});

test('result features: the result must be a valid Result in the same mode as asked', () => {
  assert.throws(() => L.buildPayload({ feature: 'insights', mode: 'v2', result: RESULT('v4') }), /run in V4, so it cannot be sent as V2/);
  assert.throws(() => L.buildPayload({ feature: 'insights', mode: 'v2', result: { ...RESULT('v2'), sections: 'x' } }), /not a valid Result/);
  assert.throws(() => L.buildPayload({ feature: 'insights', mode: 'v3', result: RESULT('v2') }), /not offered/);
  assert.throws(() => L.buildPayload({ feature: 'insights', mode: 'v2' }), /not a valid Result/);
});

test('builder only builds: it does not call fetch and does not change its input', () => {
  const real = globalThis.fetch; let called = 0; globalThis.fetch = () => { called++; };
  try { const copy = JSON.stringify(REC); build('v4'); build('v1', { narratives: true }); assert.strictEqual(JSON.stringify(REC), copy); assert.strictEqual(called, 0); } finally { globalThis.fetch = real; }
});
