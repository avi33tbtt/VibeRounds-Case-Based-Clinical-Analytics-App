'use strict';
// S3.10b: Marketplace install routes for the Case app. PROTOTYPE. Synthetic data only. Admin only (security.js ROUTE_PERMISSIONS: market:admin).
//   GET  /api/market/items    what the last synced Marketplace offers, and what is installed (read again and checked on every call)
//   POST /api/market/sync     the admin asks for a sync from the Marketplace; nothing syncs by itself
//   POST /api/market/install  { kind, id }  install one offered pathway or profile (checksum checked again; copy kept; who and when recorded)
//   POST /api/market/on | /off | /remove   { kind, id }
//   POST /api/market/disease/install | /on | /off | /remove   { id }   a disease (a profile and the pathway it names) changed together, saved once (task D2)
// What is offered is read only from the last verified snapshot (connectome/marketplace/sync.js writes it, reader.js checks every listed file by sha256).
// A snapshot that fails its check stops the read: the answer is MARKET_UNVERIFIED with fixed text and the installed list is not touched.
// An Update (S6.05) only reports newer versions; no route here installs or changes anything except on an admin's request.
// Audit (security.js): action only (market.sync, market.install, market.on, market.off, market.remove); no body is kept.
// Environment: MARKET_DATA_DIR (default ./data/market: installed.json, copies/, cache/), MARKETPLACE_DIR (a local clone to sync from; else the default web sources).
// Self-test: node --test test/market-routes.test.js

const { loadMarketplace, MarketplaceError } = require('./connectome/marketplace/reader');
const sync = require('./connectome/marketplace/sync');
const M = require('./market-install');
const { paths } = require('./market-active');

const ID = /^[a-z0-9][a-z0-9.-]*$/;
const UNREACHABLE = new Set(['fetch-failed', 'http-error', 'missing', 'no-source']);   // sync.js's own set plus no-source (every source skipped)
const TEXT = {
  unverified: [409, 'MARKET_UNVERIFIED', 'The Marketplace copy failed its checksum check. Nothing was changed.'],
  unreachable: [502, 'MARKET_UNREACHABLE', 'The Marketplace could not be reached. Nothing was changed.'],
  none: [409, 'MARKET_NOT_SYNCED', 'No Marketplace copy yet. Ask for a sync first.'],
  damaged: [500, 'INSTALLED_DAMAGED', 'The installed list is damaged. Nothing was changed.'],
  item: [400, 'BAD_ITEM', 'Send the kind (pathway or profile) and the id of one item.'],
  'not-offered': [404, 'NOT_OFFERED', 'The Marketplace does not offer that item to the Case app.'],
  'not-installed': [404, 'NOT_INSTALLED', 'That item is not installed.'],
  'checksum-mismatch': [409, 'MARKET_UNVERIFIED', 'The Marketplace copy failed its checksum check. Nothing was changed.']
};
const fail = (res, k) => { const [s, c, e] = TEXT[k]; return res.status(s).json({ success: false, code: c, error: e }); };
class Refuse extends Error { constructor(k) { super(k); this.key = k; } }

