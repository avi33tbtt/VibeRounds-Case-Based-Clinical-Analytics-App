'use strict';
// Checks for enrichment-propose.js prepareProposals and storeReply (TASKS.md A4d/A7b). Stub pool (an in-memory code_enrichment); no model, no database, no network.
const test = require('node:test');
const assert = require('node:assert');
const { LlmError } = require('../llm-payload-browser');
const { EngineError } = require('../case-analytics');
const P = require('../enrichment-propose');

const MODEL = 'vendor/model-x';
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
const prep = (o, extra = {}) => P.prepareProposals({ domain: 'dx', lookup: lookup(MAP), ...o, ...extra });
const store = (p, state, index, results, model = MODEL) => P.storeReply({ pool: p, state, index, reply: reply(results), model });

test('prepare stores a string with no candidate without a code and never puts it in the messages; the reply is stored as proposed with model and prompt version', async () => {
  const db = pool(), p = await prep({ pool: db, strings: ['Sugar  Diabetes', 'HTN', 'zzz unknown'] });
  assert.strictEqual(p.batches.length, 1); assert.doesNotMatch(JSON.stringify(p.batches[0].messages), /zzz unknown/);
  assert.deepStrictEqual([p.counts.strings, p.counts.noCandidate, p.counts.toSend, p.counts.stored], [3, 1, 2, 1]);
  const c = db.table.get('dx|zzz unknown'); assert.deepStrictEqual([c.status, c.code, c.model, c.llm_pick], ['proposed', null, null, null]);
  assert.ok(p.notes.some(n => /no candidate/.test(n))); assert.strictEqual(p.prompt_version, 'enrich-v1'); assert.ok(!db.table.has('dx|htn'), 'nothing is stored for a candidate string before the reply');
  const r = await store(db, p.state, 0, [{ i: 0, code: '44054006', assertion: 'confirmed', confidence: 0.9 }, { i: 1, code: '38341003', assertion: 'suspected', confidence: 0.6 }]);
  assert.deepStrictEqual([r.counts.picked, r.counts.stored, r.counts.notStored, r.remaining], [2, 2, 0, 0]);
  const a = db.table.get('dx|sugar diabetes');
  assert.deepStrictEqual([a.status, a.code, a.system, a.display, a.assertion, a.confidence, a.model, a.prompt_version], ['proposed', '44054006', 'http://snomed.info/sct', 'Diabetes mellitus type 2', 'confirmed', 0.9, MODEL, 'enrich-v1']);
  assert.strictEqual(JSON.parse(a.llm_pick).code, '44054006');
});

test('decided strings (approved, edited, rejected) are skipped, never put in the messages and never changed; a proposed one is proposed again', async () => {
  const db = pool([{ domain: 'dx', text_key: 'a', status: 'approved', code: '1', system: 'S' }, { domain: 'dx', text_key: 'b', status: 'edited', code: '2', system: 'S' }, { domain: 'dx', text_key: 'c', status: 'rejected', code: null }, { domain: 'dx', text_key: 'htn', status: 'proposed', code: null }]);
  const map = { a: [cand('9', 'x')], b: [cand('9', 'x')], c: [cand('9', 'x')], htn: MAP.htn };
  const p = await prep({ pool: db, strings: ['a', 'b', 'c', 'htn'], lookup: lookup(map) });
  assert.strictEqual(p.counts.decidedSkipped, 3); assert.strictEqual(p.counts.toSend, 1); assert.doesNotMatch(p.batches[0].messages[1].content, /"text":"(a|b|c)"/);
  assert.deepStrictEqual(p.results.map(x => [x.outcome, x.status]), [['decided', 'approved'], ['decided', 'edited'], ['decided', 'rejected']]);
  await store(db, p.state, 0, [{ i: 0, code: '38341003', assertion: 'confirmed', confidence: 0.8 }]);
  assert.deepStrictEqual([db.table.get('dx|a').code, db.table.get('dx|b').code, db.table.get('dx|c').status], ['1', '2', 'rejected']); assert.strictEqual(db.table.get('dx|htn').code, '38341003');
});

test('a decision made while the model was working is not overwritten (upsert guarded by status)', async () => {
  const db = pool(), p = await prep({ pool: db, strings: ['htn'] });
  db.table.set('dx|htn', { domain: 'dx', text_key: 'htn', status: 'approved', code: '1', system: 'S' });
  const r = await store(db, p.state, 0, [{ i: 0, code: '38341003', assertion: 'confirmed', confidence: 0.8 }]);
  assert.deepStrictEqual([r.counts.stored, r.counts.notStored, r.results[0].status], [0, 1, 'not_stored']); assert.strictEqual(db.table.get('dx|htn').status, 'approved');
});

