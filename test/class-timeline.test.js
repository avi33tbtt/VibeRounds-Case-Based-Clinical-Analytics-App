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
