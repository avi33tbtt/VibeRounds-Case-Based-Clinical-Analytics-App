'use strict';
// Checks for row E2a: template-runner.js (parameters from the case context, readiness check, running the steps of one mode). No database; the engine is a stub.
const test = require('node:test');
const assert = require('node:assert');
const R = require('../template-runner');

const KNOWN = new Map([['problem-list', ['v1', 'v2', 'v4']], ['lab-trends', ['v1', 'v2', 'v4']], ['what-changed', ['v4']]]);
const step = (analytic, params = {}, modes = ['v1', 'v2', 'v4'], optional = false) => ({ analytic, params, modes, optional });
const tpl = (steps, extra = {}) => ({ key: 't', title: 'T', status: 'starter', appliesWhen: { conditions: [], minData: [] }, steps, layout: [], narrative: [], ...extra });
const ready = (...ids) => ids.map(id => ({ id, title: id, offered: true, ok: true, ready: 2, total: 2, reasons: [] }));
const plan = (t, o) => R.planSteps(t, o, KNOWN);
const stub = (calls = [], fail = {}) => async r => { calls.push(r); if (fail[r.analyticId]) throw fail[r.analyticId]; return { sections: [{ id: 'overview' }], analytic: r.analyticId }; };

test('references: asOf, indexEvent and window.NAME are filled in anywhere in the params; other text is left alone; the input is not changed', () => {
  const p = { a: '{asOf}', b: ['{window.days}', 'plain', '{indexEvent}'], c: { d: '{window.label}', e: 'since {asOf}', f: 7, g: null, h: true } };
  const before = JSON.stringify(p);
  const r = R.resolveParams(p, { asOf: '2026-01-31', indexEvent: 'admission', window: { days: 30, label: 'x' } });
  assert.deepStrictEqual(r.params, { a: '2026-01-31', b: [30, 'plain', 'admission'], c: { d: 'x', e: 'since {asOf}', f: 7, g: null, h: true } });
  assert.deepStrictEqual([r.unset, r.unknown], [[], []]); assert.strictEqual(JSON.stringify(p), before);
  assert.strictEqual(R.resolveParams({ n: '{window.days}' }, { window: { days: 0 } }).params.n, 0, 'a number 0 is a value');
});

test('references: a value that is not set, null or empty is reported once; an unknown name is reported as unknown', () => {
  const r = R.resolveParams({ a: '{asOf}', b: '{asOf}', c: '{window.x}', d: '{indexEvent}', e: '{nope}', f: '{window.}', g: '{a.b.c}' }, { asOf: null, indexEvent: '', window: {} });
  assert.deepStrictEqual(r.unset, ['asOf', 'window.x', 'indexEvent']); assert.deepStrictEqual(r.unknown, ['nope']);
  assert.deepStrictEqual(R.resolveParams({ a: '{asOf}' }, undefined).unset, ['asOf'], 'no context at all');
  assert.deepStrictEqual(R.resolveParams({ a: '{window.toString}' }, { window: {} }).unset, ['window.toString'], 'inherited names are not values');
});

test('plan: a ready step runs with resolved params; each way of being skipped has its own code and reason', () => {
  const t = tpl([step('problem-list'), step('lab-trends', {}, ['v4']), step('what-changed', { since: '{window.since}' }, ['v4'], true), step('problem-list', { x: '{bogus}' })]);
  const rd = [{ id: 'problem-list', offered: true, ok: true, reasons: [] }, { id: 'what-changed', offered: true, ok: true, reasons: [] }];
  const p = plan(t, { mode: 'v2', ctx: {}, readiness: rd });
  assert.deepStrictEqual(p.map(x => [x.status, x.code]), [['run', null], ['skip', 'step-not-set-for-mode'], ['skip', 'step-not-set-for-mode'], ['skip', 'unknown-reference']]);
  assert.match(p[1].reasons[0], /Step 2 \(lab-trends\) is not set to run in V2/); assert.match(p[3].reasons[0], /\{bogus\}/);
  const q = plan(t, { mode: 'v4', ctx: { window: { since: '2020-01-01' } }, readiness: [...rd, { id: 'lab-trends', offered: false, ok: false, reasons: ['Lab trends is not offered in V4.'] }] });
  assert.deepStrictEqual(q.map(x => x.code), [null, 'not-offered', null, 'unknown-reference']); assert.deepStrictEqual(q[2].params, { since: '2020-01-01' });
  assert.deepStrictEqual(q[1].reasons, ['Lab trends is not offered in V4.']);
  const m = plan(t, { mode: 'v4', ctx: {}, readiness: rd }); assert.strictEqual(m[2].code, 'missing-context'); assert.match(m[2].reasons[0], /needs window\.since from the case context, and it is not set/);
  assert.strictEqual(m[1].code, 'no-readiness', 'no readiness entry: not run, not guessed');
});

