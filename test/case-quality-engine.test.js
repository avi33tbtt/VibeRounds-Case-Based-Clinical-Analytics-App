'use strict';
// S34.31b: the engine adds a `quality` object to every result, on the server, in the run's own read-only transaction. A recording stub stands in for the pool (no PostgreSQL).
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');

const obs = (id, extra) => ({ resourceType: 'Observation', id, status: 'final', subject: { reference: 'Patient/p1' }, code: { coding: [{ system: 'http://loinc.org', code: '4548-4' }] }, effectiveDateTime: '2025-06-01T09:00:00Z', valueQuantity: { value: 7.1, unit: '%' }, ...extra });
function stubPool({ rows = [], failQuality = false } = {}) {
  const log = [], rel = [];
  const client = {
    async query(sql, params) {
      log.push({ sql, params });
      if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
      if (/resource_type, patient_id, json_content/.test(sql)) { if (failQuality) throw new Error('boom'); return { rows }; }
      return { rows: [{ n: 3 }] };
    },
    release(err) { rel.push(err || null); },
  };
  return { log, rel, pool: { async connect() { return client; } } };
}
const dummy = { id: 'dummy', title: 'Dummy', v3: async () => ({ sections: [{ id: 's', title: 'Rows', kind: 'table', cols: ['n'], rows: [[1]] }] }) };
const rule = () => ({ unit: 'patient', eligible: () => 'yes', elements: [{ key: 'hba1c', label: 'HbA1c', resource: 'Observation', codes: ['4548-4'], needs: ['value', 'date', 'code'], required: true }] });
const mk = (o = {}, eo = {}, withRule = true) => {
  const s = stubPool(o), eng = E.createEngine({ getPool: () => s.pool, newRunId: () => 'run-1', now: () => Date.parse('2026-12-16T00:00:00Z'), ...eo });
  eng.register(dummy);
  if (withRule) eng.setQualityRule('dummy', rule);
  return { ...s, eng };
};
const req = (x = {}) => ({ analyticId: 'dummy', scope: 'batch:demo', patientIds: ['p1', 'p2'], asOf: '2026-01-31', ...x });
const rows = [
  { resource_type: 'Observation', patient_id: 'p1', json_content: obs('o1', { note: [{ text: 'Name: Jane Roe' }] }) },
  { resource_type: 'Observation', patient_id: 'p2', json_content: obs('o2', { valueQuantity: { unit: '%' } }) },
];

test('with a rule: quality is computed on the server, inside the read-only transaction, before the rollback', async () => {
  const { eng, log } = mk({ rows });
  const r = await eng.run(req());
  const sql = log.map(l => l.sql), at = sql.findIndex(x => /resource_type, patient_id, json_content/.test(x));
  assert.ok(at > sql.indexOf('BEGIN READ ONLY') && at < sql.lastIndexOf('ROLLBACK'));
  assert.deepStrictEqual(log[at].params, [['p1', 'p2'], 20001]);
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const q = r.quality;
  assert.deepStrictEqual([q.status, q.population.total, q.population.eligible], ['computed', 2, 2]);
  assert.deepStrictEqual([q.elements[0].present, q.elements[0].missing], [1, 1]);
  assert.deepStrictEqual(q.output, { denominator: 1, excluded: [{ reason: 'missing', count: 1 }], coverage: 0.5 });
  assert.deepStrictEqual(q.refs['hba1c.missing'], [{ resource: 'Observation', id: 'o2' }]);
  assert.ok(!JSON.stringify(r).includes('Jane Roe'), 'no record text leaves in the result');
  assert.ok(!JSON.stringify(q).includes('json_content'));
});

test('without a rule: not-computed with a reason, and no extra query is run', async () => {
  const { eng, log } = mk({ rows }, {}, false);
  const r = await eng.run(req());
  assert.deepStrictEqual(r.quality, { version: 1, status: 'not-computed', reason: 'no data quality rule for this output' });
  assert.ok(!log.some(l => /json_content/.test(l.sql)));
  assert.ok(E.validateResult(r).ok);
});

test('too many records: not-computed, no sampling', async () => {
  const many = Array.from({ length: 20001 }, (_, i) => ({ resource_type: 'Observation', patient_id: 'p1', json_content: obs('x' + i) }));
  const r = await mk({ rows: many }).eng.run(req());
  assert.strictEqual(r.quality.status, 'not-computed');
  assert.match(r.quality.reason, /not sampled/);
});

test('a failing quality read or a failing rule never fails the analytic', async () => {
  const a = await mk({ failQuality: true }).eng.run(req());
  assert.deepStrictEqual([a.sections.length, a.quality.status], [1, 'not-computed']);
  const m = mk({ rows });
  m.eng.setQualityRule('dummy', () => { throw new Error('bad rule'); });
  const b = await m.eng.run(req());
  assert.deepStrictEqual([b.sections.length, b.quality.status], [1, 'not-computed']);
  const c = mk({ rows });
  c.eng.setQualityRule('dummy', () => ({ unit: 'patient', eligible: () => 'maybe', elements: rule().elements }));
  assert.strictEqual((await c.eng.run(req())).quality.status, 'not-computed');
});

