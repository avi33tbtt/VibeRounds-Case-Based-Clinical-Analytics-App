'use strict';
// Checks for row E5b1a: POST /api/report on a bare express app (not mounted in the server yet; that is row E5b1b).
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { register, PROTOTYPE } = require('../report');

const RESULT = { provider: 'templates', runId: 'r1', mode: 'v2', scope: { cases: ['batch:demo/p1'], asOf: null }, notes: ['n'], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
  sections: [{ id: 'summary', title: 'T', kind: 'text', text: 'Hello <b>' }, { id: 's1-a', title: 'A', kind: 'table', cols: ['X'], rows: [['1']] }] };

async function setup(t) {
  const app = express(); app.use(express.json({ limit: '20mb' })); register(app);
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  return body => fetch(`http://127.0.0.1:${srv.address().port}/api/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('default format returns the report object', async t => {
  const post = await setup(t), r = await post({ result: RESULT, template: { title: 'My review', status: 'starter' } }), j = await r.json();
  assert.strictEqual(r.status, 200); assert.strictEqual(j.success, true);
  assert.strictEqual(j.report.title, 'My review'); assert.strictEqual(j.report.status, 'starter'); assert.deepStrictEqual(j.report.sections.map(s => s.id), ['s1-a']); assert.strictEqual(j.report.prototypeNote, PROTOTYPE);
});

test('html format is an escaped HTML download; json format is a JSON download', async t => {
  const post = await setup(t), h = await post({ result: RESULT, format: 'html' }), html = await h.text();
  assert.strictEqual(h.status, 200); assert.match(h.headers.get('content-type'), /^text\/html/); assert.match(h.headers.get('content-disposition'), /attachment; filename="case-report\.html"/);
  assert.ok(html.includes('Hello &lt;b&gt;') && !html.includes('<b>'));
  const j = await post({ result: RESULT, format: 'json' });
  assert.match(j.headers.get('content-type'), /^application\/json/); assert.match(j.headers.get('content-disposition'), /case-report\.json/); assert.strictEqual(JSON.parse(await j.text()).cases[0], 'batch:demo/p1');
});

test('bad bodies are 400 with a code: no result, unknown format, invalid Result, bad template', async t => {
  const post = await setup(t);
  for (const body of [{}, { result: 'x' }, { result: RESULT, format: 'pdf' }, { result: { ...RESULT, mode: 'v9' } }, { result: RESULT, template: { status: 'admin' } }, { result: RESULT, template: { title: 'x'.repeat(201) } }, { result: RESULT, template: [] }]) {
    const r = await post(body), j = await r.json();
    assert.strictEqual(r.status, 400, JSON.stringify(body).slice(0, 80)); assert.strictEqual(j.code, 'BAD_REQUEST'); assert.strictEqual(j.success, false);
  }
});

test('a Result over 5 MB is refused', async t => {
  const post = await setup(t), big = { ...RESULT, notes: ['x'.repeat(5 * 1024 * 1024 + 10)] };
  const r = await post({ result: big }); assert.strictEqual(r.status, 400); assert.match((await r.json()).error, /5 MB/);
});

test('the posted Result is not changed and nothing is kept between calls', async t => {
  const post = await setup(t), a = await (await post({ result: RESULT })).json(), b = await (await post({ result: { ...RESULT, mode: 'v4' } })).json();
  assert.strictEqual(a.report.mode, 'v2'); assert.strictEqual(b.report.mode, 'v4');
});

// ---- E5b1b: mounted in the real server, audited without the Result ----
test('real server: POST /api/report is mounted and audited as case.report_build without the Result text', async t => {
  const S = require('../server'), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const pool = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('no db'); } };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const secret = { ...RESULT, notes: ['secretnote-xyz'] };
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ result: secret }) });
  assert.strictEqual(res.status, 200); assert.strictEqual((await res.json()).report.notes[0], 'secretnote-xyz');
  await new Promise(r => setTimeout(r, 100));
  assert.deepStrictEqual(audit.map(a => a.action), ['case.report_build']);
  assert.doesNotMatch(JSON.stringify(audit), /secretnote-xyz|batch:demo\/p1/);
});

// ---- H3b: POST /api/report/case-set ----
const { splitByCase } = require('../case-multi');
const SET = () => splitByCase({ mode: 'v2', notes: ['p1: n1', 'shared'], sections: [{ id: 'p', title: 'P', kind: 'table', cols: ['Case', 'Code'], rows: [['p1', 'a'], ['p2', '<b>b</b>']] }] }, ['batch:demo/p1', 'batch:demo/p2'], [{ key: 'batch:demo/p1', found: true, v2: true }]);
const CMP = { mode: 'v2', a: 'CASE-1', b: 'CASE-2', notes: [], differences: [], tables: [{ id: 'p', title: 'P', cols: ['Code'], onlyA: [['a']], onlyB: [['b']], changed: [], same: 0 }] };
async function setupSet(t) {
  const app = express(); app.use(express.json({ limit: '20mb' })); register(app);
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  return body => fetch(`http://127.0.0.1:${srv.address().port}/api/report/case-set`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

test('case-set: report object with and without a comparison; null compare is the same as none', async t => {
  const post = await setupSet(t);
  const a = await (await post({ multi: SET() })).json(); assert.strictEqual(a.success, true); assert.strictEqual(a.report.kind, 'case-set'); assert.strictEqual(a.report.cases.length, 2); assert.strictEqual(a.report.comparison.given, false);
  const b = await (await post({ multi: SET(), compare: CMP })).json(); assert.strictEqual(b.report.comparison.given, true);
  const c = await (await post({ multi: SET(), compare: null })).json(); assert.strictEqual(c.report.comparison.given, false);
});

test('case-set: html and json are downloads, html escaped', async t => {
  const post = await setupSet(t);
  const h = await post({ multi: SET(), compare: CMP, format: 'html' }); assert.match(h.headers.get('content-type'), /text\/html/); assert.match(h.headers.get('content-disposition'), /case-set-report\.html/);
  const text = await h.text(); assert.ok(text.includes('&lt;b&gt;b&lt;/b&gt;') && !text.includes('<b>b</b>'));
  const j = await post({ multi: SET(), format: 'json' }); assert.match(j.headers.get('content-disposition'), /case-set-report\.json/); assert.strictEqual(JSON.parse(await j.text()).kind, 'case-set');
});

test('case-set: bad bodies are 400 BAD_REQUEST and never a half report', async t => {
  const post = await setupSet(t);
  for (const body of [{}, { multi: 'x' }, { multi: [] }, { multi: SET(), format: 'pdf' }, { multi: SET(), compare: 'x' }, { multi: SET(), compare: { ...CMP, mode: 'v4' } }, { multi: SET(), compare: { ...CMP, a: 'CASE-9' } }, { multi: { mode: 'v2', cases: [] } }]) {
    const res = await post(body), j = await res.json(); assert.strictEqual(res.status, 400, JSON.stringify(body).slice(0, 60)); assert.strictEqual(j.code, 'BAD_REQUEST'); assert.strictEqual(j.report, undefined);
  }
});

test('case-set: bodies over 5 MB are refused; the input is not kept between calls', async t => {
  const post = await setupSet(t), big = SET(); big.shared.notes = ['x'.repeat(5 * 1024 * 1024 + 10)];
  assert.strictEqual((await post({ multi: big })).status, 400);
  const a = await (await post({ multi: SET() })).json(), m = SET(); m.mode = 'v4';
  const b = await (await post({ multi: m })).json(); assert.deepStrictEqual([a.report.mode, b.report.mode], ['v2', 'v4']);
});

test('real server: POST /api/report/case-set is mounted and audited as case.report_build without the case set', async t => {
  const S = require('../server'), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const pool = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('no db'); } };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const m = SET(); m.shared.notes = ['secretnote-xyz'];
  const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/report/case-set`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ multi: m }) });
  assert.strictEqual(res.status, 200); assert.strictEqual((await res.json()).report.shared.notes[0], 'secretnote-xyz');
  await new Promise(r => setTimeout(r, 100));
  assert.deepStrictEqual(audit.map(a => a.action), ['case.report_build']);
  assert.doesNotMatch(JSON.stringify(audit), /secretnote-xyz|batch:demo\/p1/);
});
