'use strict';
// Checks for row G2a2: enrichment-propose.js proposeCodes (store and orchestration). Stub pool (an in-memory code_enrichment) and the F0 model stub; no database, no network.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');
const { createClient, LlmError } = require('../llm');
const { EngineError } = require('../case-analytics');
const P = require('../enrichment-propose');

const CFG = { apiKey: 'sk-test-12345678', model: 'vendor/model-x' };
const cand = (code, display) => ({ system: 'http://snomed.info/sct', code, display, score: 0.9, source: 'terminology' });
// table: Map key -> row. Mirrors the SELECT and the guarded upsert of proposeCodes.
function pool(rows = [], { failWrite = false } = {}) {
  const table = new Map(rows.map(r => [`${r.domain}|${r.text_key}`, { ...r }])), log = [];
  return { table, log, async query(q, p) {
    log.push({ q, p });
    if (/^SELECT text_key, status FROM code_enrichment/.test(q)) return { rows: [...table.values()].filter(r => r.domain === p[0] && p[1].includes(r.text_key)).map(r => ({ text_key: r.text_key, status: r.status })) };
    if (/^INSERT INTO code_enrichment/.test(q)) {
      if (failWrite) throw Object.assign(new Error('secret db text'), { code: '23505' });
      const k = `${p[0]}|${p[1]}`, old = table.get(k);
      if (old && old.status !== 'proposed') return { rowCount: 0, rows: [] };
      table.set(k, { domain: p[0], text_key: p[1], system: p[2], code: p[3], display: p[4], assertion: p[5], status: 'proposed', confidence: p[6], model: p[7], prompt_version: p[8], llm_pick: p[9] });
      return { rowCount: 1, rows: [] };
    }
    throw new Error('unexpected query: ' + q.slice(0, 60));
  } };
}
// lookup stub: candidates by normalized text
const lookup = map => async (_pool, { strings }) => ({ results: strings.map(s => ({ text_key: s, status: map[s] ? 'candidates' : 'unverified', candidates: map[s] || [] })), counts: { strings: strings.length, with_candidates: strings.filter(s => map[s]).length, unverified: strings.filter(s => !map[s]).length }, sources: {} });
const MAP = { 'sugar diabetes': [cand('44054006', 'Diabetes mellitus type 2'), cand('73211009', 'Diabetes mellitus')], htn: [cand('38341003', 'Hypertensive disorder')], 'zzz unknown': null };
const reply = results => JSON.stringify({ results });
async function withStub(t) { const stub = await createStub(); t.after(() => stub.close()); return { stub, client: createClient({ fetchImpl: stub.fetch }) }; }
const run = (o, extra = {}) => P.proposeCodes({ cfg: CFG, domain: 'dx', lookup: lookup(MAP), ...o, ...extra });

test('proposes, stores as proposed with model and prompt version; a string with no candidate is stored without a code and never sent', async t => {
  const { stub, client } = await withStub(t), db = pool();
  stub.queue(reply([{ i: 0, code: '44054006', assertion: 'confirmed', confidence: 0.9 }, { i: 1, code: '38341003', assertion: 'suspected', confidence: 0.6 }]));
  const r = await run({ pool: db, client, strings: ['Sugar  Diabetes', 'HTN', 'zzz unknown'] });
  assert.strictEqual(stub.calls.length, 1); assert.doesNotMatch(stub.calls[0].messages[1].content, /zzz unknown/);
  assert.deepStrictEqual(r.counts, { strings: 3, unusable: 0, decidedSkipped: 0, noCandidate: 1, sent: 2, picked: 2, noPick: 0, invalidPick: 0, stored: 3, notStored: 0 });
  assert.deepStrictEqual(r.results.map(x => [x.text, x.outcome, x.status]), [['sugar diabetes', 'picked', 'proposed'], ['htn', 'picked', 'proposed'], ['zzz unknown', 'no_candidate', 'proposed']]);
  assert.strictEqual(r.prompt_version, 'enrich-v1'); assert.strictEqual(r.stopped, false);
  const a = db.table.get('dx|sugar diabetes'), c = db.table.get('dx|zzz unknown');
  assert.deepStrictEqual([a.status, a.code, a.system, a.display, a.assertion, a.confidence, a.prompt_version], ['proposed', '44054006', 'http://snomed.info/sct', 'Diabetes mellitus type 2', 'confirmed', 0.9, 'enrich-v1']); assert.ok(a.model);
  assert.deepStrictEqual([c.status, c.code, c.model, c.llm_pick], ['proposed', null, null, null]);
  assert.strictEqual(JSON.parse(a.llm_pick).code, '44054006'); assert.ok(r.notes.some(n => /no candidate/.test(n)));
});

test('decided strings (approved, edited, rejected) are skipped, never sent and never changed; a proposed one is proposed again', async t => {
  const { stub, client } = await withStub(t);
  const db = pool([{ domain: 'dx', text_key: 'a', status: 'approved', code: '1', system: 'S' }, { domain: 'dx', text_key: 'b', status: 'edited', code: '2', system: 'S' }, { domain: 'dx', text_key: 'c', status: 'rejected', code: null }, { domain: 'dx', text_key: 'htn', status: 'proposed', code: null }]);
  const map = { a: [cand('9', 'x')], b: [cand('9', 'x')], c: [cand('9', 'x')], htn: MAP.htn };
  stub.queue(reply([{ i: 0, code: '38341003', assertion: 'confirmed', confidence: 0.8 }]));
  const r = await run({ pool: db, client, strings: ['a', 'b', 'c', 'htn'], lookup: lookup(map) });
  assert.strictEqual(r.counts.decidedSkipped, 3); assert.strictEqual(r.counts.sent, 1); assert.doesNotMatch(stub.calls[0].messages[1].content, /"text":"(a|b|c)"/);
  assert.deepStrictEqual(r.results.map(x => [x.outcome, x.status]), [['decided', 'approved'], ['decided', 'edited'], ['decided', 'rejected'], ['picked', 'proposed']]);
  assert.deepStrictEqual([db.table.get('dx|a').code, db.table.get('dx|b').code, db.table.get('dx|c').status], ['1', '2', 'rejected']); assert.strictEqual(db.table.get('dx|htn').code, '38341003');
});

