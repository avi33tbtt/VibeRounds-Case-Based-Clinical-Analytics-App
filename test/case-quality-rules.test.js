'use strict';
// S34.31c1: rule C2 (comorbidity-burden, medication-safety) on the synthetic demo pack, and the registration. No database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const E = require('../case-analytics');
const DQ = require('../data-quality');
const R = require('../case-quality-rules');
const { ANALYTICS } = require('../case-catalog');
const { buildDemoPack } = require('../demo-pack');

function packMembers() {
  const p = buildDemoPack({ includeDm2Htn: true }), by = new Map();
  for (const e of p.bundle.entry) {
    const r = e.resource, id = r.resourceType === 'Patient' ? r.id : ((r.subject || r.patient || {}).reference || '').split('/')[1];
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(r);
  }
  return p.cases.map(c => ({ id: c.patientId, alias: c.alias, records: by.get(c.patientId) || [] }));
}
const quality = (id, mode, members) => DQ.withQuality({}, { ...R.RULES[id]({ mode }), members, asOf: '2026-01-02T00:00:00Z' }).quality;
const COUNTS = ['comorbidity-burden', 'medication-safety'];
const LISTS = ['case-snapshot', 'problem-list', 'medication-history', 'allergy-profile', 'encounter-history', 'lab-trends', 'what-changed', 'case-pathway'];
const MEASURES = ['dm2-hba1c-control', 'htn-bp-control', 'chronic-control'];
const TREATMENT = ['dm2-treatment', 'htn-treatment'];
const INPUTS = ['dm2-screening', 'dm2-safety', 'htn-safety', 'dm2-complications'];
const FOLLOW = ['htn-risk-followup', 'dm2-htn-bundle', 'ckd-staging'];
const SCREENING = ['care-gaps'];
const resultWith = q => ({ provider: 'p', runId: 'r', mode: 'v2', scope: { cases: ['a'], asOf: null }, sections: [], notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null }, quality: q });

test('the module self-test passes', () => R.selftest());

test('every rule belongs to an analytic that exists in the catalog, and server.js registers the rules', () => {
  const ids = new Set(ANALYTICS.map(a => a.id));
  for (const id of Object.keys(R.RULES)) assert.ok(ids.has(id), `${id} is not a catalog analytic`);
  assert.match(fs.readFileSync(require.resolve('../server.js'), 'utf8'), /require\('\.\/case-quality-rules'\)\.registerQualityRules\(app\.locals\.caseAnalytics\)/);
});

test('demo pack, coded mode: the text-only case has conditions and drugs with no code, the rest are usable', () => {
  const members = packMembers();
  for (const id of COUNTS) {
    const q = quality(id, 'v2', members);
    assert.ok(E.validateResult(resultWith(q)).ok, E.validateResult(resultWith(q)).errors.join('; '));
    assert.deepStrictEqual([q.population.total, q.population.eligible, q.output.denominator, q.output.coverage], [7, 7, 6, 0.857], id);
    assert.deepStrictEqual(q.output.excluded, [{ reason: 'missing', count: 1 }], id);
    const missing = Object.entries(q.refs).filter(([k]) => /\.missing$/.test(k)).flatMap(([, l]) => l);
    assert.ok(missing.length >= 1 && missing.every(x => /^syndemotextonly1-/.test(x.id)), `${id}: only the text-only case's records are missing a code: ${JSON.stringify(missing)}`);
  }
});

test('demo pack, dated mode: the case with no dates joins the text-only case as not usable', () => {
  const members = packMembers();
  for (const id of COUNTS) {
    const q = quality(id, 'v4', members);
    assert.ok(E.validateResult(resultWith(q)).ok);
    assert.deepStrictEqual([q.output.denominator, q.output.excluded], [5, [{ reason: 'missing', count: 2 }]], id);
    assert.strictEqual(quality(id, 'v5', members).output.denominator, 5, 'V5 uses the V4 rule');
    assert.strictEqual(quality(id, 'v3', members).output.denominator, 6, 'V3 uses the V2 rule');
  }
});

test('allergies are reported but do not limit the medication-safety denominator', () => {
  const q = quality('medication-safety', 'v2', packMembers());
  const al = q.elements.find(e => e.key === 'allergy');
  assert.ok(al.present >= 1 && al.noRecord >= 1 && al.present + al.noRecord === 7);
  assert.strictEqual(q.output.denominator, 6);
});

