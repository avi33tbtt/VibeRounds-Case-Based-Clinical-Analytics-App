'use strict';
// Row J1c: case data -> CCIS context envelope. Exact code match only; unmapped and left-out records are counted, never filled in.
const test = require('node:test');
const assert = require('node:assert');
const A = require('../library-adapter');

const bind = (system, code, status = 'mapped') => ({ codeSystem: { id: system, version: '1' }, code, mapping: { status } });
const el = fields => ({ id: 'el', type: 'contextual-element', version: '0.1.0', content: { fields } });
const field = (key, type, binding) => ({ key, type, binding });
const prov = { roleClass: 'lab', origin: 'lab-system', verified: true, corrected: false };
const row = (o = {}) => ({ id: 'o1', system: 'sys', code: 'A1', value: 7.1, unit: '%', effective: '2026-01-01T08:00:00Z', recorded: { state: 'unknown' }, status: 'final', sourceClass: 'imported', provenance: prov, ...o });
const pkg = (...fields) => ({ artefacts: [el(fields), { id: 'path', type: 'pathway', version: '0.2.0', content: {} }, { id: 'grp', type: 'element-group', version: '0.1.0', content: {} }] });
const base = { caseKey: 'batch:demo1/p-1', secret: 's'.repeat(24), now: new Date('2026-12-14T00:00:00Z'), mode: 'v4' };
const run = (observations, p = pkg(field('hbA1c', 'quantity', bind('sys', 'A1')))) => A.buildEnvelope({ ...base, pkg: p, observations });

test('an exact code match becomes an observation of the element field, with applied versions and no egress', () => {
  const r = run([row()]);
  assert.strictEqual(r.envelope.observations.length, 1);
  assert.strictEqual(r.envelope.observations[0].concept.id, 'el.hb-a1c');
  assert.deepStrictEqual(r.envelope.applied, { elements: [{ id: 'el', type: 'contextual-element', version: '0.1.0' }], pathways: [{ id: 'path', type: 'pathway', version: '0.2.0' }] });
  assert.deepStrictEqual(r.egress, { sent: false });
  assert.deepStrictEqual(r.envelope.inclusions, { identity: false, narrative: false, enteredInError: false });
  assert.strictEqual(r.envelope.events.length, 0);
});

test('case.ref is a 32 character HMAC, stable for one case and different for another; the case key is never in the output', () => {
  const a = run([row()]), b = run([row()]), c = A.buildEnvelope({ ...base, caseKey: 'batch:demo1/p-2', pkg: pkg(field('hbA1c', 'quantity', bind('sys', 'A1'))), observations: [] });
  assert.match(a.envelope.case.ref, /^[0-9a-f]{32}$/);
  assert.strictEqual(a.envelope.case.ref, b.envelope.case.ref); assert.notStrictEqual(a.envelope.case.ref, c.envelope.case.ref);
  assert.ok(!JSON.stringify(a).includes('demo1') && !JSON.stringify(a).includes('p-1'));
  assert.throws(() => A.caseRef('short', 'k'), /16 or more/);
});

test('no exact code, a lossy binding, an unbound field and an ambiguous code are all unmapped and counted', () => {
  const p = pkg(field('a', 'quantity', bind('sys', 'A1')), field('b', 'quantity', bind('sys', 'L1', 'lossy')), field('c', 'quantity', bind('sys', 'D1')), field('d', 'quantity', bind('sys', 'D1')), { key: 'e', type: 'quantity' });
  const r = run([row({ id: 'x1', code: 'ZZ' }), row({ id: 'x2', code: 'L1' }), row({ id: 'x3', code: 'D1' }), row({ id: 'x4', system: 'other' }), row({ id: 'x5', code: 'A1' })], p);
  assert.deepStrictEqual(r.report.unmapped, { total: 4, byReason: { 'no-exact-code': 3, 'ambiguous-code': 1 } });
  assert.strictEqual(r.report.included, 1);
});

test('a missing source fact leaves the record out with its reason; nothing is filled in', () => {
  const cases = [['no-status', { status: undefined }], ['no-source-class', { sourceClass: 'guess' }], ['no-provenance', { provenance: undefined }], ['no-effective-time', { effective: undefined }],
    ['time-without-zone', { effective: '2026-01-01T08:00:00' }], ['no-recorded-time', { recorded: undefined }], ['no-value', { value: 'high' }], ['no-unit', { unit: undefined }], ['entered-in-error', { status: 'entered-in-error' }]];
  for (const [reason, patch] of cases) {
    const r = run([row(patch)]);
    assert.strictEqual(r.report.included, 0, reason); assert.deepStrictEqual(r.report.leftOut.byReason, { [reason]: 1 }, reason);
  }
});

test('recorded time is kept as given: a stated time or an explicit unknown, never copied from effective', () => {
  const a = run([row({ recorded: '2026-01-02T09:00:00+05:45' })]).envelope.observations[0], b = run([row()]).envelope.observations[0];
  assert.deepStrictEqual(a.recorded, { value: '2026-01-02T09:00:00+05:45', zone: 'stated' }); assert.deepStrictEqual(b.recorded, { state: 'unknown' });
});

test('a plain numeric string is the same number; an integer field refuses a fraction; other field types are left out', () => {
  const p = pkg(field('hbA1c', 'quantity', bind('sys', 'A1')), field('n', 'integer', bind('sys', 'N1')), field('flag', 'boolean', bind('sys', 'B1')));
  const r = run([row({ value: ' 7.10 ' }), row({ id: 'o2', code: 'N1', value: 3.5, unit: undefined }), row({ id: 'o3', code: 'N1', value: 3, unit: undefined }), row({ id: 'o4', code: 'B1', value: true })], p);
  assert.strictEqual(r.envelope.observations.find(o => o.id === 'o1').value, 7.1);
  assert.strictEqual(r.envelope.observations.find(o => o.id === 'o3').unit, undefined);
  assert.deepStrictEqual(r.report.leftOut.byReason, { 'no-value': 1, 'type-not-supported': 1 });
});

test('bad and repeated record ids are left out; observations come out sorted by id', () => {
  const r = run([row({ id: 'b2' }), row({ id: 'a1' }), row({ id: 'a1' }), row({ id: 'bad id' }), null]);
  assert.deepStrictEqual(r.envelope.observations.map(o => o.id), ['a1', 'b2']);
  assert.deepStrictEqual(r.report.leftOut.byReason, { 'duplicate-id': 1, 'bad-id': 1, 'bad-record': 1 });
});

test('only V4 is offered, and a package that applies no element is refused', () => {
  assert.throws(() => A.buildEnvelope({ ...base, mode: 'v5', pkg: pkg(), observations: [] }), /V4 only/);
  assert.throws(() => A.buildEnvelope({ ...base, pkg: { artefacts: [] }, observations: [] }), /no element/);
});

test('selftest', () => A.selftest());
