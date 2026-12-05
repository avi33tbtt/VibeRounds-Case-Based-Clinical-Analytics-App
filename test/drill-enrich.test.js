'use strict';
// Checks for D11b: case-drill-enrich.js and the `enriched: true` request of POST /api/case-drill. A stub pool stands in for the database.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');
const DE = require('../case-drill-enrich');
const D = require('../case-drill');

// The stub answers like the database would for the enriched view: only a record the decision lookup gives a code to comes back (`enrich_code` not null),
// and only the columns of the final SELECT. `decisions` are the usable ones; a rejected or proposed one is simply not in it (the lookup filters them in SQL).
function makePool({ rows = [], decisions = [], table = true } = {}) {
  const log = [];
  const client = { released: false,
    async query(sql, params) {
      log.push({ sql, params });
      if (/information_schema\.tables/.test(sql)) return { rows: [{ suffix: 'demo' }] };
      if (/to_regclass/.test(sql)) return { rows: [{ ok: table }] };
      if (/FROM public\.code_enrichment WHERE domain = \$1/.test(sql) && !/enr_/.test(sql)) return { rows: decisions.filter(d => d.domain === params[0] && params[1].includes(d.text_key)) };
      const m = /FROM (dx|rx|ob|pr|al)_e WHERE/.exec(sql);
      if (m) return { rows: rows.filter(r => r.dom === m[1] && params[1].includes(r.fhir_resource_id) && params[0].includes(r.patient_id) && r.enrich_code).map(({ dom, ...r }) => r) };
      return { rows: [] };
    }, release() { this.released = true; } };
  return { log, client, connect: async () => client };
}
const REC = [
  { dom: 'dx', fhir_resource_id: 'c1', patient_id: 'p1', original: 'Sugar disease', enrich_system: 'http://snomed.info/sct', enrich_code: '44054006', enrich_display: 'Diabetes mellitus type 2', tk: 'sugar disease', rec_date: '2024-02-01' },
  { dom: 'dx', fhir_resource_id: 'c2', patient_id: 'p1', original: 'Late entry', enrich_system: 'http://snomed.info/sct', enrich_code: '38341003', enrich_display: 'Hypertension', tk: 'late entry', rec_date: '2031-01-01' },
  { dom: 'dx', fhir_resource_id: 'c3', patient_id: 'p1', original: 'Rejected text', enrich_system: null, enrich_code: null, enrich_display: null, tk: 'rejected text', rec_date: '2024-01-01' },
  { dom: 'dx', fhir_resource_id: 'c4', patient_id: 'p9', original: 'Other patient', enrich_system: 'http://snomed.info/sct', enrich_code: '195967001', enrich_display: 'Asthma', tk: 'other patient', rec_date: '2024-01-01' },
  { dom: 'al', fhir_resource_id: 'a1', patient_id: 'p2', original: 'penicillin allergy', enrich_system: 'http://snomed.info/sct', enrich_code: '764146007', enrich_display: 'Penicillin', tk: 'penicillin allergy' },
];
const DEC = [{ domain: 'dx', text_key: 'sugar disease', status: 'approved', reviewed_by: 'dr.rao', reviewed_at: new Date('2026-11-30T10:00:00Z') },
  { domain: 'dx', text_key: 'late entry', status: 'edited', reviewed_by: 'dr.rao', reviewed_at: new Date('2026-12-01T09:30:00Z') },
  { domain: 'al', text_key: 'penicillin allergy', status: 'approved', reviewed_by: 'nurse.k', reviewed_at: new Date('2026-12-02T08:00:00Z') }];
const base = { scope: 'batch:demo', patientIds: ['p1', 'p2'] };
const ref = (resource, id) => ({ resource, id });

