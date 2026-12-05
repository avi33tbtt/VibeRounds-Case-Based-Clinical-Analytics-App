'use strict';
// Checks for row H1a: splitting one basket Result into per-case results under aliases. Pure.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const { splitByCase, timelinesFor, register } = require('../case-multi');
const E = require('../case-analytics');

const KEYS = ['batch:demo/p1', 'batch:demo/p10'];
const tbl = (id, cols, rows) => ({ id, title: id, kind: 'table', cols, rows });
const result = () => ({ mode: 'v4', notes: ['V4 reads dates.', 'p10: no dated records.', 'p1: one record left out.'],
  sections: [tbl('overview', ['Case', 'N'], [['p10', 0], ['p1', 3]]), tbl('detail', ['Case', 'Code'], [['p1', 'a']]), tbl('systems', ['System'], [['x']]), { id: 't', title: 't', kind: 'text', text: 'hi' }] });

test('rows and notes go to their case under the alias, in basket order; the input is not changed', () => {
  const input = result(), r = splitByCase(input, KEYS);
  assert.deepStrictEqual(r.cases.map(c => [c.alias, c.key]), [['CASE-1', KEYS[0]], ['CASE-2', KEYS[1]]]);
  assert.deepStrictEqual(r.cases.map(c => c.sections.map(s => s.rows)), [[[['CASE-1', 3]], [['CASE-1', 'a']]], [[['CASE-2', 0]], []]]);
  assert.deepStrictEqual(r.cases.map(c => c.notes), [['CASE-1: one record left out.'], ['CASE-2: no dated records.']]);
  assert.deepStrictEqual([r.shared.notes, r.shared.sections.map(s => s.id)], [['V4 reads dates.'], ['systems', 't']]);
  assert.deepStrictEqual(input, result());
});

test('readiness is per case, and only modes where cases disagree are listed', () => {
  const fit = [{ key: KEYS[0], found: true, v1: true, v2: true, v3: true, v4: true, v5: true }, { key: KEYS[1], found: true, v1: true, v2: true, v3: true, v4: false, v5: false }];
  const r = splitByCase(result(), KEYS, fit);
  assert.deepStrictEqual(r.cases.map(c => c.ready), [true, false]);
  assert.deepStrictEqual(r.differences, [{ mode: 'v4', ready: ['CASE-1'], notReady: ['CASE-2'] }, { mode: 'v5', ready: ['CASE-1'], notReady: ['CASE-2'] }]);
});

test('a case without a readiness entry is unknown; a case gone from the data fits nothing', () => {
  const r = splitByCase(result(), KEYS, [{ key: KEYS[1], found: false, v4: true }]);
  assert.deepStrictEqual(r.cases.map(c => c.ready), [null, false]);
  assert.deepStrictEqual(r.differences, []);
});

test('bad input and a row for a case outside the basket are refused', () => {
  assert.throws(() => splitByCase(null, KEYS), /Result/);
  for (const k of [[], 'x', [1], ['batch:demo/']]) assert.throws(() => splitByCase(result(), k), /case keys/);
  assert.throws(() => splitByCase(result(), ['batch:a/p1', 'batch:b/p1']), /repeat/);
  assert.throws(() => splitByCase(result(), KEYS, {}), /readiness/);
  assert.throws(() => splitByCase(result(), [KEYS[0]]), /not in the basket/);
});

