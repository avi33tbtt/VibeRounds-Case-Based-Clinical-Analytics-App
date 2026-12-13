'use strict';
// Row L2: pasted patient-id list -> checked by the handoff route -> basket.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const code = html.match(/<script id="ui-paste-ids">([\s\S]*?)<\/script>/)[1];

async function run({ scope = 'batch:demo', text, basket = [], reply }) {
  const els = { exScope: { value: scope }, exPasteIds: { value: text }, exPasteMsg: {}, exPasteAdd: {} };
  const seen = { calls: [] }; let ready = null;
  const S = { basket: [...basket] };
  vm.runInNewContext(code, {
    Set, String, $: id => els[id], S,
    document: { addEventListener: (t, f) => { ready = f; } },
    setBasket: k => { seen.basket = [...k]; },
    api: async (p, o) => { seen.calls.push([p, JSON.parse(JSON.stringify(o.body))]); return reply(o.body); },
  });
  els.exPasteAdd.addEventListener = (t, f) => { els.click = f; };
  ready(); await els.click();
  return { seen, els };
}
const ok = b => ({ keys: b.patientIds.map(i => b.scope + '/' + i) });

test('ids split on spaces, commas and lines; repeats dropped; keys fill the basket', async () => {
  const r = await run({ text: 'p1, p2\np2;p3  p1', reply: ok });
  assert.deepStrictEqual(r.seen.calls, [['/api/cases/handoff', { scope: 'batch:demo', patientIds: ['p1', 'p2', 'p3'] }]]);
  assert.deepStrictEqual(r.seen.basket, ['batch:demo/p1', 'batch:demo/p2', 'batch:demo/p3']);
  assert.strictEqual(r.els.exPasteIds.value, '');
});

test('existing basket cases are kept and not repeated', async () => {
  const r = await run({ text: 'p2 p3', basket: ['batch:demo/p1', 'batch:demo/p2'], reply: ok });
  assert.deepStrictEqual(r.seen.basket, ['batch:demo/p1', 'batch:demo/p2', 'batch:demo/p3']);
});

test('refused before any request: no scope, empty list, over 20, other scope in basket, basket would overflow', async () => {
  const many = Array.from({ length: 21 }, (_, i) => 'p' + i).join(' ');
  for (const args of [{ scope: '', text: 'p1' }, { text: ' , ' }, { text: many }, { text: 'p1', basket: ['batch:other/p9'] },
    { text: 'p1 p2', basket: Array.from({ length: 19 }, (_, i) => 'batch:demo/q' + i) }]) {
    const r = await run({ ...args, reply: ok });
    assert.strictEqual(r.seen.basket, undefined, JSON.stringify(args).slice(0, 60));
    assert.ok(r.els.exPasteMsg.textContent);
  }
});

test('a server refusal is shown and the basket is not changed', async () => {
  const r = await run({ text: 'p9', reply: () => { throw new Error('not found'); } });
  assert.strictEqual(r.seen.basket, undefined);
  assert.match(r.els.exPasteMsg.textContent, /not found/);
});
