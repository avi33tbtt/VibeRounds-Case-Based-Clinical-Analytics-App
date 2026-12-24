'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { addTermNames, domainOf } = require('../term-names');

const db = { query: async sql => (/information_schema/.test(sql) ? { rows: [{ table_name: 'fhir_diagnosis_demo' }] } : { rows: [{ code: 'X1', name: 'Gout' }] }) };
const opts = { db, scope: 'batch:demo', patientIds: ['p1'] };

test('a code the dictionary does not know takes the stored name; the input is not changed', async () => {
  const input = { sections: [{ id: 's1-problems', title: 'Problems: Coded problems', kind: 'table', cols: ['Case', 'Code', 'Name (demo dictionary)'], rows: [['p1', 'X1', null], ['p1', 'D1', 'Known']] }] };
  const [s] = (await addTermNames(input, opts)).sections;
  assert.deepStrictEqual(s.cols, ['Case', 'Code', 'Name']);
  assert.deepStrictEqual(s.rows.map(r => r[2]), ['Gout', 'Known']);
  assert.strictEqual(input.sections[0].rows[0][2], null);
});

test('a code table without a name column gets one; a failed read leaves the result as it was', async () => {
  const input = { sections: [{ title: 'Coded problems', kind: 'table', cols: ['Code'], rows: [['X1']] }] };
  assert.deepStrictEqual((await addTermNames(input, opts)).sections[0].rows, [['X1', 'Gout']]);
  assert.strictEqual(await addTermNames(input, { ...opts, db: { query: async () => { throw new Error('down'); } } }), input);
  assert.strictEqual(domainOf('Allergens by first recorded date'), 'al');
});
