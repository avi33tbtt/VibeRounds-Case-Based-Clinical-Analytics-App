'use strict';
// S34.20b: ticket store and release in llm-prepare-browser.js. Pure: no model, no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const B = require('../llm-prepare-browser');
const { buildPayload } = require('../llm-payload-browser');
const server = require('../llm-prepare'), serverPreview = require('../llm-preview'), serverLlm = require('../llm');

const S = 'a'.repeat(64), owner = { userId: null, sessionHash: S };
const record = { patient: { id: 'p1', caseKey: 'batch:x/p1', ageYears: 60, gender: 'female' }, conditions: [{ code: '44054006', system: 'http://snomed.info/sct' }], refs: { conditions: [[{ resource: 'Condition', id: 'c1' }]] } };
const built = () => buildPayload({ feature: 'case-ask', mode: 'v2', caseRecord: record });
const setup = () => { const previews = B.createPreviewStore(), tickets = B.createTicketStore(), calls = []; const audit = async d => { calls.push(d); }; return { previews, tickets, calls, audit }; };
const args = (s, id, extra = {}) => ({ previews: s.previews, tickets: s.tickets, audit: s.audit, owner, disclaimerVersion: 'D1', previewId: id, feature: 'case-ask', instructions: 'Answer.', question: 'What?', model: 'vendor/model-x', ...extra });

test('release gives exactly the previewed JSON, audits without the payload, and keeps a ticket', async () => {
  const s = setup(), b = built(), id = s.previews.put({ ...owner, cases: 1, built: b });
  const out = await B.release(args(s, id));
  assert.strictEqual(out.messages[0].content, 'Answer.');
  assert.strictEqual(out.messages[1].content, 'Case data (JSON):\n' + JSON.stringify(b.payload) + '\n\nQuestion: What?');
  assert.strictEqual(out.maxTokens, B.MAX_TOKENS); assert.strictEqual(out.egress.model, 'vendor/model-x');
  assert.strictEqual(s.calls.length, 1);
  assert.deepStrictEqual(Object.keys(s.calls[0]).sort(), ['bytes', 'categories', 'cases', 'disclaimerVersion', 'feature', 'mode', 'model', 'payloadHash'].sort());
  assert.ok(!JSON.stringify(s.calls[0]).includes('44054006'), 'no payload content in the audit');
  const t = s.tickets.get(out.ticket, owner); assert.ok(t); assert.strictEqual(t.json, JSON.stringify(b.payload)); assert.ok(t.refs && t.refs.records);
  assert.deepStrictEqual((await B.release(args(s, id)).catch(e => e)).code, 'PREVIEW_NOT_FOUND', 'a preview is used once');
});

test('same messages as the server release for the same preview', async () => {
  const b = built(), s = setup(), id = s.previews.put({ ...owner, cases: 1, built: b });
  const sp = serverPreview.createPreviewStore(), sid = sp.put({ userId: 1, sessionHash: S, cases: 1, built: serverLlm.buildPayload({ feature: 'case-ask', mode: 'v2', caseRecord: record }) });
  const a = await B.release(args(s, id));
  const c = server.release({ previews: sp, tickets: server.createTicketStore(), audit: { record() {} }, req: {}, owner: { userId: 1, sessionHash: S }, disclaimerVersion: 'D1', previewId: sid, feature: 'case-ask', instructions: 'Answer.', question: 'What?', model: 'vendor/model-x' });
  assert.deepStrictEqual(a.messages, c.messages); assert.deepStrictEqual(a.preview, c.preview); assert.strictEqual(a.maxTokens, c.maxTokens);
});

test('a failed audit call releases nothing: no messages, no ticket, the preview is used up', async () => {
  const s = setup(), id = s.previews.put({ ...owner, cases: 1, built: built() });
  let n = 0; const tickets = { put() { n++; return 'x'; }, get() { return null; }, delete() {} };
  for (const audit of [async () => { throw new Error('down'); }, () => { throw new Error('down'); }]) {
    const id2 = s.previews.put({ ...owner, cases: 1, built: built() });
    const e = await B.release(args(s, id2, { audit, tickets })).catch(x => x);
    assert.strictEqual(e.code, 'LLM_AUDIT_FAILED'); assert.ok(e instanceof require('../llm-payload-browser').LlmError); assert.ok(!/down/.test(e.message));
    assert.strictEqual((await B.release(args(s, id2)).catch(x => x)).code, 'PREVIEW_NOT_FOUND');
  }
  assert.strictEqual(n, 0);
  assert.strictEqual((await B.release(args(s, id, { audit: undefined })).catch(x => x)).code, 'LLM_BAD_SEND', 'no audit function: nothing is released');
});

test('wrong feature, missing and expired previews are refused with 409', async () => {
  const s = setup(), id = s.previews.put({ ...owner, cases: 1, built: built() });
  let e = await B.release(args(s, id, { feature: 'case-summary' })).catch(x => x); assert.strictEqual(e.code, 'PREVIEW_WRONG_FEATURE'); assert.strictEqual(e.status, 409);
  e = await B.release(args(s, 'nope')).catch(x => x); assert.strictEqual(e.code, 'PREVIEW_NOT_FOUND'); assert.strictEqual(s.calls.length, 0);
  let t = 1000; const previews = B.createPreviewStore({ ttlMs: 100, now: () => t }), id2 = previews.put({ ...owner, cases: 1, built: built() }); t += 100;
  e = await B.release({ ...args(s, id2), previews }).catch(x => x); assert.strictEqual(e.code, 'PREVIEW_EXPIRED');
});

test('a model name is only a label; anything odd becomes the fixed text', async () => {
  assert.strictEqual(B.modelLabel('vendor/model-x'), 'vendor/model-x'); assert.strictEqual(B.modelLabel('bad name; drop'), 'chosen in the browser'); assert.strictEqual(B.modelLabel(5), 'chosen in the browser');
  const s = setup(), id = s.previews.put({ ...owner, cases: 1, built: built() }); const out = await B.release(args(s, id, { model: '<b>x</b>' }));
  assert.strictEqual(out.egress.model, 'chosen in the browser');
});

test('ticket store: only the owner, expires, oldest dropped when full, delete works', () => {
  let t = 1000; const st = B.createTicketStore({ ttlMs: 100, max: 2, now: () => t });
  const a = st.put({ ...owner, json: 'a' }), b = st.put({ ...owner, json: 'b' }), c = st.put({ ...owner, json: 'c' });
  assert.strictEqual(st.get(a, owner), null, 'oldest dropped'); assert.strictEqual(st.get(b, owner).json, 'b');
  assert.strictEqual(st.get(b, { userId: null, sessionHash: 'b'.repeat(64) }), null); assert.strictEqual(st.get(b, { userId: 2, sessionHash: S }), null);
  assert.ok(/^[0-9a-f]{32}$/.test(c)); assert.strictEqual(st.get(5, owner), null);
  st.delete(b); assert.strictEqual(st.get(b, owner), null);
  t += 100; assert.strictEqual(st.get(c, owner), null, 'expired');
});

test('static: no disk, no logging, no storage in the browser module', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'llm-prepare-browser.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /require\('(fs|node:fs|child_process|http|https|net)'\)|console\.(log|error|warn)\(|process\.env|localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(|innerHTML/);
});
