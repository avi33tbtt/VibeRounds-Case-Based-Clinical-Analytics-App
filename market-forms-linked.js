'use strict';
// Case app side of a VCEI form's connected analytics: links.case = { pathway, profile }, installed through market-install.js.
const M = require('./market-install');
const { paths } = require('./market-active');

const parts = links => (links && links.case ? [{ kind: 'pathway', id: links.case.pathway }, { kind: 'profile', id: links.case.profile }] : []);
const find = (state, it) => state.items.find(x => x.kind === it.kind && x.id === it.id);

const describe = links => (parts(links).length ? `Connected case analytics: ${links.case.profile}.` : links ? 'No connected case analytics.' : undefined);

function stale(env, links, mp) {
  try {
    const state = M.loadInstalled(paths(env).file), offered = M.offered(mp);
    return parts(links).some(it => { const have = find(state, it), o = offered.find(x => x.kind === it.kind && x.id === it.id); return !!o && (!have || have.checksum !== o.checksum); });
  } catch (e) { return false; }
}

// Checks everything first and returns the function that saves; throws with nothing changed.
function prepare(env, action, links, mp, who) {
  const list = parts(links);
  if (!list.length) return null;
  const { file, copies } = paths(env), state = M.loadInstalled(file);
  let next = state;
  if (action === 'install') {
    for (const it of list) {
      try { next = M.setOn(M.installItem(next, mp, it, who, { copiesDir: copies }), it, true, who); }
      catch (e) { throw Object.assign(new Error(`The connected ${it.kind} "${it.id}" could not be installed. Nothing was changed.`), { status: 409, code: 'LINKED_MISSING' }); }
    }
  } else {
    for (const it of list.filter(x => find(next, x))) next = action === 'remove' ? M.removeItem(next, it, who) : M.setOn(next, it, action === 'on', who);
  }
  return next === state ? null : () => M.saveInstalled(file, next);
}

module.exports = { describe, stale, prepare };
