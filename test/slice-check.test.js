'use strict';
// S3.08a: Bundle in, profiles and suggestions out, on the four S1.05 Bundles; copies are byte-identical to VCC.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { checkCase } = require('../slice-check');

const root = path.join(__dirname, '..');
const bundle = n => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'emr-bundles', `${n}.json`), 'utf8'));
const D = { demo: true };
const fit = r => r.profiles.map(p => `${p.key}:${p.fit}`);

test('the copied matcher, extractor and slices are the VCC bytes', () => {
  const prov = JSON.parse(fs.readFileSync(path.join(root, 'connectome', 'PROVENANCE.json'), 'utf8'));
  assert.ok(prov.files.length >= 8);
  for (const f of prov.files) assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, f.local))).digest('hex'), f.sha256, f.local);
});

test('DM2 patient: the DM2 profile suits, DM2 and HTN partly, with what is missing; next elements named', () => {
  const r = checkCase(bundle('pt-dm2-a'), D);
  assert.strictEqual(r.status, 'suits');
  assert.deepStrictEqual(fit(r), ['dm2:complete', 'dm2-htn:partial']);
  assert.strictEqual(r.profiles[0].template, 'dm2-comprehensive');
  assert.deepStrictEqual(r.profiles[1].missing, ['core.blood-pressure', 'htn.hypertension']);
  assert.deepStrictEqual(r.suggestions.filter(s => s.kind === 'suggested').map(s => s.target), ['element:core.blood-pressure', 'element:core.body-mass-index']);
  assert.ok(r.profiles.every(p => p.draft === true));
});

test('DM2 with HTN: all three profiles suit; HTN only: HTN suits and DM2 and HTN is partial', () => {
  assert.deepStrictEqual(fit(checkCase(bundle('pt-dm2htn-c'), D)), ['dm2:complete', 'dm2-htn:complete', 'htn:complete']);
  assert.deepStrictEqual(fit(checkCase(bundle('pt-htn-b'), D)), ['htn:complete', 'dm2-htn:partial']);
});

test('fever: no matching profile', () => {
  const r = checkCase(bundle('pt-fever-d'), D);
  assert.strictEqual(r.status, 'no-matching-profile');
  assert.strictEqual(r.noMatchingProfile, true);
  assert.deepStrictEqual(r.profiles, []);
  assert.deepStrictEqual(r.suggestions, []);
});

test('outside demo mode draft slices say nothing; the same file gives the same answer; the Bundle is not changed', () => {
  for (const n of ['pt-dm2-a', 'pt-dm2htn-c', 'pt-htn-b', 'pt-fever-d']) assert.strictEqual(checkCase(bundle(n)).noMatchingProfile, true, n);
  const b = bundle('pt-dm2htn-c'), before = JSON.stringify(b);
  assert.strictEqual(JSON.stringify(checkCase(b, D)), JSON.stringify(checkCase(b, D)));
  assert.strictEqual(JSON.stringify(b), before);
});

test('no patient data in the answer, and a bad Bundle is refused', () => {
  assert.ok(!/2026|Patient|obs-|cond-/.test(JSON.stringify(checkCase(bundle('pt-dm2htn-c'), D))));
  assert.throws(() => checkCase({ resourceType: 'Patient' }, D));
});
