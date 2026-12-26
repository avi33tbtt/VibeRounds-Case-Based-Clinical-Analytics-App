'use strict';
// Row HC2: "include subtypes" for the case views (the design of Cohort H02; Cohort docs/HIERARCHY_PLAN.md). PROTOTYPE. Synthetic data only.
// resolveMatch(db, scope, allSuffixes, { anchors: { dx, pr }, onlyAsked }) -> pass the answer as buildScopedViews(..., { match }).
// Anchors are the built-in dictionary codes (unless onlyAsked) plus the codes asked about. The links are worked out here, once;
// case-scope.js only writes them into dx and pr. Nothing is mapped across code systems.
const CS = require('./case-scope');
const { resolveConceptSet } = require('./concept-sets');
const T = require('./knowledge').terminology;

// HC3: what a run says about it. CODES is the table id; a report of several steps ends with ONE such table (mergeCodesUsed).
const CODES = 'codes-used';
const TITLE = 'Codes used: include subtypes';
const COLS = ['Records', 'Recorded code', 'Counted as', 'Name of the broader code', 'Code system'];
const SYS = { snomed: 'SNOMED CT', icd10: 'ICD-10', loinc: 'LOINC', rxnorm: 'RxNorm', cvx: 'CVX', other: 'Other / no system' };

// query is the engine's ctx query on views built with `match`, so only codes of these cases are listed. -> { sections, notes }
async function codesUsed(query, match, { enriched = false } = {}) {
  const rows = [], notes = [];
  let repeats = 0;
  for (const [d, label] of [['dx', 'Conditions'], ['pr', 'Procedures']]) {
    const links = new Map(match.codes[d].map(x => [`${x.code}|${x.anchor}`, x]));
    for (const r of await query(`SELECT DISTINCT source_code, code FROM ${d} WHERE code <> source_code ORDER BY 1, 2`)) {
      const x = links.get(`${r.source_code}|${r.code}`) || {};
      rows.push([label, r.source_code, r.code, x.anchorName || r.code, SYS[x.system] || x.system || '']);
    }
    repeats += (await query(`SELECT (count(*) - count(DISTINCT rid))::int AS n FROM ${d}`))[0].n;
  }
  notes.push(rows.length ? `Include subtypes is on: a record under a broader searched code is counted under that code. See "${TITLE}".` : 'Include subtypes is on: no record of these cases is under a broader searched code, so the codes are as recorded.');
  const exact = [...new Set([...match.exactOnly.dx, ...match.exactOnly.pr])];
  if (exact.length) notes.push(`No hierarchy is loaded for ${exact.map(s => SYS[s] || s).join(', ')}, so those codes match exactly.`);
  if (repeats) notes.push(`${repeats} record row(s) are under more than one broader code and are counted under each, so a total across codes counts them more than once.`);
  if (match.skipped.length) notes.push(`${match.skipped.length} code(s) with unusual characters match exactly.`);
  if (enriched) notes.push('Codes added by enrichment match exactly.');
  return { sections: rows.length ? [{ id: CODES, title: TITLE, kind: 'table', cols: COLS.slice(), rows }] : [], notes };
}

// A report repeats the table once per step (id `<prefix>-codes-used`): keep one, at the end, with each line once.
function mergeCodesUsed(result) {
  const mine = s => String(s.id).endsWith(`-${CODES}`) && s.kind === 'table';
  const found = result.sections.filter(mine);
  if (!found.length) return result;
  const rows = [...new Map(found.flatMap(s => s.rows).map(r => [JSON.stringify(r), r])).values()];
  return { ...result, sections: [...result.sections.filter(s => !mine(s)), { id: CODES, title: TITLE, kind: 'table', cols: COLS.slice(), rows }] };
}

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
    // every pair of a code that has a broader one, its pair with itself too: a searched code under a broader one counts under both
    const under = new Set(r.pairs.filter(x => x.code !== x.anchor).map(x => `${x.system}|${x.code}`));
    const moved = r.pairs.filter(x => under.has(`${x.system}|${x.code}`));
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

module.exports = { resolveMatch, codesUsed, mergeCodesUsed, CODE_OK };
