'use strict';
// Checks for enrichment-propose.js candidateBatches and storePicks. Stub pool (an in-memory code_enrichment); no model, no database, no network.
const test = require('node:test');
const assert = require('node:assert');
const { LlmError } = require('../llm-payload-browser');
const { EngineError } = require('../case-analytics');
const P = require('../enrichment-propose');

const MODEL = 'vendor/model-x';
const cand = (code, display) => ({ system: 'http://snomed.info/sct', code, display, score: 0.9, source: 'terminology' });
// table: Map key -> row. Mirrors the SELECT and the guarded upsert.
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
const run = (db, o = {}) => P.candidateBatches({ pool: db, domain: 'dx', lookup: lookup(MAP), ...o });
const save = (db, picks, o = {}) => P.storePicks({ pool: db, domain: 'dx', lookup: lookup(MAP), model: MODEL, picks, ...o });
const pick = (text, code) => ({ text, code, assertion: 'confirmed', confidence: 0.8 });

test('decided strings (approved, edited, rejected) are skipped, never sent and never changed; a proposed one is offered again', async () => {
  const db = pool([['a', 'approved'], ['b', 'edited'], ['c', 'rejected'], ['htn', 'proposed']].map(([text_key, status]) => ({ domain: 'dx', text_key, status, code: '1' })));
  const map = { a: [cand('9', 'x')], b: [cand('9', 'x')], c: [cand('9', 'x')], htn: MAP.htn };
  const r = await run(db, { strings: ['a', 'b', 'c', 'htn'], lookup: lookup(map) });
  assert.deepStrictEqual([r.counts.decidedSkipped, r.counts.toSend], [3, 1]); assert.deepStrictEqual(r.parts[0].map(x => x.text), ['htn']);
  await save(db, ['a', 'b', 'c', 'htn'].map(t => pick(t, t === 'htn' ? '38341003' : '9')), { lookup: lookup(map) });
  assert.deepStrictEqual(['a', 'b', 'c', 'htn'].map(k => db.table.get('dx|' + k).code), ['1', '1', '1', '38341003']);
});

test('a decision made while the model was working is not overwritten (upsert guarded by status)', async () => {
  const db = pool(), query = db.query;
  db.query = async (q, p) => { const r = await query(q, p); if (/^SELECT text_key, status/.test(q)) db.table.set('dx|htn', { domain: 'dx', text_key: 'htn', status: 'approved', code: '1' }); return r; };
  const r = await save(db, [pick('htn', '38341003')]);
  assert.deepStrictEqual([r.counts.stored, r.counts.notStored, r.results[0].status], [0, 1, 'not_stored']); assert.strictEqual(db.table.get('dx|htn').status, 'approved');
});

test('batches split the strings; no pick and invalid pick are stored without a code', async () => {
  const keys = ['k1', 'k2', 'k3'], map = Object.fromEntries(keys.map(k => [k, [cand('c' + k, 'D ' + k)]]));
  assert.deepStrictEqual((await run(pool(), { strings: keys, lookup: lookup(map), batch: 2 })).parts.map(p => p.length), [2, 1]);
  const db = pool(), r = await save(db, [pick('sugar diabetes', null), pick('htn', '999')]);
  assert.deepStrictEqual([r.counts.noPick, r.counts.invalidPick, r.counts.stored], [1, 1, 2]);
  for (const k of ['sugar diabetes', 'htn']) { const row = db.table.get('dx|' + k); assert.deepStrictEqual([row.status, row.code, row.llm_pick], ['proposed', null, null]); }
});

test('input checks: bad domain, batch, empty, too many, long or non-text strings; repeats collapse; blank strings are counted', async () => {
  const db = pool(), bad = o => assert.rejects(run(db, o), e => (e instanceof LlmError || e instanceof EngineError) && e.status === 400);
  await bad({ domain: 'xx', strings: ['a'] }); await bad({ strings: [] }); await bad({ strings: 'a' }); await bad({ strings: Array.from({ length: 101 }, (_, n) => 's' + n) }); await bad({ strings: ['x'.repeat(501)] });
  await bad({ strings: [5] }); await bad({ strings: ['   '] }); await bad({ strings: ['a'], batch: 51 }); await bad({ strings: ['a'], batch: 0 });
  await assert.rejects(P.candidateBatches({ domain: 'dx', strings: ['a'] }), e => e instanceof EngineError && e.status === 500);
  const r = await run(db, { strings: ['HTN', ' htn ', '  ', { text: 'Htn' }] });
  assert.deepStrictEqual([r.counts.strings, r.counts.unusable, r.counts.toSend], [1, 1, 1]);
});

test('database failure gives EngineError 500 without the database text; every query binds parameters', async () => {
  const db = pool([], { failWrite: true });
  await assert.rejects(save(db, [pick('htn', '38341003')]), e => e instanceof EngineError && e.status === 500 && !/secret/.test(e.message));
  for (const l of db.log) assert.ok(Array.isArray(l.p) && !/htn/.test(l.q), 'strings are bound, never pasted into SQL');
});
