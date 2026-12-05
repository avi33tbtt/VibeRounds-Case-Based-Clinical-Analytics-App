'use strict';
// LLM part 1 (tracker row F1a): OpenRouter settings, the test call, the case-data master switch and a client that tests can point at the stub.
// Settings, key and model handling are copied from the cohort app (evidence.js, "LLM (OpenRouter) settings"; commit 1589e5c); this file adds the
// master switch and `createClient`. No routes here (the settings and status routes come with F2a), nothing here reads patient data.
//   getConfig(pool, env)    server only: { apiKey, keySource, model, modelSource }. NEVER send it to the browser or log it.
//   publicView(cfg)         what the browser may see: { hasKey, keyLast4, model, keySource, modelSource }
//   cleanSave(body)         body { apiKey?, model? } -> pairs to store, or an Error with .status 400 (messages never hold the key)
//   saveSettings(pool, pairs)
//   caseDataEnabled(env)    the master switch: true ONLY when LLM_CASE_DATA_ENABLED is exactly "true" (anything else, or unset, is off)
//   createClient({ fetchImpl, url, timeoutMs }) -> { chat(cfg, messages, { maxTokens, timeoutMs }), test(cfg) }
//       fetchImpl defaults to the global fetch (looked up at call time); every LLM test passes `stub.fetch` from llm-stub.js, so no test reaches a real model.
//       chat() -> { text, model, usage }; failures throw LlmError (safe message, no key, no reply text). test() never throws and never returns model text.
//   buildPayload({ feature, mode, caseRecord | result, alias?, narratives? })   (row F1b)
//       -> { feature, mode, alias, payload, categories, counts, notes }. Pure; builds what WOULD be sent, sends nothing. Features: case-summary, case-ask
//       (from the Explorer record shape), insights, next-steps, explorer (from a Result). Whitelist only: ids, case keys, names, dates of birth never get in.
//       V1 = text only (no codes, no dates), V2 = codes without dates, V4 = codes with dates (CD-7). V3/V5 refused. Narratives only in V1 and only when `narratives` is true.
//       De-identification (row F1c): `identifiers` (strings to remove from text), V1 text is scrubbed of e-mails, phone and long id numbers, dates and the given identifiers;
//       `dateShift: true` moves every date in V4 by ONE random offset per call (30 to 3650 days, either way; intervals kept); the offset stays server side (non-enumerable `shiftDays`).
//       `offsetDays` is for tests only. Names in free text cannot be found by the app: the notes say so. Caps and the hash: see F1d below.
//   Row F1d: `caps: { maxRecords (per domain or table, 1 to 1000, default 200), maxBytes (1000 to 500000, default 60000) }`; larger input is cut with a visible `truncated` list inside the payload and
//       a note ("sent 200 of 1,350 labs"); V4 keeps the NEWEST records, V1/V2 the first in their fixed order, tables keep the first rows. The result also has `bytes` and `payloadHash`:
//       SHA-256 (hex) of exactly `serialize(payload)` (= JSON.stringify), so F2c can show, hash and send the same text. Never audit the payload itself, only this hash.
// Self-test (no database, no network):  node llm.js --selftest

const OR_URL = 'https://openrouter.ai/api/v1/chat/completions';
const KEY_NAME = 'openrouter_api_key', MODEL_NAME = 'openrouter_model';
const MODEL_RE = /^[A-Za-z0-9._:/-]{3,100}$/;   // openrouter.ai/models slug, e.g. provider/model-name or provider/model:free
const KEY_RE = /^[\x21-\x7e]{8,500}$/;          // printable ASCII, no spaces (it is sent in an Authorization header)
const CHAT_TIMEOUT_MS = 60000, TEST_TIMEOUT_MS = 15000, MAX_MESSAGES = 50;
const HTTP_MSG = {
  401: 'Unauthorized: OpenRouter rejected the API key',
  403: 'Forbidden: the API key is not allowed to use this model',
  402: 'Payment required: the OpenRouter account has no credits for this model',
  404: 'Model not found: check the model slug on openrouter.ai/models',
  408: 'OpenRouter timed out',
  429: 'Rate limited by OpenRouter (free models are limited more strictly): try again in a minute',
};

