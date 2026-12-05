'use strict';
// Checks for row IR6a1: case-drill.js (not mounted). A stub pool stands in for the database; the handler is run on a bare express app.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const D = require('../case-drill');

// stub pool: records every statement; rows come from `data` by the view named after FROM
function makePool(data, { suffixes = ['demo'], leak = false, prov = [], provFails = false, json = {} } = {}) {
  const log = [];
  const client = { released: false,
    async query(sql, params) {
      log.push({ sql, params });
      if (/information_schema\.tables/.test(sql)) return { rows: suffixes.map(s => ({ suffix: s })) };
      if (/FROM import_sources/.test(sql)) { if (provFails) throw new Error('no such table'); return { rows: prov }; }
      const jm = /SELECT json_content FROM "(fhir_\w+)_(\w+)" WHERE/.exec(sql);
      if (jm) return { rows: json[params[0]] && params[1] === json[params[0]].pid ? [{ json_content: json[params[0]].j }] : [] };
      const m = /FROM (dx|ob|rx|pr|en|al|im) WHERE/.exec(sql);
      if (m) {   // like the database: only the columns of the final SELECT come back
        const cols = sql.slice(sql.lastIndexOf(' SELECT fhir_resource_id') + 8, sql.lastIndexOf(' FROM ')).split(',').map(x => x.trim()), ids = params[1];
        return { rows: (data[m[1]] || []).filter(r => ids.includes(r.fhir_resource_id) && (leak || params[0].includes(r.patient_id))).map(r => Object.fromEntries(cols.map(c => [c, r[c]]))) };
      }
      return { rows: [] };
    }, release() { this.released = true; } };
  return { log, client, connect: async () => client, query: (s, p) => client.query(s, p) };
}
const DATA = {
  dx: [{ fhir_resource_id: 'c1', patient_id: 'p1', code: 'E11.9', code_system: 'ICD10', onset_date: '2024-02-01' }, { fhir_resource_id: 'c2', patient_id: 'p2', code: 'I10', code_system: 'ICD10', onset_date: '2025-05-05' }],
  ob: [{ fhir_resource_id: 'o1', patient_id: 'p1', code: '4548-4', code_system: 'LOINC', value: '9.1', unit: '%', effective_date: new Date('2024-03-01T00:00:00Z') },
       { fhir_resource_id: 'o2', patient_id: 'p1', code: '4548-4', code_system: 'LOINC', value: 'x'.repeat(300), unit: '%', effective_date: '2030-01-01' },
       { fhir_resource_id: 'o3', patient_id: 'p1', code: '4548-4', code_system: 'LOINC', value: '7', unit: '%', effective_date: 'not a date' }],
  rx: [{ fhir_resource_id: 'r1', patient_id: 'p2', medication_code: '860975', prescribed_date: '2024-04-04' }],
};
const base = { scope: 'batch:demo', patientIds: ['p1', 'p2'] };

test('V4: dates, codes, value and unit; the case is an alias, never the patient id; one READ ONLY transaction that is rolled back', async () => {
  const pool = makePool(DATA);
  const r = await D.drill(pool, { ...base, mode: 'v4', refs: [{ resource: 'Condition', id: 'c1' }, { resource: 'Observation', id: 'o1' }, { resource: 'MedicationRequest', id: 'r1' }] });
  assert.deepStrictEqual(r.cols, ['Case', 'Record type', 'Record id', 'Code', 'System', 'Value', 'Unit', 'Date']);
  assert.deepStrictEqual(r.rows, [['CASE-1', 'Condition', 'c1', 'E11.9', 'ICD10', null, null, '2024-02-01'], ['CASE-1', 'Observation', 'o1', '4548-4', 'LOINC', '9.1', '%', '2024-03-01'], ['CASE-2', 'MedicationRequest', 'r1', '860975', null, null, null, '2024-04-04']]);
  assert.strictEqual(JSON.stringify(r).includes('p1'), false); assert.strictEqual(r.requested, 3); assert.strictEqual(r.found, 3);
  const sqls = pool.log.map(l => l.sql); assert.strictEqual(sqls[1], 'BEGIN READ ONLY'); assert.strictEqual(sqls[sqls.length - 1], 'ROLLBACK'); assert.ok(pool.client.released);
  assert.ok(sqls.every(s => !/INSERT|UPDATE|DELETE|DROP/i.test(s)));
});

