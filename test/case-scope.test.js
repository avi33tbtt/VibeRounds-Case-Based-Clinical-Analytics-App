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
test('D1d2: text is opt-in, dx and rx get display, status and note (al is covered by D3c1, ob by D4a3, en by D5a4, pr by D5b3), and json_content shows up only inside the fixed expressions', () => {
  const C2 = require('../case-scope'), plain = C2.buildScopedViews('group:demo', ['demo', 'demo_2'], ['p1']), tx = C2.buildScopedViews('group:demo', ['demo', 'demo_2'], ['p1'], { text: true });
  assert.ok(!/json_content| AS (display|status|note)\b/.test(plain.with), 'default views are unchanged: no raw FHIR, no text columns');
  assert.strictEqual(C2.buildScopedViews('group:demo', ['demo', 'demo_2'], ['p1'], { text: false }).with, plain.with);
  assert.deepStrictEqual(Object.keys(C2.TEXT_COLS), ['dx', 'rx', 'al', 'ob', 'en', 'pr']);
  for (const a of ['dx', 'rx']) assert.deepStrictEqual(C2.TEXT_COLS[a].map(x => x[0]), ['display', 'status', 'note']);
  assert.strictEqual((tx.with.match(/ AS note\b/g) || []).length, 10, '5 views (dx, rx, ob, en, pr) x 2 batches');
  const left = Object.values(C2.TEXT_COLS).flat().reduce((t, [, e]) => t.split(e).join(''), tx.with);
  assert.ok(!left.includes('json_content'), 'json_content appears nowhere else');
  for (const a of C2.VIEW_ALIASES.filter(x => x !== 'dx' && x !== 'rx' && x !== 'al' && x !== 'ob' && x !== 'en' && x !== 'pr')) { const o = { aliases: [a] }; assert.strictEqual(C2.buildScopedViews('batch:demo', ['demo'], ['p1'], { ...o, text: true }).with, C2.buildScopedViews('batch:demo', ['demo'], ['p1'], o).with, a); }
  assert.ok(/left\(.*, 400\)/.test(C2.TEXT_COLS.dx[2][1]) && /<\[\^>\]\*>/.test(C2.TEXT_COLS.dx[2][1]) && /, 200\)/.test(C2.TEXT_COLS.rx[0][1]), 'tags stripped, text cut');
  assert.ok(/left\(.*, 50\)/.test(C2.TEXT_COLS.dx[1][1]) && /left\(.*, 50\)/.test(C2.TEXT_COLS.rx[1][1]), 'status is cut at 50 characters');
  assert.deepStrictEqual(tx.params, [['p1']]); assert.ok(!/p1/.test(tx.with));
  for (const bad of ['yes', 1, null, {}]) assert.throws(() => C2.buildScopedViews('batch:demo', ['demo'], ['p1'], { text: bad }), /text option/);
});

// ---- Row D3c1: allergy code, code system and recorded date ----
test('D3c1: al gains code, code_system and recorded_date only with text, no other view changes, json_content only inside the fixed expressions', () => {
  const C2 = require('../case-scope'), one = o => C2.buildScopedViews('batch:demo', ['demo'], ['p1'], o);
  assert.deepStrictEqual(C2.TEXT_COLS.al.map(x => x[0]), ['code', 'code_system', 'recorded_date']);
  const plain = one({ aliases: ['al'] }).with, tx = one({ aliases: ['al'], text: true }).with;
  assert.ok(!/json_content| AS (code|code_system|recorded_date)\b/.test(plain), 'without text the al view is unchanged');
  assert.strictEqual(one({ aliases: ['al'], text: false }).with, plain);
  for (const c of ['code', 'code_system', 'recorded_date']) assert.strictEqual((tx.match(new RegExp(` AS ${c}\\b`, 'g')) || []).length, 1, c);
  assert.ok(/substance, reaction, severity/.test(tx), 'existing columns stay');
  assert.ok(!Object.values(C2.TEXT_COLS).flat().reduce((t, [, e]) => t.split(e).join(''), tx).includes('json_content'));
  assert.ok(/left\(.*, 50\)/.test(C2.TEXT_COLS.al[0][1]) && /left\(.*, 255\)/.test(C2.TEXT_COLS.al[1][1]) && /left\(.*, 10\)/.test(C2.TEXT_COLS.al[2][1]), 'cuts');
  assert.ok(/'code'->'coding'->0->>'code'/.test(C2.TEXT_COLS.al[0][1]) && /->>'recordedDate'/.test(C2.TEXT_COLS.al[2][1]));
  assert.ok(!/AS (display|status|note)\b/.test(tx), 'no dx/rx columns on al');
  assert.strictEqual(one({ aliases: ['dx', 'al'], text: true }).params.length, 1);
});

