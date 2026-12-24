'use strict';
// Checks for row C3a: Explorer tab (scope picker, filters, paged table). The page script runs against a tiny fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const scripts = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const IDS = ['exScope', 'exQ', 'exConcept', 'exGender', 'exAgeMin', 'exAgeMax', 'exHasDates', 'exHasCodes', 'exSort', 'exDrawer', 'exDrawerTitle', 'exClose', 'exRecMsg', 'exAdd', 'exOpen', 'exBasketMsg', 'exTimeline', 'exTimeNote', 'basketChip', 'exTabs', 'exRecHead', 'exRecBody', 'exSearch', 'exMsg', 'exBody', 'exPrev', 'exNext', 'exPage', 'exPager', 'exWrap', 'exEmpty', 'exEmptyText', 'exClear', 'exListMsg', 'exStatus'];

function makeDom() {
  const mk = () => ({ value: '', textContent: '', className: '', disabled: false, children: [], style: {}, title: '', hidden: false, attrs: {}, setAttribute(k, x) { this.attrs[k] = x; }, listeners: {}, classList: { toggle() {}, add() {}, remove() {} },
    appendChild(c) { this.children.push(c); }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); },
    get firstChild() { return this.children[0] || null; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    async fire(t) { for (const f of this.listeners[t] || []) await f({ preventDefault() {} }); } });
  const els = {}; for (const id of IDS) els[id] = mk();
  els.exScope.children.push(mk());   // the placeholder option
  const tabBtn = mk();
  const doc = { getElementById: id => els[id], createElement: () => mk(), createElementNS: (ns, tag) => ({ ...mk(), ns, tag }), querySelector: () => tabBtn,
    querySelectorAll: sel => (sel.includes('data-tab') ? ['connect', 'explorer', 'workspace'].map(n => ({ dataset: { tab: n }, setAttribute() {} })) : []), dispatchEvent() {}, addEventListener(t, f) { (doc.l = doc.l || []).push([t, f]); } };
  return { doc, els, tabBtn };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const OVERVIEW = { success: true, batches: [{ batchId: 'demo_1' }, { batchId: 'demo_2' }], batchGroups: [{ baseName: 'demo', batchCount: 2, batches: ['demo_1', 'demo_2'] }] };
const row = (id, over = {}) => ({ patientId: id, batch: 'demo_1', gender: 'female', ageYears: 40, inMultipleBatches: false, counts: { records: 12 }, ...over });
const rich = (id, c, fit) => row(id, { counts: { records: 12, conditions: 0, medications: 0, labs: 0, encounters: 0, allergies: 0, ...c }, modeFit: fit });

async function boot(responder) {
  const d = makeDom(), calls = [];
  const sb = { document: d.doc, window: {}, history: { replaceState() {} }, CustomEvent: class {}, URLSearchParams, location: { hash: '', assign() {} },
    fetch: async (p, init) => { calls.push(p); return responder(p, calls); } };
  vm.createContext(sb);
  vm.runInContext(scripts.find(x => x.includes('async function api')) + '\nthis.$ = $;', sb);
  d.doc.l = [];
  for (const code of scripts.filter(x => x.includes('exScope'))) vm.runInContext(code, sb);
  for (const [t, f] of d.doc.l) if (t === 'DOMContentLoaded') await f();
  return { d, calls, S: () => vm.runInContext('S', sb) };
}
const cellsOf = d => d.els.exBody.children.map(tr => tr.children.map(td => td.textContent));

test('static: explorer section keeps one section inside its markers, no storage, no innerHTML', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:explorer -->'), index.indexOf('<!-- END:explorer -->'));
  assert.strictEqual((block.match(/<section /g) || []).length, 1);
  assert.match(block, /id="tab-explorer"/);
  for (const id of IDS.filter(x => x !== 'basketChip')) assert.ok(block.includes(`id="${id}"`), id);
  assert.doesNotMatch(block, /innerHTML|localStorage|sessionStorage|eval\(/);
});

test('scope picker lists groups then batches from db-overview', async () => {
  const { d } = await boot(p => reply(200, OVERVIEW));
  assert.deepStrictEqual(d.els.exScope.children.slice(1).map(o => o.value), ['group:demo', 'batch:demo_1', 'batch:demo_2']);
});

