'use strict';
// Row J1d1: the loader reads one case's observations, read-only, and carries the source facts exactly as stored.
const test = require('node:test');
const assert = require('node:assert');
const CS = require('../case-scope');
const L = require('../library-load');

function fakeDb({ obRows = [], sources = [], sourcesFail = false } = {}) {
  const log = [];
  const client = {
    released: false,
    async query(sql, params) {
      log.push({ sql, params });
      if (/information_schema/.test(sql)) return { rows: [{ suffix: 'demo' }] };
      if (/FROM import_sources/.test(sql)) { if (sourcesFail) throw new Error('relation does not exist'); return { rows: sources }; }
      if (/FROM ob /.test(sql)) return { rows: obRows };
      return { rows: [] };
    },
    release() { this.released = true; }
  };
  return { db: { connect: async () => client }, log, client };
}
const ob = (o = {}) => ({ fhir_resource_id: 'o1', code: 'A1', code_system: 'sys', value: '7.1', unit: '%', status: 'final', effective_dt: '2026-01-01T08:00:00Z', last_updated: '2026-01-02T09:00:00Z', ...o });
const src = (o = {}) => ({ batch: 'demo', resource_id: 'o1', source_label: 'lab-feed', ...o });

test('the facts option adds the three source columns to ob only when asked, and the patient id stays a bound parameter', () => {
  const on = CS.buildScopedViews('batch:demo', ['demo'], ['p-1'], { aliases: ['ob'], facts: true }), off = CS.buildScopedViews('batch:demo', ['demo'], ['p-1'], { aliases: ['ob'] });
  assert.ok(/AS status/.test(on.with) && /AS effective_dt/.test(on.with) && /AS last_updated/.test(on.with));
  assert.ok(!/effective_dt/.test(off.with)); assert.ok(!/p-1/.test(on.with)); assert.deepStrictEqual(on.params, [['p-1']]);
  assert.throws(() => CS.buildScopedViews('batch:demo', ['demo'], ['p-1'], { facts: 'yes' }), /facts option/);
});

test('a row becomes an observation with source facts as stored, class imported, and the batch source label as origin', async () => {
  const { db, client } = fakeDb({ obRows: [ob()], sources: [src()] });
  const r = await L.loadObservations(db, { scope: 'batch:demo', patientId: 'p-1' });
  assert.deepStrictEqual(r.observations[0], { id: 'o1', system: 'sys', code: 'A1', value: '7.1', unit: '%', effective: '2026-01-01T08:00:00Z', recorded: '2026-01-02T09:00:00Z',
    status: 'final', sourceClass: 'imported', provenance: { roleClass: 'import', origin: 'lab-feed', verified: false, corrected: false } });
  assert.strictEqual(r.capped, false); assert.strictEqual(client.released, true);
});

test('read-only transaction, bound parameters, statement timeout, and always a rollback', async () => {
  const { db, log } = fakeDb({ obRows: [ob()], sources: [src()] });
  await L.loadObservations(db, { scope: 'batch:demo', patientId: 'p-1' });
  const sqls = log.map(l => l.sql);
  assert.ok(sqls.includes('BEGIN READ ONLY')); assert.ok(sqls.some(s => /statement_timeout/.test(s))); assert.strictEqual(sqls[sqls.length - 1], 'ROLLBACK');
  assert.ok(!sqls.some(s => /\b(INSERT|UPDATE|DELETE)\b/i.test(s)));
  assert.ok(!log.some(l => /p-1/.test(l.sql)));
});

test('nothing is filled in: no label, no last-updated, no zone text are left absent, and a missing import_sources table is survived', async () => {
  const none = await L.loadObservations(fakeDb({ obRows: [ob({ last_updated: null, status: null })], sources: [] }).db, { scope: 'batch:demo', patientId: 'p-1' });
  assert.strictEqual(none.observations[0].provenance, undefined); assert.strictEqual(none.observations[0].recorded, undefined); assert.strictEqual(none.observations[0].status, undefined);
  const lost = await L.loadObservations(fakeDb({ obRows: [ob()], sourcesFail: true }).db, { scope: 'batch:demo', patientId: 'p-1' });
  assert.strictEqual(lost.observations.length, 1); assert.strictEqual(lost.observations[0].provenance, undefined);
  const corr = await L.loadObservations(fakeDb({ obRows: [ob({ status: 'corrected' })], sources: [src()] }).db, { scope: 'batch:demo', patientId: 'p-1' });
  assert.strictEqual(corr.observations[0].provenance.corrected, true);
});

test('a bad scope or patient id is refused before any connection; more than the cap is flagged and cut', async () => {
  let connected = false; const db = { connect: async () => { connected = true; } };
  await assert.rejects(L.loadObservations(db, { scope: 'nope', patientId: 'p-1' }), /Invalid scope/);
  await assert.rejects(L.loadObservations(db, { scope: 'batch:demo', patientId: "p'; DROP" }), /Invalid patient/);
  assert.strictEqual(connected, false);
  const many = Array.from({ length: L.MAX_ROWS + 1 }, (_, i) => ob({ fhir_resource_id: 'o' + i }));
  const r = await L.loadObservations(fakeDb({ obRows: many }).db, { scope: 'batch:demo', patientId: 'p-1' });
  assert.strictEqual(r.capped, true); assert.strictEqual(r.observations.length, L.MAX_ROWS);
});

test('selftest', () => L.selftest());