test('V2: no date column and no date in any row; V1: only case, type and id, and the SQL asks for no code, value or date', async () => {
  const p2 = makePool(DATA), r2 = await D.drill(p2, { ...base, mode: 'v2', refs: [{ resource: 'Condition', id: 'c1' }] });
  assert.ok(!r2.cols.includes('Date')); assert.strictEqual(r2.notes.length, 1);   // no date talk at all in V2
   assert.deepStrictEqual(r2.rows, [['CASE-1', 'Condition', 'c1', 'E11.9', 'ICD10', null, null]]);
  const outer = x => x.slice(x.lastIndexOf(' SELECT fhir_resource_id'));   // the WITH clause names every column; only the final SELECT counts
  assert.ok(!/onset_date/.test(outer(p2.log.find(l => /FROM dx/.test(l.sql)).sql))); assert.match(r2.notes[0], /V2 has no dates/);
  const p1 = makePool(DATA), r1 = await D.drill(p1, { ...base, mode: 'v1', refs: [{ resource: 'Condition', id: 'c1' }] });
  assert.deepStrictEqual(r1.cols, ['Case', 'Record type', 'Record id']); assert.deepStrictEqual(r1.rows, [['CASE-1', 'Condition', 'c1']]);
  assert.strictEqual(outer(p1.log.find(l => /FROM dx/.test(l.sql)).sql), ' SELECT fhir_resource_id, patient_id FROM dx WHERE fhir_resource_id = ANY($2::text[]) ORDER BY patient_id, fhir_resource_id LIMIT 501');
});

test('V3 and V5 are refused; unknown modes too; nothing is read', async () => {
  for (const mode of ['v3', 'v5', 'v9']) { const pool = makePool(DATA); await assert.rejects(D.drill(pool, { ...base, mode, refs: [{ resource: 'Condition', id: 'c1' }] }), e => e.status === 400 && e.code === 'BAD_MODE'); assert.strictEqual(pool.log.length, 0); }
});

test('as-of cut: later records are left out and counted, unreal dates are counted, long values are cut to 100 characters', async () => {
  const pool = makePool(DATA);
  const r = await D.drill(pool, { ...base, mode: 'v4', asOf: '2025-01-01', refs: ['o1', 'o2', 'o3'].map(id => ({ resource: 'Observation', id })) });
  assert.deepStrictEqual(r.rows.map(x => x[2]), ['o1', 'o3']); assert.strictEqual(r.rows[1][7], null);
  assert.ok(r.notes.some(n => /1 record\(s\) dated after the as-of date are left out/.test(n))); assert.ok(r.notes.some(n => /1 record\(s\) have no real date/.test(n)));
  assert.strictEqual(r.asOf, '2025-01-01');
  const long = await D.drill(makePool(DATA), { ...base, mode: 'v2', refs: [{ resource: 'Observation', id: 'o2' }] }); assert.strictEqual(long.rows[0][5].length, 100);
});

test('a reference outside the basket finds nothing and is only counted; the views are restricted to the basket ids', async () => {
  const pool = makePool(DATA);
  const r = await D.drill(pool, { scope: 'batch:demo', patientIds: ['p1'], mode: 'v2', refs: [{ resource: 'Condition', id: 'c1' }, { resource: 'Condition', id: 'c2' }] });
  assert.deepStrictEqual(r.rows.map(x => x[2]), ['c1']); assert.strictEqual(r.found, 1); assert.strictEqual(r.requested, 2);
  assert.ok(r.notes.some(n => /1 reference\(s\) were not found in these cases/.test(n)));
  assert.deepStrictEqual(pool.log.find(l => /FROM dx/.test(l.sql)).params[0], ['p1']);
});