class LlmError extends Error { constructor(message, code, status) { super(message); this.name = 'LlmError'; this.code = code; this.status = status; } }
const bad = msg => Object.assign(new Error(msg), { status: 400 });
const isPlain = o => o !== null && typeof o === 'object' && !Array.isArray(o) && [Object.prototype, null].includes(Object.getPrototypeOf(o));
const cleanKey = v => (typeof v === 'string' && v.trim().length <= 500 && !/[\u0000-\u001f\s]/.test(v.trim()) ? v.trim() : '');
const cleanModel = v => (typeof v === 'string' && MODEL_RE.test(v.trim()) ? v.trim() : '');

async function savedSettings(pool) {
  if (!pool) return {};
  try {
    const r = await pool.query('SELECT key, value FROM app_settings WHERE key = ANY($1)', [[KEY_NAME, MODEL_NAME]]);
    return Object.fromEntries(r.rows.map(x => [x.key, x.value]));
  } catch (err) { if (err.code === '42P01') return {}; throw err; }   // the table is made by Initialize Schema: missing means nothing saved
}

async function getConfig(pool, env = process.env) {
  const saved = await savedSettings(pool);
  const savedKey = cleanKey(saved[KEY_NAME]), envKey = cleanKey(env.OPENROUTER_API_KEY), savedModel = cleanModel(saved[MODEL_NAME]), envModel = cleanModel(env.OPENROUTER_MODEL);
  return { apiKey: savedKey || envKey, keySource: savedKey ? 'saved' : envKey ? 'env' : 'none', model: savedModel || envModel, modelSource: savedModel ? 'saved' : envModel ? 'env' : 'none' };
}

// The last 4 characters are shown only for keys of 12+ characters, so a short key is never half-revealed.
const publicView = cfg => ({ hasKey: !!cfg.apiKey, keyLast4: cfg.apiKey.length >= 12 ? cfg.apiKey.slice(-4) : '', model: cfg.model, keySource: cfg.keySource, modelSource: cfg.modelSource });

function cleanSave(body) {
  if (!isPlain(body)) throw bad('Request body must be a JSON object');
  const out = {};
  if (body.apiKey !== undefined && body.apiKey !== null && body.apiKey !== '') {
    if (typeof body.apiKey !== 'string') throw bad('apiKey must be text');
    const k = body.apiKey.trim();
    if (k) { if (!KEY_RE.test(k)) throw bad('apiKey must be 8-500 printable characters with no spaces'); out[KEY_NAME] = k; }
  }
  if (body.model !== undefined && body.model !== null && body.model !== '') {
    if (typeof body.model !== 'string') throw bad('model must be text');
    const m = body.model.trim();
    if (m) { if (!MODEL_RE.test(m)) throw bad('model must be 3-100 characters: letters, digits and . _ : / - (for example provider/model-name)'); out[MODEL_NAME] = m; }
  }
  if (!Object.keys(out).length) throw bad('Send a model slug, an API key, or both');
  return out;
}

