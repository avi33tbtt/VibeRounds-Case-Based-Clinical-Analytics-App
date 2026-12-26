'use strict';
// Row HC2: "include subtypes" for the case views (the design of Cohort H02; Cohort docs/HIERARCHY_PLAN.md). PROTOTYPE. Synthetic data only.
// resolveMatch(db, scope, allSuffixes, { anchors: { dx, pr }, onlyAsked }) -> pass the answer as buildScopedViews(..., { match }).
// Anchors are the built-in dictionary codes (unless onlyAsked) plus the codes asked about. The links are worked out here, once;
// case-scope.js only writes them into dx and pr. Nothing is mapped across code systems.
const CS = require('./case-scope');
const { resolveConceptSet } = require('./concept-sets');
const T = require('./knowledge').terminology;

// Codes go into the SQL text (the views keep $1 = patient ids only), so only plain code characters are taken.
const CODE_OK = /^[A-Za-z0-9 ._:\/+-]{1,64}$/;
const plainName = s => String(s).replace(/[$\\\u0000-\u001f]/g, ' ').slice(0, 200);

async function resolveMatch(db, scope, allSuffixes, { anchors = {}, onlyAsked = false } = {}) {
  const suffixes = CS.scopeSuffixes(scope, allSuffixes);
  if (!suffixes.length) throw new Error('Scope has no batches');
  const exists = async t => (await db.query('SELECT to_regclass($1) IS NOT NULL AS ok', [`public.${t}`])).rows[0].ok;
  const dictionary = { dx: T.CONDITIONS, pr: T.PROCEDURES };
  const out = { mode: 'subtypes', codes: {}, exactOnly: {}, skipped: [] };
  for (const [d, type] of [['dx', 'diagnosis'], ['pr', 'procedure']]) {
    const tables = [];
    for (const s of suffixes) if (await exists(`fhir_${type}_${s}`)) tables.push(`fhir_${type}_${s}`);
    const asked = [...(onlyAsked ? [] : Object.values(dictionary[d]).map(x => x.code)), ...(anchors[d] || [])];
    const r = await resolveConceptSet(db, { domain: d, anchors: [...new Set(asked.filter(Boolean))], tables });
    const moved = r.pairs.filter(x => x.code !== x.anchor);
    const ok = moved.filter(x => CODE_OK.test(x.code) && CODE_OK.test(x.anchor));
    out.skipped.push(...moved.filter(x => !ok.includes(x)).map(x => x.code));
    // name of each broader code: built-in dictionary, then loaded terminology, then the code itself
    const names = new Map(Object.values(dictionary[d]).map(x => [x.code, x.display || x.label]));
    const want = [...new Set(ok.map(x => x.anchor))].filter(c => !names.get(c));
    for (const t of ['snomed_concept', 'code_dict']) {
      if (!want.length || !(await exists(t))) continue;
      for (const x of (await db.query(`SELECT code, display FROM ${t} WHERE code = ANY($1::text[])`, [want])).rows) if (x.display && !names.get(x.code)) names.set(x.code, x.display);
    }
    out.codes[d] = ok.map(x => ({ code: x.code, anchor: x.anchor, system: x.system, anchorName: plainName(names.get(x.anchor) || x.anchor) }));
    out.exactOnly[d] = r.exactOnly;
  }
  return out;
}

module.exports = { resolveMatch, CODE_OK };
