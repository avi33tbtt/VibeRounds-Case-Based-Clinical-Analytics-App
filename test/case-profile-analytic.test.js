'use strict';
// S13.08a, S13.08b: a profile with an `analytic` block brings the analytic `<key>-review` into the catalog; a profile without it brings none.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const P = require('../disease-profile');
const C = require('../case-catalog');
const PA = require('../case-profile-analytic');
const E = require('../case-analytics');
const TPL = require('../templates');
const os = require('os');
const crypto = require('crypto');
const S = require('../server');
const M = require('../market-install');
const A = require('../market-active');
const { loadMarketplace } = require('../connectome/marketplace/reader');

const root = path.join(__dirname, '..');
const read = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const block = { condition: { snomed: '84114007', icd10: 'I50' }, labs: [{ name: 'NT-proBNP', loinc: '33762-6', unit: 'pg/mL' }], drugClasses: [{ name: 'beta blocker', rxnorm: ['866427'] }] };
const made = key => {   // a made-up disease on its own pathway, so it has no rival profile
  const { generator, ...p } = read('profiles/ckd.json'), t = read('templates/ckd.json');
  return { profile: { ...p, key, title: 'Made up', template: key }, template: { ...t, key } };
};
const point = (profiles, pathways) => P.setActive(() => ({ profiles, pathways, problems: [], seeded: [] }));
const registered = () => { const ids = []; C.registerAll({ register: a => ids.push(a.id) }); return ids; };

test.afterEach(() => P.setActive(null));

test('built-in profiles carry no block: no extra analytic', () => {
  assert.deepStrictEqual(PA.analytics().map(a => a.id), []);
  assert.ok(!registered().some(id => id.endsWith('-review')));
});

test('an installed profile with the block is in the catalog and in the template check; without it, not', () => {
  const m = made('zz');
  point([{ ...m.profile, analytic: block }], [m.template]);
  assert.ok(P.loadProfilesChecked().errors.length === 0, JSON.stringify(P.loadProfilesChecked().errors));
  assert.deepStrictEqual(PA.analytics().map(a => a.id), ['zz-review']);
  assert.ok(registered().includes('zz-review'));
  assert.deepStrictEqual(E.modesOf(PA.analytics()[0]), ['v1', 'v2', 'v4']);
  assert.ok(TPL.knownAnalytics().has('zz-review'), 'a pathway may name it');
  point([m.profile], [m.template]);
  assert.ok(!registered().includes('zz-review') && !TPL.knownAnalytics().has('zz-review'));
});

test('a bad block is refused in words, nothing is registered', () => {
  const m = made('zz');
  point([{ ...m.profile, analytic: { ...block, labs: [{ name: 'x', loinc: '1-1', unit: "mg'; DROP" }] } }], [m.template]);
  const r = P.loadProfilesChecked();
  assert.ok(r.errors.length === 1 && /labs\[0\]/.test(r.errors[0].error), JSON.stringify(r.errors));
  assert.ok(!registered().includes('zz-review'));
});

// S13.08f (found by the browser check with PostgreSQL): the catalog was built before the installed profiles were known, so an installed disease's
// `<key>-review` was missing after a restart. createApp must know the installed profiles first.
test('createApp: the analytic of an INSTALLED profile with the block is in the engine (installed profiles are known before the catalog is built)', async () => {
  const m = made('zz'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-')), data = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-data-'));
  const files = [['pathways', 'template', m.template], ['profiles', 'profile', { ...m.profile, analytic: block }]].map(([to, role, obj]) => {
    const rel = `fhir/case/${to}/zz.json`, b = Buffer.from(JSON.stringify(obj, null, 2));
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), b);
    return { path: rel, role, sha256: crypto.createHash('sha256').update(b).digest('hex'), bytes: b.length };
  });
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ format: 'ccis-market/1', entries: [] }));
  fs.writeFileSync(path.join(dir, 'fhir', 'manifest.json'), JSON.stringify({ format: 'vibe-market-fhir/1', files }));
  const env = { MARKET_DATA_DIR: data, AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw' }, paths = A.paths(env), mp = await loadMarketplace(dir);
  let st = M.loadInstalled(paths.file);
  for (const kind of ['pathway', 'profile']) st = M.installItem(st, mp, { kind, id: 'zz' }, { by: 'Dr A', at: '2026-12-12T08:00:00Z' }, { copiesDir: paths.copies });
  M.saveInstalled(paths.file, st);
  const quiet = { log() {}, warn() {}, error() {} }, boom = { query() { throw new Error('no database'); }, connect() { throw new Error('no database'); } };
  const app = S.createApp({ pool: boom, env, logger: quiet, auditStore: { async init() {}, async append() {} } });
  assert.ok(app.locals.caseAnalytics.list().some(a => a.id === 'zz-review'), 'zz-review is in the engine');
});

test('a long history: the drill list of a row holds 50 records at most, so the engine accepts V1 and V4 results', async () => {
  const profile = { ...made('zz').profile, title: 'Test disease', analytic: block }, a = PA.build(profile), ids = Array.from({ length: 80 }, (_, i) => 'o' + i);
  const lbl = (p, label, id) => ({ patient_id: p, label, n: 1, ids: [id] });
  const q = async s => (/DISTINCT patient_id FROM p/.test(s) ? [{ patient_id: 'A' }]
    : /AS label[\s\S]*FROM dx /.test(s) ? [lbl('A', 'Test disease', 'c1')]
    : /AS label[\s\S]*FROM ob /.test(s) ? ids.map(id => lbl('A', 'NT-proBNP ' + (100 + Number(id.slice(1))), id))
    : /FROM ob/.test(s) ? ids.map((id, i) => ({ patient_id: 'A', code: '33762-6', code_system: 'http://loinc.org', unit: 'pg/mL', d: '2025-01-' + String(1 + (i % 28)).padStart(2, '0'), v: 100 + i, n: 1, ids: [id] }))
    : /FROM dx/.test(s) ? [{ patient_id: 'A', code: '84114007', code_system: 'http://snomed.info/sct', ids: ['c1'] }] : []);
  const ctx = { cases: ['A'], query: q, asOf: '2026-06-30' };
  for (const mode of ['v1', 'v4']) {
    const out = await a[mode]({}, ctx);
    for (const sec of out.sections) for (const l of sec.drill || []) assert.ok(l.length <= 50, mode + ' ' + sec.id + ': ' + l.length);
    const bad = E.validateResult({ provider: 'case-analytics', runId: 'r', mode, scope: { cases: ['A'] }, sections: out.sections, notes: out.notes || [], evidence: [], egress: { sent: false, categories: [], bytes: 0, payloadHash: null } });
    assert.ok(bad.ok, mode + ': ' + bad.errors.join('; '));
  }
});
