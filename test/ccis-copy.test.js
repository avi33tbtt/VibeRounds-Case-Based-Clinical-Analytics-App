'use strict';
// Row J1a: the copied CCIS engine matches its provenance and loads as ES modules. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyCopy, FILES, FORMAT, OUT } = require('../ccis-copy-sync');

const tmpCopy = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ccis-')); fs.cpSync(OUT, path.join(d, 'ccis-copy'), { recursive: true }); return path.join(d, 'ccis-copy'); };

test('provenance: pinned commit, one checksum per file, every local file matches', () => {
  const p = JSON.parse(fs.readFileSync(path.join(OUT, 'PROVENANCE.json'), 'utf8'));
  assert.strictEqual(p.format, FORMAT);
  assert.ok(/^[0-9a-f]{7,}$/.test(p.commit) && p.files.length === FILES.length && p.files.every(f => f.local === `ccis-copy/${f.upstream}` && /^[0-9a-f]{64}$/.test(f.sha256)));
  assert.deepStrictEqual(verifyCopy(), []);
});

test('a changed, missing or extra file is reported', () => {
  const d = tmpCopy();
  fs.appendFileSync(path.join(d, 'ccis-run.js'), '\n// edit');
  fs.rmSync(path.join(d, 'ccis-cycles.js'));
  fs.writeFileSync(path.join(d, 'extra.js'), 'x');
  const text = verifyCopy({ outDir: d }).join('\n');
  assert.ok(/ccis-run\.js: changed here/.test(text) && /ccis-cycles\.js: file is missing/.test(text) && /extra\.js: copied but not listed/.test(text));
});

test('the copy folder is its own ES module package and the engine loads', async () => {
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(OUT, 'package.json'), 'utf8')).type, 'module');
  const run = await import('../ccis-copy/ccis-run.js'), exec = await import('../ccis-copy/ccis-exec.js');
  assert.strictEqual(typeof exec.prepareAnalytic, 'function');
  assert.ok(Object.keys(run).length > 0);
});

test('node 22 is declared', () => {
  assert.strictEqual(require('../package.json').engines.node, '>=22');
  assert.ok(!/node: \[[^\]]*18/.test(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8')));
});
