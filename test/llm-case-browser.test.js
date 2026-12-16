'use strict';
// S34.21: llm-case-browser.js (case summary and ask in the page) and the page wiring. No browser, no database, no model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../llm-case-browser'), P = require('../llm-payload-browser'), Prep = require('../llm-prepare-browser'), E = require('../llm-evidence-browser');

const record = { patient: { id: 'p1', caseKey: 'batch:x/p1', ageYears: 60, gender: 'female' }, conditions: [{ code: '44054006', system: 'http://snomed.info/sct' }], refs: { conditions: [[{ resource: 'Condition', id: 'c1' }]] } };
const setup = (o = {}) => {
  const log = { audit: [], chat: [], load: [] };
  const app = C.create({ payload: P, prepare: Prep, evidence: E, disclaimerVersion: 'DISC-1',
    loadCase: async k => { log.load.push(k); return record; },
    audit: async d => { log.audit.push(d); if (o.auditFails) throw new Error('down'); },
    chat: async (m, opt) => { log.chat.push([m, opt]); if (o.chatFails) throw new Error('no answer'); return { text: o.reply === undefined ? JSON.stringify({ findings: [{ text: 'Has a condition.', evidence: [{ resource: 'conditions', id: 1 }] }] }) : o.reply }; } });
  return { app, log };
};
const pv = (app, feature = 'case-ask') => app.preview({ caseKey: 'batch:x/p1', feature, mode: 'v2' });

test('preview loads the one record, builds the payload in the page and sends nothing', async () => {
  const { app, log } = setup(); const j = await pv(app);
  assert.deepStrictEqual(log.load, ['batch:x/p1']); assert.match(j.previewId, /^[0-9a-f]{32}$/); assert.strictEqual(j.feature, 'case-ask'); assert.strictEqual(j.cases, 1);
  assert.strictEqual(j.payloadHash, P.sha256(P.serialize(j.payload))); assert.strictEqual(log.chat.length, 0); assert.strictEqual(log.audit.length, 0);
  await assert.rejects(() => app.preview({ caseKey: 'batch:x/p1', feature: 'insights', mode: 'v2' }), /case-summary or case-ask/);
  await assert.rejects(() => app.preview({ caseKey: 'batch:x/p1', feature: 'case-ask', mode: 'v3' }), /v1, v2 or v4/);
});

test('ask: the audit runs first, the model gets exactly the preview and the question, the reply is checked, and the preview is single use', async () => {
  const { app, log } = setup(); const j = await pv(app); let egress = null;
  const out = await app.send({ previewId: j.previewId, feature: 'case-ask', question: '  What   is recorded? ', model: 'stub/model', onRelease: e => { egress = e; } });
  assert.strictEqual(log.audit.length, 1); assert.strictEqual(log.audit[0].payloadHash, j.payloadHash); assert.strictEqual(log.audit[0].model, 'stub/model'); assert.ok(!JSON.stringify(log.audit[0]).includes('44054006'));   // never the data
  const [messages, opt] = log.chat[0]; assert.strictEqual(messages[0].content, C.ASK_INSTRUCTIONS); assert.strictEqual(messages[1].content, 'Case data (JSON):\n' + P.serialize(j.payload) + '\n\nQuestion: What is recorded?'); assert.strictEqual(opt.maxTokens, Prep.MAX_TOKENS);
  assert.strictEqual(out.counts.total, 1); assert.strictEqual(out.findings[0].verified, true); assert.deepStrictEqual(egress, out.egress); assert.strictEqual(out.egress.model, 'stub/model'); assert.strictEqual(out.egress.disclaimerVersion, 'DISC-1');
  await assert.rejects(() => app.send({ previewId: j.previewId, feature: 'case-ask', question: 'Again please?' }), e => e.code === 'PREVIEW_NOT_FOUND');
});

test('summary uses the fixed instructions and no question', async () => {
  const { app, log } = setup(); const j = await pv(app, 'case-summary');
  await app.send({ previewId: j.previewId, feature: 'case-summary', model: 'stub/model' });
  assert.strictEqual(log.chat[0][0][0].content, C.SUMMARY_INSTRUCTIONS); assert.ok(!log.chat[0][0][1].content.includes('Question:'));
  const k = await pv(app, 'case-summary'); await assert.rejects(() => app.send({ previewId: k.previewId, feature: 'case-ask', question: 'What is here?' }), e => e.code === 'PREVIEW_WRONG_FEATURE');
});

test('a failed audit sends nothing (owner answer B); a bad question keeps the preview', async () => {
  const a = setup({ auditFails: true }); const j = await pv(a.app);
  await assert.rejects(() => a.app.send({ previewId: j.previewId, feature: 'case-ask', question: 'What is here?' }), e => e.code === 'LLM_AUDIT_FAILED'); assert.strictEqual(a.log.chat.length, 0);
  const b = setup(); const k = await pv(b.app);
  await assert.rejects(() => b.app.send({ previewId: k.previewId, feature: 'case-ask', question: 'hi' }), e => e.status === 400 && e.code === 'BAD_REQUEST');
  await assert.rejects(() => b.app.send({ previewId: k.previewId, feature: 'case-ask', question: 'x'.repeat(C.MAX_ASK + 1) }), e => e.status === 400);
  assert.strictEqual(b.log.audit.length, 0); await b.app.send({ previewId: k.previewId, feature: 'case-ask', question: 'What is here?' }); assert.strictEqual(b.log.chat.length, 1);
});

test('a model failure or an unreadable reply comes after the release; the ticket is dropped', async () => {
  const a = setup({ chatFails: true }); const j = await pv(a.app, 'case-summary'); let rel = 0;
  await assert.rejects(() => a.app.send({ previewId: j.previewId, feature: 'case-summary', onRelease: () => { rel++; } }), /no answer/); assert.strictEqual(a.log.audit.length, 1); assert.strictEqual(rel, 1);
  const b = setup({ reply: 'x'.repeat(60001) }); const k = await pv(b.app, 'case-summary');
  await assert.rejects(() => b.app.send({ previewId: k.previewId, feature: 'case-summary' }), e => e.code === 'BAD_REPLY' && !!e.released);
});

test('page wiring: scripts load, the page calls no case ask/summary/check route, the server has no such routes', () => {
  const root = path.join(__dirname, '..'), idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8'), srv = fs.readFileSync(path.join(root, 'server.js'), 'utf8'), routes = fs.readFileSync(path.join(root, 'llm-routes.js'), 'utf8');
  assert.match(idx, /<script id="llm-case-browser" src="\/llm-case-browser\.js"><\/script>/); assert.ok(idx.indexOf('id="llm-case-browser"') > idx.indexOf('id="llm-case-load-browser"'));
  assert.ok(srv.includes("'llm-case-browser.js'"));
  assert.doesNotMatch(idx, /\/api\/llm\/case\/(ask|summary)/); assert.doesNotMatch(routes, /app\.post\('\/api\/llm\/case\/(ask|summary)'|path: '\/api\/llm\/case\/(ask|summary)'/);
  const prev = idx.slice(idx.indexOf('LLM panel part 2'), idx.indexOf('Custom analytics, examples and ideas')); assert.doesNotMatch(prev, /\/api\/llm\/case\/preview/);
});
