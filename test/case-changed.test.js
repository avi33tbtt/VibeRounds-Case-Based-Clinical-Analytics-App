'use strict';
// Checks for row D6b: case-catalog.js, analytic 12 "What changed since", V4 only (params.since). Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');

const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const dx = (id, code, first, last = first, o = {}) => ({ patient_id: id, code, code_system: null, n_asof: first ? 1 : 0, n_undated: 0, n_after: 0, n_active: 0, n_ended: 0, first_date: first, last_date: last, ...o });
const ob = (id, code, d, v, n = 1) => ({ patient_id: id, code, code_system: null, unit: 'u', d, v, n });

function stub({ dxr = [], rxr = [], obr = [], p = P } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM dx GROUP BY/.test(sql)) return { rows: dxr };
    if (/ FROM rx GROUP BY/.test(sql)) return { rows: rxr };
    if (/ FROM ob GROUP BY/.test(sql)) return { rows: obr };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'what-changed', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v4', params: { since: '2020-06-01' }, ...o });
const noName = rows => rows.map(x => x.filter((_, i) => i !== 3));

test('offered in V4 only; V1 and V2 refused; params.since is required, real and before the as-of date', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'what-changed');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v4']);
  for (const mode of ['v1', 'v2']) await assert.rejects(() => stub().eng.run(req({ mode })), e => e.status === 400 && /not offered in mode/i.test(e.message));
  for (const params of [undefined, {}, { since: '2020-13-01' }, { since: 20200601 }]) await assert.rejects(() => stub().eng.run(req({ params })), e => e.status === 400 && /since/.test(e.message));
  await assert.rejects(() => stub().eng.run(req({ asOf: '2020-06-01' })), e => e.status === 400 && /before the as-of/.test(e.message));
});

test('lists new problems, new drugs, drugs with no record since, and result changes', async () => {
  const s = stub({
    dxr: [dx('p1', '44054006', '2020-03-01', '2020-09-01'), dx('p1', '38341003', '2020-08-15'), dx('p1', null, '2020-09-01'), dx('p1', '999', null, null, { n_asof: 0, n_undated: 2, n_after: 1 })],
    rxr: [dx('p1', '860975', '2019-01-01', '2020-05-01'), dx('p1', '860976', '2020-07-01'), dx('p1', '860977', '2019-05-01', '2021-01-01')],
    obr: [ob('p1', '4548-4', '2020-05-01', 8), ob('p1', '4548-4', '2020-06-01', 7), ob('p1', '4548-4', '2020-09-01', 6), ob('p1', '4548-4', '2021-03-01', 5.5), ob('p1', '4548-4', '2022-01-01', 1, 3), ob('p1', '4548-4', null, 1, 2),
      ob('p1', '2345-7', '2020-07-01', 90), ob('p1', '718-7', '2020-01-01', 13), ob('p1', '718-7', '2020-02-01', null)]
  });
  const r = await s.eng.run(req({ asOf: '2021-06-01' })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'problems', 'drugs', 'results']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 1, 1, 1, 2, 4, 4], ['p2', 0, 0, 0, 0, 0, 0]]);
  assert.deepStrictEqual(noName(r.sections[1].rows), [['p1', '38341003', null, '2020-08-15', 75]]);
  assert.deepStrictEqual(noName(r.sections[2].rows), [['p1', 'No record since', '860975', '2019-01-01', '2020-05-01'], ['p1', 'New since', '860976', '2020-07-01', '2020-07-01']]);
  assert.deepStrictEqual(noName(r.sections[3].rows).map(x => x.slice(0, 10)), [['p1', '2345-7', null, 'u', null, null, '2020-07-01', 90, null, 1], ['p1', '4548-4', null, 'u', '2020-06-01', 7, '2021-03-01', 5.5, -1.5, 2]]);
  assert.match(r.notes[0], /not proof it was stopped/); assert.match(r.notes[0], /no unit conversion/);
  assert.ok(r.notes.includes('p1: 4 record(s) are dated after 2021-06-01, so they are left out.'));
  assert.ok(r.notes.some(n => /^p1: 4 record\(s\) have no usable date.*2020-06-01/.test(n)));
});

test('a record dated exactly on the since date counts as before it; a day with several values is their mean', async () => {
  const s = stub({ obr: [ob('p1', '4548-4', '2020-06-01', 7), ob('p1', '4548-4', '2020-06-02', 6), ob('p1', '4548-4', '2020-06-02', 8)], dxr: [dx('p1', '44054006', '2020-06-01'), dx('p1', '38341003', '2020-06-02')] });
  const r = await s.eng.run(req({ patientIds: ['p1'] }));
  assert.deepStrictEqual(noName(r.sections[3].rows).map(x => x.slice(0, 10)), [['p1', '4548-4', null, 'u', '2020-06-01', 7, '2020-06-02', 7, 0, 2]]);
  assert.deepStrictEqual(noName(r.sections[1].rows), [['p1', '38341003', null, '2020-06-02', 1]]);
});

test('without as-of nothing is cut; other cases are ignored; queries bind only the as-of date', async () => {
  const s = stub({ dxr: [dx('p1', '44054006', '2031-01-01'), dx('outsider', '1', '2031-01-01')], obr: [ob('outsider', '4548-4', '2031-01-01', 1)] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok);
  assert.deepStrictEqual(r.sections[0].rows[0], ['p1', 1, 0, 0, 0, 0, 0]);
  assert.ok(!JSON.stringify(r).includes('outsider'));
  const q = s.log.filter(x => / FROM (dx|rx|ob) GROUP BY/.test(x.sql)); assert.strictEqual(q.length, 3);
  const fixed = sql => Object.values(require('../case-scope').TEXT_COLS).flat().reduce((t, [, e]) => t.split(e).join(''), sql);   // V4 reads the source range and flag through the fixed expressions only
  for (const x of q) assert.ok(!/json_content|;/.test(fixed(x.sql)));
  assert.ok(!s.log.some(x => (x.params || []).includes('2020-06-01')), 'the since date is never sent to the database');
});
