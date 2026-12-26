'use strict';
// Case scope (tracker row C1a): the one place that decides what a "case" and a "case basket" are. Pure functions, no database.
// Plan: CD-1 (a case is one patient in one batch scope; a Case Set is 1 to 20 cases) and section 4.
//
//   scope key      batch:<suffix>   one imported batch (tables fhir_*_<suffix>)
//                  group:<base>     every batch whose suffix is <base> or <base>_<number>   (same keys as case_sets.batch_scope)
//   patient id     a FHIR id: letters, digits, "-" and "." only, 1 to 64 characters. Anything else is refused, so an id can never
//                  carry SQL, a path or a separator. A patient whose id does not fit cannot be put in a basket.
//   case key       <scope key>/<patient id>, for example  batch:demo1/syndemodefault23-p1
//   basket         1 to MAX_CASES case keys that all share ONE scope key (no pooling across scopes), no repeats
// Orphans: cases whose patient is no longer in the scope (the batch was re-imported or deleted). The caller reads the ids that exist
// from the database and passes them in; this file never touches it.
// Self-test:  node case-scope.js --selftest

const MAX_CASES = 20, MAX_SUFFIX = 30, MAX_ID = 64;
const SCOPE_RE = /^(group|batch):([a-z0-9_]+)$/;
const ID_RE = /^[A-Za-z0-9.-]{1,64}$/;

const sanitize = s => String(s).replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
const baseOf = suffix => String(suffix).replace(/(_\d+)$/, '');

// dropdown or stored value -> canonical scope key, or null (same rule as the cohort app's population keys)
function toScopeKey(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t || t.length > 255) return null;
  let type = 'batch', name = t;
  if (/^group:/i.test(t)) { type = 'group'; name = t.slice(6); } else if (/^batch:/i.test(t)) name = t.slice(6);
  name = sanitize(name);
  return name && name.length <= MAX_SUFFIX ? `${type}:${name}` : null;
}
function parseScope(key) {
  const m = typeof key === 'string' ? SCOPE_RE.exec(key) : null;
  return m && m[2].length <= MAX_SUFFIX ? { type: m[1], name: m[2] } : null;
}
// the batch suffixes (of those that exist) that a scope covers
function scopeSuffixes(key, allSuffixes) {
  const p = parseScope(key);
  if (!p) return [];
  const all = (allSuffixes || []).map(s => String(s).toLowerCase());
  return p.type === 'batch' ? all.filter(s => s === p.name) : all.filter(s => baseOf(s) === p.name);
}
const scopeExists = (key, allSuffixes) => scopeSuffixes(key, allSuffixes).length > 0;

const validPatientId = id => typeof id === 'string' && ID_RE.test(id);
function caseKey(scope, patientId) {
  if (!parseScope(scope)) throw new Error('Invalid scope key');
  if (!validPatientId(patientId)) throw new Error('Invalid patient id');
  return `${scope}/${patientId}`;
}
// "/" cannot occur in a scope key or a patient id, so the first one splits the key
function parseCaseKey(key) {
  if (typeof key !== 'string') return null;
  const i = key.indexOf('/');
  if (i < 0) return null;
  const scope = key.slice(0, i), patientId = key.slice(i + 1);
  return parseScope(scope) && validPatientId(patientId) ? { scope, patientId, key } : null;
}

// Checks a basket given as an array of case keys. Never throws; errors are readable strings (an empty list means ok).
// Repeats are dropped (counted in `duplicates`); the first scope fixes the basket's scope and any other scope is an error.
function validateBasket(keys, { max = MAX_CASES } = {}) {
  const errors = [];
  if (!Array.isArray(keys)) return { ok: false, scope: null, patientIds: [], keys: [], duplicates: 0, errors: ['A basket must be a list of case keys.'] };
  const seen = new Set(), good = [];
  let scope = null, duplicates = 0, bad = 0, mixed = false;
  for (const k of keys) {
    const c = parseCaseKey(k);
    if (!c) { bad++; continue; }
    if (scope === null) scope = c.scope; else if (c.scope !== scope) { mixed = true; continue; }
    if (seen.has(c.patientId)) { duplicates++; continue; }
    seen.add(c.patientId); good.push(c);
  }
  if (bad) errors.push(`${bad} case key(s) are not valid (expected <batch:name or group:name>/<patient id>).`);
  if (mixed) errors.push('All cases in a basket must come from the same batch or group.');
  if (!good.length && !bad && !mixed) errors.push('A basket needs at least one case.');
  if (good.length > max) errors.push(`A basket can hold at most ${max} cases (got ${good.length}).`);
  const ok = !errors.length && good.length > 0;
  return { ok, scope, patientIds: good.map(c => c.patientId), keys: good.map(c => c.key), duplicates, errors };
}
// scope + patient ids (the shape stored in case_sets) -> the same validation
const basketFromSet = (scope, patientIds, opts) => validateBasket(Array.isArray(patientIds) ? patientIds.map(id => (parseScope(scope) && validPatientId(id) ? `${scope}/${id}` : `invalid/${String(id)}`)) : null, opts);

