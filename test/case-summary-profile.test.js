'use strict';
// Checks for row IR12b: the summary items come from the disease profiles, and the three reports read exactly as before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../case-summary');
const P = require('../disease-profile');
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
const BP = [['8480-6', 150], ['8462-4', 95]].map(([code, v]) => ({ patient_id: 'p1', code, code_system: 'http://loinc.org', unit: 'mm[Hg]', d: '2024-05-01', v, n: 1 }));
const glance = async (key, mode, extra = {}) => {
  const eng = engine(mode === 'v4' ? { bp4: BP, ...extra } : {}), t = load(key);
  const readiness = t.steps.map(s => ({ id: s.analytic, offered: true, ok: true, reasons: ['off'] }));
  const r = await R.runTemplateResult(t, { mode, ctx: { asOf: '2024-07-01' }, readiness, cases: ['p1'], run: q => eng.run({ ...q, scope: 'batch:demo', patientIds: ['p1'] }) });
  return r.sections.filter(s => /^glance/.test(s.id));
};

test('the three reports give the same summary tables as before the profiles (V2 and V4)', async () => {
  const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'case-summary-profile.golden.json'), 'utf8'));
  for (const key of ['dm2-comprehensive', 'htn-comprehensive', 'dm2-htn-cardiometabolic']) for (const mode of ['v2', 'v4'])
    assert.deepStrictEqual(JSON.parse(JSON.stringify(await glance(key, mode))), golden[`${key}/${mode}`], `${key} ${mode}`);
});

test('every V4 summary item is an item of the template profile, and no item comes from anywhere else', async () => {
  for (const p of P.loadProfiles()) {
    const names = new Set(p.summary.map(i => i.name));
    const extra = p.key === 'ckd' ? { egd4: [{ patient_id: 'p1', v: 44, d: '2024-05-01', id: 'e1' }], uc4: [{ patient_id: 'p1', v: 80, d: '2024-05-01', id: 'u1' }] } : {};
    const rows = (await glance(p.template, 'v4', extra))[0].rows;
    assert.ok(rows.length > 0 && rows.every(r => names.has(r[1])), p.key);
  }
});

test('a template with no profile gets no summary, even when it runs a trigger step', () => {
  const step = { analytic: 'htn-bp-control', status: 'done', result: { sections: [{ id: 'overview', kind: 'table', cols: ['Case', 'Latest day', 'Latest systolic', 'Latest diastolic'], rows: [['c1', '2024-01-01', 140, 90]] }] } };
  assert.deepStrictEqual(S.glanceSections([step], { mode: 'v4', cases: ['c1'], template: 'generic' }), []);
  assert.deepStrictEqual(S.glanceSections([step], { mode: 'v4', cases: ['c1'] }), []);
});
