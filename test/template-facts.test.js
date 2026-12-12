'use strict';
// Checks for row E4a1: template-routes.js, template loading and case facts.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { loadTemplates, caseFacts } = require('../template-routes');
const { checkFacts, suggestTemplates } = require('../templates');

const NAME = 'Name (demo dictionary)', COND = 'Condition (demo dictionary)';
const DQ = ['Case', 'Record type', 'Records', 'Dated', 'After as-of date'];
const sec = (id, cols, rows) => ({ sections: [{ id, cols, rows }] });
const stub = (calls = []) => ({ run: async r => {
  calls.push(r);
  if (r.analyticId === 'problem-list') return sec(r.mode === 'v4' ? 'chronology' : 'problems', ['Case', 'Code', NAME], [['a', '1', 'Diabetes mellitus type 2'], ['a', '2', null], ['b', '3', 'Asthma']]);
  if (r.analyticId === 'comorbidity-burden') return sec('conditions', ['Case', COND], [['a', 'Diabetes mellitus type 2'], ['b', 'Chronic kidney disease']]);
  return sec('domains', DQ, [['a', 'Problems', 3, 2, 1], ['a', 'Medications', 2, 2, 2], ['a', 'Observations', 4, 4, 0], ['a', 'Immunizations', 1, 1, 0]]);
} });

test('the shipped template files all load', () => {
  const r = loadTemplates();
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.templates.map(t => t.key), ['ckd', 'data-quality', 'diabetes', 'dm2-comprehensive', 'dm2-htn-cardiometabolic', 'fever', 'generic', 'htn-comprehensive', 'hypertension', 'medication-safety', 'post-admission']);
});

test('a bad file is reported and left out; the good one still loads', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const good = loadTemplates().templates.find(x => x.key === 'generic');
  const put = (f, v) => fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v));
  put('generic.json', good); put('broken.json', '{'); put('other.json', good); put('mine.json', { ...good, key: 'mine', status: 'draft' }); put('big.json', ' '.repeat(20001));
  const r = loadTemplates(dir);
  assert.deepStrictEqual(r.templates.map(x => x.key), ['generic']);
  assert.deepStrictEqual(r.errors.map(e => e.file), ['big.json', 'broken.json', 'mine.json', 'other.json']);
});

test('facts per case: names are merged without repeats, counts come per kind, every run requires the cases', async () => {
  const calls = [], r = await caseFacts({ engine: stub(calls), scope: 'batch:x', patientIds: ['a', 'b'] });
  assert.deepStrictEqual(calls.map(c => `${c.analyticId} ${c.mode}`), ['problem-list v2', 'comorbidity-burden v1', 'data-quality v4']);
  assert.ok(calls.every(c => c.requireCases === true && c.scope === 'batch:x'));
  const [a, b] = r.cases;
  assert.deepStrictEqual(a.facts.conditions, ['Diabetes mellitus type 2']);
  assert.deepStrictEqual(a.facts.data, { problems: 3, drugs: 2, allergies: 0, labs: 4, encounters: 0, procedures: 0, dates: 9 });
  assert.deepStrictEqual(b.facts.conditions, ['Asthma', 'Chronic kidney disease']);
  assert.ok(r.cases.every(c => checkFacts(c.facts).ok));
  assert.deepStrictEqual(suggestTemplates(loadTemplates().templates, a.facts).suggestions.map(s => s.key).slice(0, 4), ['diabetes', 'dm2-comprehensive', 'dm2-htn-cardiometabolic', 'medication-safety']);
});

test('with an as-of date: V4 problem list, later records are not counted, and the text limit is stated', async () => {
  const calls = [], [a] = (await caseFacts({ engine: stub(calls), scope: 'batch:x', patientIds: ['a'], asOf: '2026-01-01' })).cases;
  assert.strictEqual(calls[0].mode, 'v4'); assert.ok(calls.every(c => c.asOf === '2026-01-01'));
  assert.deepStrictEqual([a.facts.data.problems, a.facts.data.drugs, a.facts.data.dates], [2, 0, 6]);
  assert.match(a.notes.join(' '), /not cut at the as-of date/);
});

test('the columns read here exist in the real catalog analytics (empty database stub)', async () => {
  const found = new Map(); require('../case-catalog').registerAll({ register: a => found.set(a.id, a) });
  const FN = require('../case-analytics').FN;
  const engine = { run: async r => found.get(r.analyticId)[FN[r.mode]]({}, { mode: r.mode, asOf: r.asOf, cases: r.patientIds, params: {}, query: async () => [] }) };
  for (const asOf of [null, '2026-01-01']) {
    const [c] = (await caseFacts({ engine, scope: 'batch:x', patientIds: ['a'], asOf })).cases;
    assert.deepStrictEqual(c.facts.conditions, []); assert.strictEqual(c.facts.data.problems, 0);
  }
});

test('a missing section or column is an error, not "no data"; engine errors pass through', async () => {
  const args = { scope: 'batch:x', patientIds: ['a'] };
  await assert.rejects(caseFacts({ ...args, engine: { run: async () => ({ sections: [] }) } }), /section "problems" is missing/);
  await assert.rejects(caseFacts({ ...args, engine: { run: async () => sec('problems', ['Case'], []) } }), /column .* is missing/);
  await assert.rejects(caseFacts({ ...args, engine: { run: async () => { throw Object.assign(new Error('gone'), { status: 404 }); } } }), e => e.status === 404);
  await assert.rejects(caseFacts({ ...args, patientIds: [], engine: stub() }), TypeError);
});
