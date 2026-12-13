'use strict';
// Case data -> CCIS context envelope (tracker row J1c, docs/J0-CCIS-MAPPING.md decisions 3 to 8). PROTOTYPE. Synthetic data only.
// Pure: no database, no network, no clock (the caller passes `now`). The rows are read by the caller from the case-scoped views only.
//   buildEnvelope({ caseKey, secret, pkg, observations, now, mode, producerVersion })
//     -> { envelope, egress: { sent: false }, report }
//   caseKey       <scope key>/<patient id> (case-scope.js). Used only as the HMAC input; it is never put in the output.
//   secret        server secret, 16+ characters. case.ref = first 32 hex characters of HMAC-SHA256(secret, caseKey): pseudonymous, not a patient id.
//   pkg           one entry of library-reader.readPackages(): its `artefacts` give the applied elements and pathways.
//   observations  [{ id, system, code, value, unit, effective, recorded, status, sourceClass, provenance }]
//                 effective / recorded: ISO date-time WITH a zone or offset. recorded may be exactly { state: 'unknown' } when the source says so.
//                 It is never copied from `effective`. provenance: { roleClass, origin, verified, corrected }.
//   mode          must be 'v4' (needs coded, dated records; V5 later).
// Matching (decision 4): a record is used only when its (system, code) equals the binding of ONE field of an applied element, with mapping
//   status `mapped`. No text, display or similarity matching, no alias tables. Two fields with the same code = ambiguous = not matched.
//   Only `fields` of an element are read, as the importer does (module fields are not).
// Counted, never filled in (decision 5): `unmapped` (no exact field) and `leftOut` (a source fact missing or invalid). Nothing is guessed or converted.
// The envelope schema is closed, so egress is returned beside it: the adapter makes no network call, so `sent` is false and a package cannot change it.
// Only quantity and integer fields are built here; a matched field of another type is left out with the reason `type-not-supported`.
// Self-test:  node library-adapter.js --selftest

const crypto = require('crypto');

const MODES = ['v4'], ENVELOPE_VERSION = '0.1.0', PRODUCER = 'VibeRounds Case Analytics', MAX_ROWS = 20000;
const STATUSES = ['preliminary', 'final', 'corrected', 'entered-in-error'];
const SOURCE_CLASSES = ['patient-reported', 'informant-reported', 'clinician-entered', 'clinician-verified', 'imported', 'device', 'derived', 'ai-proposed'];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/, TOKEN_RE = /^\S+$/, TEXT_RE = /^\S.*$/;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const NUM_RE = /^-?\d{1,15}(\.\d{1,10})?$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = v => (Array.isArray(v) ? v : []);
const kebab = k => k.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
const bump = (m, k) => { m[k] = (m[k] || 0) + 1; };

function caseRef(secret, caseKey) {
  if (typeof secret !== 'string' || secret.length < 16) throw new Error('The server secret must be a string of 16 or more characters.');
  if (typeof caseKey !== 'string' || !caseKey) throw new Error('A case key is required.');
  return crypto.createHmac('sha256', secret).update(caseKey).digest('hex').slice(0, 32);
}

// (system|code) -> the one field that binds it exactly; { ambiguous: true } when two fields claim the same code
function conceptIndex(artefacts) {
  const idx = new Map();
  for (const a of artefacts) {
    if (a.type !== 'contextual-element' || !isObj(a.content)) continue;
    for (const f of arr(a.content.fields)) {
      if (!isObj(f) || typeof f.key !== 'string') continue;
      const b = f.binding;
      if (!isObj(b) || !isObj(b.mapping) || b.mapping.status !== 'mapped') continue;
      if (!isObj(b.codeSystem) || typeof b.codeSystem.id !== 'string' || typeof b.code !== 'string') continue;
      const k = b.codeSystem.id + '\u0000' + b.code;
      idx.set(k, idx.has(k) ? { ambiguous: true } : { concept: `${a.id}.${kebab(f.key)}`, field: f });
    }
  }
  return idx;
}

const timeOf = v => (typeof v === 'string' && TIME_RE.test(v) ? { value: v, zone: 'stated' } : null);

// one record -> { obs } or { leftOut: reason }; the caller has already matched the concept
function build(r, hit) {
  const f = hit.field;
  if (f.type !== 'quantity' && f.type !== 'integer') return { leftOut: 'type-not-supported' };
  if (!STATUSES.includes(r.status)) return { leftOut: 'no-status' };
  if (!SOURCE_CLASSES.includes(r.sourceClass)) return { leftOut: 'no-source-class' };
  const p = r.provenance;
  if (!isObj(p) || typeof p.roleClass !== 'string' || !TEXT_RE.test(p.roleClass) || typeof p.origin !== 'string' || !TEXT_RE.test(p.origin) ||
      typeof p.verified !== 'boolean' || typeof p.corrected !== 'boolean') return { leftOut: 'no-provenance' };
  if (typeof r.effective !== 'string') return { leftOut: 'no-effective-time' };
  const effective = timeOf(r.effective);
  if (!effective) return { leftOut: 'time-without-zone' };
  let recorded;
  if (isObj(r.recorded) && r.recorded.state === 'unknown' && Object.keys(r.recorded).length === 1) recorded = { state: 'unknown' };
  else if (typeof r.recorded === 'string') { recorded = timeOf(r.recorded); if (!recorded) return { leftOut: 'time-without-zone' }; }
  else return { leftOut: 'no-recorded-time' };
  const raw = typeof r.value === 'string' && NUM_RE.test(r.value.trim()) ? Number(r.value.trim()) : r.value;   // a plain numeric string is the same number, not a guess
  if (typeof raw !== 'number' || !Number.isFinite(raw) || (f.type === 'integer' && !Number.isInteger(raw))) return { leftOut: 'no-value' };
  const unitOk = typeof r.unit === 'string' && TOKEN_RE.test(r.unit);
  if (f.type === 'quantity' && !unitOk) return { leftOut: 'no-unit' };
  return { obs: { id: r.id, concept: { id: hit.concept, codes: [{ system: r.system, code: r.code, verification: 'unverified' }] }, kind: f.type, value: raw,
    ...(unitOk ? { unit: r.unit } : {}), effective, recorded, status: r.status, sourceClass: r.sourceClass,
    provenance: { roleClass: p.roleClass, origin: p.origin, verified: p.verified, corrected: p.corrected } } };
}

