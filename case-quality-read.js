'use strict';
// Data Quality, Case: the one place that reads raw FHIR (json_content) for the quality object (tracker row S34.31a). PROTOTYPE. Synthetic data only. Not for clinical use.
// case-scope.js leaves json_content out of its views on purpose; the Data Quality Engine needs it (docs/DATA_QUALITY.md section 2: read json_content, not the columns).
// So this file reads it on its own, and the raw JSON never leaves the server: data-quality.js turns it into counts and { resource, id } references only.
//   buildQualitySql(suffixes, patientIds, max) -> { sql, params }   pure. The only text built from input is the table names, from suffixes that match the suffix pattern;
//                                                                   the ids travel as ONE bound parameter ($1) and the limit as $2.
//   readCaseRecords(client, { suffixes, patientIds, max }) -> { members: [{ id, records }], tooMany }   client = the engine's read-only client, inside its READ ONLY transaction.
//   tooMany: more than `max` records; nothing is returned then, and the caller reports "not computed" (no sampling).
// Self-test:  node case-quality-read.js --selftest

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const MAX_RECORDS = 20000;
const MAX_CASES = 200;
const SOURCES = [   // table, FHIR resource type
  ['fhir_patient', 'Patient'], ['fhir_diagnosis', 'Condition'], ['fhir_observation', 'Observation'], ['fhir_medication', 'MedicationRequest'],
  ['fhir_procedure', 'Procedure'], ['fhir_encounter', 'Encounter'], ['fhir_allergy', 'AllergyIntolerance'], ['fhir_immunization', 'Immunization'],
];

function buildQualitySql(suffixes, patientIds, max = MAX_RECORDS) {
  if (!Array.isArray(suffixes) || !suffixes.length || !suffixes.every(x => typeof x === 'string' && SUFFIX_RE.test(x))) throw new Error('Invalid batch suffix');
  if (!Array.isArray(patientIds) || !patientIds.length || patientIds.length > MAX_CASES || !patientIds.every(x => typeof x === 'string' && x.length > 0 && x.length <= 64)) throw new Error('Invalid patient ids');
  if (!Number.isInteger(max) || max < 1 || max > 200000) throw new Error('Invalid limit');
  const parts = [];
  for (const [tbl, type] of SOURCES) for (const x of suffixes) parts.push(`SELECT '${type}' AS resource_type, patient_id, json_content FROM "${tbl}_${x}" WHERE patient_id = ANY($1::text[])`);
  return { sql: `SELECT resource_type, patient_id, json_content FROM (${parts.join(' UNION ALL ')}) q ORDER BY patient_id, resource_type LIMIT $2`, params: [patientIds.slice(), max + 1] };
}

async function readCaseRecords(client, { suffixes, patientIds, max = MAX_RECORDS } = {}) {
  const q = buildQualitySql(suffixes, patientIds, max);
  const rows = (await client.query(q.sql, q.params)).rows;
  if (rows.length > max) return { members: [], tooMany: true };
  const byId = new Map(patientIds.map(id => [id, []]));
  for (const row of rows) {
    let j = row.json_content;
    if (typeof j === 'string') { try { j = JSON.parse(j); } catch { j = null; } }
    if (!j || typeof j !== 'object' || Array.isArray(j)) continue;     // not a resource: left out here; the row table still has it, the explorer shows it
    if (!j.resourceType) j = Object.assign({ resourceType: row.resource_type }, j);   // keep the stored JSON as it is; only a missing type is filled from the table
    if (byId.has(row.patient_id)) byId.get(row.patient_id).push(j);
  }
  return { members: patientIds.map(id => ({ id, records: byId.get(id) })), tooMany: false };
}

module.exports = { buildQualitySql, readCaseRecords, SOURCES, MAX_RECORDS };

module.exports.selftest = async () => {
  const assert = require('assert');
  const q = buildQualitySql(['demo', 'demo_2'], ['p1', "p2'; DROP TABLE x"], 100);
  assert.deepStrictEqual(q.params, [['p1', "p2'; DROP TABLE x"], 101]);
  assert.ok(!q.sql.includes('DROP') && !q.sql.includes('p1'), 'ids are never pasted into the SQL text');
  assert.ok(q.sql.includes('"fhir_diagnosis_demo_2"') && q.sql.includes('"fhir_immunization_demo"') && !q.sql.includes('fhir_organization'));
  assert.strictEqual((q.sql.match(/ANY\(\$1::text\[\]\)/g) || []).length, 16);
  for (const bad of [[], ['Demo'], ['a-b'], ['x'.repeat(31)], ['a"; DROP']]) assert.throws(() => buildQualitySql(bad, ['p1']), /suffix/);
  assert.throws(() => buildQualitySql(['demo'], []), /patient ids/);
  assert.throws(() => buildQualitySql(['demo'], [1]), /patient ids/);
  assert.throws(() => buildQualitySql(['demo'], Array.from({ length: 201 }, (_, i) => 'p' + i)), /patient ids/);
  assert.throws(() => buildQualitySql(['demo'], ['p1'], 0), /limit/);
  const rows = [
    { resource_type: 'Condition', patient_id: 'p1', json_content: { resourceType: 'Condition', id: 'c1' } },
    { resource_type: 'Observation', patient_id: 'p1', json_content: JSON.stringify({ resourceType: 'Observation', id: 'o1' }) },
    { resource_type: 'Observation', patient_id: 'p2', json_content: { id: 'o2' } },            // type filled from the table
    { resource_type: 'Observation', patient_id: 'p2', json_content: 'not json' },              // not a resource: left out
    { resource_type: 'Observation', patient_id: 'zz', json_content: { resourceType: 'Observation', id: 'o9' } },   // not a chosen case: left out
  ];
  const client = { calls: [], async query(sql, params) { this.calls.push([sql, params]); return { rows }; } };
  const r = await readCaseRecords(client, { suffixes: ['demo'], patientIds: ['p1', 'p2', 'p3'], max: 10 });
  assert.strictEqual(r.tooMany, false);
  assert.deepStrictEqual(r.members.map(m => [m.id, m.records.map(x => `${x.resourceType}/${x.id}`)]), [['p1', ['Condition/c1', 'Observation/o1']], ['p2', ['Observation/o2']], ['p3', []]]);
  assert.strictEqual(client.calls.length, 1, 'one query');
  const big = await readCaseRecords({ query: async () => ({ rows: Array.from({ length: 4 }, () => rows[0]) }) }, { suffixes: ['demo'], patientIds: ['p1'], max: 3 });
  assert.deepStrictEqual(big, { members: [], tooMany: true });
  await assert.rejects(() => readCaseRecords({ query: async () => { throw new Error('db down'); } }, { suffixes: ['demo'], patientIds: ['p1'] }), /db down/);
  console.log('case-quality-read self-test: ok');
};

if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
