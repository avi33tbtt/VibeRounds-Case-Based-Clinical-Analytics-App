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

module.exports = { MAX_CASES, MAX_ID, sanitize, baseOf, toScopeKey, parseScope, scopeSuffixes, scopeExists, validPatientId, caseKey, parseCaseKey, validateBasket, basketFromSet, findOrphans };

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
  console.log('case-scope.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