test('search sends scope and only the filters that are filled, and renders the rows with text only', async () => {
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 2, patients: [row('p1'), row('p2<b>', { gender: null, ageYears: null, inMultipleBatches: true })] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; d.els.exQ.value = ' p1 '; d.els.exGender.value = 'female'; d.els.exAgeMin.value = '18'; d.els.exHasCodes.value = 'true';
  await d.els.exSearch.fire('click');
  const url = new URL('http://x' + calls.find(c => c.startsWith('/api/explorer/patients')));
  assert.deepStrictEqual([...url.searchParams].sort(), [['ageMin', '18'], ['batchId', 'demo_1'], ['gender', 'female'], ['hasCodes', 'true'], ['limit', '25'], ['offset', '0'], ['q', 'p1']]);
  assert.deepStrictEqual(cellsOf(d).map(r => r.slice(0, 5)), [['p1', 'demo_1', '40', 'female', '12'], ['p2<b> (several batches)', 'demo_1', '', '', '12']]);
  assert.strictEqual(d.els.exPage.textContent, '1 to 2 of 2');
});

test('a group scope uses batchGroup; no scope chosen makes no call', async () => {
  const { d, calls } = await boot(p => reply(200, { total: 0, patients: [], ...OVERVIEW }));
  d.els.exScope.value = '';   // the placeholder, picked by hand
  await d.els.exSearch.fire('click');
  assert.ok(!calls.some(c => c.startsWith('/api/explorer/patients')));
  d.els.exScope.value = 'group:demo'; await d.els.exSearch.fire('click');
  const last = calls[calls.length - 1];
  assert.match(last, /batchGroup=demo/); assert.doesNotMatch(last, /batchId=/);
  assert.strictEqual(d.els.exMsg.textContent, 'No patients match these filters.');
});

test('paging: Next and Previous move the offset by 25 and the buttons follow the total', async () => {
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 60, patients: [row('p')] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  assert.strictEqual(d.els.exPrev.disabled, true); assert.strictEqual(d.els.exNext.disabled, false);
  await d.els.exNext.fire('click');
  assert.match(calls[calls.length - 1], /offset=25/); assert.strictEqual(d.els.exPrev.disabled, false);
  await d.els.exPrev.fire('click');
  assert.match(calls[calls.length - 1], /offset=0/);
});

test('a new search starts again at offset 0, and a server error is shown, not thrown', async () => {
  let fail = false;
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patients') ? (fail ? reply(400, { error: 'ageMin cannot be above ageMax.' }) : reply(200, { total: 60, patients: [row('p')] })) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click'); await d.els.exNext.fire('click');
  fail = true; await d.els.exSearch.fire('click');
  assert.match(calls[calls.length - 1], /offset=0/);
  assert.strictEqual(d.els.exMsg.textContent, 'ageMin cannot be above ageMax.');
  assert.match(d.els.exMsg.className, /bad/);
});

test('on the last page Next is disabled', async () => {
  const { d } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: [row('p')] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  assert.strictEqual(d.els.exNext.disabled, true); assert.strictEqual(d.els.exPrev.disabled, true);
});

test('richness bars are scaled per domain to the largest value on the page, with a text tooltip', async () => {
  const pats = [rich('a', { conditions: 10, labs: 4 }), rich('b', { conditions: 5, labs: 4, allergies: 2 })];
  const { d } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 2, patients: pats }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  const bars = tr => tr.children[5].children[0].children.map(b => b.style.height);
  assert.deepStrictEqual(bars(d.els.exBody.children[0]), ['100%', '0%', '100%', '0%', '0%']);
  assert.deepStrictEqual(bars(d.els.exBody.children[1]), ['50%', '0%', '100%', '0%', '100%']);
  assert.ok(d.els.exBody.children[0].children[5].children[0].children.every(b => b.className === 'exbar'));
  assert.strictEqual(d.els.exBody.children[1].children[5].children[0].title, 'Conditions: 5, Medications: 0, Labs: 4, Encounters: 0, Allergies: 2');
});

