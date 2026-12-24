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

test('an installed analytic loads as a template without recursion', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an-')), bytes = Buffer.from(JSON.stringify(record));
  const mp = { verification: { ok: true }, readJson: () => record, readFile: () => bytes,
    fhirFiles: () => [{ path: 'fhir/analytics/case-bp-trend.json', role: 'analytic', sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length }] };
  const A = require('../market-active'), p = A.paths({ MARKET_DATA_DIR: dir });
  M.saveInstalled(p.file, M.installItem(M.emptyInstalled(), mp, { kind: 'pathway', id: 'a-bp-trend' }, { by: 't', at: '2026-12-25T00:00:00Z' }, { copiesDir: p.copies }));
  const code = "const R=require('./template-routes');R.setActive(()=>require('./market-active').active());console.log(R.loadTemplates().templates.some(t=>t.key==='a-bp-trend'))";
  const out = require('node:child_process').execFileSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...process.env, MARKET_DATA_DIR: dir } });
  assert.strictEqual(out.toString().trim(), 'true');
});
