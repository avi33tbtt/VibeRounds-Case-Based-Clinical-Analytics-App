'use strict';
// Row CP5: Patterns section in the Case workspace. Written to run with node --test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const block = html.slice(html.indexOf('<!-- BEGIN:patterns -->'), html.indexOf('<!-- END:patterns -->'));
const code = block.slice(block.indexOf('<script id="ui-patterns">'), block.indexOf('</script>'));

test('own markers, folded section inside the workspace, balanced tags', () => {
  const ws = html.slice(html.indexOf('<!-- BEGIN:workspace -->'), html.indexOf('<!-- END:workspace -->'));
  assert.ok(ws.includes('<!-- BEGIN:patterns -->') && ws.includes('<!-- END:patterns -->'));
  assert.match(block, /<details id="wsPatterns" class="wsfold card needcase">/);
  assert.strictEqual((block.match(/<details /g) || []).length, (block.match(/<\/details>/g) || []).length);
});

test('calls the CP4 route for the basket cases (at most 5) with the two settings', () => {
  assert.ok(code.includes("api('/api/case-patterns', { method: 'POST', body: { cases: keys, windowDays: w, minRepeats: r } })"));
  assert.ok(code.includes('S.basket.slice(0, MAX)') && code.includes('MAX = 5'));
  assert.ok(block.includes('id="ptWindow"') && block.includes('id="ptRepeats"') && block.includes('min="1" max="365"') && block.includes('min="2" max="10"'));
  assert.ok(code.includes("document.addEventListener('basket-changed', sync)"));
});

test('each pattern shows title, summary and a collapsed "Records behind this" table', () => {
  assert.ok(code.includes("'Records behind this'") && code.includes('p.title') && code.includes('p.summary') && code.includes('p.evidence'));
  assert.ok(/d\.appendChild\(el\('summary', 'Records behind this'\)\)/.test(code) && !/\.open\s*=/.test(code), 'the table is collapsed');
});

test('demo wording; text set with textContent only; nothing stored in the browser', () => {
  assert.ok(code.includes('Demo:') && code.includes('is not \\"not done\\"') || code.includes('"no record found" is not'));
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(code));
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(code));
});

test('a stale or failed call never leaves a half answer', () => {
  assert.ok(code.includes('if (t !== token) return;') && code.includes('createDocumentFragment') && code.includes('Patterns are not available'));
  assert.ok(code.includes('wipe(out); note.hidden = true;'));
});

test('behaviour in a fake page: cards drawn, bad settings refused, failure clears', async () => {
  const mk = tag => ({ tag, children: [], hidden: false, className: '', textContent: '', attrs: {}, listeners: {},
    appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { this.listeners[t] = f; },
    get firstChild() { return this.children[0] || null; }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); } });
  const ids = {}; for (const i of ['ptRun', 'ptMsg', 'ptOut', 'ptNote', 'ptWindow', 'ptRepeats']) ids[i] = mk(i);
  ids.ptWindow.value = '30'; ids.ptRepeats.value = '3';
  const listeners = {}, calls = [];
  const document = { getElementById: i => ids[i], createElement: mk, createDocumentFragment: () => mk('frag'), addEventListener: (t, f) => { listeners[t] = f; } };
  let reply;
  const ctx = { document, S: { basket: ['batch:1/p1', 'batch:1/p2'] }, api: async (u, o) => { calls.push([u, o]); return reply(); } };
  require('node:vm').runInNewContext(code.replace('<script id="ui-patterns">', ''), ctx);
  listeners.DOMContentLoaded();
  assert.strictEqual(ids.ptRun.disabled, false);
  const text = n => [n.textContent].concat(n.children.flatMap(text));
  reply = () => ({ settings: { windowDays: 30, minRepeats: 3 }, cases: [{ key: 'batch:1/p1', found: true, counts: { dated: 3, undated: 0 }, span: { first: '2022-01-01', last: '2022-02-01' }, notes: [],
    patterns: [{ title: 'Busiest period', summary: 'Four records.', evidence: [{ date: '2022-01-01', type: 'lab', label: 'HbA1c' }] }] }, { key: 'batch:1/p2', found: false }] });
  await ids.ptRun.listeners.click();
  assert.strictEqual(JSON.stringify(calls[0]), JSON.stringify(['/api/case-patterns', { method: 'POST', body: { cases: ['batch:1/p1', 'batch:1/p2'], windowDays: 30, minRepeats: 3 } }]));
  const all = text(ids.ptOut).join('|'); assert.ok(all.includes('Case p1') && all.includes('Busiest period') && all.includes('Records behind this') && all.includes('This case was not found.'));
  assert.strictEqual(ids.ptNote.hidden, false);
  ids.ptWindow.value = '0'; calls.length = 0; await ids.ptRun.listeners.click();
  assert.strictEqual(calls.length, 0, 'bad settings are refused before any call'); assert.ok(/Window must be/.test(ids.ptMsg.textContent));
  ids.ptWindow.value = '30'; reply = () => { throw new Error('boom'); }; await ids.ptRun.listeners.click();
  assert.strictEqual(ids.ptOut.children.length, 0); assert.ok(/not available: boom/.test(ids.ptMsg.textContent)); assert.strictEqual(ids.ptNote.hidden, true);
  ids.ptRepeats.value = '1.5'; calls.length = 0; await ids.ptRun.listeners.click(); assert.strictEqual(calls.length, 0);
});