test('mode-fit chips show V1, V2, V4 and mark the ones the patient cannot run', async () => {
  const pats = [rich('a', {}, { v1: true, v2: false, v4: true })];
  const { d } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: pats }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  const chips = d.els.exBody.children[0].children[6].children;
  assert.deepStrictEqual(chips.map(c => c.textContent), ['V1', 'V2', 'V4']);
  assert.deepStrictEqual(chips.map(c => /\boff\b/.test(c.className)), [false, true, false]);
  assert.deepStrictEqual(chips.map(c => c.title), ['V1 ready', 'V2 not available for this patient', 'V4 ready']);
});

test('sort: richness is sent when chosen and left out for the default order', async () => {
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 0, patients: [] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  assert.doesNotMatch(calls[calls.length - 1], /sort=/);
  d.els.exSort.value = 'richness'; await d.els.exSearch.fire('click');
  assert.match(calls[calls.length - 1], /sort=richness/);
});

// ---- C3c: preview drawer ----
const DETAIL = {
  success: true, patient: { id: 'p1' }, counts: { conditions: 2, medications: 1, labs: 2, procedures: 0, encounters: 1, allergies: 1, immunizations: 1 },
  conditions: [{ date: '2020-01-02', code: '44054006', display: 'Type 2 diabetes<i>', status: 'active', note: null }, { date: null, code: 'X1', display: 'Other', status: null, note: 'n' }],
  medications: [{ date: '2021-03-04', code: 'M1', display: 'Metformin', status: 'active', dosage: '500 mg bd' }],
  labs: [{ date: '2022-05-06', code: 'L1', display: 'HbA1c', value: 7.5, textValue: null, unit: '%', flag: 'high', range: { low: null, high: 6.5, unit: '%', appliesTo: 'everyone', source: 'demo default, not clinician reviewed' } }, { date: null, code: 'L2', display: 'Note', value: null, textValue: 'positive', unit: null, flag: null, flagNote: 'unit differs, not judged' }],
  procedures: [], encounters: [{ start: '2022-01-01', end: '2022-01-03', class: 'IMP', type: 'Inpatient', reason: 'Chest pain', status: 'finished' }],
  allergies: [{ substance: 'Penicillin', reaction: 'Rash', severity: 'mild' }], immunizations: [{ date: '2019-10-10', code: 'V1', display: 'Flu' }], truncated: {},
};
async function withList(detail, patients) {
  const b = await boot(p => p.startsWith('/api/explorer/patient?') ? (typeof detail === 'function' ? detail(p) : reply(200, detail)) : p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: patients || [row('p1')] }) : reply(200, OVERVIEW));
  b.d.els.exScope.value = 'batch:demo_1'; await b.d.els.exSearch.fire('click'); return b;
}
const rowsText = d => d.els.exRecBody.children.map(tr => tr.children.map(td => td.textContent));

test('drawer: clicking a row opens it, asks for that patient in the loaded scope, and shows one tab per domain with counts', async () => {
  const { d, calls } = await withList(DETAIL);
  await d.els.exBody.children[0].fire('click');
  const url = new URL('http://x' + calls.find(c => c.startsWith('/api/explorer/patient?')));
  assert.deepStrictEqual([...url.searchParams].sort(), [['batchId', 'demo_1'], ['id', 'p1']]);
  assert.strictEqual(d.els.exDrawer.hidden, false);
  assert.strictEqual(d.els.exDrawerTitle.textContent, 'Patient p1');
  assert.deepStrictEqual(d.els.exTabs.children.map(b => b.textContent), ['Conditions (2)', 'Medications (1)', 'Observations (2)', 'Procedures (0)', 'Encounters (1)', 'Allergies (1)', 'Immunizations (1)']);
  assert.strictEqual(d.els.exTabs.children[0].attrs['aria-selected'], 'true');
});

