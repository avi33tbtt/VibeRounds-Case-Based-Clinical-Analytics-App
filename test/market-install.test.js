'use strict';
// S3.10a: verified read, install record, tampered file refused. A small Marketplace is built in a temp folder; no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { loadMarketplace } = require('../connectome/marketplace/reader');
const M = require('../market-install');

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const FILES = { 'fhir/case/pathways/dm2-comprehensive.json': { key: 'dm2-comprehensive', title: 'Type 2 diabetes comprehensive review', status: 'starter', steps: [] },
  'fhir/case/profiles/dm2.json': { key: 'dm2', title: 'DM2 profile', status: 'draft', version: '0.3.0' },
  'fhir/cohort/modules/dm2.json': { key: 'dm2', title: 'A cohort module (not for Case)', status: 'draft' } };
function make() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-'));
  const files = [];
  for (const [p, c] of Object.entries(FILES)) {
    const b = Buffer.from(JSON.stringify(c, null, 2)); fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), b);
    files.push({ path: p, role: p.includes('/pathways/') ? 'template' : p.includes('/profiles/') ? 'profile' : 'disease-module', sha256: sha(b), bytes: b.length });
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ format: 'ccis-market/1', entries: [] }));
  fs.writeFileSync(path.join(dir, 'fhir', 'manifest.json'), JSON.stringify({ format: 'vibe-market-fhir/1', files }));
  return dir;
}
const who = { by: 'Dr A', at: '2026-12-10T08:00:00Z' };

test('offered: only the Case pathways and profiles, with status, draft label and checksum; no slice', async () => {
  const dir = make(), mp = await loadMarketplace(dir), o = M.offered(mp);
  assert.deepStrictEqual(o.map(x => `${x.kind}:${x.id}:${x.status}:${x.draft}:${x.version}`), ['pathway:dm2-comprehensive:starter:true:sha-' + sha(fs.readFileSync(path.join(dir, 'fhir/case/pathways/dm2-comprehensive.json'))).slice(0, 8), 'profile:dm2:draft:true:0.3.0']);
  assert.ok(o.every(x => x.sliceId === null && /^sha256:[0-9a-f]{64}$/.test(x.checksum)));
  assert.throws(() => M.offered({ verification: { ok: false } }), /unverified/);
});

test('install: who and when, a copy of the pinned file, the same pin again records nothing', async () => {
  const dir = make(), copies = path.join(dir, 'copies'), mp = await loadMarketplace(dir);
  const s0 = M.emptyInstalled(), frozen = JSON.stringify(s0);
  const s1 = M.installItem(s0, mp, { kind: 'profile', id: 'dm2' }, who, { copiesDir: copies });
  assert.strictEqual(JSON.stringify(s0), frozen, 'input unchanged');
  assert.deepStrictEqual([s1.items.length, s1.items[0].by, s1.items[0].at, s1.items[0].on, s1.items[0].draft, s1.history[0].action], [1, 'Dr A', who.at, true, true, 'install']);
  assert.deepStrictEqual(M.readInstalled(s1, copies).map(x => x.content.key), ['dm2']);
  assert.strictEqual(M.installItem(s1, mp, { kind: 'profile', id: 'dm2' }, who, { copiesDir: copies }), s1);
  const s2 = M.setOn(s1, { kind: 'profile', id: 'dm2' }, false, who);
  assert.deepStrictEqual([s2.items[0].on, s2.history.map(h => h.action)], [false, ['install', 'off']]);
  assert.deepStrictEqual(M.removeItem(s2, { kind: 'profile', id: 'dm2' }, who).items, []);
  assert.throws(() => M.setOn(s0, { kind: 'profile', id: 'x' }, true, who), /not installed/);
  assert.throws(() => M.installItem(s0, mp, { kind: 'profile', id: 'x' }, who), /does not offer/);
  assert.throws(() => M.installItem(s0, mp, { kind: 'profile', id: 'dm2' }, { at: who.at }), /name who/);
  assert.throws(() => M.installItem(s0, mp, { kind: 'cohort-module', id: 'dm2' }, who), /does not offer/, 'a cohort module is not for Case');
});

