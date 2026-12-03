'use strict';
// Checks for rows E4a2a, E4a2b and E4a3: the list, suggest and run routes, on a bare express app with a stub engine, and mounted in the real server.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const path = require('path');
const { register } = require('../template-routes');
const { EngineError } = require('../case-analytics');

const sec = (id, cols, rows) => ({ sections: [{ id, cols, rows }] });
const stub = (calls = []) => ({ run: async r => {
  calls.push(r);
  if (r.analyticId === 'problem-list') return sec(r.mode === 'v4' ? 'chronology' : 'problems', ['Case', 'Name (demo dictionary)'], [['p1', 'Diabetes mellitus type 2']]);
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

test('real server: both routes are mounted, run on the real catalog and are audited without patient ids', async t => {
  const S = require('../server'), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const client = { async query(sql, params) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: params[0].map(patient_id => ({ patient_id })) };
    return { rows: [] };
  }, release() {} };
  const pool = { query: async () => ({ rows: [] }), connect: async () => client };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise(r => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}/api/templates`;
  assert.strictEqual((await (await fetch(base)).json()).templates.length, 7);
  const res = await fetch(base + '/suggest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cases: ['batch:demo/secretpatient'] }) });
  const json = await res.json();
  assert.strictEqual(res.status, 200, JSON.stringify(json));
  assert.deepStrictEqual(json.cases[0].suggestions.map(x => x.key), ['data-quality', 'generic']);
  await new Promise(r => setTimeout(r, 100));
  assert.deepStrictEqual(audit.map(a => a.action).sort(), ['case.template_suggest', 'data.view']);
  assert.doesNotMatch(JSON.stringify(audit), /secretpatient/);
});

// ---- E4a3: the run route ----
const runDb = (rows) => ({ query: async sql => (/information_schema/.test(sql) ? { rows: [{ suffix: 'demo' }] } : { rows }) });
const rich = id => ({ patient_id: id, texted: 1, coded: 1, coded_dated: 1 });
function runEngine(calls = [], fail = {}) {
  const known = require('../templates').knownAnalytics();
  return { list: () => [...known].map(([id, modes]) => ({ id, title: id, modes })),
    run: async r => { calls.push(r); if (fail[r.analyticId]) throw fail[r.analyticId]; return { sections: [{ id: 's', title: r.analyticId, kind: 'text', text: 'ok' }], notes: [], evidence: [] }; } };
}
async function setupRun(t, { rows = [rich('p1')], calls = [], fail } = {}) {
  const s = await setup(t, { engine: runEngine(calls, fail) });
  s.app.locals.readonly = { pool: runDb(rows) };
  s.run = o => s.call('POST', '/api/templates/run', { id: 'generic', cases: ['batch:demo/p1'], ...o });
  return s;
}

test('run: steps run in the chosen mode with the context, and the result carries the starter banner', async t => {
  const calls = [], s = await setupRun(t, { calls });
  const r = await s.run({ mode: 'v4', context: { asOf: '2026-01-31', window: { sinceDate: '2025-01-01' }, mode: 'v2' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.result.mode, 'v4'); assert.strictEqual(r.json.result.egress.sent, false);
  assert.ok(r.json.result.notes.some(n => /not clinician reviewed/.test(n)));
  assert.ok(calls.every(c => c.mode === 'v4' && c.asOf === '2026-01-31' && c.scope === 'batch:demo' && c.requireCases === true));
  assert.deepStrictEqual(calls.find(c => c.analyticId === 'what-changed').params, { since: '2025-01-01' });
  assert.strictEqual((await s.run({})).json.result.mode, 'v2', 'V2 is the default');
});

test('run: a step that cannot run or fails is listed, without the cause of a server failure', async t => {
  const s = await setupRun(t, { rows: [{ patient_id: 'p1', coded: 1 }], fail: { 'allergy-profile': new Error('secret hunter2') } });
  const r = await s.run({});
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  const off = r.json.result.sections.find(x => x.id === 'steps-not-run').rows.map(x => `${x[1]} ${x[3]}`);
  assert.ok(off.includes('allergy-profile failed') && off.includes('what-changed skipped'));
  assert.doesNotMatch(JSON.stringify(r.json), /hunter2/);
  const v4 = await s.run({ mode: 'v4' });
  assert.ok(v4.json.result.sections.find(x => x.id === 'steps-not-run').rows.length > 0, 'codes without dates cannot run in V4');
});

test('run: bad input, unknown template, unknown scope and missing case are refused before any step runs', async t => {
  const calls = [], s = await setupRun(t, { calls });
  for (const [o, status, code] of [[{ id: '' }, 400, 'BAD_REQUEST'], [{ cases: 'x' }, 400, 'BAD_REQUEST'], [{ context: 5 }, 400, 'BAD_REQUEST'], [{ mode: 'v9' }, 400, 'BAD_MODE'], [{ mode: 'v5' }, 400, 'BAD_MODE'],
    [{ id: 'nope' }, 404, 'UNKNOWN_TEMPLATE'], [{ cases: ['batch:zzz/p1'] }, 404, 'SCOPE_NOT_FOUND'], [{ cases: ['batch:demo/p1', 'batch:demo/ghost'] }, 404, 'CASES_NOT_FOUND']]) {
    const r = await s.run(o);
    assert.deepStrictEqual([r.status, r.json.code], [status, code], JSON.stringify(o));
  }
  assert.strictEqual(calls.length, 0);
});
