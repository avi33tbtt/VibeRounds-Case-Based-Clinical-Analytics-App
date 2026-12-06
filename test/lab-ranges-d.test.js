'use strict';
// Reference ranges, CASE app, tasks D1 and D2. D1: optional unit conversion (off by default, judging only). D2: ranges as CSV (routes with a stub pool). No database.
const test = require('node:test');
const assert = require('node:assert');
const LR = require('../lab-ranges');
const CAT = require('../case-catalog');
const RR = require('../range-routes');

const mkRes = () => { const r = { code: 200, body: null, text: null, headers: {}, status(c) { r.code = c; return r; }, json(b) { r.body = b; return r; }, set(k, v) { r.headers[k] = v; return r; }, send(t) { r.text = t; return r; } }; return r; };
function setup() {
  const routes = {}, log = [], app = { locals: {}, get: (p, h) => { routes['GET ' + p] = h; }, post: (p, h) => { routes['POST ' + p] = h; }, delete: (p, h) => { routes['DELETE ' + p] = h; } };
  RR.clearRangeCache(); RR.register(app, { pool: { query: async (sql, args) => { log.push([sql, args]); return { rows: [], rowCount: 0 }; } } });
  return { routes, log };
}

test('D1: rangeFor converts only when the config switch is on', () => {
  const row = { code: '2339-0', unit: 'mmol/L' };
  assert.strictEqual(CAT.rangeFor(row, {}, { labRanges: { ranges: [], useDemo: true } }).source, 'no range');
  const r = CAT.rangeFor(row, {}, { labRanges: { ranges: [], useDemo: true, useConvert: true } });
  assert.deepStrictEqual([r.source, r.convertedFrom, r.unit], ['demo default', 'mmol/L', 'mg/dL']);
  assert.strictEqual(LR.judge(7.0, r, 'mmol/L'), 'high');
});

test('D1: the settings route takes useConvert and rejects non-booleans', async () => {
  const { routes, log } = setup();
  let r = mkRes(); await routes['POST /api/lab-ranges/settings']({ body: { useConvert: true } }, r);
  assert.strictEqual(r.code, 200); assert.strictEqual(r.body.useConvert, true); assert.deepStrictEqual(log[0][1], ['lab_ranges_convert', 'true']);
  for (const body of [{}, { useConvert: 'yes' }, { useDemo: 1 }, null]) { r = mkRes(); await routes['POST /api/lab-ranges/settings']({ body }, r); assert.strictEqual(r.code, 400); }
});

test('D2: import previews without writing, refuses invalid files, saves valid ones in one statement', async () => {
  const { routes, log } = setup(), good = 'code,unit,low,high\n718-7,g/dL,12,17.5\n4548-4,%,4,5.6\n', badCsv = good + '2339-0,mg/dL,9,3\n';
  let r = mkRes(); await routes['POST /api/lab-ranges/import']({ body: { csv: good } }, r);
  assert.deepStrictEqual([r.code, r.body.saved, r.body.summary.add, r.body.summary.invalid], [200, false, 2, 0]); assert.ok(!log.some(l => /^\s*INSERT INTO lab_ranges/.test(l[0])), 'preview writes nothing');
  r = mkRes(); await routes['POST /api/lab-ranges/import']({ body: { csv: badCsv, save: true } }, r);
  assert.strictEqual(r.code, 400); assert.strictEqual(r.body.summary.invalid, 1); assert.ok(!log.some(l => /^\s*INSERT INTO lab_ranges/.test(l[0])), 'nothing is saved when a row is invalid');
  r = mkRes(); await routes['POST /api/lab-ranges/import']({ body: { csv: good, save: true, reviewedBy: 'Dr A' } }, r);
  const ins = log.filter(l => /INSERT INTO lab_ranges/.test(l[0])); assert.strictEqual(r.body.saved, true); assert.strictEqual(ins.length, 1);
  assert.deepStrictEqual(ins[0][1][0], ['718-7', '4548-4']); assert.strictEqual(ins[0][1][8], 'Dr A');
  for (const body of [null, {}, { csv: 5 }, { csv: good, save: 'yes' }, { csv: '' }]) { r = mkRes(); await routes['POST /api/lab-ranges/import']({ body }, r); assert.strictEqual(r.code, 400); }
});

test('D2: export gives a CSV file', async () => {
  const { routes } = setup(), r = mkRes(); await routes['GET /api/lab-ranges/export.csv']({ query: { demo: '1' } }, r);
  assert.ok(r.text.startsWith('code,unit,low,high,sex,age_min,age_max,note') && r.text.includes('4548-4')); assert.ok(/text\/csv/.test(r.headers['Content-Type']));
});
