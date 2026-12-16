'use strict';
// Checks for S34.23a: the explorer session, start, stop, continue and check in the page (llm-explore-browser.js). No server, no database, no model: `chat` is a stub.
// The pure parts are also run against llm-explore.js (the server file) so the two cannot drift.
const test = require('node:test');
const assert = require('node:assert');
const B = require('../llm-explore-browser');
const S = require('../llm-explore');
const P = require('../llm-payload-browser');
const { validateResult } = require('../result-check-browser');
P.configure({ validateResult });

const CATALOG = [{ id: 'dm2-control', title: 'Diabetes control', modes: ['v2', 'v4'] }, { id: 'text-only', title: 'Text only', modes: ['v1', 'v2', 'v4'] }];
const table = rows => ({ id: 't', title: 'Problems', kind: 'table', cols: ['patient_id', 'code'], rows });
const RESULT = (sections = [table([['pat-77', '44054006']])]) => ({ provider: 'case-query', runId: 'run-1', mode: 'v2', scope: { cases: ['pat-77', 'pat-78'], asOf: null }, sections, notes: [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
const reply = next => JSON.stringify({ findings: [{ text: 'Sent row.', evidence: [{ resource: 'section1', id: 1 }] }], next });
const SQL = 'SELECT code FROM dx ORDER BY code';
const code = c => e => e.code === c;

function make({ rounds = 3, chat, audit } = {}) {
  const audits = [];
  const x = B.create({ payload: P, getCatalog: () => CATALOG, disclaimerVersion: 'DISC-1', audit: audit || (async d => { audits.push(d); }), chat: chat || (async () => ({ text: reply(null) })) });
  return { x, audits, id: x.start({ mode: 'v2', rounds }).session.id };
}

test('the pure parts answer like the server file', () => {
  const o = { userId: 1, sessionHash: 'a'.repeat(64) };
  for (const M of [B, S]) {
    const st = M.createExploreStore(), { id } = st.start({ ...o, mode: 'v2', maxRounds: 2 });
    assert.strictEqual(st.begin(id, o).round, 1); assert.throws(() => st.begin(id, o), code('EXPLORE_BUSY'));
    assert.strictEqual(st.finish(id, o, 1, { ok: true, step: 'sql' }).state, 'awaiting-review'); assert.throws(() => st.begin(id, o), code('EXPLORE_REVIEW'));
    st.review(id, o, 'rejected'); st.begin(id, o); assert.strictEqual(st.finish(id, o, 2, { ok: false }).state, 'done');
    assert.throws(() => st.get(id, { ...o, userId: 2 }), e => e.status === 404);
  }
  const a = { catalog: CATALOG, mode: 'v2', round: 2, maxRounds: 3, tried: { analytics: ['dm2-control'] } };
  assert.strictEqual(B.buildRoundInstructions(a), S.buildRoundInstructions(a));
  const payload = { section1: { rows: [{ id: 1 }] } };
  for (const next of [null, { kind: 'analytic', id: 'text-only', reason: 'r' }, { kind: 'analytic', id: 'nope' }, { kind: 'sql', title: 't', sql: SQL, reason: 'r' }, { kind: 'sql', sql: 'DELETE FROM dx' }]) {
    const run = M => { try { return M.parseRound(reply(next), payload, { catalog: CATALOG, mode: 'v2', tried: {} }); } catch (e) { return e.code; } };
    assert.deepStrictEqual(run(B), run(S));
  }
});

test('start refuses bad rounds and mode; stop ends it; nothing needs a server', () => {
  const { x } = make();
  for (const bad of [{ mode: 'v2', rounds: 0 }, { mode: 'v2', rounds: 21 }, { mode: 'v3', rounds: 2 }]) assert.throws(() => x.start(bad), code('BAD_REQUEST'));
  const s = x.start({ mode: 'v4', rounds: 20 });
  assert.match(s.reminder, /nothing has been sent/);
  assert.strictEqual(x.stop(s.session.id).session.state, 'stopped');
  assert.throws(() => x.get('f'.repeat(32)), code('EXPLORE_NOT_FOUND'));
});

test('a round: preview, continue (audited first), the model call, check; the sent round counts', async () => {
  const sent = []; const { x, audits, id } = make({ chat: async m => { sent.push(m); return { text: reply({ kind: 'analytic', id: 'dm2-control', reason: 'look' }) }; } });
  const pv = await x.preview({ exploreId: id, result: RESULT(), mode: 'v2' });
  assert.strictEqual(pv.round, 1);
  const r = await x.round({ exploreId: id, previewId: pv.previewId, model: 'my-model' });
  assert.strictEqual(r.step, 'analytic'); assert.strictEqual(r.next.id, 'dm2-control'); assert.strictEqual(r.counts.verified, 1);
  assert.strictEqual(r.session.rounds, 1); assert.strictEqual(r.session.state, 'ready'); assert.strictEqual(audits.length, 1);
  assert.strictEqual(audits[0].feature, 'explorer'); assert.ok(!('payload' in audits[0])); assert.strictEqual(audits[0].model, 'my-model');
  assert.match(sent[0][0].content, /round 1 of 3/);
  const pv2 = await x.preview({ exploreId: id, result: RESULT(), mode: 'v2' });   // round 2 no longer offers dm2-control
  await x.round({ exploreId: id, previewId: pv2.previewId });
  assert.doesNotMatch(sent[1][0].content, /dm2-control = /); assert.match(sent[1][0].content, /Already tried, do not repeat: dm2-control/);
});

test('a failed audit sends nothing and does not use the round; a failed model call uses it', async () => {
  let n = 0; const { x, id } = make({ audit: async () => { throw new Error('down'); }, chat: async () => { n++; return { text: reply(null) }; } });
  const pv = await x.preview({ exploreId: id, result: RESULT(), mode: 'v2' });
  await assert.rejects(x.round({ exploreId: id, previewId: pv.previewId }), code('LLM_AUDIT_FAILED'));
  assert.strictEqual(n, 0); assert.strictEqual(x.get(id).session.rounds, 0); assert.strictEqual(x.get(id).session.busy, false);
  const b = make({ chat: async () => { throw new Error('offline'); } });
  const p2 = await b.x.preview({ exploreId: b.id, result: RESULT(), mode: 'v2' });
  await assert.rejects(b.x.round({ exploreId: b.id, previewId: p2.previewId }), /offline/);
  assert.strictEqual(b.x.get(b.id).session.rounds, 1); assert.strictEqual(b.x.get(b.id).session.busy, false);
});

test('an unreadable reply uses the round; an SQL step waits for review; a repeated or unsafe step is left out', async () => {
  const bad = make({ chat: async () => ({ text: 'not json' }) });
  const pb = await bad.x.preview({ exploreId: bad.id, result: RESULT(), mode: 'v2' });
  await assert.rejects(bad.x.round({ exploreId: bad.id, previewId: pb.previewId }), code('LLM_BAD_REPLY'));
  assert.strictEqual(bad.x.get(bad.id).session.rounds, 1);
  const q = make({ chat: async () => ({ text: reply({ kind: 'sql', title: 'Codes', sql: SQL, reason: 'r' }) }) });
  const pq = await q.x.preview({ exploreId: q.id, result: RESULT(), mode: 'v2' });
  const r = await q.x.round({ exploreId: q.id, previewId: pq.previewId });
  assert.strictEqual(r.step, 'sql'); assert.strictEqual(r.session.state, 'awaiting-review'); assert.strictEqual(q.x.pending(q.id).sql, SQL);
  await assert.rejects(q.x.preview({ exploreId: q.id, result: RESULT(), mode: 'v2' }), code('EXPLORE_NOT_READY'));
  const u = make({ chat: async () => ({ text: reply({ kind: 'sql', sql: 'DELETE FROM dx' }) }) });
  const pu = await u.x.preview({ exploreId: u.id, result: RESULT(), mode: 'v2' });
  const ru = await u.x.round({ exploreId: u.id, previewId: pu.previewId });
  assert.strictEqual(ru.step, 'none'); assert.match(ru.notes.join(' '), /left out/);
});

test('preview and continue refuse the wrong exploration, mode, round or an empty result; stop wins over a round in flight', async () => {
  const { x, id } = make();
  await assert.rejects(x.preview({ exploreId: id, result: RESULT(), mode: 'v4' }), code('BAD_REQUEST'));
  await assert.rejects(x.preview({ exploreId: id, result: RESULT([]), mode: 'v2' }), code('NOTHING_TO_SEND'));
  await assert.rejects(x.preview({ exploreId: id, result: RESULT([table([[{ a: 1 }, 'x']])]), mode: 'v2' }), code('BAD_REQUEST'));
  await assert.rejects(x.continue({ exploreId: id, previewId: 'zz' }), code('BAD_REQUEST'));
  await assert.rejects(x.continue({ exploreId: id, previewId: 'f'.repeat(32) }), code('PREVIEW_NOT_FOUND'));
  const other = x.start({ mode: 'v2', rounds: 2 }).session.id, pv = await x.preview({ exploreId: id, result: RESULT(), mode: 'v2' });
  await assert.rejects(x.continue({ exploreId: other, previewId: pv.previewId }), code('PREVIEW_NOT_FOUND'));
  const go = await x.continue({ exploreId: id, previewId: pv.previewId });
  assert.throws(() => x.check({ exploreId: other, ticket: go.ticket, reply: reply(null) }), code('TICKET_NOT_FOUND'));
  x.stop(id); const c = x.check({ exploreId: id, ticket: go.ticket, reply: reply(null) });
  assert.strictEqual(c.session.state, 'stopped'); assert.strictEqual(c.session.rounds, 1);
});

test('review: reject runs nothing; approve runs the SQL (edited or not) through runQuery; a failed run keeps the review open; the next round uses the Result', async () => {
  const runs = []; let fail = true;
  const x = B.create({ payload: P, getCatalog: () => CATALOG, disclaimerVersion: 'DISC-1', audit: async () => {}, chat: async () => ({ text: reply({ kind: 'sql', title: 'Codes', sql: SQL + (runs.length > 1 ? ' LIMIT 9' : ''), reason: 'r' }) }),
    runQuery: async a => { runs.push(a); if (fail) throw Object.assign(new Error('refused'), { code: 'QUERY_REFUSED' }); return { result: RESULT([table([['pat-77', '1']])]), rowCount: 1, truncated: false }; } });
  const id = x.start({ mode: 'v2', rounds: 3 }).session.id;
  const go = async () => x.round({ exploreId: id, previewId: (await x.preview({ exploreId: id, result: RESULT(), mode: 'v2' })).previewId });
  await assert.rejects(x.review({ exploreId: id, decision: 'approve', cases: ['batch:a/p1'] }), code('EXPLORE_NO_REVIEW'));
  await go();
  await assert.rejects(x.review({ exploreId: id, decision: 'maybe' }), code('BAD_REQUEST'));
  await assert.rejects(x.review({ exploreId: id, decision: 'approve' }), code('BAD_REQUEST'));
  await assert.rejects(x.review({ exploreId: id, decision: 'approve', cases: ['batch:a/p1'] }), code('QUERY_REFUSED'));
  assert.strictEqual(x.get(id).session.state, 'awaiting-review'); assert.strictEqual(x.pending(id).sql, SQL);
  fail = false;
  const ok = await x.review({ exploreId: id, decision: 'approve', cases: ['batch:a/p1'], sql: SQL + ' LIMIT 5' });
  assert.deepStrictEqual([ok.edited, ok.rowCount, ok.session.state], [true, 1, 'ready']);
  assert.deepStrictEqual(runs.at(-1), { cases: ['batch:a/p1'], mode: 'v2', sql: SQL + ' LIMIT 5' });
  await assert.rejects(x.review({ exploreId: id, decision: 'approve', cases: ['batch:a/p1'] }), code('EXPLORE_NO_REVIEW'));
  await x.round({ exploreId: id, previewId: (await x.preview({ exploreId: id, result: ok.result, mode: 'v2' })).previewId });   // round 2 proposes new SQL; reject runs nothing
  const n = runs.length; assert.strictEqual((await x.review({ exploreId: id, decision: 'reject' })).session.state, 'ready'); assert.strictEqual(runs.length, n);
});
