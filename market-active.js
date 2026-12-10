'use strict';
// What the app uses from the Marketplace installs (S3.10c2a): only items that are ON, read from the pinned copies. PROTOTYPE. Synthetic data only.
//   paths(env)   -> { dir, file, copies, cache }   where the installed list, the pinned copies and the synced snapshot live (MARKET_DATA_DIR, default ./data/market)
//   active(env)  -> { pathways: [content], profiles: [content], problems: [{ kind, id, error }] }
// An item that is off or removed is not returned. A copy whose bytes no longer match its pin is left out and reported. A damaged installed list gives no items and one problem.
// A missing list means nothing is installed. Nothing is written here. Self-test: node --test test/market-active.test.js
const path = require('path');
const M = require('./market-install');

function paths(env = process.env) {
  const dir = env.MARKET_DATA_DIR || path.join(__dirname, 'data', 'market');
  return { dir, file: path.join(dir, 'installed.json'), copies: path.join(dir, 'copies'), cache: path.join(dir, 'cache') };
}

function active(env = process.env) {
  const p = paths(env);
  let state;
  try { state = M.loadInstalled(p.file); } catch (e) { return { pathways: [], profiles: [], problems: [{ kind: 'list', id: 'installed', error: 'the installed list is damaged; no installed item is used' }] }; }
  const { items, problems } = M.activeItems(state, p.copies);
  return { pathways: items.filter(x => x.item.kind === 'pathway').map(x => x.content), profiles: items.filter(x => x.item.kind === 'profile').map(x => x.content), problems };
}

module.exports = { paths, active };
