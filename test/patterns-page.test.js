'use strict';
// Row CP8c: the stand-alone /patterns page script. Written to run with node --test. No browser: a small DOM stub.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'patterns.html'), 'utf8');
const code = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));

function node(tag) {
  const n = { tag, children: [], style: {}, attrs: {}, textContent: '', value: '', hidden: false, disabled: false, className: '', handlers: {}, listeners: {} };
  n.appendChild = c => { n.children.push(c); return c; };
  Object.defineProperty(n, 'firstChild', { get: () => n.children[0] || null });
  n.removeChild = c => { n.children.splice(n.children.indexOf(c), 1); return c; };
  n.setAttribute = (k, v) => { n.attrs[k] = v; };
  n.addEventListener = (ev, f) => { n.listeners[ev] = f; };
  return n;
}
const textOf = n => [n.textContent].concat(n.children.map(textOf)).join(' ');
function setup(responder) {
  const ids = ['ptForm', 'ptKeys', 'ptWindow', 'ptRepeats', 'ptRun', 'ptMsg', 'ptOut', 'ptNote'], els = {};
  for (const id of ids) els[id] = node(id);
  els.ptWindow.value = '30'; els.ptRepeats.value = '3';
  const calls = [], nav = [];
  const document = { getElementById: id => els[id], createElement: node, createElementNS: (ns, tag) => node(tag), createDocumentFragment: () => node('frag') };
  const sb = { document, location: { assign: u => nav.push(u) }, fetch: async (p, init) => { calls.push([p, init]); return responder(p, init); } };
  vm.createContext(sb); vm.runInContext(code, sb);
  const submit = async () => { await els.ptForm.listeners.submit({ preventDefault() {} }); };
  return { els, calls, nav, submit };
}
const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
const GOOD = { success: true, demo: true, settings: { windowDays: 30, minRepeats: 3 }, cases: [
  { key: 'batch:demo1/p1', found: true, counts: { dated: 4, undated: 1 }, span: { first: '2020-01-01', last: '2021-01-01' }, notes: [], patterns: [{ kind: 'repeats', title: 'Repeats', summary: 'HbA1c 3 times.', evidence: [{ date: '2020-01-01', type: 'lab', label: '<b>HbA1c</b>' }] }] },
  { key: 'batch:demo1/p9', found: false }] };

test('page shell: demo wording, form fields, no storage, no innerHTML, no outside script or link', () => {
  assert.match(html, /Not for clinical use/);
  for (const id of ['ptKeys', 'ptWindow', 'ptRepeats', 'ptRun']) assert.ok(html.includes(`id="${id}"`));
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie|innerHTML|insertAdjacentHTML|outerHTML/.test(html));
  assert.doesNotMatch(html, /(src|href)="https?:/);
});

test('bad keys, too many keys and bad settings send nothing', async () => {
  const s = setup(() => reply(200, GOOD));
  for (const v of ['', 'batch:demo1', 'p1', 'batch:demo1/p 1', "batch:x'; DROP--/p1", 'https://evil.example/p1', 'batch:Demo/p1', 'batch:demo1/p1\nnope']) { s.els.ptKeys.value = v; await s.submit(); }
  s.els.ptKeys.value = Array.from({ length: 6 }, (_, i) => 'batch:d/p' + i).join('\n'); await s.submit();
  s.els.ptKeys.value = 'batch:d/p1'; s.els.ptWindow.value = '0'; await s.submit(); s.els.ptWindow.value = '30'; s.els.ptRepeats.value = '11'; await s.submit();
  assert.strictEqual(s.calls.length, 0);
  assert.match(s.els.ptMsg.textContent, /Repeats needed/);
});

test('valid keys post to /api/case-patterns and cards show title, summary and a collapsed records table (text only)', async () => {
  const s = setup(() => reply(200, GOOD));
  s.els.ptKeys.value = ' batch:demo1/p1 \n\ngroup:demo/p9\n'; await s.submit();
  assert.strictEqual(s.calls[0][0], '/api/case-patterns'); assert.strictEqual(s.calls[0][1].method, 'POST');
  assert.deepStrictEqual(JSON.parse(s.calls[0][1].body), { cases: ['batch:demo1/p1', 'group:demo/p9'], windowDays: 30, minRepeats: 3 });
  const t = textOf(s.els.ptOut);
  assert.match(t, /Case p1/); assert.match(t, /4 dated record/); assert.match(t, /Repeats/); assert.match(t, /Records behind this/); assert.match(t, /<b>HbA1c<\/b>/, 'markup is shown as text');
  assert.match(t, /This case was not found/);
  assert.strictEqual(s.els.ptNote.hidden, false); assert.match(s.els.ptNote.textContent, /not "not done"/);
  assert.strictEqual(s.els.ptRun.disabled, false);
});

test('a failed call leaves no half answer; a 401 goes to sign-in and back', async () => {
  let s = setup(() => reply(500, { success: false, error: 'boom' }));
  s.els.ptKeys.value = 'batch:demo1/p1'; await s.submit(); await s.submit();
  assert.strictEqual(s.els.ptOut.children.length, 0); assert.strictEqual(s.els.ptNote.hidden, true);
  assert.match(s.els.ptMsg.textContent, /Patterns are not available: boom/); assert.strictEqual(s.els.ptRun.disabled, false);
  s = setup(() => reply(401, { success: false, code: 'AUTH_REQUIRED' }));
  s.els.ptKeys.value = 'batch:demo1/p1'; await s.submit();
  assert.deepStrictEqual(s.nav, ['/login?next=/patterns']);
});

