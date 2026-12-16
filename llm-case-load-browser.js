'use strict';
// Browser case-record loader (S34.20c3 / BL2d). Reads ONE case record from the read-only Explorer route (GET /api/explorer/patient), which is not an LLM route and stays.
// The record is what llm-payload-browser.js `buildPayload({ caseRecord })` expects (the same shape the server preview used). Nothing is stored in the browser.
//   LLMCaseLoad (page) / require('./llm-case-load-browser') (tests): { loadCase(key, { fetchImpl }), parseKey(key), CaseLoadError }
//   loadCase('batch:demo1/p1') -> the record, or throws CaseLoadError (code BAD_KEY, NOT_FOUND, AMBIGUOUS, UNAVAILABLE) with a fixed, safe message.
(function (root) {
  const KEY_RE = /^(batch|group):([a-z0-9_]{1,30})\/([A-Za-z0-9.-]{1,64})$/;
  class CaseLoadError extends Error { constructor(message, code) { super(message); this.name = 'CaseLoadError'; this.code = code; } }
  function parseKey(key) { const m = typeof key === 'string' ? KEY_RE.exec(key) : null; return m ? { kind: m[1], name: m[2], id: m[3], key } : null; }
  async function loadCase(key, { fetchImpl } = {}) {
    const c = parseKey(key); if (!c) throw new CaseLoadError('That is not a case key such as batch:name/patient-id.', 'BAD_KEY');
    const f = fetchImpl || (typeof root.fetch === 'function' ? root.fetch.bind(root) : null); if (!f) throw new CaseLoadError('This browser cannot load the case record.', 'UNAVAILABLE');
    const q = new URLSearchParams({ [c.kind === 'batch' ? 'batchId' : 'batchGroup']: c.name, id: c.id });
    let res, j = null;
    try { res = await f('/api/explorer/patient?' + q.toString(), { method: 'GET', credentials: 'same-origin', headers: { accept: 'application/json' } }); j = await res.json(); }
    catch (e) { throw new CaseLoadError('The case record could not be loaded, so nothing was prepared.', 'UNAVAILABLE'); }
    if (res.status === 404) throw new CaseLoadError('That case was not found.', 'NOT_FOUND');
    if (res.status === 409) throw new CaseLoadError('That patient id is in several batches of the group, so the key cannot say which case it is.', 'AMBIGUOUS');
    if (!res.ok || !j || j.success !== true) throw new CaseLoadError('The case record could not be loaded, so nothing was prepared.', 'UNAVAILABLE');
    const { success, ...record } = j; return record;
  }
  const api = { loadCase, parseKey, CaseLoadError };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.LLMCaseLoad = api;
})(typeof window === 'object' ? window : globalThis);
