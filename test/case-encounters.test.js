'use strict';
// Checks for row D5a1: case-catalog.js, analytic 6 "Encounter history", V2 (class codes as stored, no dates). V1 and V4 come in later rows. Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');

const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const en = (id, cls, n = 1) => ({ patient_id: id, cls, n });

function stub({ p = P, rows = [] } = {}) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/ FROM en GROUP BY patient_id, NULLIF/.test(sql)) return { rows };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'encounter-history', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });

test('registered in V2 only for now; V1 and V4 are refused with 400', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'encounter-history');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v2']);
  for (const mode of ['v1', 'v4']) await assert.rejects(stub().eng.run(req({ mode })), e => e.status === 400 && e.code === 'MODE_NOT_OFFERED', mode);
});

test('V2 counts encounters per class code as stored, counts records without a class, gives no class names and ignores other cases', async () => {
  const s = stub({ rows: [en('p1', null, 4), en('p1', 'AMB', 3), en('p1', 'EMER'), en('p1', 'IMP', 2), en('outsider', 'AMB', 9)] });
  const r = await s.eng.run(req()); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; '));
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'classes']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 10, 3, 4], ['p2', 0, 0, 0]]);
  assert.deepStrictEqual(r.sections[1].rows, [['p1', 'AMB', 3], ['p1', 'EMER', 1], ['p1', 'IMP', 2]]);
  assert.ok(r.notes.includes('p1: 4 encounter record(s) have no class code, so V2 counts them but cannot list a class for them.'));
  assert.match(r.notes[0], /^V2 uses the encounter class code only.*no names.*no length of stay.*no readmission flag/);
  assert.ok(!JSON.stringify(r).includes('outsider') && !/ambulatory|emergency|inpatient/i.test(JSON.stringify(r.sections)), 'no invented class names');
});

test('the V2 query reads no date, text or raw FHIR; missing cases and more than 2000 rows are reported', async () => {
  const s = stub({ p: [], rows: Array.from({ length: 2001 }, (_, i) => en('p1', 'C' + String(i).padStart(4, '0'))) });
  const r = await s.eng.run(req({ patientIds: ['p1'] }));
  assert.strictEqual(r.sections[1].rows.length, 2000); assert.ok(r.notes.includes('Only the first 2000 encounter rows are listed; more exist.')); assert.ok(r.notes.includes('p1: not found in this scope.'));
  const q = s.log.find(x => / FROM en GROUP BY patient_id, NULLIF/.test(x.sql)).sql; assert.ok(!/_date|json_content|display|note/.test(q.slice(q.lastIndexOf(') SELECT '))));
});