// ---- Row CP6: drawings ----
test('CP6: plain SVG built with the DOM, page variables and the shared .tl-* classes, no HTML strings, no libraries', () => {
  assert.ok(code.includes('createElementNS(NS, tag)') && code.includes('function timelineSvg') && code.includes('function sparkSvg'));
  assert.ok(code.includes('tl-lane') && code.includes('tl-${o.r.type}') && block.includes('stroke:var(--accent)') && block.includes('fill:var(--bad)'));
  assert.ok(!/<script src|innerHTML/.test(block));
  assert.ok(code.includes("role: 'img'") && code.includes('aria-label') && code.includes('Patterns found: '), 'drawings have a text equivalent');
});

test('CP6: timeline rows and dots, sparkline with flagged points; text line per case', async () => {
  const mk = (tag) => ({ tag, children: [], hidden: false, className: '', textContent: '', attrs: {}, listeners: {},
    appendChild(c) { this.children.push(c); return c; }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { this.listeners[t] = f; },
    get firstChild() { return this.children[0] || null; }, removeChild(c) { this.children.splice(this.children.indexOf(c), 1); } });
  const ids = {}; for (const i of ['ptRun', 'ptMsg', 'ptOut', 'ptNote', 'ptWindow', 'ptRepeats']) ids[i] = mk(i);
  ids.ptWindow.value = '30'; ids.ptRepeats.value = '3';
  const listeners = {};
  const document = { getElementById: i => ids[i], createElement: mk, createElementNS: (ns, t) => ({ ...mk(t), ns }), createDocumentFragment: () => mk('frag'), addEventListener: (t, f) => { listeners[t] = f; } };
  const series = [{ date: '2022-01-10', value: 9.1, flag: 'high' }, { date: '2022-07-10', value: 8.2, flag: 'high' }, { date: '2023-01-10', value: 7.4, flag: null }, { date: '2023-07-10', value: 6.9, flag: null }];
  const reply = { settings: { windowDays: 30, minRepeats: 3 }, cases: [{ key: 'batch:1/p1', found: true, counts: { dated: 5, undated: 0 }, span: { first: '2022-01-10', last: '2023-07-10' }, notes: [],
    timeline: [{ date: '2022-01-10', type: 'lab', label: 'HbA1c: 9.1 %' }, { date: '2022-03-01', type: 'encounter', label: 'Admission' }, { date: '2023-07-10', type: 'lab', label: 'HbA1c: 6.9 %' }, { date: 'bad', type: 'lab', label: 'x' }],
    patterns: [{ kind: 'lab-trend', title: 'HbA1c: falling', summary: 's', detail: { series }, evidence: [] }, { kind: 'admissions', title: 'Hospital and emergency use', summary: 's', evidence: [] }] },
    { key: 'batch:1/p2', found: true, counts: { dated: 1 }, notes: [], patterns: [], timeline: [{ date: '2022-01-10', type: 'lab', label: 'one' }] }] };
  require('node:vm').runInNewContext(code.replace('<script id="ui-patterns">', '').replace(/^<style>[\s\S]*?<\/style>/, ''), { document, S: { basket: ['batch:1/p1', 'batch:1/p2'] }, api: async () => reply });
  listeners.DOMContentLoaded(); await ids.ptRun.listeners.click();
  const find = (n, f, acc = []) => { if (f(n)) acc.push(n); n.children.forEach(c => find(c, f, acc)); return acc; };
  const svgs = find(ids.ptOut, n => n.tag === 'svg'); assert.strictEqual(svgs.length, 2, 'one timeline and one sparkline; one dated record draws nothing');
  const [tl, sp] = svgs;
  assert.strictEqual(find(tl, n => n.tag === 'circle').length, 3, 'the undated record is not drawn');
  assert.strictEqual(find(tl, n => n.tag === 'line').length, 2, 'one row for lab and one for encounter');
  assert.ok(find(tl, n => n.tag === 'circle').every(c => /^tl-dot tl-(lab|encounter)$/.test(c.attrs.class) && c.children[0].tag === 'title' && /^\d{4}-\d{2}-\d{2}: /.test(c.children[0].textContent)));
  assert.strictEqual(tl.attrs.role, 'img'); assert.ok(/3 dated records in 2 kinds/.test(tl.attrs['aria-label']));
  assert.strictEqual(find(sp, n => n.tag === 'polyline').length, 1);
  const dots = find(sp, n => n.tag === 'circle'); assert.deepStrictEqual(dots.map(d => d.attrs.class), ['pt-flag', 'pt-flag', 'pt-pt', 'pt-pt']);
  assert.ok(/\(high\)/.test(dots[0].children[0].textContent) && /2 flagged outside range/.test(sp.attrs['aria-label']));
  const lines = find(ids.ptOut, n => /^Patterns found: /.test(n.textContent)); assert.strictEqual(lines.length, 1);
  assert.strictEqual(lines[0].textContent, 'Patterns found: HbA1c: falling; Hospital and emergency use.');
});

test('CP7: a table of pattern kinds across 2 or more cases, counts only, text set with textContent', () => {
  assert.ok(code.includes('function comparisonCard(cmp)') && code.includes('comparisonCard(j.comparison)'));
  assert.ok(code.includes('cmp.keys.length < 2'), 'nothing is drawn for fewer than 2 cases');
  assert.ok(code.includes("'none found'") && code.includes('Shared by 2 or more cases') && code.includes('No pattern kind is shared'));
  assert.ok(code.includes("th.setAttribute('scope', 'col')"));
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(code) && !/localStorage|sessionStorage|indexedDB|document\.cookie/.test(code));
  assert.ok(code.indexOf('comparisonCard(j.comparison)') < code.indexOf('frag.appendChild(caseCard(c))'), 'the table comes before the cards');
  for (const w of ['p-value', 'significan', 'correlat', 'risk']) assert.ok(!code.includes(w), 'no statistical claim: ' + w);
});
