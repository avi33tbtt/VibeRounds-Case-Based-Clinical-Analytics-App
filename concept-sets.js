// H01: concept-set resolver (docs/HIERARCHY_PLAN.md). PROTOTYPE. Synthetic data only. Not for clinical use.
//
// resolveConceptSet(db, { domain, anchors, tables, extraCodes }) -> { pairs, systems, exactOnly }
//   anchors     codes a run asks about: 'code' (any system) or { code, system: 'snomed' | 'icd10' | ... }
//   tables      the fhir_* tables of the chosen population for this domain (no snomed_dictionary build needed)
//   extraCodes  codes in scope that are not in those tables (approved enrichment codes): { code, system }
//   pairs       { code, anchor, system }: every code in scope that IS an anchor or sits under one, in the same system.
//               An anchor also pairs with itself, so joining a view on `code` keeps it beside any broader anchor.
//               A code under two anchors has two pairs.
//   systems     code systems of the codes in scope
//   exactOnly   those of them with no hierarchy loaded: their codes match exactly, and the caller must say so
// Nothing is mapped across code systems. Cycles in a loaded file are harmless (UNION drops repeated rows).
'use strict';
const SQ = require('./knowledge').snomedQuery;
const { DOMAINS, SYS_LABEL } = SQ;
const { sysCase, pairsOf } = SQ._test;

const TABLE_OK = /^fhir_[a-z]+(_[A-Za-z0-9_]+)?$/;   // names go into the SQL text, so nothing else is accepted
const MAX_ANCHORS = 500;                               // pairsOf cuts longer lists; refuse instead of answering for only a part

async function resolveConceptSet(db, { domain, anchors, tables, extraCodes } = {}) {
  if (!Object.hasOwn(DOMAINS, domain)) throw Object.assign(new Error('Unknown domain.'), { status: 400 });
  if (Array.isArray(anchors) && anchors.length > MAX_ANCHORS) throw Object.assign(new Error(`At most ${MAX_ANCHORS} codes.`), { status: 400 });
  const d = DOMAINS[domain], list = Array.isArray(tables) ? tables : [];
  for (const t of list) if (!TABLE_OK.test(t)) throw new Error(`Bad table name: ${t}`);
  const picked = pairsOf(anchors), extra = (Array.isArray(extraCodes) ? extraCodes : []).filter(x => x && x.code);

  // codes in scope with their system key; $1 / $2 are the extra codes
  const parts = list.map(t => `SELECT (${d.code})::text AS code, ${sysCase(domain, d.code, d.system)} AS sys FROM ${t}`);
  parts.push(`SELECT x.code, ${sysCase(domain, 'x.code', 'x.system')} AS sys FROM unnest($1::text[], $2::text[]) x(code, system)`);
  const data = `data AS (SELECT DISTINCT code, sys FROM (${parts.join(' UNION ALL ')}) u WHERE code IS NOT NULL AND code <> '')`;
  const extraParams = [extra.map(x => String(x.code).trim()), extra.map(x => String(x.system || ''))];

  // no hierarchy was ever set up: no view, so no links
  const hasEdges = !!(await db.query(`SELECT to_regclass('public.code_edges') IS NOT NULL AS ok`)).rows[0].ok;
  const linked = new Set(hasEdges ? (await db.query('SELECT DISTINCT sys FROM code_edges')).rows.map(r => r.sys) : []);
  const systems = (await db.query(`WITH ${data} SELECT DISTINCT sys FROM data ORDER BY sys`, extraParams)).rows.map(r => r.sys);
  const exactOnly = systems.filter(s => !linked.has(s));
  if (!picked.length) return { pairs: [], systems, exactOnly };

  const walk = hasEdges ? 'UNION SELECT w.sys, w.anchor, e.child FROM w JOIN code_edges e ON e.sys = w.sys AND e.parent = w.code' : '';
  const sql = `WITH RECURSIVE ${data},
    a AS (SELECT CASE WHEN s.sys = '' THEN k.sys ELSE s.sys END AS sys, s.code FROM unnest($3::text[], $4::text[]) s(sys, code)
          JOIN unnest($5::text[]) k(sys) ON s.sys = '' OR s.sys = k.sys),
    w(sys, anchor, code) AS (SELECT sys, code, code FROM a ${walk})
    SELECT DISTINCT data.code, w.anchor, data.sys AS system FROM w JOIN data ON data.sys = w.sys AND data.code = w.code
    ORDER BY w.anchor, data.code, data.sys`;
  const pairs = (await db.query(sql, [...extraParams, picked.map(x => x.sys), picked.map(x => x.code), Object.keys(SYS_LABEL)])).rows;
  return { pairs, systems, exactOnly };
}

module.exports = { resolveConceptSet };
