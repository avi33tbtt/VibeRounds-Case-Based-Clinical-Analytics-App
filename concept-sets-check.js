/*
 * concept-sets-check.js - real-Postgres check of the concept-set resolver (tracker task H01). Not part of `npm test`.
 *   npm install --no-save @electric-sql/pglite
 *   npm run check:concepts
 * All codes below are made up.
 */
'use strict';
const assert = require('assert');
const { resolveConceptSet } = require('./concept-sets');
let PGlite; try { ({ PGlite } = require('@electric-sql/pglite')); } catch (e) { console.log('concept-sets-check.js skipped: run  npm install --no-save @electric-sql/pglite'); process.exit(0); }

(async () => {
  const db = new PGlite();
  const ask = o => resolveConceptSet(db, { domain: 'dx', tables: ['fhir_diagnosis_a', 'fhir_diagnosis_b'], ...o });
  const short = r => r.pairs.map(p => `${p.code}>${p.anchor}${p.system === 'snomed' ? '' : ' ' + p.system}`).sort();
  for (const s of ['a', 'b', 'other']) await db.exec(`CREATE TABLE fhir_diagnosis_${s} (patient_id text, code text, code_system text, json_content jsonb DEFAULT '{}')`);
  const add = (t, code, system) => db.query(`INSERT INTO fhir_diagnosis_${t} (patient_id, code, code_system) VALUES ('p', $1, $2)`, [code, system]);
  const SCT = 'http://snomed.info/sct';
  // tree (SNOMED): 100000 > 200000 > 300000; 400000 has two parents (200000 and 500000); 600000 <> 700000 is a cycle
  for (const c of ['200000', '300000', '400000', '700000', '999999']) await add('a', c, SCT);
  await add('a', '300000', SCT); await add('b', '100000', null);        // a repeat; no system, read as SNOMED from its shape
  await add('b', 'Q10.1', 'http://hl7.org/fhir/sid/icd-10');
  await add('b', '300000', 'http://hospital.example/local-codes');      // same digits, other system: never matched
  await add('other', '800000', SCT);                                    // outside the chosen population

  // before any hierarchy exists: exact only, and it says so
  let r = await ask({ anchors: ['200000'] });
  assert.deepStrictEqual(short(r), ['200000>200000']); assert.deepStrictEqual(r.exactOnly, ['icd10', 'other', 'snomed']);

  await db.exec(`CREATE TABLE snomed_isa (child_code text, parent_code text); CREATE TABLE code_dict_isa (sys text, child_code text, parent_code text);
    CREATE VIEW code_edges AS SELECT 'snomed'::text AS sys, child_code AS child, parent_code AS parent FROM snomed_isa UNION ALL SELECT sys, child_code, parent_code FROM code_dict_isa;`);
  for (const [c, p] of [['200000', '100000'], ['300000', '200000'], ['400000', '200000'], ['400000', '500000'], ['800000', '200000'], ['600000', '700000'], ['700000', '600000']])
    await db.query('INSERT INTO snomed_isa VALUES ($1, $2)', [c, p]);

  // three levels
  r = await ask({ anchors: [{ code: '100000', system: 'snomed' }] });
  assert.deepStrictEqual(short(r), ['100000>100000', '200000>100000', '300000>100000', '400000>100000']);
  assert.deepStrictEqual(r.systems, ['icd10', 'other', 'snomed']); assert.deepStrictEqual(r.exactOnly, ['icd10', 'other']);
  // two parents, and an anchor under another anchor keeps its own pair
  const sn = code => ({ code, system: 'snomed' });
  r = await ask({ anchors: [sn('200000'), sn('500000'), sn('300000')] });
  assert.deepStrictEqual(short(r), ['200000>200000', '300000>200000', '300000>300000', '400000>200000', '400000>500000']);
  // a bare code matches in any system, as exact search does today, but only the SNOMED record gets the SNOMED subtypes
  r = await ask({ anchors: ['200000', '300000'] });
  assert.deepStrictEqual(short(r), ['200000>200000', '300000>200000', '300000>300000', '300000>300000 other', '400000>200000']);
  // cycle: ends, each pair once (600000 is not in the data)
  r = await ask({ anchors: ['600000'] }); assert.deepStrictEqual(short(r), ['700000>600000']);
  // ICD-10 is exact until links are loaded, then walks its own links only
  r = await ask({ anchors: ['Q10'] }); assert.deepStrictEqual(short(r), []);
  await db.exec(`INSERT INTO code_dict_isa VALUES ('icd10', 'Q10.1', 'Q10')`);
  r = await ask({ anchors: ['Q10'] }); assert.deepStrictEqual(short(r), ['Q10.1>Q10 icd10']); assert.deepStrictEqual(r.exactOnly, ['other']);
  // codes from outside the tables (enrichment), and no tables at all
  r = await ask({ anchors: ['200000'], tables: [], extraCodes: [{ code: '400000', system: SCT }] });
  assert.deepStrictEqual(short(r), ['400000>200000']);
  // procedures read their system from the JSON
  await db.exec(`CREATE TABLE fhir_procedure_a (patient_id text, code text, json_content jsonb)`);
  await db.query(`INSERT INTO fhir_procedure_a VALUES ('p', '300000', $1)`, [JSON.stringify({ code: { coding: [{ system: SCT, code: '300000' }] } })]);
  r = await ask({ domain: 'pr', tables: ['fhir_procedure_a'], anchors: ['100000'] }); assert.deepStrictEqual(short(r), ['300000>100000']);
  // refusals and empty input
  assert.deepStrictEqual((await ask({ anchors: [] })).pairs, []);
  await assert.rejects(ask({ domain: 'nope' }), /Unknown domain/);
  await assert.rejects(ask({ tables: ['fhir_diagnosis_a; DROP TABLE x'] }), /Bad table name/);
  await assert.rejects(ask({ anchors: Array.from({ length: 501 }, (_, i) => String(i)) }), /At most 500/);
  console.log('concept-sets-check.js: all checks passed');
})().catch(e => { console.error(e); process.exit(1); });
