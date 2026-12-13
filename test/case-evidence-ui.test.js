'use strict';
// Row L17b: evidence search in the snapshot. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('function evidence(key, t) {'), html.indexOf('function render(d) {\n    const body = $(\'snBody\')'));

const el = (tag, text) => ({ tag, textContent: text || '', value: '', style: {}, children: [], on: {}, setAttribute() {}, appendChild(c) { this.children.push(c); }, addEventListener(t, f) { this.on[t] = f; } });
const all = n => [n, ...n.children.flatMap(all)];
function draw(api) {
  const body = el('div'), ctx = { el, api, clear: n => { n.children.length = 0; }, sn: { token: 1 }, $: () => body };
  vm.createContext(ctx); vm.runInContext(source, ctx);
  ctx.evidence('batch:demo/p1', 1);
  return { press: () => all(body).find(n => n.tag === 'button').on.click(), nodes: () => all(body) };
}

test('no request until pressed; then PICO, query and a safe link', async () => {
  let calls = 0;
  const d = draw(async () => { calls++; return { pico: { population: ['P1'], intervention: 'I1', comparison: null, outcome: [] }, query: 'Q1', url: 'https://pubmed.ncbi.nlm.nih.gov/?term=Q1', note: 'NOTE' }; });
  assert.strictEqual(calls, 0);
  await d.press();
  const text = d.nodes().map(n => n.textContent).join(' '), a = d.nodes().find(n => n.tag === 'a');
  for (const s of ['Population: P1', 'Intervention: I1', 'Comparison: none found', 'Query: Q1', 'NOTE']) assert.ok(text.includes(s), s);
  assert.strictEqual(a.rel, 'noopener noreferrer'); assert.ok(a.href.startsWith('https://pubmed.ncbi.nlm.nih.gov/'));
});

test('a failed call says so; no innerHTML', async () => {
  const d = draw(async () => { throw new Error('down'); });
  await d.press();
  assert.ok(d.nodes().some(n => n.textContent.includes('Evidence search is not available: down')));
  assert.ok(!/innerHTML/.test(source));
});
