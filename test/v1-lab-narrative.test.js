'use strict';
// Checks for row IR11b (option a): the V1 readers of HbA1c and blood pressure also read the narrative of a coded lab record, where the value is written.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');
const D = require('../case-dm-htn');

const quiet = [{ patient_id: 'p1' }, { patient_id: 'p2' }];
const keyOf = sql => Object.keys(D.SQL).filter(x => sql.endsWith(D.SQL[x])).sort((a, b) => D.SQL[b].length - D.SQL[a].length)[0];
function stub(rows = {}) {
  const client = { async query(sql) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: quiet };
    const k = keyOf(sql); return { rows: (k && rows[k]) || [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng); return eng;
}
const run = (id, rows) => stub(rows).run({ analyticId: id, scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v1' });
const overview = r => r.sections.find(s => s.id === 'overview');

test('the narrative is read before the display: it is the text that holds the value', () => {
  assert.match(D.SQL.obv1, /COALESCE\(NULLIF\(left\(btrim\(note\), 120\), ''\), NULLIF\(btrim\(display\), ''\)\)/);
  assert.doesNotMatch(D.SQL.obv1, /\$|json_content/);
});

test('HbA1c V1: a value written in the narrative of a coded lab record is read; a negated one is not', async () => {
  const r = await run('dm2-hba1c-control', { obv1: [{ patient_id: 'p1', label: 'Hemoglobin A1c: 7.4 %', n: 1 }, { patient_id: 'p1', label: 'Hemoglobin A1c', n: 1 }, { patient_id: 'p2', label: 'no hba1c 9', n: 1 }] });
  assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  const [p1, p2] = overview(r).rows;
  assert.deepStrictEqual([p1[2], p1[3], p1[4], p1[5]], [2, 1, 7.4, 7.4]);   // 2 records name HbA1c, 1 has a value
  assert.deepStrictEqual([p2[2], p2[3]], [0, 0]);
  assert.match(r.notes[0], /narrative/);
});

test('blood pressure V1: systolic and diastolic written in lab narratives are read', async () => {
  const r = await run('htn-bp-control', { dx1: [{ patient_id: 'p1', label: 'hypertension', n: 1 }], obv1: [{ patient_id: 'p1', label: 'Systolic blood pressure: 150 mm[Hg]', n: 1 }, { patient_id: 'p1', label: 'Diastolic blood pressure: 92 mm[Hg]', n: 1 }] });
  const row = overview(r).rows[0];
  assert.deepStrictEqual([row[3], row[4], row[5], row[6]], [150, 150, 92, 92]);
});

test('a record with no narrative still falls back to its display name (nothing is read as a value)', async () => {
  const r = await run('dm2-hba1c-control', { obv1: [{ patient_id: 'p1', label: 'Hemoglobin A1c', n: 3 }] });
  const row = overview(r).rows[0]; assert.deepStrictEqual([row[2], row[3]], [3, 0]); assert.strictEqual(row[7], 'not enough data in text');
});