async function saveSettings(pool, pairs) {
  const keys = Object.keys(pairs);
  try {
    await pool.query(`INSERT INTO app_settings (key, value, updated_at) SELECT k, v, NOW() FROM unnest($1::text[], $2::text[]) AS t(k, v)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [keys, keys.map(k => pairs[k])]);
  } catch (err) {
    if (err.code === '42P01') throw Object.assign(new Error('app_settings table is missing: run Initialize Schema first'), { status: 500 });
    throw err;
  }
}

// The master switch for sending case data. Fail closed: only the exact text "true" turns it on.
const caseDataEnabled = (env = process.env) => env.LLM_CASE_DATA_ENABLED === 'true';

function createClient({ fetchImpl, url = OR_URL, timeoutMs = CHAT_TIMEOUT_MS } = {}) {
  const doFetch = fetchImpl || ((...a) => (typeof globalThis.fetch === 'function' ? globalThis.fetch(...a) : undefined));   // looked up at call time, so a test guard on globalThis.fetch is honoured
  async function chat(cfg, messages, { maxTokens, timeoutMs: tm = timeoutMs } = {}) {
    if (typeof (fetchImpl || globalThis.fetch) !== 'function') throw new LlmError('This Node version has no built-in fetch: use Node 18 or newer', 'LLM_NO_FETCH', 500);
    if (!cfg || !cfg.apiKey) throw new LlmError('No API key saved: save one first', 'LLM_NO_KEY', 400);
    if (!cfg.model) throw new LlmError('No model saved: save one first', 'LLM_NO_MODEL', 400);
    if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES || messages.some(m => !m || !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string')) throw new LlmError('messages must be 1 to ' + MAX_MESSAGES + ' items of { role, content }', 'LLM_BAD_MESSAGES', 400);
    if (maxTokens !== undefined && !(Number.isInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 8000)) throw new LlmError('maxTokens must be a whole number from 1 to 8000', 'LLM_BAD_MESSAGES', 400);
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), tm);
    try {
      const r = await doFetch(url, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}`, 'X-Title': 'Vibe Rounds Case' },
        body: JSON.stringify({ model: cfg.model, messages, ...(maxTokens ? { max_tokens: maxTokens } : {}) }) });
      if (!r.ok) throw new LlmError(HTTP_MSG[r.status] || `OpenRouter returned HTTP ${r.status}`, 'LLM_HTTP', 502);
      let j = null; try { j = await r.json(); } catch { /* handled below */ }
      if (!j || typeof j !== 'object') throw new LlmError('OpenRouter sent a reply that is not JSON', 'LLM_BAD_REPLY', 502);
      if (j.error) throw new LlmError('OpenRouter reported an error for this model: check the model slug and your account', 'LLM_UPSTREAM', 502);
      const text = Array.isArray(j.choices) && j.choices[0] && j.choices[0].message ? j.choices[0].message.content : undefined;
      if (typeof text !== 'string') throw new LlmError('OpenRouter reply had no completion', 'LLM_BAD_REPLY', 502);
      const u = j.usage && typeof j.usage === 'object' ? j.usage : {};
      return { text, model: typeof j.model === 'string' ? j.model : cfg.model, usage: { promptTokens: Number.isInteger(u.prompt_tokens) ? u.prompt_tokens : null, completionTokens: Number.isInteger(u.completion_tokens) ? u.completion_tokens : null } };
    } catch (err) {
      if (err instanceof LlmError) throw err;
      throw new LlmError(err && err.name === 'AbortError' ? `No answer from OpenRouter within ${Math.round(tm / 1000)} seconds` : 'Could not reach OpenRouter (network error)', 'LLM_NETWORK', 502);   // never err.message: it could hold the URL or key
    } finally { clearTimeout(timer); }
  }

  // -> { ok, ms, model, error? }. Never throws, never includes the key, never returns the model's text.
  async function test(cfg, { timeoutMs: tm = TEST_TIMEOUT_MS } = {}) {
    const t0 = Date.now(), done = (ok, error) => ({ ok, ms: Date.now() - t0, model: cfg && cfg.model, ...(ok ? {} : { error }) });
    try { await chat(cfg, [{ role: 'user', content: 'Reply OK' }], { maxTokens: 5, timeoutMs: tm }); return done(true); } catch (err) { return done(false, err instanceof LlmError ? err.message : 'The test failed'); }
  }
  return { chat, test };
}

// ---- Row F1b: payload builder (what would leave the server, reduced by mode). Pure: no network, no database. ----
const FEATURES = { 'case-summary': 'case', 'case-ask': 'case', insights: 'result', 'next-steps': 'result', explorer: 'result' };
const PAYLOAD_MODES = ['v1', 'v2', 'v4'];
const ALIAS_RE = /^CASE-[1-9][0-9]{0,2}$/;
// Fields allowed per mode and domain (names as in the Explorer record). `note` (narrative) is added to V1 only when asked for.
const FIELDS = {
  v1: { conditions: ['display', 'status'], medications: ['display', 'status', 'dosage'], labs: ['display'], procedures: ['display'], encounters: ['type', 'reason'], allergies: ['substance', 'reaction', 'severity'], immunizations: ['display'] },
  v2: { conditions: ['code', 'system'], medications: ['code'], labs: ['code', 'system', 'unit', 'value', 'flag'], procedures: ['code'], encounters: ['class'], allergies: ['severity'], immunizations: ['code'] },
  v4: { conditions: ['code', 'system', 'status', 'date'], medications: ['code', 'status', 'date'], labs: ['code', 'system', 'unit', 'value', 'flag', 'date'], procedures: ['code', 'date'], encounters: ['class', 'status', 'start', 'end'], allergies: ['severity'], immunizations: ['code', 'date'] },
};
const NOTE_DOMAINS = ['conditions', 'medications', 'procedures'];
const bp = msg => new LlmError(msg, 'LLM_BAD_PAYLOAD', 400);
// Row D10a/D10b: source references kept NEXT TO a payload, never in it. A list per row: [{ resource, id }] (strings, at most 64 characters, at most 50 a row); [] when a row has none.
const cleanRefList = l => (Array.isArray(l) ? l : []).slice(0, 50).filter(r => r && typeof r === 'object' && typeof r.resource === 'string' && typeof r.id === 'string' && r.resource && r.id && r.resource.length <= 64 && r.id.length <= 64).map(r => ({ resource: r.resource, id: r.id }));
const clip = v => (typeof v === 'string' ? v.slice(0, 400) : v);

