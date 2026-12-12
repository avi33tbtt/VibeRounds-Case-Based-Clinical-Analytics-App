'use strict';
// S13.06c2: the built-in diseases (profiles/*.json and the pathway each runs) become installed items once, so they can be removed and installed again.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const P = require('../disease-profile');
const T = require('../template-routes');
const M = require('../market-install');
const A = require('../market-active');
const G = require('../synthetic');
const E = require('../case-analytics');
const C = require('../case-catalog');
const { checkCase } = require('../slice-check');
const { loadMarketplace } = require('../connectome/marketplace/reader');

const ROOT = path.join(__dirname, '..');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const who = { by: 'Dr A', at: '2026-12-12T08:00:00Z' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mb-'));
const point = env => { P.setActive(() => A.active(env)); T.setActive(() => A.active(env)); };
const profiles = () => P.loadProfiles().map(p => p.key).sort();
const templates = () => T.loadTemplates().templates.map(t => t.key);
const removeCkd = env => {
  const p = A.paths(env);
  let s = M.loadInstalled(p.file);
  for (const it of [{ kind: 'profile', id: 'ckd' }, { kind: 'pathway', id: 'ckd' }]) s = M.removeItem(s, it, who);
  M.saveInstalled(p.file, s);
};
function ckdMarketplace() {   // the built-in CKD files, published byte for byte
  const dir = tmp(), files = [['pathways', 'template', 'templates'], ['profiles', 'profile', 'profiles']].map(([to, role, from]) => {
    const p = `fhir/case/${to}/ckd.json`, b = fs.readFileSync(path.join(ROOT, from, 'ckd.json'));
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), b);
    return { path: p, role, sha256: sha(b), bytes: b.length };
  });
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ format: 'ccis-market/1', entries: [] }));
  fs.writeFileSync(path.join(dir, 'fhir', 'manifest.json'), JSON.stringify({ format: 'vibe-market-fhir/1', files }));
  return dir;
}
test.afterEach(() => { P.setActive(() => ({ pathways: [], profiles: [], problems: [] })); T.setActive(() => ({ pathways: [], problems: [] })); });

test('seeding: each built-in disease becomes an installed item once; the app shows the same profiles and pathways', () => {
  const env = { MARKET_DATA_DIR: tmp() };
  point(env);
  const before = [profiles(), templates()];
  assert.deepStrictEqual(A.ensureDefaults(env).sort(), ['pathway|ckd', 'pathway|dm2-comprehensive', 'pathway|dm2-htn-cardiometabolic', 'pathway|htn-comprehensive',
    'profile|ckd', 'profile|dm2', 'profile|dm2-htn', 'profile|htn']);
  assert.deepStrictEqual(A.ensureDefaults(env), []);
  assert.deepStrictEqual([profiles(), templates()], before);
  assert.deepStrictEqual(P.loadProfilesChecked().errors, []); assert.deepStrictEqual(T.loadTemplates().errors, []);
});

test('remove CKD: gone from profiles, pathways and the generator, also in a new process; install again: back', async () => {
  const env = { MARKET_DATA_DIR: tmp() };
  A.ensureDefaults(env); point(env); removeCkd(env);
  assert.ok(!profiles().includes('ckd')); assert.ok(!templates().includes('ckd')); assert.ok(!G.PROFILE_NAMES.includes('ckd'));
  assert.ok(profiles().includes('dm2') && templates().includes('dm2-comprehensive'), 'the others stay');
  const script = `const A = require('./market-active'), P = require('./disease-profile'), T = require('./template-routes');
    const added = A.ensureDefaults(); P.setActive(() => A.active()); T.setActive(() => A.active());
    console.log(JSON.stringify({ added, p: P.loadProfiles().map(x => x.key), t: T.loadTemplates().templates.map(x => x.key), g: require('./synthetic').PROFILE_NAMES }));`;
  const r = JSON.parse(execFileSync(process.execPath, ['-e', script], { cwd: ROOT, env: { ...process.env, ...env } }).toString());
  assert.deepStrictEqual(r.added, [], 'a removed item is not seeded again');
  assert.ok(!r.p.includes('ckd') && !r.t.includes('ckd') && !r.g.includes('ckd'));

  const p = A.paths(env), mp = await loadMarketplace(ckdMarketplace());
  let s = M.loadInstalled(p.file);
  for (const kind of ['pathway', 'profile']) s = M.installItem(s, mp, { kind, id: 'ckd' }, who, { copiesDir: p.copies });
  M.saveInstalled(p.file, s);
  assert.ok(profiles().includes('ckd')); assert.ok(templates().includes('ckd')); assert.ok(G.PROFILE_NAMES.includes('ckd'));
  assert.deepStrictEqual(P.loadProfilesChecked().errors, []);
});

