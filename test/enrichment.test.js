'use strict';
// Checks for row G1a: enrichment.js coverage of uncoded strings per case (read only). Stub pool; one real-database test when TEST_DATABASE_URL is set.
const test = require('node:test');
const assert = require('node:assert');
const { coverage, normText, normSql, DOMAINS } = require('../enrichment');
const { EngineError } = require('../case-analytics');

// rows: what the aggregate query returns; stored: code_enrichment rows; noTable: to_regclass says no
function pool({ rows, stored = [], noTable = false, patients = ['p1', 'p2'], suffixes = ['demo'], failAgg = null } = {}) {
  const log = [];
  const client = { async query(q, p) {
    log.push({ q, p });
    if (/information_schema/.test(q)) return { rows: suffixes.map(suffix => ({ suffix })) };
    if (/DISTINCT patient_id FROM p/.test(q)) return { rows: patients.map(patient_id => ({ patient_id })) };
    if (/GROUP BY 1, 2, 3/.test(q)) { if (failAgg) throw failAgg; return { rows }; }
    if (/to_regclass/.test(q)) return { rows: [{ ok: !noTable }] };
    if (/FROM code_enrichment/.test(q)) return { rows: stored.filter(x => p[1].includes(x.text_key)) };
    return { rows: [] }; }, release(e) { log.released = true; log.releasedWith = e; } };
  return { getPool: () => ({ connect: async () => client }), log };
}
const run = (pl, o = {}) => coverage({ ...pl, scope: 'batch:demo', patientIds: ['p1', 'p2'], domain: 'dx', ...o });
const ROWS = [
  { patient_id: 'p1', text_key: null, has_src: true, n: 3 }, { patient_id: 'p1', text_key: 'sugar diabetes', has_src: false, n: 2 }, { patient_id: 'p1', text_key: 'htn', has_src: false, n: 1 },
  { patient_id: 'p2', text_key: 'sugar diabetes', has_src: false, n: 1 }, { patient_id: 'p2', text_key: null, has_src: false, n: 2 }];
const APPROVED = { text_key: 'sugar diabetes', status: 'approved', assertion: 'confirmed', system: 'http://snomed.info/sct', code: '44054006', confidence: '0.95' };

test('normText and normSql make the cohort text key', () => {
  assert.strictEqual(normText('  Chest \t\n Pain  '), 'chest pain'); assert.strictEqual(normText(''), null); assert.strictEqual(normText(undefined), null);
  assert.strictEqual(normText('y'.repeat(501)).length, 500);
  assert.match(normSql('display'), /^NULLIF\(left\(lower\(btrim\(regexp_replace\(COALESCE\(\(display\)::text, ''\), '\\s\+', ' ', 'g'\)\)\), 500\), ''\)$/);
});

test('counts per case add up: coded by source, by approved enrichment, still uncoded, no text', async () => {
  const pl = pool({ rows: ROWS, stored: [APPROVED] }), r = await run(pl);
  assert.deepStrictEqual(r.cases, [{ case: 'p1', records: 6, codedBySource: 3, codedByEnrichment: 2, stillUncoded: 1, uncodedWithoutText: 0 }, { case: 'p2', records: 3, codedBySource: 0, codedByEnrichment: 1, stillUncoded: 0, uncodedWithoutText: 2 }]);
  assert.deepStrictEqual(r.totals, { cases: 2, records: 9, codedBySource: 3, codedByEnrichment: 3, stillUncoded: 1, uncodedWithoutText: 2 });
  for (const c of r.cases) assert.strictEqual(c.records, c.codedBySource + c.codedByEnrichment + c.stillUncoded + c.uncodedWithoutText);
});

test('only an approved or edited, confirmed row with system and code counts; proposed, rejected, suspected, negated and incomplete rows do not', async () => {
  for (const over of [{ status: 'proposed' }, { status: 'rejected' }, { assertion: 'suspected' }, { assertion: 'negated' }, { code: null }, { system: null }]) {
    const r = await run(pool({ rows: ROWS, stored: [{ ...APPROVED, ...over }] }));
    assert.strictEqual(r.totals.codedByEnrichment, 0, JSON.stringify(over)); assert.strictEqual(r.totals.stillUncoded, 4);
  }
  assert.strictEqual((await run(pool({ rows: ROWS, stored: [{ ...APPROVED, status: 'edited' }] }))).totals.codedByEnrichment, 3);
});

