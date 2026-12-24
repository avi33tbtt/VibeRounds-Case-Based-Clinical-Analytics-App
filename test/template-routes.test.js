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

test('list returns the ten starter templates and no errors', async t => {
  const s = await setup(t, { engine: stub() }), r = await s.call('GET', '/api/templates');
  assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.json.errors, []);
  assert.strictEqual(r.json.templates.length, 10); assert.ok(r.json.templates.every(x => x.status === 'starter'));
});

test('suggest answers per case, passes scope and as-of date to the engine, and uses the app engine when none is given', async t => {
  const calls = [], s = await setup(t, {}); s.app.locals.caseAnalytics = stub(calls);
  const r = await s.suggest({ cases: ['batch:demo/p1', 'batch:demo/p2'], context: { asOf: '2026-01-31' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.asOf, '2026-01-31');
  assert.ok(calls.length === 3 && calls.every(c => c.scope === 'batch:demo' && c.asOf === '2026-01-31' && c.requireCases === true));
  const [a, b] = r.json.cases;
  assert.deepStrictEqual(a.suggestions.map(x => x.key), ['diabetes', 'dm2-comprehensive', 'dm2-htn-cardiometabolic', 'data-quality', 'generic']);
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
  assert.strictEqual((await (await fetch(base)).json()).templates.length, 10);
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

// ---- E4b4: the caller's saved templates ----
const fsx = require('node:fs'), pathx = require('node:path');
const generic = JSON.parse(fsx.readFileSync(pathx.join(__dirname, '..', 'templates', 'generic.json'), 'utf8'));
const saved = (key, over = {}) => ({ body: { ...generic, key, title: 'Saved ' + key, status: 'user', ...over } });
function userPool(rows, q = []) { return { query: async (sql, params) => { q.push({ sql, params }); if (rows instanceof Error) throw rows; return { rows }; } }; }
async function setupUser(t, rows, extra = {}) {
  const q = [], calls = [], s = await setup(t, { engine: runEngine(calls), pool: userPool(rows, q), ...extra });
  s.app.locals.readonly = { pool: runDb([rich('p1')]) }; s.q = q; s.calls = calls;
  s.run = o => s.call('POST', '/api/templates/run', { cases: ['batch:demo/p1'], ...o });
  return s;
}

test('saved: list adds the caller\'s templates as user:<key>, reads only that owner\'s user rows, and leaves the 10 starters alone', async t => {
  const s = await setupUser(t, [saved('generic'), saved('mine')]), r = await s.call('GET', '/api/templates');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.templates.length, 10); assert.deepStrictEqual(r.json.errors, []);
  assert.deepStrictEqual(r.json.userTemplates.map(({ steps, layout, ...x }) => x), [{ key: 'user:generic', title: 'Saved generic', status: 'user' }, { key: 'user:mine', title: 'Saved mine', status: 'user' }]);
  assert.match(s.q[0].sql, /origin IN \('user', 'ai'\) AND owner_id IS NOT DISTINCT FROM \$1/); assert.deepStrictEqual(s.q[0].params, [null]);
});

test('saved: a bad or duplicate saved row is reported and left out; a stored status cannot make it a starter', async t => {
  const s = await setupUser(t, [saved('mine', { status: 'starter' }), saved('mine'), { body: { key: 'bad' } }, { body: null }]), r = await s.call('GET', '/api/templates');
  assert.deepStrictEqual(r.json.userTemplates.map(x => [x.key, x.status]), [['user:mine', 'user']]);
  assert.deepStrictEqual(r.json.errors.map(e => e.file), ['saved template mine', 'saved template bad', 'saved template (no key)']);
  assert.match(r.json.errors[0].error, /same key/);
});

test('saved: suggest lists them after the starters with the user: key, and a user key equal to a starter key does not collide', async t => {
  const s = await setupUser(t, [saved('generic')], { engine: stub() });   // the suggest route needs the facts engine, not the run engine
  const r = await s.call('POST', '/api/templates/suggest', { cases: ['batch:demo/p1'] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  const keys = r.json.cases[0].suggestions.map(x => x.key); assert.ok(keys.includes('generic') && keys.includes('user:generic'), keys.join());
  assert.ok(keys.indexOf('generic') < keys.indexOf('user:generic'));
  assert.strictEqual(r.json.cases[0].suggestions.find(x => x.key === 'user:generic').status, 'user');
});

test('saved: run by user:<key> runs the saved template with the user banner; the bare key does not find it', async t => {
  const s = await setupUser(t, [saved('mine')]);
  const r = await s.run({ id: 'user:mine' }); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.result.notes.some(n => /User template: saved by a person, not reviewed/.test(n))); assert.ok(s.calls.length > 0);
  const n = s.calls.length; assert.strictEqual((await s.run({ id: 'mine' })).status, 404); assert.strictEqual((await s.run({ id: 'user:other' })).status, 404);
  assert.strictEqual(s.calls.length, n, 'nothing ran for an unknown id');
  assert.strictEqual((await s.run({ id: 'generic' })).status, 200, 'starters still run by their own key');
});

test('saved: when the saved templates cannot be read the starters still work and the error is listed without the cause', async t => {
  const s = await setupUser(t, new Error('secret detail: password=hunter2')), r = await s.call('GET', '/api/templates');
  assert.strictEqual(r.status, 200); assert.strictEqual(r.json.templates.length, 10); assert.deepStrictEqual(r.json.userTemplates, []);
  assert.deepStrictEqual(r.json.errors, [{ file: 'saved templates', error: 'could not be read' }]); assert.doesNotMatch(JSON.stringify(r.json), /hunter2/);
  assert.match(s.log.join(' '), /hunter2/); assert.strictEqual((await s.run({ id: 'generic' })).status, 200);
});

test('saved: without a pool nothing changes (no user templates, no query)', async t => {
  const s = await setup(t, { engine: stub() }), r = await s.call('GET', '/api/templates');
  assert.deepStrictEqual(r.json.userTemplates, []); assert.strictEqual(r.json.templates.length, 10);
});

// ---- F7b: an AI draft is listed as draft, never suggested, and refused by the run route until a person reviews it ----
const aiSaved = (key, over = {}) => ({ origin: 'ai', status: 'draft', reviewed_by: null, reviewed_at: null, ...saved(key, { status: 'user' }), ...over });

test('F7b: AI draft is listed as draft, not suggested, and the run route answers 409 without running anything', async t => {
  const s = await setupUser(t, [aiSaved('ai-1')]), l = await s.call('GET', '/api/templates');
  assert.deepStrictEqual(l.json.userTemplates.map(({ steps, layout, ...x }) => x), [{ key: 'user:ai-1', title: 'Saved ai-1', status: 'draft' }]);   // row status wins over the body's `user`
  const r = await s.run({ id: 'user:ai-1' }); assert.deepStrictEqual([r.status, r.json.code], [409, 'DRAFT_TEMPLATE']); assert.strictEqual(s.calls.length, 0);
  const g = await setupUser(t, [aiSaved('ai-1')], { engine: stub() }), sg = await g.call('POST', '/api/templates/suggest', { cases: ['batch:demo/p1'] });
  assert.ok(!sg.json.cases[0].suggestions.some(x => x.key === 'user:ai-1')); assert.ok(sg.json.cases[0].notSuggested.some(x => x.key === 'user:ai-1'));
});

test('F7b: a reviewed AI template (name and time stored) runs; "reviewed" without a name or time stays a draft', async t => {
  const rev = aiSaved('ai-2', { status: 'reviewed', reviewed_by: 'a@b.test', reviewed_at: '2026-12-03T10:00:00Z' });
  const s = await setupUser(t, [rev]), l = await s.call('GET', '/api/templates');
  assert.strictEqual(l.json.userTemplates[0].status, 'reviewed');
  const r = await s.run({ id: 'user:ai-2' }); assert.strictEqual(r.status, 200, JSON.stringify(r.json)); assert.ok(s.calls.length > 0);
  const s2 = await setupUser(t, [aiSaved('ai-3', { status: 'reviewed' })]);
  assert.strictEqual((await s2.run({ id: 'user:ai-3' })).status, 409); assert.strictEqual(s2.calls.length, 0);
});

test('run: `steps` runs only those components and says so; a bad list is refused', async t => {
  const calls = [], s = await setupRun(t, { calls });
  const r = await s.run({ steps: [2, 0] });
  assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  const all = require('../templates/generic.json').steps.map(x => x.analytic);
  assert.deepStrictEqual(calls.map(c => c.analyticId), [all[0], all[2]]);
  assert.match(r.json.result.sections[0].title, new RegExp(`selected components: 2 of ${all.length}`));
  for (const steps of [[], [0, 0], [99], [-1], ['0'], 0]) assert.strictEqual((await s.run({ steps })).status, 400, JSON.stringify(steps));
});
