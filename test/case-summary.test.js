'use strict';
// Checks for row IR7: the summary at the top of the DM2, HTN and combined template reports.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../case-summary');
const R = require('../template-runner');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');

const load = k => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'templates', k + '.json'), 'utf8'));
function engine(rows) {
  const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: [{ patient_id: 'p1' }] };
    const k = keyOf(sql); return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
async function report(key, mode, rows, only) {
  const eng = engine(rows), t = load(key);
  const readiness = t.steps.map(s => ({ id: s.analytic, offered: true, ok: !only || only.includes(s.analytic), reasons: ['off'] }));
  return R.runTemplateResult(t, { mode, ctx: { asOf: '2024-07-01' }, readiness, cases: ['p1'], run: q => eng.run({ ...q, scope: 'batch:demo', patientIds: ['p1'] }) });
}
const ROWS = { bp4: [['8480-6', 150], ['8462-4', 95]].map(([code, v]) => ({ patient_id: 'p1', code, code_system: 'http://loinc.org', unit: 'mm[Hg]', d: '2024-05-01', v, n: 1 })) };
const sec = (r, id) => r.sections.find(s => s.id === id);

test('V4: the summary comes first, gives the latest value with its day, says what is missing and prompts for it', async () => {
  const r = await report('htn-comprehensive', 'v4', ROWS, ['htn-bp-control', 'htn-risk-followup']);
  assert.deepStrictEqual(r.sections.slice(0, 4).map(s => s.id), ['summary', 'glance', 'glance-prompts', 'glance-note']);
  const g = sec(r, 'glance').rows;
  assert.deepStrictEqual(g[0], ['p1', 'Blood pressure (mmHg)', '150/95', '2024-05-01', S.FOUND]);
  assert.deepStrictEqual(g.find(x => x[1] === 'eGFR'), ['p1', 'eGFR', null, null, S.NONE]);
  assert.ok(!g.some(x => /HbA1c/.test(x[1])), 'a hypertension report asks for no HbA1c');
  assert.ok(sec(r, 'glance-prompts').rows.some(x => /^eGFR: no usable record/.test(x[1])));
  assert.ok(!/goal|stage|high|low/i.test(JSON.stringify([g, sec(r, 'glance-prompts').rows])), 'nothing is judged');
});

test('a step that did not run is said so, not "missing"', async () => {
  const r = await report('dm2-htn-cardiometabolic', 'v4', ROWS, ['htn-bp-control']);
  assert.deepStrictEqual(sec(r, 'glance').rows.find(x => /HbA1c/.test(x[1])).slice(4), [S.NOT_RUN]);
});

test('V2 gives no values or days, only what each step found; other templates get no summary tables', async () => {
  const r = await report('dm2-comprehensive', 'v2', {});
  assert.ok(sec(r, 'glance').rows.length > 0 && sec(r, 'glance').rows.every(x => x[2] === null && x[3] === null));
  assert.strictEqual(sec(await report('generic', 'v2', {}, []), 'glance'), undefined);
});

test('care gaps are copied only when a step produced them', () => {
  const step = sections => [{ analytic: 'dm2-htn-bundle', status: 'done', result: { sections } }];
  const gaps = { id: 'gaps', kind: 'table', cols: ['Case', 'Priority', 'Gap', 'Basis'], rows: [['p1', 1, 'statin not recorded', 'x']] };
  assert.ok(S.glanceSections(step([gaps]), { mode: 'v4', cases: ['p1'], template: 'dm2-htn-cardiometabolic' })[1].rows.some(x => x[2] === 'care gaps (demo thresholds)'));
  assert.ok(!S.glanceSections(step([]), { mode: 'v4', cases: ['p1'], template: 'dm2-htn-cardiometabolic' })[1].rows.some(x => /demo/.test(x[2])));
});
