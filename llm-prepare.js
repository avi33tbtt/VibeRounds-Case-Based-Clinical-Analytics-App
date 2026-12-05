'use strict';
// Prepare and check for browser-side AI calls (TASKS.md A4a). Pure of any model: the server releases the messages to send and later checks the reply the browser posts back.
//   release({ previews, tickets, audit, req, previewId, feature, instructions, question?, model? })
//     -> { ticket, messages, maxTokens, egress: { model, sentAt, disclaimerVersion }, preview }
//     The preview is taken once (409 otherwise) and the user message carries EXACTLY the previewed JSON text. `llm.case_data_sent` is recorded HERE, on release, from the
//     server's held copy, so the browser cannot get the messages without an audit entry. It means "released for sending": the server cannot see the call itself.
//     `model` is only what the browser says it will use. Never audited: payload, instructions, question.
//   createTicketStore()  -> { put, get, delete }   keeps the sent JSON and source refs for the reply check: per user and session, 10 minutes, at most 200, in memory only.
const crypto = require('crypto');
const { LlmError } = require('./llm');

const MAX_TOKENS = 2000, MODEL_RE = /^[A-Za-z0-9._:/-]{1,100}$/, UNKNOWN = 'chosen in the browser';

function createTicketStore({ ttlMs = 600000, max = 200, now = Date.now } = {}) {
  const map = new Map();
  return {
    put(entry) { const id = crypto.randomBytes(16).toString('hex'); while (map.size >= max) map.delete(map.keys().next().value); map.set(id, { ...entry, expiresAt: now() + ttlMs }); return id; },
    get(id, owner) { const e = typeof id === 'string' ? map.get(id) : undefined; if (!e || e.userId !== owner.userId || e.sessionHash !== owner.sessionHash) return null; if (e.expiresAt <= now()) { map.delete(id); return null; } return e; },
    delete: id => map.delete(id)
  };
}

function release({ previews, tickets, audit, req, owner, disclaimerVersion, previewId, feature, instructions, question, model, read, extra } = {}) {
  if (!audit || typeof audit.record !== 'function') throw new LlmError('The audit log is not available, so nothing was released.', 'LLM_BAD_SEND', 500);
  const t = previews.take(previewId, owner);
  if (!t.ok) throw new LlmError(t.code === 'PREVIEW_EXPIRED' ? 'The preview has expired: preview again, then send.' : 'There is no preview to send: preview what will be sent first.', t.code, 409);
  if (t.entry.feature !== feature) throw new LlmError(`That preview was made for another feature: preview again with ${feature}.`, 'PREVIEW_WRONG_FEATURE', 409);
  const e = t.entry, used = typeof model === 'string' && MODEL_RE.test(model) ? model : UNKNOWN;
  const messages = [{ role: 'system', content: instructions }, { role: 'user', content: 'Case data (JSON):\n' + e.json + (question ? '\n\nQuestion: ' + question : '') }];
  audit.record({ req, action: 'llm.case_data_sent', category: 'llm', outcome: 'success', status: 200,
    details: { cases: e.cases, mode: e.mode, model: used, feature: e.feature, categories: e.categories, bytes: e.bytes, payloadHash: e.payloadHash, disclaimerVersion } });
  const egress = { model: used, sentAt: new Date().toISOString(), disclaimerVersion }, preview = { feature: e.feature, mode: e.mode, cases: e.cases, bytes: e.bytes, payloadHash: e.payloadHash, categories: e.categories };
  const ticket = tickets.put({ ...owner, kind: 'case', feature, json: e.json, refs: e.refs, read, extra, egress, preview });
  return { ticket, messages, maxTokens: MAX_TOKENS, egress, preview };
}

// What the browser says it used: kept only as a label.
const modelLabel = m => (typeof m === 'string' && MODEL_RE.test(m) ? m : UNKNOWN);

module.exports = { release, createTicketStore, modelLabel, MAX_TOKENS };
