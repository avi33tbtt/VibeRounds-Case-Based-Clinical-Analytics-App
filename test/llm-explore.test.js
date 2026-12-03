'use strict';
// Checks for row F6a1: explorer session state. Pure: no server, database or model.
const test = require('node:test');
const assert = require('node:assert');
const { createExploreStore } = require('../llm-explore');

const O = { userId: 1, sessionHash: 'a'.repeat(64) };
const make = (opts, rounds = 3) => { const st = createExploreStore(opts); return { st, id: st.start({ ...O, mode: 'v2', maxRounds: rounds }).id }; };
const code = c => e => e.code === c;

test('start refuses bad rounds, mode and session', () => {
  const st = createExploreStore();
  for (const bad of [{ maxRounds: 0 }, { maxRounds: 21 }, { maxRounds: 1.5 }, { mode: 'v3' }, { sessionHash: 'x' }, { userId: 'one' }]) assert.throws(() => st.start({ ...O, mode: 'v2', maxRounds: 2, ...bad }), code('BAD_REQUEST'), JSON.stringify(bad));
  assert.strictEqual(st.start({ ...O, mode: 'v4', maxRounds: 20 }).state, 'ready');
});

test('only the same user and session can use an exploration; it expires and the oldest is dropped', () => {
  let t = 0; const { st, id } = make({ ttlMs: 100, max: 2, now: () => t });
  for (const who of [{ ...O, userId: 2 }, { ...O, sessionHash: 'b'.repeat(64) }, undefined]) assert.throws(() => st.get(id, who), code('EXPLORE_NOT_FOUND'));
  st.start({ ...O, mode: 'v2', maxRounds: 1 }); st.start({ ...O, mode: 'v2', maxRounds: 1 });
  assert.throws(() => st.get(id, O), code('EXPLORE_NOT_FOUND'));
  const last = st.start({ ...O, mode: 'v2', maxRounds: 1 }).id; t = 100; assert.throws(() => st.get(last, O), code('EXPLORE_NOT_FOUND'));
});

test('one round at a time; an aborted round is not counted, a failed one is; the limit ends it', () => {
  const { st, id } = make({}, 2);
  st.begin(id, O); assert.throws(() => st.begin(id, O), code('EXPLORE_BUSY')); assert.strictEqual(st.abort(id, O, 1).rounds, 0);
  assert.throws(() => st.finish(id, O, 1, { ok: true }), code('EXPLORE_NO_ROUND'));
  st.begin(id, O); assert.strictEqual(st.finish(id, O, 1, { ok: false }).rounds, 1);
  st.begin(id, O); assert.strictEqual(st.finish(id, O, 2, { ok: true, findings: 2, unverified: 1 }).state, 'done');
  assert.throws(() => st.begin(id, O), code('EXPLORE_ENDED'));
});

test('an SQL step pauses until reviewed, also on the last round', () => {
  const { st, id } = make({}, 1);
  st.begin(id, O); assert.strictEqual(st.finish(id, O, 1, { ok: true, step: 'sql' }).state, 'awaiting-review');
  assert.throws(() => st.begin(id, O), code('EXPLORE_REVIEW')); assert.throws(() => st.review(id, O, 'maybe'), code('BAD_REQUEST'));
  assert.strictEqual(st.review(id, O, 'approved').state, 'done'); assert.throws(() => st.review(id, O, 'approved'), code('EXPLORE_NO_REVIEW'));
});

test('stop is final, also while a round is out; the log holds only counts and fixed words', () => {
  const { st, id } = make();
  st.begin(id, O); st.stop(id, O);
  const v = st.finish(id, O, 1, { ok: true, findings: 1, step: 'sql', text: 'secret', sql: 'SELECT secret' });
  assert.strictEqual(v.state, 'stopped'); assert.throws(() => st.begin(id, O), code('EXPLORE_ENDED'));
  assert.deepStrictEqual(v.log.map(x => x.event), ['started', 'stopped', 'round']); assert.doesNotMatch(JSON.stringify(v), /secret/);
  v.log.length = 0; assert.strictEqual(st.get(id, O).log.length, 3);
});
