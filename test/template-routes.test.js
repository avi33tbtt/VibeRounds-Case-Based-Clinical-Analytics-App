'use strict';
// Checks for row E4a2a: the list and suggest routes of template-routes.js, on a bare express app with a stub engine.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const path = require('path');
const { register } = require('../template-routes');
const { EngineError } = require('../case-analytics');

const sec = (id, cols, rows) => ({ sections: [{ id, cols, rows }] });
const stub = (calls = []) => ({ run: async r => {
  calls.push(r);
  if (r.analyticId === 'problem-list') return sec('problems', ['Case', 'Name (demo dictionary)'], [['p1', 'Diabetes mellitus type 2']]);
  if (r.analyticId === 'comorbidity-burden') return sec('conditions', ['Case', 'Condition (demo dictionary)'], []);
  return sec('domains', ['Case', 'Record type', 'Records', 'Dated', 'After as-of date'], [['p1', 'Problems', 1, 1, 0]]);
} });

async function setup(t, opts) {
  const app = express(), log = [];
  app.use(express.json()); app.locals.logger = { error: (...a) => log.push(a.join(' ')) };
  register(app, opts);
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const call = async (method, url, body) => { const res = await fetch(`http://127.0.0.1:${srv.address().port}${url}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  return { app, log, call, suggest: body => call('POST', '/api/templates/suggest', body) };
}

test('list returns the seven starter templates and no errors', async t => {
  const s = await setup(t, { engine: stub() }), r = await s.call('GET', '/api/templates');
  assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.json.errors, []);
  assert.strictEqual(r.json.templates.length, 7); assert.ok(r.json.templates.every(x => x.status === 'starter'));
});

test('suggest answers per case, passes scope and as-of date to the engine, and uses the app engine when none is given', async t => {
  const calls = [], s = await setup(t, {}); s.app.locals.caseAnalytics = stub(calls);
  const r = await s.suggest({ cases: ['batch:demo/p1', 'batch:demo/p2'], context: { asOf: '2026-01-31' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.asOf, '2026-01-31');
  assert.ok(calls.length === 3 && calls.every(c => c.scope === 'batch:demo' && c.asOf === '2026-01-31' && c.requireCases === true));
  const [a, b] = r.json.cases;
  assert.deepStrictEqual(a.suggestions.map(x => x.key), ['diabetes', 'data-quality', 'generic']);
  assert.deepStrictEqual(b.suggestions.map(x => x.key), ['data-quality', 'generic']);
  assert.strictEqual(a.data.problems, 1); assert.ok(b.notSuggested.some(x => x.key === 'diabetes'));
});

test('bad requests get 400 and nothing runs', async t => {
  const calls = [], s = await setup(t, { engine: stub(calls) });
  for (const body of [[1], {}, { cases: 'x' }, { cases: [] }, { cases: ['junk'] }, { cases: ['batch:a/p1', 'batch:b/p1'] }, { cases: ['batch:demo/p1'], context: { asOf: '2026-02-30' } }, { cases: ['batch:demo/p1'], context: 5 }]) {
    const r = await s.suggest(body);
    assert.deepStrictEqual([r.status, r.json.code], [400, 'BAD_REQUEST'], JSON.stringify(body));
  }
  assert.strictEqual(calls.length, 0);
});

test('an engine error keeps its status; any other failure is a plain 500 without the cause', async t => {
  let err = new EngineError(404, 'CASES_NOT_FOUND', '1 case(s) not found.');
  const s = await setup(t, { engine: { run: async () => { throw err; } } }), body = { cases: ['batch:demo/p1'] };
  const a = await s.suggest(body); assert.deepStrictEqual([a.status, a.json.code], [404, 'CASES_NOT_FOUND']);
  err = new Error('secret: password=hunter2');
  const b = await s.suggest(body); assert.deepStrictEqual([b.status, b.json.code], [500, 'INTERNAL']);
  assert.doesNotMatch(JSON.stringify(b.json), /hunter2/);
});

test('an unreadable template folder gives a plain 500', async t => {
  const s = await setup(t, { engine: stub(), dir: path.join(__dirname, 'no-such-folder') });
  const r = await s.call('GET', '/api/templates');
  assert.strictEqual(r.status, 500); assert.doesNotMatch(JSON.stringify(r.json), /no-such-folder/);
});
