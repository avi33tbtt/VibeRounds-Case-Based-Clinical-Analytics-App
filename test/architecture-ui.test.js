'use strict';
// Checks for row I4a: the Architecture tab is static text. No browser, no script: the page is read as text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const block = html.slice(html.indexOf('<!-- BEGIN:architecture -->'), html.indexOf('<!-- END:architecture -->'));
const text = h => h.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const paras = h => [...h.matchAll(/<p(?: [^>]*)?>([\s\S]*?)<\/p>/g)].map(m => text(m[1]));

test('the section is one tab section with the egress table and the disclaimer', () => {
  assert.strictEqual((block.match(/<section /g) || []).length, 1);
  assert.ok(block.includes('id="tab-architecture"') && block.includes('id="archEgress"') && block.includes('id="archDisc"'));
  assert.doesNotMatch(block, /arrive with row|<script|innerHTML|https?:\/\//);
});

test('every egress table row has four filled cells and the tiers are known', () => {
  const rows = [...block.split('id="archEgress"')[1].split('</table>')[0].split('<tbody>')[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map(c => text(c[1])));
  assert.ok(rows.length >= 9);
  for (const r of rows) { assert.strictEqual(r.length, 4); assert.ok(r.every(c => c.length > 2), r.join('|')); assert.ok(['none', 'query', 'case data', 'inbound'].includes(r[2]), r[2]); }
});

test('only the case-data row sends case data, and it needs a preview', () => {
  const rows = [...block.matchAll(/<tr><td>([\s\S]*?)<\/td><td>([\s\S]*?)<\/td><td>([\s\S]*?)<\/td><td>([\s\S]*?)<\/td><\/tr>/g)].map(m => m.slice(1).map(text));
  const cd = rows.filter(r => r[2] === 'case data'); assert.strictEqual(cd.length, 1);
  assert.match(cd[0][3], /preview/); assert.match(cd[0][3], /consent/);
  for (const r of rows.filter(r => r[2] !== 'case data')) assert.doesNotMatch(r[1], /case data to|clinical data/i, r[0]);
});

test('the disclaimer here is word for word the one in the LLM panel', () => {
  const panel = html.slice(html.indexOf('<div id="llmDisc"'), html.indexOf('<p class="muted">Disclaimer version'));
  const here = paras(block.split('id="archDisc"')[1].split('</div>')[0]);
  assert.strictEqual(here.length, 4);
  assert.deepStrictEqual(here, paras(panel));
  assert.match(block, /DISC-1/);
});

test('it says the AI features are off by default, audited and that provider retention is outside the app', () => {
  const t = text(block);
  assert.match(t, /off by default/); assert.doesNotMatch(t, /LLM_CASE_DATA_ENABLED/); assert.match(t, /nothing is sent/); assert.match(t, /never the payload/);
  assert.match(t, /read-only database connection/); assert.match(t, /cannot enforce/); assert.match(t, /not legal advice/);
});