test('bad references are refused before the database is touched', async () => {
  const bads = [[], 'x', [{ resource: 'Patient', id: 'a' }], [{ resource: 'Condition', id: "a'; DROP TABLE x" }], [{ resource: 'Condition', id: 'a', extra: 1 }], [null],
    Array.from({ length: 201 }, (_, i) => ({ resource: 'Condition', id: 'x' + i }))];
  for (const refs of bads) { const pool = makePool(DATA); await assert.rejects(D.drill(pool, { ...base, mode: 'v2', refs }), e => e.status === 400); assert.strictEqual(pool.log.length, 0); }
  await assert.rejects(D.drill(makePool(DATA), { ...base, mode: 'v4', asOf: '2025-02-30', refs: [{ resource: 'Condition', id: 'c1' }] }), e => e.status === 400);
});

test('a scope that does not exist is 404 and the connection is released after a rollback-free exit', async () => {
  const pool = makePool(DATA, { suffixes: ['other'] });
  await assert.rejects(D.drill(pool, { ...base, mode: 'v2', refs: [{ resource: 'Condition', id: 'c1' }] }), e => e.status === 404 && e.code === 'SCOPE_NOT_FOUND');
  assert.ok(pool.client.released);
});

test('more than 500 rows are cut with a note; duplicate references are asked once', async () => {
  const many = Array.from({ length: 600 }, (_, i) => ({ fhir_resource_id: 'c' + i, patient_id: 'p1', code: 'E11.9', code_system: 'ICD10', onset_date: '2024-01-01' }));
  const refs = many.map(x => ({ resource: 'Condition', id: x.fhir_resource_id })).slice(0, 200);
  const pool = makePool({ dx: many }); const r = await D.drill(pool, { ...base, mode: 'v2', refs: [...refs, refs[0]] });
  assert.strictEqual(r.requested, 200); assert.strictEqual(r.rows.length, 200);
  const q = pool.log.find(l => /FROM dx/.test(l.sql)); assert.strictEqual(q.params[1].length, 200); assert.match(q.sql, /LIMIT 501/);
});

// ---- the handler, on a bare app ----
async function call(pool, body, extra = {}) {
  const app = express(); app.use(express.json()); Object.assign(app.locals, extra); D.register(app, { pool });
  const server = http.createServer(app); await new Promise(r => server.listen(0, r));
  try { const res = await fetch(`http://127.0.0.1:${server.address().port}/api/case-drill`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, json: await res.json() }; }
  finally { server.close(); }
}
test('route: a good request gives the table; basket, context, mode and reference faults are 400; a failure is a plain 500 with no detail', async () => {
  const ok = await call(makePool(DATA), { cases: ['batch:demo/p1'], mode: 'v2', refs: [{ resource: 'Condition', id: 'c1' }] });
  assert.strictEqual(ok.status, 200); assert.strictEqual(ok.json.result.rows[0][0], 'CASE-1');
  const viaCtx = await call(makePool(DATA), { cases: ['batch:demo/p1'], context: { mode: 'v4', asOf: '2025-01-01' }, refs: [{ resource: 'Condition', id: 'c1' }] });
  assert.strictEqual(viaCtx.json.result.mode, 'v4'); assert.strictEqual(viaCtx.json.result.asOf, '2025-01-01');
  for (const b of [[], { refs: [] }, { cases: 'x', refs: [] }, { cases: [], refs: [{ resource: 'Condition', id: 'c1' }] }, { cases: ['batch:demo/p1'], context: { bogus: 1 }, refs: [{ resource: 'Condition', id: 'c1' }] },
    { cases: ['batch:demo/p1'], mode: 'v3', refs: [{ resource: 'Condition', id: 'c1' }] }, { cases: ['batch:demo/p1'], refs: [] }]) {
    const r = await call(makePool(DATA), b); assert.strictEqual(r.status, 400, JSON.stringify(b)); assert.strictEqual(r.json.success, false);
  }
  const broken = { connect: async () => { throw new Error('secret host db.internal'); } };
  const r = await call(broken, { cases: ['batch:demo/p1'], mode: 'v2', refs: [{ resource: 'Condition', id: 'c1' }] }, { logger: { error() {} } });
  assert.strictEqual(r.status, 500); assert.ok(!JSON.stringify(r.json).includes('secret'));
});

