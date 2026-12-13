'use strict';
// Checks for row C5a: case snapshot header in the Case workspace. The page scripts run against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['snPick', 'snRefresh', 'snMsg', 'snBody', 'basketChip'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, style: {}, children: [], hidden: false, attrs: {}, listeners: {}, setAttribute(k, x) { this.attrs[k] = x; },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); }, get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t, ev) { for (const f of this.listeners[t] || []) await f({ preventDefault() {}, ...ev }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  const doc = { getElementById: id => els[id], createElement: () => mk(), addEventListener(t, f) { (doc.l = doc.l || []).push([t, f]); },
    dispatchEvent(ev) { for (const [t, f] of doc.l || []) if (t === ev.type) f(ev); } };
  return { doc, els };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const detail = (over = {}) => ({ success: true, scope: 'batch:demo_1', batch: 'demo_1', patient: { id: 'p1', caseKey: 'batch:demo_1/p1', gender: 'female', ageYears: 62 },
  conditions: [], medications: [], allergies: [], timeline: [], undated: {}, truncated: {}, ...over });

async function boot(responder, keys = []) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, URLSearchParams, location: { hash: '', assign() {} },
    // the blocks added after C5a ask their own routes and have their own tests: answered empty here, not counted
    fetch: async p => { if (!p.startsWith('/api/explorer/')) return reply(200, {}); calls.push(p); return responder(p, calls); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('snPick'))) vm.runInContext(code, sb);
  vm.runInContext(`S.basket = ${JSON.stringify(keys)}`, sb);
  for (const [t, f] of d.doc.l.slice()) if (t === 'DOMContentLoaded') await f();
  await new Promise(r => setImmediate(r));   // the first load starts from an event and is not awaited by the page
  const setBasket = async list => { vm.runInContext(`setBasket(${JSON.stringify(list)})`, sb); await new Promise(r => setImmediate(r)); };
  // label -> list of texts (bullets or a single span; a note comes after the bullets)
  const HEAD = ['Case', 'Age and sex', 'Key problems', 'Active drugs', 'Allergies', 'Date range'];
  const items = () => Object.fromEntries(d.els.snBody.children.filter(b => HEAD.includes(b.children[0].textContent)).map(b => { const n = b.children[1]; return [b.children[0].textContent, n.children.length ? n.children.flatMap(c => (c.children.length ? c.children.map(x => x.textContent) : [c.textContent])) : [n.textContent]]; }));
  return { d, calls, items, setBasket };
}
const one = (over, keys = ['batch:demo_1/p1']) => boot(() => reply(200, detail(over)), keys);

