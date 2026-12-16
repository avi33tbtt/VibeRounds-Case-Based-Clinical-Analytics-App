'use strict';
// Browser release audit (S34.25a3 / BL7a3, owner answer B). Before anything goes to the person's AI model, one audit row is written through /api/ai/audit. If that fails, nothing is sent.
//   AIAudit (page) / require('./ai-audit-browser') (tests): { create }
//   create({ post, sha256, version? }) -> { release(details), releaseMessages(meta) }
//   release({ feature, mode, cases, model, categories, bytes, payloadHash, disclaimerVersion? })   the shape LLMPrepare.release passes to `audit`; other fields are not posted
//   releaseMessages({ feature, mode, cases, model, categories, messages })   for sends with no preview store: bytes and SHA-256 are taken from the messages; the messages are never posted
(function (root) {
  const MODEL_RE = /^[A-Za-z0-9._:/-]{1,100}$/;
  function create({ post, sha256, version = 'DISC-1' } = {}) {
    if (typeof post !== 'function' || typeof sha256 !== 'function') throw new Error('create needs post(path, body) and sha256(text).');
    async function release({ feature, mode, cases, model, categories, bytes, payloadHash, disclaimerVersion } = {}) {
      const body = { event: 'data_release', feature, mode: String(mode || '').toLowerCase(), cases, model: typeof model === 'string' && MODEL_RE.test(model) ? model : 'unknown', categories, bytes, payloadHash, disclaimerVersion: disclaimerVersion || version };
      try { await post('/api/ai/audit', body); }
      catch (e) { throw new Error('The release could not be recorded in the audit log, so nothing was sent.'); }
    }
    async function releaseMessages({ messages, ...meta } = {}) {
      const json = JSON.stringify(messages);
      await release({ ...meta, bytes: new TextEncoder().encode(json).length, payloadHash: sha256(json) });
    }
    return { release, releaseMessages };
  }
  const api = { create };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.AIAudit = api;
})(typeof window === 'object' ? window : globalThis);