test('quality is cached with the result', async () => {
  const cache = E.createResultCache();
  const { eng, log } = mk({ rows }, { cache });
  const a = await eng.run(req()), b = await eng.run(req());
  assert.deepStrictEqual([a.cached, b.cached], [false, true]);
  assert.deepStrictEqual(b.quality, a.quality);
  assert.strictEqual(log.filter(l => /json_content/.test(l.sql)).length, 1, 'the records are read once');
});

test('no asOf: the engine clock is passed in, so a future date is judged against it', async () => {
  const future = [{ resource_type: 'Observation', patient_id: 'p1', json_content: obs('o1', { effectiveDateTime: '2027-01-01' }) }];
  const r = await mk({ rows: future }).eng.run(req({ asOf: null }));
  assert.strictEqual(r.quality.elements[0].invalid, 1);
});

test('validateResult refuses a quality object that does not add up, or numbers on a not-computed one', () => {
  const base = { provider: 'p', runId: 'r', mode: 'v2', scope: { cases: ['p1'], asOf: null }, sections: [], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  const good = { version: 1, status: 'computed', reason: null, population: { unit: 'patient', total: 1, eligible: 1, excluded: 0, unresolved: 0, coverage: 1 },
    elements: [{ key: 'k', label: 'K', present: 1, missing: 0, unknown: 0, notAssessed: 0, invalid: 0, conflicting: 0, notApplicable: 0, noRecord: 0, duplicated: 0 }], output: { denominator: 1, excluded: [], coverage: 1 }, refs: {} };
  assert.ok(E.validateResult({ ...base, quality: good }).ok);
  const bads = [
    { ...good, population: { ...good.population, total: 5 } }, { ...good, elements: [{ ...good.elements[0], present: 0 }] }, { ...good, output: { ...good.output, denominator: 2 } },
    { ...good, refs: { k: Array.from({ length: 51 }, () => ({ resource: 'Observation', id: 'a' })) } }, { ...good, version: 2 },
    { version: 1, status: 'not-computed', reason: 'x', population: good.population }, { version: 1, status: 'not-computed' }, { version: 1, status: 'maybe' }, 'text',
  ];
  for (const q of bads) assert.ok(!E.validateResult({ ...base, quality: q }).ok, JSON.stringify(q).slice(0, 80));
});

test('setQualityRule needs an id and a function', () => {
  const { eng } = mk();
  assert.throws(() => eng.setQualityRule('x'), /setQualityRule/);
  assert.throws(() => eng.setQualityRule(1, () => ({})), /setQualityRule/);
});

test('a rule that says { notComputed } gives not-computed with its reason and no record is read', async () => {
  const m = mk({ rows });
  m.eng.setQualityRule('dummy', () => ({ notComputed: 'this mode has no check' }));
  const r = await m.eng.run(req());
  assert.deepStrictEqual(r.quality, { version: 1, status: 'not-computed', reason: 'this mode has no check' });
  assert.ok(!m.log.some(l => /json_content/.test(l.sql)));
  assert.ok(E.validateResult(r).ok);
});

test('record unit: validateResult wants a total on every element and counts that add up to it', () => {
  const base = { provider: 'p', runId: 'r', mode: 'v2', scope: { cases: ['p1'], asOf: null }, sections: [], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } };
  const row = (o = {}) => ({ key: 'k', label: 'K', present: 2, missing: 1, unknown: 0, notAssessed: 0, invalid: 0, conflicting: 0, notApplicable: 0, noRecord: 0, duplicated: 1, total: 3, ...o });
  const good = { version: 1, status: 'computed', reason: null, population: { unit: 'record', total: 5, eligible: 5, excluded: 0, unresolved: 0, coverage: 1 }, elements: [row(), row({ key: 'j', present: 2, missing: 0, total: 2 })], output: { denominator: 4, excluded: [{ reason: 'missing', count: 1 }], coverage: 0.8 }, refs: {} };
  assert.ok(E.validateResult({ ...base, quality: good }).ok, E.validateResult({ ...base, quality: good }).errors.join('; '));
  for (const q of [{ ...good, elements: [row({ present: 1 })] }, { ...good, elements: [row({ total: 9, present: 8 })] }, { ...good, elements: [row({ total: undefined })] }])
    assert.ok(!E.validateResult({ ...base, quality: q }).ok, JSON.stringify(q.elements[0]));
  // a case-unit element with a total that does not equal eligible is still allowed only if it adds up and is not above eligible
  assert.ok(!E.validateResult({ ...base, quality: { ...good, population: { ...good.population, unit: 'case' }, elements: [row({ total: 6, present: 5 })] } }).ok);
});

test('record unit through the engine: a list analytic counts its records', async () => {
  const m = mk({ rows });
  m.eng.setQualityRule('dummy', () => ({ unit: 'record', eligible: () => 'yes', elements: [{ key: 'obs', label: 'Results', resource: 'Observation', needs: ['value', 'date', 'code'], required: true }] }));
  const r = await m.eng.run(req());
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual([r.quality.population.unit, r.quality.population.total, r.quality.elements[0].total, r.quality.output.denominator], ['record', 2, 2, 1]);
});
