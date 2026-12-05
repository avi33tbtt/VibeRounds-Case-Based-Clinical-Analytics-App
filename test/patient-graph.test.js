'use strict';
// TASKS.md B1: per-patient graph data.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const S = require('../server');
const T = require('../terminology');
const G = require('../patient-graph');
const { shapeDetail } = require('../explorer');

const record = row => shapeDetail(row, { scope: 'batch:d', id: 'p1', batch: 'd', gender: 'female', age: 60 });
const SN = T.SYSTEMS.snomed, LN = T.SYSTEMS.loinc;
const sample = () => record({
  conditions: [{ code: '44054006', system: SN, display: 'DM2', date: '2020-05-01', status: 'active' }, { code: null, display: 'high blood pressure', date: null }],
  medications: [{ code: '861007', display: 'Metformin', date: '2020-05-01', status: 'active' }],
  labs: [{ code: '4548-4', system: LN, display: 'HbA1c', value: '8.1', unit: '%', date: '2020-05-01', interp: 'H' }, { code: '4548-4', system: LN, display: 'HbA1c', value: '6.4', unit: '%', date: '2021-01-02' }],
  procedures: [{ code: 'X1', display: 'Something local', date: '2021-01-03' }],
  encounters: [{ class: 'IMP', type: 'Admission', start: '2021-01-01', end: '2021-01-04' }],
});
const find = (g, id) => g.nodes.find(n => n.id === id);
const links = (g, basis) => g.edges.filter(e => e.basis === basis).map(e => `${e.a} ${e.type} ${e.b}`).sort();

test('one node per concept, with counts, dates and lab summary; every node hangs off the patient', () => {
  const g = G.build(sample(), T);
  assert.deepStrictEqual(g.nodes.map(n => n.id), ['patient', 'condition:diabetes', 'condition:hypertension', 'medication:metformin', 'lab:hba1c', 'procedure:code:X1', 'encounter:imp|admission']);
  const lab = find(g, 'lab:hba1c');
  assert.deepStrictEqual([lab.count, lab.first, lab.last, lab.abnormal, lab.latest.value], [2, '2020-05-01', '2021-01-02', 1, 6.4]);
  assert.strictEqual(find(g, 'encounter:imp|admission').last, '2021-01-04');
  assert.strictEqual(links(g, 'record').length, g.nodes.length - 1);
  assert.deepStrictEqual(g.undated, { condition: 1 });
});

test('terminology links only between concepts the patient has, direction and source kept', () => {
  const g = G.build(sample(), T);
  assert.deepStrictEqual(links(g, 'terminology'), ['condition:diabetes leads_to condition:hypertension', 'condition:diabetes monitored_by lab:hba1c', 'condition:diabetes treated_by medication:metformin']);
  assert.strictEqual(g.edges.find(e => e.type === 'treated_by').line, 1);
  assert.strictEqual(g.edges.find(e => e.type === 'leads_to').source, 'demo');
});

test('a code is matched only in its own system, and text only when there is no code', () => {
  const g = G.build(record({ conditions: [{ code: '44054006', system: 'urn:other', display: 'diabetes', date: null }, { code: 'ZZ', display: 'diabetes', date: null }] }), T);
  assert.ok(g.nodes.filter(n => n.kind === 'condition').every(n => n.key === null));
});

test('co-timing: same day across kinds, and records inside an encounter', () => {
  const g = G.build(sample(), T);
  assert.deepStrictEqual(links(g, 'co_timing'), [
    'condition:diabetes same_day lab:hba1c', 'condition:diabetes same_day medication:metformin',
    'encounter:imp|admission during lab:hba1c', 'encounter:imp|admission during procedure:code:X1', 'medication:metformin same_day lab:hba1c']);
  const e = g.edges.find(x => x.type === 'during' && x.b === 'lab:hba1c'); assert.deepStrictEqual([e.n, e.dates], [1, ['2021-01-02']]);
});

test('limits, determinism, empty record and bad input', () => {
  const g = G.build(sample(), T, { maxCoLinks: 2 });
  assert.strictEqual(links(g, 'co_timing').length, 2); assert.ok(g.truncated.coLinks); assert.ok(g.edges.filter(e => e.basis === 'co_timing').every(e => e.type === 'during'));
  assert.deepStrictEqual(G.build(sample(), T), G.build(sample(), T));
  assert.strictEqual(new Set(G.build(sample(), T).edges.map(e => e.id)).size, G.build(sample(), T).edges.length);
  const empty = G.build(record({}), T); assert.deepStrictEqual([empty.nodes.length, empty.edges.length], [1, 0]);
  assert.throws(() => G.build(null, T), /record is required/);
});

test('the server serves the module and the terminology data, and both work in a page-like context', async () => {
  const quiet = { log() {}, warn() {}, error() {} };
  const app = S.createApp({ pool: { query: async () => ({ rows: [] }) }, env: { AUTH_DISABLED: 'true' }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  try {
    const window = {}; const box = vm.createContext({ window });
    for (const f of ['patient-graph.js', 'terminology-data.js']) {
      const res = await fetch(`http://127.0.0.1:${srv.address().port}/${f}`);
      assert.strictEqual(res.status, 200, f); assert.match(res.headers.get('content-type'), /javascript/);
      vm.runInContext(await res.text(), box);
    }
    const g = window.PatientGraph.build(sample(), window.TerminologyData);
    assert.strictEqual(g.edges.filter(e => e.basis === 'terminology').length, 3);
  } finally { srv.close(); }
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /<script id="terminology-data" src="\/terminology-data\.js"><\/script>/); assert.match(html, /<script id="patient-graph" src="\/patient-graph\.js"><\/script>/);
});