function register(app, { env = process.env, now = () => new Date(), syncFrom = sync.syncFrom } = {}) {
  const { file, copies, cache } = paths(env);
  let queue = Promise.resolve();   // one change at a time
  const exclusive = fn => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

  const readInstalled = () => { try { return M.loadInstalled(file); } catch (e) { throw new Refuse('damaged'); } };
  async function readMarket() {
    const cur = sync.current(cache);
    if (!cur) throw new Refuse('none');
    try { return await loadMarketplace(cur.dir); } catch (e) { if (e instanceof MarketplaceError) throw new Refuse('unverified'); throw e; }
  }
  const who = req => ({ by: String(req.user && req.user.email || 'unknown').slice(0, 200), at: now().toISOString() });
  const item = body => { const b = body || {}; if (!M.KINDS.includes(b.kind) || typeof b.id !== 'string' || !ID.test(b.id)) throw new Refuse('item'); return { kind: b.kind, id: b.id }; };
  const view = (state, mp) => ({ diseases: diseases(state, mp), installed: state.items, offered: mp ? M.offered(mp).map(o => { const i = state.items.find(x => x.kind === o.kind && x.id === o.id); return { ...o, installed: !!i, on: i ? i.on : false, pinnedChecksum: i ? i.checksum : null, newerOffered: !!i && i.checksum !== o.checksum }; }) : [] });
  // One entry per disease: a profile (installed or offered) whose pathway is installed or offered too. The installed copy says which pathway, else the offered file.
  function diseases(state, mp) {
    const offered = mp ? M.offered(mp) : [];
    const copiesById = new Map(M.readInstalled(state, copies).filter(x => x.item.kind === 'profile').map(x => [x.item.id, x.content]));
    const find = (list, kind, id) => list.find(x => x.kind === kind && x.id === id);
    const ids = [...new Set([...state.items, ...offered].filter(x => x.kind === 'profile').map(x => x.id))].sort();
    return ids.flatMap(id => {
      const o = find(offered, 'profile', id);
      let content = copiesById.get(id);
      if (!content && o) { try { content = mp.readJson(o.path); } catch (e) { return []; } }
      const pathway = content && typeof content.template === 'string' ? content.template : null;
      if (!pathway) return [];
      const pair = [['pathway', pathway], ['profile', id]].map(([kind, i]) => ({ item: find(state.items, kind, i), offer: find(offered, kind, i) }));
      if (pair.some(x => !x.item && !x.offer)) return [];
      const have = pair.filter(x => x.item), main = pair[1].item || pair[1].offer;
      return [{ id, pathway, title: main.title, draft: pair.some(x => (x.item || x.offer).draft), version: main.version,
        installed: have.length === 2, partly: have.length === 1 || (have.length === 2 && have[0].item.on !== have[1].item.on), on: have.length === 2 && have.every(x => x.item.on),
        newerOffered: have.some(x => x.offer && x.offer.checksum !== x.item.checksum) }];
    });
  }
  const run = (handler) => async (req, res) => {
    try { await exclusive(() => handler(req, res)); }
    catch (e) {
      if (e instanceof Refuse) return fail(res, e.key);
      if (e && TEXT[e.code]) return fail(res, e.code);
      return res.status(500).json({ success: false, code: 'MARKET_ERROR', error: 'The request could not be completed. Nothing was changed.' });
    }
  };

  app.get('/api/market/items', run(async (req, res) => {
    const state = readInstalled();
    let mp; try { mp = await readMarket(); } catch (e) { if (e instanceof Refuse && e.key !== 'damaged') return res.status(TEXT[e.key][0]).json({ success: false, code: TEXT[e.key][1], error: TEXT[e.key][2], installed: state.items, diseases: diseases(state, null) }); throw e; }
    res.json({ success: true, ...view(state, mp) });
  }));

  app.post('/api/market/sync', run(async (req, res) => {
    const state = readInstalled();
    const sources = env.MARKETPLACE_DIR ? [{ kind: 'local', dir: env.MARKETPLACE_DIR }] : sync.DEFAULT_SOURCES;
    let r;
    try { r = await syncFrom(sources, { cacheDir: cache, now }); }
    catch (e) {
      const f = (e && e.failures) || [];
      if (e instanceof MarketplaceError && f.length && f.every(x => UNREACHABLE.has(x.code))) throw new Refuse('unreachable');
      if (e instanceof MarketplaceError) throw new Refuse('unverified');
      throw new Refuse('unreachable');
    }
    res.json({ success: true, status: r.status, ...view(state, await readMarket()) });
  }));

  app.post('/api/market/install', run(async (req, res) => {
    const it = item(req.body), state = readInstalled(), mp = await readMarket();
    const next = M.installItem(state, mp, it, who(req), { copiesDir: copies });
    if (next !== state) M.saveInstalled(file, next);
    res.json({ success: true, ...view(next, mp) });
  }));

  const change = (name, fn) => app.post('/api/market/' + name, run(async (req, res) => {
    const it = item(req.body), state = readInstalled();
    const next = fn(state, it, who(req));
    if (next !== state) M.saveInstalled(file, next);
    let mp = null; try { mp = await readMarket(); } catch (e) { /* the change is local; the offered list is shown again by GET */ }
    res.json({ success: true, ...view(next, mp) });
  }));
  const disease = name => app.post('/api/market/disease/' + name, run(async (req, res) => {
    const id = req.body && req.body.id;
    if (typeof id !== 'string' || !ID.test(id)) throw new Refuse('item');
    const state = readInstalled();
    let mp = null; try { mp = await readMarket(); } catch (e) { if (name === 'install') throw e; /* on, off and remove are local */ }
    const d = diseases(state, mp).find(x => x.id === id);
    if (!d) throw new Refuse(name === 'install' ? 'not-offered' : 'not-installed');
    const w = who(req), has = (s, it) => s.items.some(x => x.kind === it.kind && x.id === it.id);
    const pair = [{ kind: 'pathway', id: d.pathway }, { kind: 'profile', id }];
    let next = state;
    if (name === 'install') for (const it of pair) next = M.setOn(has(next, it) ? next : M.installItem(next, mp, it, w, { copiesDir: copies }), it, true, w);
    else if (name === 'on') for (const it of pair) next = M.setOn(next, it, true, w);   // both must be installed: else nothing is saved
    else {
      // a pathway that another disease still uses (switched on) is left as it is
      const shared = diseases(state, mp).some(x => x.id !== id && x.pathway === d.pathway && state.items.some(i => i.kind === 'profile' && i.id === x.id && i.on));
      const mine = pair.filter(it => has(state, it) && !(shared && it.kind === 'pathway'));
      if (!mine.length) throw new Refuse('not-installed');
      for (const it of mine) next = name === 'off' ? M.setOn(next, it, false, w) : M.removeItem(next, it, w);
    }
    if (next !== state) M.saveInstalled(file, next);
    res.json({ success: true, ...view(next, mp) });
  }));
  for (const name of ['install', 'on', 'off', 'remove']) disease(name);
  change('on', (s, it, w) => M.setOn(s, it, true, w));
  change('off', (s, it, w) => M.setOn(s, it, false, w));
  change('remove', (s, it, w) => M.removeItem(s, it, w));
}

module.exports = { register, TEXT };