test('a damaged installed list is not touched, and the built-in files load as before', () => {
  const env = { MARKET_DATA_DIR: tmp() };
  fs.writeFileSync(A.paths(env).file, '{not json');
  const warn = console.warn; console.warn = () => {};
  try { assert.deepStrictEqual(A.ensureDefaults(env), []); } finally { console.warn = warn; }
  assert.strictEqual(fs.readFileSync(A.paths(env).file, 'utf8'), '{not json');
  point(env); assert.ok(profiles().includes('ckd') && templates().includes('ckd'));
});

const engine = () => { const e = E.createEngine({ getPool: () => null }); C.registerAll(e); return e; };
const offered = e => e.list().map(a => a.id);
const gated = ids => ids.filter(id => /^(ckd|dm2|htn)-/.test(id));
const change = (env, fn) => { const p = A.paths(env); M.saveInstalled(p.file, fn(M.loadInstalled(p.file), p)); };
const remove = (env, id) => change(env, s => M.removeItem(s, { kind: 'profile', id }, who));
const bundle = n => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'emr-bundles', `${n}.json`), 'utf8'));
const suits = n => checkCase(bundle(n), { demo: true }).profiles.map(p => p.key);

test('remove the CKD profile: ckd-staging is not listed, cannot run and its pathway is left out; install again: back', async () => {
  const env = { MARKET_DATA_DIR: tmp() };
  A.ensureDefaults(env); point(env);
  const e = engine(), all = offered(e);
  assert.ok(all.includes('ckd-staging'));
  remove(env, 'ckd');
  assert.deepStrictEqual(offered(e), all.filter(id => id !== 'ckd-staging'));
  await assert.rejects(e.run({ analyticId: 'ckd-staging' }), { code: 'UNKNOWN_ANALYTIC' });
  const r = T.loadTemplates();
  assert.ok(!r.templates.some(t => t.key === 'ckd'));
  assert.ok(r.errors.some(x => x.file === 'pathway:ckd' && /ckd-staging/.test(x.error)));
  const mp = await loadMarketplace(ckdMarketplace());
  change(env, (s, p) => M.installItem(s, mp, { kind: 'profile', id: 'ckd' }, who, { copiesDir: p.copies }));
  assert.deepStrictEqual(offered(e), all); assert.ok(templates().includes('ckd'));
});

test('remove DM2 or HTN: its analytics and the combined one are hidden, the other disease stays', () => {
  for (const [gone, stays] of [['dm2', 'htn'], ['htn', 'dm2']]) {
    const env = { MARKET_DATA_DIR: tmp() };
    A.ensureDefaults(env); point(env);
    const e = engine(), all = gated(offered(e));
    assert.ok(suits('pt-dm2htn-c').includes('dm2-htn'));
    remove(env, gone);
    assert.deepStrictEqual(gated(offered(e)), all.filter(id => !id.startsWith(`${gone}-`) && id !== 'dm2-htn-bundle'));
    assert.ok(!templates().includes('dm2-htn-cardiometabolic'));
    assert.deepStrictEqual(suits('pt-dm2htn-c'), [stays]);
  }
});
