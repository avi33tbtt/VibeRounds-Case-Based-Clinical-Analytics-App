'use strict';
// Checks for row G2a3: POST /api/enrichment/propose in the real server (consent gate, only strings and candidate codes go out, proposals stored as `proposed`,
// audited as ai.request without the strings). The model is the F0 stub and the database a stub pool: no real model, no database.
const test = require('node:test');
const assert = require('node:assert');
const { createStub } = require('../llm-stub');

const ON = { LLM_CASE_DATA_ENABLED: 'true', OPENROUTER_API_KEY: 'sk-test-key-123456', OPENROUTER_MODEL: 'stub/model' };
const P = '/api/enrichment/propose';

function stubPool(stored = []) {
  const p = { consent: [], rows: new Map(stored.map(r => [`${r.domain}|${r.text_key}`, { ...r }])), async query(sql, params) {
    if (/^INSERT INTO llm_consent/.test(sql)) { p.consent.push({ user: params[0], version: params[1], hash: params[2] }); return { rows: [] }; }
    if (/FROM llm_consent/.test(sql)) return { rows: p.consent.filter(c => c.user === params[0] && c.hash === params[1] && c.version === params[2]).map(() => ({ x: 1 })) };
    if (/FROM app_settings/.test(sql)) return { rows: [] };
    if (/^SELECT text_key, status FROM code_enrichment/.test(sql)) return { rows: [...p.rows.values()].filter(r => r.domain === params[0] && params[1].includes(r.text_key)).map(r => ({ text_key: r.text_key, status: r.status })) };
    if (/^INSERT INTO code_enrichment/.test(sql)) {
      const k = `${params[0]}|${params[1]}`, old = p.rows.get(k);
      if (old && old.status !== 'proposed') return { rowCount: 0, rows: [] };
      p.rows.set(k, { domain: params[0], text_key: params[1], code: params[3], status: 'proposed', model: params[7] }); return { rowCount: 1, rows: [] };
    }
    throw new Error('unexpected sql');
  }, connect: async () => { throw new Error('no db'); } };
  return p;
}
async function start(t, env, { consent = true, stored } = {}) {
  const S = require('../server'), stub = await createStub(), pool = stubPool(stored), audit = [], quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool, readonlyPool: pool, llmFetch: stub.fetch, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp', ...env }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(async () => { await new Promise(r => srv.close(r)); await stub.close(); });
  const call = async (path, body) => { const r = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'vr_session=real-tok' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  if (consent) await call('/api/llm/consent', { attested: true, version: 'DISC-1' });
  return { call, audit, stub, pool };
}
const reply = results => JSON.stringify({ results });

test('switch off and no consent are 403, the model is not called and nothing is stored', async t => {
  const off = await start(t, { ...ON, LLM_CASE_DATA_ENABLED: 'false' }), a = await off.call(P, { domain: 'rx', strings: ['metformin'] });
  assert.strictEqual(a.status, 403); assert.strictEqual(a.json.code, 'LLM_DISABLED');
  const none = await start(t, ON, { consent: false }), b = await none.call(P, { domain: 'rx', strings: ['metformin'] });
  assert.strictEqual(b.status, 403); assert.strictEqual(b.json.code, 'LLM_NO_CONSENT');
  assert.strictEqual(off.stub.calls.length + none.stub.calls.length, 0); assert.strictEqual(off.pool.rows.size + none.pool.rows.size, 0);
});

test('a string with a candidate is proposed and stored; a string with none is stored uncoded and never sent; reply is marked AI generated', async t => {
  const s = await start(t, ON); s.stub.queue(reply([{ i: 0, code: '861007', assertion: 'confirmed', confidence: 0.9 }]));
  const r = await s.call(P, { domain: 'rx', strings: ['Metformin', 'qqqzzz nothing'] }); assert.strictEqual(r.status, 200, JSON.stringify(r.json));
  assert.strictEqual(r.json.ai_generated, true); assert.strictEqual(r.json.prompt_version, 'enrich-v1');
  assert.deepStrictEqual(r.json.results.map(x => [x.text, x.outcome, x.status]), [['metformin', 'picked', 'proposed'], ['qqqzzz nothing', 'no_candidate', 'proposed']]);
  assert.strictEqual(s.stub.calls.length, 1); assert.doesNotMatch(s.stub.calls[0].messages[1].content, /qqqzzz/);
  assert.strictEqual(s.pool.rows.get('rx|metformin').code, '861007'); assert.strictEqual(s.pool.rows.get('rx|qqqzzz nothing').code, null);
});

test('a decided string is left alone; bad bodies are 400; a bad model reply is 502 and stores nothing', async t => {
  const s = await start(t, ON, { stored: [{ domain: 'rx', text_key: 'metformin', status: 'approved', code: '1' }] });
  const a = await s.call(P, { domain: 'rx', strings: ['metformin'] }); assert.strictEqual(a.status, 200); assert.strictEqual(a.json.counts.decidedSkipped, 1); assert.strictEqual(s.stub.calls.length, 0);
  for (const body of [{ domain: 'xx', strings: ['a'] }, { domain: 'rx', strings: [] }, { domain: 'rx' }, { domain: 'rx', strings: Array.from({ length: 101 }, (_, n) => 's' + n) }, []]) assert.strictEqual((await s.call(P, body)).status, 400, JSON.stringify(body).slice(0, 40));
  const t2 = await start(t, ON); t2.stub.queue('not json');
  const b = await t2.call(P, { domain: 'rx', strings: ['insulin'] }); assert.strictEqual(b.status, 502); assert.strictEqual(t2.pool.rows.size, 0);
});

test('the audit row is ai.request for the route and holds neither the strings nor the codes', async t => {
  const s = await start(t, ON); s.stub.queue(reply([{ i: 0, code: '861007', assertion: 'confirmed', confidence: 0.9 }]));
  await s.call(P, { domain: 'rx', strings: ['metformin'] }); await new Promise(x => setTimeout(x, 100));
  const rows = s.audit.filter(a => a.action === 'ai.request'); assert.strictEqual(rows.length, 1);
  assert.doesNotMatch(JSON.stringify(rows[0]), /metformin|861007/);
});
