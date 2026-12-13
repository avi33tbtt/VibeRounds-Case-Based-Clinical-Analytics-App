'use strict';
// Row L16: readmission and risk flags. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const F = require('../case-flags');
const T = require('../terminology');
const { audit } = require('../security');

function setup(rows = []) {
  const calls = [], routes = {};
  const pool = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: /information_schema/.test(sql) ? [{ suffix: 'demo' }] : rows }; } };
  F.register({ locals: { logger: {} }, post: (p, f) => { routes[p] = f; } }, { pool });
  const call = async body => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes['/api/case-flags']({ body }, res); return out; };
  return { call, calls };
}

test('bad input is refused before any query; unknown batch is 404', async () => {
  const { call, calls } = setup();
  for (const b of [{}, { scope: 'batch:demo', patientIds: ['p1'], asOf: '2026-02-30' }, { scope: 'batch:demo', patientIds: ['p1'], lookbackDays: 5 }, { scope: 'batch:demo', patientIds: ['p1'], readmitDays: 0 }]) assert.strictEqual((await call(b)).status, 400);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual((await call({ scope: 'batch:other', patientIds: ['p1'] })).status, 404);
});

test('readmission factors: after asOf left out, duplicates once, undated counted', () => {
  const o = F.parseOptions({ asOf: '2026-06-30' }).opts;
  const a = { cls: 'IMP', s: '2026-06-10', e: '2026-06-12' };
  const r = F.readmissionFactors([a, a, { cls: 'EMER', s: '2026-07-05', e: null }, { cls: 'EMER', s: null, e: null }], o);
  assert.deepStrictEqual(r.factors.map(f => f.id), ['recent_discharge']); assert.strictEqual(r.undated, 1);
});

test('route: flags list factors, no score, values only in parameters', async () => {
  const dm = String(T.CONDITIONS.diabetes.code), htn = String(T.CONDITIONS.hypertension.code);
  const { call, calls } = setup([
    { kind: 'dx', patient_id: 'p1', code: dm, code_system: T.SYSTEMS.snomed }, { kind: 'dx', patient_id: 'p1', code: htn, code_system: null },
    { kind: 'rx', patient_id: 'p1', code: String(T.MEDICATIONS.warfarin.code) }, { kind: 'rx', patient_id: 'p1', code: String(T.MEDICATIONS.aspirin.code) },
    { kind: 'en', patient_id: 'p1', code: 'EMER', s: '2026-06-01', e: null }]);
  const r = await call({ scope: 'batch:demo', patientIds: ['p1', 'p2'], asOf: '2026-06-30' });
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.demo, true);
  const [a, b] = r.body.cases;
  assert.deepStrictEqual(a.flags.map(f => f.id), ['readmission', 'medication_pairs', 'multimorbidity']);
  assert.ok(a.flags.every(f => f.factors.length && !('score' in f))); assert.deepStrictEqual(b.flags, []);
  assert.ok(calls.slice(1).every(c => !c.sql.includes("'p1'")));
});

test('audit: phi.view', () => {
  const a = audit.pure.classify('POST', '/api/case-flags'); assert.ok(a && a.action === 'phi.view');
});
