'use strict';
// Row C12: one file for the reference-range work as a whole: resolver order, the routes (stub pool), the report columns, and the docs. No database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const LR = require('../lab-ranges');
const CAT = require('../case-catalog');
const RR = require('../range-routes');
const R = require('../report');
const DEMO = 'demo default, not clinician reviewed';
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('resolver order: reviewer, range on the result, source flag, demo default, none; sex and age pick the most specific; a unit mismatch is not judged', () => {
  const ctx = { labRanges: { useDemo: true, ranges: [{ code: '718-7', unit: 'g/dL', sex: 'F', ageMin: 18, ageMax: null, low: 12, high: 15.5 }] } };
  const f = (row, p) => CAT.rangeFor({ code: '718-7', unit: 'g/dL', ...row }, p, ctx);
  assert.strictEqual(f({}, { sex: 'female', ageYears: 40 }).source, 'reviewer');
  assert.strictEqual(f({}, { sex: 'male', ageYears: 40 }).source, 'demo default', 'a women-only reviewer range does not apply to a man');
  assert.strictEqual(f({}, { sex: null, ageYears: null }).source, 'demo default', 'unknown sex and age: never guessed');
  assert.strictEqual(f({ ref_low: 1, ref_high: 2 }, { sex: 'male', ageYears: 40 }).source, 'source range');
  assert.strictEqual(f({ flag: 'H' }, { sex: 'male', ageYears: 40 }).source, 'source flag');
  assert.strictEqual(CAT.rangeFor({ code: 'NOPE', unit: 'x' }, {}, ctx).source, 'no range');
  assert.strictEqual(CAT.rangeFor({ code: '718-7', unit: 'g/dL' }, { sex: 'male', ageYears: 40 }, { labRanges: { ranges: [], useDemo: false } }).source, 'no range', 'demo off: nothing is invented');
  assert.strictEqual(LR.judge(5, f({ unit: 'mmol/L' }, { sex: 'female', ageYears: 40 }), 'mmol/L'), 'not judged');
  assert.strictEqual(f({ unit: 'mmol/L' }, { sex: 'female', ageYears: 40 }).unitMismatch, true);
  assert.strictEqual(LR.judge(11, f({}, { sex: 'female', ageYears: 40 }), 'g/dL'), 'low');
});

function fakeApp(rowsFor) {
  const h = {}, app = { locals: {}, get: (p, fn) => { h['GET ' + p] = fn; }, post: (p, fn) => { h['POST ' + p] = fn; }, delete: (p, fn) => { h['DELETE ' + p] = fn; } };
  const pool = { calls: [], async query(sql, params) { pool.calls.push({ sql, params }); return rowsFor(sql, params); } };
  RR.register(app, { pool });
  const call = async (key, { body, params, query } = {}) => { let out = { status: 200, json: null }; const res = { status(c) { out.status = c; return res; }, json(j) { out.json = j; return res; } }; await h[key]({ body, params: params || {}, query: query || {} }, res); return out; };
  return { call, pool };
}
const ROW = { id: 7, code: '718-7', unit: 'g/dL', sex: 'F', age_min: 18, age_max: null, low: '12', high: '15.5', label: null, note: null, reviewed_by: null, reviewed_at: null };

test('routes: list returns reviewer ranges and the demo rows; save validates and parameterises; delete and settings check their input', async () => {
  const { call, pool } = fakeApp(sql => (/FROM app_settings/.test(sql) ? { rows: [{ value: 'false' }] } : /FROM lab_ranges/.test(sql) ? { rows: [ROW] } : /INSERT INTO lab_ranges/.test(sql) ? { rows: [ROW] } : /DELETE/.test(sql) ? { rowCount: 0 } : { rows: [] }));
  let r = await call('GET /api/lab-ranges'); assert.strictEqual(r.json.useDemo, false); assert.strictEqual(r.json.ranges[0].appliesTo, 'women 18+'); assert.strictEqual(r.json.demo.length, LR.RANGE_SEED.length);
  r = await call('POST /api/lab-ranges', { body: { code: '718-7', unit: null, sex: 'F', low: 1, high: 2 } }); assert.strictEqual(r.status, 400, 'a sex needs a unit');
  r = await call('POST /api/lab-ranges', { body: { code: "718-7'; DROP TABLE lab_ranges;--", unit: 'g/dL', low: 1, high: 2 } }); assert.strictEqual(r.status, 400);
  const before = pool.calls.length;
  r = await call('POST /api/lab-ranges', { body: { code: '718-7', unit: 'g/dL', sex: 'F', ageMin: 18, low: 12, high: 15.5 } }); assert.strictEqual(r.json.success, true);
  const ins = pool.calls.slice(before).find(c => /INSERT INTO lab_ranges/.test(c.sql)); assert.ok(ins && !/718-7/.test(ins.sql) && ins.params[0] === '718-7', 'values travel as parameters');
  r = await call('DELETE /api/lab-ranges/:id', { params: { id: '1; DROP' } }); assert.strictEqual(r.status, 400);
  r = await call('DELETE /api/lab-ranges/:id', { params: { id: '99' } }); assert.strictEqual(r.status, 404);
  r = await call('POST /api/lab-ranges/settings', { body: { useDemo: 'yes' } }); assert.strictEqual(r.status, 400);
  r = await call('GET /api/lab-units', { query: { code: 'x y' } }); assert.strictEqual(r.status, 400);
});

test('report: Low and High carry a letter, a demo-default range source is tagged UNREVIEWED', () => {
  const doc = { provider: 'templates', runId: 'r', mode: 'v4', scope: { cases: ['batch:demo/p-one'], asOf: '2026-01-31' }, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
    sections: [{ id: 't', title: 'T', kind: 'table', cols: ['Case', 'Range source', 'Flag (last day)'], rows: [['p1', DEMO, 'Low']] }] };
  const h = R.toHtml(R.assembleReport(doc));
  assert.ok(h.includes('<b>L</b>Low') && /UNREVIEWED/i.test(h));
});

test('docs: the decisions, README, change log and tracker say what changed', () => {
  const d = read('DECISIONS.md'); assert.match(d, /\| CD-12 \|/); assert.match(d, /\| CD-13 \|/); assert.match(d, /CD-12[^\n]*supersedes[^\n]*CD-8|supersedes CD-8/);
  assert.match(read('README.md'), /Reference ranges/); assert.match(read('DECISIONS.md'), /CD-12/); assert.match(read('CASE_APP_PLAN_AND_TRACKER.md'), /\| C12 \|/);
});