test('plan: not ready for every case means skipped with the readiness reasons; ready for all means run', () => {
  const t = tpl([step('problem-list'), step('lab-trends')]);
  const rd = [{ id: 'problem-list', offered: true, ok: false, ready: 1, total: 2, reasons: ['1 of 2 case(s) have no coded problems, so V2 cannot run for them.'] }, { id: 'lab-trends', offered: true, ok: true, ready: 2, total: 2, reasons: [] }];
  const p = plan(t, { mode: 'v2', readiness: rd });
  assert.deepStrictEqual(p.map(x => x.status), ['skip', 'run']); assert.strictEqual(p[0].code, 'not-ready'); assert.match(p[0].reasons[0], /1 of 2 case\(s\) have no coded problems/);
  assert.deepStrictEqual(plan(t, { mode: 'v2', readiness: [{ id: 'problem-list', offered: true, ok: false }, ...ready('lab-trends')] })[0].reasons.length, 1, 'a default reason is given');
});

test('plan refuses what it should not guess at: invalid template, draft, bad mode, readiness missing', () => {
  const rd = ready('problem-list');
  assert.throws(() => plan({ key: 'x' }, { mode: 'v2', readiness: rd }), /invalid template/);
  assert.throws(() => plan(tpl([step('nope')]), { mode: 'v2', readiness: rd }), /invalid template/);
  assert.throws(() => plan(tpl([step('problem-list')], { status: 'draft' }), { mode: 'v2', readiness: rd }), /draft template cannot run until a person marks it reviewed/);
  assert.doesNotThrow(() => plan(tpl([step('problem-list')], { status: 'reviewed' }), { mode: 'v2', readiness: rd }));
  for (const mode of ['v3', 'V2', undefined, 'v5']) assert.throws(() => plan(tpl([step('problem-list')]), { mode, readiness: rd }), /mode must be one of/);
  assert.throws(() => plan(tpl([step('problem-list')]), { mode: 'v2' }), /readiness must be the list/);
});

test('run: steps run in order with mode, as-of date and resolved params; skipped steps are carried with their reasons and never called', async () => {
  const calls = [], t = tpl([step('problem-list'), step('lab-trends', {}, ['v4']), step('what-changed', { since: '{window.since}' }, ['v4'], true)]);
  const out = await R.runTemplate(t, { mode: 'v4', ctx: { asOf: '2026-03-01', window: { since: '2024-01-01' } }, readiness: [...ready('problem-list', 'what-changed'), { id: 'lab-trends', offered: true, ok: false, reasons: ['no labs'] }], run: stub(calls) }, KNOWN);
  assert.deepStrictEqual(out.map(s => [s.index, s.status, s.code]), [[0, 'done', null], [1, 'skipped', 'not-ready'], [2, 'done', null]]);
  assert.deepStrictEqual(calls, [{ analyticId: 'problem-list', mode: 'v4', asOf: '2026-03-01', params: {} }, { analyticId: 'what-changed', mode: 'v4', asOf: '2026-03-01', params: { since: '2024-01-01' } }]);
  assert.deepStrictEqual(out[1].reasons, ['no labs']); assert.strictEqual(out[1].result, null); assert.strictEqual(out[0].result.analytic, 'problem-list'); assert.strictEqual(out[2].optional, true);
  const none = []; await R.runTemplate(tpl([step('problem-list')]), { mode: 'v2', ctx: {}, readiness: ready('problem-list'), run: stub(none) }, KNOWN);
  assert.strictEqual(none[0].asOf, null, 'no as-of date is passed as null');
});

