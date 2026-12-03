'use strict';
// Checks for row G3a1: case-enrich.js, the enrichment lookup for V3 / V5 as a layer apart from the scoped views. Stub client; one real-database test when TEST_DATABASE_URL is set.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { withEnrichment, tablePresent, stamp, USABLE } = require('../case-enrich');
const CS = require('../case-scope');

const W = 'WITH p AS (SELECT 1), dx AS (SELECT 1)';

test('the lookup is added after the views: one CTE pair per domain, constants only, no new parameter', () => {
  const sql = withEnrichment(W, ['dx', 'rx', 'ob', 'pr', 'al']);
  assert.ok(sql.startsWith(W + ', enr_dx AS ('));
  for (const d of ['dx', 'rx', 'ob', 'pr', 'al']) { assert.ok(sql.includes(`enr_${d} AS (`), d); assert.ok(sql.includes(`${d}_e AS (SELECT v.*`), d); assert.ok(sql.includes(`domain = '${d}'`), d); }
  assert.ok(!/\$\d/.test(sql)); assert.ok(sql.includes('public.code_enrichment'));
});

test('only approved or edited, confirmed decisions with a system and a code are used', () => {
  assert.match(USABLE, /status IN \('approved', 'edited'\)/); assert.match(USABLE, /assertion = 'confirmed'/); assert.match(USABLE, /system/); assert.match(USABLE, /code/);
  assert.doesNotMatch(USABLE, /proposed|rejected|suspected|negated/);
});

test('a source code wins: the enriched columns are joined only where the source code is empty, and no date column is ever added', () => {
  const sql = withEnrichment(W, ['dx', 'rx', 'al']);
  assert.ok(sql.includes("NULLIF(btrim(COALESCE(v.code::text, '')), '') IS NULL")); assert.ok(sql.includes("NULLIF(btrim(COALESCE(v.medication_code::text, '')), '') IS NULL"));
  assert.doesNotMatch(sql, /enrich_(date|start|end|onset)/); assert.deepStrictEqual([...new Set([...sql.matchAll(/AS (enrich_\w+)/g)].map(m => m[1]))].sort(), ['enrich_code', 'enrich_display', 'enrich_system']);
});

test('the text key is the cohort expression over the domain name column (allergies use substance)', () => {
  const sql = withEnrichment(W, ['dx', 'al']);
  assert.ok(sql.includes("e.text_key = NULLIF(left(lower(btrim(regexp_replace(COALESCE((v.display)::text, ''), '\\s+', ' ', 'g'))), 500), '')")); assert.ok(sql.includes('COALESCE((v.substance)::text'));
});

test('without the table the lookups are empty and the table is not named', () => {
  const sql = withEnrichment(W, ['dx'], { table: false });
  assert.ok(sql.includes('WHERE FALSE')); assert.ok(!sql.includes('code_enrichment')); assert.ok(sql.includes('dx_e AS ('));
});

test('bad input is a 400: unknown or repeated domain, immunizations, empty list, not a WITH clause', () => {
  for (const d of [[], ['im'], ['xx'], ['dx', 'dx'], ['__proto__'], 'dx', [1], null]) assert.throws(() => withEnrichment(W, d), e => e.status === 400 && e.code === 'BAD_REQUEST', JSON.stringify(d));
  assert.throws(() => withEnrichment(W, ['im']), /text column/);
  for (const w of ['', 'SELECT 1', null, undefined, 5]) assert.throws(() => withEnrichment(w, ['dx']), e => e.status === 400);
});

test('stamp is none without the table, else the count and last change of the usable decisions', async () => {
  const log = [], mk = (ok, row) => ({ query: async q => { log.push(q); return { rows: [/to_regclass/.test(q) ? { ok } : row] }; } });
  assert.strictEqual(await stamp(mk(false)), 'none'); assert.strictEqual(log.length, 1);
  assert.strictEqual(await stamp(mk(true, { n: 3, t: '2026-12-03 10:00:00' })), '3.2026-12-03 10:00:00'); assert.match(log[log.length - 1], /status IN \('approved', 'edited'\)/);
  assert.strictEqual(await tablePresent(mk(true)), true); assert.strictEqual(await tablePresent(mk(false)), false);
});

test('the scoped views are untouched: case-scope.js does not mention enrichment, and its default output has no enrich column', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'case-scope.js'), 'utf8'), /enrich/i);
  const v = CS.buildScopedViews('batch:demo', ['demo'], ['p1'], { aliases: ['p', 'dx'], text: true }); assert.doesNotMatch(v.with, /enrich/i);
});

const DB = process.env.TEST_DATABASE_URL;
test('on a real database the lookup fills only records with no source code, from usable decisions only', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), pool = new Pool({ connectionString: DB }), c = await pool.connect();
  try {
    if (!(await tablePresent(c))) return;   // schema not initialised here
    await c.query('BEGIN');
    const ins = (key, status, assertion, code) => c.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('dx', $1, 'http://snomed.info/sct', $2, 'D', $3, $4, 'x', NOW()) ON CONFLICT (domain, text_key) DO UPDATE SET status = EXCLUDED.status, assertion = EXCLUDED.assertion, code = EXCLUDED.code, system = EXCLUDED.system, reviewed_by = 'x', reviewed_at = NOW()", [key, code, assertion, status]);
    await ins('zz sugar', 'approved', 'confirmed', '111'); await ins('zz htn', 'proposed', 'confirmed', '222'); await ins('zz neg', 'approved', 'negated', '333'); await ins('zz cough', 'edited', 'confirmed', '444');
    const sql = withEnrichment("WITH dx AS (SELECT * FROM (VALUES ('ZZ  Sugar', NULL::text), ('zz htn', ''), ('zz neg', NULL), ('zz cough', '999'), ('zz cough', NULL)) AS t(display, code))", ['dx']);
    const rows = (await c.query(`${sql} SELECT display, code, enrich_code FROM dx_e ORDER BY display, code NULLS FIRST`)).rows;
    assert.deepStrictEqual(rows.map(r => [r.display, r.code, r.enrich_code]), [['ZZ  Sugar', null, '111'], ['zz cough', null, '444'], ['zz cough', '999', null], ['zz htn', '', null], ['zz neg', null, null]]);
  } finally { try { await c.query('ROLLBACK'); } catch { /* released below */ } c.release(); await pool.end(); }
});
