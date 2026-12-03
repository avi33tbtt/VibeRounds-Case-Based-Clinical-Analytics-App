'use strict';
// Checks for row E5a: case report assembly and JSON / HTML export (report.js).
const test = require('node:test');
const assert = require('node:assert');
const { assembleReport, toJson, toHtml, PROTOTYPE } = require('../report');
const { validateResult } = require('../case-analytics');

const SKIP = { id: 'steps-not-run', title: 'Steps that did not run', kind: 'table', cols: ['Step', 'Analytic', 'Required', 'Outcome', 'Reason'], rows: [[2, 'lab-trends', 'no', 'skipped', 'No dates in this case.']] };
const mk = (over = {}) => ({ provider: 'templates', runId: 'run-1', mode: 'v4', scope: { cases: ['batch:demo/p-one', 'batch:demo/p-two'], asOf: '2026-01-31' }, notes: ['Demo starter template.', '[problem-list] note'],
  evidence: [{ resource: 'Condition', id: 'c1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
  sections: [{ id: 'summary', title: 'Generic review', kind: 'text', text: 'Line one.\nLine two.' }, { id: 's1-snap', title: 'Snapshot: Overview', kind: 'table', cols: ['Case', 'Age'], rows: [['p-one', 60], ['p-two', 70]] },
    { id: 's2-trend', title: 'Labs: trend', kind: 'series', chart: 'line', series: [] }, SKIP], ...over });

test('the fixture is a valid Result (so the tests start from a real shape)', () => assert.deepStrictEqual(validateResult(mk()), { ok: true, errors: [] }));

test('assemble: header facts, summary, body sections in order, skipped steps pulled out', () => {
  const r = assembleReport(mk(), { template: { title: 'Generic case review', status: 'starter' } });
  assert.strictEqual(r.title, 'Generic case review'); assert.strictEqual(r.status, 'starter'); assert.strictEqual(r.mode, 'v4'); assert.strictEqual(r.asOf, '2026-01-31');
  assert.deepStrictEqual(r.cases, ['batch:demo/p-one', 'batch:demo/p-two']); assert.strictEqual(r.summary, 'Line one.\nLine two.');
  assert.deepStrictEqual(r.sections.map(s => s.id), ['s1-snap', 's2-trend']);
  assert.deepStrictEqual(r.skipped, [{ Step: 2, Analytic: 'lab-trends', Required: 'no', Outcome: 'skipped', Reason: 'No dates in this case.' }]);
  assert.deepStrictEqual(r.notes, mk().notes); assert.deepStrictEqual(r.evidence, [{ resource: 'Condition', id: 'c1' }]); assert.strictEqual(r.prototypeNote, PROTOTYPE);
});

test('without a template the title comes from the summary; no skipped table means none skipped', () => {
  const r = assembleReport(mk({ sections: mk().sections.slice(0, 3) }));
  assert.strictEqual(r.title, 'Generic review'); assert.strictEqual(r.status, null); assert.deepStrictEqual(r.skipped, []); assert.strictEqual(r.incomplete, false);
});

test('incomplete only when a REQUIRED step did not run', () => {
  assert.strictEqual(assembleReport(mk()).incomplete, false);
  const req = { ...SKIP, rows: [[1, 'problem-list', 'yes', 'failed', 'Boom.']] };
  const r = assembleReport(mk({ sections: [...mk().sections.slice(0, 3), req] }));
  assert.strictEqual(r.incomplete, true);
  assert.match(toHtml(r), /Incomplete: at least one required step did not run/);
  assert.doesNotMatch(toHtml(assembleReport(mk())), /Incomplete:/);
});

test('an invalid Result is refused, and the input is not changed', () => {
  assert.throws(() => assembleReport({}), /not valid/); assert.throws(() => assembleReport(mk({ mode: 'v9' })), /not valid/);
  const input = mk(), copy = JSON.stringify(input); assembleReport(input); assert.strictEqual(JSON.stringify(input), copy);
});

test('JSON export round-trips and keeps every section in full', () => {
  const r = assembleReport(mk()), back = JSON.parse(toJson(r));
  assert.deepStrictEqual(back, JSON.parse(JSON.stringify(r))); assert.strictEqual(back.sections[1].kind, 'series');
});

test('HTML export: escapes every value, no script or handler, self-contained', () => {
  const evil = '<script>alert(1)</script> "q" \'s\' &';
  const r = assembleReport(mk({ notes: [evil], sections: [{ id: 'summary', title: evil, kind: 'text', text: evil }, { id: 's1-x', title: evil, kind: 'table', cols: [evil], rows: [[evil]] }, SKIP] }), { template: { title: evil } });
  const h = toHtml(r);
  assert.ok(!h.includes('<script')); assert.ok(h.includes('&lt;script&gt;alert(1)&lt;/script&gt; &quot;q&quot; &#39;s&#39; &amp;'));
  assert.doesNotMatch(h, /\son\w+=|src=|href=|<link|@import|url\(/i);
});

test('HTML export: text and table drawn, other kinds named, skipped steps, notes, data-use line, prototype warning', () => {
  const h = toHtml(assembleReport(mk(), { template: { title: 'Generic case review' } }));
  assert.match(h, /<h1>Generic case review<\/h1>/); assert.match(h, /Mode V4; as of 2026-01-31; 2 case\(s\)/); assert.ok(h.includes(PROTOTYPE));
  assert.match(h, /<p>Line one\.<\/p><p>Line two\.<\/p>/); assert.match(h, /<th>Case<\/th><th>Age<\/th>/); assert.match(h, /<td>p-one<\/td><td>60<\/td>/);
  assert.match(h, /This series section is drawn in the Output tab and is in the JSON export; it is not drawn here\./);
  assert.match(h, /Step 2 \(lab-trends\), optional: skipped\. No dates in this case\./); assert.match(h, /<li>\[problem-list\] note<\/li>/);
  assert.match(h, /No data left this server to make this report\./); assert.match(h, /1 evidence reference\(s\)/); assert.match(h, /@media print/);
});

test('HTML export: a long table stops at 500 rows and says so; sent data is named in the data-use line', () => {
  const rows = Array.from({ length: 503 }, (_, i) => [i]);
  const h = toHtml(assembleReport(mk({ sections: [{ id: 'summary', title: 'T', kind: 'text', text: 'x' }, { id: 's1-big', title: 'Big', kind: 'table', cols: ['N'], rows }], egress: { sent: true, categories: ['codes'], bytes: 10, payloadHash: null } })));
  assert.strictEqual((h.match(/<td>/g) || []).length, 500); assert.match(h, /3 more row\(s\) are in the JSON export\./); assert.match(h, /Data was sent out \(codes; 10 bytes\)\./);
});

test('selftest passes', () => require('../report').selftest());
