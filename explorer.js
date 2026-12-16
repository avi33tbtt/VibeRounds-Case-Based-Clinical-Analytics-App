'use strict';
// Patient Data Explorer API (tracker row C2a): the list of patients in one batch or batch group, with filters and paging.
// Columns: id, batch, gender, age in years (C2a) and per-patient richness (C2b): record counts per domain, date range, coded / dated /
// narrative %, and a mode-fit flag per mode.
//   GET /api/explorer/patient?id=<patient id>&batchId=<name> | batchGroup=<base> [&batch=<suffix>]      (row C2c)
//        one patient's full record by domain (conditions, medications, labs, procedures, encounters, allergies, immunizations) plus one
//        date-ordered timeline. In a group where the id exists in several batches the answer is 409 with the batch names; pass batch=.
//        Not returned: name, birth date, address, raw FHIR (minimum necessary; the narrative is cut to 400 characters, tags removed).
//   GET /api/explorer/patients?batchId=<name> | batchGroup=<base>  &q &concept &gender &ageMin &ageMax &hasDates &hasCodes &sort &limit &offset
// Privacy: birth_date and json_content are never returned (age in whole years only; json_content is only tested for a narrative or a name match). Reads go through the read-only pool.
// Every value from the request is parsed here first and then travels as a bound parameter; the only text built into the SQL is
// table names, from batch suffixes that exist AND pass the suffix rule. The audit record (phi.list, with the query string) is
// written by the audit rule in security.js, which runs before this handler.
// Row C9: each lab result also gets its reference range and a Low / High / Normal flag from the shared resolver (lab-ranges.js, with the patient's sex and age on the result date).
// Self-test:  node explorer.js --selftest

const C = require('./case-scope');
const LR = require('./lab-ranges');
const MAX_LIMIT = 200, DEFAULT_LIMIT = 50, MAX_OFFSET = 1000000, MAX_Q = 64;
const GENDERS = ['male', 'female', 'other', 'unknown'], SORTS = ['id', 'richness'];
const SUFFIX_RE = /^[a-z0-9_]{1,30}$/;
const one = v => (v === undefined || v === '' ? undefined : v);

// Returns { error } (a readable string) or the clean filter object. Never throws.
function parseListQuery(query) {
  const qs = query || {};
  for (const k of Object.keys(qs)) if (typeof qs[k] !== 'string') return { error: `Parameter ${k} must be given once, as text.` };
  const batchId = one(qs.batchId), batchGroup = one(qs.batchGroup);
  if ((batchId === undefined) === (batchGroup === undefined)) return { error: 'Give exactly one of batchId or batchGroup.' };
  const scope = C.toScopeKey((batchId !== undefined ? 'batch:' : 'group:') + (batchId !== undefined ? batchId : batchGroup));
  if (!scope) return { error: 'That batch or group name is not valid.' };
  const f = { scope, q: null, concept: null, gender: null, ageMin: null, ageMax: null, hasDates: null, hasCodes: null, sort: 'id', limit: DEFAULT_LIMIT, offset: 0 };
  const q = one(qs.q);
  if (q !== undefined) { const t = q.trim(); if (t.length > MAX_Q) return { error: `q can be at most ${MAX_Q} characters.` }; f.q = t || null; }
  const cpt = one(qs.concept);
  if (cpt !== undefined) { const t = cpt.trim(); if (t.length > MAX_Q) return { error: `concept can be at most ${MAX_Q} characters.` }; f.concept = t || null; }
  for (const name of ['hasDates', 'hasCodes']) { const v = one(qs[name]); if (v === undefined) continue; if (v !== 'true' && v !== 'false') return { error: `${name} must be true or false.` }; f[name] = v === 'true'; }
  const so = one(qs.sort); if (so !== undefined) { if (!SORTS.includes(so)) return { error: `sort must be one of ${SORTS.join(', ')}.` }; f.sort = so; }
  const g = one(qs.gender);
  if (g !== undefined) { const t = g.trim().toLowerCase(); if (!GENDERS.includes(t)) return { error: `gender must be one of ${GENDERS.join(', ')}.` }; f.gender = t; }
  const num = (name, max, min = 0) => { const v = one(qs[name]); if (v === undefined) return null; if (!/^\d{1,7}$/.test(v) || +v < min || +v > max) return { bad: `${name} must be a whole number from ${min} to ${max}.` }; return { n: +v }; };
  for (const [name, max, min] of [['ageMin', 130, 0], ['ageMax', 130, 0], ['limit', MAX_LIMIT, 1], ['offset', MAX_OFFSET, 0]]) {
    const r = num(name, max, min); if (r && r.bad) return { error: r.bad }; if (r) f[name] = r.n;
  }
  if (f.ageMin !== null && f.ageMax !== null && f.ageMin > f.ageMax) return { error: 'ageMin cannot be above ageMax.' };
  return f;
}

const likeEscape = s => s.replace(/[\\%_]/g, m => '\\' + m);

// One row per record, per domain: [alias, table, code column or null, date column or null, end-date column or null, own text column or null]
const DOMAINS = [['dx', 'fhir_diagnosis', 'code', 'onset_date', null, null], ['ob', 'fhir_observation', 'code', 'effective_date', null, null],
  ['rx', 'fhir_medication', 'medication_code', 'prescribed_date', null, null], ['pr', 'fhir_procedure', 'code', 'performed_date', null, null],
  ['im', 'fhir_immunization', 'vaccine_code', 'occurrence_date', null, null], ['en', 'fhir_encounter', null, 'start_date', 'end_date', null],
  ['al', 'fhir_allergy', null, null, null, 'substance']];
