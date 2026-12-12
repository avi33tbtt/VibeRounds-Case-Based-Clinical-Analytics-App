'use strict';
// Checks for rows E3a and E3b: the eleven starter templates in templates/*.json.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const T = require('../templates');
const R = require('../template-runner');

const DIR = path.join(__dirname, '..', 'templates');
const load = key => JSON.parse(fs.readFileSync(path.join(DIR, key + '.json'), 'utf8'));
const KEYS = ['generic', 'diabetes', 'hypertension', 'ckd', 'medication-safety', 'post-admission', 'data-quality', 'dm2-comprehensive', 'htn-comprehensive', 'dm2-htn-cardiometabolic', 'fever'];
const all = () => KEYS.map(load);
const readiness = () => [...T.knownAnalytics()].map(([id]) => ({ id, offered: true, ok: true }));

test('every file in templates/ is a valid template, and its key is the file name', () => {
  const files = fs.readdirSync(DIR).filter(f => f.endsWith('.json'));
  assert.deepStrictEqual(files.sort(), KEYS.map(k => k + '.json').sort());
  for (const f of files) {
    const t = load(f.slice(0, -5));
    assert.deepStrictEqual(T.validateTemplate(t), { ok: true, errors: [] }, f);
    assert.strictEqual(t.key + '.json', f);
  }
});

test('starters are marked starter, say they are not reviewed, and switch on no threshold or assumption (CD-8)', () => {
  for (const t of all()) {
    assert.strictEqual(t.status, 'starter', t.key);
    assert.match(t.narrative.join(' '), /not clinician reviewed/i, t.key);
    for (const s of t.steps) {
      for (const p of ['demoThresholds', 'supplyDays', 'readmitDays']) assert.ok(!(p in s.params), `${t.key} ${s.analytic} ${p}`);
    }
  }
});

test('suggestion: the condition template comes before generic, and is not offered without its condition', () => {
  const keys = (conditions, data = { problems: 1 }) => T.suggestTemplates(all(), { conditions, data }).suggestions.map(s => s.key);
  assert.deepStrictEqual(keys(['Diabetes mellitus type 2']), ['diabetes', 'dm2-comprehensive', 'dm2-htn-cardiometabolic', 'data-quality', 'generic']);
  assert.deepStrictEqual(keys(['Hypertensive disorder']), ['dm2-htn-cardiometabolic', 'htn-comprehensive', 'hypertension', 'data-quality', 'generic']);
  assert.deepStrictEqual(keys(['Chronic kidney disease']), ['ckd', 'data-quality', 'generic']);
  assert.deepStrictEqual(keys(['Essential hypertension', 'Diabetes mellitus type 2']), ['dm2-htn-cardiometabolic', 'diabetes', 'dm2-comprehensive', 'htn-comprehensive', 'hypertension', 'data-quality', 'generic']);
  assert.deepStrictEqual(keys(['Prediabetes']), ['data-quality', 'generic']);
  assert.deepStrictEqual(keys(['Fever']), ['fever', 'data-quality', 'generic']);
  assert.deepStrictEqual(keys([], {}), ['data-quality', 'generic']);
  assert.deepStrictEqual(keys([], { drugs: 1, encounters: 1 }), ['medication-safety', 'post-admission', 'data-quality', 'generic']);
});

test('each starter runs in every mode with a stub engine: V4 only steps are listed elsewhere, "what changed" needs sinceDate', () => {
  for (const t of all()) {
    for (const mode of ['v1', 'v2', 'v4']) {
      const plan = R.planSteps(t, { mode, ctx: {}, readiness: readiness() });
      assert.ok(plan.some(p => p.status === 'run'), `${t.key} ${mode}`);
      for (const p of plan.filter(x => x.status === 'skip')) {
        assert.ok(p.optional, `${t.key} ${mode} ${p.analytic} is required but skipped`);
        assert.strictEqual(p.code, mode === 'v4' ? 'missing-context' : 'step-not-set-for-mode');
      }
    }
    const full = R.planSteps(t, { mode: 'v4', ctx: { window: { sinceDate: '2025-01-01' } }, readiness: readiness() });
    assert.ok(full.every(p => p.status === 'run'), t.key);
    const changed = full.find(p => p.analytic === 'what-changed');
    if (t.key !== 'data-quality') assert.deepStrictEqual(changed.params, { since: '2025-01-01' });
  }
});

test('the assembled report carries the starter banner', async () => {
  const run = async () => ({ sections: [], notes: [], evidence: [] });
  for (const t of all()) {
    const r = await R.runTemplateResult(t, { mode: 'v2', ctx: {}, readiness: readiness(), run, cases: ['c1'] });
    assert.ok(r.notes.includes('Starter template: demo wording, not clinician reviewed.'), t.key);
    assert.strictEqual(r.egress.sent, false);
  }
});
