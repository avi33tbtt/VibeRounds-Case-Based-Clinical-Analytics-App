'use strict';
// Enrichment lookup for V3 / V5 (tracker row G3a1). A SEPARATE layer: the scoped views (case-scope.js) are NOT changed, so V1, V2 and V4 read exactly what they read before.
// A V3 / V5 analytic asks for the lookup and joins it itself; the person reviews and approves codes in their own place (the Code review box, rows G2b4a to G2b4c).
//   withEnrichment(withClause, domains, { table = true }) -> a longer WITH clause: `withClause` (the scoped views with { text: true }) plus, per domain,
//       enr_<d>  the approved or edited, CONFIRMED decisions that have a system and a code (the same rule as `coverage()` in enrichment.js), by text key;
//       <d>_e    the domain's view rows (`dx`, `rx`, `ob`, `pr`, `al`) with three more columns: enrich_system, enrich_code, enrich_display.
//   The columns are filled ONLY for a record whose source code is empty, so a source code always wins. Nothing is ever filled for a date. A record keeps all its
//   own columns (`v.*`); the text key is made by the same expression as the cohort app (`normSql`), so a decision made there matches here.
//   `table: false` (the table does not exist) gives empty lookups, so the analytic still runs and finds nothing to add.
//   Only constants are pasted into the SQL (domain names come from a fixed list); no value from a caller reaches it, and no parameter is added (the `$1` id list stays the only one).
//   The views must be built with `{ text: true }` (the name column is a text column). The `im` view has no text, so immunizations are refused, as in coverage().
//   tablePresent(client) -> boolean; stamp(client) -> string for the engine's `enrichVersion` (count and last change of the usable decisions, or 'none').
// Read only: SELECTs on the caller's connection (the read-only transaction of the engine). Self-test:  node case-enrich.js --selftest

const { DOMAINS, NOT_COVERED, normSql } = require('./enrichment');

const TABLE = 'public.code_enrichment';
const USABLE = "status IN ('approved', 'edited') AND assertion = 'confirmed' AND NULLIF(btrim(COALESCE(system, '')), '') IS NOT NULL AND NULLIF(btrim(COALESCE(code, '')), '') IS NOT NULL";
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const fail = m => { const e = new Error(m); e.status = 400; e.code = 'BAD_REQUEST'; return e; };

function ctes(domain, table) {
  if (typeof domain === 'string' && has(NOT_COVERED, domain)) throw fail(NOT_COVERED[domain]);
  if (typeof domain !== 'string' || !has(DOMAINS, domain)) throw fail(`domain must be one of ${Object.keys(DOMAINS).join(', ')}.`);
  const D = DOMAINS[domain], src = table
    ? `SELECT text_key, system, code, display FROM ${TABLE} WHERE domain = '${domain}' AND ${USABLE}`
    : 'SELECT NULL::text AS text_key, NULL::text AS system, NULL::text AS code, NULL::text AS display WHERE FALSE';
  const own = `NULLIF(btrim(COALESCE(v.${D.code}::text, '')), '') IS NULL`;
  return [`enr_${domain} AS (${src})`,
    `${domain}_e AS (SELECT v.*, e.system AS enrich_system, e.code AS enrich_code, e.display AS enrich_display FROM ${D.view} v LEFT JOIN enr_${domain} e ON e.text_key = ${normSql('v.' + D.name)} AND ${own})`];
}

function withEnrichment(withClause, domains, { table = true } = {}) {
  if (typeof withClause !== 'string' || !/^WITH\s/i.test(withClause)) throw fail('Give the WITH clause of the scoped views.');
  if (!Array.isArray(domains) || !domains.length || domains.length > Object.keys(DOMAINS).length) throw fail('domains must be a non-empty list.');
  if (new Set(domains).size !== domains.length) throw fail('domains must not repeat.');
  return [withClause, ...domains.flatMap(d => ctes(d, table !== false))].join(', ');
}

async function tablePresent(client) { return !!(await client.query("SELECT to_regclass('public.code_enrichment') IS NOT NULL AS ok")).rows[0].ok; }

async function stamp(client) {
  if (!(await tablePresent(client))) return 'none';
  const r = (await client.query(`SELECT count(*)::int AS n, COALESCE(max(updated_at)::text, '') AS t FROM ${TABLE} WHERE ${USABLE}`)).rows[0];
  return `${r.n}.${r.t}`;
}

module.exports = { withEnrichment, tablePresent, stamp, USABLE, TABLE };

module.exports.selftest = async () => {
  const assert = require('assert'), W = 'WITH p AS (SELECT 1), dx AS (SELECT 1)';
  const sql = withEnrichment(W, ['dx', 'al']);
  assert.ok(sql.startsWith(W + ', enr_dx AS (')); assert.ok(sql.includes('dx_e AS (SELECT v.*, e.system AS enrich_system')); assert.ok(sql.includes('al_e AS (')); assert.ok(sql.includes("domain = 'al'"));
  assert.ok(sql.includes("NULLIF(btrim(COALESCE(v.code::text, '')), '') IS NULL"));   // source code wins
  assert.ok(withEnrichment(W, ['rx']).includes("v.medication_code::text"));
  assert.ok(!/\$\d/.test(sql));   // no parameter added
  assert.ok(withEnrichment(W, ['dx'], { table: false }).includes('WHERE FALSE')); assert.ok(!withEnrichment(W, ['dx'], { table: false }).includes('code_enrichment'));
  for (const bad of [[], ['im'], ['zz'], ['dx', 'dx'], ['__proto__'], 'dx', [1]]) assert.throws(() => withEnrichment(W, bad), e => e.status === 400, JSON.stringify(bad));
  for (const bad of ['', 'SELECT 1', null]) assert.throws(() => withEnrichment(bad, ['dx']), e => e.status === 400);
  assert.strictEqual(await stamp({ query: async q => ({ rows: [{ ok: false }] }) }), 'none');
  assert.strictEqual(await stamp({ query: async q => ({ rows: [/to_regclass/.test(q) ? { ok: true } : { n: 2, t: '2026-12-03 10:00:00' }] }) }), '2.2026-12-03 10:00:00');
  console.log('case-enrich selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
