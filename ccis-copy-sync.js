'use strict';
// The CCIS repository is no longer available (2026-12), so the copy and --check modes cannot be run; verifyCopy still checks the recorded checksums.
// J1a: byte-identical copy of the CCIS pure modules the Case app will run analytics packages with, from a CCIS clone, into ccis-copy/
// with ccis-copy/PROVENANCE.json (pinned commit, sha256 per file). Never edit anything under ccis-copy/ here: change it in CCIS and copy again.
// Pure file work: no network, no database, no patient data. PROTOTYPE. Synthetic data only. Not for clinical use.
// CCIS files are ES modules and this app is CommonJS, so the copy folder gets its own package.json {"type":"module"} (written here, not copied);
// load the engine with `await import('./ccis-copy/ccis-run.js')`. Decision 1 in docs/J0-CCIS-MAPPING.md.
//   node ccis-copy-sync.js <ccis-clone>            copy and write the provenance
//   node ccis-copy-sync.js --check <ccis-clone>    compare the copy and the provenance with the clone; exit 1 on any difference
//   copyFromCcis(ccisDir, { outDir, commit }) / checkCopy(ccisDir, { outDir }) / verifyCopy({ outDir }) -> problems [text]
// verifyCopy needs no clone: it checks that every copied file still has the recorded checksum and that no copied file is unlisted.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const FORMAT = 'ccis-copy-provenance/1';
const SOURCE = 'https://github.com/avi33tbtt/Vibe-Rounds---CCIS';
const OUT = path.join(__dirname, 'ccis-copy');
const OWN = ['PROVENANCE.json', 'package.json'];   // written here, not copied
// the eight engine modules and everything they import (worked out from the import lines of CCIS 285a70f)
const FILES = [
  'ccis-compile.js', 'ccis-import.js', 'ccis-compat.js', 'ccis-exec.js', 'ccis-bind.js', 'ccis-walk.js', 'ccis-cycles.js', 'ccis-run.js',
  'ccis/validators/ccis-validators.js', 'ccis-concept-owners.js', 'ccis-validator.js', 'ccis-validator-concept-package.js', 'ccis-validator-concept.js',
  'ccis-validator-contexts.js', 'ccis-validator-entryform.js', 'ccis-validator-governance.js', 'ccis-validator-graph.js', 'ccis-validator-group.js',
  'ccis-validator-owner.js', 'ccis-validator-rulepack-cases.js', 'ccis-validator-rulepack-checks.js', 'ccis-validator-rulepack-governance.js',
  'ccis-validator-rulepack-shape.js', 'ccis-validator-rulepack.js', 'ccis-validator-semantic.js', 'ccis-validator-terminology.js'
];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const PKG = JSON.stringify({ type: 'module', private: true, description: 'Copied CCIS engine (ES modules). See PROVENANCE.json. Do not edit.' }, null, 2) + '\n';

function copyFromCcis(ccisDir, { outDir = OUT, commit } = {}) {
  for (const f of FILES) if (!fs.existsSync(path.join(ccisDir, f))) throw new Error(`not a CCIS clone: ${f} is missing`);
  const rev = commit || execFileSync('git', ['-C', ccisDir, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  fs.rmSync(outDir, { recursive: true, force: true });
  const list = FILES.map(f => {
    const bytes = fs.readFileSync(path.join(ccisDir, f));
    fs.mkdirSync(path.dirname(path.join(outDir, f)), { recursive: true });
    fs.writeFileSync(path.join(outDir, f), bytes);
    return { upstream: f, local: `ccis-copy/${f}`, sha256: sha(bytes) };
  });
  fs.writeFileSync(path.join(outDir, 'package.json'), PKG);
  const note = 'Byte-identical copies, never edited here. A change is made in CCIS and copied again (node ccis-copy-sync.js <clone>). Draft and synthetic content; demo codes only.';
  fs.writeFileSync(path.join(outDir, 'PROVENANCE.json'), JSON.stringify({ format: FORMAT, note, source: SOURCE, commit: rev, files: list }, null, 2) + '\n');
  return list.length;
}

function readProvenance(outDir) {
  try { const p = JSON.parse(fs.readFileSync(path.join(outDir, 'PROVENANCE.json'), 'utf8')); return p && p.format === FORMAT && Array.isArray(p.files) ? p : null; } catch { return null; }
}
function* walkAll(dir, base) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* walkAll(full, base); else yield path.relative(base, full).split(path.sep).join('/');
  }
}

function verifyCopy({ outDir = OUT } = {}) {
  const p = readProvenance(outDir);
  if (!p) return ['PROVENANCE.json is missing or not understood'];
  const problems = [], base = path.dirname(outDir), name = path.basename(outDir), listed = new Set(p.files.map(f => f.local));
  for (const f of p.files) {
    const file = path.join(base, f.local);
    if (!fs.existsSync(file)) { problems.push(`${f.local}: file is missing`); continue; }
    if (sha(fs.readFileSync(file)) !== f.sha256) problems.push(`${f.local}: changed here (not the recorded copy)`);
  }
  for (const rel of walkAll(outDir, base)) if (!OWN.some(o => rel === `${name}/${o}`) && !listed.has(rel)) problems.push(`${rel}: copied but not listed`);
  try { if (fs.readFileSync(path.join(outDir, 'package.json'), 'utf8') !== PKG) problems.push(`${name}/package.json: not the expected {"type":"module"} file`); } catch { problems.push(`${name}/package.json: missing`); }
  return problems;
}

function checkCopy(ccisDir, { outDir = OUT } = {}) {
  const problems = verifyCopy({ outDir });
  const p = readProvenance(outDir);
  if (!p) return problems;
  const have = new Map(p.files.map(f => [f.upstream, f.sha256]));
  for (const f of FILES) {
    if (!fs.existsSync(path.join(ccisDir, f))) { problems.push(`${f}: no longer in CCIS`); continue; }
    if (!have.has(f)) problems.push(`${f}: in CCIS, not copied`); else if (have.get(f) !== sha(fs.readFileSync(path.join(ccisDir, f)))) problems.push(`${f}: CCIS has changed; copy again`);
  }
  return problems;
}

module.exports = { copyFromCcis, checkCopy, verifyCopy, FILES, FORMAT, OUT };

if (require.main === module) {
  const a = process.argv.slice(2), check = a.includes('--check'), dir = a.find(x => !x.startsWith('--'));
  if (!dir) { console.error('Usage: node ccis-copy-sync.js [--check] <ccis-clone>'); process.exit(2); }
  try {
    if (check) { const pr = checkCopy(path.resolve(dir)); if (pr.length) { console.error(pr.join('\n')); process.exit(1); } console.log('ccis-copy is current'); }
    else console.log(`ccis-copy: ${copyFromCcis(path.resolve(dir))} files copied`);
  } catch (e) { console.error(e.message); process.exit(2); }
}
