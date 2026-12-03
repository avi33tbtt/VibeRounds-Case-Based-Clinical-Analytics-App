'use strict';
// Code enrichment, part 1 (tracker row G1a): per-case COVERAGE of uncoded strings. Part 2 (row G1b, below): CANDIDATE codes for those strings. Read only; no model, no route, nothing is written.
//   coverage({ getPool, scope, patientIds, domain, limit = 200, timeoutMs = 60000, now })
//     -> { domain, cases: [{ case, records, codedBySource, codedByEnrichment, stillUncoded, uncodedWithoutText }],
//          totals: { cases, records, codedBySource, codedByEnrichment, stillUncoded, uncodedWithoutText },
//          strings: [{ text, records, cases, enrichment: null | { status, assertion, system, code, confidence } }], stringsTotal, truncated, notes }
//   Throws EngineError (case-analytics.js): BAD_REQUEST 400, SCOPE_NOT_FOUND 404, CASES_NOT_FOUND 404, TIMEOUT 504, INTERNAL 500.
// Table: `code_enrichment` already exists (row B1, cohort-compatible: one decision per (domain, text_key), global across batches). A missing table means
//   no enrichment, not an error. Rules as in the cohort app: a record is coded by source when its code is non-empty; source codes always win; only an
//   approved or edited row with assertion `confirmed`, a system and a code counts as coded by enrichment; proposed, rejected, suspected and negated rows count nowhere.
// Text key (same as the cohort `normText` / `normSql`, so a decision made there matches here): the record's name, lower-cased, trimmed, white space
//   collapsed, at most 500 characters. Name per domain here comes from the scoped views with `{ text: true }`: dx / rx / ob / pr `display` (first coding
//   display, else text; the cohort tries the text first, so a record with BOTH a coding display and a different text can key differently: rare for uncoded
//   records), al `substance`. The `im` view has no text column, so immunizations are NOT covered (said in `notes`; a views change would need your OK).
// Only strings and counts come back (case ids are the caller's own keys; strings are at most 200 characters). Strings are record text: the later rows that
// send them to a model (G2a) must not send more than the string and its candidate codes.
// One READ ONLY transaction on the pool the caller gives (the read-only pool), 60 s budget, always ROLLBACK, parameters bound, scoped views for the chosen patients only.
// Part 2 (row G1b), candidates: `candidates({ pool, domain, strings })` and `withCandidates({ pool, coverage })`. Only STRINGS go in; only reference data is read
//   (the bundled demo dictionary, and for dx / pr the `snomed_dictionary` and `snomed_concept` tables); nothing is written and no patient data is touched. The matching
//   is the vendored cohort code (`knowledge.js` `enrichCandidates.lookup`), so the same string gets the same candidates in both apps. Each candidate is
//   { system, code, display, score, source[, in_data] }, at most 8 per string, best first; a string with no candidate is `unverified`, and a later step
//   must not pick a code for it. Up to 100 strings of at most 500 characters per call. Throws EngineError BAD_REQUEST 400 or INTERNAL 500 (database text never leaves).
// Self-test:  node enrichment.js --selftest

const CS = require('./case-scope');
const { EngineError } = require('./case-analytics');

const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const SUFFIX_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1";
// view alias, SQL name column, SQL source-code column (all constants; nothing from a caller is pasted in)
const DOMAINS = { dx: { view: 'dx', name: 'display', code: 'code' }, rx: { view: 'rx', name: 'display', code: 'medication_code' }, ob: { view: 'ob', name: 'display', code: 'code' },
  pr: { view: 'pr', name: 'display', code: 'code' }, al: { view: 'al', name: 'substance', code: 'code' } };
const NOT_COVERED = { im: 'Immunizations are not covered: the im view has no text column.' };
const MAX_ROWS = 20000, MAX_LIMIT = 1000, KEY_CHUNK = 1000;
const normText = v => { if (v === null || v === undefined) return null; const t = String(v).replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 500); return t || null; };
const normSql = x => `NULLIF(left(lower(btrim(regexp_replace(COALESCE((${x})::text, ''), '\\s+', ' ', 'g'))), 500), '')`;
const counts = () => ({ records: 0, codedBySource: 0, codedByEnrichment: 0, stillUncoded: 0, uncodedWithoutText: 0 });
const counts_ok = e => e && (e.status === 'approved' || e.status === 'edited') && e.assertion === 'confirmed' && !!e.code && !!e.system;