test('run: one failing step does not stop the rest; a server error shows no internals; a bad result is a failure', async () => {
  const t = tpl([step('problem-list'), step('lab-trends'), step('what-changed', {}, ['v4'])]), calls = [];
  const e400 = Object.assign(new Error('params.since is required.'), { status: 400, code: 'BAD_REQUEST' }), e500 = Object.assign(new Error('connection to 10.0.0.5 refused'), { status: 500 });
  const out = await R.runTemplate(t, { mode: 'v4', ctx: {}, readiness: ready('problem-list', 'lab-trends', 'what-changed'), run: stub(calls, { 'problem-list': e400, 'lab-trends': e500 }) }, KNOWN);
  assert.deepStrictEqual(out.map(s => s.status), ['failed', 'failed', 'done']); assert.strictEqual(calls.length, 3);
  assert.deepStrictEqual(out[0].reasons, ['params.since is required.']); assert.deepStrictEqual(out[1].reasons, ['The step failed; see the server log.']); assert.doesNotMatch(JSON.stringify(out), /10\.0\.0\.5/);
  for (const bad of [null, {}, { sections: 'x' }, 5]) assert.strictEqual((await R.runPlan(plan(tpl([step('problem-list')]), { mode: 'v2', readiness: ready('problem-list') }), async () => bad, { mode: 'v2' }))[0].status, 'failed');
  await assert.rejects(() => R.runPlan([], 'x', { mode: 'v2' }), /run must be a function/);
});

test('purity and size: no database, network or code evaluation in the runner, and --selftest passes', async () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'template-runner.js'), 'utf8');
  assert.doesNotMatch(src, /\beval\s*\(|new Function|require\(['"](fs|http|https|net|child_process|pg)['"]\)|\bfetch\(/);
  await assert.doesNotReject(() => R.selftest());
});

// Task 2.14: the DM2 / HTN templates run through the REAL engine and catalog on a generated `dm2-htn` cohort, at each coding level.
// No database: the engine gets a stub pool whose rows are only the HbA1c observations that the generated cohort CODES (LOINC 4548-4),
// so what the templates see depends on the coding level. Anything the cohort does not code is simply absent, as it would be in a real database.
const fs = require('node:fs'), path = require('node:path');
const E = require('../case-analytics'), C = require('../case-catalog'), D = require('../case-dm-htn'), TERM = require('../terminology'), SYN = require('../synthetic'), TP = require('../templates');

const NEW_KEYS = ['dm2-comprehensive', 'htn-comprehensive', 'dm2-htn-cardiometabolic'], WITH_HBA1C = ['dm2-comprehensive', 'dm2-htn-cardiometabolic'];  // the HTN-only template has no HbA1c step
const loadT = key => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'templates', key + '.json'), 'utf8'));
const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
function engineWith(ids, rows) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: ids.map(patient_id => ({ patient_id })) };
    const k = keyOf(sql); return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
const resources = b => b.bundle.entry.map(x => x.resource);
function cohort(coding) {
  const b = SYN.generateBundle({ profile: 'dm2-htn', coding, count: 4, years: 4, seed: 't214', endDate: '2026-01-31' });
  const ids = [...new Set(resources(b).filter(r => r.resourceType === 'Patient').map(p => p.id))];
  const hba1c = resources(b).filter(r => r.resourceType === 'Observation' && r.valueQuantity && r.code && r.code.coding && r.code.coding[0] && r.code.coding[0].code === '4548-4')
    .map(r => ({ patient_id: r.subject.reference.replace('Patient/', ''), unit: r.valueQuantity.unit, v: r.valueQuantity.value, d: (r.effectiveDateTime || '').slice(0, 10) }));
  const rows = { ob2: hba1c.map(x => ({ patient_id: x.patient_id, code: '4548-4', code_system: TERM.SYSTEMS.loinc, unit: x.unit, v: x.v, n: 1 })),
    ob4: hba1c.map(x => ({ patient_id: x.patient_id, code: '4548-4', code_system: TERM.SYSTEMS.loinc, unit: x.unit, v: x.v, d: x.d, n: 1 })) };
  return { ids, coded: hba1c.length, rows };
}
const readyAll = () => [...TP.knownAnalytics()].map(([id]) => ({ id, offered: true, ok: true }));
async function runOn(t, mode, c, ctx) {
  const eng = engineWith(c.ids, c.rows);
  const run = ({ analyticId, mode: m, asOf, params }) => eng.run({ analyticId, scope: 'batch:demo', patientIds: c.ids, mode: m, asOf, params });
  return R.runTemplateResult(t, { mode, ctx: ctx || (mode === 'v4' ? { asOf: '2026-01-31' } : {}), readiness: readyAll(), run, cases: c.ids });
}
const ranOf = r => { const m = r.notes.map(n => /ran in V\d: (\d+) of (\d+) step/.exec(n)).find(Boolean); return [Number(m[1]), Number(m[2])]; };
const hba1cOverview = r => r.sections.find(s => /-overview$/.test(s.id) && /Glycaemic control/.test(s.title));