test('drawer: every domain tab shows its own columns and values, as text', async () => {
  const { d } = await withList(DETAIL);
  await d.els.exBody.children[0].fire('click');
  const heads = () => d.els.exRecHead.children.map(th => th.textContent);
  assert.deepStrictEqual(heads(), ['Date', 'Code', 'Display', 'Status', 'Note']);
  assert.deepStrictEqual(rowsText(d), [['2020-01-02', '44054006', 'Type 2 diabetes<i>', 'active', ''], ['', 'X1', 'Other', '', 'n']]);
  const go = async i => { await d.els.exTabs.children[i].fire('click'); };
  await go(1); assert.deepStrictEqual(heads(), ['Date', 'Code', 'Display', 'Status', 'Dosage']); assert.deepStrictEqual(rowsText(d), [['2021-03-04', 'M1', 'Metformin', 'active', '500 mg bd']]);
  await go(2); assert.deepStrictEqual(heads(), ['Date', 'Code', 'Display', 'Value', 'Flag', 'Range']); assert.deepStrictEqual(rowsText(d), [['2022-05-06', 'L1', 'HbA1c', '7.5 %', 'high', 'up to 6.5 % (everyone; demo default, not clinician reviewed)'], ['', 'L2', 'Note', 'positive', 'unit differs, not judged', '']]);
  await go(3); assert.deepStrictEqual(rowsText(d), []); assert.strictEqual(d.els.exRecMsg.textContent, 'No records in this domain.');
  await go(4); assert.deepStrictEqual(heads(), ['Start', 'End', 'Class', 'Type', 'Reason', 'Status']); assert.deepStrictEqual(rowsText(d), [['2022-01-01', '2022-01-03', 'IMP', 'Inpatient', 'Chest pain', 'finished']]);
  await go(5); assert.deepStrictEqual(heads(), ['Substance', 'Reaction', 'Severity']); assert.deepStrictEqual(rowsText(d), [['Penicillin', 'Rash', 'mild']]);
  await go(6); assert.deepStrictEqual(heads(), ['Date', 'Code', 'Display']); assert.deepStrictEqual(rowsText(d), [['2019-10-10', 'V1', 'Flu']]);
  assert.strictEqual(d.els.exTabs.children[6].attrs['aria-selected'], 'true'); assert.strictEqual(d.els.exTabs.children[0].attrs['aria-selected'], 'false');
});

test('drawer: Active only hides inactive conditions and drugs, keeps unstated ones, and All brings them back', async () => {
  const { d } = await withList({ ...DETAIL, conditions: [{ code: 'A', status: 'active' }, { code: 'B', status: 'resolved' }, { code: 'C' }] });
  await d.els.exBody.children[0].fire('click');
  const codes = () => rowsText(d).map(r => r[1]);
  d.els.exStatus.value = 'active'; await d.els.exStatus.fire('change');
  assert.deepStrictEqual(codes(), ['A', 'C']);
  assert.strictEqual(d.els.exTabs.children[0].textContent, 'Conditions (2)');
  assert.strictEqual(d.els.exRecMsg.textContent, '1 inactive hidden.');
  d.els.exStatus.value = 'all'; await d.els.exStatus.fire('change');
  assert.deepStrictEqual(codes(), ['A', 'B', 'C']);
});

test('drawer: group scope sends the patient batch; a truncated domain says so; Enter key opens too', async () => {
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patient?') ? reply(200, { ...DETAIL, truncated: { conditions: true } }) : p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: [row('p1', { batch: 'demo_2' })] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'group:demo'; await d.els.exSearch.fire('click');
  const tr = d.els.exBody.children[0]; assert.strictEqual(tr.tabIndex, 0);
  for (const f of tr.listeners.keydown) await f({ key: 'Escape', preventDefault() {} });
  assert.ok(!calls.some(c => c.startsWith('/api/explorer/patient?')), 'other keys do nothing');
  for (const f of tr.listeners.keydown) await f({ key: 'Enter', preventDefault() {} });
  await new Promise(r => setImmediate(r));
  const url = new URL('http://x' + calls.find(c => c.startsWith('/api/explorer/patient?')));
  assert.deepStrictEqual([...url.searchParams].sort(), [['batch', 'demo_2'], ['batchGroup', 'demo'], ['id', 'p1']]);
  assert.strictEqual(d.els.exRecMsg.textContent, 'Only the first rows are shown.');
});

