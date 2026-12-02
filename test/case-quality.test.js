'use strict';
// Checks for row D7a: case-catalog.js, analytic 13 "Data quality of the case", V2 (coding coverage, code systems). Stub pool only.
const test = require('node:test');
const assert = require('node:assert');
const E = require('../case-analytics');
const C = require('../case-catalog');

const P = [{ patient_id: 'p1', gender: 'female', age_years: 50 }, { patient_id: 'p2', gender: 'male', age_years: 60 }];
const SN = 'http://snomed.info/sct', LN = 'http://loinc.org';
const row = (id, sys, n, n_coded) => ({ patient_id: id, sys, n, n_coded });

function stub(by = {}, p = P) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    const m = /FROM (dx|ob|rx|pr|al|im) GROUP BY/.exec(sql); if (m) return { rows: by[m[1]] || [] };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const req = (o = {}) => ({ analyticId: 'data-quality', scope: 'batch:demo', patientIds: ['p1', 'p2'], mode: 'v2', ...o });
const tail = sql => sql.slice(sql.lastIndexOf(') SELECT patient_id') + 2);   // the query itself, after the scoped-views WITH clause
const run = async (s, o) => { const r = await s.eng.run(req(o)); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); return r; };

test('offered in V2 only for now (V1 and V4 come in D7c and D7b) and asks for the derived columns', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'data-quality');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v2']); assert.deepStrictEqual(a.text, ['v2']);
  for (const mode of ['v1', 'v4']) await assert.rejects(() => stub().eng.run(req({ mode })), e => e.status === 400 && /not offered in mode/i.test(e.message));
});

test('counts coded records per domain and splits systems into known, other and not stated', async () => {
  const s = stub({
    dx: [row('p1', SN, 5, 4), row('p1', 'http://hl7.org/fhir/sid/icd-10', 3, 3), row('p1', null, 2, 1), row('p1', 'urn:local', 1, 0)],
    ob: [row('p1', LN, 6, 6)], rx: [row('p1', null, 4, 3)], al: [row('p1', null, 1, 0)], im: [row('p1', null, 2, 2)], pr: [],
    ...{}
  });
  s.log.length = 0;
  const r = await run(s);
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'domains', 'systems']);
  const p1 = r.sections[1].rows.filter(x => x[0] === 'p1');
  assert.deepStrictEqual(p1, [
    ['p1', 'Problems', 11, 8, 3, 72.7, 4, 3, 1],
    ['p1', 'Observations', 6, 6, 0, 100, 6, 0, 0],
    ['p1', 'Medications', 4, 3, 1, 75, null, null, null],
    ['p1', 'Procedures', 0, 0, 0, null, null, null, null],
    ['p1', 'Allergies', 1, 0, 1, 0, 0, 0, 0],
    ['p1', 'Immunizations', 2, 2, 0, 100, null, null, null]
  ]);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 24, 19, 5, 79.2, 3], ['p2', 0, 0, 0, null, 0]]);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', 'Problems', 'http://hl7.org/fhir/sid/icd-10', 3]], 'a system with no coded record is not listed');
  assert.match(r.notes[0], /demo dictionary.*says nothing about whether the code itself is valid/);
});

test('whitespace-only codes and systems count as missing (the query trims), other cases are ignored, missing cases are reported', async () => {
  const s = stub({ dx: [row('outsider', SN, 9, 9), row('p1', SN, 1, 1)] }, [P[0]]);
  const r = await run(s, { patientIds: ['p1', 'ghost'] });
  assert.ok(!JSON.stringify(r).includes('outsider'));
  assert.ok(r.notes.includes('ghost: not found in this scope.'));
  const q = s.log.filter(x => /FROM (dx|ob|rx|pr|al|im) GROUP BY/.test(x.sql));
  assert.strictEqual(q.length, 6);
  for (const x of q) { assert.match(tail(x.sql), /NULLIF\(btrim\(/); assert.ok(!/json_content|;/.test(tail(x.sql))); }
});

test('no date and no text column is read, and more than 2000 rows are reported', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => row('p1', 'urn:s' + String(i).padStart(4, '0'), 1, 1));
  const s = stub({ dx: many });
  const r = await run(s);
  for (const x of s.log.filter(y => /FROM (dx|ob|rx|pr|al|im) GROUP BY/.test(y.sql))) assert.ok(!/date|display|note|status|json_content/i.test(tail(x.sql)), tail(x.sql));
  assert.ok(r.notes.some(n => /Only the first 2000 problems rows are listed; more exist\./.test(n)), r.notes.join(' | '));
  assert.strictEqual(r.sections[2].rows.length, 2000);
});
