'use strict';
// Row HC3: the engine's "include subtypes" on the real catalog, on the demo pack with planted subtypes. Needs TEST_DATABASE_URL.
const test = require('node:test');
const assert = require('node:assert');
const { mergeCodesUsed } = require('../case-match');

test('a report keeps one codes table', () => {
  const t = (id, rows) => ({ id, title: 'x', kind: 'table', cols: [], rows });
  const out = mergeCodesUsed({ sections: [t('s1-codes-used', [['a']]), t('s1-x', []), t('s2-codes-used', [['a'], ['b']])] });
  assert.deepStrictEqual(out.sections.map(s => s.id), ['s1-x', 'codes-used']);
  assert.deepStrictEqual(out.sections[1].rows, [['a'], ['b']]);
});