test('drawer: a server error is shown in the drawer, and Close hides it and drops a late reply', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const { d } = await withList(async () => { await gate; return reply(200, DETAIL); });
  const pending = d.els.exBody.children[0].fire('click');
  await new Promise(r => setImmediate(r));
  assert.strictEqual(d.els.exRecMsg.textContent, 'Loading...');
  await d.els.exClose.fire('click'); assert.strictEqual(d.els.exDrawer.hidden, true);
  release(); await pending;
  assert.strictEqual(d.els.exTabs.children.length, 0, 'late reply ignored');
  const e = await withList(() => reply(409, { error: 'That id is in several batches.' }));
  await e.d.els.exBody.children[0].fire('click');
  assert.strictEqual(e.d.els.exRecMsg.textContent, 'That id is in several batches.');
});

test('drawer: a late error after Close is ignored; a new patient opens on the first tab', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const a = await withList(async () => { await gate; return reply(500, { error: 'boom' }); });
  const pending = a.d.els.exBody.children[0].fire('click');
  await new Promise(r => setImmediate(r));
  await a.d.els.exClose.fire('click'); release(); await pending;
  assert.notStrictEqual(a.d.els.exRecMsg.textContent, 'boom');
  const b = await withList(DETAIL);
  await b.d.els.exBody.children[0].fire('click'); await b.d.els.exTabs.children[2].fire('click');
  assert.strictEqual(b.d.els.exTabs.children[2].attrs['aria-selected'], 'true');
  await b.d.els.exBody.children[0].fire('click');
  assert.deepStrictEqual(b.d.els.exTabs.children.map(x => x.attrs['aria-selected']), ['true', 'false', 'false', 'false', 'false', 'false', 'false']);
});

