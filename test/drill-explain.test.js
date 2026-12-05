'use strict';
// IMPROVE_PLAN D04: `explain` (rule, used, excluded, searched) on derived tables. Counts and plain text only; no record values. Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');
const T = require('../terminology');

const P = [{ patient_id: 'p1', gender: 'female', age_years: 60 }];
const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
function stub(rows = {}) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: P.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: P };
    const k = keyOf(sql); return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
const run = async (analyticId, mode, rows) => { const r = await stub(rows).run({ analyticId, scope: 'batch:demo', patientIds: ['p1'], mode, asOf: '2024-07-01' }); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); return r; };
const sec = (r, id) => r.sections.find(s => s.id === id);
const plain = e => assert.ok(!/\d{4}-\d{2}-\d{2}.*\d{4}-\d{2}-\d{2}/.test(JSON.stringify({ ...e, searched: { ...e.searched, to: null } })), 'no record dates in the text');

test('validator: explain must be a rule with counts and short text', () => {
  const res = x => ({ provider: 'case-analytics', runId: 'r', mode: 'v4', scope: { cases: ['p1'] }, sections: [{ id: 't', title: 'T', kind: 'table', cols: ['Case'], rows: [['p1']], ...x }], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
  const errs = x => E.validateResult(res(x)).errors.filter(e => /explain/.test(e));
  assert.deepStrictEqual(errs({ explain: { rule: 'r', used: 2, excluded: [{ count: 1, reason: 'x' }], searched: { types: ['Procedure'], codes: ['1'], to: '2024-01-01' } } }), []);
  for (const bad of [{ rule: '' }, { rule: 'r', used: -1 }, { rule: 'r', excluded: [{ count: 'a', reason: 'x' }] }, { rule: 'r', searched: { types: 'Procedure' } }, 'text']) assert.ok(errs({ explain: bad }).length, JSON.stringify(bad));
});

test('per-case summary tables explain that they hold counts; V3/V5 are left alone', async () => {
  for (const [id, mode] of [['case-snapshot', 'v1'], ['case-snapshot', 'v2'], ['problem-list', 'v4'], ['encounter-history', 'v4']]) {
    const e = sec(await run(id, mode), 'overview').explain;
    assert.ok(e && /count/.test(e.rule) && e.searched.types.length, `${id} ${mode}`); plain(e);
    assert.strictEqual('to' in e.searched, mode === 'v4', `${id} ${mode}: the as-of date is named in V4 only`);
  }
});

test('care gaps say what was searched for an absence; V2 names the codes, V1 names none', async () => {
  const codes = Object.values(T.SCREENINGS).map(d => String(T.PROCEDURES[d.proc].code));
  const v4 = sec(await run('care-gaps', 'v4'), 'screenings').explain;
  assert.deepStrictEqual(v4.searched.types, ['Procedure']); assert.deepStrictEqual(v4.searched.codes, codes); assert.strictEqual(v4.searched.to, '2024-07-01');
  assert.ok(/not found in the data/.test(v4.rule));
  assert.strictEqual(sec(await run('care-gaps', 'v1'), 'screenings').explain.searched.codes, undefined);
});

test('data quality explains each table, and the dated one names the as-of date', async () => {
  const r = await run('data-quality', 'v4');
  for (const id of ['overview', 'domains', 'years']) assert.ok(sec(r, id).explain && sec(r, id).explain.searched.types.includes('Observation'), id);
  assert.strictEqual(sec(r, 'years').explain.searched.to, '2024-07-01');
});

test('HbA1c and blood pressure V1 and V2 explain their detail tables: rows used, records left out, codes searched', async () => {
  const ob = (o = {}) => ({ patient_id: 'p1', code: T.LABS.hba1c.code, code_system: T.SYSTEMS.loinc, unit: '%', v: 7, n: 3, ids: ['a'], ...o });
  const h = sec(await run('dm2-hba1c-control', 'v2', { ob2: [ob(), ob({ v: 8, n: 1 }), ob({ unit: 'mmol/mol', n: 2 })] }), 'detail').explain;
  assert.strictEqual(h.used, 4); assert.deepStrictEqual(h.excluded, [{ count: 2, reason: 'in another unit or without a number (not read)' }]); assert.deepStrictEqual(h.searched.codes, ['4548-4']);
  for (const [id, mode] of [['dm2-hba1c-control', 'v1'], ['htn-bp-control', 'v1'], ['htn-bp-control', 'v2']]) { const e = sec(await run(id, mode), 'detail').explain; assert.ok(e && e.rule && e.searched.to === null, `${id} ${mode}`); }
});
