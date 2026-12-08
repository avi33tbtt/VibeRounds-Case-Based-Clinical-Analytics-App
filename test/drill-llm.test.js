'use strict';
// Checks for rows D10a to D10c: AI statements link only to records that were in the sent preview. No model, no network, no database: the test plays the browser (TASKS.md A7b).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { release, createTicketStore } = require('../llm-prepare');
const { createPreviewStore } = require('../llm-preview');
const { buildPayload } = require('../llm');
const { verifyFindings } = require('../llm-evidence');
const { sessionHash } = require('../llm-routes');
const explorer = require('../explorer');

const REQ = { headers: { cookie: 'vr_session=tok' }, user: { id: 3 } };
const detail = () => explorer.shapeDetail({ conditions: [{ rid: 'c1', rtype: 'Condition', code: 'B', display: 'B', date: '2019-01-01' }, { rid: 'c2', code: 'A', display: 'A', date: '2020-01-01' }], labs: [], medications: [], procedures: [], encounters: [], allergies: [], immunizations: [] },
  { scope: 'batch:d', id: 'p1', batch: 'd', gender: 'male', age: 50 });

test('D10b the Explorer record keeps ids server side only', () => {
  const d = detail(); assert.ok(!JSON.stringify(d).includes('c1') && !JSON.stringify(d).includes('rid'));
  assert.deepStrictEqual(d.refs.conditions, [[{ resource: 'Condition', id: 'c1' }], [{ resource: 'Condition', id: 'c2' }]]);
});

test('D10a to D10b with a browser stand-in: preview -> release -> reply check -> findings link only to sent rows; the released JSON has no ids', () => {
  const reply = JSON.stringify({ findings: [{ text: 'Has A', evidence: [{ resource: 'conditions', id: 1 }] }, { text: 'Invented', evidence: [{ resource: 'conditions', id: 7 }] }, { text: 'No cite' }] });
  const previews = createPreviewStore(), tickets = createTicketStore(), audit = { record() {} }, owner = { userId: 3, sessionHash: sessionHash(REQ) };
  const built = buildPayload({ feature: 'case-ask', mode: 'v2', caseRecord: detail() });
  const id = previews.put({ userId: 3, sessionHash: sessionHash(REQ), cases: 1, built });
  const out = release({ previews, tickets, audit, req: REQ, owner, disclaimerVersion: 'D1', previewId: id, feature: 'case-ask', instructions: 'Answer.', question: 'What?', model: 'vendor/model-x' });
  assert.ok(!/c1|c2|Condition|"id"/.test(out.messages[1].content), 'no id was released');
  const t = tickets.get(out.ticket, owner);
  assert.deepStrictEqual(t.refs.records.conditions.map(x => x[0].id), ['c2', 'c1'], 'V2 sort A, B: the references moved with the rows');
  const r = verifyFindings(reply, t.json, t.refs);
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
  const plain = x => JSON.parse(JSON.stringify(x));   // values built inside the vm context have another Object prototype
  assert.deepStrictEqual(plain(fired[0].detail.refs), [{ resource: 'Condition', id: 'c2' }]); assert.strictEqual(fired[0].detail.label.length, 60); assert.deepStrictEqual(plain(fired[0].detail.result), { mode: 'v2', scope: { cases: ['p1'], asOf: null } });
  const why = (f, sc) => run(f, sc).map(c => c.textContent).join('');
  assert.match(why({ text: 't', verified: false, evidence: [] }), /Not supported by a source record: it cites nothing/);
  assert.match(why({ text: 't', verified: false, evidence: [ev(false)] }), /not in what was sent/);
  assert.match(why({ text: 't', verified: true, evidence: [ev(true)] }), /no record links/);
  assert.match(why(linked, { mode: 'v3', cases: ['p1'] }), /not offered for this mode/);
});
