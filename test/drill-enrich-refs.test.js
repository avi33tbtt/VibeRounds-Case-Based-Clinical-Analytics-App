'use strict';
// Checks for D11a2 to D11a4: V3 and V5 results carry `enriched` (record references of the rows that used an approved decision), and only on the enriched tables.
// A stub pool answers the enriched views with made-up rows that carry `ids`; the source tables are left empty on purpose (their references are tested in drill-refs.test.js).
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');

const SN = 'http://snomed.info/sct', RX = 'http://www.nlm.nih.gov/research/umls/rxnorm', LN = 'http://loinc.org';
const mk = (code, sys, x = {}) => ({ patient_id: 'p1', code, code_system: sys, display: 'D' + code, n: 2, n_asof: 2, n_undated: 0, n_after: 0, first_date: '2020-01-01', last_date: '2020-02-01', recorded_date: '2020-01-01', d: '2020-01-01', v: 7.5, unit: '%', ids: ['i' + code + 'a', 'i' + code + 'b'], ...x });
const VIEW = { dx_e: [mk('44054006', SN), mk('38341003', SN)], rx_e: [mk('860975', RX), mk('855332', RX), mk('243670', RX), mk('308191', RX)], al_e: [mk('91936005', SN), mk('764146007', SN)], ob_e: [mk('4548-4', LN)], pr_e: [mk('71651007', SN)] };
function run(analyticId, mode) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: true }] };
    if (/count\(\*\)::int AS n, COALESCE\(max/.test(sql)) return { rows: [{ n: 1, t: 't' }] };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: [{ patient_id: 'p1', gender: 'female', age_years: 50 }] };
    const m = /FROM (dx|rx|al|ob|pr)_e\b/.exec(sql); return { rows: m ? VIEW[m[1] + '_e'] : [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return eng.run({ analyticId, scope: 'batch:demo', patientIds: ['p1'], mode, asOf: '2025-12-31' });
}
const WANT = { 'case-snapshot': { enriched: ['Condition', 'MedicationRequest', 'AllergyIntolerance'] }, 'problem-list': { enriched: ['Condition'] }, 'comorbidity-burden': { enriched: ['Condition'] },
  'medication-history': { enriched: ['MedicationRequest'] }, 'medication-safety': { 'enriched-pairs': ['MedicationRequest'], 'enriched-conflicts': ['MedicationRequest', 'AllergyIntolerance'] },
  'allergy-profile': { enriched: ['AllergyIntolerance'] }, 'lab-trends': { enriched: ['Observation'] }, 'chronic-control': { enriched: ['Condition', 'Observation'] }, 'care-gaps': { enriched: ['Procedure'] } };

for (const [id, want] of Object.entries(WANT)) for (const mode of ['v3', 'v5']) test(`${id} ${mode}: enriched rows list the records of their decisions (resource types ${[...new Set(Object.values(want).flat())].join(', ')}); the result stays valid`, async () => {
  const r = await run(id, mode), v = E.validateResult(r); assert.ok(v.ok, v.errors.join('; '));
  for (const [sec, types] of Object.entries(want)) {
    const s = r.sections.find(x => x.id === sec); assert.ok(s && s.enriched, `${sec} has an enriched list`); assert.strictEqual(s.enriched.length, s.rows.length);
    const seen = new Set(s.enriched.flat().map(x => x.resource)); for (const t of types) assert.ok(seen.has(t), `${sec} links ${t}`);
    assert.ok(s.enriched.flat().every(x => /^i[0-9a-z-]+[ab]$/.test(x.id) && x.id.length <= 64) && s.enriched.every(l => l.length <= 50));
    assert.strictEqual(s.drill, undefined, `${sec}: no drill on an enriched table`);
  }
  for (const s of r.sections.filter(x => x.kind === 'table' && !(x.id in want))) assert.strictEqual(s.enriched, undefined, `${s.id} is a source table: no enriched list`);
});

test('without ids in the rows (an older stub or database) no enriched list is made and the result is unchanged in shape', async () => {
  for (const k of Object.keys(VIEW)) VIEW[k] = VIEW[k].map(({ ids, ...r }) => r);
  try { const r = await run('problem-list', 'v3'); assert.ok(E.validateResult(r).ok); assert.ok(r.sections.every(s => s.enriched === undefined)); } finally { for (const k of Object.keys(VIEW)) VIEW[k] = VIEW[k].map(r => ({ ...r, ids: ['x'] })); }
});
