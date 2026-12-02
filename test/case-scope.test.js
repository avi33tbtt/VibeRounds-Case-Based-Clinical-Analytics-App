'use strict';
// Checks for row C1a: case-scope.js (pure). Besides its own selftest, it must agree with the server's batch helpers and the
// case_sets table rules, and accept the ids the demo pack and generator really produce.
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const C = require('../case-scope');
const S = require('../server');
const { buildDemoPack } = require('../demo-pack');
const { generateBundle } = require('../synthetic');

test('selftest passes when run as a program', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'case-scope.js'), '--selftest'], { encoding: 'utf8' });
  assert.match(out, /all checks passed/);
});

test('every scope key it makes is accepted by the case_sets table rule, and its suffix rules match the server', () => {
  const m = /batch_scope\s+VARCHAR\(255\)\s+NOT NULL\s+CHECK\s*\(batch_scope ~ '([^']+)'\)/.exec(S.SCHEMA_SQL);
  assert.ok(m, 'found the CHECK rule in the schema');
  const re = new RegExp(m[1]);
  for (const v of ['Demo Pack-1', 'group:Demo', 'batch:x_2', 'a', 'Z9']) { const k = C.toScopeKey(v); assert.ok(re.test(k), k); }
  assert.strictEqual(C.MAX_CASES, 20);
  assert.ok(/BETWEEN 1 AND 20/.test(S.SCHEMA_SQL), 'schema and module agree on the basket size');
  const all = ['demo', 'demo_2', 'demo_10', 'demo_pack', 'x', 'x_1'];
  for (const base of ['demo', 'x', 'nope', 'demo_pack']) assert.deepStrictEqual(C.scopeSuffixes('group:' + base, all), S.groupMembers(base, all), base);
  for (const v of ['Demo Pack-1', "a'; DROP", 'x'.repeat(31)]) {
    const sfx = S.sanitizeBatchId(v), k = C.toScopeKey(v);
    assert.strictEqual(k !== null, S.validSuffix(sfx), v);
    if (k) assert.strictEqual(k, 'batch:' + sfx);
  }
});

test('ids from the demo pack and the generator are valid patient ids and make valid baskets', () => {
  const ids = buildDemoPack().cases.map(c => c.patientId);
  assert.strictEqual(ids.length, 6);
  const b = C.basketFromSet('batch:demo_pack', ids);
  assert.ok(b.ok, b.errors.join()); assert.deepStrictEqual(b.patientIds, ids);
  const gen = generateBundle({ count: 25, seed: 'a b!', profile: 'sparse' }).bundle.entry.filter(e => e.resource.resourceType === 'Patient').map(e => e.resource.id);
  assert.ok(gen.every(C.validPatientId), gen.find(x => !C.validPatientId(x)));
  assert.ok(!C.basketFromSet('batch:x', gen).ok, '25 cases is over the limit');
  assert.ok(C.basketFromSet('batch:x', gen.slice(0, 20)).ok);
});

test('fuzz: whatever goes in, a valid case key round-trips and carries no separator, quote, space or control character', () => {
  const alphabet = ["'", '"', ';', '-', '.', '/', '\\', ' ', '\n', '\u0000', '%', 'a', 'Z', '0', ':', '_', '(', ')', '\u00e9', '\ud83d\ude00'];
  let seed = 12345; const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  let accepted = 0;
  for (let i = 0; i < 4000; i++) {
    const len = 1 + rnd(12); let id = ''; for (let j = 0; j < len; j++) id += alphabet[rnd(alphabet.length)];
    const scope = ['batch:demo', 'group:demo', 'batch:', 'x'][rnd(4)], key = scope + '/' + id, c = C.parseCaseKey(key);
    if (c) { accepted++; assert.strictEqual(C.caseKey(c.scope, c.patientId), key); assert.match(c.patientId, /^[A-Za-z0-9.-]+$/); assert.ok(/^(batch|group):demo$/.test(c.scope)); }
    else assert.ok(!C.validPatientId(id) || !C.parseScope(scope));
  }
  assert.ok(accepted > 0, 'the fuzz did accept some keys');
});

test('orphans: ids that vanished from the scope are listed, in basket order', () => {
  const b = C.basketFromSet('batch:demo', ['p3', 'p1', 'p2']);
  assert.deepStrictEqual(C.findOrphans(b, ['p1']), { present: ['p1'], orphans: ['p3', 'p2'] });
});