// `existingIds`: the patient ids found in the scope now (array or Set). Orphans keep their order.
function findOrphans(basket, existingIds) {
  const have = existingIds instanceof Set ? existingIds : new Set(existingIds || []);
  const present = [], orphans = [];
  for (const id of (basket && basket.patientIds) || []) (have.has(id) ? present : orphans).push(id);
  return { present, orphans };
}

// ---- Scoped views (tracker row C1b) ------------------------------------------------------------------------------------------
// buildScopedViews(scope, allSuffixes, patientIds, { aliases, text }) -> { with, params, aliases, suffixes }
//   `with` is a  WITH p AS (...), dx AS (...), ...  clause (no trailing space, no query after it). Every patient-level view is the UNION ALL of
//   the batch tables the scope covers, restricted with  patient_id = ANY($1::text[])  so only the basket's patients are visible.
//   The ids travel as ONE bound parameter (params[0]); nothing from the caller is ever pasted into the SQL text. The only text built from
//   input is the table names, and those come from suffixes that must (a) exist in allSuffixes and (b) match the suffix pattern again here.
//   json_content is left out of the views on purpose (raw FHIR can hold names and free text; the explorer reads it by its own audited route).
//   Row D3c1: the same option also adds code, code_system and recorded_date to al (see TEXT_COLS).
//   Row D5b3: and display and note to pr (procedure name, narrative; the code stays in code).
//   Row D5a4: and display and note to en (visit type text, narrative; the class code stays in encounter_type).
//   Row C3: and ref_low, ref_high, ref_unit to ob (the reference range the SOURCE stored on the result, referenceRange[0]: numbers only when the stored text is a plain number, else null; nothing computed or guessed).
//   Row D4a3: and display, note and abnormal_flag to ob (display as dx; note as dx and rx; abnormal_flag is the first interpretation code the SOURCE stored, nothing computed).
//   Row D1d2: opt-in `{ text: true }` adds three DERIVED text columns to dx and rx (and, from D3c1, al): display (name, 200 characters), status (source status code,
//   50) and note (narrative with tags stripped, 400 characters; the same limits as the Explorer drawer). json_content itself is still never a
//   column; its only appearance is inside the fixed expressions in TEXT_COLS below. Without `text` the views are exactly as before. Free text can
//   hold names, so only an analytic that needs text (V1, status) asks for it, and the engine passes the option (row D1d3).
//   `ref` is the organization table: reference data with no patient_id, limited to the same batches.
//   Row HC2: opt-in `{ match }` (the answer of case-match.js resolveMatch) includes subtypes in dx and pr. A record under a broader code is returned
//   with code = that code, the recorded one in source_code; a record under two has one row for each, with the same rid (count records by rid).
//   display (text option) takes the broader code's name; note stays as recorded. Without `match` the SQL is unchanged.
// Alias map: p patient, dx diagnosis, ob observation, rx medication, pr procedure, en encounter, al allergy, im immunization, ref organization.
const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const VIEW_DEFS = {
  p:   { tbl: 'fhir_patient',      cols: ['fhir_resource_id', 'patient_id', 'gender', 'birth_date', 'ingestion_batch_id'] },
  dx:  { tbl: 'fhir_diagnosis',    cols: ['fhir_resource_id', 'patient_id', 'code', 'code_system', 'onset_date', 'ingestion_batch_id'] },
  ob:  { tbl: 'fhir_observation',  cols: ['fhir_resource_id', 'patient_id', 'code', 'code_system', 'value', 'unit', 'effective_date', 'ingestion_batch_id'] },
  rx:  { tbl: 'fhir_medication',   cols: ['fhir_resource_id', 'patient_id', 'medication_code', 'prescribed_date', 'ingestion_batch_id'] },
  pr:  { tbl: 'fhir_procedure',    cols: ['fhir_resource_id', 'patient_id', 'code', 'performed_date', 'ingestion_batch_id'] },
  en:  { tbl: 'fhir_encounter',    cols: ['fhir_resource_id', 'patient_id', 'encounter_type', 'start_date', 'end_date', 'ingestion_batch_id'] },
  al:  { tbl: 'fhir_allergy',      cols: ['fhir_resource_id', 'patient_id', 'substance', 'reaction', 'severity', 'ingestion_batch_id'] },
  im:  { tbl: 'fhir_immunization', cols: ['fhir_resource_id', 'patient_id', 'vaccine_code', 'occurrence_date', 'ingestion_batch_id'] },
  ref: { tbl: 'fhir_organization', cols: ['fhir_resource_id', 'name', 'city', 'state', 'zip'], noPatient: true }
};
const VIEW_ALIASES = Object.keys(VIEW_DEFS);
const NOTE_EXPR = "left(regexp_replace(regexp_replace(COALESCE(json_content->'text'->>'div', ''), '<[^>]*>', ' ', 'g'), '\\s+', ' ', 'g'), 400)";
// Row C3: a stored range limit becomes a number only when the text is a plain number (digits, optional sign and decimals, at most 12 + 6 digits), so one odd value never fails a whole query on a cast.
const REF_NUM = x => `CASE WHEN btrim(${x}) ~ '^-?[0-9]{1,12}([.][0-9]{1,6})?$' THEN btrim(${x})::numeric END`;
const TEXT_COLS = {   // alias -> [[column name, fixed SQL expression]]; constants, nothing from a caller is ever pasted in
  dx: [['display', "left(COALESCE(json_content->'code'->'coding'->0->>'display', json_content->'code'->>'text'), 200)"], ['status', "left(json_content->'clinicalStatus'->'coding'->0->>'code', 50)"], ['note', NOTE_EXPR]],
  rx: [['display', "left(COALESCE(json_content->'medicationCodeableConcept'->'coding'->0->>'display', json_content->'medicationCodeableConcept'->>'text'), 200)"], ['status', "left(json_content->>'status', 50)"], ['note', NOTE_EXPR]],
  // Row D3c1: allergy code, code system and recorded date (the table keeps only the display text in `substance`). recorded_date is the first 10
  // characters (YYYY-MM-DD) as TEXT, only when the stored value starts like a date, so one odd value cannot make a whole query fail on a cast.
  al: [['code', "left(json_content->'code'->'coding'->0->>'code', 50)"], ['code_system', "left(json_content->'code'->'coding'->0->>'system', 255)"], ['recorded_date', "CASE WHEN json_content->>'recordedDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN left(json_content->>'recordedDate', 10) END"]],
  // Row D4a3: observation test name (display, 200), narrative (note, 400, tags stripped) and the abnormal flag exactly as the source stored it (first
  // interpretation coding code, cut at 50). No flag is ever worked out from a value or a range.
  ob: [['display', "left(COALESCE(json_content->'code'->'coding'->0->>'display', json_content->'code'->>'text'), 200)"], ['note', NOTE_EXPR], ['abnormal_flag', "left(json_content->'interpretation'->0->'coding'->0->>'code', 50)"],
    ['ref_low', REF_NUM("json_content->'referenceRange'->0->'low'->>'value'")], ['ref_high', REF_NUM("json_content->'referenceRange'->0->'high'->>'value'")],
    ['ref_unit', "left(COALESCE(NULLIF(btrim(json_content->'referenceRange'->0->'low'->>'unit'), ''), NULLIF(btrim(json_content->'referenceRange'->0->'high'->>'unit'), ''), NULLIF(btrim(json_content->'referenceRange'->0->'low'->>'code'), ''), NULLIF(btrim(json_content->'referenceRange'->0->'high'->>'code'), '')), 40)"]],
  // Row D5a4: encounter visit type text (display, 200: first type coding display, else type text, else class display) and narrative (note, 400, tags stripped).
  // encounter_type (the class code as stored) is unchanged. Nothing is worked out from the text.
  en: [['display', "left(COALESCE(json_content->'type'->0->'coding'->0->>'display', json_content->'type'->0->>'text', json_content->'class'->>'display'), 200)"], ['note', NOTE_EXPR]],
  // Row D5b3: procedure name (display, 200: first code coding display, else code text) and narrative (note, 400, tags stripped). The procedure code and date columns are unchanged.
  pr: [['display', "left(COALESCE(json_content->'code'->'coding'->0->>'display', json_content->'code'->>'text'), 200)"], ['note', NOTE_EXPR]]
};

