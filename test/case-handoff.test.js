'use strict';
// Row L1: handoff link -> checked case keys -> basket.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { register } = require('../cases');
const { audit } = require('../security');
const { classify } = audit.pure;

async function call(body, found = ['p1', 'p2']) {
  const routes = {};
  const app = { locals: { logger: {} }, get() {}, put() {}, delete() {}, post: (p, f) => { routes[p] = f; } };
  register(app, { pool: { query: async sql => ({ rows: /information_schema/.test(sql) ? [{ suffix: 'demo' }] : found.map(patient_id => ({ patient_id })) }) } });
  const out = { status: 200 };
  const res = { status(s) { out.status = s; return res; }, json(j) { out.body = j; return res; } };
  await routes['/api/cases/handoff']({ body }, res);
  return out;
}

test('route: known patients become case keys; unknown, mixed-up and too many are refused', async () => {
  assert.deepStrictEqual((await call({ scope: 'batch:demo', patientIds: ['p1', 'p2'] })).body.keys, ['batch:demo/p1', 'batch:demo/p2']);
  assert.strictEqual((await call({ scope: 'batch:demo', patientIds: ['p9'] })).status, 400);
  assert.strictEqual((await call({ scope: 'batch:other', patientIds: ['p1'] })).status, 404);
  for (const bad of [{}, { scope: "batch:a'--", patientIds: ['p1'] }, { scope: 'batch:demo', patientIds: [] }, { scope: 'batch:demo', patientIds: Array.from({ length: 21 }, (_, i) => 'p' + i) }]) assert.strictEqual((await call(bad)).status, 400, JSON.stringify(bad));
});

test('audit: the handoff is recorded as a patient-data action', () => {
  const c = classify('POST', '/api/cases/handoff');
  assert.deepStrictEqual([c.action, c.category], ['phi.case_handoff', 'phi']);
});

async function page(hash, reply) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').match(/<script id="ui-handoff">([\s\S]*?)<\/script>/)[1];
  const msg = {}, seen = { calls: [] }; let ready = null;
  vm.runInNewContext(code, { URLSearchParams, location: { hash }, history: { replaceState: (a, b, h) => { seen.hash = h; } }, $: () => msg,
    document: { addEventListener: (t, f) => { ready = f; } }, setBasket: k => { seen.basket = [...k]; }, showTab: n => { seen.tab = n; },
    api: async (p, o) => { seen.calls.push([p, JSON.parse(JSON.stringify(o.body))]); return reply(); } });
  if (ready) await ready();
  return { seen, msg };
}

test('page: the link fills the basket and the ids leave the address', async () => {
  const { seen, msg } = await page('#handoff=batch:demo&ids=p1,p2', () => ({ keys: ['batch:demo/p1', 'batch:demo/p2'] }));
  assert.deepStrictEqual(seen.calls, [['/api/cases/handoff', { scope: 'batch:demo', patientIds: ['p1', 'p2'] }]]);
  assert.deepStrictEqual([seen.basket.length, seen.tab, seen.hash], [2, 'workspace', '#workspace']);
  assert.match(msg.textContent, /2 case/);
});

test('page: a refusal is shown; an ordinary address does nothing', async () => {
  const bad = await page('#handoff=batch:demo&ids=p9', () => { throw new Error('not found'); });
  assert.strictEqual(bad.seen.basket, undefined); assert.match(bad.msg.textContent, /not found/);
  assert.deepStrictEqual((await page('#workspace', () => ({}))).seen.calls, []);
});
