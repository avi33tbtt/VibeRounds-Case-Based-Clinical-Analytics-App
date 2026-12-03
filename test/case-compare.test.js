'use strict';
// Checks for row G3b9: POST /api/case-analytics/compare (V2 with V3, V4 with V5). Real server, stub read-only pool.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');

const quiet = { log() {}, warn() {}, error() {} };
const table = (id, cols, rows) => ({ id, title: id, kind: 'table', cols, rows });

async function setup() {
  const audit = [], modes = [];
  const client = { async query(sql, params) {
    if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
    if (/to_regclass/.test(sql)) return { rows: [{ ok: false }] };
    if (/DISTINCT patient_id FROM p$/.test(sql)) return { rows: params[0].filter(id => id !== 'ghost').map(patient_id => ({ patient_id })) };
    return { rows: [{ n: 1, t: 't' }] };
  }, release() {} };
  const pool = { query: async () => ({ rows: [] }), connect: async () => client };
  const app = S.createApp({ pool, readonlyPool: pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'imp' }, logger: quiet, auditStore: { async init() {}, async append(r) { audit.push(r); } } });
  const make = async (p, ctx) => {
    modes.push(ctx.mode);
    const more = ctx.mode === 'v3' || ctx.mode === 'v5';
    const overview = table('overview', more ? ['Case', 'Count', 'Added'] : ['Case', 'Count'], more ? [['p1', 2, 1]] : [['p1', 2]]);
    return { sections: more ? [overview, table('enriched', ['Case', 'Code (enriched)', 'Name (from the decision)', 'Records'], [['p1', 'c9', 'SECRET-NAME', 4]])] : [overview] };
  };
  app.locals.caseAnalytics.register({ id: 'pair', title: 'Pair', enrich: ['dx'], v3: make, v4: make });
  app.locals.caseAnalytics.register({ id: 'plain', title: 'Plain', v3: make });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const call = async body => { const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/case-analytics/compare`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: res.status, json: await res.json() }; };
  return { call, audit, modes, close: () => new Promise(r => srv.close(r)) };
}
const body = (o = {}) => ({ id: 'pair', cases: ['batch:demo/p1'], ...o });

test('compare runs V2 and V3 by default and lists only counts and keys of added rows', async () => {
  const s = await setup(); try {
    const r = await s.call(body());
    assert.strictEqual(r.status, 200, JSON.stringify(r.json));
    assert.deepStrictEqual(s.modes, ['v3', 'v2']);
    assert.strictEqual(r.json.result.mode, 'v3');
    assert.deepStrictEqual(r.json.result.sections[0].rows, [['overview', 'overview', 1, 1, 0], ['enriched', 'enriched', 0, 1, 1]]);
    assert.deepStrictEqual(r.json.result.sections[1].rows, [['enriched', 'p1', 'c9']]);
    assert.ok(!/SECRET-NAME/.test(JSON.stringify(r.json)));
    assert.strictEqual(r.json.result.egress.sent, false);
  } finally { await s.close(); }
});

test('context.mode v4 or v5 compares V4 with V5', async () => {
  const s = await setup(); try {
    for (const mode of ['v4', 'v5']) assert.strictEqual((await s.call(body({ context: { mode } }))).json.result.mode, 'v5');
    assert.deepStrictEqual(s.modes.slice(0, 2), ['v5', 'v4']);
  } finally { await s.close(); }
});

test('bad requests are refused with a code and nothing runs', async () => {
  const s = await setup(); try {
    const list = [[{ id: '' }, 400, 'BAD_REQUEST'], [{ cases: [] }, 400, 'BAD_REQUEST'], [{ context: { mode: 'v1' } }, 400, 'BAD_MODE'], [{ id: 'nope' }, 404, 'UNKNOWN_ANALYTIC'],
      [{ id: 'plain' }, 400, 'MODE_NOT_OFFERED'], [{ cases: ['batch:demo/ghost'] }, 404, 'CASES_NOT_FOUND']];
    for (const [o, status, code] of list) { const r = await s.call(body(o)); assert.deepStrictEqual([r.status, r.json.code], [status, code], JSON.stringify(o)); }
    assert.deepStrictEqual(s.modes, []);
  } finally { await s.close(); }
});

test('compare is audited as case.compare without patient ids', async () => {
  const s = await setup(); try {
    await s.call(body({ cases: ['batch:demo/PATIENT-SECRET-1'] }));
    for (let i = 0; i < 40 && !s.audit.some(a => a.action === 'case.compare'); i++) await new Promise(r => setTimeout(r, 25));
    const rec = s.audit.find(a => a.action === 'case.compare');
    assert.ok(rec); assert.ok(!/PATIENT-SECRET/.test(JSON.stringify(rec)));
  } finally { await s.close(); }
});