test('2.14: the generated cohort differs by coding level in the way the tests below rely on', () => {
  const n = c => cohort(c).coded;
  assert.ok(n('full') > 0 && n('partial') > 0 && n('partial') <= n('full'), 'full and partial carry coded HbA1c');
  assert.strictEqual(n('none'), 0); assert.strictEqual(n('dx_only'), 0);
  assert.deepStrictEqual(cohort('full'), cohort('full'), 'same seed, same cohort');
});

test('2.14: each new template runs in V1, V2 and V4 on a fully coded dm2-htn cohort: required steps run, only what-changed is left out, none fails', async () => {
  const c = cohort('full'), steps = { 'dm2-comprehensive': 11, 'htn-comprehensive': 10, 'dm2-htn-cardiometabolic': 15 };
  for (const key of NEW_KEYS) for (const mode of ['v1', 'v2', 'v4']) {
    const r = await runOn(loadT(key), mode, c), [ran, total] = ranOf(r);
    assert.strictEqual(total, steps[key], `${key} ${mode}`); assert.strictEqual(ran, total - 1, `${key} ${mode}: only what-changed did not run`);
    assert.ok(E.validateResult(r).ok, `${key} ${mode}`);
    assert.ok(!r.notes.some(n => /required step\(s\) did not run/.test(n)), `${key} ${mode}`);
    const off = r.sections.find(s => s.id === 'steps-not-run'); assert.deepStrictEqual(off.rows.map(x => [x[1], x[3]]), [['what-changed', 'skipped']], `${key} ${mode}`);
  }
});

test('2.14: V4 with a since date also runs what-changed, so every step runs', async () => {
  const c = cohort('full');
  for (const key of NEW_KEYS) {
    const r = await runOn(loadT(key), 'v4', c, { asOf: '2026-01-31', window: { sinceDate: '2025-01-01' } }), [ran, total] = ranOf(r);
    assert.strictEqual(ran, total, key); assert.ok(!r.sections.some(s => s.id === 'steps-not-run'), key);
  }
});

test('2.14: full coding: the HbA1c step reads exactly the coded results of the cohort (V2) and gives a latest value and trend (V4)', async () => {
  const c = cohort('full');
  for (const key of WITH_HBA1C) {
    const v2 = hba1cOverview(await runOn(loadT(key), 'v2', c));
    assert.strictEqual(v2.rows.reduce((a, x) => a + x[2], 0), c.coded, key);
    assert.ok(v2.rows.some(x => x.at(-1) === 'coded results found'), key);
    const v4 = hba1cOverview(await runOn(loadT(key), 'v4', c));
    assert.ok(v4.rows.some(x => x.at(-1) === 'dated results found' && typeof x[4] === 'number'), key);
  }
});

test('2.14: partial coding: still runs everywhere, and the HbA1c step reads exactly what is still coded', async () => {
  const c = cohort('partial');
  for (const key of NEW_KEYS) for (const mode of ['v1', 'v2', 'v4']) assert.strictEqual(ranOf(await runOn(loadT(key), mode, c))[0] > 0, true, `${key} ${mode}`);
  assert.strictEqual(hba1cOverview(await runOn(loadT('dm2-comprehensive'), 'v2', c)).rows.reduce((a, x) => a + x[2], 0), c.coded);
});

for (const coding of ['none', 'dx_only']) {
  test(`2.14: coding "${coding}": nothing breaks, and every case says "not enough coded data" instead of a value (V2 and V4)`, async () => {
    const c = cohort(coding); assert.strictEqual(c.coded, 0);
    for (const key of NEW_KEYS) for (const mode of ['v1', 'v2', 'v4']) {
      const r = await runOn(loadT(key), mode, c), [ran, total] = ranOf(r);
      assert.strictEqual(ran, total - 1, `${key} ${mode}`); assert.ok(E.validateResult(r).ok, `${key} ${mode}`);
      if (mode === 'v1') continue;
      if (!WITH_HBA1C.includes(key)) { assert.strictEqual(hba1cOverview(r), undefined, key + ' has no HbA1c step'); continue; }
      const h = hba1cOverview(r);
      assert.strictEqual(h.rows.length, c.ids.length, `${key} ${mode}`);
      for (const row of h.rows) { assert.strictEqual(row.at(-1), D.NOT_ENOUGH, `${key} ${mode}`); assert.ok(row.slice(2, -1).every(x => x === null || x === 0), `${key} ${mode}: no invented value`); }
    }
  });
}
