'use strict';
// IMPROVE_PLAN T15: made-up data for a large import check, about 100,000 resources in each of three forms. No real patient data.
//   node scripts/make-large-fixture.js <empty-output-dir> [patients=2000]
//   <dir>/ndjson/large.ndjson, <dir>/bundles/bundle-NN.json (10 files, same records and ids as the NDJSON), <dir>/csv/*.csv (Synthea tables, own patient ids)
// Each patient gets 50 resources. The output is the same on every run, so a second import must update and never add.
const fs = require('node:fs');
const path = require('node:path');

const SN = 'http://snomed.info/sct', LN = 'http://loinc.org', RX = 'http://www.nlm.nih.gov/research/umls/rxnorm', BUNDLES = 10;
const PER = { encounter: 5, condition: 4, observation: 30, medication: 6, procedure: 4 };   // plus the Patient: 50
const COND = [['44054006', 'Diabetes mellitus type 2'], ['38341003', 'Hypertension'], ['195967001', 'Asthma'], ['709044004', 'Chronic kidney disease']];
const OBS = [['4548-4', 'Hemoglobin A1c', '%', 6], ['8480-6', 'Systolic blood pressure', 'mm[Hg]', 120], ['29463-7', 'Body weight', 'kg', 60]];
const MED = [['860975', 'Metformin 500 MG'], ['314076', 'Lisinopril 10 MG'], ['617311', 'Atorvastatin 20 MG']];
const PROC = [['274795007', 'Retinal examination'], ['71651007', 'Mammography']];
const day = n => new Date(Date.UTC(2018, 0, 1) + n * 86400000).toISOString().slice(0, 10);
const pad = n => String(n).padStart(5, '0');

function records(i, prefix) {   // one patient's rows, in a form both writers use
  const pid = `${prefix}-p${pad(i)}`, row = (kind, k, list) => { const c = list[(i + k) % list.length]; return { kind, id: `${pid}-${kind[0]}${kind[1]}${k}`, code: c[0], text: c[1], unit: c[2], value: c[3] === undefined ? undefined : c[3] + ((i + k) % 17) / 2, date: day((i % 300) + k * 40), enc: `${pid}-en${k % PER.encounter}` }; };
  const lists = { encounter: [['185349003', 'Office visit']], condition: COND, observation: OBS, medication: MED, procedure: PROC };
  return { pid, birth: day(-15000 + (i % 9000)), gender: i % 2 ? 'female' : 'male', rows: Object.entries(PER).flatMap(([kind, n]) => Array.from({ length: n }, (_, k) => row(kind, k, lists[kind]))) };
}
function fhir(p) {
  const subject = { reference: `Patient/${p.pid}` }, cc = (system, r) => ({ coding: [{ system, code: r.code, display: r.text }], text: r.text });
  const make = {
    encounter: r => ({ resourceType: 'Encounter', id: r.id, status: 'finished', class: { code: 'AMB' }, type: [cc(SN, r)], subject, period: { start: r.date, end: r.date } }),
    condition: r => ({ resourceType: 'Condition', id: r.id, code: cc(SN, r), subject, onsetDateTime: r.date }),
    observation: r => ({ resourceType: 'Observation', id: r.id, status: 'final', code: cc(LN, r), subject, effectiveDateTime: r.date, valueQuantity: { value: r.value, unit: r.unit } }),
    medication: r => ({ resourceType: 'MedicationRequest', id: r.id, status: 'active', intent: 'order', medicationCodeableConcept: cc(RX, r), subject, authoredOn: r.date }),
    procedure: r => ({ resourceType: 'Procedure', id: r.id, status: 'completed', code: cc(SN, r), subject, performedDateTime: r.date }),
  };
  return [{ resourceType: 'Patient', id: p.pid, gender: p.gender, birthDate: p.birth }, ...p.rows.map(r => make[r.kind](r))];
}
const CSV = {
  patients: ['Id,BIRTHDATE,GENDER'], encounters: ['Id,START,STOP,PATIENT,ENCOUNTERCLASS,CODE,DESCRIPTION'], conditions: ['START,STOP,PATIENT,ENCOUNTER,CODE,DESCRIPTION'],
  observations: ['DATE,PATIENT,ENCOUNTER,CODE,DESCRIPTION,VALUE,UNITS,TYPE'], medications: ['START,STOP,PATIENT,ENCOUNTER,CODE,DESCRIPTION'], procedures: ['DATE,PATIENT,ENCOUNTER,CODE,DESCRIPTION'],
};
function csv(p) {
  CSV.patients.push(`${p.pid},${p.birth},${p.gender === 'female' ? 'F' : 'M'}`);
  const make = {
    encounter: r => `${r.id},${r.date},${r.date},${p.pid},ambulatory,${r.code},${r.text}`,
    condition: r => `${r.date},,${p.pid},${r.enc},${r.code},${r.text}`,
    observation: r => `${r.date},${p.pid},${r.enc},${r.code},${r.text},${r.value},${r.unit},numeric`,
    medication: r => `${r.date},,${p.pid},${r.enc},${r.code},${r.text}`,
    procedure: r => `${r.date},${p.pid},${r.enc},${r.code},${r.text}`,
  };
  for (const r of p.rows) CSV[r.kind + 's'].push(make[r.kind](r));
}

function main(dir, patients) {
  if (!dir || !Number.isInteger(patients) || patients < BUNDLES || patients > 20000) throw new Error('Use: node scripts/make-large-fixture.js <empty-output-dir> [patients 10 to 20000]');
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error('The output directory is not empty.');
  for (const d of ['ndjson', 'bundles', 'csv']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const nd = fs.openSync(path.join(dir, 'ndjson', 'large.ndjson'), 'w'), size = Math.ceil(patients / BUNDLES);
  let entry = [], file = 0, total = 0;
  for (let i = 0; i < patients; i++) {
    const list = fhir(records(i, 'big')); total += list.length;
    fs.writeSync(nd, list.map(r => JSON.stringify(r)).join('\n') + '\n');
    entry.push(...list.map(resource => ({ resource })));
    if ((i + 1) % size === 0 || i === patients - 1) { fs.writeFileSync(path.join(dir, 'bundles', `bundle-${String(++file).padStart(2, '0')}.json`), JSON.stringify({ resourceType: 'Bundle', type: 'collection', entry })); entry = []; }
    csv(records(i, 'csv'));
  }
  fs.closeSync(nd);
  for (const [name, lines] of Object.entries(CSV)) fs.writeFileSync(path.join(dir, 'csv', `${name}.csv`), lines.join('\n') + '\n');
  console.log(`${patients} patients, ${total} resources in each form; ${file} bundle files. Written to ${dir}`);
}
if (require.main === module) { try { main(process.argv[2], process.argv[3] === undefined ? 2000 : Number(process.argv[3])); } catch (e) { console.error(e.message); process.exit(1); } }