test('a stale call never replaces a newer answer', async () => {
  let release; const first = new Promise(r => { release = r; });
  let n = 0;
  const s = setup(() => ++n === 1 ? first : reply(200, GOOD));
  s.els.ptKeys.value = 'batch:demo1/p1';
  const p1 = s.submit(); const p2 = s.submit(); await p2;
  release(reply(200, { ...GOOD, cases: [{ key: 'batch:demo1/old', found: false }] })); await p1;
  assert.ok(!/old/.test(textOf(s.els.ptOut)), 'the old answer was dropped'); assert.match(textOf(s.els.ptOut), /Case p1/);
});

const GOOD2 = { ...GOOD, comparison: { keys: ['batch:demo1/p1', 'batch:demo1/p2'], rows: [{ kind: 'repeats', counts: [1, 2], casesWith: 2, shared: true }, { kind: 'lab-trend', counts: [1, 0], casesWith: 1, shared: false }], sharedKinds: ['repeats'], note: 'Counts of kinds only.' },
  cases: [GOOD.cases[0], { key: 'batch:demo1/p2', found: true, counts: { dated: 2 }, notes: [], patterns: [] }] };

test('CP8d1: comparison table (kinds, counts, shared) comes first, as text only', async () => {
  const s = setup(() => reply(200, GOOD2));
  s.els.ptKeys.value = 'batch:demo1/p1\nbatch:demo1/p2'; await s.submit();
  const first = s.els.ptOut.children[0], t = textOf(first);
  assert.match(t, /Pattern kinds across these cases/); assert.match(t, /Case p1/); assert.match(t, /Case p2/);
  assert.match(t, /Repeats/); assert.match(t, /none found/); assert.match(t, /yes \(2 cases\)/);
  assert.match(t, /Shared by 2 or more cases: Repeats\./); assert.match(t, /Counts of kinds only/);
});

test('CP8d1: no comparison for one case; a screen-reader line per found case', async () => {
  let s = setup(() => reply(200, GOOD));
  s.els.ptKeys.value = 'batch:demo1/p1'; await s.submit();
  assert.ok(!/Pattern kinds across/.test(textOf(s.els.ptOut)));
  s = setup(() => reply(200, GOOD2));
  s.els.ptKeys.value = 'batch:demo1/p1\nbatch:demo1/p2'; await s.submit();
  const sr = [];
  (function walk(n) { if (n.className === 'sr-only') sr.push(n.textContent); n.children.forEach(walk); })(s.els.ptOut);
  assert.strictEqual(sr.length, 2);
  assert.ok(sr.some(x => /Case p1: 1 pattern kind\(s\) found: Repeats\./.test(x)));
  assert.ok(sr.some(x => /Case p2: no patterns found\./.test(x)));
});

const GOOD3 = { ...GOOD, cases: [{ key: 'batch:demo1/p1', found: true, counts: { dated: 4 }, notes: [],
  timeline: [{ date: '2020-01-01', type: 'lab', label: 'HbA1c' }, { date: '2020-06-01', type: 'condition', label: 'DM2' }, { date: '2021-01-01', type: 'lab', label: '<i>x</i>' }, { date: 'bad', type: 'lab' }],
  patterns: [{ kind: 'lab-trend', title: 'HbA1c', summary: 'Rising.', detail: { series: [{ date: '2020-01-01', value: 6 }, { date: '2020-06-01', value: 8, flag: 'high' }, { date: '2021-01-01', value: 7 }] } }] }] };
const walkAll = (n, f) => { f(n); n.children.forEach(c => walkAll(c, f)); };

test('CP8d2: timeline (one lane per kind, a dot per dated record) and lab sparkline with a flagged point', async () => {
  const s = setup(() => reply(200, GOOD3));
  s.els.ptKeys.value = 'batch:demo1/p1'; await s.submit();
  const svgs = []; walkAll(s.els.ptOut, n => { if (n.tag === 'svg') svgs.push(n); });
  assert.strictEqual(svgs.length, 2);
  const [tl, sp] = svgs, all = (svg, tag) => { const r = []; walkAll(svg, n => { if (n.tag === tag) r.push(n); }); return r; };
  assert.strictEqual(all(tl, 'line').length, 2, 'lab and condition lanes');
  assert.strictEqual(all(tl, 'circle').length, 3, 'the undated-looking record is left out');
  assert.match(tl.attrs['aria-label'], /Timeline of 3 dated records in 2 kinds/); assert.strictEqual(tl.attrs.role, 'img');
  assert.match(textOf(tl), /<i>x<\/i>/, 'markup is shown as text');
  assert.strictEqual(all(sp, 'polyline').length, 1);
  assert.deepStrictEqual(all(sp, 'circle').map(c => c.attrs.class), ['pt-pt', 'pt-flag', 'pt-pt']);
  assert.match(sp.attrs['aria-label'], /1 flagged outside range/); assert.match(textOf(sp), /\(high\)/);
});

test('CP8d2: fewer than 2 usable points draws nothing; no case without drawings breaks', async () => {
  const one = { ...GOOD3, cases: [{ ...GOOD3.cases[0], timeline: [{ date: '2020-01-01', type: 'lab' }], patterns: [{ kind: 'lab-trend', title: 'HbA1c', summary: 's', detail: { series: [{ date: '2020-01-01', value: 6 }] } }] }] };
  const s = setup(() => reply(200, one));
  s.els.ptKeys.value = 'batch:demo1/p1'; await s.submit();
  let n = 0; walkAll(s.els.ptOut, x => { if (x.tag === 'svg') n++; });
  assert.strictEqual(n, 0); assert.match(textOf(s.els.ptOut), /HbA1c/);
});

test('CP8d2: page has the drawing styles and still no storage or innerHTML', () => {
  assert.match(html, /\.pt-line/); assert.match(html, /--bad:#b42318/); assert.match(html, /createElementNS/);
  assert.ok(!/innerHTML|localStorage|sessionStorage/.test(html));
});