// ---- Row D5a4: encounter display and note ----
test('D5a4: en gains display and note only with text, existing columns stay, json_content only inside the fixed expressions', () => {
  const C2 = require('../case-scope'), one = o => C2.buildScopedViews('batch:demo', ['demo'], ['p1'], o);
  assert.deepStrictEqual(C2.TEXT_COLS.en.map(x => x[0]), ['display', 'note']);
  const plain = one({ aliases: ['en'] }).with, tx = one({ aliases: ['en'], text: true }).with;
  assert.ok(!/json_content| AS (display|note)\b/.test(plain), 'without text the en view is unchanged');
  assert.strictEqual(one({ aliases: ['en'], text: false }).with, plain);
  for (const c of ['display', 'note']) assert.strictEqual((tx.match(new RegExp(` AS ${c}\\b`, 'g')) || []).length, 1, c);
  assert.ok(/encounter_type, start_date, end_date/.test(tx), 'existing columns stay'); assert.ok(!/ AS (status|abnormal_flag|code)\b/.test(tx));
  assert.ok(!Object.values(C2.TEXT_COLS).flat().reduce((t, [, e]) => t.split(e).join(''), tx).includes('json_content'));
  const [d, n] = C2.TEXT_COLS.en.map(x => x[1]);
  assert.ok(/left\(.*, 200\)/.test(d) && /'type'->0->'coding'->0->>'display'/.test(d) && /'type'->0->>'text'/.test(d), 'visit type text cut at 200');
  assert.ok(/left\(.*, 400\)/.test(n) && /<\[\^>\]\*>/.test(n), 'note: tags stripped, cut at 400');
  assert.strictEqual(one({ aliases: ['en', 'ob'], text: true }).params.length, 1);
});

// ---- Row D5b3: procedure display and note ----
test('D5b3: pr gains display and note only with text, existing columns stay, json_content only inside the fixed expressions', () => {
  const C2 = require('../case-scope'), one = o => C2.buildScopedViews('batch:demo', ['demo'], ['p1'], o);
  assert.deepStrictEqual(C2.TEXT_COLS.pr.map(x => x[0]), ['display', 'note']);
  const plain = one({ aliases: ['pr'] }).with, tx = one({ aliases: ['pr'], text: true }).with;
  assert.ok(!/json_content| AS (display|note)\b/.test(plain), 'without text the pr view is unchanged');
  assert.strictEqual(one({ aliases: ['pr'], text: false }).with, plain);
  for (const c of ['display', 'note']) assert.strictEqual((tx.match(new RegExp(` AS ${c}\\b`, 'g')) || []).length, 1, c);
  assert.ok(/code, performed_date/.test(tx), 'existing columns stay'); assert.ok(!/ AS (status|abnormal_flag|code)\b/.test(tx));
  assert.ok(!Object.values(C2.TEXT_COLS).flat().reduce((t, [, e]) => t.split(e).join(''), tx).includes('json_content'));
  const [d, n] = C2.TEXT_COLS.pr.map(x => x[1]);
  assert.ok(/left\(.*, 200\)/.test(d) && /'code'->'coding'->0->>'display'/.test(d) && /'code'->>'text'/.test(d), 'procedure name cut at 200');
  assert.ok(/left\(.*, 400\)/.test(n) && /<\[\^>\]\*>/.test(n), 'note: tags stripped, cut at 400');
  assert.strictEqual(one({ aliases: ['pr', 'ob'], text: true }).params.length, 1);
});

