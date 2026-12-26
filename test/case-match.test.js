'use strict';
// Row HC2: "include subtypes" in the case views. Off: same SQL. On: planted subtypes are found. The database part needs TEST_DATABASE_URL.
const test = require('node:test');
const assert = require('node:assert');
const CS = require('../case-scope');
const { resolveMatch } = require('../case-match');

const SFX = 'hc2m', SCOPE = `batch:${SFX}`, SCT = 'http://snomed.info/sct';
const DM = '44054006', CKD = '709044004', COLONOSCOPY = '73761001';
const SUB_DM = '990001', SUB_BOTH = '990002', SUB_PR = '990003';
const views = o => CS.buildScopedViews(SCOPE, [SFX], ['p1'], o);

test('off: the SQL is unchanged; a bad match option is refused', () => {
  for (const o of [{}, { text: true }, { facts: true }]) assert.strictEqual(views({ ...o, match: undefined }).with, views(o).with);
  assert.ok(!/source_code|_map\(/.test(views({ text: true }).with));
  for (const match of [null, 'subtypes', {}, { mode: 'exact' }]) assert.throws(() => views({ match }), /match option/);
  const bad = { mode: 'subtypes', codes: { dx: [{ code: "1'; DROP", anchor: '2', system: 'snomed', anchorName: 'x' }], pr: [] } };
  assert.throws(() => views({ match: bad, aliases: ['dx'] }), /Invalid match codes/);
});

test('on: planted subtypes are found', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const pool = new (require('pg').Pool)({ connectionString: process.env.TEST_DATABASE_URL });
  const routes = {}, on = p => { routes[p] = null; };
  require('../knowledge').snomedQuery({ get: on, delete: on, use() {}, post: (p, h) => { routes[p] = h; } }, pool);
  const clean = async () => {
    for (const x of ['diagnosis', 'procedure']) await pool.query(`DROP TABLE IF EXISTS fhir_${x}_${SFX}`);
  };
  t.after(async () => { await clean(); await pool.query('DELETE FROM snomed_isa WHERE child_code = ANY($1)', [[SUB_DM, SUB_BOTH, SUB_PR]]).catch(() => {}); await pool.end(); });
  await clean();
  let answer;
  const res = { set() {}, status() { return res; }, json(x) { answer = x; } };
  await routes['/api/snomed/hierarchy/load']({ body: { format: 'csv', text: `child,parent\n${SUB_DM},${DM}\n${SUB_BOTH},${DM}\n${SUB_BOTH},${CKD}\n${SUB_PR},${COLONOSCOPY}\n` } }, res);
  assert.ok(answer.success !== false, answer.error);
  await pool.query(`CREATE TABLE fhir_diagnosis_${SFX} (fhir_resource_id text, patient_id text, code text, code_system text, onset_date date, ingestion_batch_id text, json_content jsonb)`);
  await pool.query(`CREATE TABLE fhir_procedure_${SFX} (fhir_resource_id text, patient_id text, code text, performed_date date, ingestion_batch_id text, json_content jsonb)`);
  const json = (code, system = SCT) => JSON.stringify({ code: { coding: [{ system, code, display: 'recorded ' + code }] } });
  const LOCAL = 'http://hospital.example/local';
  for (const [rid, pid, code, system] of [['d1', 'p1', DM, SCT], ['d2', 'p2', SUB_DM, SCT], ['d3', 'p3', SUB_BOTH, SCT], ['d4', 'p4', SUB_DM, LOCAL]])
    await pool.query(`INSERT INTO fhir_diagnosis_${SFX} (fhir_resource_id, patient_id, code, code_system, json_content) VALUES ($1, $2, $3, $4, $5)`, [rid, pid, code, system, json(code, system)]);
  await pool.query(`INSERT INTO fhir_procedure_${SFX} (fhir_resource_id, patient_id, code, json_content) VALUES ('r1', 'p2', $1, $2)`, [SUB_PR, json(SUB_PR)]);

  const match = await resolveMatch(pool, SCOPE, [SFX]);
  const ids = ['p1', 'p2', 'p3', 'p4'];
  const ask = async (m, sql) => { const v = CS.buildScopedViews(SCOPE, [SFX], ids, { aliases: ['dx', 'pr'], text: true, match: m }); return (await pool.query(`${v.with} ${sql}`, v.params)).rows; };
  const count = async (m, view, code) => (await ask(m, `SELECT count(DISTINCT patient_id)::int AS n FROM ${view} WHERE code = '${code}'`))[0].n;
  assert.deepStrictEqual([await count(undefined, 'dx', DM), await count(undefined, 'dx', CKD), await count(undefined, 'pr', COLONOSCOPY)], [1, 0, 0]);
  assert.deepStrictEqual([await count(match, 'dx', DM), await count(match, 'dx', CKD), await count(match, 'pr', COLONOSCOPY)], [3, 1, 1]);
  assert.deepStrictEqual((await ask(match, 'SELECT count(*)::int AS rows, count(DISTINCT rid)::int AS records FROM dx'))[0], { rows: 5, records: 4 });
  const p2 = (await ask(match, "SELECT code, source_code, display FROM dx WHERE patient_id = 'p2'"))[0];
  assert.deepStrictEqual([p2.code, p2.source_code], [DM, SUB_DM]); assert.ok(!p2.display.startsWith('recorded'));
  assert.deepStrictEqual(match.exactOnly.dx, ['other']);

  // a searched code that sits under another searched code is counted under both, and keeps its own name
  const nested = await resolveMatch(pool, SCOPE, [SFX], { anchors: { dx: [SUB_DM] }, onlyAsked: false });
  assert.deepStrictEqual([await count(nested, 'dx', SUB_DM), await count(nested, 'dx', DM)], [2, 3]);   // p4's local code has the same digits and still matches as recorded
  assert.strictEqual((await ask(nested, `SELECT display FROM dx WHERE patient_id = 'p2' AND code = '${SUB_DM}'`))[0].display, 'recorded ' + SUB_DM);
});
