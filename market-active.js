'use strict';
// What the app uses from the Marketplace installs (S3.10c2a): only items that are ON, read from the pinned copies. PROTOTYPE. Synthetic data only.
//   paths(env)   -> { dir, file, copies, cache }   where the installed list, the pinned copies and the synced snapshot live (MARKET_DATA_DIR, default ./data/market)
//   active(env)  -> { pathways: [content], profiles: [content], problems: [{ kind, id, error }], seeded: ['<kind>|<id>'] }   `seeded` = built-ins that became installed
//                   items (S13.06c2): the loaders leave their built-in files out, so a removed one is gone.
//   ensureDefaults(env, root) -> ['<kind>|<id>'] newly seeded   makes each built-in profile of profiles/ and the pathway it runs (templates/) an installed item, once each
//                   (market-install.js seedDefaults). server.js main() calls it before it serves; nothing else does, so tests and other tools leave data/ alone.
//                   A damaged installed list is not touched (the built-in files then load as before).
// An item that is off or removed is not returned. A copy whose bytes no longer match its pin is left out and reported. A damaged installed list gives no items and one problem.
// A missing list means nothing is installed. Only ensureDefaults writes. Self-test: node --test test/market-active.test.js
const fs = require('fs');
const path = require('path');
const M = require('./market-install');

function paths(env = process.env) {
  const dir = env.MARKET_DATA_DIR || path.join(__dirname, 'data', 'market');
  return { dir, file: path.join(dir, 'installed.json'), copies: path.join(dir, 'copies'), cache: path.join(dir, 'cache') };
}

function builtInFiles(root) {
  const read = (kind, id) => ({ kind, id, bytes: fs.readFileSync(path.join(root, M.BUILTIN_DIR[kind], `${id}.json`)) });
  const profiles = fs.readdirSync(path.join(root, M.BUILTIN_DIR.profile)).filter(f => f.endsWith('.json')).sort().map(f => read('profile', f.replace(/\.json$/, '')));
  const pathways = profiles.map(p => read('pathway', JSON.parse(p.bytes.toString('utf8')).template));
  return [...pathways, ...profiles];
}

function ensureDefaults(env = process.env, root = __dirname) {
  const p = paths(env);
  let state; try { state = M.loadInstalled(p.file); } catch (e) { console.warn('[marketplace] the installed list is damaged; built-in diseases are not seeded'); return []; }
  const next = M.seedDefaults(state, builtInFiles(root), { by: 'built-in', at: new Date().toISOString() }, { copiesDir: p.copies });
  if (next === state) return [];
  M.saveInstalled(p.file, next);
  const before = new Set(M.seededIds(state));
  return M.seededIds(next).filter(id => !before.has(id));
}

function active(env = process.env) {
  const p = paths(env);
  let state;
  try { state = M.loadInstalled(p.file); } catch (e) { return { pathways: [], profiles: [], seeded: [], problems: [{ kind: 'list', id: 'installed', error: 'the installed list is damaged; no installed item is used' }] }; }
  const { items, problems } = M.activeItems(state, p.copies);
  return { pathways: items.filter(x => x.item.kind === 'pathway').map(x => (x.content && x.content.format === 'vcei-analytic/1' ? M.analyticTemplate(x.content, require('./templates').knownAnalytics()) : x.content)), profiles: items.filter(x => x.item.kind === 'profile').map(x => x.content), problems, seeded: M.seededIds(state) };
}

module.exports = { paths, active, ensureDefaults };