test('batches: each is stored when its reply is checked; the same batch twice is 409 BATCH_DONE; a bad reply stores nothing and leaves the batch open', async () => {
  const db = pool(), keys = ['k1', 'k2', 'k3'], map = Object.fromEntries(keys.map(k => [k, [cand('c' + k, 'D ' + k)]]));
  const p = await prep({ pool: db, strings: keys, lookup: lookup(map), batch: 2 });
  assert.strictEqual(p.batches.length, 2);
  await assert.rejects(P.storeReply({ pool: db, state: p.state, index: 0, reply: 'not json at all', model: MODEL }), e => e instanceof LlmError && e.status === 502 && !/not json/.test(e.message));
  assert.strictEqual(db.table.size, 0);
  const r1 = await store(db, p.state, 0, [{ i: 0, code: 'ck1', assertion: 'confirmed', confidence: 1 }, { i: 1, code: 'ck2', assertion: 'confirmed', confidence: 1 }]);
  assert.strictEqual(r1.remaining, 1); assert.ok(db.table.has('dx|k1') && db.table.has('dx|k2') && !db.table.has('dx|k3'));
  await assert.rejects(store(db, p.state, 0, []), e => e instanceof LlmError && e.status === 409 && e.code === 'BATCH_DONE');
  await assert.rejects(store(db, p.state, 5, []), e => e.status === 400);
  const r2 = await store(db, p.state, 1, [{ i: 0, code: 'ck3', assertion: 'confirmed', confidence: 1 }]); assert.strictEqual(r2.remaining, 0);
});

test('no_pick and invalid_pick are stored without a code; the invalid code is never kept', async () => {
  const db = pool(), p = await prep({ pool: db, strings: ['sugar diabetes', 'htn'] });
  const r = await store(db, p.state, 0, [{ i: 0, code: null, assertion: 'confirmed', confidence: 0.2 }, { i: 1, code: '999', assertion: 'confirmed', confidence: 0.9 }]);
  assert.deepStrictEqual([r.counts.noPick, r.counts.invalidPick, r.counts.stored], [1, 1, 2]);
  for (const k of ['sugar diabetes', 'htn']) { const row = db.table.get('dx|' + k); assert.deepStrictEqual([row.status, row.code, row.llm_pick], ['proposed', null, null]); assert.strictEqual(row.prompt_version, 'enrich-v1'); }
});

test('input checks: bad domain, batch, empty, too many, long or non-text strings; repeats collapse; blank strings are counted', async () => {
  const db = pool(), bad = (o, code = 400) => assert.rejects(prep({ pool: db, ...o }), e => (e instanceof LlmError || e instanceof EngineError) && e.status === code);
  await bad({ domain: 'xx', strings: ['a'] }); await bad({ strings: [] }); await bad({ strings: 'a' }); await bad({ strings: Array.from({ length: 101 }, (_, n) => 's' + n) }); await bad({ strings: ['x'.repeat(501)] });
  await bad({ strings: [5] }); await bad({ strings: ['   '] }); await bad({ strings: ['a'], batch: 51 }); await bad({ strings: ['a'], batch: 0 });
  await assert.rejects(P.prepareProposals({ domain: 'dx', strings: ['a'] }), e => e instanceof EngineError && e.status === 500);
  const r = await prep({ pool: db, strings: ['HTN', ' htn ', '  ', { text: 'Htn' }] });
  assert.deepStrictEqual([r.counts.strings, r.counts.unusable, r.counts.toSend], [1, 1, 1]); assert.strictEqual(db.log.length > 0, true);
});

test('database failure gives EngineError 500 without the database text; every query binds parameters', async () => {
  const db = pool([], { failWrite: true }), p = await prep({ pool: db, strings: ['htn'] });
  await assert.rejects(store(db, p.state, 0, [{ i: 0, code: '38341003', assertion: 'confirmed', confidence: 1 }]), e => e instanceof EngineError && e.status === 500 && !/secret/.test(e.message));
  for (const l of db.log) assert.ok(Array.isArray(l.p) && !/htn/.test(l.q), 'strings are bound, never pasted into SQL');
});