// ---- Row D4a3: observation display, note and source abnormal flag ----
test('D4a3: ob gains display, note and abnormal_flag only with text, existing columns stay, json_content only inside the fixed expressions, nothing is computed', () => {
  const C2 = require('../case-scope'), one = o => C2.buildScopedViews('batch:demo', ['demo'], ['p1'], o);
  assert.deepStrictEqual(C2.TEXT_COLS.ob.map(x => x[0]), ['display', 'note', 'abnormal_flag', 'ref_low', 'ref_high', 'ref_unit']);
  const plain = one({ aliases: ['ob'] }).with, tx = one({ aliases: ['ob'], text: true }).with;
  assert.ok(!/json_content| AS (display|note|abnormal_flag)\b/.test(plain), 'without text the ob view is unchanged');
  assert.strictEqual(one({ aliases: ['ob'], text: false }).with, plain);
  for (const c of ['display', 'note', 'abnormal_flag']) assert.strictEqual((tx.match(new RegExp(` AS ${c}\\b`, 'g')) || []).length, 1, c);
  assert.ok(/value, unit, effective_date/.test(tx), 'existing columns stay'); assert.ok(!/ AS status\b/.test(tx), 'no status column on ob');
  assert.ok(!Object.values(C2.TEXT_COLS).flat().reduce((t, [, e]) => t.split(e).join(''), tx).includes('json_content'));
  const [d, n, f] = C2.TEXT_COLS.ob.map(x => x[1]);
  assert.ok(/left\(.*, 200\)/.test(d) && /'code'->'coding'->0->>'display'/.test(d) && /'code'->>'text'/.test(d), 'name cut at 200');
  assert.ok(/left\(.*, 400\)/.test(n) && /<\[\^>\]\*>/.test(n), 'note: tags stripped, cut at 400');
  assert.ok(/left\(.*, 50\)/.test(f) && /'interpretation'->0->'coding'->0->>'code'/.test(f) && !/value|referenceRange|CASE/.test(f), 'flag is the stored first interpretation code, cut at 50, no range or value used');
  assert.strictEqual(one({ aliases: ['ob', 'al'], text: true }).params.length, 1);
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

test('D3c1: on a real database the allergy columns equal what the stored FHIR says, a bad date cannot break a query, and without text they are absent', { skip: DBU ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), C2 = require('../case-scope'), S2 = require('../server');
  const pool = new Pool({ connectionString: DBU }), quiet = { log() {}, warn() {}, error() {} };
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S2.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (p, body) => fetch(`http://127.0.0.1:${srv.address().port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId), ref = `Patient/${ids[0]}`;
    const odd = (id, extra) => ({ resourceType: 'AllergyIntolerance', id, patient: { reference: ref }, ...extra });
    pack.bundle.entry.push({ resource: odd('al-nodate', { code: { coding: [{ system: 'http://snomed.info/sct', code: '1'.repeat(70), display: 'X' }] } }) });
    pack.bundle.entry.push({ resource: odd('al-baddate', { code: { text: 'Free text only' }, recordedDate: 'sometime in 2020' }) });
    pack.bundle.entry.push({ resource: odd('al-ts', { code: { coding: [{ system: 'http://snomed.info/sct', code: '735029006', display: 'Shellfish' }] }, recordedDate: '2021-03-04T10:20:30Z' }) });
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const v = C2.buildScopedViews('batch:dbx', ['dbx'], ids, { aliases: ['al'], text: true });
    const al = (await pool.query(`${v.with} SELECT fhir_resource_id, substance, code, code_system, recorded_date FROM al`, v.params)).rows;
    const raw = (await pool.query('SELECT fhir_resource_id, json_content FROM fhir_allergy_dbx')).rows;
    assert.ok(al.length >= 4 && al.length === raw.length);
    for (const r of raw) {
      const a = al.find(x => x.fhir_resource_id === r.fhir_resource_id), j = r.json_content, c = j.code && j.code.coding && j.code.coding[0];
      assert.strictEqual(a.code, c && c.code !== undefined ? c.code.slice(0, 50) : null, r.fhir_resource_id);
      assert.strictEqual(a.code_system, c && c.system !== undefined ? c.system : null);
      assert.strictEqual(a.recorded_date, /^\d{4}-\d{2}-\d{2}/.test(j.recordedDate || '') ? j.recordedDate.slice(0, 10) : null);
    }
    assert.strictEqual(al.find(x => x.fhir_resource_id === 'al-ts').recorded_date, '2021-03-04');
    assert.strictEqual(al.find(x => x.fhir_resource_id === 'al-ts').substance, 'Shellfish', 'substance is display text, not a code');
    assert.strictEqual(al.find(x => x.fhir_resource_id === 'al-nodate').code.length, 50, 'code cut at 50');
    assert.strictEqual(al.find(x => x.fhir_resource_id === 'al-baddate').recorded_date, null, 'a bad date is null, not an error');
    assert.ok(al.some(x => x.code && x.recorded_date && x.fhir_resource_id !== 'al-ts'), 'demo allergies carry a code and a date');
    const plain = C2.buildScopedViews('batch:dbx', ['dbx'], ids, { aliases: ['al'] });
    await assert.rejects(pool.query(`${plain.with} SELECT code FROM al`, plain.params), /column .*code.* does not exist/);
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});

test('D4a3: on a real database the ob columns equal what the stored FHIR says, and without text they are absent', { skip: DBU ? false : 'TEST_DATABASE_URL not set (database checks skipped)' }, async () => {
  const { Pool } = require('pg'), C2 = require('../case-scope'), S2 = require('../server');
  const pool = new Pool({ connectionString: DBU }), quiet = { log() {}, warn() {}, error() {} };
  for (const x of (await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name LIKE 'fhir\\_%' OR table_name IN ('case_sets','case_templates','llm_consent'))")).rows) await pool.query(`DROP TABLE IF EXISTS "${x.table_name}" CASCADE`);
  const app = S2.createApp({ pool, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  const call = (p, body) => fetch(`http://127.0.0.1:${srv.address().port}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-import-password': 'pw' }, body: JSON.stringify(body) });
  try {
    assert.strictEqual((await call('/api/init-schema', {})).status, 200);
    const pack = buildDemoPack(), ids = pack.cases.map(c => c.patientId), ref = `Patient/${ids[0]}`;
    const odd = (id, extra) => ({ resourceType: 'Observation', id, status: 'final', subject: { reference: ref }, ...extra });
    pack.bundle.entry.push({ resource: odd('ob-flag', { code: { coding: [{ system: 'http://loinc.org', code: '4548-4', display: 'x'.repeat(250) }] }, valueQuantity: { value: 9.1, unit: '%' }, interpretation: [{ coding: [{ code: 'H' }] }], text: { div: '<div>Note <b>one</b>   two</div>' } }) });
    pack.bundle.entry.push({ resource: odd('ob-text', { code: { text: 'Free text test' } }) });
    assert.strictEqual((await call('/api/import-fhir', { attested: true, batchId: 'dbx', bundle: pack.bundle })).status, 200);
    const v = C2.buildScopedViews('batch:dbx', ['dbx'], ids, { aliases: ['ob'], text: true });
    const ob = (await pool.query(`${v.with} SELECT fhir_resource_id, display, note, abnormal_flag FROM ob`, v.params)).rows;
    const raw = (await pool.query('SELECT fhir_resource_id, json_content FROM fhir_observation_dbx')).rows;
    assert.ok(ob.length >= 2 && ob.length === raw.length);
    for (const r of raw) {
      const a = ob.find(x => x.fhir_resource_id === r.fhir_resource_id), j = r.json_content, c = j.code && j.code.coding && j.code.coding[0], i = j.interpretation && j.interpretation[0] && j.interpretation[0].coding && j.interpretation[0].coding[0];
      assert.strictEqual(a.abnormal_flag, i && i.code !== undefined ? i.code : null, r.fhir_resource_id);
      assert.strictEqual(a.display, (c && c.display !== undefined ? c.display : (j.code && j.code.text !== undefined ? j.code.text : null)) === null ? null : (c && c.display !== undefined ? c.display : j.code.text).slice(0, 200), r.fhir_resource_id);
      assert.ok(!/[<>]/.test(a.note || '') && (a.note || '').length <= 400);
    }
    assert.strictEqual(ob.find(x => x.fhir_resource_id === 'ob-flag').abnormal_flag, 'H'); assert.strictEqual(ob.find(x => x.fhir_resource_id === 'ob-flag').display.length, 200, 'name cut at 200');
    assert.match(ob.find(x => x.fhir_resource_id === 'ob-flag').note, /^\s*Note one two\s*$/, 'tags became spaces, runs of spaces one');
    assert.strictEqual(ob.find(x => x.fhir_resource_id === 'ob-text').display, 'Free text test'); assert.strictEqual(ob.find(x => x.fhir_resource_id === 'ob-text').abnormal_flag, null);
    const plain = C2.buildScopedViews('batch:dbx', ['dbx'], ids, { aliases: ['ob'] });
    await assert.rejects(pool.query(`${plain.with} SELECT abnormal_flag FROM ob`, plain.params), /column .*abnormal_flag.* does not exist/);
  } finally { await new Promise(r => srv.close(r)); await pool.end(); }
});

test('ranges option adds only ref_low, ref_high, ref_unit and abnormal_flag of ob, no free text; bad values are refused', () => {
  const M = require('../case-scope'), r = M.buildScopedViews('batch:demo', ['demo'], ['p1'], { ranges: true }).with;
  for (const c of ['ref_low', 'ref_high', 'ref_unit', 'abnormal_flag']) assert.strictEqual((r.match(new RegExp(` AS ${c}\\b`, 'g')) || []).length, 1, c);
  assert.ok(!/ AS (display|note)\b/.test(r), 'no free text');
  assert.strictEqual(M.buildScopedViews('batch:demo', ['demo'], ['p1'], { ranges: false }).with, M.buildScopedViews('batch:demo', ['demo'], ['p1']).with);
  for (const bad of ['yes', 1, null]) assert.throws(() => M.buildScopedViews('batch:demo', ['demo'], ['p1'], { ranges: bad }), /ranges option/);
});
