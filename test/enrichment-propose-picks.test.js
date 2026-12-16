'use strict';
// Checks for S34.24a2: candidateBatches and storePicks (enrichment-propose.js) and their two routes. Stub pool (an in-memory code_enrichment); no model, no database, no network.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const P = require('../enrichment-propose');
const R = require('../enrichment-routes');
const B = require('../enrichment-propose-browser');

const cand = (code, display) => ({ system: 'http://snomed.info/sct', code, display, score: 0.9, source: 'terminology' });
function pool(rows = []) {
  const table = new Map(rows.map(r => [`${r.domain}|${r.text_key}`, { ...r }]));
  return { table, async query(q, p) {
    if (/^SELECT text_key, status FROM code_enrichment/.test(q)) return { rows: [...table.values()].filter(r => r.domain === p[0] && p[1].includes(r.text_key)).map(r => ({ text_key: r.text_key, status: r.status })) };
    if (/^INSERT INTO code_enrichment/.test(q)) {
      const k = `${p[0]}|${p[1]}`, old = table.get(k);
      if (old && old.status !== 'proposed') return { rowCount: 0, rows: [] };
      table.set(k, { domain: p[0], text_key: p[1], system: p[2], code: p[3], display: p[4], assertion: p[5], status: 'proposed', confidence: p[6], model: p[7], prompt_version: p[8], llm_pick: p[9] });
      return { rowCount: 1, rows: [] };
    }
    throw new Error('unexpected query: ' + q.slice(0, 60));
  } };
}
const lookup = map => async (_pool, { strings }) => ({ results: strings.map(s => ({ text_key: s, status: map[s] ? 'candidates' : 'unverified', candidates: map[s] || [] })), counts: { strings: strings.length, with_candidates: strings.filter(s => map[s]).length, unverified: strings.filter(s => !map[s]).length }, sources: {} });
const MAP = { 'sugar diabetes': [cand('44054006', 'Diabetes mellitus type 2'), cand('73211009', 'Diabetes mellitus')], htn: [cand('38341003', 'Hypertensive disorder')] };
const base = { domain: 'dx', lookup: lookup(MAP) };
const code = c => e => e.code === c;
const rows = p => [...p.table.entries()].map(([k, r]) => [k, r.status, r.code, r.system, r.display, r.assertion, r.confidence, r.prompt_version]).sort();

test('candidateBatches: no-candidate strings are stored without a code, decided ones skipped, batches carry only system, code and display', async () => {
  const db = pool([{ domain: 'dx', text_key: 'old', status: 'approved', code: '1' }]);
  const r = await P.candidateBatches({ pool: db, ...base, strings: ['Sugar  Diabetes', 'HTN', 'zzz unknown', 'old'] });
  assert.deepStrictEqual([r.counts.noCandidate, r.counts.decidedSkipped, r.counts.toSend, r.counts.stored], [1, 1, 2, 1]);
  assert.strictEqual(r.parts.length, 1); assert.deepStrictEqual(Object.keys(r.parts[0][0].candidates[0]).sort(), ['code', 'display', 'system']);
  assert.ok(!JSON.stringify(r.parts).includes('zzz unknown')); assert.strictEqual(db.table.get('dx|zzz unknown').code, null); assert.strictEqual(db.table.get('dx|old').status, 'approved');
  await assert.rejects(P.candidateBatches({ pool: db, ...base, strings: [] }), code('BAD_REQUEST'));
});

test('storePicks stores what prepare + the page reply check + storeReply store for the same reply', async () => {
  const reply = JSON.stringify({ results: [{ i: 0, code: '44054006', assertion: 'Confirmed', confidence: 1.4 }, { i: 1, code: '38341003', assertion: 'maybe', confidence: 0.6 }] });
  const a = pool(), prep = await P.prepareProposals({ pool: a, ...base, strings: ['sugar diabetes', 'htn'] });
  await P.storeReply({ pool: a, state: prep.state, index: 0, reply, model: 'm/x' });
  const b = pool(), cb = await P.candidateBatches({ pool: b, ...base, strings: ['sugar diabetes', 'htn'] });
  const items = cb.parts[0], picks = B.cleanReply(reply, items).map(x => ({ text: x.text, code: x.code, assertion: x.assertion, confidence: x.confidence }));
  const out = await P.storePicks({ pool: b, ...base, picks, model: 'm/x' });
  assert.deepStrictEqual(rows(b), rows(a)); assert.deepStrictEqual([out.counts.picked, out.counts.stored], [2, 2]);
  assert.deepStrictEqual(P.buildMessages('dx', items), B.buildMessages('dx', items));
});

test('storePicks does not trust the page: a forged code is stored without a code, a decided row is not changed, repeats and bad input are refused', async () => {
  const db = pool([{ domain: 'dx', text_key: 'htn', status: 'rejected', code: null }]);
  const out = await P.storePicks({ pool: db, ...base, picks: [{ text: 'sugar diabetes', code: '999999', assertion: 'confirmed', confidence: 1 }, { text: 'HTN', code: '38341003' }, { text: 'zzz unknown', code: '5' }], model: 'bad model name!' });
  assert.deepStrictEqual(out.counts.invalidPick, 1); assert.strictEqual(out.counts.decidedSkipped, 1); assert.strictEqual(out.model, 'chosen in the browser');
  assert.deepStrictEqual([db.table.get('dx|sugar diabetes').status, db.table.get('dx|sugar diabetes').code], ['proposed', null]);
  assert.strictEqual(db.table.get('dx|htn').status, 'rejected'); assert.ok(!db.table.has('dx|zzz unknown')); assert.ok(out.results.some(r => r.text === 'zzz unknown' && r.outcome === 'no_candidate'));
  for (const picks of [[], 'x', [{ text: 'a' }, { text: ' A ' }], [{ text: '' }], [{ text: 'a'.repeat(501) }], [{ code: '1' }]]) await assert.rejects(P.storePicks({ pool: db, ...base, picks }), code('BAD_REQUEST'));
  await assert.rejects(P.storePicks({ pool: db, ...base, domain: 'zz', picks: [{ text: 'a' }] }), code('BAD_REQUEST'));
});

test('routes: prepare and store call no model, the store route re-checks picks, errors are 400', async () => {
  const db = pool(), app = express(); R.register(app, { pool: db });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  try {
    const go = async (path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
    assert.strictEqual((await go('/api/enrichment/propose/prepare', { domain: 'nope', strings: ['a'] })).status, 400);
    assert.strictEqual((await go('/api/enrichment/propose/store', { domain: 'dx', picks: [] })).status, 400);
    assert.strictEqual((await go('/api/enrichment/propose/store', [])).status, 400);
  } finally { await new Promise(r => srv.close(r)); }
});