async function serve({ failFit = false } = {}) {
  const pool = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (failFit) throw new Error('secret: password=hunter2');
    return { rows: [{ patient_id: 'p1', batch: 'demo', coded: 1, coded_dated: 1 }, { patient_id: 'p10', batch: 'demo', coded: 1 }] };
  } };
  const engine = { async run(o) {
    if (o.analyticId !== 'a') throw new E.EngineError(404, 'UNKNOWN_ANALYTIC', 'Unknown analytic.');
    return result();
  } };
  const app = express(); app.use(express.json()); app.locals.logger = { error() {} }; register(app, { pool, engine });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const call = async body => { const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/case-analytics/multi`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  return { call, close: () => new Promise(r => srv.close(r)) };
}

test('the route runs once over the basket and returns per-case results with readiness differences', async () => {
  const s = await serve(); try {
    const r = await s.call({ id: 'a', cases: KEYS });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    assert.deepStrictEqual(r.json.result.cases.map(c => [c.alias, c.ready]), [['CASE-1', true], ['CASE-2', false]]);
    assert.deepStrictEqual(r.json.result.differences.map(d => d.mode), ['v4', 'v5']);
  } finally { await s.close(); }
});

test('the route refuses bad requests, passes engine errors on and hides other causes', async () => {
  const s = await serve(), f = await serve({ failFit: true }); try {
    for (const body of [{ cases: KEYS }, { id: 'a', cases: 'x' }, { id: 'a', cases: [] }, { id: 'a', cases: KEYS, context: 5 }]) assert.strictEqual((await s.call(body)).status, 400, JSON.stringify(body));
    assert.strictEqual((await s.call({ id: 'nope', cases: KEYS })).json.code, 'UNKNOWN_ANALYTIC');
    const r = await f.call({ id: 'a', cases: KEYS });
    assert.strictEqual(r.status, 500); assert.ok(!/hunter2/.test(JSON.stringify(r.json)));
  } finally { await s.close(); await f.close(); }
});

test('on the real server the route is mounted and audited as case.run_multi without patient ids', async () => {
  const S = require('../server'), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const client = { async query(sql, params) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: params[0].map(patient_id => ({ patient_id })) };
    return { rows: [] };
  }, release() {} };
  const pool = { query: async (sql, params) => client.query(sql, params), connect: async () => client };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  app.locals.caseAnalytics.register({ id: 'one', title: 'One', v3: async (p, ctx) => ({ sections: [{ id: 'overview', title: 'o', kind: 'table', cols: ['Case'], rows: ctx.cases.map(id => [id]) }] }) });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/case-analytics/multi`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'one', cases: ['batch:demo/SECRET-1', 'batch:demo/SECRET-2'] }) });
    const j = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(j));
    assert.deepStrictEqual(j.result.cases.map(c => c.sections[0].rows), [[['CASE-1']], [['CASE-2']]]);
    for (let i = 0; i < 40 && !audit.some(a => a.action === 'case.run_multi'); i++) await new Promise(r => setTimeout(r, 25));
    const rec = audit.find(a => a.action === 'case.run_multi'); assert.ok(rec); assert.ok(!/SECRET/.test(JSON.stringify(rec)));
  } finally { srv.close(); }
});

// ---- H2b1: POST /api/case-analytics/compare-cases ----
async function serve2() {
  const pool = { async query(sql) { if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] }; return { rows: [{ patient_id: 'p1', batch: 'demo', coded: 1, coded_dated: 1 }, { patient_id: 'p10', batch: 'demo', coded: 1 }] }; } };
  let cols = ['Case', 'Code', 'Records'];
  const engine = { async run(o) {
    if (o.analyticId !== 'a') throw new E.EngineError(404, 'UNKNOWN_ANALYTIC', 'Unknown analytic.');
    return { provider: 'case-analytics', mode: o.mode || 'v2', scope: { cases: o.patientIds }, sections: [{ id: 't', title: 'T', kind: 'table', cols, rows: [[o.patientIds[0], 'c1', 2], [o.patientIds[0], 'c2', 1], [o.patientIds[1], 'c1', 3], [o.patientIds[1], 'c3', 1]] }], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  } };
  const app = express(); app.use(express.json()); app.locals.logger = { error() {} }; register(app, { pool, engine });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const call = async body => { const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/case-analytics/compare-cases`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  return { call, close: () => new Promise(r => srv.close(r)) };
}

test('compare-cases returns the row-by-row differences of the two cases', async () => {
  const s = await serve2(); try {
    const r = await s.call({ id: 'a', cases: KEYS, mode: 'v2' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    const x = r.json.result; assert.deepStrictEqual([x.mode, x.a, x.b], ['v2', 'CASE-1', 'CASE-2']);
    const t = x.tables[0]; assert.strictEqual(t.id, 't');
    assert.deepStrictEqual(t.onlyA.map(row => row[0]), ['c2']); assert.deepStrictEqual(t.onlyB.map(row => row[0]), ['c3']);
    assert.strictEqual(t.changed.length, 1); assert.strictEqual(t.same, 0);
    assert.ok(Array.isArray(x.notes) && Array.isArray(x.differences));
  } finally { await s.close(); }
});

test('compare-cases needs exactly two different cases and passes engine errors on', async () => {
  const s = await serve2(); try {
    for (const cases of [[KEYS[0]], [KEYS[0], KEYS[0]], [KEYS[0], KEYS[1], 'batch:demo/p3'], 'x']) assert.strictEqual((await s.call({ id: 'a', cases })).status, 400, JSON.stringify(cases));
    assert.strictEqual((await s.call({ cases: KEYS })).status, 400);
    assert.strictEqual((await s.call({ id: 'nope', cases: KEYS })).json.code, 'UNKNOWN_ANALYTIC');
  } finally { await s.close(); }
});

test('on the real server compare-cases is mounted and audited as case.run_multi without patient ids', async () => {
  const S = require('../server'), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const client = { async query(sql, params) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: params[0].map(patient_id => ({ patient_id })) };
    return { rows: [] };
  }, release() {} };
  const pool = { query: async (sql, params) => client.query(sql, params), connect: async () => client };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  app.locals.caseAnalytics.register({ id: 'one', title: 'One', v3: async (p, ctx) => ({ sections: [{ id: 'overview', title: 'o', kind: 'table', cols: ['Case', 'Code'], rows: ctx.cases.map(id => [id, 'k']) }] }) });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/case-analytics/compare-cases`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'one', cases: ['batch:demo/SECRET-1', 'batch:demo/SECRET-2'] }) });
    const j = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(j));
    assert.deepStrictEqual([j.result.a, j.result.b, j.result.tables[0].same], ['CASE-1', 'CASE-2', 1]);
    for (let i = 0; i < 40 && !audit.some(a => a.action === 'case.run_multi'); i++) await new Promise(r => setTimeout(r, 25));
    const rec = audit.find(a => a.action === 'case.run_multi'); assert.ok(rec); assert.ok(!/SECRET/.test(JSON.stringify(rec)));
  } finally { srv.close(); }
});

