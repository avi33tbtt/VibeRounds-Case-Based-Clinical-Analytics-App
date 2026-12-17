'use strict';
// S34.32 (DQ7): the Data quality strip under every section of the Output tab. Text only; nothing is worked out in the page.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scripts = [...fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
function mk(tag) {
  const cls = new Set();
  return { tag, value: '', textContent: '', className: '', children: [], attrs: {},
    classList: { toggle(c, on) { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); }, add(...c) { c.forEach(x => cls.add(x)); }, remove(...c) { c.forEach(x => cls.delete(x)); }, contains: c => cls.has(c) },
    setAttribute(k, x) { this.attrs[k] = x; }, appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
    get firstChild() { return this.children[0] || null; }, addEventListener() {} };
}
const walk = (n, out = []) => { out.push(n); for (const c of n.children) walk(c, out); return out; };
function draw(quality) {
  const els = {}; for (const id of ['outFile', 'outFileMsg', 'outDownload', 'outMsg', 'outHead', 'outMeta', 'outEgress', 'outToggleAll', 'outNotes', 'outSections']) els[id] = mk('div');
  const doc = { getElementById: id => els[id], createElement: mk, createElementNS: (ns, t) => mk(t), addEventListener() {} };
  const sb = { document: doc, window: {}, history: { replaceState() {} }, CustomEvent: class {}, location: { hash: '', assign() {} }, fetch: async () => ({}), Blob: class {}, URL: {} };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $; this.setBadge = setBadge;', sb);
  for (const code of scripts.filter(x => x.includes('showOutput'))) vm.runInContext(code, sb);
  const sec = id => ({ id, kind: 'table', title: id.toUpperCase(), cols: ['a'], rows: [[1]] });
  assert.strictEqual(sb.window.showOutput({ provider: 'p', mode: 'v4', scope: { cases: ['batch:x/p1'] }, sections: [sec('one'), sec('two')], notes: [], evidence: [], egress: { sent: false }, quality }), true);
  return walk(els.outSections).filter(n => String(n.className).split(' ').includes('outdq'));
}
const text = n => walk(n).map(x => x.textContent).filter(Boolean).join('\n');
const count = { present: 0, missing: 0, unknown: 0, notAssessed: 0, invalid: 0, conflicting: 0, notApplicable: 0, noRecord: 0, duplicated: 0 };
const good = () => ({ version: 1, status: 'computed', population: { unit: 'case', total: 6, eligible: 4, excluded: 1, unresolved: 1 },
  elements: [{ ...count, key: 'hba1c', label: '<b>HbA1c</b>', present: 3, invalid: 1 }], output: { denominator: 3, excluded: [{ reason: 'invalid', count: 1 }] }, refs: {} });

test('a strip under every section: summary sentence, population, elements, denominator, exclusions, as plain text', () => {
  const strips = draw(good());
  assert.strictEqual(strips.length, 2);
  assert.strictEqual(strips[0].attrs['aria-label'], 'Data quality for section: ONE');
  const t = text(strips[1]);
  assert.match(t, /3 of 4 eligible case\(s\) usable\./);
  assert.match(t, /Population: 6 case\(s\); 4 eligible, 1 not eligible, 1 eligibility unknown\./);
  assert.ok(t.includes('<b>HbA1c</b>: 3 present, 1 invalid'), 'markup stays text');
  assert.match(t, /Denominator: 3\. Left out of it: 1 invalid\./);
});

test('not computed shows the reason and no number; no object shows no strip; a broken object shows no number', () => {
  assert.strictEqual(text(draw({ version: 1, status: 'not-computed', reason: 'no rule' })[0]), 'Data quality: not computed (no rule).');
  assert.strictEqual(draw(undefined).length, 0);
  assert.strictEqual(text(draw({ version: 1, status: 'computed' })[0]), 'Data quality: the information in this result could not be read.');
});
