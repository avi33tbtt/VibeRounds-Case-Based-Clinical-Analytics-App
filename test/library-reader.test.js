'use strict';
// Row J1b: analytics packages and their referenced artefacts from a Marketplace directory, checksums checked.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const L = require('../library-reader');

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const art = (id, type, refs = []) => ({ manifest: { id, type, version: '0.1.0', status: 'draft', name: id, references: refs.map(([i, t]) => ({ id: i, type: t, version: '0.1.0' })) } });

function market(list) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-'));
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  const entries = list.map(a => { const m = a.manifest, rel = `artefacts/${m.id}/${m.version}.json`, text = JSON.stringify(a); w(rel, text); return { id: m.id, type: m.type, version: m.version, path: rel, checksum: 'sha256:' + sha(text) }; });
  w('index.json', JSON.stringify({ format: 'ccis-market/1', entries }));
  w('fhir/manifest.json', JSON.stringify({ format: 'vibe-market-fhir/1', files: [] }));
  return { dir, entries };
}

test('a package comes with everything it references, directly and indirectly', async () => {
  const { dir } = market([art('pkg', 'analytics-package', [['el', 'contextual-element']]), art('el', 'contextual-element', [['path', 'pathway']]), art('path', 'pathway')]);
  const r = await L.readPackages(dir);
  assert.deepStrictEqual(r.problems, []);
  assert.strictEqual(r.packages.length, 1); assert.strictEqual(r.packages[0].draft, true);
  assert.deepStrictEqual(r.packages[0].artefacts.map(a => a.id), ['el', 'path']);
});

test('a missing reference leaves the package out, with the reason', async () => {
  const { dir } = market([art('pkg', 'analytics-package', [['gone', 'contextual-element']])]);
  const r = await L.readPackages(dir);
  assert.strictEqual(r.packages.length, 0); assert.ok(/gone/.test(r.problems[0].error));
});

test('a changed file refuses the whole read', async () => {
  const { dir, entries } = market([art('pkg', 'analytics-package')]);
  fs.appendFileSync(path.join(dir, entries[0].path), ' ');
  await assert.rejects(L.readPackages(dir), /verification failed/);
});

test('nothing synced gives null', () => L.selftest());