test('a tampered Marketplace file is refused and the installed list does not change', async () => {
  const dir = make(), copies = path.join(dir, 'copies'), file = path.join(dir, 'data', 'installed.json');
  const mp = await loadMarketplace(dir);
  const s1 = M.installItem(M.emptyInstalled(), mp, { kind: 'pathway', id: 'dm2-comprehensive' }, who, { copiesDir: copies });
  M.saveInstalled(file, s1); const before = fs.readFileSync(file, 'utf8');
  fs.appendFileSync(path.join(dir, 'fhir/case/profiles/dm2.json'), ' ');   // someone edits a published file
  await assert.rejects(loadMarketplace(dir), /verification failed.*sha-mismatch/, 'the whole read stops');
  // a reader that was fooled would still be caught at install time: the bytes are re-hashed
  const fooled = { ...mp, readFile: p => (p.endsWith('/profiles/dm2.json') ? Buffer.from('{"key":"dm2","status":"reviewed"}') : mp.readFile(p)) };
  assert.throws(() => M.installItem(s1, fooled, { kind: 'profile', id: 'dm2' }, who, { copiesDir: copies }), /checksum differs/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  assert.ok(!fs.existsSync(path.join(copies, 'profile')), 'no copy of the refused file');
  assert.deepStrictEqual(M.loadInstalled(file).items.map(x => x.id), ['dm2-comprehensive']);
});

test('the file: missing is empty, round trip, a stale writer refused, damaged refused, an altered copy not used', async () => {
  const dir = make(), copies = path.join(dir, 'copies'), file = path.join(dir, 'data', 'installed.json'), mp = await loadMarketplace(dir);
  assert.deepStrictEqual(M.loadInstalled(file), M.emptyInstalled());
  const s1 = M.installItem(M.emptyInstalled(), mp, { kind: 'profile', id: 'dm2' }, who, { copiesDir: copies });
  M.saveInstalled(file, s1); assert.deepStrictEqual(M.loadInstalled(file), s1);
  assert.throws(() => M.saveInstalled(file, M.emptyInstalled()), /changed since/);
  const f = path.join(copies, 'profile', fs.readdirSync(path.join(copies, 'profile'))[0]); fs.writeFileSync(f, '{"key":"dm2","status":"reviewed"}');
  assert.deepStrictEqual(M.readInstalled(s1, copies), [], 'an altered copy is not used');
  fs.writeFileSync(file, '{'); assert.throws(() => M.loadInstalled(file), /damaged/);
  fs.writeFileSync(file, JSON.stringify({ ...s1, items: [{ ...s1.items[0], sliceId: 'x' }] })); assert.throws(() => M.loadInstalled(file), /sliceId/);
});

// ---- S13.06c1: the built-in profiles and pathways become installed items, once each ----
const BUILTIN = (kind, id) => ({ kind, id, bytes: Buffer.from(JSON.stringify({ key: id, title: id.toUpperCase(), status: 'starter', version: '0.1.0' }, null, 2)) });
const SEEDER = { by: 'built-in', at: '2026-12-12T08:00:00Z' };

test('seed: each built-in profile and pathway becomes an installed item (on, by the app) with a pinned copy and a seed entry', () => {
  const copies = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  const s = M.seedDefaults(M.emptyInstalled(), [BUILTIN('profile', 'ckd'), BUILTIN('pathway', 'ckd'), BUILTIN('profile', 'dm2')], SEEDER, { copiesDir: copies });
  assert.deepStrictEqual(s.items.map(x => `${x.kind}:${x.id}:${x.on}:${x.by}:${x.path}`), ['pathway:ckd:true:built-in:templates/ckd.json', 'profile:ckd:true:built-in:profiles/ckd.json', 'profile:dm2:true:built-in:profiles/dm2.json']);
  assert.deepStrictEqual(M.seededIds(s), ['pathway|ckd', 'profile|ckd', 'profile|dm2']);
  assert.strictEqual(M.activeItems(s, copies).items.length, 3);   // the pinned copies are the built-in bytes, so they load
  assert.ok(M.validateInstalled(s).ok);
});

test('seed: only once per kind and id; a removed built-in stays removed; a new one is still seeded', () => {
  const copies = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
  let s = M.seedDefaults(M.emptyInstalled(), [BUILTIN('profile', 'ckd'), BUILTIN('pathway', 'ckd')], SEEDER, { copiesDir: copies });
  assert.strictEqual(M.seedDefaults(s, [BUILTIN('profile', 'ckd')], SEEDER, { copiesDir: copies }), s);
  s = M.removeItem(s, { kind: 'profile', id: 'ckd' }, who);
  s = M.seedDefaults(s, [BUILTIN('profile', 'ckd'), BUILTIN('pathway', 'ckd'), BUILTIN('profile', 'htn')], SEEDER, { copiesDir: copies });
  assert.deepStrictEqual(s.items.map(x => `${x.kind}:${x.id}`), ['pathway:ckd', 'profile:htn']);   // the removed profile is not back; the pathway with the same id is a different item
  assert.deepStrictEqual(M.seededIds(s), ['pathway|ckd', 'profile|ckd', 'profile|htn']);
});

test('seed: an item an admin already installed is kept as it is; only the marker is added', async () => {
  const dir = make(), copies = path.join(dir, 'copies'), mp = await loadMarketplace(dir);
  const s0 = M.installItem(M.emptyInstalled(), mp, { kind: 'profile', id: 'dm2' }, who, { copiesDir: copies });
  const s = M.seedDefaults(s0, [BUILTIN('profile', 'dm2')], SEEDER, { copiesDir: copies });
  assert.deepStrictEqual(s.items, s0.items); assert.deepStrictEqual(M.seededIds(s), ['profile|dm2']);
});

test('seed: a removed built-in can be installed again from the Marketplace; a bad kind or id is refused', async () => {
  const dir = make(), copies = path.join(dir, 'copies'), mp = await loadMarketplace(dir);
  let s = M.seedDefaults(M.emptyInstalled(), [BUILTIN('pathway', 'dm2-comprehensive')], SEEDER, { copiesDir: copies });
  s = M.removeItem(s, { kind: 'pathway', id: 'dm2-comprehensive' }, who);
  s = M.installItem(s, mp, { kind: 'pathway', id: 'dm2-comprehensive' }, who, { copiesDir: copies });
  assert.deepStrictEqual(s.items.map(x => `${x.id}:${x.by}`), ['dm2-comprehensive:Dr A']);
  assert.throws(() => M.seedDefaults(M.emptyInstalled(), [{ kind: 'module', id: 'dm2', bytes: Buffer.from('{}') }], SEEDER), /bad kind or id/);
  assert.throws(() => M.seedDefaults(M.emptyInstalled(), [{ kind: 'profile', id: 'Bad Id', bytes: Buffer.from('{}') }], SEEDER), /bad kind or id/);
});