test('static: the snapshot sits inside the workspace markers, no storage or innerHTML', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:workspace -->'), index.indexOf('<!-- END:workspace -->'));
  assert.strictEqual((block.match(/<section /g) || []).length, 1);
  for (const id of IDS.filter(x => x !== 'basketChip')) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('empty basket: a prompt, picker and Refresh off, no request', async () => {
  const { d, calls } = await boot(() => reply(200, detail()));
  assert.strictEqual(calls.length, 0); assert.strictEqual(d.els.snPick.disabled, true); assert.strictEqual(d.els.snRefresh.disabled, true);
  assert.strictEqual(d.els.snMsg.textContent, 'Add a case to the basket to see its snapshot.'); assert.strictEqual(d.els.snBody.children.length, 0);
});

test('the request uses batchId for a batch scope and batchGroup for a group scope', async () => {
  const a = await one({}); assert.deepStrictEqual(a.calls, ['/api/explorer/patient?id=p1&batchId=demo_1']);
  const b = await one({ scope: 'group:demo' }, ['group:demo/q.1-x']); assert.deepStrictEqual(b.calls, ['/api/explorer/patient?id=q.1-x&batchGroup=demo']);
});

test('shows age and sex, only source-active problems and drugs with a count of the rest, allergies, and the date range', async () => {
  const { items, d } = await one({
    conditions: [{ display: 'Diabetes', status: 'active' }, { code: 'N18', status: 'resolved' }, { display: 'Asthma', status: 'Active' }],
    medications: [{ display: 'Metformin', status: 'active' }, { display: 'Old drug', status: 'stopped' }],
    allergies: [{ substance: 'Penicillin', reaction: 'rash', severity: 'severe' }, { substance: 'Latex' }],
    timeline: [{ date: '2019-03-01' }, { date: '2021-01-01', end: '2021-01-09' }, { date: '2020-05-05' }], undated: { medication: 1, allergy: 2 } });
  assert.deepStrictEqual(items(), {
    Case: ['p1 (batch:demo_1)'], 'Age and sex': ['62 years, female'],
    'Key problems': ['Diabetes (active)', 'Asthma (Active)', '1 not shown (not active, or no status).'], 'Active drugs': ['Metformin (active)', '1 not shown (not active, or no status).'],
    Allergies: ['Penicillin, rash, severe', 'Latex'], 'Date range': ['2019-03-01 to 2021-01-09; 3 undated record(s)'] });
  assert.strictEqual(d.els.snMsg.textContent, '');
});

test('when no row carries a status all are listed with a note; empty lists say none, never invent', async () => {
  const a = await one({ conditions: [{ display: 'Diabetes' }, { code: 'I10' }], medications: [], allergies: [], patient: { id: 'p1', gender: null, ageYears: null } });
  const i = a.items();
  assert.deepStrictEqual(i['Key problems'], ['Diabetes', 'I10', 'Status not recorded in the data, so all are listed.']);
  assert.deepStrictEqual(i['Active drugs'], ['None recorded.']); assert.deepStrictEqual(i.Allergies, ['None recorded.']); assert.deepStrictEqual(i['Age and sex'], ['age not recorded, sex not recorded']); assert.deepStrictEqual(i['Date range'], ['No dated records.']);
  const b = await one({ conditions: [{ display: 'Old', status: 'resolved' }] });
  assert.deepStrictEqual(b.items()['Key problems'], ['None recorded as active.', '1 not shown (not active, or no status).']);
});

test('a long list is capped at 8 with a count, and a truncated timeline is flagged', async () => {
  const { items } = await one({ conditions: Array.from({ length: 11 }, (_, i) => ({ display: 'C' + i, status: 'active' })), timeline: [{ date: '2020-01-01' }], truncated: { timeline: true } });
  const k = items()['Key problems']; assert.strictEqual(k.length, 9); assert.strictEqual(k[8], 'and 3 more'); assert.deepStrictEqual(items()['Date range'], ['2020-01-01 to 2020-01-01 (timeline truncated)']);
});

test('text from the data is shown as text, never as markup', async () => {
  const { items } = await one({ conditions: [{ display: '<img src=x onerror=alert(1)>', status: 'active' }] });
  assert.strictEqual(items()['Key problems'][0], '<img src=x onerror=alert(1)> (active)');
});

test('several cases: the picker lists them, the first loads, choosing loads that one, adding does not reload', async () => {
  const { d, calls, setBasket } = await boot(p => reply(200, detail({ patient: { id: p.match(/id=([^&]+)/)[1], gender: 'male', ageYears: 40 } })), ['batch:demo_1/p1', 'batch:demo_1/p2']);
  assert.deepStrictEqual(d.els.snPick.children.map(o => o.value), ['batch:demo_1/p1', 'batch:demo_1/p2']); assert.strictEqual(d.els.snPick.disabled, false);
  assert.deepStrictEqual(calls, ['/api/explorer/patient?id=p1&batchId=demo_1']);
  await d.els.snPick.fire('change', { target: { value: 'batch:demo_1/p2' } }); assert.strictEqual(calls.length, 2); assert.match(calls[1], /id=p2/);
  await setBasket(['batch:demo_1/p1', 'batch:demo_1/p2', 'batch:demo_1/p3']); assert.strictEqual(calls.length, 2); assert.strictEqual(d.els.snPick.value, 'batch:demo_1/p2');
  await setBasket(['batch:demo_1/p1', 'batch:demo_1/p3']); assert.strictEqual(calls.length, 3); assert.match(calls[2], /id=p1/);   // the shown case left the basket
  await setBasket([]); assert.strictEqual(d.els.snBody.children.length, 0); assert.strictEqual(d.els.snPick.disabled, true);
});

test('a server refusal is shown with the body cleared; Refresh asks again', async () => {
  let fail = true;
  const { d, calls } = await boot(() => (fail ? reply(409, { error: 'That patient id exists in several batches of the group; pass batch=.' }) : reply(200, detail())), ['group:demo/p1']);
  assert.strictEqual(d.els.snMsg.textContent, 'That patient id exists in several batches of the group; pass batch=.'); assert.match(d.els.snMsg.className, /bad/); assert.strictEqual(d.els.snBody.children.length, 0);
  fail = false; await d.els.snRefresh.fire('click'); assert.strictEqual(calls.length, 2); assert.ok(d.els.snBody.children.length >= 6); assert.doesNotMatch(d.els.snMsg.className, /bad/);
  fail = true; await d.els.snRefresh.fire('click');   // an error after a good load must not leave the old snapshot on screen
  assert.strictEqual(d.els.snBody.children.length, 0); assert.match(d.els.snMsg.className, /bad/);
});

test('a slow reply for a case that is no longer shown is dropped', async () => {
  let release; const slow = new Promise(r => { release = r; });
  const { d, items } = await boot(p => (p.includes('id=p1') ? slow.then(() => reply(200, detail({ patient: { id: 'p1', gender: 'male', ageYears: 1 } }))) : reply(200, detail({ patient: { id: 'p2', gender: 'male', ageYears: 2 } }))), ['batch:demo_1/p1', 'batch:demo_1/p2']);
  await d.els.snPick.fire('change', { target: { value: 'batch:demo_1/p2' } }); release(); await new Promise(r => setImmediate(r));
  assert.deepStrictEqual(items().Case, ['p2 (batch:demo_1)']);
});
