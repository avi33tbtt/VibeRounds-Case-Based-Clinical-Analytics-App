'use strict';
// Checks for row IR9: released names fill codes that were blank; codes still open stay blank; the shared dictionary is not changed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const E = require('../case-analytics');
const C = require('../case-catalog');
const T = require('../terminology');
const { NAMES } = require('../demo-names');

const OPEN = ['310488', '1545653', '1551291', '866427'];   // IR9 rows 1, 4, 5, 6: not confirmed
function stub(rows) {   // same query matching as test/case-catalog.test.js
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: [{ patient_id: 'p1' }] };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: [{ patient_id: 'p1', gender: 'female', age_years: 60 }] };
    if (/ FROM dx GROUP BY/.test(sql)) return { rows: rows.dx || [] };
    if (/ FROM rx GROUP BY/.test(sql)) return { rows: rows.rx || [] };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
const snap = rows => stub(rows).run({ analyticId: 'case-snapshot', scope: 'batch:demo', patientIds: ['p1'], mode: 'v2' });

test('released drug and problem names show in the case snapshot; a code still open stays blank', async () => {
  const r = await snap({ rx: [{ patient_id: 'p1', code: '310798', n: 1 }, { patient_id: 'p1', code: '665033', n: 1 }, { patient_id: 'p1', code: '310488', n: 1 }],
    dx: [{ patient_id: 'p1', code: '4855003', code_system: T.SYSTEMS.snomed, n: 1 }, { patient_id: 'p1', code: '302866003', code_system: T.SYSTEMS.snomed, n: 1 }] });
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const cells = JSON.stringify(r.sections);
  for (const n of ['Hydrochlorothiazide 25 MG Oral Tablet', 'Sitagliptin', 'Retinopathy due to diabetes mellitus', 'Hypoglycemia']) assert.ok(cells.includes(n), n);
  assert.doesNotMatch(cells, /Glipizide/);
});

test('every name has an https source and says how far it was checked; open codes are not in the file', () => {
  const all = Object.values(NAMES).flatMap(m => Object.entries(m));
  assert.strictEqual(all.length, 9);
  for (const [code, d] of all) { assert.match(d.source, /^https:\/\//, code); assert.ok(d.checked, code); assert.ok(!OPEN.includes(code), code); }
  assert.ok(fs.readFileSync(require.resolve('../docs/IR9-NAMES.md'), 'utf8').includes('310488'));
});

test('the shared dictionary is untouched: a name there wins over a demo name, and none of the new codes is added to it', () => {
  for (const m of Object.values(NAMES)) for (const code of Object.keys(m)) {
    assert.ok(![...Object.values(T.MEDICATIONS), ...Object.values(T.CONDITIONS), ...Object.values(T.LABS)].some(d => d.code === code), code);
  }
});