test('engine: a V4 run is computed from the real rule; an analytic with no rule says not-computed and reads nothing', async () => {
  const members = packMembers(), rows = [];
  for (const m of members) for (const r of m.records) rows.push({ resource_type: r.resourceType, patient_id: m.id, json_content: r });
  const log = [], client = {
    async query(sql, params) {
      log.push(sql);
      if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
      if (/resource_type, patient_id, json_content/.test(sql)) return { rows: rows.slice(0, 20000) };
      return { rows: [] };
    }, release() {},
  };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }), newRunId: () => 'r', now: () => Date.parse('2026-12-16T00:00:00Z') });
  eng.register({ id: 'comorbidity-burden', title: 'C', v3: async () => ({ sections: [] }), v4: async () => ({ sections: [] }) });
  eng.register({ id: 'other', title: 'O', v3: async () => ({ sections: [] }) });
  R.registerQualityRules(eng);
  const base = { scope: 'batch:demo', patientIds: members.slice(0, 2).map(m => m.id) };
  const v4 = await eng.run({ ...base, analyticId: 'comorbidity-burden', mode: 'v4', asOf: '2026-01-02' });
  assert.deepStrictEqual([v4.quality.status, v4.quality.population.total], ['computed', 2]);
  const reads = log.filter(s => /json_content/.test(s)).length;
  const other = await eng.run({ ...base, analyticId: 'other' });
  assert.strictEqual(other.quality.status, 'not-computed');
  assert.strictEqual(log.filter(s => /json_content/.test(s)).length, reads, 'no rule, no read');
});

test('list rules: every C1 analytic gives a valid record-unit quality on the demo pack, in each of its modes', () => {
  const A = require('../case-analytics'), members = packMembers();
  assert.deepStrictEqual(Object.keys(R.RULES).sort(), LISTS.concat(COUNTS, MEASURES, TREATMENT, INPUTS, FOLLOW, SCREENING).sort());
  for (const id of LISTS) {
    for (const mode of A.modesOf(ANALYTICS.find(a => a.id === id)).filter(m => m !== 'v1')) {
      const q = quality(id, mode, members), v = E.validateResult(resultWith(q));
      assert.ok(v.ok, `${id} ${mode}: ${v.errors.join('; ')}`);
      assert.ok(q.status === 'computed' && q.population.unit === 'record' && q.population.total > 0, `${id} ${mode}`);
      assert.ok(q.output.denominator > 0 && q.output.denominator <= q.population.eligible, `${id} ${mode}`);
    }
  }
});

test('disease measures on the demo pack: only cases with the disease are eligible', () => {
  const members = packMembers();
  for (const id of MEASURES) {
    for (const mode of ['v2', 'v4']) {
      const q = quality(id, mode, members), v = E.validateResult(resultWith(q));
      assert.ok(v.ok, v.errors.join('; '));
      assert.strictEqual(q.population.unit, 'case');
      assert.ok(q.population.eligible > 0 && q.population.excluded > 0 && q.output.denominator > 0, `${id} ${mode} ${JSON.stringify(q.population)}`);
      console.log(id, mode, q.population.eligible, q.output.denominator);
    }
  }
});

test('a result in another unit or none is not usable, and V4 needs a date', () => {
  const sub = { subject: { reference: 'Patient/p1' } };
  const dm = { resourceType: 'Condition', id: 'c1', ...sub, code: { coding: [{ system: 'http://snomed.info/sct', code: require('../terminology').CONDITIONS.diabetes.code }] } };
  const a1c = (unit, extra) => ({ resourceType: 'Observation', id: 'o1', status: 'final', ...sub, code: { coding: [{ system: 'http://loinc.org', code: '4548-4' }] }, valueQuantity: { value: 7, unit }, ...extra });
  const run = (mode, o) => quality('dm2-hba1c-control', mode, [{ id: 'p1', records: [dm, o] }]).output.denominator;
  assert.strictEqual(run('v2', a1c('%')), 1);
  assert.strictEqual(run('v2', a1c('mmol/mol')), 0);
  assert.strictEqual(run('v2', a1c(undefined)), 0);
  assert.strictEqual(run('v4', a1c('%')), 0);
  assert.strictEqual(run('v4', a1c('%', { effectiveDateTime: '2025-06-01' })), 1);
});

test('chronic-control: a case needs only the measures of its own conditions', () => {
  const { MEASURES: list } = require('../case-catalog'), sub = { subject: { reference: 'Patient/p1' } };
  const dm = list.find(m => m.key === 'diabetes_hba1c');
  const cond = { resourceType: 'Condition', id: 'c1', ...sub, code: { coding: [{ system: 'http://snomed.info/sct', code: dm.cond.code }] } };
  const obs = { resourceType: 'Observation', id: 'o1', status: 'final', ...sub, code: { coding: [{ system: 'http://loinc.org', code: dm.lab.code }] }, valueQuantity: { value: 7, unit: dm.lab.unit } };
  const q = quality('chronic-control', 'v2', [{ id: 'p1', records: [cond, obs] }, { id: 'p2', records: [] }]);
  assert.ok(E.validateResult(resultWith(q)).ok, E.validateResult(resultWith(q)).errors.join('; '));
  assert.deepStrictEqual([q.population.eligible, q.output.denominator, q.output.excluded], [1, 1, []]);
  assert.deepStrictEqual(q.elements.map(e => [e.present, e.notApplicable]).sort(), [[0, 1], [0, 1], [1, 0]]);
});

