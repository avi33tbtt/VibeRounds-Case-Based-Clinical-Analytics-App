'use strict';
// Send step for case data (tracker row F2c4). Not a route: the feature routes (F4b ask, F4c summary, F5a insights) call it after their gate (`requireCaseData`).
//   sendPreview({ client, cfg, store, audit, req, previewId, instructions, question?, feature?, env?, maxTokens? })
//     -> { text, sentJson (the exact payload text sent, for the evidence check; server side only), refs (source references per payload row, D10a; server side only), model, usage, egress: { model, sentAt, disclaimerVersion }, preview: { feature, mode, cases, bytes, payloadHash, categories } }
// What it does, in this order, and refuses (an LlmError with a status, nothing sent, nothing recorded) at the first failure:
//   1. the master switch is on (LLM_DISABLED, 403) and a key and model are set (LLM_NO_KEY / LLM_NO_MODEL, 400): the preview is NOT used up for these;
//   2. the preview is taken from the store, once, for this user and session only (PREVIEW_NOT_FOUND or PREVIEW_EXPIRED, 409): no preview means no send;
//      with `feature` given (row F4b1), a preview made for another feature is refused (PREVIEW_WRONG_FEATURE, 409): nothing is sent and the preview is used up;
//   3. the model is called with EXACTLY the previewed JSON text, never a rebuilt payload;
//   4. `llm.case_data_sent` is recorded once the request has been made (also when the model then fails): user (from req), case count, mode, model, feature,
//      categories, bytes, SHA-256 of the payload. NEVER the payload, the instructions or the question.
// A preview is used up by step 2: if the model call fails, preview again.
// Self-test:  node llm-send.js --selftest

const { LlmError, caseDataEnabled } = require('./llm');
const { sessionHash, DISCLAIMER_VERSION } = require('./llm-routes');

const NOT_SENT = new Set(['LLM_NO_KEY', 'LLM_NO_MODEL', 'LLM_NO_FETCH', 'LLM_BAD_MESSAGES']);   // refused before any request left this server
const MAX_TEXT = 4000;

async function sendPreview({ client, cfg, store, audit, req, previewId, instructions, question, feature, env = process.env, maxTokens } = {}) {
  if (!client || typeof client.chat !== 'function' || !store || typeof store.take !== 'function' || !audit || typeof audit.record !== 'function') throw new LlmError('client, store and audit are required', 'LLM_BAD_SEND', 500);
  if (typeof instructions !== 'string' || !instructions.trim() || instructions.length > MAX_TEXT) throw new LlmError(`instructions must be text of 1 to ${MAX_TEXT} characters`, 'LLM_BAD_SEND', 400);
  if (question !== undefined && (typeof question !== 'string' || question.length > MAX_TEXT)) throw new LlmError(`question must be text of at most ${MAX_TEXT} characters`, 'LLM_BAD_SEND', 400);
  if (!caseDataEnabled(env)) throw new LlmError('Sending case data to an AI model is switched off on this server.', 'LLM_DISABLED', 403);
  if (!cfg || !cfg.apiKey) throw new LlmError('No API key saved: save one first', 'LLM_NO_KEY', 400);
  if (!cfg.model) throw new LlmError('No model saved: save one first', 'LLM_NO_MODEL', 400);
  const owner = { userId: req && req.user && Number.isInteger(req.user.id) ? req.user.id : null, sessionHash: sessionHash(req || {}) };
  const t = store.take(previewId, owner);
  if (!t.ok) throw new LlmError(t.code === 'PREVIEW_EXPIRED' ? 'The preview has expired: preview again, then send.' : 'There is no preview to send: preview what will be sent first.', t.code, 409);
  if (feature !== undefined && t.entry.feature !== feature) throw new LlmError(`That preview was made for another feature: preview again with ${feature}.`, 'PREVIEW_WRONG_FEATURE', 409);
  const e = t.entry, messages = [{ role: 'system', content: instructions }, { role: 'user', content: 'Case data (JSON):\n' + e.json + (question ? '\n\nQuestion: ' + question : '') }];
  const sentAt = new Date(), done = (outcome, model) => audit.record({ req, action: 'llm.case_data_sent', category: 'llm', outcome, status: outcome === 'success' ? 200 : 502,
    details: { cases: e.cases, mode: e.mode, model, feature: e.feature, categories: e.categories, bytes: e.bytes, payloadHash: e.payloadHash, disclaimerVersion: DISCLAIMER_VERSION } });
  let r;
  try { r = await client.chat(cfg, messages, maxTokens ? { maxTokens } : {}); }
  catch (err) { if (!(err instanceof LlmError && NOT_SENT.has(err.code))) done('failure', cfg.model); throw err; }
  done('success', r.model || cfg.model);
  return { text: r.text, sentJson: e.json, refs: e.refs, model: r.model || cfg.model, usage: r.usage, egress: { model: r.model || cfg.model, sentAt: sentAt.toISOString(), disclaimerVersion: DISCLAIMER_VERSION },
    preview: { feature: e.feature, mode: e.mode, cases: e.cases, bytes: e.bytes, payloadHash: e.payloadHash, categories: e.categories } };
}

module.exports = { sendPreview, NOT_SENT };

module.exports.selftest = async () => {
  const assert = require('assert'), { buildPayload, createClient } = require('./llm'), { createPreviewStore } = require('./llm-preview'), { createStub } = require('./llm-stub');
  const stub = await createStub(); try {
    const store = createPreviewStore(), events = [], audit = { record: e => events.push(e) }, req = { headers: { cookie: 'vr_session=t' }, user: { id: 1 } };
    const built = buildPayload({ feature: 'case-summary', mode: 'v2', caseRecord: { patient: { id: 'p', caseKey: 'batch:a/p', ageYears: 50, gender: 'male' }, conditions: [{ code: '1', system: 'http://snomed.info/sct' }] } });
    const id = store.put({ userId: 1, sessionHash: sessionHash(req), cases: 1, built }), env = { LLM_CASE_DATA_ENABLED: 'true' }, client = createClient({ fetchImpl: stub.fetch });
    const r = await sendPreview({ client, cfg: { apiKey: 'k', model: 'v/m' }, store, audit, req, previewId: id, instructions: 'Summarise.', env });
    assert.ok(r.text && r.egress.sentAt && stub.calls.length === 1 && stub.calls[0].messages[1].content.includes(JSON.stringify(built.payload)));
    assert.strictEqual(events.length, 1); assert.ok(!JSON.stringify(events).includes('"records"') && !JSON.stringify(events).includes('CASE-1'));
    await assert.rejects(sendPreview({ client, cfg: { apiKey: 'k', model: 'v/m' }, store, audit, req, previewId: id, instructions: 'x', env }), e => e.status === 409);
    assert.strictEqual(stub.calls.length, 1);
  } finally { await stub.close(); }
  console.log('llm-send selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
