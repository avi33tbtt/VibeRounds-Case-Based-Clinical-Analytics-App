'use strict';
// Marketplace reader for CCIS analytics packages (tracker row J1b, docs/J0-CCIS-MAPPING.md decision 2). PROTOTYPE. Synthetic data only.
// Reads `analytics-package` artefacts and every artefact they reference (contextual-element, element-group, pathway) from a Marketplace directory,
// normally the synced snapshot. All checksums are checked by connectome/marketplace/reader.js: one wrong file refuses the whole read.
// Separate from the `analytics-spec` reader, which the app already uses. Nothing is run or written here.
//   readPackages(dir) -> { packages: [{ id, version, status, draft, title, question, path, checksum, package, artefacts: [{ id, type, version, checksum, content }] }],
//                          problems: [{ id, version, error }] }     a package with a missing or wrong reference is a problem and is not returned
//   currentPackages(env) -> the same for the last synced snapshot, or null when nothing has been synced
// A reference is matched by type, id and exact version. Each referenced file must say the same id, type and version as its index entry.
// Self-test:  node library-reader.js --selftest

const { loadMarketplace } = require('./connectome/marketplace/reader');
const { current } = require('./connectome/marketplace/sync');
const { paths } = require('./market-active');

const keyOf = x => `${x.type}|${x.id}|${x.version}`;

// the artefact of one index entry, checked against what the index says
function read(mp, e) {
  const content = mp.readJson(e.path), m = (content && content.manifest) || {};
  if (m.id !== e.id || m.type !== e.type || m.version !== e.version) throw new Error(`${keyOf(e)}: the file does not match its index entry`);
  return content;
}

// every artefact the package needs, directly or through another one; each once, in a stable order
function referenced(mp, byKey, root) {
  const out = new Map(), queue = [...((root.manifest && root.manifest.references) || [])];
  while (queue.length) {
    const r = queue.shift(), k = keyOf(r || {});
    if (out.has(k)) continue;
    const e = byKey.get(k);
    if (!e) throw new Error(`referenced ${k} is not in the Marketplace`);
    const content = read(mp, e);
    out.set(k, { id: e.id, type: e.type, version: e.version, checksum: e.checksum, content });
    queue.push(...((content.manifest && content.manifest.references) || []));
  }
  return [...out.keys()].sort().map(k => out.get(k));
}

async function readPackages(dir) {
  const mp = await loadMarketplace(dir);                         // throws on any checksum mismatch
  const entries = mp.entries(), byKey = new Map(entries.map(e => [keyOf(e), e]));
  const packages = [], problems = [];
  for (const e of entries.filter(x => x.type === 'analytics-package').sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1))) {
    try {
      const pkg = read(mp, e), status = pkg.manifest.status || 'draft';
      packages.push({ id: e.id, version: e.version, status, draft: status !== 'published' && status !== 'reviewed', title: pkg.manifest.name || e.id,
        question: typeof pkg.question === 'string' ? pkg.question : '', path: e.path, checksum: e.checksum, package: pkg, artefacts: referenced(mp, byKey, pkg) });
    } catch (err) { problems.push({ id: e.id, version: e.version, error: err.message }); }
  }
  return { packages, problems };
}

async function currentPackages(env = process.env) {
  const cur = current(paths(env).cache);
  return cur ? readPackages(cur.dir) : null;
}

module.exports = { readPackages, currentPackages };

module.exports.selftest = async () => {
  const assert = require('assert');
  assert.strictEqual(await currentPackages({ MARKET_DATA_DIR: require('path').join(require('os').tmpdir(), 'no-such-market-' + process.pid) }), null);
  console.log('library-reader selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
