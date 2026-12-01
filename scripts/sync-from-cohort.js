#!/usr/bin/env node
// Copies named modules from the cohort app into this repo at a pinned commit (CD-2, no submodules).
//   node scripts/sync-from-cohort.js --cohort <checkout>            copy files, write vendor-pin.json
//   node scripts/sync-from-cohort.js --check [--cohort <checkout>]  verify local files (and the checkout, if given)
//   node scripts/sync-from-cohort.js --accept-local <file> --reason "<why>"   record an intentional local edit
// vendor-pin.json holds, per file, the upstream sha256 and the local sha256. A local file that differs from
// its recorded local hash is "drift" and fails the check; an intentional edit is recorded with --accept-local.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PIN_FILE = path.join(ROOT, 'vendor-pin.json');
const SOURCE = 'https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App';
const FILES = ['security.js', 'synthetic.js', 'terminology.js', 'knowledge.js', 'db-readonly.sql'];

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();

function readPin(pinFile = PIN_FILE) {
  return fs.existsSync(pinFile) ? JSON.parse(fs.readFileSync(pinFile, 'utf8')) : null;
}
function writePin(pin, pinFile = PIN_FILE) {
  fs.writeFileSync(pinFile, JSON.stringify(pin, null, 2) + '\n');
}

// Copy FILES from a clean cohort checkout into destDir and return the new pin. Refuses a dirty checkout,
// a missing file, and (unless force) a local file that carries a recorded local edit.
function sync(cohortDir, destDir = ROOT, files = FILES, oldPin = null, force = false) {
  if (git(cohortDir, 'status', '--porcelain')) throw new Error('cohort checkout has uncommitted changes; commit or clean it so the pin is true');
  const commit = git(cohortDir, 'rev-parse', 'HEAD');
  const out = {};
  for (const f of files) {
    const src = path.join(cohortDir, f);
    if (!fs.existsSync(src)) throw new Error('missing in cohort checkout: ' + f);
    const prev = oldPin && oldPin.files[f];
    if (prev && prev.localEdit && !force) throw new Error(f + ' has a recorded local edit (' + prev.localEdit + '); re-run with --force to overwrite it');
  }
  for (const f of files) {
    const buf = fs.readFileSync(path.join(cohortDir, f));
    fs.writeFileSync(path.join(destDir, f), buf);
    const h = sha256(buf);
    out[f] = { upstream: h, local: h };
  }
  return { source: SOURCE, commit, files: out };
}

// Returns a list of problems (empty list = fresh). Pure apart from reading files.
function check(pin, destDir = ROOT, cohortDir = null) {
  const problems = [];
  if (!pin) return ['vendor-pin.json is missing'];
  for (const [f, rec] of Object.entries(pin.files)) {
    const p = path.join(destDir, f);
    if (!fs.existsSync(p)) { problems.push(f + ': file is missing'); continue; }
    const h = sha256(fs.readFileSync(p));
    if (h !== rec.local) problems.push(f + ': local file changed since the pin (record it with --accept-local ' + f + ' --reason "...", or re-sync)');
    if (!rec.localEdit && rec.local !== rec.upstream) problems.push(f + ': local hash differs from upstream but no localEdit reason is recorded');
  }
  if (cohortDir) {
    let head;
    try { head = git(cohortDir, 'rev-parse', 'HEAD'); } catch (e) { return problems.concat('cannot read the cohort checkout: ' + e.message); }
    if (head !== pin.commit) problems.push('cohort checkout is at ' + head.slice(0, 7) + ' but the pin is ' + pin.commit.slice(0, 7) + ' (cohort has moved: re-sync deliberately)');
    else for (const [f, rec] of Object.entries(pin.files)) {
      const p = path.join(cohortDir, f);
      if (!fs.existsSync(p) || sha256(fs.readFileSync(p)) !== rec.upstream) problems.push(f + ': upstream content does not match the pin');
    }
  }
  return problems;
}

function acceptLocal(pin, file, reason, destDir = ROOT) {
  if (!pin || !pin.files[file]) throw new Error(file + ' is not a vendored file');
  if (!reason || reason.length < 5) throw new Error('--reason is required (at least 5 characters)');
  pin.files[file].local = sha256(fs.readFileSync(path.join(destDir, file)));
  pin.files[file].localEdit = reason;
  return pin;
}

module.exports = { FILES, sha256, sync, check, acceptLocal, readPin, writePin };

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : null; };
  const cohort = opt('--cohort') || process.env.COHORT_CHECKOUT || null;
  try {
    if (a.includes('--check')) {
      const problems = check(readPin(), ROOT, cohort);
      if (problems.length) { console.error('STALE:\n - ' + problems.join('\n - ')); process.exit(1); }
      console.log('ok: vendored files match vendor-pin.json' + (cohort ? ' and the cohort checkout' : ' (cohort checkout not compared)'));
    } else if (opt('--accept-local')) {
      writePin(acceptLocal(readPin(), opt('--accept-local'), opt('--reason')));
      console.log('recorded local edit for ' + opt('--accept-local'));
    } else {
      if (!cohort) throw new Error('give --cohort <path to a clean checkout of ' + SOURCE + '>');
      const pin = sync(cohort, ROOT, FILES, readPin(), a.includes('--force'));
      writePin(pin);
      console.log('synced ' + FILES.length + ' files at cohort commit ' + pin.commit);
    }
  } catch (e) { console.error('error: ' + e.message); process.exit(1); }
}