// ---- H2b3b: timelines for the two cases ----
const DATED = (id, title, cols, rows) => ({ id, title, kind: 'table', cols, rows });
function datedSplit(sections, extraNotes = []) {
  return splitByCase({ mode: 'v4', notes: extraNotes, sections }, KEYS);
}
const PROB = ['Case', 'Code', 'Name (demo dictionary)', 'First recorded'];

test('timelinesFor makes one lane per dated table with the same lanes for both cases, events by date', () => {
  const split = datedSplit([
    DATED('problems', 'Coded problems', PROB, [['p1', 'c2', 'Hypertension', '2021-03-01'], ['p1', 'c1', 'Diabetes', '2019-01-15'], ['p10', 'c1', 'Diabetes', '2019-02-01']]),
    DATED('drugs', 'Coded drugs', ['Case', 'Code', 'Name (demo dictionary)', 'First prescribed'], [['p1', 'd1', 'Metformin', '2019-02-01']]),
    DATED('plain', 'Counts', ['Case', 'N'], [['p1', 1], ['p10', 2]]),
  ]);
  const t = timelinesFor(split, 'CASE-1', 'CASE-2');
  assert.deepStrictEqual(t.timelines.map(x => x.alias), ['CASE-1', 'CASE-2']);
  for (const x of t.timelines) { assert.strictEqual(x.section.kind, 'timeline'); assert.deepStrictEqual(x.section.lanes.map(l => l.name), ['Coded problems', 'Coded drugs']); }
  assert.deepStrictEqual(t.timelines[0].section.lanes[0].events, [{ date: '2019-01-15', label: 'Diabetes' }, { date: '2021-03-01', label: 'Hypertension' }]);
  assert.deepStrictEqual(t.timelines[1].section.lanes.map(l => l.events.length), [1, 0]);   // an empty lane stays so the cases line up
  assert.deepStrictEqual(t.notes, []);
});

test('rows with no or an unreal date are counted, not drawn; the label falls back to the code', () => {
  const split = datedSplit([DATED('problems', 'Coded problems', ['Case', 'Code', 'First recorded'], [['p1', 'c1', '2020-02-30'], ['p1', 'c2', null], ['p1', 'c3', '2020-02-29'], ['p10', 'c4', '2020-13-01']])]);
  const t = timelinesFor(split, 'CASE-1', 'CASE-2');
  assert.deepStrictEqual(t.timelines[0].section.lanes[0].events, [{ date: '2020-02-29', label: 'c3' }]);
  assert.deepStrictEqual(t.timelines[1].section.lanes[0].events, []);
  assert.deepStrictEqual(t.notes, ['CASE-1: 2 row(s) of "Coded problems" have no real first recorded date and are not drawn.', 'CASE-2: 1 row(s) of "Coded problems" have no real first recorded date and are not drawn.']);
});

