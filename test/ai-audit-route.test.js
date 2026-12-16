'use strict';
// S34.25a1: POST /api/ai/audit in the real server: it writes one ai.consent or ai.data_release row (checked fields only, never data), and answers 503 when the row cannot be written.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');

const quiet = { log() {}, warn() {}, error() {} };
const pool = { query: async () => ({ rows: [] }), connect: async () => { throw new Error('no db'); } };
const HASH = 'b'.repeat(64);
const RELEASE = { event: 'data_release', feature: 'insights', mode: 'v2', cases: 3, model: 'gpt-4o-mini', categories: ['labs', 'conditions'], bytes: 1200, payloadHash: HASH, disclaimerVersion: 'DISC-1' };

async function serve({ failAppend = false } = {}) {
  const rows = [];
  const app = S.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { if (failAppend) throw new Error('disk full'); rows.push(JSON.parse(JSON.stringify(r))); } } });
  await app.locals.audit.ready();
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const call = async body => { const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/ai/audit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
  return { rows, call, close: () => new Promise(r => srv.close(r)) };
}

test('a data release is written before the answer, with the checked fields only', async () => {
  const s = await serve();
  try {
    const r = await s.call({ ...RELEASE, payload: 'SECRET PATIENT TEXT', extra: 'x' });
    assert.deepStrictEqual([r.status, r.json.success], [200, true]);
    const row = s.rows.find(x => x.action === 'ai.data_release'); assert.ok(row, 'the row exists when the answer arrives');
    assert.deepStrictEqual(row.details, { feature: 'insights', mode: 'v2', cases: 3, model: 'gpt-4o-mini', categories: ['labs', 'conditions'], bytes: 1200, payloadHash: HASH, disclaimerVersion: 'DISC-1' });
    assert.ok(!JSON.stringify(s.rows).includes('SECRET')); assert.strictEqual(s.rows.filter(x => /^ai\./.test(x.action)).length, 1, 'recorded once, not again by the request rules');
  } finally { await s.close(); }
});

test('consent is recorded the same way', async () => {
  const s = await serve();
  try { const r = await s.call({ event: 'consent', disclaimerVersion: 'DISC-1' }); assert.strictEqual(r.status, 200); assert.deepStrictEqual(s.rows.find(x => x.action === 'ai.consent').details, { disclaimerVersion: 'DISC-1' }); }
  finally { await s.close(); }
});

test('a bad body is a 400 and nothing is written', async () => {
  const s = await serve();
  try {
    for (const b of [{}, { event: 'data_release' }, { ...RELEASE, mode: 'v6' }, { ...RELEASE, payloadHash: 'x' }, { ...RELEASE, feature: 'drop table' }]) { const r = await s.call(b); assert.deepStrictEqual([r.status, r.json.code], [400, 'BAD_REQUEST']); }
    assert.strictEqual(s.rows.filter(x => /^ai\./.test(x.action)).length, 0);
  } finally { await s.close(); }
});

test('when the audit row cannot be written the answer is 503 AUDIT_FAILED (the page then sends nothing)', async () => {
  const s = await serve({ failAppend: true });
  try { const r = await s.call(RELEASE); assert.deepStrictEqual([r.status, r.json.success, r.json.code], [503, false, 'AUDIT_FAILED']); assert.doesNotMatch(JSON.stringify(r.json), /disk full/); }
  finally { await s.close(); }
});
