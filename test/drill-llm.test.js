'use strict';
// Checks for rows D10a to D10c: AI statements link only to records that were in the sent preview. Stub model only; no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sendPreview } = require('../llm-send');
const { createPreviewStore } = require('../llm-preview');
const { buildPayload, createClient } = require('../llm');
const { verifyFindings } = require('../llm-evidence');
const { sessionHash } = require('../llm-routes');
const { createStub, guardRealLlm } = require('../llm-stub');
const explorer = require('../explorer');

const REQ = { headers: { cookie: 'vr_session=tok' }, user: { id: 3 } }, CFG = { apiKey: 'sk-secret-123456789', model: 'vendor/model-x' }, ENV = { LLM_CASE_DATA_ENABLED: 'true' };
const detail = () => explorer.shapeDetail({ conditions: [{ rid: 'c1', rtype: 'Condition', code: 'B', display: 'B', date: '2019-01-01' }, { rid: 'c2', code: 'A', display: 'A', date: '2020-01-01' }], labs: [], medications: [], procedures: [], encounters: [], allergies: [], immunizations: [] },
  { scope: 'batch:d', id: 'p1', batch: 'd', gender: 'male', age: 50 });

test('D10b the Explorer record keeps ids server side only', () => {
  const d = detail(); assert.ok(!JSON.stringify(d).includes('c1') && !JSON.stringify(d).includes('rid'));
  assert.deepStrictEqual(d.refs.conditions, [[{ resource: 'Condition', id: 'c1' }], [{ resource: 'Condition', id: 'c2' }]]);
});

test('D10a to D10b with the stub model: preview -> send -> findings link only to sent rows; the sent JSON has no ids', async t => {
  const restore = guardRealLlm(); t.after(restore);
  const reply = JSON.stringify({ findings: [{ text: 'Has A', evidence: [{ resource: 'conditions', id: 1 }] }, { text: 'Invented', evidence: [{ resource: 'conditions', id: 7 }] }, { text: 'No cite' }] });
  const stub = await createStub({ replies: () => reply }); t.after(() => stub.close());
  const store = createPreviewStore(), client = createClient({ fetchImpl: stub.fetch }), audit = { record() {} };
  const built = buildPayload({ feature: 'case-ask', mode: 'v2', caseRecord: detail() });
  const id = store.put({ userId: 3, sessionHash: sessionHash(REQ), cases: 1, built });
  const sent = await sendPreview({ client, cfg: CFG, store, audit, req: REQ, previewId: id, instructions: 'Answer.', question: 'What?', env: ENV });
  assert.ok(!/c1|c2|Condition|"id"/.test(stub.calls[0].messages[1].content), 'no id left the server');
  assert.deepStrictEqual(sent.refs.records.conditions.map(x => x[0].id), ['c2', 'c1'], 'V2 sort A, B: the references moved with the rows');
  const r = verifyFindings(sent.text, sent.sentJson, sent.refs);
  assert.deepStrictEqual(r.findings.map(f => f.linked === true), [true, false, false]);
  assert.deepStrictEqual(r.findings[0].evidence[0].ref, [{ resource: 'Condition', id: 'c2' }]); assert.ok(!('ref' in r.findings[1].evidence[0]));
});

test('D10c the page shows Source records for a linked finding and the reason otherwise; never builds a link from a position', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8'), start = index.indexOf('window.findingSource = function'), code = index.slice(start, index.indexOf('  // H2b3c:', start));
  assert.ok(start > 0);
  const mk = () => ({ children: [], listeners: {}, attrs: {}, appendChild(c) { this.children.push(c); }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { this.listeners[t] = f; } }), fired = [];
  const sb = { window: {}, document: { createElement: mk, dispatchEvent: e => fired.push(e) }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o.detail; } } };
  vm.createContext(sb); vm.runInContext(code, sb);
  const scope = { mode: 'v2', cases: ['p1'] }, run = (f, sc = scope) => { const li = mk(); sb.window.findingSource(li, f, sc); return li.children; };
  const ev = (found, ref) => ({ resource: 'conditions', id: '1', found, ...(ref ? { ref } : {}) }), linked = { text: 'x'.repeat(80), verified: true, linked: true, evidence: [ev(true, [{ resource: 'Condition', id: 'c2' }])] };
  const [b] = run(linked); assert.strictEqual(b.textContent, 'Source records'); b.listeners.click();
  assert.deepStrictEqual(fired[0].detail.refs, [{ resource: 'Condition', id: 'c2' }]); assert.strictEqual(fired[0].detail.label.length, 60); assert.deepStrictEqual(fired[0].detail.result, { mode: 'v2', scope: { cases: ['p1'], asOf: null } });
  const why = (f, sc) => run(f, sc).map(c => c.textContent).join('');
  assert.match(why({ text: 't', verified: false, evidence: [] }), /Not supported by a source record: it cites nothing/);
  assert.match(why({ text: 't', verified: false, evidence: [ev(false)] }), /not in what was sent/);
  assert.match(why({ text: 't', verified: true, evidence: [ev(true)] }), /no record links/);
  assert.match(why(linked, { mode: 'v3', cases: ['p1'] }), /not offered for this mode/);
});
