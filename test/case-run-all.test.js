'use strict';
// Row L15: run everything that fits. Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../case-run-all');
const { audit } = require('../security');

const res1 = id => ({ provider: 'case-analytics', runId: 'r', mode: 'v2', scope: { cases: ['p1'], asOf: null }, sections: [{ id: 't', title: 'T', kind: 'table', cols: ['Case'], rows: [['p1']] }, { id: 'ch', title: 'Ch', kind: 'series', pairedWith: 't' }], notes: ['n-' + id], evidence: [{ resource: 'Condition', id: 'c1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
const RD = [{ id: 'a', title: 'A', offered: true, ok: true }, { id: 'b', title: 'B', offered: true, ok: false, reasons: ['1 of 2 case(s) have no dates.'] }, { id: 'c', title: 'C', offered: false, reasons: ['C is not offered in V2.'] }, { id: 'd', title: 'D', offered: true, ok: true }];

test('only analytics ready for every case run; others are listed with the reason, never run on part of the basket', async () => {
  const ran = [];
  const steps = await R.runAll(RD, async id => { ran.push(id); if (id === 'd') throw new Error('boom'); return res1(id); }, 'v2');
  assert.deepStrictEqual(ran, ['a', 'd']);
  assert.deepStrictEqual(steps.map(s => s.status), ['done', 'skipped', 'skipped', 'failed']);
  assert.ok(steps[1].reasons[0].includes('no dates')); assert.strictEqual(steps[3].reasons[0], 'The analytic failed.');   // an internal error message is not shown
});

test('one valid Result: summary first, sections prefixed per analytic with pairedWith kept, not-run table last, notes prefixed', async () => {
  const steps = await R.runAll(RD, async id => (id === 'd' ? Promise.reject(new Error('x')) : res1(id)), 'v2');
  const r = R.assemble(steps, { mode: 'v2', asOf: '2026-01-01', cases: ['p1'] });
  assert.strictEqual(r.provider, 'run-all'); assert.deepStrictEqual(r.scope, { cases: ['p1'], asOf: '2026-01-01' });
  assert.deepStrictEqual(r.sections.map(s => s.id), ['run-all-summary', 'a1-t', 'a1-ch', 'run-all-not-run']);
  assert.strictEqual(r.sections[2].pairedWith, 'a1-t'); assert.strictEqual(r.sections[1].title, 'A: T');
  assert.ok(r.notes.includes('[a] n-a')); assert.strictEqual(r.evidence.length, 1); assert.strictEqual(r.egress.sent, false);
  assert.strictEqual(r.sections[3].rows.length, 3);
  assert.throws(() => R.assemble(steps, { mode: 'v3', cases: ['p1'] }), /mode/);
});

function setup(body) {
  const routes = {}, ran = [];
  const eng = { list: () => [{ id: 'a', title: 'A', modes: ['v2'] }], run: async r => { ran.push(r); return res1(r.analyticId); } };
  const app = { locals: { logger: {}, readonly: { pool: { query: async () => ({ rows: [] }) } } }, post: (p, f) => { routes[p] = f; } };
  R.register(app, { engine: eng });
  return { ran, call: async b => { const out = { status: 200 }; const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } }; await routes['/api/case-run-all']({ body: b }, res); return out; } };
}

test('bad input is refused before any run', async () => {
  const { call, ran } = setup();
  assert.strictEqual((await call(null)).status, 400);
  assert.strictEqual((await call({})).status, 400);
  assert.strictEqual((await call({ cases: ['batch:demo/p1'], mode: 'v5' })).status, 400);
  assert.strictEqual((await call({ cases: ['batch:demo/p1'], mode: 'v3' })).status, 400);
  assert.strictEqual((await call({ cases: ["batch:demo/p1'; DROP"] })).status, 400);
  assert.strictEqual(ran.length, 0);
});

test('audit: case.run_all, with mode and number of cases only', () => {
  const a = audit.pure.classify('POST', '/api/case-run-all'); assert.ok(a && a.action === 'case.run_all');
});

test('the workspace has the button and posts the basket and mode to the route', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(html.includes('id="tpRunAll"') && html.includes('Run everything that fits'));
  assert.ok(html.includes("api('/api/case-run-all', { method: 'POST', body: { cases: S.basket.slice(), mode, context: S.context, ...(($('tpSubtypes') || {}).checked ? { match: 'subtypes' } : {}) } })"));
  assert.ok(html.includes("document.dispatchEvent(new CustomEvent('result-ready', { detail: d.result }));"));
});
