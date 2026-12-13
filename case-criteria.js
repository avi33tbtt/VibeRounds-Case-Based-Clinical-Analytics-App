'use strict';
// Row L6c: criteria check, core. Runs a cohort block tree (pattern-query.js) over ONE case basket and says, per case and per block, met or not met.
// Exact codes only (and V1 text match): descendants / ancestors need the code query builder, enrichment (V3, V5) needs approved codes. Both are refused, not guessed.
// Pure except check(), which takes a READ-ONLY pool (the route, row L7, passes it and does the audit and the permission check).
//
//   prepare({ scope, suffixes, patientIds, model, asOf }) -> { ok:false, errors } | { ok:true, sql, params, order, explain, mode }
//   check(db, same input)                                  -> { ok:false, errors } | { ok, asOf, mode, explain, blocks, cases }
//     blocks: [{ id, block, label }] in the order the compiler numbered them (blk1, blk2 ...)
//     cases:  [{ patientId, met, blocks: [{ id, block, label, met }], failing: [id ...] }]   (a block "met" means the case matches that block's own condition)
// Self-test:  node case-criteria.js --selftest

const PQ = require('./pattern-query');
const PB = require('./pattern-blocks');
const CV = require('./case-criteria-views');

const ALLOWED_MODES = ['v1', 'v2', 'v4'];
const SHIFT = 2;   // the views use $1 (patient ids) and $2 (as-of date); the compiler numbers its own parameters from $1

// The compiler asks knowledge.snomedQuery._test for sysCase (turns a stored system text into snomed / icd10 / loinc / rxnorm / cvx / other).
// knowledge.js is a pinned copy of the cohort file and this app's copy of the helper is not exported, so the same function is installed here, once, at run time.
const DEF_SYS = { dx: 'snomed', pr: 'snomed', al: 'snomed', ob: 'loinc', rx: 'rxnorm', im: 'cvx' };
function sysCase(domainKey, codeExpr, sysExpr) {
  const s = `lower(COALESCE(${sysExpr}, ''))`;
  const fb = domainKey === 'dx'
    ? `CASE WHEN ${codeExpr}::text ~ '^[A-Za-z][0-9]{2}(\\.[0-9A-Za-z]{1,4})?$' THEN 'icd10' WHEN ${codeExpr}::text ~ '^[0-9]{6,18}$' THEN 'snomed' ELSE 'other' END`
    : `'${DEF_SYS[domainKey]}'`;
  return `(CASE WHEN btrim(${s}) = '' THEN ${fb} WHEN ${s} LIKE '%snomed%' THEN 'snomed' WHEN ${s} ~ 'icd-?10' THEN 'icd10' WHEN ${s} LIKE '%loinc%' THEN 'loinc' WHEN ${s} LIKE '%rxnorm%' THEN 'rxnorm' WHEN ${s} LIKE '%cvx%' THEN 'cvx' ELSE 'other' END)`;
}
function ensureSysCase() {
  const K = require('./knowledge').snomedQuery._test;
  if (typeof K.sysCase !== 'function') K.sysCase = sysCase;
  return K;
}

// $1::text -> $3::text ... (every compiled placeholder carries a ::type; values are never pasted into the text)
const shift = (sql, n) => String(sql).replace(/\$(\d+)::/g, (_, d) => '$' + (Number(d) + n) + '::');

const LABEL = Object.fromEntries(PB.BLOCKS.map(b => [b.id, b.label]));

// Row L9b: the checks of prepare() without a basket, so a saved check can be validated the same way. -> { ok, errors } | { ok, model }
function validateModel(model) {
  const v = PQ.validate(model);
  if (!v.ok) return { ok: false, errors: v.errors };
  const errors = [];
  if (!ALLOWED_MODES.includes(v.model.mode)) errors.push({ id: null, message: 'The criteria check supports V1, V2 and V4. ' + v.model.mode.toUpperCase() + ' needs approved enrichment codes.' });
  (function walk(n) {
    if (n.block && n.match && n.match !== 'exact') errors.push({ id: n.id, message: 'The criteria check matches exact codes only; "' + n.match + '" is not available yet.' });
    (n.children || []).forEach(walk);
  })(v.model.root);
  return errors.length ? { ok: false, errors } : { ok: true, model: v.model };
}

function prepare(input) {
  const { scope, suffixes, patientIds, model, asOf } = input || {};
  const v = validateModel(model);
  if (!v.ok) return { ok: false, errors: v.errors };
  let views;
  try { views = CV.buildCriteriaViews(scope, suffixes, patientIds, { asOf }); } catch (e) { return { ok: false, errors: [{ id: null, message: e.message }] }; }
  ensureSysCase();
  const c = PQ.compile(v.model, {});
  const names = c.order.map((_, i) => 'blk' + (i + 1));
  const ctes = shift(c.sql.ctes, SHIFT), select = shift(c.sql.select, SHIFT);
  const parts = ["SELECT 'result' AS blk, patient_id FROM (" + select + ') r'].concat(names.map(n => "SELECT '" + n + "' AS blk, patient_id FROM " + n));
  const sql = views.with + (ctes ? ',\n' + ctes : '') + '\n' + parts.join(' UNION ALL ');
  return { ok: true, sql, params: views.params.concat(c.params), order: c.order, explain: c.explain, mode: v.model.mode, asOf: views.asOf, patientIds: views.params[0] };
}

async function check(db, input) {
  const p = prepare(input);
  if (!p.ok) return p;
  const rows = (await db.query(p.sql, p.params)).rows || [];
  const hit = new Map();   // blk -> Set of patient ids
  for (const r of rows) { if (!hit.has(r.blk)) hit.set(r.blk, new Set()); hit.get(r.blk).add(String(r.patient_id)); }
  const blocks = p.order.map(n => ({ id: n.id, block: n.block, label: LABEL[n.block] || n.block }));
  const has = (blk, id) => !!hit.get(blk) && hit.get(blk).has(id);
  const cases = p.patientIds.map(id => {
    const per = blocks.map((b, i) => Object.assign({}, b, { met: has('blk' + (i + 1), id) }));
    return { patientId: id, met: has('result', id), blocks: per, failing: per.filter(b => !b.met).map(b => b.id) };
  });
  return { ok: true, asOf: p.asOf, mode: p.mode, explain: p.explain, blocks, cases };
}

module.exports = { prepare, check, validateModel, shift, sysCase, ensureSysCase, ALLOWED_MODES };

module.exports.selftest = () => {
  const assert = require('assert');
  assert.strictEqual(shift('a = $1::text AND b = $12::int', 2), 'a = $3::text AND b = $14::int');
  const model = { mode: 'v2', root: { op: 'and', children: [{ block: 'condition', codes: [{ sys: 'icd10', code: 'E11.9' }] }, { block: 'demographic', age: { op: 'gte', value: 40 } }] } };
  const p = prepare({ scope: 'batch:demo1', suffixes: ['demo1'], patientIds: ['p-1'], model, asOf: '2026-12-13' });
  assert.ok(p.ok, JSON.stringify(p.errors));
  assert.ok(p.sql.startsWith('WITH p AS (') && p.sql.includes('blk1 AS (') && p.sql.includes("'result' AS blk"));
  assert.deepStrictEqual(p.params[0], ['p-1']);
  console.log('case-criteria selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