test('strings: records and number of cases, most records first, stored decision attached, no case ids inside', async () => {
  const r = await run(pool({ rows: ROWS, stored: [{ ...APPROVED, status: 'proposed' }] }));
  assert.deepStrictEqual(r.strings.map(s => [s.text, s.records, s.cases]), [['sugar diabetes', 3, 2], ['htn', 1, 1]]);
  assert.deepStrictEqual(r.strings[0].enrichment, { status: 'proposed', assertion: 'confirmed', system: 'http://snomed.info/sct', code: '44054006', confidence: 0.95 }); assert.strictEqual(r.strings[1].enrichment, null);
  assert.doesNotMatch(JSON.stringify(r.strings), /p1|p2/);
  const small = await run(pool({ rows: ROWS }), { limit: 1 }); assert.strictEqual(small.strings.length, 1); assert.strictEqual(small.stringsTotal, 2); assert.ok(small.truncated); assert.match(small.notes.join(' '), /first 1 of 2/);
});

test('a missing code_enrichment table means no enrichment, not an error; coded-only cases look nothing up', async () => {
  const a = pool({ rows: ROWS, noTable: true }), r = await run(a);
  assert.strictEqual(r.totals.codedByEnrichment, 0); assert.match(r.notes.join(' '), /does not exist/); assert.ok(!a.log.some(x => /FROM code_enrichment/.test(x.q)));
  const b = pool({ rows: [{ patient_id: 'p1', text_key: null, has_src: true, n: 2 }] }), r2 = await run(b);
  assert.ok(!b.log.some(x => /code_enrichment/.test(x.q))); assert.deepStrictEqual(r2.strings, []);
});

test('read only: one READ ONLY transaction, always rolled back, ids and domain bound, scoped views for the chosen patients only', async () => {
  const pl = pool({ rows: ROWS, stored: [APPROVED] }); await run(pl);
  const qs = pl.log.map(x => x.q); assert.strictEqual(qs[1], 'BEGIN READ ONLY'); assert.strictEqual(qs[qs.length - 1], 'ROLLBACK'); assert.ok(pl.log.released);
  assert.ok(qs.some(q => /^SET LOCAL statement_timeout/.test(q)));
  const agg = pl.log.find(x => /GROUP BY 1, 2, 3/.test(x.q)); assert.deepStrictEqual(agg.p[0], ['p1', 'p2']); assert.match(agg.q, /patient_id = ANY\(\$1::text\[\]\)/); assert.doesNotMatch(agg.q, /json_content\b(?!->)/);
  const dec = pl.log.find(x => /FROM code_enrichment/.test(x.q)); assert.strictEqual(dec.p[0], 'dx'); assert.match(dec.q, /domain = \$1/); assert.ok(!qs.some(q => /\b(INSERT|UPDATE|DELETE|DROP|ALTER)\b/i.test(q)));
});

test('every domain has a constant name and code column; immunizations are refused; bad input is 400 before any query', async () => {
  for (const [d, x] of Object.entries(DOMAINS)) { assert.match(x.name, /^[a-z_]+$/); assert.match(x.code, /^[a-z_]+$/); const pl = pool({ rows: [] }); await run(pl, { domain: d }); assert.match(pl.log.find(y => /GROUP BY 1, 2, 3/.test(y.q)).q, new RegExp(`FROM ${x.view}\\)`)); }
  const bad = async (o, code) => { const pl = pool({ rows: [] }); await assert.rejects(run(pl, o), e => e instanceof EngineError && e.status === 400, JSON.stringify(o)); assert.strictEqual(pl.log.length, 0, 'no query'); };
  await bad({ domain: 'im' }); await bad({ domain: 'xx' }); await bad({ domain: undefined }); await bad({ domain: '__proto__' }); await bad({ limit: 0 }); await bad({ limit: 1001 }); await bad({ scope: 'nonsense' });
  await assert.rejects(run(pool({ rows: [] }), { patientIds: ['p1', 'p1'] }), e => e.status === 400);
});

test('errors: unknown scope 404, a missing case 404, a database failure is a plain 500 without its text', async () => {
  await assert.rejects(run(pool({ rows: [], suffixes: ['other'] })), e => e.status === 404 && e.code === 'SCOPE_NOT_FOUND');
  await assert.rejects(run(pool({ rows: [], patients: ['p1'] })), e => e.status === 404 && e.code === 'CASES_NOT_FOUND');
  const pl = pool({ rows: [], failAgg: new Error('secret: Alice has diabetes') });
  await assert.rejects(run(pl), e => e instanceof EngineError && e.status === 500 && !/Alice/.test(e.message)); assert.strictEqual(pl.log[pl.log.length - 1].q, 'ROLLBACK');
});

