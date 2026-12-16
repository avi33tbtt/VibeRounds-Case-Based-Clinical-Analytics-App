'use strict';
// Data Quality Engine, part 1: structural validation of FHIR resources (tracker row S34.27 / DQ2; design: docs/DATA_QUALITY.md section 3).
// Pure: no database, no network, no clock (asOf is passed in), no model. PROTOTYPE. Synthetic data only. Not for clinical use.
// validateResource(resource, ctx) -> issues [{ code, path, ref: { resource, id } }]
//   ctx: { asOf (Date or ISO string, needed for the "in the future" check), birthDates (Map patientId -> birthDate), known (Set of 'Type/id') }
//   without ctx.known no reference is judged; without birthDates no "before birth" check; without asOf no "future" check.
// validateBatch(resources, { asOf }) -> { issues, byRef, invalid }
//   byRef: Map 'Type/id' -> issues of that record. invalid: Set of 'Type/id' whose value is unusable (see makesInvalid).
// Codes: REQUIRED, BAD_DATE, CODE_NO_SYSTEM, BAD_VALUE, BROKEN_REF. Terminology is never judged: a code with no system, or text only, is listed, not wrong.
// Self-test:  node data-quality.js --selftest

const CODES = ['REQUIRED', 'BAD_DATE', 'CODE_NO_SYSTEM', 'BAD_VALUE', 'BROKEN_REF'];

// per resource type: subject field, whether FHIR requires status, the code fields (any one of them is enough), date paths, reference paths
const TYPES = {
  Patient:              { dates: ['birthDate'] },
  Observation:          { subject: 'subject', status: true, code: ['code'], dates: ['effectiveDateTime', 'effectivePeriod', 'issued'], refs: ['encounter'] },
  Condition:            { subject: 'subject', code: ['code'], dates: ['onsetDateTime', 'onsetPeriod', 'abatementDateTime', 'recordedDate'], refs: ['encounter'] },
  Encounter:            { subject: 'subject', status: true, dates: ['period'] },
  MedicationRequest:    { subject: 'subject', status: true, code: ['medicationCodeableConcept', 'medicationReference'], dates: ['authoredOn'], refs: ['encounter', 'medicationReference'] },
  MedicationStatement:  { subject: 'subject', status: true, code: ['medicationCodeableConcept', 'medicationReference'], dates: ['effectiveDateTime', 'effectivePeriod', 'dateAsserted'], refs: ['context', 'medicationReference'] },
  MedicationAdministration: { subject: 'subject', status: true, code: ['medicationCodeableConcept', 'medicationReference'], dates: ['effectiveDateTime', 'effectivePeriod'], refs: ['context', 'medicationReference'] },
  AllergyIntolerance:   { subject: 'patient', code: ['code'], dates: ['onsetDateTime', 'recordedDate'], refs: ['encounter'] },
  Immunization:         { subject: 'patient', status: true, code: ['vaccineCode'], dates: ['occurrenceDateTime', 'recorded'], refs: ['encounter'] },
  Procedure:            { subject: 'subject', status: true, code: ['code'], dates: ['performedDateTime', 'performedPeriod'], refs: ['encounter'] },
  DiagnosticReport:     { subject: 'subject', status: true, code: ['code'], dates: ['effectiveDateTime', 'effectivePeriod', 'issued'], refs: ['encounter'] },
};

const DATE_RE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const REF_RE = /(?:^|\/)([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})(?:\/_history\/[A-Za-z0-9\-.]{1,64})?$/;

const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// FHIR date or dateTime -> [earliest, latest] instant in ms (UTC), or null when it is not a real FHIR date. A dateTime needs a time zone.
function bounds(s) {
  if (typeof s !== 'string') return null;
  let m = DATE_RE.exec(s);
  if (m) {
    const y = +m[1], mo = m[2] ? +m[2] : null, d = m[3] ? +m[3] : null;
    if (mo !== null && (mo < 1 || mo > 12)) return null;
    if (d !== null && (d < 1 || d > daysIn(y, mo))) return null;
    const lo = Date.UTC(y, mo === null ? 0 : mo - 1, d === null ? 1 : d);
    const hi = mo === null ? Date.UTC(y + 1, 0, 1) - 1 : d === null ? Date.UTC(y, mo, 1) - 1 : lo + 86399999;
    return [lo, hi];
  }
  m = DATETIME_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo) || h > 23 || mi > 59 || se > 60) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : [t, t];
}

const asMs = v => v instanceof Date ? v.getTime() : (typeof v === 'string' ? Date.parse(v) : NaN);
const present = v => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
const hasCode = v => !!v && (present(v.reference) || (Array.isArray(v.coding) && v.coding.some(c => c && present(c.code))) || present(v.text));

