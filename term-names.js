'use strict';
// Shows the name of each term next to its code in result tables. The demo dictionary name is kept; a code it does not know takes
// the name stored with the chosen cases' own records. Presentation only: it runs after the analytics, which still work on codes.
const CS = require('./case-scope');

const SOURCES = {
  dx: ['fhir_diagnosis', 'code', 'code'], rx: ['fhir_medication', 'medication_code', 'medicationCodeableConcept'],
  ob: ['fhir_observation', 'code', 'code'], al: ['fhir_allergy', "json_content->'code'->'coding'->0->>'code'", 'code']
};
const NAME_COL = /^(Name|Condition) \(demo dictionary\)$/;
// Which records a table's codes come from, read from its title (after any template or run-all heading).
const domainOf = title => {
  const t = String(title).split(': ').pop();
  return /allerg/i.test(t) ? 'al' : /drug|supply/i.test(t) ? 'rx' : /problem|condition/i.test(t) ? 'dx' : /test|lab|vital|values by day/i.test(t) ? 'ob' : null;
};

async function storedNames(db, scope, patientIds, domain) {
  const [table, column, concept] = SOURCES[domain];   // constants only
  const found = (await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE $1", [table.replace(/_/g, '\\_') + '\\_%'])).rows;
  const suffixes = CS.scopeSuffixes(scope, found.map(r => String(r.table_name).slice(table.length + 1))).filter(s => /^[a-z0-9_]{1,30}$/.test(s));
  if (!suffixes.length) return new Map();
  const one = s => `SELECT ${column}::text AS code, COALESCE(json_content->'${concept}'->'coding'->0->>'display', json_content->'${concept}'->>'text') AS name FROM ${table}_${s} WHERE patient_id = ANY($1)`;
  const rows = (await db.query(`SELECT code, MIN(left(btrim(name), 200)) AS name FROM (${suffixes.map(one).join(' UNION ALL ')}) x WHERE NULLIF(btrim(name), '') IS NOT NULL GROUP BY code`, [patientIds])).rows;
  return new Map(rows.map(r => [String(r.code).trim(), r.name]));
}

// -> a new Result (the input is not changed: it may be cached). If names cannot be read, the result is returned as it was.
async function addTermNames(result, { db, scope, patientIds, logger } = {}) {
  if (!db || !result || !Array.isArray(result.sections)) return result;
  const cache = new Map();
  try {
    const sections = [];
    for (const s of result.sections) {
      const at = s.kind === 'table' && Array.isArray(s.cols) ? s.cols.indexOf('Code') : -1, domain = at < 0 ? null : domainOf(s.title);
      if (!domain) { sections.push(s); continue; }
      let name = s.cols.findIndex(c => NAME_COL.test(c));
      if (name >= 0 && s.rows.every(r => r[name])) { sections.push(s); continue; }
      if (!cache.has(domain)) cache.set(domain, await storedNames(db, scope, patientIds, domain));
      const names = cache.get(domain), lookup = r => names.get(String(r[at]).trim()) || null;
      if (name < 0) { sections.push({ ...s, cols: [...s.cols, 'Name'], rows: s.rows.map(r => [...r, lookup(r)]) }); continue; }
      let filled = false;
      const rows = s.rows.map(r => { const n = !r[name] && lookup(r); if (!n) return r; filled = true; const copy = [...r]; copy[name] = n; return copy; });
      sections.push(filled ? { ...s, rows, cols: s.cols.map((c, i) => (i === name ? c.replace(' (demo dictionary)', '') : c)) } : s);
    }
    return { ...result, sections };
  } catch (e) {
    if (logger && logger.error) logger.error('term names could not be read:', e && e.message);
    return result;
  }
}

module.exports = { addTermNames, domainOf };
