'use strict';
// Checks for row D6a1: case-catalog.js, analytic 11 "Case pathway", V4 only. Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');

const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const dx = (id, code, first, o = {}) => ({ patient_id: id, code, code_system: null, n_asof: first ? 1 : 0, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: first, last_date: first, ...o });
const ob = (id, d, n = 1) => ({ patient_id: id, code: '4548-4', code_system: null, unit: '%', d, v: 7, n });
const en = (id, cls, s, e = null, n = 1) => ({ patient_id: id, cls, s, e, n });

function stub({ dxr = [], rxr = [], obr = [], enr = [], p = P, fdx = [], frx = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM dx WHERE onset_date IS NOT NULL/.test(sql)) return { rows: fdx };
    if (/ FROM rx WHERE prescribed_date IS NOT NULL/.test(sql)) return { rows: frx };
    if (/ FROM dx GROUP BY/.test(sql)) return { rows: dxr };
    if (/ FROM rx GROUP BY/.test(sql)) return { rows: rxr };
    if (/ FROM ob GROUP BY/.test(sql)) return { rows: obr };
    if (/ FROM en GROUP BY/.test(sql)) return { rows: enr };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'case-pathway', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', ...o });
const run = async (s, o) => { const r = await s.eng.run(req(o)); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); return r; };

test('offered in V4 only; V1 and V2 are refused', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'case-pathway');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v4']);
  for (const mode of ['v1', 'v2']) await assert.rejects(() => stub().eng.run(req({ mode })), e => e.status === 400 && /not offered in mode/i.test(e.message));
});

test('places the four lanes in date order with day gaps', async () => {
  const s = stub({
    dxr: [dx('p1', '44054006', '2020-03-01'), dx('p1', '38341003', '2019-12-30')],
    rxr: [dx('p1', '860975', '2020-03-11'), dx('p1', '860976', '2020-01-01')].map(r => ({ ...r })),
    obr: [ob('p1', '2020-04-01'), ob('p1', '2021-02-01', 2), ob('p1', '2020-06-01')],
    enr: [en('p1', 'IMP', '2020-05-01', '2020-05-04'), en('p1', 'AMB', '2020-05-10'), en('p1', 'IMP', '2020-09-01', '2020-09-02')]
  });
  const r = await run(s);
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'events', 'journey-1']);   // L14: one journey timeline per case with placed events
  assert.deepStrictEqual(r.sections[1].rows.filter(x => x[0] === 'p1'), [
    ['p1', 1, '2019-12-30', 'Problem', 'First coded problem', null, 0],
    ['p1', 2, '2020-01-01', 'Drug', 'First coded drug prescribed', 2, 2],
    ['p1', 3, '2020-04-01', 'Labs', 'First lab or vital record', 91, 93],
    ['p1', 4, '2020-05-01', 'Admission', 'Admission start (class IMP)', 30, 123],
    ['p1', 5, '2020-09-01', 'Admission', 'Admission start (class IMP)', 123, 246],
    ['p1', 6, '2021-02-01', 'Labs', 'Last lab or vital record', 153, 399]
  ]);
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 6, '2019-12-30', '2020-01-01', '2020-04-01', '2021-02-01', 2, '2019-12-30', '2021-02-01', 399, 0, 0]);
  assert.deepStrictEqual(r.sections[0].rows[1], ['p2', 0, null, null, null, null, 0, null, null, null, 0, 0]);
  assert.match(r.notes[0], /dates as stored.*not cause/);
});