function validateResource(res, ctx = {}) {
  const issues = [];
  const r = res && typeof res === 'object' ? res : {};
  const ref = { resource: typeof r.resourceType === 'string' ? r.resourceType : null, id: typeof r.id === 'string' && r.id ? r.id : null };
  const add = (code, path) => issues.push({ code, path, ref });
  if (!present(r.resourceType)) add('REQUIRED', 'resourceType');
  if (!present(r.id)) add('REQUIRED', 'id');
  const t = TYPES[r.resourceType];
  if (t) {
    if (t.subject && !present(r[t.subject] && r[t.subject].reference)) add('REQUIRED', t.subject);
    if (t.status && !present(r.status)) add('REQUIRED', 'status');
    if (t.code && !t.code.some(f => hasCode(r[f]))) add('REQUIRED', t.code.length > 1 ? t.code.join(' | ') : t.code[0]);
  }
  // dates: real FHIR date, not before the birth date, not in the future, period end not before start
  const birth = ctx.birthDates && t && t.subject && r[t.subject] && typeof r[t.subject].reference === 'string'
    ? bounds(ctx.birthDates.get((REF_RE.exec(r[t.subject].reference) || [])[2])) : null;
  const asOf = ctx.asOf === undefined ? NaN : asMs(ctx.asOf);
  const checkDate = (s, path) => {
    const b = bounds(s);
    if (!b) return add('BAD_DATE', path), null;
    if (!Number.isNaN(asOf) && b[0] > asOf) add('BAD_DATE', path);
    else if (birth && r.resourceType !== 'Patient' && b[1] < birth[0]) add('BAD_DATE', path);
    return b;
  };
  for (const f of (t && t.dates) || []) {
    const v = r[f];
    if (!present(v)) continue;
    if (v && typeof v === 'object') {
      const s = present(v.start) ? checkDate(v.start, f + '.start') : null;
      const e = present(v.end) ? checkDate(v.end, f + '.end') : null;
      if (s && e && e[1] < s[0]) add('BAD_DATE', f);
    } else checkDate(v, f);
  }
  // codings and quantities anywhere in the resource
  const walk = (node, path) => {
    if (Array.isArray(node)) return node.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.coding)) node.coding.forEach((c, i) => { if (c && present(c.code) && !present(c.system)) add('CODE_NO_SYSTEM', `${path}.coding[${i}]`); });
    if (path.endsWith('valueQuantity') && 'value' in node && !(typeof node.value === 'number' && Number.isFinite(node.value))) add('BAD_VALUE', `${path}.value`);
    for (const k of Object.keys(node)) walk(node[k], path ? `${path}.${k}` : k);
  };
  walk(r, '');
  // references that must resolve inside the same batch
  if (ctx.known) {
    const refs = [];
    if (t && t.subject) refs.push(t.subject);
    for (const f of (t && t.refs) || []) refs.push(f);
    for (const f of new Set(refs)) {
      const v = r[f];
      for (const [x, p] of Array.isArray(v) ? v.map((y, i) => [y, `${f}[${i}]`]) : [[v, f]]) {
        const s = x && typeof x.reference === 'string' ? x.reference : null;
        if (!s || s.startsWith('#') || s.startsWith('urn:')) continue;   // contained and urn references are not judged here
        const m = REF_RE.exec(s);
        if (!m || !ctx.known.has(`${m[1]}/${m[2]}`)) add('BROKEN_REF', p + '.reference');
      }
    }
  }
  return issues;
}

// Only a bad date, a bad value and a missing subject make a value unusable; every other issue is listed and the value stays usable.
function makesInvalid(issue) {
  if (issue.code === 'BAD_DATE' || issue.code === 'BAD_VALUE') return true;
  return issue.code === 'REQUIRED' && (issue.path === 'subject' || issue.path === 'patient');
}

function validateBatch(resources, opts = {}) {
  const list = (resources || []).filter(x => x && typeof x === 'object');
  const known = new Set(), birthDates = new Map();
  for (const r of list) {
    if (typeof r.id !== 'string' || !r.id || typeof r.resourceType !== 'string') continue;
    known.add(`${r.resourceType}/${r.id}`);
    if (r.resourceType === 'Patient' && typeof r.birthDate === 'string' && bounds(r.birthDate)) birthDates.set(r.id, r.birthDate);
  }
  const issues = [], byRef = new Map(), invalid = new Set();
  for (const r of list) {
    const found = validateResource(r, { asOf: opts.asOf, birthDates, known });
    if (!found.length) continue;
    const key = `${found[0].ref.resource}/${found[0].ref.id}`;
    byRef.set(key, (byRef.get(key) || []).concat(found));
    if (found.some(makesInvalid)) invalid.add(key);
    issues.push(...found);
  }
  return { issues, byRef, invalid };
}

