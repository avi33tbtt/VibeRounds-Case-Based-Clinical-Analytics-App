'use strict';
// Custom analytics in plain English (LLM panel): the DM and HTN examples are valid in their own mode and the new markup is present.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { checkQuery } = require('../query-guard');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('the section has an ask tab, an examples tab and the old query ids', () => {
  for (const id of ['cuqTabAsk', 'cuqTabEx', 'cuqAsk', 'cuqEx', 'cuqIdeas', 'cuqExList', 'llmQ', 'llmQMode', 'llmPlanBtn', 'llmQSql', 'llmRunBtn']) assert.ok(index.includes(`id="${id}"`), id);
  assert.match(index, /Custom analytics in plain English/);
});

test('every example query passes the validator in its own mode and is about DM or HTN only', () => {
  const re = /\{ mode: '(v\d)', title: '([^']+)'.*?sql: "([^"]+)" \}/g; let m, n = 0;
  while ((m = re.exec(index))) {
    n++; const r = checkQuery(m[3], m[1]); assert.ok(r.ok, `${m[2]}: ${r.error}`);
    assert.match(m[3], /diabet|hypertens|4548-4|8480-6|44054006|38341003|861007|311041|314077|197361/i, m[2]);
  }
  assert.ok(n >= 10, 'examples found: ' + n);
});
