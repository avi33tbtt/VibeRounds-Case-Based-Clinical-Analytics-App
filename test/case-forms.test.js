// A1: a VCEI form filled from records; the rule results must match VCEI's own test patients. No database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseForm, fill } = require('../case-forms');

const dir = path.join(__dirname, 'fixtures/vcei-dm2');
const form = parseForm({ manifest: { id: 'dm2-monitoring', files: [{ path: 'questionnaire.json', role: 'questionnaire' }, { path: 'rules.json', role: 'rules' }] },
  files: { 'questionnaire.json': fs.readFileSync(`${dir}/questionnaire.json`), 'rules.json': fs.readFileSync(`${dir}/rules.json`) } });
const res = fs.readFileSync(`${dir}/patients.ndjson`, 'utf8').trim().split('\n').map(JSON.parse);
const rowsOf = id => res.filter(r => r.resourceType === 'Observation' && r.subject.reference === `Patient/${id}`).flatMap(r =>
  (r.component || [r]).map(c => ({ code: c.code.coding[0].code, code_system: 'LOINC', unit: c.valueQuantity?.code, value: c.valueQuantity?.value ?? null, day: (r.effectiveDateTime || '').slice(0, 10) || null })))
  .sort((a, b) => String(b.day).localeCompare(String(a.day)));

test('rule results match the VCEI expected results', () => {
  const expected = JSON.parse(fs.readFileSync(`${dir}/expected.json`));
  const got = {};
  for (const p of res.filter(r => r.resourceType === 'Patient')) for (const r of fill(form, rowsOf(p.id)).rules)
    ((got[r.id] ||= { fired: [], clear: [], noData: [], unitDiffers: [], notANumber: [] })[r.status] ||= []).push(p.id);
  assert.deepStrictEqual(got, expected);
});

test('history is newest first; a field with nothing is empty', () => {
  const rows = [['2026-02-01', 8], ['2025-01-01', 7]].map(([day, value]) => ({ code: '4548-4', code_system: 'LOINC', unit: '%', value, day }));
  const f = fill(form, rows).fields;
  assert.deepStrictEqual(f[0].history.map(h => h.value), [8, 7]);
  assert.strictEqual(f[1].total, 0);
  assert.strictEqual(f.length, 10);
});
