'use strict';
// TASKS.md E2 to E4: AI insights on the Output tab. The INSIGHTS-UI page script runs against a small fake DOM and a fake AI model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const P = require('../insight-prompt');
const AIAudit = require('../ai-audit-browser');
const { sha256 } = require('../llm-payload-browser');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(x => x.includes('INSIGHTS-UI'));
const RESULT = () => ({ provider: 'case-analytics', runId: 'r1', mode: 'v4', scope: { cases: ['batch:b/p1'], asOf: null },
  sections: [{ id: 't1', title: 'Problems', kind: 'table', cols: ['patient_id', 'Condition'], rows: [['batch:b/p1', 'Diabetes']] }, { id: 'g1', title: 'Graph', kind: 'graph' }, { id: 'x1', title: 'Note', kind: 'text', text: 'hello' }] });

function boot({ status = { consented: true }, configured = true, answer = '- Finding one.\n- Finding two.', fail = null } = {}) {
  const mk = () => ({ children: [], style: {}, attrs: {}, listeners: {}, textContent: '', className: '', disabled: false, parentNode: null,
    appendChild(c) { c.parentNode = this; this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { this.listeners[t] = f; }, click() { return this.listeners.click && this.listeners.click(); } });
  const els = { outInsTop: mk(), outInsAll: mk() }, docL = {}, sent = [];
  const doc = { createElement: mk, getElementById: id => els[id] || null, addEventListener: (t, f) => { docL[t] = f; } };
  const S = { result: RESULT() }, boxes = S.result.sections.map(s => ({ id: s.id, kind: s.kind, title: s.title, box: mk() }));
  const sb = { document: doc, S, $: id => els[id] || null, window: { outputSections: () => boxes }, navigator: { clipboard: { writeText: async t => { sb.copied = t; } } },
    api: async p => { sb.calls.push(p); return {}; }, calls: [], aiConsent: { status: () => ({ disclaimerVersion: 'DISC-1', ...status }) },
    LLMBrowser: { isConfigured: () => configured, settings: () => ({ model: 'm/x' }), chat: async (messages, o) => { sent.push({ messages, o }); if (fail) throw new Error(fail); return { text: answer, model: 'm/x' }; } },
    InsightPrompt: P, CustomEvent: class {} };
  sb.posted = []; sb.auditDown = false;
  sb.aiAudit = AIAudit.create({ sha256, post: async (p, b) => { if (sb.auditDown) throw new Error('503'); sb.posted.push(b); } });
  vm.createContext(sb); vm.runInContext(script, sb); docL.DOMContentLoaded();
  const all = e => [e, ...e.children.flatMap(all)], text = e => all(e).map(x => x.textContent).join('\n'), buttons = (e, t) => all(e).filter(x => x.textContent === t);
  const tick = () => new Promise(r => setImmediate(r));
  const draw = async () => { for (const b of boxes) b.box.children.length = 0; docL['output-drawn'](); await tick(); };   // showOutput builds fresh section boxes each time
  return { sb, S, els, boxes, sent, all, text, buttons, tick, draw };
}
const host = (t, i) => t.boxes[i].box.children[1];

test('static: buttons and the result area exist; every kind with values gets a button, graph does not', async () => {
  assert.match(index, /id="outInsAll"/); assert.match(index, /id="outInsTop"/); assert.match(index, /<script id="insight-prompt" src="\/insight-prompt\.js">/);
  const t = boot(); await t.draw();
  assert.strictEqual(t.els.outInsAll.disabled, false);
  assert.deepStrictEqual(t.boxes.map(b => b.box.children.length), [2, 0, 2]);
});

test('section flow: preview shows exact text without the id column, nothing is sent until Send, result is labelled and kept', async () => {
  const t = boot(); await t.draw();
  await t.buttons(t.boxes[0].box, 'AI insights')[0].click(); await t.tick();
  assert.deepStrictEqual(t.sent, []); assert.deepStrictEqual(t.sb.calls, []);   // S34.25a2: the consent is read in the page, no server call
  const prev = t.text(host(t, 0)); assert.match(prev, /Diabetes/); assert.doesNotMatch(prev, /p1|patient_id,/); assert.match(prev, /not record the text/);
  await t.buttons(host(t, 0), 'Send to my AI model')[0].click(); await t.tick();
  assert.strictEqual(t.sent.length, 1); assert.strictEqual(t.sent[0].o.maxTokens, P.MAX_TOKENS);
  const shown = t.text(host(t, 0)); assert.match(shown, /Not medical advice/); assert.match(shown, /Finding one/); assert.match(shown, /model m\/x/);
  assert.strictEqual(t.sb.window.outputInsights().sections.t1.text.startsWith('- Finding one'), true);
  await t.buttons(host(t, 0), 'Copy')[0].click(); await t.tick(); assert.match(t.sb.copied, /Finding two/); assert.match(t.sb.copied, /Not medical advice/);
  await t.buttons(host(t, 0), 'Retry')[0].click(); await t.tick(); assert.strictEqual(t.sent.length, 1); assert.ok(t.buttons(host(t, 0), 'Send to my AI model').length);
  await t.buttons(host(t, 0), 'Send to my AI model')[0].click(); await t.tick(); await t.buttons(host(t, 0), 'Remove')[0].click();
  assert.strictEqual(t.sb.window.outputInsights(), null); assert.strictEqual(host(t, 0).children.length, 0);
});

test('S34.25a3: one audit row is written before the send; a failed audit sends nothing', async () => {
  const t = boot(); await t.draw(); await t.buttons(t.boxes[0].box, 'AI insights')[0].click(); await t.tick();
  t.sb.auditDown = true; const send = t.buttons(host(t, 0), 'Send to my AI model')[0]; await send.click(); await t.tick();
  assert.deepStrictEqual(t.sent, []); assert.match(t.text(host(t, 0)), /nothing was sent/); assert.strictEqual(send.disabled, false);
  t.sb.auditDown = false; await send.click(); await t.tick();
  assert.strictEqual(t.sent.length, 1); assert.deepStrictEqual(t.sb.posted.map(b => [b.feature, b.mode, b.cases]), [['insights', 'v4', 1]]);
});

test('overall flow uses earlier section notes and shows at the top; Remove clears it', async () => {
  const t = boot(); await t.draw();
  await t.buttons(t.boxes[0].box, 'AI insights')[0].click(); await t.tick(); await t.buttons(host(t, 0), 'Send to my AI model')[0].click(); await t.tick();
  await t.els.outInsAll.click(); await t.tick();
  assert.match(t.text(t.els.outInsTop), /earlierAiNote/);
  await t.buttons(t.els.outInsTop, 'Send to my AI model')[0].click(); await t.tick();
  assert.match(t.text(t.els.outInsTop), /Overall insights/); assert.ok(t.sb.window.outputInsights().overall);
  await t.buttons(t.els.outInsTop, 'Remove')[0].click(); assert.strictEqual(t.sb.window.outputInsights().overall, null);
});

test('refusals: no model set up, disclaimer not accepted; a model error is shown and can be retried', async () => {
  for (const [opts, re] of [[{ configured: false }, /Set up your AI model/], [{ status: { consented: false } }, /Accept the AI data disclaimer/]]) {
    const t = boot(opts); await t.draw(); await t.buttons(t.boxes[0].box, 'AI insights')[0].click(); await t.tick();
    assert.match(t.text(host(t, 0)), re); assert.deepStrictEqual(t.sent, []);
  }
  const t = boot({ fail: 'The AI model did not answer.' }); await t.draw(); await t.buttons(t.boxes[0].box, 'AI insights')[0].click(); await t.tick();
  const send = t.buttons(host(t, 0), 'Send to my AI model')[0]; await send.click(); await t.tick();
  assert.match(t.text(host(t, 0)), /did not answer/); assert.strictEqual(send.disabled, false);
});

test('insights belong to one run: a new result clears them; a loaded file restores them, and bad shapes are ignored', async () => {
  const t = boot(); await t.draw();
  t.sb.window.restoreInsights({ sections: { t1: { text: 'Kept note', model: 'm/x', at: 'now' }, bad: { text: 5 } }, overall: { text: '' } }, 'r1'); await t.draw();
  assert.match(t.text(host(t, 0)), /Kept note/); assert.deepStrictEqual(Object.keys(t.sb.window.outputInsights().sections), ['t1']); assert.strictEqual(t.sb.window.outputInsights().overall, null);
  t.S.result = Object.assign(RESULT(), { runId: 'r2' }); await t.draw();
  assert.strictEqual(t.sb.window.outputInsights(), null); assert.doesNotMatch(t.text(host(t, 0)), /Kept note/);
});

test('download adds the notes, load takes them out of the Result again', () => {
  assert.match(index, /Object\.assign\(\{\}, r, \{ insights \}\)/); assert.match(index, /const \{ insights, (?:outputVersion, )?\.\.\.plain \} = r;/);
  assert.doesNotMatch(script, /innerHTML|localStorage|sessionStorage|eval\(/);
});
