'use strict';
// S34.22a: llm-query-browser.js keeps the SQL guard of query-guard.js and plans with one repair round. No browser, no database, no model.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../llm-query-browser'), S = require('../query-guard'), guard = require('../security').sqlGuard, P = require('../llm-payload-browser');

const GOOD = JSON.stringify({ title: 'Count', explanation: 'Counts matches.', sql: "SELECT count(*)::int AS n FROM dx WHERE display ILIKE '%zebrafish%'" });
const BAD = JSON.stringify({ title: 'Codes', explanation: 'x', sql: 'SELECT code FROM dx' });
const SQLS = ["SELECT count(*)::int AS n FROM dx WHERE display ILIKE '%zebrafish%'", 'SELECT code FROM dx', 'SELECT 1; DROP TABLE x', 'SELECT * FROM dx', 'SELECT patient_id FROM p', 'WITH a AS (SELECT 1 AS n) SELECT n FROM a',
  "SELECT display FROM dx WHERE onset_date > '2020-01-01'", 'SELECT value FROM ob WHERE code = \'4548-4\'', 'SELECT 1 FROM users', 'SELECT 1 -- hi', 'SELECT 1 /* x */', 'SELECT "x" FROM dx', 'SELECT pg_sleep(1)', 'SELECT 1 FROM dx, ob',
  "SELECT 1 FROM dx WHERE note ILIKE E'x'", 'SELECT $a$x$a$', 'SELECT count(*) FROM dx', "SELECT display FROM dx WHERE display ILIKE '%12345678%'", 'SELECT 1 FROM information_schema.tables', 'x'.repeat(8001), '', "SELECT 'it''s' FROM dx", "SELECT 'open FROM dx"];

test('checkQuery gives the same answer as the server guard (query-guard.js) for every mode and a corpus of queries (the copied guard has not drifted)', () => {
  for (const m of ['v1', 'v2', 'v4']) for (const sql of SQLS) assert.deepStrictEqual(B.checkQuery(sql, m), S.checkQuery(sql, m), m + ' ' + sql.slice(0, 60));
  assert.strictEqual(B.MAX_SQL, S.MAX_SQL); assert.deepStrictEqual(B.QUERY_ALIASES, S.QUERY_ALIASES); assert.deepStrictEqual(B.COLUMNS, S.COLUMNS);
  const src = fs.readFileSync(path.join(__dirname, '..', 'llm-query-browser.js'), 'utf8'); assert.ok(!/require\('\.\/(?!llm-payload-browser)/.test(src.split('\n').filter(l => !l.startsWith('//')).join('\n')));   // no server file is pulled in
});

test('the dictionary lines in the prompt are the terminology.js entries', () => {
  const T = require('../terminology'), f = (o, n) => Object.values(o).slice(0, n).map(v => `${v.display || v.label}=${v.code}`).join('; ');
  const p = B.buildMessages('How many?', 'v2')[0].content;
  for (const line of [`Conditions (SNOMED): ${f(T.CONDITIONS, 40)}`, `Medications (RxNorm): ${f(T.MEDICATIONS, 40)}`, `Labs / vitals (LOINC): ${f(T.LABS, 40)}`, `Procedures (SNOMED): ${f(T.PROCEDURES, 30)}`]) assert.ok(p.includes(line), line.slice(0, 30));
});

test('plan: a good first reply needs one call; a refused one gets exactly one repair round, with the guard wording', async () => {
  const sent = []; const chat = replies => async (m, o) => { sent.push([m, o]); return { text: replies.shift(), model: 'stub/model' }; };
  const a = await B.plan({ question: 'How many zebrafish?', mode: 'v1', chat: chat([GOOD]) });
  assert.deepStrictEqual({ ...a }, { ok: true, title: 'Count', explanation: 'Counts matches.', sql: S.checkQuery(JSON.parse(GOOD).sql, 'v1').sql, mode: 'v1', repaired: false, model: 'stub/model' }); assert.strictEqual(sent.length, 1); assert.strictEqual(sent[0][1].maxTokens, 800);
  sent.length = 0;
  const b = await B.plan({ question: 'How many zebrafish?', mode: 'v1', chat: chat([BAD, GOOD]) });
  assert.strictEqual(b.repaired, true); assert.strictEqual(sent.length, 2);
  assert.deepStrictEqual(sent[1][0], B.buildMessages('How many zebrafish?', 'v1', { repair: { reply: BAD, error: S.checkQuery('SELECT code FROM dx', 'v1').error } }));
  sent.length = 0;
  await assert.rejects(() => B.plan({ question: 'How many zebrafish?', mode: 'v1', chat: chat([BAD, BAD]) }), e => e.code === 'LLM_QUERY_REFUSED' && e.status === 422 && e.name === 'LlmError'); assert.strictEqual(sent.length, 2);
  await assert.rejects(() => B.plan({ question: 'How many zebrafish?', mode: 'v1', chat: chat(['not json']) }), e => e.code === 'LLM_BAD_REPLY');
  await assert.rejects(() => B.plan({ question: '', mode: 'v1', chat: chat([GOOD]) }), e => e.status === 400);
  assert.ok(P.LlmError);
});

test('page wiring: the script loads before use, the server serves it, plan and check routes are gone', () => {
  const root = path.join(__dirname, '..'), idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8'), srv = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.ok(idx.includes('<script id="llm-query-browser" src="/llm-query-browser.js"></script>')); assert.ok(idx.indexOf('id="llm-query-browser"') > idx.indexOf('id="llm-payload-browser"'));
  assert.ok(srv.includes("'llm-query-browser.js'")); assert.doesNotMatch(idx, /\/api\/llm\/query\/(plan|check)/); assert.ok(!fs.existsSync(path.join(root, 'llm-routes.js')));
  assert.ok(guard.checkCriteria('1=1').ok);
});
