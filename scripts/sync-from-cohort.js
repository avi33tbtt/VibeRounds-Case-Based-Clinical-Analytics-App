#!/usr/bin/env node
// Copies named modules from the cohort app into this repo at a pinned commit (CD-2, no submodules).
//   node scripts/sync-from-cohort.js --cohort <checkout>            copy files, write vendor-pin.json
//   node scripts/sync-from-cohort.js --check [--cohort <checkout>]  verify local files (and the checkout, if given)
//   node scripts/sync-from-cohort.js --accept-local <file> --reason "<why>"   record an intentional local edit
//   node scripts/sync-from-cohort.js --add-extra --cohort <checkout>   copy EXTRA (the pattern query files, row L6a) at the checkout's commit; the five FILES and their commit are not touched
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
// Row L6a: files added later, each pinned at its own cohort commit in pin.extra (so the five above keep their commit). Byte copies, never edited here.
const EXTRA = ['pattern-blocks.js', 'pattern-query.js', 'concept-sets.js', 'concept-sets-check.js'];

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

// Copy EXTRA from a clean cohort checkout; records { commit, upstream, local } per file in pin.extra. Returns the pin.
function addExtra(cohortDir, pin, destDir = ROOT, files = EXTRA) {
  if (!pin) throw new Error('vendor-pin.json is missing');
  if (git(cohortDir, 'status', '--porcelain')) throw new Error('cohort checkout has uncommitted changes; commit or clean it so the pin is true');
  const commit = git(cohortDir, 'rev-parse', 'HEAD');
  for (const f of files) if (!fs.existsSync(path.join(cohortDir, f))) throw new Error('missing in cohort checkout: ' + f);
  pin.extra = pin.extra || {};
  for (const f of files) {
    const buf = fs.readFileSync(path.join(cohortDir, f));
    fs.writeFileSync(path.join(destDir, f), buf);
    const h = sha256(buf);
    pin.extra[f] = { commit, upstream: h, local: h };
  }
  return pin;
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
  for (const [f, rec] of Object.entries(pin.extra || {})) {   // L6a: separately pinned files must be byte copies
    const p = path.join(destDir, f);
    if (!fs.existsSync(p)) { problems.push(f + ': file is missing'); continue; }
    if (sha256(fs.readFileSync(p)) !== rec.local || rec.local !== rec.upstream) problems.push(f + ': not the pinned byte copy (these files are never edited here; change them in the cohort app and copy again)');
  }
  if (cohortDir) {
    let head;
    try { head = git(cohortDir, 'rev-parse', 'HEAD'); } catch (e) { return problems.concat('cannot read the cohort checkout: ' + e.message); }
    if (head !== pin.commit) problems.push('cohort checkout is at ' + head.slice(0, 7) + ' but the pin is ' + pin.commit.slice(0, 7) + ' (cohort has moved: re-sync deliberately)');
    else for (const [f, rec] of Object.entries(pin.files)) {
      const p = path.join(cohortDir, f);
      if (!fs.existsSync(p) || sha256(fs.readFileSync(p)) !== rec.upstream) problems.push(f + ': upstream content does not match the pin');
    }
    for (const [f, rec] of Object.entries(pin.extra || {})) {   // L6a: compared only when the checkout is at that file's own commit
      const p = path.join(cohortDir, f);
      if (head === rec.commit && (!fs.existsSync(p) || sha256(fs.readFileSync(p)) !== rec.upstream)) problems.push(f + ': upstream content does not match the pin');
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

module.exports = { FILES, EXTRA, sha256, sync, addExtra, check, acceptLocal, readPin, writePin };

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = n => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : null; };
  const cohort = opt('--cohort') || process.env.COHORT_CHECKOUT || null;
  try {
    if (a.includes('--check')) {
      const problems = check(readPin(), ROOT, cohort);
      if (problems.length) { console.error('STALE:\n - ' + problems.join('\n - ')); process.exit(1); }
      console.log('ok: vendored files match vendor-pin.json' + (cohort ? ' and the cohort checkout' : ' (cohort checkout not compared)'));
    } else if (a.includes('--add-extra')) {
      if (!cohort) throw new Error('give --cohort <path to a clean checkout of ' + SOURCE + '>');
      const pin = addExtra(cohort, readPin()); writePin(pin);
      console.log('copied ' + EXTRA.join(', ') + ' at cohort commit ' + pin.extra[EXTRA[0]].commit);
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
