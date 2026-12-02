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
const tail = sql => sql.slice(sql.lastIndexOf(') SELECT ') + 2);   // the query itself, after the scoped-views WITH clause
const run = async (s, o) => { const r = await s.eng.run(req(o)); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); return r; };

test('offered in V1, V2 and V4 and asks for the derived columns', async () => {
  const a = C.ANALYTICS.find(x => x.id === 'data-quality');
  assert.ok(a && E.validateAnalytic(a).ok); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']); assert.deepStrictEqual(a.text, ['v1', 'v2', 'v4']);
  for (const mode of ['v3', 'v5']) await assert.rejects(() => stub().eng.run(req({ mode })), e => e.status === 400);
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

// ---- D7b: V4 date quality ----
function stub4(by = {}, al = [], p = P) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    if (/FROM al GROUP BY patient_id, recorded_date/.test(sql)) return { rows: al };
    const m = /FROM (dx|ob|rx|pr|en|im) x GROUP BY/.exec(sql); if (m) return { rows: by[m[1]] || [] };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const yr = (id, y, n, o = {}) => ({ patient_id: id, yr: y, n, ancient: 0, future: 0, after_asof: 0, before_birth: 0, end_before: 0, ...o });
const run4 = async (s, o) => { const r = await s.eng.run(req({ mode: 'v4', ...o })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); return r; };

test('V4 counts dated, undated and unusable dates, impossible dates, as-of and years per record type', async () => {
  const s = stub4({
    dx: [yr('p1', '1850', 1, { ancient: 1 }), yr('p1', '2019', 3), yr('p1', '2022', 1, { after_asof: 1 }), yr('p1', null, 2)],
    ob: [yr('p1', '1960', 1, { before_birth: 1 })],
    en: [yr('p1', '2020', 4, { end_before: 1 }), yr('p1', '2021', 2)]
  }, [{ patient_id: 'p1', d: null, n: 1 }, { patient_id: 'p1', d: '2020-13-45', n: 2 }, { patient_id: 'p1', d: '2019-05-01', n: 3 }, { patient_id: 'p1', d: '1850-01-01', n: 1 }, { patient_id: 'p1', d: '2999-01-01', n: 1 }, { patient_id: 'p1', d: '2022-01-01', n: 1 }]);
  const r = await run4(s, { asOf: '2021-06-01' });
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'domains', 'years']);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 23, 18, 5, 78.3, 5], ['p2', 0, 0, 0, null, 0]]);
  assert.deepStrictEqual(r.sections[1].rows.filter(x => x[0] === 'p1'), [
    ['p1', 'Problems', 7, 5, 2, null, 71.4, 1, 0, 0, 1, null],
    ['p1', 'Observations', 1, 1, 0, null, 100, 0, 0, 1, 0, null],
    ['p1', 'Medications', 0, 0, 0, null, null, 0, 0, 0, 0, null],
    ['p1', 'Procedures', 0, 0, 0, null, null, 0, 0, 0, 0, null],
    ['p1', 'Encounters', 6, 6, 0, null, 100, 0, 0, 0, 0, 1],
    ['p1', 'Immunizations', 0, 0, 0, null, null, 0, 0, 0, 0, null],
    ['p1', 'Allergies', 9, 6, 1, 2, 66.7, 1, 1, null, 2, null]
  ]);
  assert.deepStrictEqual(r.sections[2].rows, [['p1', 'Problems', '1850', 1], ['p1', 'Problems', '2019', 3], ['p1', 'Problems', '2022', 1], ['p1', 'Observations', '1960', 1], ['p1', 'Encounters', '2020', 4], ['p1', 'Encounters', '2021', 2],
    ['p1', 'Allergies', '1850', 1], ['p1', 'Allergies', '2019', 3], ['p1', 'Allergies', '2022', 1], ['p1', 'Allergies', '2999', 1]]);
  assert.match(r.notes[0], /plain rules.*before 1900.*birth date.*counted apart, not called wrong/);
});

test('V4 with no as-of date counts nothing as after it; the query binds only the as-of date and reads no text, code or json', async () => {
  const s = stub4({ dx: [yr('p1', '2030', 2)] }, [{ patient_id: 'p1', d: '2020-01-01', n: 1 }]);
  const r = await run4(s);
  assert.strictEqual(r.sections[1].rows[0][10], 0); assert.strictEqual(r.sections[1].rows[6][10], 0);
  const q = s.log.filter(x => /FROM (dx|ob|rx|pr|en|im) x GROUP BY|FROM al GROUP BY patient_id, recorded_date/.test(x.sql));
  assert.strictEqual(q.length, 7);
  for (const x of q) { const t = tail(x.sql); assert.ok(!/json_content|;|display|note|code\b|substance/i.test(t.replace(/CURRENT_DATE/g, '')), t); assert.deepStrictEqual(x.params.slice(1), [null]); }
  for (const x of q.filter(y => / x GROUP BY/.test(y.sql))) assert.ok(/\$2::date IS NOT NULL AND/.test(x.sql) && /MIN\(b\.birth_date::date\)/.test(x.sql));
});

