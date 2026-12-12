'use strict';
// Checks for row IR12c: the charts a disease profile lists are validated, and each one is checked against what the analytic really returns.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');
const T = require('../terminology');
const { validateProfile, loadProfiles } = require('../disease-profile');

const all = loadProfiles(), by = k => all.find(p => p.key === k);
const copy = k => JSON.parse(JSON.stringify(by(k)));
const quiet = [{ patient_id: 'p1' }, { patient_id: 'p2' }];
const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
function stub(rows) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: quiet };
    const k = keyOf(sql); return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
const lab = (code, unit, v, d) => ({ patient_id: 'p1', code, code_system: T.SYSTEMS.loinc, unit, v, n: 1, ...(d ? { d } : {}) });
// One small data set that makes every listed chart appear, in V2 (no dates) and V4 (dated, before the as-of date).
const ROWS = {
  V2: { ob2: [lab(T.LABS.hba1c.code, '%', 7.4)], bp2: [lab(T.LABS.sbp.code, 'mm[Hg]', 150), lab(T.LABS.dbp.code, 'mm[Hg]', 90)] },
  V4: { ob4: [lab(T.LABS.hba1c.code, '%', 7.4, '2024-01-01'), lab(T.LABS.hba1c.code, '%', 7.1, '2024-05-01')],
    bp4: ['2024-01-01', '2024-03-01'].flatMap(d => [lab(T.LABS.sbp.code, 'mm[Hg]', 150, d), lab(T.LABS.dbp.code, 'mm[Hg]', 90, d)]),
    ck4: [lab(T.LABS.egfr.code, T.LABS.egfr.unit, 50, '2024-01-01'), lab(T.LABS.egfr.code, T.LABS.egfr.unit, 42, '2024-05-01')],
    bu4: Object.values({ e: [T.LABS.egfr.code, T.LABS.egfr.unit], u: ['9318-7', 'mg/g'], k: ['2823-3', 'mmol/L'], b: [T.LABS.bmi.code, T.LABS.bmi.unit], w: [T.LABS.weight.code, T.LABS.weight.unit] }).map(([c, u]) => lab(c, u, 50, '2024-02-01')) },
};

test('every chart of every profile is returned by its analytic in its mode, with the same kind, unit and paired table', async () => {
  for (const p of all) for (const c of p.charts) {
    const r = await stub(ROWS[c.mode]).run({ analyticId: c.analytic, scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: c.mode.toLowerCase(), asOf: '2024-07-01' });
    assert.ok(E.validateResult(r).ok, `${p.key} ${c.id}: ${E.validateResult(r).errors.join('; ')}`);
    const s = r.sections.find(x => x.id === c.id);
    assert.ok(s, `${p.key}: ${c.analytic} ${c.mode} returns no section ${c.id}`);
    assert.strictEqual(s.kind, 'series'); assert.strictEqual(s.chart, c.chart, c.id); assert.strictEqual(s.pairedWith, c.pairedWith, c.id);
    assert.strictEqual(s.unit, c.unit, `${p.key} ${c.id}: unit`);
    assert.ok(r.sections.some(x => x.id === c.pairedWith && x.kind === 'table'), `${c.id}: paired table ${c.pairedWith} is missing`);
    assert.match([s.title, s.xLabel, s.yLabel].join(' '), new RegExp(c.value, 'i'), `${p.key} ${c.id}: value`);
  }
});

test('the charts a profile lists are all the charts its analytics return (none left out, none extra) in V2 and V4', async () => {
  for (const p of all) for (const mode of ['V2', 'V4']) for (const a of [...new Set(p.charts.filter(c => c.mode === mode).map(c => c.analytic))]) {
    const r = await stub(ROWS[mode]).run({ analyticId: a, scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: mode.toLowerCase(), asOf: '2024-07-01' });
    const returned = r.sections.filter(s => s.kind === 'series').map(s => s.id).sort();
    assert.deepStrictEqual(p.charts.filter(c => c.analytic === a && c.mode === mode).map(c => c.id).sort(), returned, `${p.key} ${a} ${mode}`);
  }
});

test('profiles hold no V1 chart and no verdict: a line needs V4, a bar V2, and a threshold, goal or band field is refused', () => {
  assert.ok(all.every(p => p.charts.every(c => (c.chart === 'line') === (c.mode === 'V4') && c.mode !== 'V1')));
  const cases = [c => { c.mode = 'V1'; }, c => { c.chart = 'bar'; }, c => { c.mode = 'V2'; }, c => { c.goal = 7; }, c => { c.band = 'demo'; }, c => { c.unit = ''; },
    c => { c.value = 7; }, c => { c.pairedWith = 'other'; }, c => { c.id = 'Bad Id'; }, c => { c.analytic = 'htn-bp-control'; }, c => { c.chart = 'pie'; }];
  for (const change of cases) { const p = copy('dm2'); change(p.charts[0]); assert.strictEqual(validateProfile(p).ok, false, String(change)); }
});

test('charts must be a non-empty list without repeats', () => {
  for (const change of [p => { delete p.charts; }, p => { p.charts = []; }, p => { p.charts.push(p.charts[0]); }, p => { p.charts = {}; }]) {
    const p = copy('dm2'); change(p); assert.strictEqual(validateProfile(p).ok, false, String(change));
  }
});

test('each profile lists the units apart: no chart mixes units, and the bundle charts have one unit each', () => {
  const units = by('dm2-htn').charts.filter(c => c.analytic === 'dm2-htn-bundle').map(c => c.unit);
  assert.strictEqual(new Set(units).size, units.length);
  assert.deepStrictEqual(by('dm2').charts.map(c => c.unit), ['%', '%']);
});