module.exports = {
  CODES, validateResource, validateBatch, makesInvalid, bounds,
  selftest() {
    const assert = require('assert');
    const asOf = '2026-12-16T00:00:00Z';
    const codes = (r, ctx) => validateResource(r, Object.assign({ asOf }, ctx)).map(i => `${i.code}:${i.path}`);
    const ok = { resourceType: 'Observation', id: 'o1', status: 'final', subject: { reference: 'Patient/p1' },
      code: { coding: [{ system: 'http://loinc.org', code: '4548-4' }] }, effectiveDateTime: '2026-01-05T09:00:00Z', valueQuantity: { value: 7.1, unit: '%' } };
    assert.deepStrictEqual(codes(ok), []);
    // REQUIRED
    assert.deepStrictEqual(codes({}), ['REQUIRED:resourceType', 'REQUIRED:id']);
    assert.deepStrictEqual(codes({ resourceType: 'Observation', id: 'o2' }), ['REQUIRED:subject', 'REQUIRED:status', 'REQUIRED:code']);
    assert.deepStrictEqual(codes({ resourceType: 'MedicationRequest', id: 'm1', status: 'active', subject: { reference: 'Patient/p1' } }), ['REQUIRED:medicationCodeableConcept | medicationReference']);
    assert.deepStrictEqual(codes({ resourceType: 'Immunization', id: 'i1', status: 'completed', patient: { reference: 'Patient/p1' }, vaccineCode: { text: 'flu' } }), []);
    // BAD_DATE: not a date, impossible day, no time zone, future, before birth, period ends before it starts
    for (const d of ['yesterday', '2026-02-30', '2026-01-05T09:00:00', '2027-01-01', '2026-13']) assert.deepStrictEqual(codes({ ...ok, effectiveDateTime: d }), ['BAD_DATE:effectiveDateTime'], d);
    assert.deepStrictEqual(codes({ ...ok, effectiveDateTime: '2026' }), [], 'a year that has started is not in the future');
    assert.deepStrictEqual(codes({ ...ok, effectiveDateTime: '1969-12-31' }, { birthDates: new Map([['p1', '1970-01-01']]) }), ['BAD_DATE:effectiveDateTime']);
    assert.deepStrictEqual(codes({ ...ok, effectiveDateTime: undefined, effectivePeriod: { start: '2026-03-01', end: '2026-02-01' } }), ['BAD_DATE:effectivePeriod']);
    assert.deepStrictEqual(codes({ ...ok, effectiveDateTime: '2027-01-01' }, { asOf: undefined }), [], 'no asOf, no future check');
    // CODE_NO_SYSTEM: reported; text only is not an issue
    assert.deepStrictEqual(codes({ ...ok, code: { coding: [{ code: '4548-4' }] } }), ['CODE_NO_SYSTEM:code.coding[0]']);
    assert.deepStrictEqual(codes({ ...ok, code: { text: 'HbA1c' } }), []);
    // BAD_VALUE
    assert.deepStrictEqual(codes({ ...ok, valueQuantity: { value: '7.1' } }), ['BAD_VALUE:valueQuantity.value']);
    assert.deepStrictEqual(codes({ ...ok, valueQuantity: { value: null } }), ['BAD_VALUE:valueQuantity.value']);
    assert.deepStrictEqual(codes({ ...ok, valueQuantity: { unit: '%' } }), [], 'no value given is not a bad value (completeness, part 2)');
    // BROKEN_REF and batch behaviour
    const patient = { resourceType: 'Patient', id: 'p1', birthDate: '1980-05-01' };
    const batch = validateBatch([patient, ok,
      { ...ok, id: 'o3', subject: { reference: 'Patient/ghost' } },
      { ...ok, id: 'o4', encounter: { reference: 'Encounter/e9' } },
      { ...ok, id: 'o5', effectiveDateTime: '1970-01-01' },
      { ...ok, id: 'o6', code: { coding: [{ code: 'x' }] } },
      { ...ok, id: 'o7', encounter: { reference: 'urn:uuid:1234' } }], { asOf });
    assert.deepStrictEqual(batch.issues.map(i => `${i.ref.id}:${i.code}:${i.path}`),
      ['o3:BROKEN_REF:subject.reference', 'o4:BROKEN_REF:encounter.reference', 'o5:BAD_DATE:effectiveDateTime', 'o6:CODE_NO_SYSTEM:code.coding[0]']);
    assert.deepStrictEqual([...batch.invalid], ['Observation/o5']);   // a broken reference and a code with no system leave the value usable
    assert.deepStrictEqual(batch.issues[0].ref, { resource: 'Observation', id: 'o3' });
    assert.deepStrictEqual([...validateBatch([{ ...ok, subject: undefined }], { asOf }).invalid], ['Observation/o1']);   // missing subject: invalid
    assert.strictEqual(validateBatch([]).issues.length, 0);
    console.log('data-quality self-test: ok');
  },
};

if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
