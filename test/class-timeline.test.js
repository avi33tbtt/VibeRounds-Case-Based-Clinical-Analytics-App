'use strict';
// Checks for row IR3d1: the Result validator checks `timeline` sections; dm2-treatment and htn-treatment (V4) draw one timeline per case,
// one lane per drug class, from the same rows as their `detail` table (docs/REPORT-V2.md).
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');
const T = require('../terminology');

const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
function stub(rows = {}, ids = ['p1', 'p2']) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: ids.map(patient_id => ({ patient_id })) };
    const k = keyOf(sql); return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
// A drug code of a class, taken from the analytic's own class table so the test follows the dictionary.
const drug = cls => { const d = D.DRUG_CLASSES[cls]; const c = d && d[0] && (d[0].code || (d[0].codes && d[0].codes[0])); return c; };
const rx = (patient_id, code, first, last = first) => ({ patient_id, code, first, last, n: 1 });
const run = (eng, id, rows, ids, o = {}) => eng.run({ analyticId: id, scope: 'batch:demo', patientIds: ids || ['p1', 'p2'], mode: 'v4', asOf: '2024-12-31', ...o });
const tl = r => r.sections.filter(s => s.kind === 'timeline');

const base = { provider: 'x', runId: 'r', mode: 'v4', scope: { cases: ['a'], asOf: null }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
const withSec = (...sections) => ({ ...base, sections });
const tbl = { id: 't', title: 'T', kind: 'table', cols: ['A'], rows: [['1']] };

test('validateResult: a good timeline passes; bad lanes, dates, asOf and pairing are named', () => {
  const ok = { id: 'tl', title: 'TL', kind: 'timeline', asOf: '2024-01-01', pairedWith: 't', lanes: [{ name: 'metformin', events: [{ date: '2023-05-01', label: 'new class' }] }] };
  assert.ok(E.validateResult(withSec(tbl, ok)).ok);
  assert.ok(E.validateResult(withSec({ id: 'tl', title: 'TL', kind: 'timeline' })).ok, 'every field is optional');
  const bad = o => E.validateResult(withSec(tbl, { ...ok, ...o }));
  assert.ok(!bad({ lanes: 'x' }).ok);
  assert.ok(!bad({ lanes: [{ name: 'm', events: [{ date: '2023-02-30', label: 'x' }] }] }).ok, 'a date that does not exist');
  assert.ok(!bad({ lanes: [{ name: 'm', events: [{ date: '2023-05-01' }] }] }).ok, 'no label');
  assert.ok(!bad({ lanes: [{ name: 'm' }] }).ok, 'no events list');
  assert.ok(!bad({ asOf: 'soon' }).ok);
  assert.ok(!bad({ pairedWith: 'nope' }).ok);
});

test('dm2-treatment V4: one timeline per case with dated records, a lane per class, same dates as the table; validates', async () => {
  const m = drug('metformin'), s = drug('sglt2i');
  assert.ok(m && s, 'dictionary has the two classes');
  const r = await run(stub({ rx4: [rx('p1', m, '2022-01-01', '2024-01-01'), rx('p1', s, '2023-06-01'), rx('p2', m, null, null)] }), 'dm2-treatment');
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const t = tl(r); assert.strictEqual(t.length, 1, 'p2 has no dated record');
  assert.strictEqual(t[0].pairedWith, 'detail'); assert.match(t[0].title, /p1/);
  assert.deepStrictEqual(t[0].lanes.map(l => l.name), ['metformin', 'SGLT2 inhibitor']);
  const table = r.sections.find(x => x.id === 'detail');
  assert.deepStrictEqual(t[0].lanes.flatMap(l => l.events.map(e => [l.name, e.date])).sort(), table.rows.filter(x => x[0] === 'p1').map(x => [x[2], x[1]]).sort());
  assert.match(t[0].lanes[0].events[0].label, /^new class \(/);
});

test('dm2-treatment V4: a second code of one class is a change on the same lane; no dates gives no timeline', async () => {
  const m = drug('metformin'), m2 = (D.DRUG_CLASSES.metformin || []).map(d => d.code || (d.codes && d.codes[0])).filter(c => c && c !== m)[0];
  if (m2) {
    const t = tl(await run(stub({ rx4: [rx('p1', m, '2022-01-01'), rx('p1', m2, '2023-01-01')] }), 'dm2-treatment'));
    assert.strictEqual(t[0].lanes.length, 1); assert.deepStrictEqual(t[0].lanes[0].events.map(e => e.label.split(' (')[0]), ['new class', 'drug or dose change']);
  }
  assert.strictEqual(tl(await run(stub({ rx4: [rx('p1', m, null, null)] }), 'dm2-treatment')).length, 0);
});

test('dm2-treatment V4: only the first 6 cases are drawn and a note says so; V2 draws no timeline', async () => {
  const m = drug('metformin'), ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const r = await run(stub({ rx4: ids.map(i => rx(i, m, '2022-01-01')) }, ids), 'dm2-treatment', null, ids);
  assert.strictEqual(tl(r).length, 6); assert.ok(r.notes.some(n => /first 6 cases/.test(n)));
  assert.ok(E.validateResult(r).ok);
  assert.strictEqual(tl(await run(stub({ rx2: [{ patient_id: 'p1', code: m, n: 1 }] }), 'dm2-treatment', null, null, { mode: 'v2' })).length, 0);
});

test('htn-treatment V4: lanes per antihypertensive class, paired with its detail table', async () => {
  const a = drug('acei'), c = drug('ccb');
  assert.ok(a && c);
  const r = await run(stub({ rx4: [rx('p1', a, '2021-03-01'), rx('p1', c, '2022-04-01')] }), 'htn-treatment');
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const t = tl(r); assert.strictEqual(t.length, 1); assert.strictEqual(t[0].pairedWith, 'detail');
  assert.deepStrictEqual(t[0].lanes.map(l => l.name), ['ACE inhibitor', 'calcium channel blocker']);
  assert.ok(t[0].lanes.length <= 8, 'inside the drawer lane limit');
});

// Row IR3d2: dm2-screening V4 draws one lane per screening item with its last recorded date.
const hit = (code, o = {}) => ({ patient_id: 'p1', code, n: 1, n_undated: 0, ...o });
const screenRun = (rows, o = {}, ids) => run(stub(rows, ids), 'dm2-screening', null, ids, { asOf: '2024-07-01', ...o });

test('dm2-screening V4: a lane per dated item, same dates as the table, paired with it; undated items named in a note; validates', async () => {
  const r = await screenRun({ sob4: [hit('9318-7', { last: '2024-06-01' }), hit('33914-3', { last: '2022-01-01' }), hit('18262-6', { last: null, n_undated: 1 })], spr4: [hit('274795007', { last: '2024-01-15' })] });
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const t = tl(r); assert.strictEqual(t.length, 1); assert.strictEqual(t[0].pairedWith, 'detail'); assert.match(t[0].title, /p1/);
  assert.deepStrictEqual(t[0].lanes.map(l => l.name), ['UACR', 'eGFR', 'Retinal exam']);
  assert.ok(t[0].lanes.every(l => l.events.length === 1 && l.events[0].label === 'last recorded'));
  const table = r.sections.find(x => x.id === 'detail');
  assert.deepStrictEqual(t[0].lanes.map(l => [l.name, l.events[0].date]), table.rows.filter(x => x[0] === 'p1' && x[2]).map(x => [x[1], x[2]]));
  assert.ok(r.notes.some(n => /Not drawn/.test(n) && /Foot exam/.test(n) && /Lipid panel/.test(n)));
});

test('dm2-screening V4: no dated item gives no timeline; the draw does not change with demo thresholds; V2 draws none', async () => {
  assert.strictEqual(tl(await screenRun({ sob4: [hit('9318-7', { last: null, n_undated: 1 })] })).length, 0);
  const rows = { sob4: [hit('9318-7', { last: '2024-06-01' })] };
  assert.deepStrictEqual(tl(await screenRun(rows, { params: { demoThresholds: true } })), tl(await screenRun(rows)));
  assert.strictEqual(tl(await run(stub({ sob2: [hit('9318-7')] }), 'dm2-screening', null, null, { mode: 'v2' })).length, 0);
});

test('dm2-screening V4: only the first 6 cases with a dated item are drawn and a note says so', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const r = await screenRun({ sob4: ids.map(i => hit('9318-7', { patient_id: i, last: '2024-06-01' })) }, {}, ids);
  assert.strictEqual(tl(r).length, 6); assert.ok(r.notes.some(n => /first 6 cases/.test(n))); assert.ok(E.validateResult(r).ok);
});

// Row IR3d3: dm2-complications V4 reads the first onset date per coded diagnosis and draws each complication at it.
const dxd = (code, o = {}) => ({ patient_id: 'p1', code, code_system: D.ICD10, first: null, last: null, n_undated: 0, n: 1, ...o });
const complRun = (rows, o = {}, ids) => run(stub(rows, ids), 'dm2-complications', null, ids, { asOf: '2024-07-01', ...o });

test('dm2-complications V4: a lane per dated complication at its first date, same dates as the table, paired with it; validates', async () => {
  const r = await complRun({ dxd4: [dxd('E11.3', { first: '2019-03-01', last: '2023-01-01' }), dxd('I25.10', { first: '2021-06-01', last: '2021-06-01' }), dxd('N18.3', { n_undated: 1 }), dxd('E11.9', { first: '2018-01-01' })] });
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const t = tl(r); assert.strictEqual(t.length, 1); assert.strictEqual(t[0].pairedWith, 'detail'); assert.match(t[0].title, /p1/);
  assert.deepStrictEqual(t[0].lanes.map(l => [l.name, l.events[0].date, l.events[0].label]), [['retinopathy', '2019-03-01', 'first recorded'], ['CAD', '2021-06-01', 'first recorded']]);
  const table = r.sections.find(x => x.id === 'detail');
  assert.deepStrictEqual(table.rows.filter(x => x[1] === 'complication').map(x => [x[2], x[3], x[4]]), [['CKD', null, null], ['retinopathy', '2019-03-01', '2023-01-01'], ['CAD', '2021-06-01', '2021-06-01']]);
  assert.ok(r.notes.some(n => /1 coded complication\(s\) have no onset date/.test(n)));
});

test('dm2-complications V4: no dated complication gives no timeline; the query is cut at the as-of date; V2 draws none', async () => {
  assert.strictEqual(tl(await complRun({ dxd4: [dxd('E11.3', { n_undated: 1 })] })).length, 0);
  const seen = [];
  const client = { async query(sql, v) { if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] }; if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: [{ patient_id: 'p1' }] }; if (sql.endsWith(D.SQL.dxd4)) seen.push(v); return { rows: [] }; }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  await run(eng, 'dm2-complications', null, ['p1'], { asOf: '2024-07-01' });
  assert.deepStrictEqual(seen[0][1], '2024-07-01'); assert.match(D.SQL.dxd4, /onset_date::date <= \$2::date/);
  assert.strictEqual(tl(await run(stub({ dx2: [{ patient_id: 'p1', code: 'E11.3', code_system: D.ICD10, n: 1 }] }), 'dm2-complications', null, null, { mode: 'v2' })).length, 0);
});

test('dm2-complications V4: only the first 6 cases with a dated complication are drawn and a note says so', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const r = await complRun({ dxd4: ids.map(i => dxd('E11.3', { patient_id: i, first: '2020-01-01' })) }, {}, ids);
  assert.strictEqual(tl(r).length, 6); assert.ok(r.notes.some(n => /first 6 cases/.test(n))); assert.ok(E.validateResult(r).ok);
});