// Row J1d1: opt-in `{ facts: true }` adds the source facts of an observation exactly as the SOURCE stored them: status (code, 50), effective_dt (effectiveDateTime text, 40)
// and last_updated (meta.lastUpdated text, 40). Short codes and time text only, no free text. Nothing is worked out, zoned or defaulted here.
const FACT_COLS = { ob: [['status', "left(json_content->>'status', 50)"], ['effective_dt', "left(json_content->>'effectiveDateTime', 40)"], ['last_updated', "left(json_content->'meta'->>'lastUpdated', 40)"]] };

const sqlText = v => `'${String(v).replace(/'/g, "''")}'`;
// One view with subtypes rolled up: a small (code, system, anchor) map joined on code AND system.
function rolledView(a, d, sfx, extra, links) {
  const { sysCase } = require('./knowledge').snomedQuery._test, { CODE_OK } = require('./case-match');
  if (!Array.isArray(links) || !links.every(x => x && CODE_OK.test(x.code) && CODE_OK.test(x.anchor) && /^[a-z0-9]+$/.test(x.system) && !/[$\\]/.test(x.anchorName))) throw new Error('Invalid match codes');
  const hidden = a === 'pr' ? ["left(json_content->'code'->'coding'->0->>'system', 255) AS match_sys"] : [];   // pr has no system column
  const body = sfx.map(x => `SELECT ${d.cols.concat(extra.map(([n, e]) => `${e} AS ${n}`), hidden).join(', ')} FROM "${d.tbl}_${x}" WHERE patient_id = ANY($1::text[])`).join(' UNION ALL ');
  const moved = 'm.anchor IS NOT NULL';
  const names = [...new Map(links.map(x => [x.anchor, x.anchorName]))];
  const name = names.length ? `CASE m.anchor ${names.map(([c, n]) => `WHEN ${sqlText(c)} THEN ${sqlText(n)}`).join(' ')} END` : 'NULL::text';
  const cols = d.cols.concat(extra.map(([n]) => n)).map(n => (n === 'code' ? 'COALESCE(m.anchor, v.code) AS code' : n === 'display' ? `CASE WHEN ${moved} THEN ${name} ELSE v.display END AS display` : `v.${n}`));
  const map = links.length ? `VALUES ${links.map(x => `(${sqlText(x.code)}, ${sqlText(x.system)}, ${sqlText(x.anchor)})`).join(', ')}` : 'SELECT NULL::text, NULL::text, NULL::text WHERE false';
  const sys = sysCase(a, 'v.code', a === 'dx' ? 'v.code_system' : 'v.match_sys');
  return `${a}_map(code, sys, anchor) AS (${map}), ${a} AS (SELECT ${cols.join(', ')}, v.code AS source_code, v.rid FROM (SELECT b.*, row_number() OVER () AS rid FROM (${body}) b) v LEFT JOIN ${a}_map m ON m.code = v.code AND m.sys = ${sys})`;
}