test('V4 ignores other cases and reports missing ones and more than 2000 year rows', async () => {
  const many = Array.from({ length: 2001 }, (_, i) => yr('p1', String(1000 + i), 1));
  const s = stub4({ dx: [...many, yr('outsider', '2020', 5)] }, [], [P[0]]);
  const r = await run4(s, { patientIds: ['p1', 'ghost'] });
  assert.ok(r.notes.includes('ghost: not found in this scope.') && r.notes.some(n => /Only the first 2000 problems rows are listed; more exist\./.test(n)));
  assert.ok(!JSON.stringify(r).includes('outsider'));
  assert.strictEqual(r.sections[2].rows.length, 2000);
});

// ---- D7c: V1 narrative coverage ----
function stub1(by = {}, p = P) {
  const log = [];
  const client = { async query(sql, params) {
    log.push({ sql, params });
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: p.map(r => ({ patient_id: r.patient_id })) };
    if (/ FROM p ORDER BY patient_id$/.test(sql)) return { rows: p };
    const m = /FROM (dx|ob|rx|pr|en) GROUP BY patient_id ORDER BY patient_id LIMIT/.exec(sql); if (m) return { rows: by[m[1]] || [] };
    return { rows: [] };
  }, release() {} };
  const eng = E.createEngine({ getPool: () => ({ connect: async () => client }) }); C.registerAll(eng);
  return { eng, log };
}
const tx = (id, n, name, note, both) => ({ patient_id: id, n, n_name: name, n_note: note, n_both: both });
const run1 = async (s, o) => { const r = await s.eng.run(req({ mode: 'v1', ...o })); assert.ok(E.validateResult(r).ok, E.validateResult(r).errors.join('; ')); return r; };

test('V1 counts names, narratives, both and neither per record type and rates five types', async () => {
  const s = stub1({ dx: [tx('p1', 10, 8, 4, 3)], ob: [tx('p1', 5, 5, 0, 0)], rx: [tx('p1', 2, 0, 0, 0)], en: [tx('p1', 4, 1, 3, 1), tx('outsider', 9, 9, 9, 9)] });
  const r = await run1(s);
  assert.deepStrictEqual(r.sections.map(x => x.id), ['overview', 'domains']);
  assert.deepStrictEqual(r.sections[1].rows.filter(x => x[0] === 'p1'), [
    ['p1', 'Problems', 10, 8, 4, 3, 1, 90],
    ['p1', 'Observations', 5, 5, 0, 0, 0, 100],
    ['p1', 'Medications', 2, 0, 0, 0, 2, 0],
    ['p1', 'Procedures', 0, 0, 0, 0, 0, null],
    ['p1', 'Encounters', 4, 1, 3, 1, 1, 75]
  ]);
  assert.deepStrictEqual(r.sections[0].rows, [['p1', 21, 14, 7, 4, 81], ['p2', 0, 0, 0, 0, null]]);
  assert.match(r.notes[0], /Allergy and immunization records have no text columns/);
  assert.ok(!JSON.stringify(r).includes('outsider'));
});

test('V1 shows counts only: no code, no date, no text; queries read just the two text columns', async () => {
  const s = stub1({ dx: [tx('p1', 1, 1, 1, 1)] });
  const r = await run1(s);
  assert.ok(!/code|date/i.test(JSON.stringify(r.sections.map(x => x.cols))), 'no code or date column');
  const q = s.log.filter(x => /GROUP BY patient_id ORDER BY patient_id LIMIT/.test(x.sql)); assert.strictEqual(q.length, 5);
  for (const x of q) { const t = tail(x.sql); assert.ok(!/json_content|;|_date|\bcode\b/i.test(t) && /display/.test(t) && /note/.test(t), t); }
  assert.ok(!s.log.some(x => /FROM (al|im) GROUP BY/.test(x.sql)), 'allergy and immunization are not read');
});

test('V1 reports missing cases and more than 2000 rows', async () => {
  const s = stub1({ dx: Array.from({ length: 2001 }, () => tx('p1', 1, 1, 0, 0)) }, [P[0]]);
  const r = await run1(s, { patientIds: ['p1', 'ghost'] });
  assert.ok(r.notes.includes('ghost: not found in this scope.') && r.notes.some(n => /Only the first 2000 problems rows are listed; more exist\./.test(n)));
});
