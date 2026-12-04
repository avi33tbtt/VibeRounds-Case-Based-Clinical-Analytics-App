// Demo case pack (tracker B3c): six named, deterministic synthetic patients, one per data profile.
// Each seed was picked once (by a search over 'demo-<profile>-N') so the patient really is rich or sparse in the
// way its profile promises; the seeds are pinned here so the pack never changes. Synthetic data only.
// Usage: const { buildDemoPack } = require('./demo-pack'); const { bundle, cases } = buildDemoPack();
const { generateBundle } = require('./synthetic');

const END_DATE = '2026-01-01';   // fixed, so the pack does not drift with the clock
const DEMO_CASES = [
  { alias: 'Demo Case 1 (default)',      profile: 'default',      n: 23, note: 'ordinary mix: coded, dated, 3 conditions, 1 allergy' },
  { alias: 'Demo Case 2 (rich chronic)', profile: 'rich-chronic', n: 18, note: 'many conditions, drugs, labs, with admissions' },
  { alias: 'Demo Case 3 (sparse)',       profile: 'sparse',       n: 6,  note: 'few records; most analytics will say not enough data' },
  { alias: 'Demo Case 4 (text only)',    profile: 'text-only',    n: 1,  note: 'narrative only, no codes (V1; needs enrichment for V3/V5)' },
  { alias: 'Demo Case 5 (inpatient)',    profile: 'inpatient',    n: 1,  note: 'admission with stay detail' },
  { alias: 'Demo Case 6 (no dates)',     profile: 'no-dates',     n: 2,  note: 'codes but no clinical dates (V2 only, no V4)' },
];
// Optional 7th case (plan task 2.15), NOT part of the default pack so the six pinned cases and every count that relies on them stay as they were.
// Seed picked once by a search over 'demo-dm2-htn-N' for a patient with both diseases coded, 15 HbA1c and 27 systolic BP readings,
// and seven drug classes (metformin, sulfonylurea, insulin, ACEi, thiazide, beta blocker, statin). Fully coded (the default coding level).
const DM2_HTN_CASE = { alias: 'Demo Case 7 (DM2 + HTN)', profile: 'dm2-htn', n: 8, note: 'type 2 diabetes and hypertension, fully coded, many labs and BP readings, 7 drug classes (opt-in)' };
for (const c of [...DEMO_CASES, DM2_HTN_CASE]) c.seed = `demo-${c.profile}-${c.n}`;

// buildDemoPack() is the six-case pack. buildDemoPack({ includeDm2Htn: true }) appends Demo Case 7 after them; the six are unchanged.
function buildDemoPack(opts = {}) {
  const entry = [], cases = [];
  for (const c of opts && opts.includeDm2Htn === true ? [...DEMO_CASES, DM2_HTN_CASE] : DEMO_CASES) {
    const r = generateBundle({ count: 1, seed: c.seed, endDate: END_DATE, profile: c.profile === 'default' ? undefined : c.profile, courseStatus: false });   // pinned pack: statuses as first built
    const pat = r.bundle.entry[0].resource;
    pat.name = [{ family: 'Demo', given: [c.alias] }];
    entry.push(...r.bundle.entry);
    cases.push({ alias: c.alias, profile: c.profile, seed: c.seed, patientId: pat.id, note: c.note, resources: r.bundle.entry.length });
  }
  return {
    bundle: { resourceType: 'Bundle', type: 'collection', meta: { tag: [{ code: 'synthetic', display: 'Synthetic data - not real patients' }] }, entry },
    cases,
  };
}

module.exports = { buildDemoPack, DEMO_CASES, DM2_HTN_CASE, END_DATE };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const a = buildDemoPack(), b = buildDemoPack();
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b), 'same pack twice');
  assert.strictEqual(a.cases.length, 6);
  assert.strictEqual(new Set(a.cases.map(c => c.patientId)).size, 6, 'six distinct patients');
  const ids = a.bundle.entry.map(e => e.resource.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'resource ids unique across the pack');
  const c = buildDemoPack({ includeDm2Htn: true });
  assert.strictEqual(c.cases.length, 7); assert.strictEqual(c.cases[6].profile, 'dm2-htn');
  assert.strictEqual(JSON.stringify(c.bundle.entry.slice(0, a.bundle.entry.length)), JSON.stringify(a.bundle.entry), 'the six pinned cases are unchanged when the 7th is added');
  assert.strictEqual(JSON.stringify(buildDemoPack({ includeDm2Htn: 'yes' })), JSON.stringify(a), 'only true switches it on');
  const ids2 = c.bundle.entry.map(e => e.resource.id); assert.strictEqual(new Set(ids2).size, ids2.length, 'resource ids unique with 7 cases');
  console.log('demo-pack.js self-test: all checks passed');
}