test('a decision made while the model was working is not overwritten (upsert guarded by status)', async t => {
  const { stub, client } = await withStub(t), db = pool();
  stub.queue(reply([{ i: 0, code: '38341003', assertion: 'confirmed', confidence: 0.8 }]));
  const orig = db.query.bind(db); let first = true;
  db.query = async (q, p) => { if (first && /^INSERT/.test(q)) { first = false; db.table.set('dx|htn', { domain: 'dx', text_key: 'htn', status: 'approved', code: '1', system: 'S' }); } return orig(q, p); };
  const r = await run({ pool: db, client, strings: ['htn'] });
  assert.deepStrictEqual([r.counts.stored, r.counts.notStored, r.results[0].status], [0, 1, 'not_stored']); assert.strictEqual(db.table.get('dx|htn').status, 'approved'); assert.ok(r.notes.some(n => /decision was made meanwhile/.test(n)));
});

test('batches: each batch is stored when checked; a failure after the first batch stops with a note and keeps what is stored', async t => {
  const { stub, client } = await withStub(t), db = pool(), keys = ['k1', 'k2', 'k3'], map = Object.fromEntries(keys.map(k => [k, [cand('c' + k, 'D ' + k)]]));
  stub.queue(reply([{ i: 0, code: 'ck1', assertion: 'confirmed', confidence: 1 }, { i: 1, code: 'ck2', assertion: 'confirmed', confidence: 1 }]));
  stub.queue({ status: 500 });
  const r = await run({ pool: db, client, strings: keys, lookup: lookup(map), batch: 2 });
  assert.strictEqual(r.stopped, true); assert.deepStrictEqual([r.counts.sent, r.counts.stored], [2, 2]);
  assert.deepStrictEqual(r.results.map(x => x.outcome), ['picked', 'picked', 'not_sent']); assert.ok(db.table.has('dx|k1') && db.table.has('dx|k2') && !db.table.has('dx|k3')); assert.ok(r.notes.some(n => /failed after 2 of 3/.test(n)));
});

test('a failure on the first batch throws and stores nothing, not even the strings without a candidate', async t => {
  const { stub, client } = await withStub(t), db = pool();
  stub.queue('not json at all');
  await assert.rejects(run({ pool: db, client, strings: ['htn', 'zzz unknown'] }), e => e instanceof LlmError && e.status === 502 && !/not json/.test(e.message));
  assert.strictEqual(db.table.size, 0);
});

test('no_pick and invalid_pick are stored without a code; the invalid code is never kept', async t => {
  const { stub, client } = await withStub(t), db = pool();
  stub.queue(reply([{ i: 0, code: null, assertion: 'confirmed', confidence: 0.2 }, { i: 1, code: '999', assertion: 'confirmed', confidence: 0.9 }]));
  const r = await run({ pool: db, client, strings: ['sugar diabetes', 'htn'] });
  assert.deepStrictEqual([r.counts.noPick, r.counts.invalidPick, r.counts.stored], [1, 1, 2]);
  for (const k of ['sugar diabetes', 'htn']) { const row = db.table.get('dx|' + k); assert.deepStrictEqual([row.status, row.code, row.llm_pick], ['proposed', null, null]); assert.strictEqual(row.prompt_version, 'enrich-v1'); }
});

test('input checks: bad domain, batch, empty, too many, long or non-text strings; repeats collapse; blank strings are counted', async t => {
  const { client } = await withStub(t), db = pool(), bad = (o, code = 400) => assert.rejects(run({ pool: db, client, ...o }), e => (e instanceof LlmError || e instanceof EngineError) && e.status === code);
  await bad({ domain: 'xx', strings: ['a'] }); await bad({ strings: [] }); await bad({ strings: 'a' }); await bad({ strings: Array.from({ length: 101 }, (_, n) => 's' + n) }); await bad({ strings: ['x'.repeat(501)] });
  await bad({ strings: [5] }); await bad({ strings: ['   '] }); await bad({ strings: ['a'], batch: 51 }); await bad({ strings: ['a'], batch: 0 });
  await assert.rejects(P.proposeCodes({ client, cfg: CFG, domain: 'dx', strings: ['a'] }), e => e instanceof EngineError && e.status === 500);
  const { stub, client: c2 } = await withStub(t); stub.queue(reply([{ i: 0, code: '38341003', assertion: 'confirmed', confidence: 1 }]));
  const r = await run({ pool: db, client: c2, strings: ['HTN', ' htn ', '  ', { text: 'Htn' }] });
  assert.deepStrictEqual([r.counts.strings, r.counts.unusable, r.results.length], [1, 1, 1]);
  assert.strictEqual(db.log.length > 0, true);
});

test('database failure gives EngineError 500 without the database text; every query binds parameters', async t => {
  const { stub, client } = await withStub(t), db = pool([], { failWrite: true });
  stub.queue(reply([{ i: 0, code: '38341003', assertion: 'confirmed', confidence: 1 }]));
  await assert.rejects(run({ pool: db, client, strings: ['htn'] }), e => e instanceof EngineError && e.status === 500 && !/secret/.test(e.message));
  for (const l of db.log) assert.ok(Array.isArray(l.p) && !/htn/.test(l.q), 'strings are bound, never pasted into SQL');
});
