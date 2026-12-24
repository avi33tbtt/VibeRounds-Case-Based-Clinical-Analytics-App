'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../market-install');
const { validateTemplate, knownAnalytics } = require('../templates');

const record = { format: 'vcei-analytic/1', id: 'bp-trend', scope: 'case', title: 'BP trend', status: 'draft', coverage: 'partial', runsAs: ['lab-trends'], missing: 'home readings {x}' };

test('a published case analytic is offered and becomes a valid pathway', () => {
  const mp = { verification: { ok: true }, readJson: () => record,
    fhirFiles: () => [{ path: 'fhir/analytics/case-bp-trend.json', role: 'analytic', sha256: 'a'.repeat(64), bytes: 1 },
      { path: 'fhir/analytics/cohort-x.json', role: 'analytic', sha256: 'b'.repeat(64), bytes: 1 }] };
  assert.deepStrictEqual(M.offered(mp).map(x => [x.kind, x.id, x.draft]), [['pathway', 'a-bp-trend', true]]);
  const t = M.analyticTemplate(record, knownAnalytics());
  assert.deepStrictEqual(validateTemplate(t).errors, []);
  assert.match(t.narrative[1], /home readings/);
});

test('an analytic the app lacks fails the template check, and long ids stay unique', () => {
  assert.strictEqual(validateTemplate(M.analyticTemplate({ ...record, runsAs: ['nope'] }, knownAnalytics())).ok, false);
  const long = 'x'.repeat(50);
  assert.ok(M.analyticKey(long + 'a').length <= 40);
  assert.notStrictEqual(M.analyticKey(long + 'a'), M.analyticKey(long + 'b'));
});