test('drawer: a row opens in the scope it was listed under, even after a failed search for another scope', async () => {
  let failList = false;
  const { d, calls } = await boot(p => p.startsWith('/api/explorer/patient?') ? reply(200, DETAIL) : p.startsWith('/api/explorer/patients') ? (failList ? reply(500, { error: 'x' }) : reply(200, { total: 1, patients: [row('p1')] })) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  failList = true; d.els.exScope.value = 'group:demo'; await d.els.exSearch.fire('click');
  await d.els.exBody.children[0].fire('click');
  const last = calls[calls.length - 1];
  assert.match(last, /batchId=demo_1/); assert.doesNotMatch(last, /batchGroup/);
});

// ---- C3d: timeline, Add to basket, Open as single case ----
const TL = { ...DETAIL, patient: { id: 'p1', caseKey: 'batch:demo_1/p1' }, undated: { condition: 1, allergy: 1 }, truncated: {},
  timeline: [{ date: '2020-01-01', type: 'condition', label: 'Diabetes', code: 'C', end: null }, { date: '2020-07-01', type: 'lab', label: 'HbA1c: 7.5 %', code: 'L', end: null },
    { date: '2021-01-01', type: 'encounter', label: 'Inpatient', code: 'IMP', end: '2021-01-03' }] };
const svgOf = d => d.els.exTimeline.children[0];
const kids = (svg, tag) => svg.children.filter(c => c.tag === tag);
async function opened(detail, patients, key) {
  const b = await withList(detail, patients);
  await b.d.els.exBody.children[0].fire('click'); return b;
}

test('timeline: plain SVG, one dot per dated record in its type lane, placed by date, with a text tooltip', async () => {
  const { d } = await opened(TL);
  const svg = svgOf(d); assert.strictEqual(svg.tag, 'svg');
  const dots = kids(svg, 'circle');
  assert.deepStrictEqual(dots.map(c => c.attrs.class), ['tl-dot tl-condition', 'tl-dot tl-lab', 'tl-dot tl-encounter']);
  const xs = dots.map(c => Number(c.attrs.cx)); assert.ok(xs[0] < xs[1] && xs[1] < xs[2], 'ordered by date');
  assert.ok(Math.abs((xs[1] - xs[0]) / (xs[2] - xs[0]) - 182 / 366) < 0.01, 'proportional to time');
  const ys = dots.map(c => Number(c.attrs.cy)); assert.strictEqual(new Set(ys).size, 3, 'different lanes');
  assert.deepStrictEqual(dots.map(c => c.children[0].textContent), ['2020-01-01: Diabetes', '2020-07-01: HbA1c: 7.5 %', '2021-01-01 to 2021-01-03: Inpatient']);
  assert.deepStrictEqual(kids(svg, 'text').slice(-2).map(t => t.textContent), ['2020-01-01', '2021-01-01']);
  assert.strictEqual(d.els.exTimeNote.textContent, 'Undated, not drawn: 1 condition, 1 allergy.');
});

test('timeline: nothing dated draws no chart and says so; one date sits mid-chart; a stale chart is cleared', async () => {
  const none = await opened({ ...TL, timeline: [], undated: {} });
  assert.strictEqual(none.d.els.exTimeline.children.length, 0); assert.match(none.d.els.exTimeNote.textContent, /No dated records to draw/);
  const one = await opened({ ...TL, timeline: [TL.timeline[0]], truncated: { timeline: true } });
  const dot = kids(svgOf(one.d), 'circle')[0]; assert.ok(Number(dot.attrs.cx) > 200 && Number(dot.attrs.cx) < 500);
  assert.match(one.d.els.exTimeNote.textContent, /cut at the server limit/);
  await one.d.els.exBody.children[0].fire('click');
  assert.strictEqual(one.d.els.exTimeline.children.length, 1, 'redrawn, not stacked');
  const bad = await opened(TL); await bad.d.els.exClose.fire('click');
});

test('basket buttons are disabled until a patient with a case key is loaded', async () => {
  const nokey = await opened({ ...TL, patient: { id: 'p1', caseKey: null } });
  assert.strictEqual(nokey.d.els.exAdd.disabled, true); assert.strictEqual(nokey.d.els.exOpen.disabled, true);
  const ok = await opened(TL); assert.strictEqual(ok.d.els.exAdd.disabled, false); assert.strictEqual(ok.d.els.exOpen.disabled, false);
  const err = await opened(() => reply(404, { error: 'nope' })); assert.strictEqual(err.d.els.exAdd.disabled, true);
});

test('Add to basket: adds the case key to the header chip, ignores repeats, and says so', async () => {
  const b = await opened(TL);
  await b.d.els.exAdd.fire('click');
  assert.deepStrictEqual([...b.S().basket], ['batch:demo_1/p1']); assert.strictEqual(b.d.els.basketChip.textContent, '1 case');
  await b.d.els.exAdd.fire('click');
  assert.strictEqual(b.S().basket.length, 1); assert.strictEqual(b.d.els.exBasketMsg.textContent, 'Already in the basket.');
});

test('Add to basket: refuses a second scope and a 21st case, and leaves the basket as it was', async () => {
  const b = await opened(TL);
  b.S().basket.push('group:demo/zz');
  await b.d.els.exAdd.fire('click');
  assert.strictEqual(b.S().basket.length, 1); assert.match(b.d.els.exBasketMsg.textContent, /same batch or group/);
  b.S().basket.length = 0; for (let i = 0; i < 20; i++) b.S().basket.push('batch:demo_1/q' + i);
  await b.d.els.exAdd.fire('click');
  assert.strictEqual(b.S().basket.length, 20); assert.match(b.d.els.exBasketMsg.textContent, /at most 20/);
});

test('Open as single case: the basket becomes exactly this case and the Case workspace opens', async () => {
  const b = await opened(TL);
  b.S().basket.push('batch:demo_1/other', 'batch:demo_1/more');
  await b.d.els.exOpen.fire('click');
  assert.deepStrictEqual([...b.S().basket], ['batch:demo_1/p1']); assert.strictEqual(b.d.els.basketChip.textContent, '1 case');
  assert.strictEqual(b.S().tab, 'workspace');
});

test('basket is in memory only: no browser storage in the explorer section', () => {
  const block = index.slice(index.indexOf('<!-- BEGIN:explorer -->'), index.indexOf('<!-- END:explorer -->'));
  assert.doesNotMatch(block, /localStorage|sessionStorage|indexedDB|innerHTML/);
});

test('timeline: first and last dates sit at the chart ends; bad types and bad dates are skipped; a failed reload clears the old chart', async () => {
  const b = await opened(TL);
  const xs = kids(svgOf(b.d), 'circle').map(c => Number(c.attrs.cx)); assert.strictEqual(xs[0], 90); assert.strictEqual(xs[2], 708);
  const odd = await opened({ ...TL, timeline: [...TL.timeline, { date: '2021-02-01', type: 'allergy', label: 'x' }, { date: 'not a date', type: 'lab', label: 'y' }] });
  assert.strictEqual(kids(svgOf(odd.d), 'circle').length, 3);
  let fail = false;
  const c = await boot(p => p.startsWith('/api/explorer/patient?') ? (fail ? reply(500, { error: 'down' }) : reply(200, TL)) : p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: [row('p1')] }) : reply(200, OVERVIEW));
  c.d.els.exScope.value = 'batch:demo_1'; await c.d.els.exSearch.fire('click');
  await c.d.els.exBody.children[0].fire('click'); assert.strictEqual(c.d.els.exTimeline.children.length, 1);
  fail = true; await c.d.els.exBody.children[0].fire('click');
  assert.strictEqual(c.d.els.exTimeline.children.length, 0); assert.strictEqual(c.d.els.exTimeNote.textContent, ''); assert.strictEqual(c.d.els.exAdd.disabled, true);
});