// ---- Row C1b: scoped views ----
test('C1b: every view column and table really exists in the per-batch schema the server creates', () => {
  const C2 = require('../case-scope'), S2 = require('../server');
  const ddl = Array.isArray(S2.batchDdl('demo')) ? S2.batchDdl('demo').join('\n') : String(S2.batchDdl('demo'));
  const want = { p: 'fhir_patient', dx: 'fhir_diagnosis', ob: 'fhir_observation', rx: 'fhir_medication', pr: 'fhir_procedure', en: 'fhir_encounter', al: 'fhir_allergy', im: 'fhir_immunization', ref: 'fhir_organization' };
  assert.deepStrictEqual([...C2.VIEW_ALIASES].sort(), Object.keys(want).sort());
  for (const a of C2.VIEW_ALIASES) {
    const v = C2.buildScopedViews('batch:demo', ['demo'], ['p1'], { aliases: [a] });
    assert.ok(v.with.includes(`"${want[a]}_demo"`), a);
    const cols = /SELECT (.+?) FROM/.exec(v.with)[1].split(', ');
    const m = new RegExp(`CREATE TABLE IF NOT EXISTS "?${want[a]}_demo"? \\(([\\s\\S]*?)\\);`).exec(ddl);
    assert.ok(m, 'table in schema: ' + want[a]);
    for (const c of cols) assert.ok(new RegExp(`\\b${c}\\b`).test(m[1]), `${want[a]}.${c}`);
    assert.ok(!cols.includes('json_content'), 'no raw FHIR in views');
  }
});

test('C1b: ids are one bound parameter, hostile input never reaches the SQL text', () => {
  const C2 = require('../case-scope');
  const v = C2.buildScopedViews('group:demo', ['demo', 'demo_2'], ['syndemodefault23-p1', 'a.b-c']);
  assert.deepStrictEqual(v.params, [['syndemodefault23-p1', 'a.b-c']]);
  assert.ok(!v.with.includes('syndemodefault23') && !v.with.includes('a.b-c'));
  v.params[0].push('zz'); assert.deepStrictEqual(C2.buildScopedViews('group:demo', ['demo'], ['p1']).params, [['p1']], 'params are a copy');
  for (const bad of ["p1' OR '1'='1", 'p1;--', 'p1)', '$1', '']) assert.throws(() => C2.buildScopedViews('batch:demo', ['demo'], [bad]), /patient id/i, bad);
  assert.throws(() => C2.buildScopedViews('batch:demo', ['demo"; DROP TABLE y;--'], ['p1']), /no batches/);
  const ok = C2.buildScopedViews('batch:demo', ['demo', 'demo"; DROP TABLE y;--'], ['p1']);
  assert.ok(!ok.with.includes('DROP'), 'a bad suffix in the list is ignored, never pasted');
});

test('C1b: a batch suffix that matches a group but breaks the suffix rule (too long) is refused, not pasted into SQL', () => {
  const C2 = require('../case-scope');
  assert.throws(() => C2.buildScopedViews('group:demo', ['demo', 'demo_' + '1'.repeat(40)], ['p1']), /Invalid batch suffix/);
});

// ---- Row D1d2: derived text columns in the scoped views ----
test('D1d2: text is opt-in, only dx and rx get display, status and note, and json_content shows up only inside the fixed expressions', () => {
  const C2 = require('../case-scope'), plain = C2.buildScopedViews('group:demo', ['demo', 'demo_2'], ['p1']), tx = C2.buildScopedViews('group:demo', ['demo', 'demo_2'], ['p1'], { text: true });
  assert.ok(!/json_content| AS (display|status|note)\b/.test(plain.with), 'default views are unchanged: no raw FHIR, no text columns');
  assert.strictEqual(C2.buildScopedViews('group:demo', ['demo', 'demo_2'], ['p1'], { text: false }).with, plain.with);
  assert.deepStrictEqual(Object.keys(C2.TEXT_COLS), ['dx', 'rx']);
  for (const a of ['dx', 'rx']) assert.deepStrictEqual(C2.TEXT_COLS[a].map(x => x[0]), ['display', 'status', 'note']);
  assert.strictEqual((tx.with.match(/ AS note\b/g) || []).length, 4, '2 views x 2 batches');
  const left = Object.values(C2.TEXT_COLS).flat().reduce((t, [, e]) => t.split(e).join(''), tx.with);
  assert.ok(!left.includes('json_content'), 'json_content appears nowhere else');
  for (const a of C2.VIEW_ALIASES.filter(x => x !== 'dx' && x !== 'rx')) { const o = { aliases: [a] }; assert.strictEqual(C2.buildScopedViews('batch:demo', ['demo'], ['p1'], { ...o, text: true }).with, C2.buildScopedViews('batch:demo', ['demo'], ['p1'], o).with, a); }
  assert.ok(/left\(.*, 400\)/.test(C2.TEXT_COLS.dx[2][1]) && /<\[\^>\]\*>/.test(C2.TEXT_COLS.dx[2][1]) && /, 200\)/.test(C2.TEXT_COLS.rx[0][1]), 'tags stripped, text cut');
  assert.ok(/left\(.*, 50\)/.test(C2.TEXT_COLS.dx[1][1]) && /left\(.*, 50\)/.test(C2.TEXT_COLS.rx[1][1]), 'status is cut at 50 characters');
  assert.deepStrictEqual(tx.params, [['p1']]); assert.ok(!/p1/.test(tx.with));
  for (const bad of ['yes', 1, null, {}]) assert.throws(() => C2.buildScopedViews('batch:demo', ['demo'], ['p1'], { text: bad }), /text option/);
});