function buildScopedViews(scope, allSuffixes, patientIds, opts = {}) {
  if (!parseScope(scope)) throw new Error('Invalid scope key');
  const sfx = scopeSuffixes(scope, allSuffixes);
  if (!sfx.length) throw new Error('Scope has no batches');
  if (!sfx.every(x => SUFFIX_RE.test(x))) throw new Error('Invalid batch suffix');
  if (!Array.isArray(patientIds) || !patientIds.length || patientIds.length > MAX_CASES) throw new Error(`Patient ids: 1 to ${MAX_CASES} required`);
  if (!patientIds.every(validPatientId)) throw new Error('Invalid patient id');
  if (new Set(patientIds).size !== patientIds.length) throw new Error('Repeated patient id');
  const want = opts.aliases === undefined ? VIEW_ALIASES : opts.aliases;
  if (!Array.isArray(want) || !want.length || !want.every(a => Object.prototype.hasOwnProperty.call(VIEW_DEFS, a))) throw new Error('Unknown view alias');
  if (opts.text !== undefined && typeof opts.text !== 'boolean') throw new Error('The text option must be true or false');
  if (opts.facts !== undefined && typeof opts.facts !== 'boolean') throw new Error('The facts option must be true or false');
  if (opts.ranges !== undefined && typeof opts.ranges !== 'boolean') throw new Error('The ranges option must be true or false');
  if (opts.match !== undefined && !(opts.match && opts.match.mode === 'subtypes' && opts.match.codes)) throw new Error('The match option must be the answer of resolveMatch');
  const aliases = VIEW_ALIASES.filter(a => want.includes(a));
  const parts = aliases.map(a => {
    const d = VIEW_DEFS[a], cols = opts.text && TEXT_COLS[a] ? TEXT_COLS[a] : (opts.ranges && a === 'ob' ? TEXT_COLS.ob.filter(c => /^(ref_|abnormal_flag$)/.test(c[0])) : []), extra = cols.concat(opts.facts && FACT_COLS[a] ? FACT_COLS[a] : []).map(([n, e]) => `${e} AS ${n}`);   // `ranges`: only the source range and the source's own flag of ob (ref_low, ref_high, ref_unit, abnormal_flag: numbers and a code), no free text
    if (opts.match && (a === 'dx' || a === 'pr')) return rolledView(a, d, sfx, cols.concat(opts.facts && FACT_COLS[a] ? FACT_COLS[a] : []), opts.match.codes[a]);
    const sel = sfx.map(x => `SELECT ${d.cols.concat(extra).join(', ')} FROM "${d.tbl}_${x}"${d.noPatient ? '' : ' WHERE patient_id = ANY($1::text[])'}`);
    return `${a} AS (${sel.join(' UNION ALL ')})`;
  });
  return { with: `WITH ${parts.join(', ')}`, params: [patientIds.slice()], aliases, suffixes: sfx };
}

