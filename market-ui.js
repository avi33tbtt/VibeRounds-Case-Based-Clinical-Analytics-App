// Marketplace install, screen (S3.10c1). Card in the Import tab, for administrators: what the last synced Marketplace offers to the Case app
// (pathways and profiles, draft or reviewed label), Sync (only when pressed), Install, Off, On, Remove (asks first). Talks to /api/market/* (market-routes.js).
// One entry per disease (task D2): its pathway and profile are installed, switched and removed together.
// Built-in diseases show as installed, "built in" (S13.06c4).
// Text only (textContent). Nothing is stored in the browser. Nothing installs by itself. Self-test: node --test test/market-ui.test.js
(function () {
'use strict';
const el = id => document.getElementById(id);
const node = (tag, text) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; return n; };
const clear = n => { while (n.firstChild) n.removeChild(n.firstChild); };
const KIND = { pathway: 'Pathway', profile: 'Profile' };
let busy = false, asking = null, last = null;

const say = (t, bad, good) => { const m = el('mkMsg'); m.textContent = t; m.className = bad ? 'chip bad' : good ? 'chip ok' : 'muted'; };
const keyOf = x => `${x.kind}|${x.id}`;
const label = x => `${KIND[x.kind] || x.kind}: ${x.title || x.id}`;
const state = x => (x.draft ? 'draft' : 'reviewed');

function button(text, onClick, disabled) {
  const b = node('button', text); b.type = 'button'; b.disabled = !!disabled; b.addEventListener('click', onClick); return b;
}

function row(x, installed) {
  const box = node('div'); box.className = 'card';
  box.appendChild(node('h4', `${label(x)} (${state(x)})`));
  const meta = [`version ${x.version}`, installed ? (installed.on ? 'installed, on' : 'installed, off') : 'not installed'];
  if (installed) meta.push(installed.by === 'built-in' ? `built in, installed on the first start (${installed.at})` : `by ${installed.by} at ${installed.at}`);   // S13.06c4
  box.appendChild(node('p', meta.join('; ') + '.'));
  if (x.newerOffered) box.appendChild(node('p', 'The Marketplace now offers a different version. It is not applied; the pinned version stays.'));
  const p = node('p');
  if (!installed) p.appendChild(button('Install', () => act('install', x)));
  else {
    p.appendChild(button(installed.on ? 'Off' : 'On', () => act(installed.on ? 'off' : 'on', x)));
    if (asking === keyOf(x)) {
      p.appendChild(node('span', ' Remove this item? '));
      p.appendChild(button('Yes, remove', () => act('remove', x)));
      p.appendChild(button('Cancel', () => { asking = null; draw(last); }));
    } else p.appendChild(button('Remove', () => { asking = keyOf(x); draw(last); }));
  }
  box.appendChild(p);
  return box;
}

function diseaseRow(d) {
  const box = node('div'); box.className = 'card';
  box.appendChild(node('h4', `Disease: ${d.title || d.id} (${state(d)})`));
  box.appendChild(node('p', `version ${d.version}; ${d.partly ? 'partly installed or on' : d.installed ? (d.on ? 'installed, on' : 'installed, off') : 'not installed'}; pathway ${d.pathway} and profile ${d.id}.`));
  if (d.newerOffered) box.appendChild(node('p', 'The Marketplace now offers a different version. It is not applied; the pinned version stays.'));
  const p = node('p'), go = a => () => call('/api/market/disease/' + a, 'POST', { id: d.id }, DONE[a]);
  const some = d.installed || d.partly;
  if (!d.installed) p.appendChild(button('Install', go('install')));
  else {
    if (!d.on) p.appendChild(button('On', go('on')));
    if (d.on || d.partly) p.appendChild(button('Off', go('off')));
  }
  if (some) {
    const key = `disease|${d.id}`;
    if (asking === key) {
      p.appendChild(node('span', ' Remove this disease? '));
      p.appendChild(button('Yes, remove', go('remove')));
      p.appendChild(button('Cancel', () => { asking = null; draw(last); }));
    } else p.appendChild(button('Remove', () => { asking = key; draw(last); }));
  }
  box.appendChild(p);
  return box;
}

function draw(j) {
  last = j;
  const box = el('mkList'); clear(box);
  const installed = new Map((j.installed || []).map(i => [keyOf(i), i]));
  const offered = j.offered || [];
  const diseases = j.diseases || [], paired = new Set(diseases.flatMap(d => [`pathway|${d.pathway}`, `profile|${d.id}`]));   // shown once, as the disease
  for (const d of diseases) box.appendChild(diseaseRow(d));
  for (const x of offered) if (!paired.has(keyOf(x))) box.appendChild(row({ ...x }, installed.get(keyOf(x))));
  const gone = (j.installed || []).filter(i => !paired.has(keyOf(i)) && !offered.some(o => keyOf(o) === keyOf(i)));
  if (gone.length) {
    box.appendChild(node('p', 'Installed, but not in the list the Marketplace offers now:'));
    for (const i of gone) box.appendChild(row({ ...i, newerOffered: false }, i));
  }
  if (!offered.length && !gone.length && !diseases.length) box.appendChild(node('p', 'Nothing is offered or installed.'));
  if (!offered.length) box.appendChild(node('p', 'Press Sync to see what the Marketplace offers. An item you remove can be installed again from there.'));   // S13.06c4
}

async function call(path, method, body, done) {
  if (busy) return;
  busy = true; for (const b of el('mkCard').querySelectorAll('button')) b.disabled = true;
  try {
    const j = await api(path, { method, body });
    asking = null; draw(j); say(done, false, true);
    if (method === 'POST' && path !== '/api/market/sync' && typeof CustomEvent === 'function' && document.dispatchEvent) document.dispatchEvent(new CustomEvent('market-changed'));   // L3: the page reads its lists again
  } catch (e) {
    if (e.status === 403) { clear(el('mkList')); say('Only an administrator can use the Marketplace.', true); }
    else { if (e.data && Array.isArray(e.data.installed)) draw({ installed: e.data.installed, offered: [], diseases: e.data.diseases }); say(e.message, true); }
  } finally { busy = false; for (const b of el('mkCard').querySelectorAll('button')) b.disabled = false; }
}

const DONE = { install: 'Installed.', on: 'Switched on.', off: 'Switched off.', remove: 'Removed. It can be installed again from the Marketplace (Sync first).' };
const act = (a, x) => call('/api/market/' + a, 'POST', { kind: x.kind, id: x.id }, DONE[a]);
const load = () => call('/api/market/items', 'GET', undefined, 'Read from the last synced copy, checked just now.');
const sync = () => call('/api/market/sync', 'POST', {}, 'Synced and checked. Nothing was installed.');

document.addEventListener('DOMContentLoaded', () => {
  const on = (id, type, fn) => { const n = el(id); if (n) n.addEventListener(type, fn); };
  on('mkSync', 'click', sync);
  on('mkRefresh', 'click', load);
  const card = el('mkCard'); if (card) card.addEventListener('toggle', () => { if (card.open && !last) load(); });
});
})();