test('no dated table gives no timelines and a note; lanes and events are capped', () => {
  const none = timelinesFor(datedSplit([DATED('t', 'T', ['Case', 'N'], [['p1', 1]])]), 'CASE-1', 'CASE-2');
  assert.strictEqual(none.timelines, null); assert.match(none.notes[0], /nothing is drawn/);
  const many = Array.from({ length: 9 }, (_, i) => DATED('t' + i, 'Table ' + i, PROB, [['p1', 'c', 'N', '2020-01-01']]));
  const t = timelinesFor(datedSplit(many), 'CASE-1', 'CASE-2');
  assert.strictEqual(t.timelines[0].section.lanes.length, 8); assert.match(t.notes[0], /first 8 of 9/);
  const rows = Array.from({ length: 501 }, (_, i) => ['p1', 'c' + i, 'N' + i, '2020-01-01']);
  const big = timelinesFor(datedSplit([DATED('t', 'T', PROB, rows)]), 'CASE-1', 'CASE-2');
  assert.strictEqual(big.timelines[0].section.lanes[0].events.length, 500); assert.match(big.notes.join(' '), /cut at 500 of 501/);
  assert.throws(() => timelinesFor(datedSplit([]), 'CASE-1', 'CASE-9'), /both cases/);
});

test('timelinesFor does not change its input', () => {
  const split = datedSplit([DATED('problems', 'Coded problems', PROB, [['p1', 'c1', 'D', '2020-01-01']])]), before = JSON.stringify(split);
  timelinesFor(split, 'CASE-1', 'CASE-2'); assert.strictEqual(JSON.stringify(split), before);
});

test('compare-cases also returns views, with aliases only and no patient ids', async () => {
  const pool = { async query(sql) { if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] }; return { rows: [{ patient_id: 'p1', batch: 'demo', coded: 1, coded_dated: 1 }, { patient_id: 'p10', batch: 'demo', coded: 1 }] }; } };
  const engine = { async run(o) { return { provider: 'case-analytics', mode: 'v4', scope: { cases: o.patientIds }, sections: [DATED('problems', 'Coded problems', PROB, [['p1', 'c1', 'Diabetes', '2019-01-15'], ['p10', 'c1', 'Diabetes', '2019-02-01'], ['p10', 'c2', 'Asthma', '2020-05-05']])], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } }; } };
  const app = express(); app.use(express.json()); app.locals.logger = { error() {} }; register(app, { pool, engine });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/case-analytics/compare-cases`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'a', cases: KEYS, mode: 'v4' }) });
    const j = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(j));
    const v = j.result.views; assert.deepStrictEqual(v.timelines.map(x => x.alias), ['CASE-1', 'CASE-2']);
    assert.deepStrictEqual(v.timelines.map(x => x.section.lanes[0].events.length), [1, 2]);
    assert.ok(Array.isArray(j.result.tables) && Array.isArray(j.result.differences));
    assert.doesNotMatch(JSON.stringify(v), /\bp1\b|\bp10\b|batch:demo/);
  } finally { await new Promise(r => srv.close(r)); }
});

test('D09b: timeline events carry the references of their table row (none when the row has none)', () => {
  const sec = (alias, drill) => ({ alias, key: 'batch:x/' + alias, sections: [{ id: 'dx', title: 'Problems', kind: 'table', cols: ['Case', 'Code', 'First recorded'], rows: [[alias, 'E11', '2020-01-01'], [alias, 'I10', '2021-02-02']], ...(drill ? { drill } : {}) }], notes: [] });
  const r1 = { resource: 'Condition', id: 'c1' }, t = timelinesFor({ cases: [sec('CASE-1', [[r1], []]), sec('CASE-2')] }, 'CASE-1', 'CASE-2');
  const ev = t.timelines[0].section.lanes[0].events; assert.deepStrictEqual(ev[0].ref, [r1]); assert.ok(!('ref' in ev[1]));
  assert.ok(t.timelines[1].section.lanes[0].events.every(e => !('ref' in e)));
});