// ---- Row F1c: de-identification helpers ----
const ISO_RE = /\b\d{4}-\d{2}-\d{2}\b/g, DATE_ANY = /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/g, EMAIL_RE = /[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/g, LONGNUM_RE = /\b\d{6,}\b/g, PHONE_RE = /\+?\d[\d ()\-.]{6,}\d/g, MRN_RE = /\b(?:MRN|NHS|SSN|ID)\s*[:#]?\s*[A-Za-z0-9-]{3,}/gi;
const realDay = t => { if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return false; const d = new Date(t + 'T00:00:00Z'); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t; };
function shiftDay(t, days) { if (!realDay(t)) return null; const d = new Date(t + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
function makeDeid({ identifiers = [], dateShift = false, offsetDays } = {}) {
  if (!Array.isArray(identifiers) || identifiers.some(x => typeof x !== 'string')) throw bp('identifiers must be a list of text');
  if (offsetDays !== undefined && !(Number.isInteger(offsetDays) && offsetDays !== 0 && Math.abs(offsetDays) <= 3650)) throw bp('offsetDays must be a whole number, not 0, up to 3650 either way');
  const ids = [...new Set(identifiers.map(x => x.trim()).filter(x => x.length >= 2))].sort((a, b) => b.length - a.length);
  let days = null;
  if (dateShift === true) { const c = require('crypto'); days = offsetDays !== undefined ? offsetDays : (c.randomInt(30, 3651)) * (c.randomInt(2) ? 1 : -1); }
  const st = { removed: 0, badDates: 0 };
  const scrub = x => {   // text with no dates, e-mails, phone or long numbers, and none of the given identifiers
    if (typeof x !== 'string') return x; let t = x;
    for (const id of ids) if (t.includes(id)) { t = t.split(id).join('[removed]'); st.removed++; }
    for (const re of [EMAIL_RE, MRN_RE, DATE_ANY, LONGNUM_RE]) t = t.replace(re, () => { st.removed++; return '[removed]'; });
    return t.replace(PHONE_RE, m => (m.replace(/\D/g, '').length >= 7 ? (st.removed++, '[removed]') : m));
  };
  const shift = x => {   // a whole date value (a V4 date field)
    if (days === null || x === undefined || x === null) return x; const r = shiftDay(x, days); if (r === null) { st.badDates++; return undefined; } return r;
  };
  const shiftText = x => (days === null || typeof x !== 'string' ? x : x.replace(ISO_RE, m => { const r = shiftDay(m, days); if (r === null) { st.badDates++; return '[date]'; } return r; }));
  return { scrub, shift, shiftText, shifted: days !== null, days, st, hasIds: ids.length > 0, idScrub: x => (typeof x === 'string' ? ids.reduce((t, id) => t.split(id).join('[removed]'), x) : x) };
}
function deidNotes(d, mode) {
  const n = [];
  if (d.st.removed) n.push(`${d.st.removed} identifier-like piece${d.st.removed === 1 ? '' : 's'} (dates, numbers, e-mail, phone or given identifiers) were removed from text.`);
  if (d.st.badDates) n.push(`${d.st.badDates} date${d.st.badDates === 1 ? '' : 's'} that could not be shifted were left out.`);
  if (d.shifted && mode !== 'v4') n.push('Date shifting was asked for but this mode sends no dates.');
  if (mode === 'v1') n.push('Names in free text cannot be found by this app: send only de-identified data.');
  return n;
}

function caseRecordPayload(rec, mode, alias, narratives, d) {
  if (!rec || typeof rec !== 'object') throw bp('caseRecord is required');
  const out = { alias, mode, records: {} }, counts = {}, notes = [], categories = [], refs = { records: {} }, srcRefs = rec.refs && typeof rec.refs === 'object' ? rec.refs : {};   // D10b: srcRefs[domain][i] = the reference of rec[domain][i] (server side only)
  const age = rec.patient && Number.isFinite(Number(rec.patient.ageYears)) && rec.patient.ageYears !== null ? Math.floor(Number(rec.patient.ageYears)) : null, sex = rec.patient && typeof rec.patient.gender === 'string' ? rec.patient.gender.slice(0, 20) : null;
  if (age !== null) { out.age = age; categories.push('age'); } if (sex) { out.sex = sex; categories.push('sex'); }
  for (const [dom, fields] of Object.entries(FIELDS[mode])) {
    const src = Array.isArray(rec[dom]) ? rec[dom] : [], use = mode === 'v1' && narratives && NOTE_DOMAINS.includes(dom) ? [...fields, 'note'] : fields;
    const dref = Array.isArray(srcRefs[dom]) ? srcRefs[dom] : [];
    let pairs = src.map((r, i) => { const o = {}; for (const f of use) { const v = r && r[f]; if (v !== null && v !== undefined && v !== '') o[f] = f === 'date' || f === 'start' || f === 'end' ? d.shift(v) : (mode === 'v1' ? d.scrub(clip(v)) : clip(v)); if (o[f] === undefined) delete o[f]; } return { o, ref: cleanRefList(dref[i]) }; }).filter(x => Object.keys(x.o).length);   // dropped rows take their reference with them
    if (mode !== 'v4') pairs = pairs.map(x => [JSON.stringify(x.o), x]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(x => x[1]);   // source order is date order: sorted so V1 and V2 do not leak sequence
    let rows = pairs.map(x => x.o);
    if (rows.length < src.length) notes.push(`${src.length - rows.length} ${dom} record${src.length - rows.length === 1 ? '' : 's'} had nothing to send in ${mode.toUpperCase()} and ${src.length - rows.length === 1 ? 'was' : 'were'} left out.`);
    if (rows.length) { out.records[dom] = rows; refs.records[dom] = pairs.map(x => x.ref); counts[dom] = rows.length; categories.push(dom); }
  }
  return { payload: out, refs, counts, categories, notes: [...notes, ...deidNotes(d, mode)] };
}

function resultPayload(result, mode, alias, d) {
  const v = require('./case-analytics').validateResult(result); if (!v.ok) throw bp('result is not a valid Result: ' + v.errors[0]);
  if (result.mode !== mode) throw bp(`The result was run in ${String(result.mode).toUpperCase()}, so it cannot be sent as ${mode.toUpperCase()}`);
  const keys = result.scope.cases.flatMap((k, i) => [[k, `CASE-${i + 1}`], ...(String(k).includes('/') ? [[String(k).split('/').pop(), `CASE-${i + 1}`]] : [])]).sort((a, b) => b[0].length - a[0].length);
  const al = x => { if (typeof x !== 'string') return x; let t = d.idScrub(x); for (const [k, a] of keys) t = t.split(k).join(a); t = d.shiftText(t); return mode === 'v1' ? d.scrub(t) : t; };
  const tables = result.sections.filter(s => s.kind === 'table');
  const payload = { alias, mode, analytic: al(String(result.provider)), cases: result.scope.cases.length, sections: tables.map(s => ({ title: al(s.title), cols: s.cols.map(al), rows: s.rows.map(r => r.map(al)) })), notes: result.notes.map(al) };
  const skipped = result.sections.length - tables.length;
  const refs = { sections: tables.map(s => (Array.isArray(s.drill) ? s.rows.map((_, j) => cleanRefList(s.drill[j])) : s.rows.map(() => []))) };   // D10a: refs.sections[k][j] belongs to payload.sections[k].rows[j]
  return { payload, refs, counts: { tables: tables.length }, categories: tables.length ? ['result tables'] : [], notes: [...(skipped ? [`${skipped} section${skipped === 1 ? '' : 's'} that are not tables (text, charts) were left out.`] : []), ...deidNotes(d, mode)] };
}

const CAP_LIMITS = { maxRecords: [1, 1000, 200], maxBytes: [1000, 500000, 60000] };
const serialize = payload => JSON.stringify(payload);
const sha256 = text => require('crypto').createHash('sha256').update(text, 'utf8').digest('hex');
const LABEL = { labs: 'labs', conditions: 'conditions', medications: 'medications', procedures: 'procedures', encounters: 'encounters', allergies: 'allergies', immunizations: 'immunizations' };
function cleanCaps(caps) {
  if (caps === undefined) caps = {}; if (!caps || typeof caps !== 'object' || Array.isArray(caps)) throw bp('caps must be an object');
  const out = {};
  for (const [k, [lo, hi, def]] of Object.entries(CAP_LIMITS)) { const v = caps[k] === undefined ? def : caps[k]; if (!Number.isInteger(v) || v < lo || v > hi) throw bp(`caps.${k} must be a whole number from ${lo} to ${hi}`); out[k] = v; }
  const extra = Object.keys(caps).filter(k => !(k in CAP_LIMITS)); if (extra.length) throw bp('unknown caps: ' + extra.join(', '));
  return out;
}
// items: [{ name, full, write(rows) }]. Cuts each list to maxRecords, then halves the longest list until the payload fits maxBytes. Returns the final JSON text.
function applyCaps(payload, items, newest, caps) {
  const cur = items.map(it => Math.min(it.full.length, caps.maxRecords));
  const render = () => {
    items.forEach((it, i) => it.write(newest ? it.full.slice(it.full.length - cur[i]) : it.full.slice(0, cur[i])));
    const cut = items.map((it, i) => ({ name: it.name, sent: cur[i], of: it.full.length })).filter(x => x.sent < x.of);
    if (cut.length) payload.truncated = cut; else delete payload.truncated;
    return serialize(payload);
  };
  let json = render();
  while (Buffer.byteLength(json, 'utf8') > caps.maxBytes) {
    let k = -1; cur.forEach((n, i) => { if (n > 0 && (k < 0 || n > cur[k])) k = i; });
    if (k < 0) throw bp(`Even with every list emptied the payload is over ${caps.maxBytes} bytes: raise caps.maxBytes`);
    cur[k] = Math.floor(cur[k] / 2); json = render();
  }
  return { json, sent: cur, notes: items.map((it, i) => (cur[i] < it.full.length ? `Sent ${cur[i].toLocaleString('en-US')} of ${it.full.length.toLocaleString('en-US')} ${it.name}${newest ? ' (the newest)' : ''}.` : null)).filter(Boolean) };
}

function buildPayload({ feature, mode, caseRecord, result, alias = 'CASE-1', narratives = false, identifiers, dateShift = false, offsetDays, caps } = {}) {
  if (!Object.prototype.hasOwnProperty.call(FEATURES, feature)) throw bp('feature must be one of ' + Object.keys(FEATURES).join(', '));
  if (!PAYLOAD_MODES.includes(mode)) throw bp('mode must be v1, v2 or v4 (V3 and V5 are not offered for case data yet)');
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) throw bp('alias must look like CASE-1');
  const cp = cleanCaps(caps);
  const ids = [...(identifiers === undefined ? [] : Array.isArray(identifiers) ? identifiers : (() => { throw bp('identifiers must be a list of text'); })()), ...(caseRecord && caseRecord.patient ? [caseRecord.patient.id, caseRecord.patient.caseKey, caseRecord.patient.name, caseRecord.patient.mrn].filter(x => typeof x === 'string') : [])];
  const d = makeDeid({ identifiers: ids, dateShift: dateShift === true && mode === 'v4' ? true : false, offsetDays });
  if (dateShift === true && mode !== 'v4') d.shifted = true;
  const b = FEATURES[feature] === 'case' ? caseRecordPayload(caseRecord, mode, alias, narratives === true, d) : resultPayload(result, mode, alias, d);
  const isCase = FEATURES[feature] === 'case', p = b.payload;
  const items = isCase ? Object.keys(p.records).map(k => ({ name: LABEL[k] || k, key: k, full: p.records[k], write: rows => { if (rows.length) p.records[k] = rows; else delete p.records[k]; } }))
    : p.sections.map((sec, i) => ({ name: sec.title, full: sec.rows, write: rows => { sec.rows = rows; } }));
  const cap = applyCaps(p, items, isCase && mode === 'v4', cp);
  const counts = isCase ? Object.fromEntries(items.map((it, i) => [it.key, cap.sent[i]]).filter(x => x[1] > 0)) : b.counts;
  const refs = isCase ? { records: Object.fromEntries(items.map((it, i) => { const r = b.refs.records[it.key] || [], n = cap.sent[i]; return [it.key, n > 0 ? (isCase && mode === 'v4' ? r.slice(r.length - n) : r.slice(0, n)) : []]; })) }
    : { sections: b.refs.sections.map((r, i) => r.slice(0, cap.sent[i])) };   // the same cut as applyCaps: V4 keeps the newest, the rest the first rows
  const categories = isCase ? b.categories.filter(c => !items.some(it => it.key === c) || counts[c] > 0) : b.categories;
  const out = { feature, mode, alias, payload: p, counts, categories, notes: [...b.notes, ...cap.notes], bytes: Buffer.byteLength(cap.json, 'utf8'), payloadHash: sha256(cap.json) };
  Object.defineProperty(out, 'shiftDays', { value: d.days, enumerable: false });
  Object.defineProperty(out, 'refs', { value: refs, enumerable: false });   // D10a/D10b: server side only, never in the payload, its hash, the preview or JSON   // server side only: never in the payload, the audit or JSON
  return out;
}

module.exports = { serialize, sha256, buildPayload, FEATURES, PAYLOAD_MODES, getConfig, publicView, cleanSave, saveSettings, caseDataEnabled, createClient, LlmError, OR_URL, HTTP_MSG };

module.exports.selftest = async () => {
  const assert = require('assert'), { createStub } = require('./llm-stub'), stub = await createStub();
  try {
    const c = createClient({ fetchImpl: stub.fetch }), cfg = { apiKey: 'sk-test-12345678', model: 'vendor/model-x' };
    const r = await c.chat(cfg, [{ role: 'user', content: 'hi' }], { maxTokens: 5 }); assert.match(r.text, /^STUB:/); assert.strictEqual(stub.calls[0].maxTokens, 5);
    assert.strictEqual((await c.test(cfg)).ok, true); assert.strictEqual((await c.test({ ...cfg, apiKey: '' })).ok, false);
    assert.strictEqual(caseDataEnabled({ LLM_CASE_DATA_ENABLED: 'true' }), true); assert.strictEqual(caseDataEnabled({ LLM_CASE_DATA_ENABLED: '1' }), false); assert.strictEqual(caseDataEnabled({}), false);
    assert.throws(() => cleanSave({}), /Send a model slug/);
    const rec = { patient: { id: 'p1', caseKey: 'batch:x/p1', ageYears: 61, gender: 'female' }, conditions: [{ code: '44054006', system: 'snomed', display: 'Type 2 diabetes', date: '2019-03-02', status: 'active' }] };
    const p2 = buildPayload({ feature: 'case-summary', mode: 'v2', caseRecord: rec }), p4 = buildPayload({ feature: 'case-summary', mode: 'v4', caseRecord: rec });
    assert.ok(!/p1|2019|Type 2/.test(JSON.stringify(p2.payload)) && /2019/.test(JSON.stringify(p4.payload)));
    assert.throws(() => buildPayload({ feature: 'case-ask', mode: 'v3', caseRecord: rec }), /not offered/);
    const big = { patient: {}, labs: Array.from({ length: 50 }, (_, i) => ({ code: 'c' + i, date: '2020-01-' + String(i % 28 + 1).padStart(2, '0') })) };
    const cp = buildPayload({ feature: 'case-ask', mode: 'v4', caseRecord: big, caps: { maxRecords: 10 } });
    assert.strictEqual(cp.payload.records.labs.length, 10); assert.strictEqual(cp.payloadHash, sha256(serialize(cp.payload))); assert.ok(cp.notes.some(n => /Sent 10 of 50 labs/.test(n)));
    const sh = buildPayload({ feature: 'case-summary', mode: 'v4', caseRecord: rec, dateShift: true, offsetDays: 10 });
    assert.ok(/2019-03-12/.test(JSON.stringify(sh.payload)) && !/2019-03-02/.test(JSON.stringify(sh)) && !('shiftDays' in JSON.parse(JSON.stringify(sh))));
  } finally { await stub.close(); }
  console.log('llm selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
