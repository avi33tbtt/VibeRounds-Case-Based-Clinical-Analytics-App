'use strict';
// Query guard (S34.22b / BL4b): the checks every SQL text must pass before the guarded run route runs it. Not an LLM file: it does no prompting and calls no model.
// Moved out of llm-query.js; the page has its own copy in llm-query-browser.js (advisory), and test/llm-query-browser.test.js keeps the two answering alike.
//   checkQuery(sql, mode) -> { ok: true, sql } | { ok: false, error }     the validator that enforces the mode rules (see the rule list below)
//   MODES, MAX_SQL, QUERY_ALIASES, VIEW_OPTIONS, COLUMNS, REF_COLS         what query-runner.js and the explorer need
// Rules (all on the query text with string literals blanked out):
//   - one statement, no comments, no write or session words (the vendored `checkCriteria` of security.js), no quoted names, no `$`, no `*` (except count(*)),
//     no RECURSIVE, at most 8000 characters;
//   - every FROM or JOIN names one of the views p dx ob rx pr en al im or a CTE defined in the query: no schema names, no functions, no comma lists;
//   - never `fhir_resource_id`, `ingestion_batch_id`, `json_content`, app tables, `pg_*`, `information_schema`;
//   - V1 = text only: no code columns, no dates, no birth date, no status, no source abnormal flag, no code-like number in a literal;
//   - V2 = codes, no dates (birth_date only for age), no status;  V4 = codes and dates.   V3 and V5 are not offered (as in the engine).
// It does NOT run the query, check it is correct, or enforce an as-of date.   Self-test:  node query-guard.js --selftest

const { checkCriteria } = require('./security').sqlGuard;

const MODES = ['v1', 'v2', 'v4'], MAX_SQL = 8000;
const QUERY_ALIASES = ['p', 'dx', 'ob', 'rx', 'pr', 'en', 'al', 'im'];
const VIEW_OPTIONS = Object.freeze({ text: true });
const COLUMNS = {   // what the model is told about; the order is the order shown
  p:  ['patient_id', 'gender', 'birth_date'],
  dx: ['patient_id', 'code', 'code_system', 'onset_date', 'display', 'status', 'note'],
  ob: ['patient_id', 'code', 'code_system', 'value', 'unit', 'effective_date', 'display', 'note', 'abnormal_flag', 'ref_low', 'ref_high', 'ref_unit'],
  rx: ['patient_id', 'medication_code', 'prescribed_date', 'display', 'status', 'note'],
  pr: ['patient_id', 'code', 'performed_date', 'display', 'note'],
  en: ['patient_id', 'encounter_type', 'start_date', 'end_date', 'display', 'note'],
  al: ['patient_id', 'substance', 'reaction', 'severity', 'code', 'code_system', 'recorded_date'],
  im: ['patient_id', 'vaccine_code', 'occurrence_date']
};
const REF_COLS = ['ref_low', 'ref_high', 'ref_unit'];   // the source's own reference range (row C3): V4 only, never worked out
const DATE_COLS = ['onset_date', 'effective_date', 'prescribed_date', 'performed_date', 'start_date', 'end_date', 'occurrence_date', 'recorded_date'];
const CODE_COLS = ['code', 'code_system', 'medication_code', 'vaccine_code', 'encounter_type'];
const ALWAYS_NO = ['fhir_resource_id', 'ingestion_batch_id', 'json_content'];
const NOT_ALLOWED = /(?<![A-Za-z0-9_])(?:fhir_[a-z_0-9]*|snomed_[a-z_0-9]*|cohorts|concept_overrides|pico_templates|code_enrichment|case_sets|case_templates|llm_consent|audit[a-z_0-9]*|users|app_users|sessions|pg_[a-z_0-9]+|information_schema|dblink[a-z_0-9]*|lo_[a-z_]+)(?![A-Za-z0-9_])/i;
const wordRe = names => new RegExp(`(?<![A-Za-z0-9_])(?:${names.join('|')})(?![A-Za-z0-9_])`, 'i');
const stripLiterals = s => s.replace(/'(?:[^']|'')*'/g, "''");
const EXTRACT_LIKE = new Set(['extract', 'substring', 'trim', 'overlay', 'position']);   // FROM inside these is not a table list