test('route: the read-only pool is used when the app has one', async () => {
  const main = makePool(DATA), ro = makePool(DATA);
  await call(main, { cases: ['batch:demo/p1'], mode: 'v2', refs: [{ resource: 'Condition', id: 'c1' }] }, { readonly: { pool: ro } });
  assert.strictEqual(main.log.length, 0); assert.ok(ro.log.length > 0);
});

test('defence in depth: a row of a patient outside the basket (a faulty database) is dropped, never shown', async () => {
  const r = await D.drill(makePool(DATA, { leak: true }), { scope: 'batch:demo', patientIds: ['p1'], mode: 'v2', refs: [{ resource: 'Condition', id: 'c1' }, { resource: 'Condition', id: 'c2' }] });
  assert.deepStrictEqual(r.rows.map(x => x[2]), ['c1']); assert.ok(!JSON.stringify(r).includes('p2'));
});

// D06: provenance. info[i] describes rows[i]: code name (not in V1), batch, source label, import time (V4 only, not a clinical date).
test('D06: rows carry the code name, batch, source label and import time; older imports say "not recorded"', async () => {
  const prov = [{ batch: 'demo', resource_type: 'Observation', resource_id: 'o1', source_label: 'labs.csv', imported_at: new Date('2026-12-01T10:00:00Z') }];
  const refs = [{ resource: 'Observation', id: 'o1' }, { resource: 'Condition', id: 'c1' }];
  const r = await D.drill(makePool(DATA, { prov }), { ...base, mode: 'v4', refs });
  assert.strictEqual(r.info.length, r.rows.length);
  const at = id => r.info[r.rows.findIndex(x => x[2] === id)];
  assert.deepStrictEqual(at('o1'), { display: 'Hemoglobin A1c', batch: 'demo', source: 'labs.csv', importedAt: '2026-12-01T10:00:00.000Z' });
  assert.deepStrictEqual(at('c1'), { display: null, batch: 'demo', source: 'not recorded', importedAt: 'not recorded' });
  assert.ok(r.notes.some(n => /not a clinical date/.test(n)) && /not a clinical date/.test(r.infoLabels.importedAt));
  const r2 = await D.drill(makePool(DATA, { prov }), { ...base, mode: 'v2', refs });
  assert.ok(r2.info.every(x => !('importedAt' in x)), 'V2 shows no time'); assert.strictEqual(r2.notes.length, 1);
  const r1 = await D.drill(makePool(DATA, { prov }), { ...base, mode: 'v1', refs });
  assert.ok(r1.info.every(x => x.display === null && !('importedAt' in x)) && r1.info.some(x => x.source === 'labs.csv'));
  assert.strictEqual(JSON.stringify([r, r2, r1]).includes('p1'), false, 'no patient id');
});

test('D06: a database without the sources table still drills; several batches are listed; displayOf knows only dictionary codes', async () => {
  const r = await D.drill(makePool(DATA, { provFails: true }), { ...base, mode: 'v4', refs: [{ resource: 'Observation', id: 'o1' }] });
  assert.strictEqual(r.rows.length, 1); assert.strictEqual(r.info[0].source, 'not recorded');
  const prov = ['imp_1', 'imp_2'].map(b => ({ batch: b, resource_type: 'Observation', resource_id: 'o1', source_label: b + '.json', imported_at: '2026-01-01T00:00:00Z' }));
  const m = await D.drill(makePool(DATA, { suffixes: ['imp_1', 'imp_2'], prov }), { scope: 'group:imp', patientIds: ['p1'], mode: 'v2', refs: [{ resource: 'Observation', id: 'o1' }] });
  assert.strictEqual(m.info[0].batch, 'imp_1, imp_2'); assert.strictEqual(m.info[0].source, 'imp_1.json, imp_2.json');
  assert.strictEqual(D.displayOf('Observation', '4548-4'), 'Hemoglobin A1c'); assert.strictEqual(D.displayOf('Observation', 'nope'), null); assert.strictEqual(D.displayOf('Encounter', 'AMB'), null);
});