// ---- row I6a: mobile and accessibility ----
const exBlock = () => index.slice(index.indexOf('<!-- BEGIN:explorer -->'), index.indexOf('<!-- END:explorer -->'));

test('I6a static: visible labels name the filters, the pager comes before the preview, touch targets are set', () => {
  const b = exBlock();
  for (const m of b.matchAll(/<label>([^<]*)<(?:input|select) ([^>]*)>/g)) { assert.ok(m[1].trim().length > 2, m[2]); assert.doesNotMatch(m[2], /aria-label/); }
  assert.ok(b.indexOf('id="exNext"') < b.indexOf('id="exDrawer"'));
  assert.match(b, /pointer: coarse[^\n]*min-height:44px/);
  assert.doesNotMatch(b, /\.fit\.off \{[^}]*opacity/);
});

test('I6a: a row opens with Space, richness and mode fit have names, Escape closes and returns focus to the row', async () => {
  const detail = { patient: { caseKey: 'batch:demo_1/p1' }, counts: {}, timeline: [] };
  const { d } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: [rich('p1', { labs: 2 }, { v1: true })] }) : p.startsWith('/api/explorer/patient?') ? reply(200, detail) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  const tr = d.els.exBody.children[0], cells = tr.children;
  assert.match(cells[5].children[0].attrs['aria-label'], /Labs: 2/);
  assert.strictEqual(cells[6].children[1].attrs['aria-label'], 'V2 not available for this patient');
  let focused = 0, stopped = 0; tr.focus = () => focused++;
  for (const f of tr.listeners.keydown) f({ key: ' ', preventDefault() { stopped++; } });
  await new Promise(r => setImmediate(r));
  assert.strictEqual(stopped, 1); assert.strictEqual(d.els.exDrawer.hidden, false);
  for (const f of d.els.exDrawer.listeners.keydown) f({ key: 'Escape' });
  assert.strictEqual(d.els.exDrawer.hidden, true); assert.strictEqual(focused, 1);
});

test('I6a: record tabs are one tab stop and the arrow keys move between them', async () => {
  const { d } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: [row('p1')] }) : p.startsWith('/api/explorer/patient?') ? reply(200, { patient: {}, counts: {}, timeline: [] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  await d.els.exBody.children[0].fire('click'); await new Promise(r => setImmediate(r));
  const tabs = () => d.els.exTabs.children;
  assert.deepStrictEqual(tabs().map(b => b.tabIndex), [0, -1, -1, -1, -1, -1, -1]);
  for (const f of tabs()[0].listeners.keydown) f({ key: 'ArrowLeft', preventDefault() {} });
  assert.strictEqual(tabs()[6].attrs['aria-selected'], 'true'); assert.strictEqual(tabs()[6].tabIndex, 0);
});

const ONE = { success: true, batches: [{ batchId: 'solo' }], batchGroups: [{ baseName: 'solo', batchCount: 1, batches: ['solo'] }] };
const lists = calls => calls.filter(c => c.startsWith('/api/explorer/patients')).length;
const answer = p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 0, patients: [] }) : reply(200, ONE);