const DBU = process.env.TEST_DATABASE_URL;
test('D1d2: on a real database the derived columns equal what the stored FHIR says, with no markup and the cuts applied', { skip: DBU ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), C2 = require('../case-scope'), S2 = require('../server');
  const pool = new Pool({ connectionString: DBU }), quiet = { log() {}, warn() {}, error() {} };
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S2.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (p, body) => fetch(`http://127.0.0.1:${srv.address().port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId), long = 'x'.repeat(600);
    const extra = { resourceType: 'Condition', id: 'long-c', clinicalStatus: { coding: [{ code: 'resolved' }] }, code: { coding: [{ system: 'http://snomed.info/sct', code: '44054006' }], text: 'Z' + long }, subject: { reference: `Patient/${ids[0]}` }, onsetDateTime: '2020-01-01T00:00:00Z', text: { status: 'generated', div: `<div xmlns="x"><p>Note <b>one</b></p><p>${long}</p></div>` } };
    pack.bundle.entry.push({ resource: extra });
    pack.bundle.entry.push({ resource: { ...extra, id: 'long-s', clinicalStatus: { coding: [{ code: 's'.repeat(90) }] }, text: undefined } });
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const v = C2.buildScopedViews('batch:dbx', ['dbx'], ids, { aliases: ['dx', 'rx'], text: true });
    const dx = (await pool.query(`${v.with} SELECT fhir_resource_id, display, status, note FROM dx`, v.params)).rows;
    const rx = (await pool.query(`${v.with} SELECT fhir_resource_id, display, status, note FROM rx`, v.params)).rows;
    assert.ok(dx.length > 20 && rx.length > 100);
    for (const r of [...dx, ...rx]) { assert.ok(!/[<>]/.test(r.note || ''), 'no markup'); assert.ok((r.note || '').length <= 400 && (r.display || '').length <= 200 && (r.status || '').length <= 50); }
    const raw = (await pool.query('SELECT fhir_resource_id, json_content FROM fhir_diagnosis_dbx')).rows, rawRx = (await pool.query('SELECT fhir_resource_id, json_content FROM fhir_medication_dbx')).rows;
    const first = (cc, k) => (cc && cc.coding && cc.coding[0] && cc.coding[0][k]) ?? null;   // the stored FHIR read the plain way
    for (const r of raw) { const d = dx.find(x => x.fhir_resource_id === r.fhir_resource_id), j = r.json_content; const st = first(j.clinicalStatus, 'code'); assert.strictEqual(d.status, st === null ? null : st.slice(0, 50)); assert.strictEqual(d.display, (first(j.code, 'display') ?? (j.code && j.code.text) ?? null) && (first(j.code, 'display') ?? j.code.text).slice(0, 200)); }
    for (const r of rawRx) { const d = rx.find(x => x.fhir_resource_id === r.fhir_resource_id), j = r.json_content, mc = j.medicationCodeableConcept; assert.strictEqual(d.status, j.status ?? null); assert.strictEqual(d.display, first(mc, 'display') ?? (mc && mc.text) ?? null); }
    assert.ok(dx.some(r => r.status === 'active') && rx.some(r => r.display));
    const big = dx.find(r => r.status === 'resolved' && /^\s*Note one /.test(r.note || '')); assert.ok(big, 'the long test condition is there');
    assert.strictEqual(big.note.length, 400); assert.strictEqual(big.display.length, 200); assert.ok(/^\s*Note one x{20}/.test(big.note), 'tags became spaces, runs of spaces collapsed: ' + big.note.slice(0, 30));
    assert.ok(dx.some(r => r.status === 's'.repeat(50)), 'a status is cut at 50 characters');
    const plain = C2.buildScopedViews('batch:dbx', ['dbx'], ids, { aliases: ['dx'] });
    await assert.rejects(pool.query(`${plain.with} SELECT note FROM dx`, plain.params), /column .*note.* does not exist/, 'without the option the columns are not there');
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});
