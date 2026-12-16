'use strict';
// Browser payload builder (S34.20a / BL2a). The same pure code as the payload part of llm.js (F1b to F1d), made to run in the page and in node:
// whitelist per mode, de-identification, caps and the SHA-256 of exactly `serialize(payload)`. Nothing here talks to a server or to a model.
//   LLMPayload (page) / require('./llm-payload-browser') (tests): { buildPayload, serialize, sha256, configure, FEATURES, PAYLOAD_MODES, LlmError }
//   buildPayload({ feature, mode, caseRecord | result, alias?, narratives?, identifiers?, dateShift?, offsetDays?, caps? })  as in llm.js
//   configure({ validateResult })  features insights, next-steps and explorer check the Result with this function (the page gets it in S34.20c)
//   sha256(text) is synchronous (plain code), so Preview can show, hash and send the same text. The date shift offset uses crypto.getRandomValues.
// llm.js stays until S34.25; the tests in test/llm-payload-browser-*.test.js are copies of the server tests run against this file.
(function (root) {
  const CFG = { validateResult: null };
  const webcrypto = () => (root.crypto && root.crypto.getRandomValues ? root.crypto : (typeof require === 'function' ? require('crypto').webcrypto : null));
  // whole number in [lo, hi), no modulo bias
  function randomInt(lo, hi) {
    const c = webcrypto(); if (!c) throw new Error('No secure random source in this browser');
    const n = hi - lo, lim = Math.floor(4294967296 / n) * n, u = new Uint32Array(1);
    do { c.getRandomValues(u); } while (u[0] >= lim);
    return lo + (u[0] % n);
  }
  const byteLen = s => new TextEncoder().encode(s).length;
  // SHA-256 (FIPS 180-4) of the UTF-8 bytes, as lower-case hex
  const K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);
  function sha256(text) {
    const m = new TextEncoder().encode(String(text)), len = m.length, total = ((len + 9 + 63) >> 6) << 6, buf = new Uint8Array(total);
    buf.set(m); buf[len] = 0x80;
    const dv = new DataView(buf.buffer); dv.setUint32(total - 8, Math.floor(len / 0x20000000)); dv.setUint32(total - 4, (len << 3) >>> 0);
    const H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]), w = new Uint32Array(64), rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < total; o += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
      for (let i = 16; i < 64; i++) { const a = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3), b = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + a + w[i - 7] + b) >>> 0; }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0, t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] += a; H[1] += b; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    return Array.from(H, x => x.toString(16).padStart(8, '0')).join('');
  }
class LlmError extends Error { constructor(message, code, status) { super(message); this.name = 'LlmError'; this.code = code; this.status = status; } }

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
  if (dateShift === true) { days = offsetDays !== undefined ? offsetDays : randomInt(30, 3651) * (randomInt(0, 2) ? 1 : -1); }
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
  if (typeof CFG.validateResult !== 'function') throw bp('result features need configure({ validateResult })'); const v = CFG.validateResult(result); if (!v.ok) throw bp('result is not a valid Result: ' + v.errors[0]);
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
  while (byteLen(json) > caps.maxBytes) {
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
  const out = { feature, mode, alias, payload: p, counts, categories, notes: [...b.notes, ...cap.notes], bytes: byteLen(cap.json), payloadHash: sha256(cap.json) };
  Object.defineProperty(out, 'shiftDays', { value: d.days, enumerable: false });
  Object.defineProperty(out, 'refs', { value: refs, enumerable: false });   // D10a/D10b: server side only, never in the payload, its hash, the preview or JSON   // server side only: never in the payload, the audit or JSON
  return out;
}


  const configure = o => { if (o && typeof o.validateResult === 'function') CFG.validateResult = o.validateResult; };
  const api = { buildPayload, serialize, sha256, configure, FEATURES, PAYLOAD_MODES, LlmError };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.LLMPayload = api;
})(typeof window === 'object' ? window : globalThis);