async function coverage({ getPool, scope, patientIds, domain, limit = 200, timeoutMs = 60000, now = Date.now } = {}) {
  if (typeof getPool !== 'function') throw new EngineError(500, 'INTERNAL', 'coverage needs getPool.');
  if (typeof domain === 'string' && NOT_COVERED[domain]) throw new EngineError(400, 'BAD_REQUEST', NOT_COVERED[domain]);
  const D = typeof domain === 'string' && Object.prototype.hasOwnProperty.call(DOMAINS, domain) ? DOMAINS[domain] : null;
  if (!D) throw new EngineError(400, 'BAD_REQUEST', `domain must be one of ${Object.keys(DOMAINS).join(', ')}.`);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new EngineError(400, 'BAD_REQUEST', `limit must be 1 to ${MAX_LIMIT}.`);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) throw new EngineError(500, 'INTERNAL', 'timeoutMs must be 1 to 600000.');
  if (!CS.parseScope(scope)) throw new EngineError(400, 'BAD_REQUEST', 'Invalid scope.');
  const pool = getPool(), client = await pool.connect();
  let views = null, caught = null;
  try {
    const names = (await client.query(SUFFIX_SQL)).rows.map(x => x.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
    if (!CS.scopeExists(scope, names)) throw new EngineError(404, 'SCOPE_NOT_FOUND', 'That batch or group does not exist.');
    try { views = CS.buildScopedViews(scope, names, patientIds, { aliases: ['p', D.view], text: true }); } catch (e) { throw new EngineError(400, 'BAD_REQUEST', e.message); }
    const deadline = now() + timeoutMs, ids = views.params[0];
    await client.query('BEGIN READ ONLY');
    const timed = async () => { const left = deadline - now(); if (left <= 0) throw new EngineError(504, 'TIMEOUT', 'The coverage ran out of time.'); await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(left))}`); };
    await timed();
    const have = new Set((await client.query(`${views.with} SELECT DISTINCT patient_id FROM p`, [ids])).rows.map(x => x.patient_id));
    const missing = ids.filter(id => !have.has(id));
    if (missing.length) throw new EngineError(404, 'CASES_NOT_FOUND', `${missing.length} case(s) not found in ${scope}.`);
    await timed();
    // One row per case for coded records (no text needed) and one per case and distinct uncoded string. The key is made by the same expression as the cohort app.
    const has = `NULLIF(btrim(COALESCE(${D.code}::text, '')), '') IS NOT NULL`;
    const agg = await client.query(`${views.with}, rec AS (SELECT patient_id, ${has} AS has_src, ${normSql(D.name)} AS tk FROM ${D.view})
      SELECT patient_id, CASE WHEN has_src THEN NULL ELSE tk END AS text_key, has_src, count(*)::int AS n FROM rec GROUP BY 1, 2, 3 LIMIT $2`, [ids, MAX_ROWS + 1]);
    const notes = [];
    if (agg.rows.length > MAX_ROWS) throw new EngineError(500, 'INTERNAL', 'Too many distinct strings for one coverage run. Choose fewer cases.');
    // Stored decisions for the strings found (the table may not exist: then there is none)
    const keys = [...new Set(agg.rows.filter(r => !r.has_src && r.text_key).map(r => r.text_key))], stored = new Map();
    await timed();
    const table = keys.length ? (await client.query("SELECT to_regclass('public.code_enrichment') IS NOT NULL AS ok")).rows[0].ok : false;
    if (keys.length && !table) notes.push('The code_enrichment table does not exist, so no decision applies.');
    if (table) {
      for (let i = 0; i < keys.length; i += KEY_CHUNK) {
        const r = await client.query('SELECT text_key, status, assertion, system, code, confidence::float8 AS confidence FROM code_enrichment WHERE domain = $1 AND text_key = ANY($2::text[])', [domain, keys.slice(i, i + KEY_CHUNK)]);
        for (const e of r.rows) stored.set(e.text_key, { status: e.status, assertion: e.assertion, system: e.system || null, code: e.code || null, confidence: e.confidence === null || e.confidence === undefined ? null : Number(e.confidence) });
      }
    } else if (!keys.length) notes.push('No uncoded text in these cases, so no stored decision was looked up.');
    const per = new Map(ids.map(id => [id, counts()])), strs = new Map();
    for (const r of agg.rows) {
      const c = per.get(r.patient_id); if (!c) continue;
      c.records += r.n;
      if (r.has_src) { c.codedBySource += r.n; continue; }
      if (!r.text_key) { c.uncodedWithoutText += r.n; continue; }
      const e = stored.get(r.text_key) || null;
      if (counts_ok(e)) c.codedByEnrichment += r.n; else c.stillUncoded += r.n;
      const s = strs.get(r.text_key) || { text: r.text_key, records: 0, cases: 0, enrichment: e }; s.records += r.n; s.cases += 1; strs.set(r.text_key, s);
    }
    const cases = ids.map(id => ({ case: id, ...per.get(id) })), totals = { cases: ids.length, ...counts() };
    for (const c of cases) for (const k of Object.keys(counts())) totals[k] += c[k];
    const all = [...strs.values()].sort((a, b) => b.records - a.records || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
    // Every listed string has uncoded records by construction; strings already decided stay listed with their decision.
    if (all.length > limit) notes.push(`Only the first ${limit} of ${all.length} distinct uncoded strings are listed.`);
    notes.push('Counts are records. A string is the record name as the cohort app keys it; a decision made there for the same string applies here.');
    return { domain, cases, totals, strings: all.slice(0, limit), stringsTotal: all.length, truncated: all.length > limit, notes };
  } catch (e) {
    caught = e;
    if (e instanceof EngineError) throw e;
    if (e && e.code === '57014') throw new EngineError(504, 'TIMEOUT', 'The coverage ran out of time.');
    throw new EngineError(500, 'INTERNAL', 'The coverage failed.');
  } finally {
    try { if (views) await client.query('ROLLBACK'); } catch { /* released below either way */ }
    client.release(caught && !(caught instanceof EngineError && caught.status < 500) ? caught : undefined);
  }
}

const MAX_STRINGS = 100, MAX_STRING = 500, CAND_DOMAINS = ['dx', 'rx', 'ob', 'pr', 'al', 'im'];
const lookupFn = () => require('./knowledge').enrichCandidates.lookup;

// strings: texts, or the `strings` entries of a coverage result ({ text, ... }). Result keeps the order, collapses repeats of the same key.
async function candidates({ pool, domain, strings, lookup = lookupFn() } = {}) {
  if (!pool || typeof pool.query !== 'function') throw new EngineError(500, 'INTERNAL', 'candidates needs a pool.');
  if (typeof domain !== 'string' || !CAND_DOMAINS.includes(domain)) throw new EngineError(400, 'BAD_REQUEST', `domain must be one of ${CAND_DOMAINS.join(', ')}.`);
  if (!Array.isArray(strings) || !strings.length) throw new EngineError(400, 'BAD_REQUEST', 'strings must be a non-empty list.');
  if (strings.length > MAX_STRINGS) throw new EngineError(400, 'BAD_REQUEST', `At most ${MAX_STRINGS} strings per call.`);
  const texts = [];
  for (const x of strings) {
    const t = x !== null && typeof x === 'object' && !Array.isArray(x) ? x.text : x;
    if (typeof t !== 'string') throw new EngineError(400, 'BAD_REQUEST', 'Every string must be text.');
    if (t.length > MAX_STRING) throw new EngineError(400, 'BAD_REQUEST', `A string is longer than ${MAX_STRING} characters.`);
    texts.push(t);
  }
  if (!texts.some(t => normText(t))) throw new EngineError(400, 'BAD_REQUEST', 'strings has no usable text.');
  try {
    const r = await lookup(pool, { domain, strings: texts });
    return { domain, results: r.results.map(x => ({ text: x.text_key, status: x.status, candidates: x.candidates.map(c => ({ ...c })) })), counts: { strings: r.counts.strings, withCandidates: r.counts.with_candidates, unverified: r.counts.unverified }, sources: { ...r.sources } };
  } catch (e) {
    if (e instanceof EngineError) throw e;
    if (e && Number.isInteger(e.status) && e.status < 500) throw new EngineError(400, 'BAD_REQUEST', e.message);
    throw new EngineError(500, 'INTERNAL', 'The candidate lookup failed.');
  }
}

// Candidates for the strings of a coverage result that still wait for a decision: no stored decision, or only a model proposal. Strings a person already
// approved, edited or rejected are left alone. At most `max` strings (default 100, the coverage order: most records first).
async function withCandidates({ pool, coverage: cov, max = MAX_STRINGS, lookup } = {}) {
  if (!cov || typeof cov.domain !== 'string' || !Array.isArray(cov.strings)) throw new EngineError(400, 'BAD_REQUEST', 'Give the result of coverage().');
  if (!Number.isInteger(max) || max < 1 || max > MAX_STRINGS) throw new EngineError(400, 'BAD_REQUEST', `max must be 1 to ${MAX_STRINGS}.`);
  const open = cov.strings.filter(s => !s.enrichment || s.enrichment.status === 'proposed'), pick = open.slice(0, max);
  const base = { domain: cov.domain, strings: [], counts: { strings: 0, withCandidates: 0, unverified: 0, decidedSkipped: cov.strings.length - open.length, notListed: open.length - pick.length }, sources: null };
  if (!pick.length) return base;
  const r = await candidates({ pool, domain: cov.domain, strings: pick, lookup }), by = new Map(r.results.map(x => [x.text, x]));
  base.strings = pick.map(s => { const x = by.get(s.text) || { status: 'unverified', candidates: [] }; return { text: s.text, records: s.records, cases: s.cases, enrichment: s.enrichment, status: x.status, candidates: x.candidates }; });
  base.counts.strings = base.strings.length; base.counts.withCandidates = base.strings.filter(x => x.candidates.length).length; base.counts.unverified = base.counts.strings - base.counts.withCandidates; base.sources = r.sources;
  return base;
}

module.exports = { coverage, candidates, withCandidates, normText, normSql, DOMAINS, NOT_COVERED, MAX_STRINGS };

module.exports.selftest = async () => {
  const assert = require('assert');
  assert.strictEqual(normText('  Sugar \t\n Diabetes '), 'sugar diabetes'); assert.strictEqual(normText('   '), null); assert.strictEqual(normText(null), null); assert.strictEqual(normText('x'.repeat(600)).length, 500);
  const log = [], rows = [{ patient_id: 'p1', text_key: null, has_src: true, n: 4 }, { patient_id: 'p1', text_key: 'sugar diabetes', has_src: false, n: 2 }, { patient_id: 'p1', text_key: null, has_src: false, n: 1 }];
  const client = { async query(q, p) { log.push(q);
    if (/information_schema/.test(q)) return { rows: [{ suffix: 'demo' }] }; if (/DISTINCT patient_id FROM p/.test(q)) return { rows: [{ patient_id: 'p1' }] };
    if (/GROUP BY 1, 2, 3/.test(q)) return { rows }; if (/to_regclass/.test(q)) return { rows: [{ ok: true }] };
    if (/FROM code_enrichment/.test(q)) return { rows: [{ text_key: 'sugar diabetes', status: 'approved', assertion: 'confirmed', system: 'S', code: 'C', confidence: '0.9' }] }; return { rows: [] }; }, release() {} };
  const r = await coverage({ getPool: () => ({ connect: async () => client }), scope: 'batch:demo', patientIds: ['p1'], domain: 'dx' });
  assert.deepStrictEqual(r.totals, { cases: 1, records: 7, codedBySource: 4, codedByEnrichment: 2, stillUncoded: 0, uncodedWithoutText: 1 });
  assert.strictEqual(log[1], 'BEGIN READ ONLY'); assert.strictEqual(log[log.length - 1], 'ROLLBACK');
  await assert.rejects(coverage({ getPool: () => ({}), scope: 'batch:demo', patientIds: ['p1'], domain: 'im' }), e => e instanceof EngineError && e.status === 400);
  const T = require('./terminology'), pool = { query: async () => ({ rows: [] }) };
  const c = await candidates({ pool, domain: 'rx', strings: ['Amox 500mg', 'xyzzy', '  amox   500MG '] });
  assert.deepStrictEqual([c.counts.strings, c.counts.withCandidates, c.counts.unverified], [2, 1, 1]); assert.strictEqual(c.results[0].candidates[0].code, T.MEDICATIONS.amoxicillin.code);
  await assert.rejects(candidates({ pool, domain: 'xx', strings: ['a'] }), e => e instanceof EngineError && e.status === 400);
  console.log('enrichment selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