function buildEnvelope({ caseKey, secret, pkg, observations, now, mode, producerVersion = '0.1.0' } = {}) {
  if (!MODES.includes(mode)) throw new Error('The analytics library is offered in V4 only (it needs coded, dated records).');
  if (!isObj(pkg) || !Array.isArray(pkg.artefacts)) throw new Error('A package from the library reader is required.');
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new Error('`now` must be a valid Date.');
  const rows = arr(observations);
  if (rows.length > MAX_ROWS) throw new Error(`At most ${MAX_ROWS} records can be sent to one run.`);
  const ref = caseRef(secret, caseKey);
  const ofType = t => pkg.artefacts.filter(a => a.type === t).map(a => ({ id: a.id, type: a.type, version: a.version })).sort((a, b) => (a.id + a.version < b.id + b.version ? -1 : 1));
  const elements = ofType('contextual-element');
  if (!elements.length) throw new Error('The package applies no element.');
  const idx = conceptIndex(pkg.artefacts), seen = new Set(), kept = [], unmapped = {}, leftOut = {};
  for (const r of rows) {
    if (!isObj(r)) { bump(leftOut, 'bad-record'); continue; }
    if (typeof r.id !== 'string' || !ID_RE.test(r.id)) { bump(leftOut, 'bad-id'); continue; }
    if (seen.has(r.id)) { bump(leftOut, 'duplicate-id'); continue; }
    seen.add(r.id);
    if (r.status === 'entered-in-error') { bump(leftOut, 'entered-in-error'); continue; }
    const hit = typeof r.system === 'string' && typeof r.code === 'string' && TOKEN_RE.test(r.system) && TOKEN_RE.test(r.code) ? idx.get(r.system + '\u0000' + r.code) : undefined;
    if (!hit) { bump(unmapped, 'no-exact-code'); continue; }
    if (hit.ambiguous) { bump(unmapped, 'ambiguous-code'); continue; }
    const b = build(r, hit);
    if (b.obs) kept.push(b.obs); else bump(leftOut, b.leftOut);
  }
  kept.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const sum = o => Object.values(o).reduce((s, n) => s + n, 0);
  return {
    envelope: { envelope: { version: ENVELOPE_VERSION, exportedAt: now.toISOString(), producer: { system: PRODUCER, version: producerVersion } },
      inclusions: { identity: false, narrative: false, enteredInError: false }, case: { ref }, applied: { elements, pathways: ofType('pathway') },
      observations: kept, events: [] },
    egress: { sent: false },
    report: { caseRef: ref, received: rows.length, included: kept.length, unmapped: { total: sum(unmapped), byReason: unmapped }, leftOut: { total: sum(leftOut), byReason: leftOut } }
  };
}

module.exports = { MODES, ENVELOPE_VERSION, caseRef, buildEnvelope };

module.exports.selftest = () => {
  const assert = require('assert');
  const el = { id: 'el', type: 'contextual-element', version: '0.1.0', content: { fields: [{ key: 'hbA1c', type: 'quantity', binding: { codeSystem: { id: 'sys', version: '1' }, code: 'A1', mapping: { status: 'mapped' } } }] } };
  const pkg = { artefacts: [el] }, prov = { roleClass: 'lab', origin: 'lab-system', verified: true, corrected: false };
  const row = { id: 'o1', system: 'sys', code: 'A1', value: 7.1, unit: '%', effective: '2026-01-01T08:00:00Z', recorded: { state: 'unknown' }, status: 'final', sourceClass: 'imported', provenance: prov };
  const out = buildEnvelope({ caseKey: 'batch:demo/p1', secret: 'x'.repeat(16), pkg, observations: [row, { ...row, id: 'o2', code: 'ZZ' }], now: new Date('2026-12-14T00:00:00Z'), mode: 'v4' });
  assert.strictEqual(out.envelope.observations.length, 1); assert.strictEqual(out.envelope.observations[0].concept.id, 'el.hb-a1c');
  assert.strictEqual(out.report.unmapped.total, 1); assert.deepStrictEqual(out.egress, { sent: false });
  assert.ok(!JSON.stringify(out).includes('demo'));
  console.log('library-adapter selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