const DB = process.env.TEST_DATABASE_URL, quiet = { log() {}, warn() {}, error() {}, info() {} };
test('on a real database coverage of the text-only demo case matches plain counts; a stored decision moves records to "coded by enrichment"', { skip: DB ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), S = require('../server'), { buildDemoPack } = require('../demo-pack');
  const pool_ = new Pool({ connectionString: DB });
  for (const x of (await pool_.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent','code_enrichment'))")).rows) await pool_.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S.createApp({ pool: pool_, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (path, b) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(b) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId);
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'enrx', bundle: pack.bundle })).status, 200);
    for (const [d, tbl, codeCol] of [['dx', 'fhir_diagnosis', 'code'], ['rx', 'fhir_medication', 'medication_code'], ['ob', 'fhir_observation', 'code'], ['pr', 'fhir_procedure', 'code'], ['al', 'fhir_allergy', "json_content->'code'->'coding'->0->>'code'"]]) {
      const r = await coverage({ getPool: () => pool_, scope: 'batch:enrx', patientIds: ids, domain: d });
      for (const c of r.cases) {
        const q = (await pool_.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE NULLIF(btrim(COALESCE((${codeCol})::text, '')), '') IS NOT NULL)::int AS coded FROM ${tbl}_enrx WHERE patient_id = $1`, [c.case])).rows[0];
        assert.deepStrictEqual([c.records, c.codedBySource], [q.n, q.coded], `${d} ${c.case}`);
        assert.strictEqual(c.records, c.codedBySource + c.codedByEnrichment + c.stillUncoded + c.uncodedWithoutText);
      }
    }
    const before = await coverage({ getPool: () => pool_, scope: 'batch:enrx', patientIds: ids, domain: 'dx' });
    assert.strictEqual(before.totals.codedByEnrichment, 0);
    if (before.strings.length) {
      const s = before.strings[0];
      await pool_.query("INSERT INTO code_enrichment (domain, text_key, system, code, display, assertion, status, reviewed_by, reviewed_at) VALUES ('dx', $1, 'http://snomed.info/sct', '1', 'x', 'confirmed', 'approved', 'test', NOW())", [s.text]);
      const after = await coverage({ getPool: () => pool_, scope: 'batch:enrx', patientIds: ids, domain: 'dx' });
      assert.strictEqual(after.totals.codedByEnrichment, before.totals.codedByEnrichment + s.records); assert.strictEqual(after.totals.stillUncoded, before.totals.stillUncoded - s.records);
    }
  } finally { await new Promise(r => srv.close(r)); await pool_.end(); }
});

// ---- G1b: candidate codes for strings (reference data only; the matching is the vendored cohort code) ----
const { candidates, withCandidates, MAX_STRINGS } = require('../enrichment');
const T = require('../terminology');
const mkPool = (rows = [], fail = null) => { const seen = []; return { seen, query: async (sql, p) => { seen.push({ sql, p }); if (fail) throw fail; return { rows }; } }; };
const SNOMED_ROWS = [{ code: '44054006', display: 'Diabetes mellitus type 2', code_system: T.SYSTEMS.snomed, patients: 40, in_data: true, src: 'dictionary' }];

test('candidates: real codes from the demo dictionary, repeats collapse, no database call outside dx and pr', async () => {
  const pool = mkPool(), r = await candidates({ pool, domain: 'rx', strings: ['Amox 500mg', 'xyzzy', '  AMOX   500mg '] });
  assert.deepStrictEqual(r.counts, { strings: 2, withCandidates: 1, unverified: 1 });
  assert.deepStrictEqual(r.results.map(x => [x.text, x.status]), [['amox 500mg', 'candidates'], ['xyzzy', 'unverified']]);
  assert.deepStrictEqual([r.results[0].candidates[0].code, r.results[0].candidates[0].system], [T.MEDICATIONS.amoxicillin.code, T.SYSTEMS.rxnorm]); assert.deepStrictEqual(r.results[1].candidates, []);
  assert.strictEqual(pool.seen.length, 0); assert.strictEqual(r.sources.snomed, false);
  for (const [d, s, code] of [['ob', 'glycated hemoglobin', T.LABS.hba1c.code], ['al', 'penicillin allergy', T.ALLERGENS.penicillin.code], ['im', 'flu shot', T.IMMUNIZATIONS.influenza.code]])
    assert.strictEqual((await candidates({ pool, domain: d, strings: [s] })).results[0].candidates[0].code, code, d);
});

test('candidates: dx also reads the SNOMED reference tables with the string as a bound parameter; a missing table means dictionary only', async () => {
  const pool = mkPool(SNOMED_ROWS), r = await candidates({ pool, domain: 'dx', strings: ['sugar diabetes'] });
  assert.ok(r.results[0].candidates.some(c => c.code === '44054006') && r.sources.snomed === true);
  assert.ok(pool.seen.length > 0 && pool.seen.every(q => Array.isArray(q.p) && !/sugar/i.test(q.sql) && /^\s*SELECT/i.test(q.sql)), 'reads only, string never in the SQL text');
  const none = await candidates({ pool: mkPool([], Object.assign(new Error('relation "snomed_dictionary" does not exist'), { code: '42P01' })), domain: 'dx', strings: ['sugar diabetes'] });
  assert.strictEqual(none.sources.snomed, false); assert.strictEqual(none.counts.strings, 1);
});

test('candidates: accepts coverage entries; at most 8 candidates, each with system, code, display, score and source only', async () => {
  const r = await candidates({ pool: mkPool(SNOMED_ROWS), domain: 'dx', strings: [{ text: 'diabetes', records: 3, cases: 1, enrichment: null }] });
  for (const c of r.results[0].candidates) { assert.ok(c.system && c.code && c.display && typeof c.score === 'number' && c.source); assert.deepStrictEqual(Object.keys(c).filter(k => !['system', 'code', 'display', 'score', 'source', 'in_data'].includes(k)), []); }
  assert.ok(r.results[0].candidates.length <= 8); assert.doesNotMatch(JSON.stringify(r), /records|cases/);
});

test('candidates: bad input is 400 before any query; a failing database is a plain 500 without its text', async () => {
  const bad = async o => { const pool = mkPool(); await assert.rejects(candidates({ pool, domain: 'dx', strings: ['a'], ...o }), e => e instanceof EngineError && e.status === 400, JSON.stringify(o).slice(0, 60)); assert.strictEqual(pool.seen.length, 0); };
  await bad({ domain: 'xx' }); await bad({ domain: undefined }); await bad({ domain: '__proto__' }); await bad({ strings: [] }); await bad({ strings: 'a' }); await bad({ strings: [5] }); await bad({ strings: [{}] });
  await bad({ strings: ['   '] }); await bad({ strings: ['x'.repeat(501)] }); await bad({ strings: Array.from({ length: MAX_STRINGS + 1 }, (_, i) => 's' + i) });
  await assert.rejects(candidates({ domain: 'dx', strings: ['a'] }), e => e.status === 500);
  await assert.rejects(candidates({ pool: mkPool([], new Error('secret: Alice')), domain: 'dx', strings: ['sugar diabetes'] }), e => e instanceof EngineError && e.status === 500 && !/Alice/.test(e.message));
  assert.strictEqual((await candidates({ pool: mkPool(), domain: 'rx', strings: Array.from({ length: MAX_STRINGS }, (_, i) => 'drug' + i) })).counts.strings, MAX_STRINGS);
});

test('withCandidates: only strings still waiting (no decision or a proposal) get candidates; decided ones are counted and left alone', async () => {
  const cov = { domain: 'rx', strings: [
    { text: 'amox 500mg', records: 5, cases: 2, enrichment: null }, { text: 'xyzzy', records: 4, cases: 1, enrichment: { status: 'proposed', assertion: 'confirmed', system: null, code: null, confidence: null } },
    { text: 'lipitor', records: 3, cases: 1, enrichment: { status: 'approved', assertion: 'confirmed', system: 'S', code: 'C', confidence: 1 } }, { text: 'junk', records: 2, cases: 1, enrichment: { status: 'rejected', assertion: 'confirmed', system: null, code: null, confidence: null } }] };
  const r = await withCandidates({ pool: mkPool(), coverage: cov });
  assert.deepStrictEqual(r.strings.map(s => [s.text, s.records, s.status]), [['amox 500mg', 5, 'candidates'], ['xyzzy', 4, 'unverified']]);
  assert.deepStrictEqual(r.counts, { strings: 2, withCandidates: 1, unverified: 1, decidedSkipped: 2, notListed: 0 }); assert.doesNotMatch(JSON.stringify(r), /"p1"|"p2"/);
  const cut = await withCandidates({ pool: mkPool(), coverage: cov, max: 1 }); assert.deepStrictEqual([cut.strings.length, cut.counts.notListed], [1, 1]);
  const all = await withCandidates({ pool: mkPool(), coverage: { domain: 'rx', strings: [cov.strings[2]] } }); assert.deepStrictEqual([all.strings, all.counts.decidedSkipped], [[], 1]);
  for (const bad of [null, {}, { domain: 'rx' }]) await assert.rejects(withCandidates({ pool: mkPool(), coverage: bad }), e => e.status === 400);
  await assert.rejects(withCandidates({ pool: mkPool(), coverage: cov, max: 0 }), e => e.status === 400);
});

test('coverage then candidates: the strings that coverage lists go straight into the lookup (stub pool)', async () => {
  const pl = pool({ rows: [{ patient_id: 'p1', text_key: 'amox 500mg', has_src: false, n: 2 }, { patient_id: 'p2', text_key: null, has_src: true, n: 1 }] });
  const cov = await run(pl, { domain: 'rx' }), r = await withCandidates({ pool: mkPool(), coverage: cov });
  assert.strictEqual(r.strings[0].candidates[0].code, T.MEDICATIONS.amoxicillin.code); assert.strictEqual(r.strings[0].records, 2);
});