test('V3: original text, approved code, who approved it and when; no date; the case is an alias; one READ ONLY transaction that is rolled back', async () => {
  const pool = makePool({ rows: REC, decisions: DEC });
  const r = await DE.drillEnriched(pool, { ...base, mode: 'v3', refs: [ref('Condition', 'c1'), ref('AllergyIntolerance', 'a1')] });
  assert.strictEqual(r.enrichment, true); assert.strictEqual(r.mode, 'v3'); assert.strictEqual(r.asOf, null);
  assert.deepStrictEqual(r.cols, ['Case', 'Record type', 'Record id', 'Original text', 'Approved system', 'Approved code', 'Approved name', 'Decision status', 'Approved by', 'Approved at']);
  assert.deepStrictEqual(r.rows, [['CASE-1', 'Condition', 'c1', 'Sugar disease', 'http://snomed.info/sct', '44054006', 'Diabetes mellitus type 2', 'approved', 'dr.rao', '2026-11-30T10:00:00.000Z'],
    ['CASE-2', 'AllergyIntolerance', 'a1', 'penicillin allergy', 'http://snomed.info/sct', '764146007', 'Penicillin', 'approved', 'nurse.k', '2026-12-02T08:00:00.000Z']]);
  assert.ok(!/p1|p2/.test(JSON.stringify(r)), 'a patient id never comes back');
  assert.ok(r.notes[0].includes('ENRICHMENT, not source data')); assert.ok(r.notes.includes('V3 reads no date.'));
  assert.ok(pool.log.some(x => x.sql === 'BEGIN READ ONLY')); assert.strictEqual(pool.log[pool.log.length - 1].sql, 'ROLLBACK'); assert.ok(pool.client.released);
  assert.ok(!pool.log.some(x => /^(INSERT|UPDATE|DELETE)/i.test(x.sql)));
});

test('V5: the record\'s own date, cut at the as-of date; a record after it is left out and counted', async () => {
  const r = await DE.drillEnriched(makePool({ rows: REC, decisions: DEC }), { ...base, mode: 'v5', asOf: '2025-12-31', refs: [ref('Condition', 'c1'), ref('Condition', 'c2')] });
  assert.strictEqual(r.cols[r.cols.length - 1], 'Date'); assert.strictEqual(r.asOf, '2025-12-31');
  assert.deepStrictEqual(r.rows.map(x => [x[2], x[x.length - 1]]), [['c1', '2024-02-01']]);
  assert.ok(r.notes.some(n => /1 record\(s\) dated after the as-of date are left out/.test(n)));
  assert.ok(!r.notes.some(n => /not found as enriched/.test(n)), 'the left-out record is not also counted as missing');
});

test('a source-coded or rejected record, another patient\'s record and an unknown id find nothing and are counted as not found as enriched', async () => {
  const r = await DE.drillEnriched(makePool({ rows: REC, decisions: DEC }), { ...base, mode: 'v3', refs: [ref('Condition', 'c3'), ref('Condition', 'c4'), ref('Condition', 'nope'), ref('Condition', 'c1')] });
  assert.deepStrictEqual(r.rows.map(x => x[2]), ['c1']); assert.strictEqual(r.requested, 4); assert.strictEqual(r.found, 1);
  assert.ok(r.notes.some(n => /3 reference\(s\) were not found as enriched records/.test(n)));
});

test('an Immunization reference is not covered; a rejected decision is never shown even if the view row somehow came back', async () => {
  const r = await DE.drillEnriched(makePool({ rows: REC, decisions: DEC }), { ...base, mode: 'v3', refs: [ref('Immunization', 'i1')] });
  assert.deepStrictEqual(r.rows, []); assert.ok(r.notes.some(n => /1 reference\(s\) are of a record type that enrichment does not cover/.test(n)));
  const pool = makePool({ rows: REC, decisions: [] });   // the decision lookup holds only usable decisions (SQL); a missing one gives no status and no reviewer, never a guess
  const r2 = await DE.drillEnriched(pool, { ...base, mode: 'v3', refs: [ref('Condition', 'c1')] });
  assert.deepStrictEqual(r2.rows[0].slice(7), [null, null, null]);
  const sql = pool.log.map(x => x.sql).join('\n');
  assert.ok(/status IN \('approved', 'edited'\) AND assertion = 'confirmed'/.test(sql), 'only approved or edited, confirmed decisions with a system and a code are read');
});