const CODABLE = ['dx', 'ob', 'rx', 'pr', 'im'];
const NARR = "COALESCE(json_content->'text'->>'div', '')";

// suffixes: batch suffixes the scope covers (already filtered by the caller). Returns { sql, params }.
function buildListSql(suffixes, f) {
  if (!Array.isArray(suffixes) || !suffixes.length || !suffixes.every(s => typeof s === 'string' && SUFFIX_RE.test(s))) throw new Error('Invalid batch suffix');
  const params = [], where = [];
  const add = v => { params.push(v); return '$' + params.length; };
  if (Array.isArray(f.ids)) where.push(`patient_id = ANY(${add(f.ids)}::text[])`);   // internal only (row C5b): parseListQuery never sets it
  if (f.q) where.push(`patient_id ILIKE ${add('%' + likeEscape(f.q) + '%')} ESCAPE '\\'`);
  if (f.gender) where.push(`LOWER(gender) = ${add(f.gender)}`);
  if (f.ageMin != null) where.push(`age_years >= ${add(f.ageMin)}`);
  if (f.ageMax != null) where.push(`age_years <= ${add(f.ageMax)}`);
  if (f.hasDates !== null && f.hasDates !== undefined) where.push(f.hasDates ? 'dated > 0' : 'dated = 0');
  if (f.hasCodes !== null && f.hasCodes !== undefined) where.push(f.hasCodes ? 'coded > 0' : 'coded = 0');
  let hit = 'FALSE';
  if (f.concept) {
    const exact = add(f.concept.toLowerCase()), like = add('%' + likeEscape(f.concept) + '%');
    hit = d => '(' + [d[2] ? `LOWER(${d[2]}) = ${exact}` : null, d[5] ? `${d[5]} ILIKE ${like} ESCAPE '\\'` : null, `${NARR} ILIKE ${like} ESCAPE '\\'`].filter(Boolean).join(' OR ') + ')';
    where.push('concept_hit');
  }
  const rec = [];
  for (const s of suffixes) for (const d of DOMAINS) {
    const dt = d[3] ? `(${d[3]})::date` : 'NULL::date', hi = d[4] ? `(${d[4]})::date` : 'NULL::date';
    rec.push(`SELECT patient_id, '${s}'::text AS batch, '${d[0]}'::text AS dom, ${d[2] ? `COALESCE(${d[2]}, '') <> ''` : 'FALSE'} AS has_code, ${d[3] ? `${d[3]} IS NOT NULL` : 'FALSE'} AS has_date, ` +
      `${NARR} <> '' AS has_text, ${dt} AS dt, ${hi} AS dt_hi, ${typeof hit === 'function' ? hit(d) : 'FALSE'} AS hit FROM "${d[1]}_${s}"`);
  }
  const cnt = a => `COUNT(*) FILTER (WHERE dom = '${a}')`;
  const agg = `SELECT patient_id, batch, ${DOMAINS.map(d => `${cnt(d[0])} AS n_${d[0]}`).join(', ')}, ` +
    `COUNT(*) FILTER (WHERE dom IN (${CODABLE.map(c => `'${c}'`).join(', ')})) AS codable, COUNT(*) FILTER (WHERE has_code) AS coded, ` +
    `COUNT(*) FILTER (WHERE dom <> 'al') AS datable, COUNT(*) FILTER (WHERE has_date) AS dated, COUNT(*) AS n_records, COUNT(*) FILTER (WHERE has_text) AS texted, ` +
    `COUNT(*) FILTER (WHERE has_code AND has_date) AS coded_dated, to_char(MIN(dt), 'YYYY-MM-DD') AS first_date, to_char(MAX(COALESCE(dt_hi, dt)), 'YYYY-MM-DD') AS last_date, ` +
    `BOOL_OR(hit) AS concept_hit FROM (${rec.join(' UNION ALL ')}) r GROUP BY patient_id, batch`;
  const pats = suffixes.map(s => `SELECT patient_id, gender, birth_date, '${s}'::text AS batch FROM "fhir_patient_${s}"`).join(' UNION ALL ');
  const z = c => `COALESCE(a.${c}, 0) AS ${c}`;
  const cols = ['n_dx', 'n_ob', 'n_rx', 'n_pr', 'n_im', 'n_en', 'n_al', 'codable', 'coded', 'datable', 'dated', 'n_records', 'texted', 'coded_dated'];
  const sql = `SELECT patient_id, gender, age_years, batch, n_ids > 1 AS in_multiple_batches, ${cols.join(', ')}, first_date, last_date, COUNT(*) OVER () AS total FROM (` +
    `SELECT p.patient_id, p.gender, p.batch, CASE WHEN p.birth_date IS NULL THEN NULL ELSE date_part('year', age(CURRENT_DATE, p.birth_date))::int END AS age_years, ` +
    `COUNT(*) OVER (PARTITION BY p.patient_id) AS n_ids, ${cols.map(z).join(', ')}, a.first_date, a.last_date, COALESCE(a.concept_hit, FALSE) AS concept_hit ` +
    `FROM (${pats}) p LEFT JOIN (${agg}) a ON a.patient_id = p.patient_id AND a.batch = p.batch) t` +
    (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
    ` ORDER BY ${f.sort === 'richness' ? 'n_records DESC, ' : ''}patient_id, batch LIMIT ${add(f.limit)} OFFSET ${add(f.offset)}`;
  return { sql, params };
}

const pct = (a, b) => (Number(b) > 0 ? Math.round(Number(a) / Number(b) * 100) : null);
function shapeRows(rows, scope) {
  return rows.map(r => {
    const ok = C.validPatientId(r.patient_id), n = k => Number(r[k] || 0);
    return { caseKey: ok ? C.caseKey(scope, r.patient_id) : null, patientId: r.patient_id, batch: r.batch, gender: r.gender || null,
      ageYears: r.age_years === null || r.age_years === undefined ? null : Number(r.age_years), inMultipleBatches: !!r.in_multiple_batches, basketable: ok,
      counts: { conditions: n('n_dx'), medications: n('n_rx'), labs: n('n_ob'), encounters: n('n_en'), allergies: n('n_al'), procedures: n('n_pr'), immunizations: n('n_im'), records: n('n_records') },
      dateRange: { first: r.first_date || null, last: r.last_date || null },
      codedPct: pct(r.coded, r.codable), datedPct: pct(r.dated, r.datable), narrativePct: pct(r.texted, r.n_records),
      modeFit: { v1: n('texted') > 0, v2: n('coded') > 0, v4: n('coded_dated') > 0 } };
  });
}

// ---- one patient (row C2c) ----------------------------------------------------------------------------------------------------
const MAX_ROWS = 1000, MAX_TIMELINE = 3000;
function parsePatientQuery(query) {
  const qs = query || {};
  for (const k of Object.keys(qs)) if (typeof qs[k] !== 'string') return { error: `Parameter ${k} must be given once, as text.` };
  const batchId = one(qs.batchId), batchGroup = one(qs.batchGroup);
  if ((batchId === undefined) === (batchGroup === undefined)) return { error: 'Give exactly one of batchId or batchGroup.' };
  const scope = C.toScopeKey((batchId !== undefined ? 'batch:' : 'group:') + (batchId !== undefined ? batchId : batchGroup));
  if (!scope) return { error: 'That batch or group name is not valid.' };
  if (!C.validPatientId(qs.id)) return { error: 'id must be a patient id (letters, digits, - and . only, up to 64 characters).' };
  const batch = one(qs.batch);
  if (batch !== undefined && !SUFFIX_RE.test(batch)) return { error: 'batch is not a valid batch name.' };
  return { scope, id: qs.id, batch: batch === undefined ? null : batch };
}

const DISP = (c, col = 'json_content') => `COALESCE(${col}->'${c}'->'coding'->0->>'display', ${col}->'${c}'->>'text')`;
const RID = 'fhir_resource_id AS rid, fhir_resource_type AS rtype';   // D10b: the record id and type, server side only (shapeDetail moves them into a non-enumerable `refs`)
const NOTE = `left(regexp_replace(regexp_replace(COALESCE(json_content->'text'->>'div', ''), '<[^>]*>', ' ', 'g'), '\\s+', ' ', 'g'), 400)`;
const DAY = c => `to_char(${c}, 'YYYY-MM-DD')`;
// Whole years between the patient's birth date and the result date, worked out inside the query (C9). The birth date itself is never selected. sfx is already validated.
const AGE_ON = sfx => `(SELECT CASE WHEN pp.birth_date IS NULL OR effective_date IS NULL OR effective_date::date < pp.birth_date::date THEN NULL ELSE date_part('year', age(effective_date::date, pp.birth_date::date))::int END FROM "fhir_patient_${sfx}" pp WHERE pp.patient_id = $1 LIMIT 1)`;
// $1 = patient id; sfx = one validated batch suffix. Each domain: newest rows beyond MAX_ROWS are cut (+1 probe row flags it).
function detailSql(sfx) {
  if (typeof sfx !== 'string' || !SUFFIX_RE.test(sfx)) throw new Error('Invalid batch suffix');
  const agg = (tbl, cols, order) => `(SELECT COALESCE(json_agg(t), '[]'::json) FROM (SELECT ${cols} FROM "${tbl}_${sfx}" WHERE patient_id = $1 ORDER BY ${order} LIMIT ${MAX_ROWS + 1}) t)`;
  return 'SELECT ' + [
    `${agg('fhir_diagnosis', `${RID}, code, code_system AS system, ${DISP('code')} AS display, ${DAY('onset_date')} AS date, json_content->'clinicalStatus'->'coding'->0->>'code' AS status, ${NOTE} AS note`, 'onset_date NULLS LAST, code')} AS conditions`,
    `${agg('fhir_medication', `${RID}, medication_code AS code, ${DISP('medicationCodeableConcept')} AS display, ${DAY('prescribed_date')} AS date, json_content->>'status' AS status, json_content->'dosageInstruction'->0->>'text' AS dosage, ${NOTE} AS note`, 'prescribed_date NULLS LAST, medication_code')} AS medications`,
    `${agg('fhir_observation', `${RID}, code, code_system AS system, ${DISP('code')} AS display, value, unit, ${DAY('effective_date')} AS date, json_content->'interpretation'->0->'coding'->0->>'code' AS interp, json_content->'referenceRange'->0->'high'->>'value' AS hi, json_content->'referenceRange'->0->'low'->>'value' AS lo, COALESCE(NULLIF(btrim(json_content->'referenceRange'->0->'low'->>'unit'), ''), NULLIF(btrim(json_content->'referenceRange'->0->'high'->>'unit'), '')) AS ref_unit, ${AGE_ON(sfx)} AS age_at, json_content->>'valueString' AS text_value`, 'effective_date NULLS LAST, code')} AS labs`,
    `${agg('fhir_procedure', `${RID}, code, ${DISP('code')} AS display, ${DAY('performed_date')} AS date, ${NOTE} AS note`, 'performed_date NULLS LAST, code')} AS procedures`,
    `${agg('fhir_encounter', `${RID}, encounter_type AS class, json_content->'type'->0->>'text' AS type, json_content->'reasonCode'->0->>'text' AS reason, ${DAY('start_date')} AS start, ${DAY('end_date')} AS "end", json_content->>'status' AS status`, 'start_date NULLS LAST, fhir_resource_id')} AS encounters`,
    `${agg('fhir_allergy', `${RID}, substance, reaction, severity`, 'substance, fhir_resource_id')} AS allergies`,
    `${agg('fhir_immunization', `${RID}, vaccine_code AS code, ${DISP('vaccineCode')} AS display, ${DAY('occurrence_date')} AS date`, 'occurrence_date NULLS LAST, vaccine_code')} AS immunizations`
  ].join(', ');
}

const numOrNull = v => { if (v === null || v === undefined || v === '') return null; const x = Number(v); return Number.isFinite(x) ? x : null; };
// 'high' | 'low' | 'abnormal' | 'normal' | null, and the range it was judged against. Order (C9): the source's own flag, then the shared resolver
// (reviewer range, the range stored on the result, demo default; per unit, sex and age). Without a range config only the source flag and the result's own range count.
const SRC_FLAG = { H: 'high', HH: 'high', HU: 'high', '>': 'high', L: 'low', LL: 'low', LU: 'low', '<': 'low', A: 'abnormal', AA: 'abnormal', N: 'normal' };
const FLAG_OF = { low: 'low', high: 'high', normal: 'normal', abnormal: 'abnormal' };
function labJudge(o, cfg, person) {
  const v = numOrNull(o.value); if (v === null) return { flag: null, range: null, note: null };
  const f = SRC_FLAG[String(o.interp || '').trim().toUpperCase()];
  if (f) return { flag: f, range: { low: null, high: null, unit: o.unit || null, appliesTo: 'as stored with the result', source: 'source flag' }, note: null };
  const c = cfg || { ranges: [], useDemo: false }, p = person || {};
  const r = LR.resolveRange({ code: o.code, unit: o.unit, sex: p.sex, ageYears: o.age_at === undefined ? p.ageYears : o.age_at, reviewer: c.ranges, sourceLow: o.lo, sourceHigh: o.hi, sourceUnit: o.ref_unit, useDemo: c.useDemo, convert: c.useConvert === true });
  const j = LR.judge(v, r, o.unit || undefined), flag = FLAG_OF[j] || null;
  const note = flag ? null : r.unitMismatch ? 'unit differs, not judged' : r.demographicsMissing ? 'sex or age needed, not judged' : null;
  if (r.source === 'no range') return { flag: null, range: null, note };
  return { flag, range: { low: r.low, high: r.high, unit: r.unit || null, appliesTo: r.source === 'source range' ? 'as stored with the result' : LR.describe(r), source: (r.source === 'demo default' ? LR.SEED_NOTE : r.source) + (r.convertedFrom ? ` (result converted from ${r.convertedFrom})` : '') }, note };
}
const labFlag = (o, cfg, person) => labJudge(o, cfg, person).flag;

const REF_TYPES = { conditions: 'Condition', medications: 'MedicationRequest', labs: 'Observation', procedures: 'Procedure', encounters: 'Encounter', allergies: 'AllergyIntolerance', immunizations: 'Immunization' };
const REF_NAMES = ['Condition', 'Observation', 'MedicationRequest', 'MedicationStatement', 'Procedure', 'Encounter', 'AllergyIntolerance', 'Immunization'], ID_OK = /^[A-Za-z0-9.-]{1,64}$/;
const TYPE_ORDER = { condition: 0, encounter: 1, procedure: 2, medication: 3, lab: 4, immunization: 5 };
function shapeDetail(row, ctx) {
  const truncated = {}, take = k => { const a = Array.isArray(row[k]) ? row[k] : []; if (a.length > MAX_ROWS) { truncated[k] = true; return a.slice(0, MAX_ROWS); } return a; };
  const g = { conditions: take('conditions'), medications: take('medications'), labs: take('labs'), procedures: take('procedures'), encounters: take('encounters'), allergies: take('allergies'), immunizations: take('immunizations') };
  const refs = {};   // D10b: refs[domain][i] = [{ resource, id }] for g[domain][i], or [] when the id is not a valid FHIR id; taken before the rows are reshaped
  for (const [k, res] of Object.entries(REF_TYPES)) refs[k] = g[k].map(o => { const id = o && typeof o.rid === 'string' ? o.rid : '', t = o && REF_NAMES.includes(o.rtype) ? o.rtype : res; return ID_OK.test(id) ? [{ resource: t, id }] : []; });
  for (const k of Object.keys(REF_TYPES)) g[k] = g[k].map(({ rid, rtype, ...rest }) => rest);   // the ids leave the rows here: they are never in the Explorer answer
  g.labs = g.labs.map(o => ({ code: o.code || null, system: o.system || null, display: o.display || o.code || null, value: numOrNull(o.value), textValue: numOrNull(o.value) === null && typeof o.text_value === 'string' ? o.text_value : null, unit: o.unit || null, date: o.date || null, ...(j => ({ flag: j.flag, range: j.range, flagNote: j.note }))(labJudge(o, ctx.labRanges, { sex: ctx.gender })) }));
  const ev = [], undated = {};
  const push = (type, date, label, code, end) => { if (date) ev.push({ date, type, label: label || code || type, code: code || null, end: end || null }); else undated[type] = (undated[type] || 0) + 1; };
  for (const c of g.conditions) push('condition', c.date, c.display, c.code);
  for (const m of g.medications) push('medication', m.date, m.display, m.code);
  for (const o of g.labs) push('lab', o.date, o.display + (o.value !== null ? `: ${o.value}${o.unit ? ' ' + o.unit : ''}` : ''), o.code);
  for (const x of g.procedures) push('procedure', x.date, x.display, x.code);
  for (const e of g.encounters) push('encounter', e.start, e.type || e.reason || e.class, e.class, e.end);
  for (const v of g.immunizations) push('immunization', v.date, v.display, v.code);
  if (g.allergies.length) undated.allergy = g.allergies.length;
  ev.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || String(a.label).localeCompare(String(b.label))));
  if (ev.length > MAX_TIMELINE) truncated.timeline = true;
  const counts = { conditions: g.conditions.length, medications: g.medications.length, labs: g.labs.length, procedures: g.procedures.length, encounters: g.encounters.length, allergies: g.allergies.length, immunizations: g.immunizations.length };
  const out = { patient: { id: ctx.id, caseKey: C.caseKey(ctx.scope, ctx.id), gender: ctx.gender || null, ageYears: ctx.age === null || ctx.age === undefined ? null : Number(ctx.age) },
    scope: ctx.scope, batch: ctx.batch, counts, ...g, timeline: ev.slice(0, MAX_TIMELINE), undated, truncated };
  Object.defineProperty(out, 'refs', { value: refs, enumerable: false });   // not in the Explorer answer, JSON or the page: only the LLM preview reads it (llm-payload-browser.js, D10b)
  return out;
}

