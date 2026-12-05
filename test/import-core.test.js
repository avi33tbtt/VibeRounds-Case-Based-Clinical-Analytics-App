'use strict';
// IMPROVE_PLAN T02 to T05: the import parsers. No browser, no database.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../import-core');
const { mapResource } = require('../server');

// A File stand-in that streams the bytes in very small pieces.
function file(name, text, step = 3) {
  const bytes = new TextEncoder().encode(text);
  return { name, size: bytes.length, stream: () => new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += step) c.enqueue(bytes.slice(i, i + step)); c.close(); } }) };
}
async function csv(name, text) { const out = []; const stats = await C.streamCsvResources(file(name, text), r => out.push(...r)); return { out, stats }; }
const mapped = r => mapResource(r, r.id, '{}', 'B')[1];

test('the server serves import-core.js and the page loads it', async () => {
  const boom = { query() { throw new Error('no db'); }, connect() { throw new Error('no db'); } };
  const app = require('../server').createApp({ pool: boom, env: { AUTH_DISABLED: 'true' }, logger: { log() {}, warn() {}, error() {} }, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/import-core.js`);
    assert.strictEqual(res.status, 200);
    assert.match(await res.text(), /ImportCore/);
  } finally { await new Promise(r => srv.close(r)); }
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8'), /<script id="import-core" src="\/import-core\.js"><\/script>/);
});

test('detectKind: JSON, NDJSON and every CSV table, plural and singular', () => {
  assert.strictEqual(C.detectKind('a.JSON').kind, 'json');
  assert.strictEqual(C.detectKind('dir/a.jsonl').kind, 'ndjson');
  for (const [n, t] of [['allergies.csv', 'allergies'], ['allergy.csv', 'allergies'], ['synthea_patients.csv', 'patients'], ['immunizations.csv', 'immunizations'], ['claims.csv', null], ['constructor.csv', null]]) assert.strictEqual(C.detectKind(n).csvType, t, n);
  for (const n of ['a.txt', '.hidden.json', '']) assert.strictEqual(C.detectKind(n).kind, null, n);
});

test('parseJsonText, toEntries and summarize', () => {
  const P = { resourceType: 'Patient', id: 'a' }, O = { resourceType: 'Observation', subject: { reference: 'urn:uuid:a' } };
  assert.strictEqual(C.parseJsonText(JSON.stringify([P, O]), 'x.json').count, 2);
  assert.throws(() => C.parseJsonText(' ', 'x.json'), /empty/);
  assert.throws(() => C.parseJsonText(JSON.stringify(P) + '\n{bad', 'x.ndjson'), /Line 2 is not valid JSON/);
  const e = C.toEntries({ resourceType: 'Bundle', entry: [{ resource: P }, {}, { resource: O }, { resource: { id: 'x' } }] });
  assert.strictEqual(e.length, 2);
  assert.strictEqual(C.toEntries(P).length, 1);
  const s = C.summarize(C.toEntries([{ resourceType: 'Condition', subject: { reference: 'Patient/b' } }]), C.summarize(e));
  assert.strictEqual(s.total, 3);
  assert.deepStrictEqual([...s.patients].sort(), ['a', 'b']);
  assert.strictEqual(s.types.Patient, 1);
});

test('streamLines: split characters, BOM, CRLF, blank and bad lines, batches, cancel', async () => {
  const text = '﻿{"resourceType":"Patient","id":"é€"}\r\n\r\nnope\n{"a":1}\n{"resourceType":"Patient","id":"b"}';
  const batches = [];
  const s = await C.streamLines(file('x.ndjson', text, 1), r => batches.push(r), 1);
  assert.deepStrictEqual(batches.map(b => b[0].id), ['é€', 'b']);
  assert.deepStrictEqual([s.count, s.bad], [2, 2]);
  assert.deepStrictEqual(s.badLines.map(x => x.line), [3, 4]);
  await assert.rejects(() => C.streamLines(file('x.ndjson', text), () => {}, 10, null, { aborted: true }), { name: 'AbortError' });
});

test('CSV: quoted commas, quotes and newlines in any chunking', () => {
  const text = 'a,b\r\n"1,2","say ""hi""\nagain"\n"",x';
  for (const step of [1, 2, 5, 100]) {
    const p = C.csvParser(), rows = [];
    for (let i = 0; i < text.length; i += step) rows.push(...p.push(text.slice(i, i + step)));
    rows.push(...p.end());
    assert.deepStrictEqual(rows, [['a', 'b'], ['1,2', 'say "hi"\nagain'], ['', 'x']], 'step ' + step);
  }
  const p = C.csvParser(); p.push('"open'); assert.throws(() => p.end(), /quoted value/);
});

test('CSV patients, conditions, observations, medications map to the server columns', async () => {
  const p = (await csv('patients.csv', 'Id,BIRTHDATE,GENDER,FIRST,LAST\np1,1970-01-02,F,A,B\n')).out[0];
  assert.deepStrictEqual(mapped(p).slice(2, 5), ['p1', 'female', '1970-01-02']);
  const c = (await csv('conditions.csv', 'START,STOP,PATIENT,CODE,DESCRIPTION\n2020-01-01,,p1,44054006,Diabetes\n')).out[0];
  assert.deepStrictEqual(mapped(c).slice(2, 6), ['p1', '44054006', 'http://snomed.info/sct', '2020-01-01']);
  const o = await csv('observations.csv', 'DATE,PATIENT,CODE,VALUE,UNITS,TYPE\n2020-01-01,p1,4548-4,7.1,%,numeric\n2020-01-01,p1,72166-2,Never smoker,,text\n,,x,1,,\n');
  assert.deepStrictEqual(mapped(o.out[0]).slice(5, 7), [7.1, '%']);
  assert.strictEqual(o.out[1].valueString, 'Never smoker');
  assert.strictEqual(mapped(o.out[1])[5], null);
  assert.deepStrictEqual([o.stats.count, o.stats.bad], [2, 1]);
  const m = (await csv('medications.csv', 'START,STOP,PATIENT,CODE,DESCRIPTION\n2020-01-01,2020-02-01,p1,860975,Metformin\n')).out[0];
  assert.deepStrictEqual(mapped(m).slice(2, 5), ['p1', '860975', '2020-01-01']);
});

test('CSV ids repeat for the same row and ignore column order', async () => {
  const a = (await csv('conditions.csv', 'PATIENT,CODE\np1,1\np1,2\n')).out, b = (await csv('conditions.csv', 'CODE,PATIENT\n1,p1\n')).out;
  assert.strictEqual(a[0].id, b[0].id);
  assert.notStrictEqual(a[0].id, a[1].id);
});

test('CSV encounters, procedures, allergies, immunizations, organizations', async () => {
  const e = (await csv('encounters.csv', 'Id,START,STOP,PATIENT,ENCOUNTERCLASS\ne1,2020-01-01,2020-01-03,p1,inpatient\n')).out[0];
  assert.deepStrictEqual(mapped(e).slice(2, 6), ['p1', 'IMP', '2020-01-01', '2020-01-03']);
  const pr = (await csv('procedures.csv', 'DATE,PATIENT,CODE\n2020-01-01,p1,80146002\n')).out[0];
  assert.deepStrictEqual(mapped(pr).slice(2, 5), ['p1', '80146002', '2020-01-01']);
  const al = (await csv('allergies.csv', 'START,PATIENT,CODE,DESCRIPTION,DESCRIPTION1,SEVERITY1\n2020-01-01,p1,7980,Penicillin,Rash,MILD\n')).out[0];
  assert.deepStrictEqual(mapped(al).slice(2, 6), ['p1', 'Penicillin', 'Rash', 'mild']);
  const im = (await csv('immunizations.csv', 'DATE,PATIENT,CODE\n2020-01-01,p1,140\n')).out[0];
  assert.deepStrictEqual(mapped(im).slice(2, 5), ['p1', '140', '2020-01-01']);
  const org = (await csv('organizations.csv', 'Id,NAME,CITY\no1,Clinic,Town\n')).out[0];
  assert.deepStrictEqual(mapped(org).slice(0, 3), ['o1', 'Clinic', 'Town']);
});

test('unknown CSV names are reported, and missing columns are an error', async () => {
  const u = await csv('claims.csv', 'a\n1\n');
  assert.strictEqual(u.stats.imported, false);
  assert.match(u.stats.reason, /not imported/);
  await assert.rejects(() => csv('conditions.csv', 'FOO\n1\n'), /Missing column\(s\): PATIENT, CODE/);
});

const entries = (n, type = 'Observation') => Array.from({ length: n }, (_, i) => ({ resource: { resourceType: type, id: type + i } }));
const fail = (message, status) => Object.assign(new Error(message), { status });

test('sendInChunks: splits by count and size, patients first, sums counts', async () => {
  const sent = [];
  const post = async c => { sent.push(c); return { imported: { observations: c.length }, batchSuffix: 'b' }; };
  const r = await C.sendInChunks([{ name: 'a', entries: [...entries(4), ...entries(1, 'Patient')] }], { post, size: 2 });
  assert.deepStrictEqual(sent.map(c => c.length), [2, 2, 1]);
  assert.strictEqual(sent[0][0].resource.resourceType, 'Patient');
  assert.deepStrictEqual([r.sent, r.imported.observations, r.batchSuffix], [5, 5, 'b']);
  sent.length = 0;
  await C.sendInChunks([{ name: 'a', entries: entries(3) }], { post, maxBytes: 10 });
  assert.deepStrictEqual(sent.map(c => c.length), [1, 1, 1]);
});

test('sendInChunks: network retry once, failed chunks collected, fatal errors stop, cancel', async () => {
  let n = 0;
  let r = await C.sendInChunks([{ name: 'a', entries: entries(1) }], { post: async () => { if (!n++) throw new Error('fetch failed'); return {}; } });
  assert.deepStrictEqual([n, r.sent, r.failed.length], [2, 1, 0]);
  n = 0;
  r = await C.sendInChunks([{ name: 'a', entries: entries(2) }], { size: 1, post: async () => { if (!n++) throw fail('boom', 500); return {}; } });
  assert.deepStrictEqual([r.sent, r.failed[0].offset, r.failed[0].message], [1, 0, 'boom']);
  for (const status of [401, 403, 429]) {
    n = 0;
    r = await C.sendInChunks([{ name: 'a', entries: entries(2) }, { name: 'b', entries: entries(1) }], { size: 1, post: async () => { n++; throw fail('no', status); } });
    assert.deepStrictEqual([n, r.stopped], [1, 'no']);
  }
  const signal = { aborted: false };
  r = await C.sendInChunks([{ name: 'a', entries: entries(3) }], { size: 1, signal, post: async () => { signal.aborted = true; return {}; } });
  assert.deepStrictEqual([r.sent, r.cancelled], [1, true]);
});