// FROM or JOIN targets outside the views and the CTEs of the query are refused (the vendored checkCriteria has no table rule).
function checkRelations(body) {
  const low = body.toLowerCase();
  const views = new Set(QUERY_ALIASES), ctes = new Set();
  for (const m of low.matchAll(/(?:\bwith|,)\s*([a-z_][a-z0-9_]*)\s*(?:\([^()]*\))?\s+as\s*(?:not\s+materialized\s*|materialized\s*)?\(/g)) ctes.add(m[1]);
  for (const c of ctes) if (views.has(c)) return `Do not define a query part named "${c}": it is the name of a view.`;
  if (/\bfrom\s+[a-z_]\w*(?:\s+(?:as\s+)?(?!where\b|group\b|order\b|join\b|inner\b|left\b|right\b|full\b|cross\b|natural\b|on\b|using\b|limit\b|having\b|union\b|except\b|intersect\b|offset\b|window\b)[a-z_]\w*)?\s*,/.test(low)) return 'List tables with JOIN, not with commas in FROM.';
  for (const m of low.matchAll(/\b(from|join)\s+(\(|[a-z_][a-z0-9_]*(?:\s*\.\s*[a-z_][a-z0-9_]*)?)/g)) {
    const target = m[2];
    if (target === '(') continue;
    let depth = 0, i = m.index, fn = '';
    for (; i >= 0; i--) { const ch = low[i]; if (ch === ')') depth++; else if (ch === '(') { if (depth === 0) break; depth--; } }
    if (i > 0) fn = (low.slice(0, i).match(/([a-z_][a-z0-9_]*)\s*$/) || [])[1] || '';
    if (m[1] === 'from' && EXTRACT_LIKE.has(fn)) continue;
    if (target.includes('.')) return 'Do not use schema names: use only the views p, dx, ob, rx, pr, en, al and im.';
    if (/^\s*\(/.test(low.slice(m.index + m[0].length))) return `Do not call a function in FROM ("${target}").`;
    if (!views.has(target) && !ctes.has(target)) return `Use only the views p, dx, ob, rx, pr, en, al and im (not "${target}"): they are already limited to this case.`;
  }
  return null;
}

// -> { ok: true, sql } | { ok: false, error }
function checkQuery(sql, mode) {
  const m = typeof mode === 'string' ? mode.toLowerCase() : '';
  if (!MODES.includes(m)) return { ok: false, error: 'Mode must be V1, V2 or V4 (V3 and V5 are not offered yet).' };
  if (typeof sql !== 'string' || !sql.trim()) return { ok: false, error: 'The query is empty.' };
  const s = sql.trim().replace(/[\s;]+$/, '');
  if (s.length > MAX_SQL) return { ok: false, error: `The query is too long (limit ${MAX_SQL} characters).` };
  const g = checkCriteria(s);
  if (!g.ok) return { ok: false, error: String(g.error).replace('Cohort criteria', 'The query') };
  if (!/^\s*(?:select|with)\b/i.test(s)) return { ok: false, error: 'The query must start with SELECT (or WITH).' };
  const body = stripLiterals(s);
  if (body.includes('"')) return { ok: false, error: 'Do not put names in double quotes.' };
  if (body.includes('$')) return { ok: false, error: 'Do not use "$" in the query (no parameters).' };
  if (/(?<![A-Za-z0-9_])recursive(?![A-Za-z0-9_])/i.test(body)) return { ok: false, error: 'RECURSIVE queries are not allowed.' };
  if (/(?:^|[^A-Za-z0-9_])(?:select|distinct)\s+\*|,\s*\*|\.\s*\*/i.test(body.replace(/count\s*\(\s*\*\s*\)/gi, 'count(1)'))) return { ok: false, error: 'Name the columns you need: "*" is not allowed (except in count(*)).' };
  const hit = body.match(wordRe(ALWAYS_NO)) || body.match(NOT_ALLOWED);
  if (hit) return { ok: false, error: `Use only the columns of the views p, dx, ob, rx, pr, en, al and im (not "${hit[0]}").` };
  const rel = checkRelations(body);
  if (rel) return { ok: false, error: rel };
  const lits = [...s.matchAll(/'((?:[^']|'')*)'/g)].map(x => x[1]);
  if (m !== 'v4') {
    const d = body.match(wordRe(DATE_COLS));
    if (d) return { ok: false, error: `${m.toUpperCase()} does not use dates: "${d[0]}" is not allowed.` };
    const st = body.match(wordRe(['status']));
    if (st) return { ok: false, error: `${m.toUpperCase()} does not use status: it is offered in V4 only.` };
    const rf = body.match(wordRe(REF_COLS));
    if (rf) return { ok: false, error: `${m.toUpperCase()} does not use the source reference range: "${rf[0]}" is offered in V4 only.` };
  }
  if (m === 'v1') {
    const c = body.match(wordRe([...CODE_COLS, 'birth_date', 'abnormal_flag']));
    if (c) return { ok: false, error: `V1 matches text only: "${c[0]}" is not allowed (no codes, no dates, no age).` };
    if (lits.some(l => /\d{5,}/.test(l))) return { ok: false, error: 'V1 matches text only: a code-like number was used. Search the text instead.' };
  }
  return { ok: true, sql: s };
}

module.exports = { MODES, MAX_SQL, QUERY_ALIASES, VIEW_OPTIONS, COLUMNS, REF_COLS, checkQuery };

module.exports.selftest = () => {
  const assert = require('assert'), ok = (s, m) => assert.ok(checkQuery(s, m).ok, `should pass in ${m}: ${s} -> ${JSON.stringify(checkQuery(s, m))}`), no = (s, m) => assert.ok(!checkQuery(s, m).ok, `should be refused in ${m}: ${s}`);
  ok("SELECT count(DISTINCT patient_id)::int AS n FROM dx WHERE display ILIKE '%diabetes%'", 'v1');
  ok("SELECT code, count(*)::int AS n FROM dx GROUP BY code ORDER BY n DESC", 'v2');
  ok("SELECT extract(year FROM onset_date)::int AS y, count(*)::int AS n FROM dx GROUP BY y ORDER BY y", 'v4');
  ok("WITH a AS (SELECT patient_id FROM dx WHERE code = '44054006') SELECT count(*)::int AS n FROM a JOIN rx ON rx.patient_id = a.patient_id", 'v2');
  no("SELECT code FROM dx", 'v1'); no("SELECT onset_date FROM dx", 'v2'); no("SELECT status FROM dx", 'v2'); no("SELECT 1 FROM dx WHERE display ILIKE '%44054006%'", 'v1');
  no("SELECT 1 FROM fhir_diagnosis_demo", 'v4'); no("SELECT 1 FROM users", 'v4'); no("SELECT 1 FROM dx, ob", 'v4'); no("SELECT 1 FROM public.dx", 'v4');
  no("SELECT * FROM dx", 'v4'); no("SELECT fhir_resource_id FROM dx", 'v4'); no("SELECT 1; SELECT 2", 'v4'); no("DELETE FROM dx", 'v4'); no('SELECT 1 FROM "dx"', 'v4');
  ok("SELECT count(*)::int AS n FROM ob WHERE ref_high IS NOT NULL AND value > ref_high", 'v4'); no("SELECT count(*)::int AS n FROM ob WHERE ref_high IS NOT NULL", 'v2'); no("SELECT ref_unit FROM ob", 'v1');
    no("SELECT 1 FROM generate_series(1,3)", 'v4'); no("SELECT 1", 'v3');
  console.log('query-guard selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
