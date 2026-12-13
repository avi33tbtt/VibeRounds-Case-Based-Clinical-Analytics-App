'use strict';
// Row L6b: the scoped views the cohort block compiler (pattern-query.js compile()) reads, built over ONE case basket only.
// Pure: builds SQL text and parameters, never touches a database. Run the result on the read-only pool (row L6c / L7).
//
//   buildCriteriaViews(scope, allSuffixes, patientIds, { asOf }) -> { with, params, aliases, suffixes, asOf }
//
//   `with` is  WITH p AS (...), dx AS (...), ...  (no trailing space, no query after it), the same shape as case-scope.js buildScopedViews.
//   params[0] = the patient ids (text[], 1 to 20, bound as $1), params[1] = the as-of date (bound as $2, used by `ref`).
//   Only the table names are built from input, and those come from batch suffixes that must exist and match the suffix pattern again here.
//
// What differs from case-scope.js (which leaves json_content out on purpose):
//   j    json_content as jsonb on dx, ob, rx, pr, al, im, en (the compiler reads status, codings and hospital detail from it); pj on p (death).
//        It can hold free text, so this module is for the criteria check only: basket only, read-only pool, audited by the route (L7).
//   code rx: medication_code AS code; im: vaccine_code AS code. cls  en: encounter_type AS cls (class code as stored: AMB, IMP, EMER ...).
//   ref  the cohort compiler's as-of date, ONE row (d). It is NOT this app's organization table (named ref in case-scope.js); the two never share a query.
//   cv, cl  empty on purpose: this app builds no coverage or claims, so insurance blocks find nobody. Columns exist so the SQL still parses.
//   lf   lab flags: patient_id, code, unit, v, effective_date, abn. abn comes from what the SOURCE stored on the result (its interpretation
//        code, else its own reference range). Reviewer and demo ranges live in JS (lab-ranges.js), not in SQL: not used here. Nothing is guessed.
// Self-test:  node case-criteria-views.js --selftest

const CS = require('./case-scope');

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const NUM = "'^-?[0-9]{1,12}([.][0-9]{1,6})?$'";   // a stored number only when the text is a plain number, so one odd value never fails a cast
const J = 'json_content::jsonb AS j';

// alias -> { tbl, cols } ; cols are fixed SQL select items (constants, nothing from a caller)
const DEFS = {
  p:  { tbl: 'fhir_patient',      cols: ['patient_id', 'gender', 'birth_date', 'json_content::jsonb AS pj'] },
  dx: { tbl: 'fhir_diagnosis',    cols: ['patient_id', 'code', 'code_system', 'onset_date', J] },
  ob: { tbl: 'fhir_observation',  cols: ['patient_id', 'code', 'code_system', 'value', 'unit', 'effective_date', J] },
  rx: { tbl: 'fhir_medication',   cols: ['patient_id', 'medication_code AS code', 'prescribed_date', J] },
  pr: { tbl: 'fhir_procedure',    cols: ['patient_id', 'code', 'performed_date', J] },
  en: { tbl: 'fhir_encounter',    cols: ['patient_id', 'encounter_type AS cls', 'start_date', 'end_date', J] },
  al: { tbl: 'fhir_allergy',      cols: ['patient_id', J] },
  im: { tbl: 'fhir_immunization', cols: ['patient_id', 'vaccine_code AS code', 'occurrence_date', J] }
};
const ALIASES = Object.keys(DEFS).concat(['ref', 'cv', 'cl', 'lf']);

const EMPTY_CV = "cv AS (SELECT NULL::text AS patient_id, NULL::text AS status, NULL::text AS payer_type_code, NULL::date AS period_start, NULL::date AS period_end WHERE FALSE)";
const EMPTY_CL = "cl AS (SELECT NULL::text AS patient_id, NULL::date AS service_start, NULL::text AS outcome, NULL::numeric AS billed_amount, NULL::numeric AS allowed_amount, NULL::numeric AS paid_amount, NULL::numeric AS patient_amount WHERE FALSE)";