test('as-of cut leaves later records out and counts them; undated and uncoded records are not placed', async () => {
  const s = stub({
    dxr: [dx('p1', '44054006', '2020-03-01'), dx('p1', '38341003', null, { n_undated: 2, n_after: 1 }), dx('p1', null, '2020-01-01')],
    rxr: [dx('p1', '860975', null, { n_asof: 0, n_after: 3 })],
    obr: [ob('p1', '2020-04-01'), ob('p1', '2022-01-01', 4), ob('p1', null, 2)],
    enr: [en('p1', 'IMP', '2020-05-01'), en('p1', 'IMP', '2023-01-01', null, 2), en('p1', 'IMP', null)]
  });
  const r = await run(s, { asOf: '2021-01-01' });
  assert.deepStrictEqual(r.sections[1].rows.map(x => [x[2], x[3]]), [['2020-03-01', 'Problem'], ['2020-04-01', 'Labs'], ['2020-05-01', 'Admission']]);
  assert.deepStrictEqual(r.sections[0].rows[0].slice(10), [1 + 3 + 4 + 2, 2 + 2 + 1]);
  assert.ok(r.notes.includes('p1: 10 record(s) are dated after 2021-01-01, so they are left out.'));
  assert.ok(r.notes.some(n => /^p1: 5 record\(s\) have no usable date/.test(n)));
});

test('a lab on one day gives one lab event; an unreal date is not placed; other cases are ignored', async () => {
  const s = stub({ obr: [ob('p1', '2020-04-01', 3), ob('p1', '2020-13-45'), ob('outsider', '2020-01-01')] });
  const r = await run(s, { patientIds: ['p1'] });
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 1, '2020-04-01', 'Labs', 'First lab or vital record', null, 0]]);
  assert.strictEqual(r.sections[0].rows[0][11], 1);
  assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('without as-of nothing is cut; queries are the existing scoped views and bind only the as-of date', async () => {
  const s = stub({ dxr: [dx('p1', '44054006', '2030-01-01')] });
  const r = await run(s);
  assert.strictEqual(r.sections[1].rows[0][2], '2030-01-01');
  const q = s.log.filter(x => / FROM (dx|rx|ob|en) GROUP BY/.test(x.sql));
  assert.strictEqual(q.length, 4);
  for (const x of q) assert.ok(!/json_content|;/.test(x.sql));
});

// D03g: the first coded problem and drug events are linked to the first dated record, only when its date is the date shown.
test('D03g: first problem and first drug events carry a reference to the first dated record', async () => {
  const rx = (id, code, first) => ({ patient_id: id, code, n_asof: 1, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: first, last_date: first });
  const r = await run(stub({ dxr: [dx('p1', '44054006', '2020-02-01')], rxr: [rx('p1', '860975', '2021-03-01')],
    fdx: [{ patient_id: 'p1', id: 'c1', d: '2020-02-01' }], frx: [{ patient_id: 'p1', id: 'm1', d: '2020-09-09' }] }));
  const ev = r.sections.find(s => s.id === 'events'), i = r.sections.indexOf(ev), drill = ev.drill || [];
  assert.ok(i >= 0 && ev.rows.length === 2);
  const at = label => ev.rows.findIndex(x => x[4] === label);
  assert.deepStrictEqual(drill[at('First coded problem')], [{ resource: 'Condition', id: 'c1' }]);
  assert.deepStrictEqual(drill[at('First coded drug prescribed')] || [], [], 'a record with another date is not linked');
});

test('L14: one swimlane journey per case, drawn from the placed events only (same dates and labels), paired with the events table', async () => {
  const r = await run(stub({ dxr: [dx('p1', '44054006', '2020-03-01')], rxr: [dx('p1', '860975', '2020-03-11')], obr: [ob('p1', '2020-04-01')], enr: [en('p1', 'IMP', '2020-05-01', '2020-05-04')] }));
  const j = r.sections.filter(x => x.kind === 'timeline'), ev = r.sections.find(x => x.id === 'events');
  assert.strictEqual(j.length, 1); assert.strictEqual(j[0].pairedWith, 'events'); assert.ok(/p1/.test(j[0].title));
  assert.deepStrictEqual(j[0].lanes.map(l => l.name), ['Problem', 'Drug', 'Labs', 'Admission']);
  const fromChart = j[0].lanes.flatMap(l => l.events.map(e => [e.date, l.name, e.label]));
  const fromTable = ev.rows.map(x => [x[2], x[3], x[4]]);
  assert.deepStrictEqual(fromChart.sort(), fromTable.sort());
});

test('L14: a case with no placed event gets no journey chart', async () => {
  const r = await run(stub({}));
  assert.strictEqual(r.sections.filter(x => x.kind === 'timeline').length, 0);
});
