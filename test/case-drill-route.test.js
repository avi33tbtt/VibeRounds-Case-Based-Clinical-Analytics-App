'use strict';
// IR6a2: POST /api/case-drill on the real server: mounted, behind sign-in, basket checked, audited as phi.view with counts only.
const test = require('node:test');
const assert = require('node:assert');

function stubPool() {
  const client = { async query(sql, params) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: (params[0] || []).map(patient_id => ({ patient_id })) };
    return { rows: [] };
  }, release() {} };
  return { query: async (sql, params) => client.query(sql, params), connect: async () => client };
}
async function serve(env, audit) {
  const S = require('../server'), quiet = { log() {}, warn() {}, error() {} }, pool = stubPool();
  const app = S.createApp({ pool, readonlyPool: pool, env, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  return { srv, url: `http://127.0.0.1:${srv.address().port}/api/case-drill` };
}
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('without sign-in the drill-down route answers 401', async () => {
  const audit = [], { srv, url } = await serve({ IMPORT_PASSWORD: 'imp' }, audit);
  try {
    const res = await post(url, { cases: ['batch:demo/p1'], refs: [{ resource: 'Condition', id: 'c1' }] });
    assert.strictEqual(res.status, 401);
  } finally { srv.close(); }
});

test('no basket gives 400, and a valid call is audited as phi.view without case keys or ref ids', async () => {
  const audit = [], { srv, url } = await serve({ AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, audit);
  try {
    let res = await post(url, { refs: [{ resource: 'Condition', id: 'c1' }] });
    assert.strictEqual(res.status, 400);
    res = await post(url, { cases: ['batch:demo/SECRET-PATIENT'], mode: 'v2', refs: [{ resource: 'Condition', id: 'SECRET-REF' }] });
    const j = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(j)); assert.strictEqual(j.success, true);
    for (let i = 0; i < 40 && audit.filter(a => a.action === 'phi.view').length < 2; i++) await new Promise(r => setTimeout(r, 25));
    const rows = audit.filter(a => a.action === 'phi.view'); assert.strictEqual(rows.length, 2, 'both calls audited'); const rec = rows[1];
    const text = JSON.stringify(rec);
    assert.ok(!/SECRET/.test(text), 'no case key or ref id in the audit row');
    assert.strictEqual(rec.details.cases, 1); assert.strictEqual(rec.details.refs, 1); assert.strictEqual(rec.details.mode, 'v2');
  } finally { srv.close(); }
});