function register(app, { pool } = {}) {
  const db = () => (app.locals.readonly && app.locals.readonly.pool) || pool;
  const ranges = () => require('./range-routes').getRangeConfig(pool);   // lab_ranges is a settings table: the main pool, not the read-only one. A failed load fails the request (never shown with ranges silently left out).
  const logErr = (m, err) => { const l = app.locals.logger || console; if (l.error) l.error(m, err.message); };
  const suffixesOf = async () => (await db().query("SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1")).rows.map(r => r.suffix).filter(x => typeof x === 'string' && SUFFIX_RE.test(x));
  app.get('/api/explorer/patients', async (req, res) => {
    const f = parseListQuery(req.query);
    if (f.error) return res.status(400).json({ success: false, error: f.error });
    try {
      const names = await db().query("SELECT SUBSTRING(table_name FROM '^fhir_patient_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name LIKE 'fhir\\_patient\\_%' ORDER BY 1");
      const suffixes = C.scopeSuffixes(f.scope, names.rows.map(r => r.suffix).filter(s => typeof s === 'string' && SUFFIX_RE.test(s)));
      if (!suffixes.length) return res.status(404).json({ success: false, error: 'No such batch or group.' });
      const { sql, params } = buildListSql(suffixes, f);
      const r = await db().query(sql, params);
      res.json({ success: true, scope: f.scope, batches: suffixes, total: r.rows.length ? Number(r.rows[0].total) : 0, limit: f.limit, offset: f.offset, patients: shapeRows(r.rows, f.scope) });
    } catch (err) {
      (app.locals.logger || console).error && (app.locals.logger || console).error('explorer list failed:', err.message);
      res.status(500).json({ success: false, error: 'The patient list could not be read.' });
    }
  });
  app.get('/api/explorer/patient', async (req, res) => {
    const f = parsePatientQuery(req.query);
    if (f.error) return res.status(400).json({ success: false, error: f.error });
    try {
      let suffixes = C.scopeSuffixes(f.scope, await suffixesOf());
      if (f.batch) suffixes = suffixes.filter(x => x === f.batch);
      if (!suffixes.length) return res.status(404).json({ success: false, error: 'No such batch or group.' });
      const found = (await db().query(suffixes.map(x => `SELECT '${x}'::text AS batch, gender, CASE WHEN birth_date IS NULL THEN NULL ELSE date_part('year', age(CURRENT_DATE, birth_date))::int END AS age FROM "fhir_patient_${x}" WHERE patient_id = $1`).join(' UNION ALL ') + ' ORDER BY batch', [f.id])).rows;
      if (!found.length) return res.status(404).json({ success: false, error: 'No such patient in that batch or group.' });
      if (found.length > 1) return res.status(409).json({ success: false, code: 'AMBIGUOUS_BATCH', error: 'That patient id exists in several batches of the group; pass batch=.', batches: found.map(r => r.batch) });
      const hit = found[0], d = (await db().query(detailSql(hit.batch), [f.id])).rows[0] || {};
      res.json({ success: true, ...shapeDetail(d, { scope: f.scope, id: f.id, batch: hit.batch, gender: hit.gender, age: hit.age, labRanges: await ranges() }) });
    } catch (err) { logErr('explorer patient failed:', err); res.status(500).json({ success: false, error: 'The patient record could not be read.' }); }
  });
  // Row F2c3: the same record as the route above, for one case key, for server-side callers (the LLM preview). Reads through the same read-only pool.
  // Returns null for a bad key, an unknown batch or patient, or a patient id found in several batches of a group (the key cannot say which). Never throws for those.
  app.locals.explorerLoadCase = async key => {
    const c = C.parseCaseKey(key); if (!c) return null;
    const suffixes = C.scopeSuffixes(c.scope, await suffixesOf()); if (!suffixes.length) return null;
    const found = (await db().query(suffixes.map(x => `SELECT '${x}'::text AS batch, gender, CASE WHEN birth_date IS NULL THEN NULL ELSE date_part('year', age(CURRENT_DATE, birth_date))::int END AS age FROM "fhir_patient_${x}" WHERE patient_id = $1`).join(' UNION ALL ') + ' ORDER BY batch', [c.patientId])).rows;
    if (found.length !== 1) return null;
    const d = (await db().query(detailSql(found[0].batch), [c.patientId])).rows[0] || {};
    return shapeDetail(d, { scope: c.scope, id: c.patientId, batch: found[0].batch, gender: found[0].gender, age: found[0].age, labRanges: await ranges() });
  };
}