test('treatment rules on the demo pack; lab results are reported only with thresholds on and never exclude', () => {
  const members = packMembers();
  for (const id of TREATMENT) {
    for (const mode of ['v2', 'v4']) {
      const q = quality(id, mode, members), v = E.validateResult(resultWith(q));
      assert.ok(v.ok, v.errors.join('; '));
      assert.ok(q.population.eligible > 0 && q.population.excluded > 0 && q.output.denominator > 0, `${id} ${mode}`);
      assert.deepStrictEqual(q.elements.map(e => e.key), ['drug']);
      console.log(id, mode, q.population.eligible, q.output.denominator);
    }
    const on = R.RULES[id]({ mode: 'v4', params: { demoThresholds: true } });
    assert.ok(on.elements.length > 1 && on.elements.slice(1).every(e => e.required === false), id);
    const q = DQ.withQuality({}, { ...on, members, asOf: '2026-01-02T00:00:00Z' }).quality;
    assert.strictEqual(q.output.denominator, quality(id, 'v4', members).output.denominator, id);
  }
});

test('screening, safety and complications on the demo pack: only drugs can exclude, and only for safety', () => {
  const members = packMembers();
  for (const id of INPUTS) {
    for (const mode of ['v2', 'v4']) {
      const q = quality(id, mode, members), v = E.validateResult(resultWith(q));
      assert.ok(v.ok, `${id} ${mode}: ${v.errors.join('; ')}`);
      assert.ok(q.population.eligible > 0 && q.population.excluded > 0 && q.output.denominator > 0, `${id} ${mode}`);
      if (!id.endsWith('safety')) assert.strictEqual(q.output.denominator, q.population.eligible, `${id} ${mode}`);
      console.log(id, mode, q.population.eligible, q.output.denominator, q.elements.map(e => `${e.key}=${e.present}`).join(' '));
    }
  }
});

test('follow-up, bundle and CKD staging: eligibility, required elements and V1', () => {
  const members = packMembers();
  for (const id of ['htn-risk-followup', 'dm2-htn-bundle', 'ckd-staging']) {
    assert.ok(R.RULES[id]({ mode: 'v1' }).notComputed, `${id} V1`);
    for (const mode of ['v2', 'v4']) {
      const q = quality(id, mode, members), v = E.validateResult(resultWith(q));
      assert.ok(v.ok, `${id} ${mode}: ${v.errors.join('; ')}`);
      console.log(id, mode, q.population.eligible, q.output.denominator, q.elements.map(e => `${e.key}=${e.present}`).join(' '));
    }
  }
  const required = id => R.RULES[id]({ mode: 'v4' }).elements.filter(e => e.required).map(e => e.key);
  assert.deepStrictEqual([required('htn-risk-followup'), required('dm2-htn-bundle'), required('ckd-staging')], [[], ['drug'], ['egfr']]);
  const sub = { subject: { reference: 'Patient/p1' } };
  const cond = code => ({ resourceType: 'Condition', id: `c${code}`, ...sub, code: { coding: [{ system: 'http://snomed.info/sct', code }] } });
  const { CONDITION, HTN, CKD } = require('../case-dm-htn');
  const both = [{ id: 'p1', records: [cond(CONDITION.dm2.snomed), cond(HTN.snomed)] }, { id: 'p2', records: [cond(HTN.snomed)] }];
  assert.strictEqual(quality('dm2-htn-bundle', 'v2', both).population.eligible, 1);
  const k = quality('ckd-staging', 'v2', [{ id: 'p1', records: [cond(CKD.snomed)] }]);
  assert.deepStrictEqual([k.population.eligible, k.output.denominator], [1, 0]);
});

test('care-gaps: age and sex decide eligibility; a missing fact is unresolved; no record never excludes', () => {
  const patient = (id, extra) => ({ id, records: [{ resourceType: 'Patient', id, ...extra }] });
  const members = [patient('p1', { gender: 'female', birthDate: '1966-01-01' }), patient('p2', { gender: 'female', birthDate: '2020-01-01' }), patient('p3', {})];
  for (const mode of ['v2', 'v3', 'v4', 'v5']) {
    const q = DQ.withQuality({}, { ...R.RULES['care-gaps']({ mode, asOf: '2026-01-01' }), members, asOf: '2026-01-01T23:59:59Z' }).quality;
    assert.ok(E.validateResult(resultWith(q)).ok, E.validateResult(resultWith(q)).errors.join('; '));
    assert.deepStrictEqual([q.population.eligible, q.population.excluded, q.population.unresolved, q.output.denominator], [1, 1, 1, 1], mode);
  }
  assert.ok(R.RULES['care-gaps']({ mode: 'v1' }).notComputed);
});
