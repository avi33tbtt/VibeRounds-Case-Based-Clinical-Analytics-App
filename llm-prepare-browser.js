'use strict';
// Browser preview and ticket stores, and release (S34.20b / BL2b). Same rules as llm-preview.js and llm-prepare.js, running in the page (and in node for tests).
//   LLMPrepare (page) / require('./llm-prepare-browser') (tests): { createPreviewStore, PreviewError, createTicketStore, release, modelLabel, MAX_TOKENS }
//   Preview store: holds exactly what the person was SHOWN until it is sent (single use, 10 minutes, at most 200, SHA-256 and bytes checked in and out). In memory only.
//   Ticket store: keeps the sent JSON and source refs for the reply check (10 minutes, at most 200, in memory only).
//   The page uses ONE fixed owner object ({ userId: null, sessionHash: 64 hex made at page load }), so a preview is only usable by this page load.
//   release({...}) is async and awaits `audit(details)` first: if the audit call fails nothing is released (owner answer B, docs/BROWSER_LLM_AUDIT.md section 6).
// llm-preview.js and llm-prepare.js stay until S34.25; test/llm-prepare-browser-*.test.js run the server cases against this file.
(function (root) {
  const P = typeof module === 'object' && module.exports ? require('./llm-payload-browser') : root.LLMPayload;
  const { serialize, sha256, LlmError } = P;
  const byteLen = s => new TextEncoder().encode(s).length;
  const webcrypto = () => (root.crypto && root.crypto.getRandomValues ? root.crypto : require('crypto').webcrypto);
  const randomHex = () => Array.from(webcrypto().getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
  class PreviewError extends Error { constructor(m) { super(m); this.name = 'PreviewError'; this.code = 'BAD_PREVIEW'; } }
  const bad = m => new PreviewError(m);
  const HEX64 = /^[0-9a-f]{64}$/;
  const sameOwner = (e, o) => !!o && e.userId === (o.userId === undefined ? null : o.userId) && e.sessionHash === o.sessionHash;

  function createPreviewStore({ ttlMs = 600000, max = 200, now = Date.now, randomId = randomHex } = {}) {
    if (!Number.isInteger(ttlMs) || ttlMs < 1) throw bad('ttlMs must be a positive whole number');
    if (!Number.isInteger(max) || max < 1) throw bad('max must be a positive whole number');
    const map = new Map();   // insertion order = oldest first
    const sweep = () => { const t = now(); for (const [id, e] of map) if (e.expiresAt <= t) map.delete(id); };

    function put({ userId = null, sessionHash, cases, built } = {}) {
      if (userId !== null && !Number.isInteger(userId)) throw bad('userId must be a whole number or null');
      if (typeof sessionHash !== 'string' || !HEX64.test(sessionHash)) throw bad('sessionHash must be 64 hex characters');
      if (!Number.isInteger(cases) || cases < 1) throw bad('cases must be a whole number of at least 1');
      if (!built || typeof built !== 'object' || !built.payload || typeof built.payload !== 'object') throw bad('built must be the result of buildPayload');
      for (const k of ['feature', 'mode']) if (typeof built[k] !== 'string' || !built[k]) throw bad(k + ' is missing');
      if (!Array.isArray(built.categories) || !built.categories.every(c => typeof c === 'string')) throw bad('categories must be a list of text');
      const json = serialize(built.payload);
      if (!HEX64.test(built.payloadHash || '') || sha256(json) !== built.payloadHash) throw bad('payloadHash does not match the payload');
      if (byteLen(json) !== built.bytes) throw bad('bytes does not match the payload');
      if (built.refs !== undefined && (built.refs === null || typeof built.refs !== 'object' || Array.isArray(built.refs))) throw bad('refs must be an object');
      sweep();
      while (map.size >= max) map.delete(map.keys().next().value);
      let id = randomId(); while (map.has(id)) id = randomId();
      map.set(id, { userId, sessionHash, cases, feature: built.feature, mode: built.mode, categories: [...built.categories], bytes: built.bytes, payloadHash: built.payloadHash, json, refs: built.refs ? JSON.parse(JSON.stringify(built.refs)) : null, createdAt: now(), expiresAt: now() + ttlMs });
      return id;
    }

    function take(id, owner) {
      const e = typeof id === 'string' ? map.get(id) : undefined;
      if (!e || !sameOwner(e, owner)) return { ok: false, code: 'PREVIEW_NOT_FOUND' };
      map.delete(id);
      if (e.expiresAt <= now()) return { ok: false, code: 'PREVIEW_EXPIRED' };
      if (sha256(e.json) !== e.payloadHash) return { ok: false, code: 'PREVIEW_NOT_FOUND' };   // changed since it was shown: refuse
      const { json, ...rest } = e;
      return { ok: true, entry: { ...rest, json, payload: JSON.parse(json) } };
    }
    return { put, take, size: () => { sweep(); return map.size; }, clear: () => map.clear() };
  }


  const MAX_TOKENS = 2000, MODEL_RE = /^[A-Za-z0-9._:/-]{1,100}$/, UNKNOWN = 'chosen in the browser';

  function createTicketStore({ ttlMs = 600000, max = 200, now = Date.now } = {}) {
    const map = new Map();
    return {
      put(entry) { const id = randomHex(); while (map.size >= max) map.delete(map.keys().next().value); map.set(id, { ...entry, expiresAt: now() + ttlMs }); return id; },
      get(id, owner) { const e = typeof id === 'string' ? map.get(id) : undefined; if (!e || e.userId !== owner.userId || e.sessionHash !== owner.sessionHash) return null; if (e.expiresAt <= now()) { map.delete(id); return null; } return e; },
      delete: id => map.delete(id)
    };
  }

  // Async: `audit` is a function that records "case data released" (one small non-LLM audit route, owner answer B). If it throws or rejects, NOTHING is released
  // and the preview is already used up, so the person must preview again. `audit(details)` gets feature, mode, cases, model, categories, bytes, payloadHash, disclaimerVersion; never the payload.
  async function release({ previews, tickets, audit, owner, disclaimerVersion, previewId, feature, instructions, question, model, read, extra } = {}) {
    if (typeof audit !== 'function') throw new LlmError('The audit log is not available, so nothing was released.', 'LLM_BAD_SEND', 500);
    const t = previews.take(previewId, owner);
    if (!t.ok) throw new LlmError(t.code === 'PREVIEW_EXPIRED' ? 'The preview has expired: preview again, then send.' : 'There is no preview to send: preview what will be sent first.', t.code, 409);
    if (t.entry.feature !== feature) throw new LlmError(`That preview was made for another feature: preview again with ${feature}.`, 'PREVIEW_WRONG_FEATURE', 409);
    const e = t.entry, used = typeof model === 'string' && MODEL_RE.test(model) ? model : UNKNOWN;
    const messages = [{ role: 'system', content: instructions }, { role: 'user', content: 'Case data (JSON):\n' + e.json + (question ? '\n\nQuestion: ' + question : '') }];
    try { await audit({ cases: e.cases, mode: e.mode, model: used, feature: e.feature, categories: e.categories, bytes: e.bytes, payloadHash: e.payloadHash, disclaimerVersion }); }
    catch (err) { throw new LlmError('The release could not be recorded in the audit log, so nothing was sent.', 'LLM_AUDIT_FAILED', 502); }
    const egress = { model: used, sentAt: new Date().toISOString(), disclaimerVersion }, preview = { feature: e.feature, mode: e.mode, cases: e.cases, bytes: e.bytes, payloadHash: e.payloadHash, categories: e.categories };
    const ticket = tickets.put({ ...owner, kind: 'case', feature, json: e.json, refs: e.refs, read, extra, egress, preview });
    return { ticket, messages, maxTokens: MAX_TOKENS, egress, preview };
  }

  // What the browser says it used: kept only as a label.
  const modelLabel = m => (typeof m === 'string' && MODEL_RE.test(m) ? m : UNKNOWN);


    const api = { createPreviewStore, PreviewError, createTicketStore, release, modelLabel, MAX_TOKENS };
    if (typeof module === 'object' && module.exports) module.exports = api; else root.LLMPrepare = api;
  })(typeof window === 'object' ? window : globalThis);
