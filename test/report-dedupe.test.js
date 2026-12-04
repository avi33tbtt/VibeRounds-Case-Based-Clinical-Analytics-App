'use strict';
// Checks for row IR8a: the combined report does not repeat the snapshot's problem and drug tables.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../template-runner');

const load = k => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'templates', k + '.json'), 'utf8'));
const table = id => ({ id, title: id, kind: 'table', cols: ['Case'], rows: [['c1']] });
const OUT = { 'case-snapshot': ['overview', 'problems', 'drugs', 'allergies'], 'problem-list': ['overview', 'problems'], 'medication-history': ['overview', 'drugs'] };
async function make(key, off = []) {
  const t = load(key), readiness = t.steps.map(s => ({ id: s.analytic, offered: true, ok: !off.includes(s.analytic), reasons: ['off'] }));
  return R.runTemplateResult(t, { mode: 'v2', ctx: {}, readiness, cases: ['c1'], run: async q => ({ sections: (OUT[q.analyticId] || []).map(table), notes: [], evidence: [] }) });
}
const ids = (r, step) => r.sections.filter(s => s.id.startsWith(`s${step}-`)).map(s => s.id.slice(3));
const stepOf = (key, a) => load(key).steps.findIndex(s => s.analytic === a) + 1;
const K = 'dm2-htn-cardiometabolic', snap = r => ids(r, stepOf(K, 'case-snapshot'));
const left = r => r.notes.filter(n => /left out of the snapshot/.test(n));

test('combined report: the snapshot keeps overview and allergies; problems and drugs appear once, with a note', async () => {
  const r = await make(K);
  assert.deepStrictEqual(snap(r), ['overview', 'allergies']);
  assert.deepStrictEqual(ids(r, stepOf(K, 'problem-list')), ['overview', 'problems']);
  assert.strictEqual(left(r).length, 1); assert.match(left(r)[0], /problem and drug tables/);
});

test('a table is kept when the step that repeats it did not run', async () => {
  const r = await make(K, ['medication-history']);
  assert.deepStrictEqual(snap(r), ['overview', 'drugs', 'allergies']); assert.match(left(r)[0], /^The problem table is left out/);
  const both = await make(K, ['medication-history', 'problem-list']);
  assert.deepStrictEqual(snap(both), ['overview', 'problems', 'drugs', 'allergies']); assert.strictEqual(left(both).length, 0);
});

test('other templates are unchanged', async () => {
  const r = await make('diabetes');
  assert.deepStrictEqual(ids(r, 1), OUT['case-snapshot']); assert.strictEqual(left(r).length, 0);
});
