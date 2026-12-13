'use strict';
// Loader for the analytics library (tracker row J1d1, docs/J0-CCIS-MAPPING.md decisions 3 and 5). PROTOTYPE. Synthetic data only.
// Reads ONE case's observations from the case-scoped `ob` view (read-only transaction, bound parameters, statement timeout) and returns the
// `observations` rows that library-adapter.buildEnvelope() takes. Nothing is written. No network call.
//   loadObservations(db, { scope, patientId }) -> { observations, capped, suffixes }
// What each row carries, and from where (nothing is worked out):
//   id, system, code, value, unit   the view's own columns (fhir_resource_id, code_system, code, value, unit)
//   effective                       effectiveDateTime exactly as stored. The adapter leaves the record out when it has no zone or offset.
//   recorded                        meta.lastUpdated exactly as stored. Absent = undefined, so the adapter leaves the record out. It is never copied from effective.
//   status                          the source's own status code
//   sourceClass                     'imported' (owner decision, row J1d1: these records reached the app by import)
//   provenance                      { roleClass: 'import', origin: the batch's source label from import_sources, verified: false, corrected: status is 'corrected' }
//                                   No import_sources row = no provenance = the adapter leaves the record out. `verified` is false: this app verifies nothing.
// Self-test:  node library-load.js --selftest

const CS = require('./case-scope');

const MAX_ROWS = 20000, TIMEOUT_MS = 15000;
const text = v => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

async function loadObservations(db, { scope, patientId } = {}) {
  if (!CS.parseScope(scope)) throw new Error('Invalid scope key');
  if (!CS.validPatientId(patientId)) throw new Error('Invalid patient id');
  const { scopeSuffixesNow } = require('./cases');
  const client = await db.connect();
  let rows = [], labels = new Map(), suffixes = [];
  try {
    suffixes = await scopeSuffixesNow(client, scope);
    if (!suffixes.length) throw new Error('That batch or group does not exist.');
    const v = CS.buildScopedViews(scope, suffixes, [patientId], { aliases: ['ob'], facts: true });
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${TIMEOUT_MS}`);
    rows = (await client.query(`${v.with} SELECT fhir_resource_id, code, code_system, value, unit, status, effective_dt, last_updated FROM ob ORDER BY fhir_resource_id LIMIT ${MAX_ROWS + 1}`, v.params)).rows || [];
    if (rows.length) {   // where the records came from; a database made before D05 may not have the table
      await client.query('SAVEPOINT prov');
      try {
        const got = (await client.query("SELECT batch, resource_id, source_label FROM import_sources WHERE resource_type = 'Observation' AND batch = ANY($1::text[]) AND resource_id = ANY($2::text[]) ORDER BY batch, resource_id",
          [suffixes, [...new Set(rows.map(r => r.fhir_resource_id))]])).rows || [];
        for (const g of got) if (!labels.has(g.resource_id)) labels.set(g.resource_id, text(g.source_label));
        await client.query('RELEASE SAVEPOINT prov');
      } catch (e) { await client.query('ROLLBACK TO SAVEPOINT prov'); labels = new Map(); }
    }
  } finally { try { await client.query('ROLLBACK'); } catch (e) { /* connection already closed */ } client.release(); }
  const capped = rows.length > MAX_ROWS;
  const observations = rows.slice(0, MAX_ROWS).map(r => {
    const status = text(r.status), origin = labels.get(r.fhir_resource_id);
    return { id: r.fhir_resource_id, system: text(r.code_system), code: text(r.code), value: r.value === null ? undefined : r.value, unit: text(r.unit),
      effective: text(r.effective_dt), recorded: text(r.last_updated), status, sourceClass: 'imported',
      provenance: origin ? { roleClass: 'import', origin, verified: false, corrected: status === 'corrected' } : undefined };
  });
  return { observations, capped, suffixes };
}

module.exports = { MAX_ROWS, loadObservations };

module.exports.selftest = () => {
  const assert = require('assert'), v = CS.buildScopedViews('batch:demo', ['demo'], ['p-1'], { aliases: ['ob'], facts: true });
  assert.ok(/status/.test(v.with) && /effectiveDateTime/.test(v.with) && /lastUpdated/.test(v.with));
  assert.ok(!/p-1/.test(v.with)); assert.deepStrictEqual(v.params, [['p-1']]);
  assert.ok(!/effectiveDateTime/.test(CS.buildScopedViews('batch:demo', ['demo'], ['p-1'], { aliases: ['ob'] }).with));
  console.log('library-load selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