module.exports = { MAX_CASES, MAX_ID, sanitize, baseOf, toScopeKey, parseScope, scopeSuffixes, scopeExists, validPatientId, caseKey, parseCaseKey, validateBasket, basketFromSet, findOrphans, VIEW_ALIASES, TEXT_COLS, buildScopedViews };

module.exports.selftest = () => {
  const assert = require('assert'), M = module.exports;
  // scope keys
  assert.strictEqual(M.toScopeKey('Demo Pack-1'), 'batch:demo_pack_1'); assert.strictEqual(M.toScopeKey('group:Demo'), 'group:demo'); assert.strictEqual(M.toScopeKey(' BATCH:X '), 'batch:x');
  for (const v of [null, undefined, 5, '', '   ', '___', 'group:', 'x'.repeat(31)]) assert.strictEqual(M.toScopeKey(v), null, String(v));
  assert.deepStrictEqual(M.parseScope('group:demo'), { type: 'group', name: 'demo' });
  for (const v of ['group:Demo', 'batch:a-b', 'batch:', 'x:y', 'batch:a/b', "batch:a'; DROP TABLE x;--", null, 'batch:' + 'x'.repeat(31)]) assert.strictEqual(M.parseScope(v), null, String(v));
  const all = ['demo', 'demo_2', 'demo_pack', 'other'];
  assert.deepStrictEqual(M.scopeSuffixes('group:demo', all), ['demo', 'demo_2']); assert.deepStrictEqual(M.scopeSuffixes('batch:demo', all), ['demo']);
  assert.deepStrictEqual(M.scopeSuffixes('batch:nope', all), []); assert.deepStrictEqual(M.scopeSuffixes('junk', all), []); assert.ok(M.scopeExists('group:demo_pack', all) && !M.scopeExists('group:zzz', all));
  // patient ids: injection-style, separators, length, types
  for (const id of ['syndemodefault23-p1', 'a.b-c', 'A1', 'x'.repeat(64)]) assert.ok(M.validPatientId(id), id);
  for (const id of ["p1'; DROP TABLE fhir_patient_demo;--", 'p1" OR "1"="1', 'a/b', 'a\\b', '../x', 'a b', 'a\nb', 'a;b', 'p1)--', '%27', 'x'.repeat(65), '', ' ', 'é', 'a\u0000b', null, undefined, 7, {}, ['p1']]) assert.ok(!M.validPatientId(id), JSON.stringify(id));
  // case keys
  assert.strictEqual(M.caseKey('batch:demo', 'p1'), 'batch:demo/p1'); assert.deepStrictEqual(M.parseCaseKey('group:demo/p-1.x'), { scope: 'group:demo', patientId: 'p-1.x', key: 'group:demo/p-1.x' });
  assert.throws(() => M.caseKey('batch:demo', "p1'; --"), /patient id/); assert.throws(() => M.caseKey('nope', 'p1'), /scope/);
  for (const k of ['batch:demo', 'batch:demo/', '/p1', 'batch:demo/p1/p2', "batch:demo/p1'; DROP TABLE x;--", 'batch:demo/a b', 5, null]) assert.strictEqual(M.parseCaseKey(k), null, String(k));
  // basket rules
  let b = M.validateBasket(['batch:demo/p1', 'batch:demo/p2', 'batch:demo/p1']);
  assert.ok(b.ok); assert.strictEqual(b.scope, 'batch:demo'); assert.deepStrictEqual(b.patientIds, ['p1', 'p2']); assert.strictEqual(b.duplicates, 1);
  const n = k => Array.from({ length: k }, (_, i) => `batch:demo/p${i}`);
  assert.ok(M.validateBasket(n(1)).ok); assert.ok(M.validateBasket(n(20)).ok);
  b = M.validateBasket(n(21)); assert.ok(!b.ok && /at most 20/.test(b.errors[0]));
  b = M.validateBasket([]); assert.ok(!b.ok && /at least one/.test(b.errors[0]));
  b = M.validateBasket(['batch:demo/p1', 'batch:other/p2']); assert.ok(!b.ok && /same batch or group/.test(b.errors.join()));
  b = M.validateBasket(['batch:demo/p1', 'group:demo/p2']); assert.ok(!b.ok, 'batch and group of the same name are different scopes');
  b = M.validateBasket(['batch:demo/p1', "batch:demo/x'; --"]); assert.ok(!b.ok && /not valid/.test(b.errors[0]));
  b = M.validateBasket(['nonsense']); assert.ok(!b.ok && !/at least one/.test(b.errors.join()));
  assert.ok(!M.validateBasket('batch:demo/p1').ok && !M.validateBasket(null).ok && !M.validateBasket({}).ok);
  assert.ok(M.validateBasket(n(25), { max: 30 }).ok, 'max can be raised by the caller');
  b = M.basketFromSet('group:demo', ['p1', 'p2']); assert.ok(b.ok && b.scope === 'group:demo');
  assert.ok(!M.basketFromSet('group:demo', ['p1', "p2'; --"]).ok); assert.ok(!M.basketFromSet('bad', ['p1']).ok); assert.ok(!M.basketFromSet('group:demo', 'p1').ok); assert.ok(!M.basketFromSet('group:demo', []).ok);
  // orphans
  const o = M.findOrphans(M.validateBasket(['batch:demo/p1', 'batch:demo/p2', 'batch:demo/p3']), ['p2', 'zzz']);
  assert.deepStrictEqual(o, { present: ['p2'], orphans: ['p1', 'p3'] });
  assert.deepStrictEqual(M.findOrphans(M.validateBasket(n(2)), new Set(['p0', 'p1'])), { present: ['p0', 'p1'], orphans: [] });
  assert.deepStrictEqual(M.findOrphans(null, ['p1']), { present: [], orphans: [] });
  // scoped views: one bound parameter, no input in the SQL text, injection-style ids refused
  const sv = M.buildScopedViews('group:demo', ['demo', 'demo_2', 'demo_pack', 'other'], ['p1', 'p2']);
  assert.deepStrictEqual(sv.suffixes, ['demo', 'demo_2']); assert.deepStrictEqual(sv.params, [['p1', 'p2']]); assert.deepStrictEqual(sv.aliases, M.VIEW_ALIASES);
  assert.ok(sv.with.startsWith('WITH p AS (') && sv.with.includes('"fhir_diagnosis_demo_2"') && !sv.with.includes('demo_pack') && !sv.with.includes('other') && !sv.with.includes('json_content'));
  assert.ok(!/p1|p2/.test(sv.with), 'ids are never in the SQL text'); assert.strictEqual((sv.with.match(/\$1::text\[\]/g) || []).length, 16, '8 patient views x 2 batches');
  assert.ok(!/ref AS \([^)]*\$1/.test(sv.with), 'ref has no patient filter');
  const one = M.buildScopedViews('batch:demo', ['demo'], ['p1'], { aliases: ['dx', 'p'] }); assert.deepStrictEqual(one.aliases, ['p', 'dx']); assert.ok(!one.with.includes('fhir_observation'));
  for (const ids of [["p1'; DROP TABLE x;--"], ['a/b'], [], null, 'p1', ['p1', 'p1'], Array.from({ length: 21 }, (_, i) => 'p' + i), [5]]) assert.throws(() => M.buildScopedViews('batch:demo', ['demo'], ids), /patient id|Patient ids|Repeated/i, JSON.stringify(ids));
  for (const sc of ['junk', null, 'batch:a-b']) assert.throws(() => M.buildScopedViews(sc, ['demo'], ['p1']), /scope/i);
  assert.throws(() => M.buildScopedViews('batch:nope', ['demo'], ['p1']), /no batches/);
  assert.throws(() => M.buildScopedViews('batch:demo', ['demo"; DROP'], ['p1']), /no batches/);
  for (const al of [['zz'], [], 'p', ['p', 'toString'], ['__proto__']]) assert.throws(() => M.buildScopedViews('batch:demo', ['demo'], ['p1'], { aliases: al }), /alias/i, JSON.stringify(al));
  // derived text columns (row D1d2): opt-in, dx and rx only, json_content only inside the fixed expressions
  const strip = w => Object.values(M.TEXT_COLS).flat().reduce((t, [, e]) => t.split(e).join(''), w);
  const tx = M.buildScopedViews('batch:demo', ['demo'], ['p1'], { text: true });
  assert.ok(!sv.with.includes(' AS note') && !strip(tx.with).includes('json_content'), 'json_content only inside the fixed expressions');
  assert.strictEqual((tx.with.match(/ AS note/g) || []).length, 5); assert.deepStrictEqual(Object.keys(M.TEXT_COLS), ['dx', 'rx', 'al', 'ob', 'en', 'pr']);
  assert.deepStrictEqual(M.TEXT_COLS.pr.map(c => c[0]), ['display', 'note']);
  assert.deepStrictEqual(M.TEXT_COLS.en.map(c => c[0]), ['display', 'note']);
  assert.deepStrictEqual(M.TEXT_COLS.al.map(c => c[0]), ['code', 'code_system', 'recorded_date']); assert.deepStrictEqual(M.TEXT_COLS.ob.map(c => c[0]), ['display', 'note', 'abnormal_flag', 'ref_low', 'ref_high', 'ref_unit']);
  const refs = M.TEXT_COLS.ob.filter(c => /^ref_/.test(c[0])); assert.ok(refs.every(([, e]) => !/\$\d|;|--/.test(e)), 'fixed expressions only'); assert.ok(/~ '\^-\?\[0-9\]\{1,12\}/.test(refs[0][1]) && /::numeric END$/.test(refs[0][1]) && /::numeric END$/.test(refs[1][1]), 'numeric-safe cast');
  assert.ok(!/ AS ref_/.test(sv.with) && /AS ref_low/.test(tx.with) && /AS ref_unit/.test(tx.with), 'the range columns come with the text option only');
  assert.strictEqual(M.buildScopedViews('batch:demo', ['demo'], ['p1'], { text: false }).with, M.buildScopedViews('batch:demo', ['demo'], ['p1']).with);
  for (const bad of ['yes', 1, null]) assert.throws(() => M.buildScopedViews('batch:demo', ['demo'], ['p1'], { text: bad }), /text option/);
  console.log('case-scope.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