// lab flags over the ob view above (same patient restriction). A flag the source stored wins; else the source's own range, only when both sides are plain numbers.
const LF = 'lf AS (SELECT patient_id, code, unit, v, effective_date, ' +
  "CASE WHEN flag IS NOT NULL THEN upper(flag) IN ('H', 'L', 'HH', 'LL', 'A', 'AA', 'HU', 'LU', '>', '<') ELSE COALESCE(v < lo OR v > hi, FALSE) END AS abn FROM (SELECT o.patient_id, o.code, o.unit, o.effective_date, " +
  'CASE WHEN btrim(o.value::text) ~ ' + NUM + ' THEN btrim(o.value::text)::numeric END AS v, ' +
  "NULLIF(btrim(o.j->'interpretation'->0->'coding'->0->>'code'), '') AS flag, " +
  "CASE WHEN btrim(o.j->'referenceRange'->0->'low'->>'value') ~ " + NUM + " THEN btrim(o.j->'referenceRange'->0->'low'->>'value')::numeric END AS lo, " +
  "CASE WHEN btrim(o.j->'referenceRange'->0->'high'->>'value') ~ " + NUM + " THEN btrim(o.j->'referenceRange'->0->'high'->>'value')::numeric END AS hi FROM ob o) f)";

function today() { return new Date().toISOString().slice(0, 10); }

function validDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function buildCriteriaViews(scope, allSuffixes, patientIds, opts) {
  opts = opts || {};
  if (!CS.parseScope(scope)) throw new Error('Invalid scope key');
  const sfx = CS.scopeSuffixes(scope, allSuffixes);
  if (!sfx.length) throw new Error('Scope has no batches');
  if (!sfx.every(x => SUFFIX_RE.test(x))) throw new Error('Invalid batch suffix');
  if (!Array.isArray(patientIds) || !patientIds.length || patientIds.length > CS.MAX_CASES) throw new Error('Patient ids: 1 to ' + CS.MAX_CASES + ' required');
  if (!patientIds.every(CS.validPatientId)) throw new Error('Invalid patient id');
  if (new Set(patientIds).size !== patientIds.length) throw new Error('Repeated patient id');
  const asOf = opts.asOf === undefined || opts.asOf === null ? today() : opts.asOf;
  if (!validDate(asOf)) throw new Error('The as-of date must be a real date, YYYY-MM-DD');
  const parts = Object.keys(DEFS).map(a => {
    const d = DEFS[a];
    return a + ' AS (' + sfx.map(x => 'SELECT ' + d.cols.join(', ') + ' FROM "' + d.tbl + '_' + x + '" WHERE patient_id = ANY($1::text[])').join(' UNION ALL ') + ')';
  });
  parts.push('ref AS (SELECT $2::date AS d)', EMPTY_CV, EMPTY_CL, LF);
  return { with: 'WITH ' + parts.join(', '), params: [patientIds.slice(), asOf], aliases: ALIASES.slice(), suffixes: sfx, asOf };
}

module.exports = { buildCriteriaViews, ALIASES, DEFS, validDate };

module.exports.selftest = () => {
  const assert = require('assert');
  const v = buildCriteriaViews('batch:demo1', ['demo1'], ['a-1', 'b.2'], { asOf: '2026-12-13' });
  assert.ok(v.with.startsWith('WITH p AS (') && v.with.includes('"fhir_diagnosis_demo1"') && v.with.includes('ref AS (SELECT $2::date AS d)'));
  assert.deepStrictEqual(v.params, [['a-1', 'b.2'], '2026-12-13']);
  assert.throws(() => buildCriteriaViews('batch:demo1', ['demo1'], ["x'; DROP"], {}), /Invalid patient id/);
  assert.throws(() => buildCriteriaViews('batch:demo1', ['demo1'], ['a'], { asOf: '2026-02-30' }), /as-of/);
  console.log('case-criteria-views selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