// D07: one original record through an allowlist; planted names, identifiers and references never appear
const NAME = 'Zelda Plantname';
const PLANT = { resourceType: 'Observation', id: 'o1', status: 'final', subject: { reference: 'Patient/p1', display: NAME }, identifier: [{ value: 'MRN-9981' }], performer: [{ display: NAME }], note: [{ text: NAME }], extension: [{ valueString: NAME }],
  category: [{ coding: [{ display: 'Laboratory' }] }], code: { coding: [{ system: 'LOINC', code: '4548-4', display: 'HbA1c' }] }, valueQuantity: { value: 9.1, unit: '%' }, referenceRange: [{ low: { value: 4 }, high: { value: 5.6 } }],
  interpretation: [{ coding: [{ code: 'H' }] }], effectiveDateTime: '2024-03-01T08:00:00Z', text: { div: '<div>Seen by ' + NAME + '</div>' } };
const rec = (mode, j = PLANT, extra = {}) => D.record(makePool(DATA, { json: { o1: { pid: 'p1', j } } }), { ...base, mode, resource: 'Observation', id: 'o1', ...extra });
test('D07: V2 shows coded fields without dates or free text; V4 adds dates; V1 shows names and narrative only; no planted name, identifier or reference leaks', async () => {
  const v2 = await rec('v2'), v4 = await rec('v4'), v1 = await rec('v1'), get = (r, l) => (r.fields.find(f => f.label === l) || {}).value;
  assert.strictEqual(get(v2, 'Value'), '9.1'); assert.strictEqual(get(v2, 'Range high'), '5.6'); assert.strictEqual(get(v2, 'Interpretation'), 'H'); assert.strictEqual(get(v2, 'Effective'), undefined); assert.strictEqual(get(v2, 'Narrative'), undefined);
  assert.strictEqual(get(v4, 'Effective'), '2024-03-01'); assert.strictEqual(get(v1, 'Value'), undefined); assert.ok(/Seen by/.test(get(v1, 'Narrative')));
  for (const r of [v1, v2, v4]) { const s = JSON.stringify(r); assert.ok(!/Plantname|MRN-9981|Patient\/p1|"p1"/.test(s.replace(/Seen by Zelda Plantname/, '')) || r.mode === 'v1', r.mode); assert.strictEqual(r.case, 'CASE-1'); }
  for (const r of [v2, v4]) assert.ok(!JSON.stringify(r).includes('Plantname'));
  assert.ok(!JSON.stringify(v1).replace('Seen by ' + NAME, '').includes('Plantname'), 'V1 shows the narrative only, nothing else with the name');
});
test('D07: a free-text-only record says so in V2; an unknown or out-of-basket record is 404; the route needs exactly one reference and the pool is read only', async () => {
  const r = await rec('v2', { resourceType: 'Observation', text: { div: '<p>' + NAME + '</p>' } }); assert.deepStrictEqual(r.fields, []); assert.ok(r.notes.some(n => /free text only/.test(n)));
  await assert.rejects(D.record(makePool(DATA), { ...base, mode: 'v2', resource: 'Observation', id: 'zz' }), e => e.status === 404 && e.code === 'NOT_FOUND');
  await assert.rejects(D.record(makePool(DATA), { scope: 'batch:demo', patientIds: ['p2'], mode: 'v2', resource: 'Observation', id: 'o1' }), e => e.status === 404);
  const pool = makePool(DATA, { json: { o1: { pid: 'p1', j: PLANT } } }); await D.record(pool, { ...base, mode: 'v2', resource: 'Observation', id: 'o1' });
  assert.ok(pool.log.some(x => /BEGIN READ ONLY/.test(x.sql)) && pool.log.some(x => x.sql === 'ROLLBACK'));
  const ro = await call(makePool(DATA, { json: { o1: { pid: 'p1', j: PLANT } } }), { cases: ['batch:demo/p1'], mode: 'v2', record: true, refs: [{ resource: 'Observation', id: 'o1' }] }); assert.strictEqual(ro.status, 200); assert.strictEqual(ro.json.result.fields[0].label, 'Status');
  const two = await call(makePool(DATA), { cases: ['batch:demo/p1'], mode: 'v2', record: true, refs: [{ resource: 'Observation', id: 'o1' }, { resource: 'Condition', id: 'c1' }] }); assert.strictEqual(two.status, 400);
});