test('V1, V2 and V4 are refused by the enriched drill; a bad reference is a 400; and the plain drill still refuses V3 and V5', async () => {
  const pool = makePool({ rows: REC, decisions: DEC });
  for (const mode of ['v1', 'v2', 'v4']) await assert.rejects(() => DE.drillEnriched(pool, { ...base, mode, refs: [ref('Condition', 'c1')] }), e => e.code === 'BAD_MODE');
  await assert.rejects(() => DE.drillEnriched(pool, { ...base, mode: 'v3', refs: [{ resource: 'Condition', id: 'a/b' }] }), e => e.code === 'BAD_REQUEST');
  await assert.rejects(() => DE.drillEnriched(pool, { ...base, mode: 'v5', asOf: '2025-02-30', refs: [ref('Condition', 'c1')] }), e => e.code === 'BAD_REQUEST');
  for (const mode of ['v3', 'v5']) await assert.rejects(() => D.drill(pool, { ...base, mode, refs: [ref('Condition', 'c1')] }), e => e.code === 'BAD_MODE');
});

test('without the decisions table the run still works and finds nothing to show', async () => {
  const r = await DE.drillEnriched(makePool({ rows: [], table: false }), { ...base, mode: 'v3', refs: [ref('Condition', 'c1')] });
  assert.deepStrictEqual(r.rows, []); assert.strictEqual(r.found, 0);
});

test('a planted patient name in the record text is only the record\'s own name text, cut to 100 characters; nothing else of the record comes back', async () => {
  const long = [{ ...REC[0], original: 'Anna Example '.repeat(30) }];
  const r = await DE.drillEnriched(makePool({ rows: long, decisions: [{ ...DEC[0], text_key: long[0].tk }] }), { ...base, mode: 'v3', refs: [ref('Condition', 'c1')] });
  assert.strictEqual(r.rows[0][3].length, 100);
  assert.ok(r.rows[0].every(v => v === null || typeof v === 'string'));
});

function app(pool) { const a = express(); a.use(express.json()); D.register(a, { pool }); return a; }
function post(a, body) {
  return new Promise((resolve, reject) => { const srv = a.listen(0, () => { const data = JSON.stringify(body); const req = http.request({ port: srv.address().port, path: '/api/case-drill', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, res => { let t = ''; res.on('data', c => (t += c)); res.on('end', () => { srv.close(); resolve({ status: res.statusCode, json: JSON.parse(t) }); }); }); req.on('error', reject); req.end(data); }); });
}

test('route: { enriched: true, mode: "v3" } gives the enriched answer; without enriched: true the same V3 request is a 400; the case keys are checked as before', async () => {
  const a = app(makePool({ rows: REC, decisions: DEC }));
  let r = await post(a, { cases: ['batch:demo/p1', 'batch:demo/p2'], mode: 'v3', enriched: true, refs: [ref('Condition', 'c1')] });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.result.enrichment, true); assert.strictEqual(r.json.result.rows[0][5], '44054006');
  r = await post(a, { cases: ['batch:demo/p1', 'batch:demo/p2'], mode: 'v3', refs: [ref('Condition', 'c1')] });
  assert.strictEqual(r.status, 400); assert.strictEqual(r.json.code, 'BAD_MODE');
  r = await post(a, { cases: ['batch:demo/p1', 'batch:demo/p2'], mode: 'v2', enriched: true, refs: [ref('Condition', 'c1')] });
  assert.strictEqual(r.status, 400); assert.strictEqual(r.json.code, 'BAD_MODE');
  r = await post(a, { cases: 'x', mode: 'v3', enriched: true, refs: [ref('Condition', 'c1')] });
  assert.strictEqual(r.status, 400);
});