test('U14: the only batch is selected, but nothing is listed until the Explorer is open', async () => {
  const { d, calls, S } = await boot(answer);
  assert.strictEqual(d.els.exScope.value, 'batch:solo');
  assert.strictEqual(lists(calls), 0, 'no patient-data read at page load on another tab');
  S().tab = 'explorer';
  await d.tabBtn.fire('click'); await d.tabBtn.fire('click');
  assert.strictEqual(lists(calls), 1, 'opening the tab again does not read again');
});

test('U14: with several batches and groups the first batch is selected and listed on opening the Explorer', async () => {
  const { d, calls, S } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 0, patients: [] }) : reply(200, OVERVIEW));
  assert.strictEqual(d.els.exScope.value, 'batch:demo_1');
  S().tab = 'explorer';
  await d.tabBtn.fire('click');
  assert.strictEqual(lists(calls), 1);
  assert.match(calls.find(c => c.startsWith('/api/explorer/patients')), /batchId=demo_1/);
});

test('U14: a filter change searches once, and an unchanged value does not search again', async () => {
  const { d, calls } = await boot(answer);
  d.els.exGender.value = 'female';
  await d.els.exGender.fire('change'); await d.els.exGender.fire('change');
  assert.strictEqual(lists(calls), 1);
  assert.match(calls.at(-1), /gender=female/);
});

test('U15: the row button adds the case without opening the preview, and shows it as added', async () => {
  const { d, calls, S } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: [row('p1', { caseKey: 'batch:demo_1/p1' })] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  const tr = d.els.exBody.children[0], btn = tr.children[7].children[0];
  assert.strictEqual(btn.textContent, 'Add');
  let stopped = 0;
  for (const f of btn.listeners.click) f({ stopPropagation() { stopped++; } });
  assert.strictEqual(stopped, 1);
  assert.deepStrictEqual([...S().basket], ['batch:demo_1/p1']);
  assert.strictEqual(btn.textContent, 'Added'); assert.strictEqual(btn.disabled, true);
  assert.match(tr.className, /is-picked/);
  assert.ok(!calls.some(c => c.startsWith('/api/explorer/patient?')), 'no patient view is requested');
});

test('U15: a row without a case key cannot be added', async () => {
  const { d } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total: 1, patients: [row('p1', { caseKey: null })] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; await d.els.exSearch.fire('click');
  assert.strictEqual(d.els.exBody.children[0].children[7].children[0].disabled, true);
});

test('U15: no results shows an empty state, and the pager shows only for more than one page', async () => {
  let total = 0;
  const { d } = await boot(p => p.startsWith('/api/explorer/patients') ? reply(200, { total, patients: total ? [row('p')] : [] }) : reply(200, OVERVIEW));
  d.els.exScope.value = 'batch:demo_1'; d.els.exQ.value = 'zz'; await d.els.exSearch.fire('click');
  assert.match(d.els.exEmptyText.textContent, /No patients match/);
  assert.match(d.els.exWrap.className, /hidden/); assert.strictEqual(d.els.exClear.className, '');
  total = 1; await d.els.exClear.fire('click');
  assert.strictEqual(d.els.exQ.value, ''); assert.match(d.els.exEmpty.className, /hidden/); assert.match(d.els.exPager.className, /hidden/);
  total = 60; await d.els.exSearch.fire('click');
  assert.strictEqual(d.els.exPager.className, 'exrow');
});

test('U27: opening a row scrolls the preview into view, closing scrolls back to the row', async () => {
  const { d } = await withList(DETAIL);
  const log = [], tr = d.els.exBody.children[0];
  d.els.exDrawer.scrollIntoView = o => log.push(['drawer', o.block]);
  tr.scrollIntoView = o => log.push(['row', o.block]); tr.focus = () => {};
  await tr.fire('click');
  assert.deepStrictEqual(log, [['drawer', 'start']]);
  await d.els.exClose.fire('click');
  assert.deepStrictEqual(log, [['drawer', 'start'], ['row', 'nearest']]);
});

test('U27: scrolling is skipped quietly where the elements cannot scroll', async () => {
  const { d } = await withList(DETAIL);
  await d.els.exBody.children[0].fire('click');
  assert.strictEqual(d.els.exDrawer.hidden, false);
  await d.els.exClose.fire('click');
  assert.strictEqual(d.els.exDrawer.hidden, true);
});