module.exports = { MAX_LIMIT, DEFAULT_LIMIT, MAX_ROWS, DOMAINS, parsePatientQuery, detailSql, shapeDetail, labFlag, labJudge, parseListQuery, buildListSql, shapeRows, register };

module.exports.selftest = () => {
  const assert = require('assert'), M = module.exports;
  let f = M.parseListQuery({ batchId: 'Demo 1' }); assert.deepStrictEqual(f, { scope: 'batch:demo_1', q: null, concept: null, gender: null, ageMin: null, ageMax: null, hasDates: null, hasCodes: null, sort: 'id', limit: 50, offset: 0 });
  f = M.parseListQuery({ batchGroup: 'demo', q: ' p1 ', gender: 'Female', ageMin: '18', ageMax: '65', limit: '10', offset: '20' });
  assert.deepStrictEqual(f, { scope: 'group:demo', q: 'p1', concept: null, gender: 'female', ageMin: 18, ageMax: 65, hasDates: null, hasCodes: null, sort: 'id', limit: 10, offset: 20 });
  f = M.parseListQuery({ batchId: 'a', concept: ' 44054006 ', hasDates: 'true', hasCodes: 'false', sort: 'richness' }); assert.deepStrictEqual([f.concept, f.hasDates, f.hasCodes, f.sort], ['44054006', true, false, 'richness']);
  for (const q of [{ batchId: 'a', hasDates: 'yes' }, { batchId: 'a', hasCodes: '1' }, { batchId: 'a', sort: 'name' }, { batchId: 'a', concept: 'x'.repeat(65) }, {}, { batchId: 'a', batchGroup: 'b' }, { batchId: '___' }, { batchId: ['a', 'b'] }, { batchId: 'a', gender: 'x' }, { batchId: 'a', ageMin: '-1' }, { batchId: 'a', ageMin: '131' },
    { batchId: 'a', ageMin: '50', ageMax: '40' }, { batchId: 'a', limit: '0' }, { batchId: 'a', limit: '201' }, { batchId: 'a', limit: '1e2' }, { batchId: 'a', offset: '1000001' }, { batchId: 'a', q: 'x'.repeat(65) }, { batchId: 'a', q: ['x'] }])
    assert.ok(M.parseListQuery(q).error, JSON.stringify(q));
  const evil = "p1'; DROP TABLE fhir_patient_demo;--";
  const b = M.buildListSql(['demo', 'demo_2'], { q: evil, gender: 'male', ageMin: 1, ageMax: 9, limit: 5, offset: 0 });
  assert.ok(!b.sql.includes('DROP') && !b.sql.includes('p1'), 'values are never in the SQL'); assert.strictEqual(b.params.length, 6); assert.ok(!/concept_hit/.test(b.sql.split(' WHERE ')[1] || ''), 'no concept filter unless asked'); assert.strictEqual(b.params[0], '%' + evil.replace(/_/g, '\\_') + '%');
  assert.ok(b.sql.includes('"fhir_patient_demo_2"') && b.sql.startsWith('SELECT patient_id, gender, age_years, batch,') && !/json_content[^-]/.test(b.sql.slice(0, b.sql.indexOf(' FROM (')).replace(/COALESCE\(json_content/g, '')) && /LIMIT \$5 OFFSET \$6/.test(b.sql));
  const cs = M.buildListSql(['d'], { concept: "E11.9'; DROP--", hasDates: true, hasCodes: false, sort: 'richness', limit: 1, offset: 0 });
  assert.ok(!/DROP|E11/.test(cs.sql) && cs.params[0] === "e11.9'; drop--" && /WHERE dated > 0 AND coded = 0 AND concept_hit ORDER BY n_records DESC/.test(cs.sql), cs.sql.slice(-160));
  assert.ok(!/ILIKE \$\d+ ESCAPE '\\' OR/.test(M.buildListSql(['d'], { limit: 1, offset: 0 }).sql), 'no concept tests without a concept');
  assert.strictEqual(M.buildListSql(['d'], { q: '50%_\\', limit: 1, offset: 0 }).params[0], '%50\\%\\_\\\\%');
  for (const s of [[], null, ['x"; DROP'], ['A'], ['x'.repeat(31)], [5]]) assert.throws(() => M.buildListSql(s, { limit: 1, offset: 0 }), /suffix/);
  const full = { patient_id: 'p1', gender: 'male', age_years: 40, batch: 'd', in_multiple_batches: false, n_dx: '2', n_ob: '5', n_rx: '1', n_en: '1', n_al: '0', n_pr: '0', n_im: '0', codable: '8', coded: '6', datable: '9', dated: '9', n_records: '9', texted: '3', coded_dated: '6', first_date: '2020-01-02', last_date: '2025-06-30' };
  const rows = M.shapeRows([full, { patient_id: 'bad id', gender: null, age_years: null, batch: 'd' }], 'batch:d');
  assert.deepStrictEqual(rows[0], { caseKey: 'batch:d/p1', patientId: 'p1', batch: 'd', gender: 'male', ageYears: 40, inMultipleBatches: false, basketable: true,
    counts: { conditions: 2, medications: 1, labs: 5, encounters: 1, allergies: 0, procedures: 0, immunizations: 0, records: 9 }, dateRange: { first: '2020-01-02', last: '2025-06-30' },
    codedPct: 75, datedPct: 100, narrativePct: 33, modeFit: { v1: true, v2: true, v4: true } });
  assert.ok(rows[1].caseKey === null && rows[1].basketable === false && rows[1].ageYears === null && rows[1].codedPct === null && rows[1].datedPct === null && rows[1].narrativePct === null);
  assert.deepStrictEqual(rows[1].modeFit, { v1: false, v2: false, v4: false }); assert.deepStrictEqual(rows[1].dateRange, { first: null, last: null });
  const tx = M.shapeRows([{ ...full, coded: '0', coded_dated: '0', texted: '9' }], 'batch:d')[0].modeFit; assert.deepStrictEqual(tx, { v1: true, v2: false, v4: false });
  const nd = M.shapeRows([{ ...full, dated: '0', coded_dated: '0' }], 'batch:d')[0].modeFit; assert.deepStrictEqual(nd, { v1: true, v2: true, v4: false });
  // one patient (C2c)
  assert.deepStrictEqual(M.parsePatientQuery({ id: 'p1', batchGroup: 'demo', batch: 'demo_2' }), { scope: 'group:demo', id: 'p1', batch: 'demo_2' });
  assert.deepStrictEqual(M.parsePatientQuery({ id: 'p.1-x', batchId: 'Demo' }), { scope: 'batch:demo', id: 'p.1-x', batch: null });
  for (const q of [{}, { id: 'p1' }, { batchId: 'a' }, { id: 'p1', batchId: 'a', batchGroup: 'b' }, { id: "p1'; DROP--", batchId: 'a' }, { id: 'a/b', batchId: 'a' }, { id: 'x'.repeat(65), batchId: 'a' }, { id: ['p1', 'p2'], batchId: 'a' },
    { id: 'p1', batchId: 'a', batch: 'A"; DROP' }, { id: 'p1', batchId: 'a', batch: 'x'.repeat(31) }, { id: 'p1', batchId: '___' }]) assert.ok(M.parsePatientQuery(q).error, JSON.stringify(q));
  const dsql = M.detailSql('demo_2'); assert.ok(dsql.includes('"fhir_diagnosis_demo_2"') && dsql.includes('"fhir_allergy_demo_2"') && (dsql.match(/patient_id = \$1/g) || []).length === 8 && !/birth|address|name|telecom/i.test(dsql.replace(/\(SELECT CASE WHEN pp\.birth_date.*?LIMIT 1\)/g, '')), 'a birth date appears only inside the age expression, never as a selected column'); assert.ok((dsql.match(/AS age_at/g) || []).length === 1 && /age\(effective_date::date, pp\.birth_date::date\)/.test(dsql) && dsql.includes('"fhir_patient_demo_2" pp'));
  assert.ok(!/resource\b|json_content AS/.test(dsql), 'raw FHIR is never selected whole'); assert.ok(/<\[\^>\]\*>/.test(dsql) && (dsql.match(/regexp_replace/g) || []).length === 6, 'every narrative is stripped of tags (3 domains x 2 passes)');
  for (const b of [null, '', 'A', 'x"; DROP', 'x'.repeat(31), 5]) assert.throws(() => M.detailSql(b), /suffix/);
  const f1 = o => M.labFlag(o);
  assert.strictEqual(f1({ value: '9', interp: 'H' }), 'high'); assert.strictEqual(f1({ value: 1, interp: 'LL' }), 'low'); assert.strictEqual(f1({ value: 5, hi: '4' }), 'high'); assert.strictEqual(f1({ value: 5, lo: '6' }), 'low');
  assert.strictEqual(f1({ value: 5, lo: '1', hi: '9' }), 'normal'); assert.strictEqual(f1({ value: 5 }), null, 'no source flag or range: no flag (no invented thresholds)'); assert.strictEqual(f1({ value: 5000 }), null, 'a big number alone is not abnormal'); assert.strictEqual(f1({ value: 0 }), null); assert.strictEqual(f1({ value: 'abc', interp: 'H' }), null);
  // C9: the shared resolver (reviewer, result range, demo default; unit, sex and age)
  const cfg = { ranges: [{ code: '718-7', unit: 'g/dL', sex: 'F', ageMin: 18, ageMax: null, low: 12, high: 15.5, label: null, reviewedBy: 'Dr A' }], useDemo: true };
  let q = M.labJudge({ code: '718-7', value: 11, unit: 'g/dL', age_at: 40 }, cfg, { sex: 'female' }); assert.strictEqual(q.flag, 'low'); assert.strictEqual(q.range.source, 'reviewer'); assert.strictEqual(q.range.appliesTo, 'women 18+');
  q = M.labJudge({ code: '718-7', value: 11, unit: 'g/dL', age_at: 40 }, cfg, { sex: null }); assert.strictEqual(q.range.source, 'demo default, not clinician reviewed', 'unknown sex: a women-only reviewer range is never guessed'); assert.strictEqual(q.range.appliesTo, 'everyone');
  q = M.labJudge({ code: '718-7', value: 11, unit: 'g/dL', age_at: 40, interp: 'N' }, cfg, { sex: 'female' }); assert.strictEqual(q.flag, 'normal'); assert.strictEqual(q.range.source, 'source flag', 'the source flag still comes first');
  q = M.labJudge({ code: '718-7', value: 5, unit: 'mmol/L', age_at: 40 }, cfg, { sex: 'female' }); assert.strictEqual(q.flag, null); assert.strictEqual(q.note, 'unit differs, not judged');
  q = M.labJudge({ code: '718-7', value: 5, unit: 'mmol/L', lo: '1', hi: '9', ref_unit: 'mmol/L' }, cfg, {}); assert.deepStrictEqual([q.flag, q.range.source], ['normal', 'source range']);
  q = M.labJudge({ code: 'ZZZ', value: 5, unit: 'x' }, cfg, {}); assert.deepStrictEqual(q, { flag: null, range: null, note: null }); assert.strictEqual(M.labJudge({ code: '718-7', value: 11, unit: 'g/dL' }, { ranges: [], useDemo: false }, {}).flag, null, 'demo defaults off: nothing is judged');
  const shaped = M.shapeDetail({ labs: [{ code: '718-7', display: 'Hb', value: '11', unit: 'g/dL', date: '2024-01-01', age_at: 40 }] }, { scope: 'batch:d', id: 'p1', batch: 'd', gender: 'female', age: 41, labRanges: cfg }).labs[0];
  assert.deepStrictEqual([shaped.flag, shaped.range.low, shaped.range.high, shaped.range.source, shaped.flagNote], ['low', 12, 15.5, 'reviewer', null]); assert.ok(!('age_at' in shaped) && !('birth_date' in shaped), 'no age input leaves in the answer');
  const row = { conditions: [{ code: 'C1', display: 'Diabetes', date: '2020-05-01' }, { code: 'C0', display: 'Early', date: '2019-01-01' }], medications: [{ code: 'M1', display: 'Metformin', date: '2020-05-01' }, { code: 'M2', display: 'NoDate', date: null }],
    labs: [{ code: 'L1', display: 'HbA1c', value: '7.1', unit: '%', date: '2020-05-01', interp: 'H' }, { code: 'L2', display: 'Note', value: null, text_value: 'ok', date: null }], procedures: [], encounters: [{ class: 'IMP', type: 'Admission', start: '2021-01-01', end: '2021-01-04' }], allergies: [{ substance: 'Penicillin' }], immunizations: [] };
  const d = M.shapeDetail(row, { scope: 'batch:d', id: 'p1', batch: 'd', gender: 'male', age: '40' });
  assert.deepStrictEqual(d.timeline.map(e => e.type + ':' + e.date), ['condition:2019-01-01', 'condition:2020-05-01', 'medication:2020-05-01', 'lab:2020-05-01', 'encounter:2021-01-01']);
  assert.strictEqual(d.timeline[3].label, 'HbA1c: 7.1 %'); assert.strictEqual(d.timeline[4].end, '2021-01-04'); assert.deepStrictEqual(d.undated, { medication: 1, lab: 1, allergy: 1 });
  assert.strictEqual(d.labs[0].flag, 'high'); assert.strictEqual(d.labs[1].textValue, 'ok'); assert.strictEqual(d.patient.caseKey, 'batch:d/p1'); assert.strictEqual(d.patient.ageYears, 40); assert.deepStrictEqual(d.truncated, {});
  assert.deepStrictEqual(d.counts, { conditions: 2, medications: 2, labs: 2, procedures: 0, encounters: 1, allergies: 1, immunizations: 0 });
  const big = M.shapeDetail({ conditions: Array.from({ length: M.MAX_ROWS + 1 }, (_, i) => ({ code: 'c' + i, date: '2020-01-01' })) }, { scope: 'batch:d', id: 'p1', batch: 'd' });
  assert.strictEqual(big.conditions.length, M.MAX_ROWS); assert.strictEqual(big.truncated.conditions, true); assert.deepStrictEqual(M.shapeDetail({}, { scope: 'batch:d', id: 'p1', batch: 'd' }).counts.labs, 0);
  console.log('explorer.js self-test: all checks passed');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
