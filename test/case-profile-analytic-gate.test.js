'use strict';
// S13.08c: the analytic `<key>-review` made from a profile's `analytic` block is offered only while its profile is installed and on.
// Same shape as test/market-builtins.test.js, with a made-up disease; the four built-in gates are checked there.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const P = require('../disease-profile');
const T = require('../template-routes');
const C = require('../case-catalog');
const E = require('../case-analytics');

const read = f => JSON.parse(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'));
const block = { condition: { snomed: '84114007', icd10: 'I50' }, labs: [{ name: 'NT-proBNP', loinc: '33762-6', unit: 'pg/mL' }], drugClasses: [{ name: 'beta blocker', rxnorm: ['866427'] }] };
// A made-up disease whose own pathway names its analytic: the CKD files with `ckd-staging` swapped for `zz-review`.
const swap = o => JSON.parse(JSON.stringify(o).replaceAll('ckd-staging', 'zz-review'));
const made = () => {
  const { generator, ...p } = read('profiles/ckd.json');
  return { profile: swap({ ...p, key: 'zz', title: 'Made up', template: 'zz', analytic: block }), template: swap({ ...read('templates/ckd.json'), key: 'zz' }) };
};
let state;
const engine = () => { const e = E.createEngine({ getPool: () => null }); C.registerAll(e); return e; };
const offered = e => e.list().map(a => a.id);

test.beforeEach(() => { const m = made(); state = { on: true, m }; P.setActive(() => ({ profiles: state.on ? [m.profile] : [], pathways: state.on ? [m.template] : [], problems: [], seeded: [] })); T.setActive(() => ({ pathways: state.on ? [m.template] : [], problems: [] })); });
test.afterEach(() => { P.setActive(null); T.setActive(() => ({ pathways: [], problems: [] })); });

test('remove or turn off the profile: zz-review is not listed, cannot run, its pathway is left out; on again: back', async () => {
  const e = engine();
  assert.deepStrictEqual(P.loadProfilesChecked().errors, [], 'the made-up files are valid');
  assert.ok(offered(e).includes('zz-review'), 'offered while the profile is on');
  assert.ok(T.loadTemplates().templates.some(t => t.key === 'zz'), 'its pathway shows');
  state.on = false;
  assert.ok(!offered(e).includes('zz-review'), 'hidden at once, with no restart');
  assert.ok(offered(e).includes('ckd-staging'), 'the built-in gates are untouched');
  await assert.rejects(e.run({ analyticId: 'zz-review' }), { code: 'UNKNOWN_ANALYTIC' });
  state.on = true;
  assert.ok(offered(e).includes('zz-review'));
});

test('a pathway that names the analytic is left out with a message while its profile is gone', () => {
  const e = engine(); assert.ok(offered(e).includes('zz-review'));
  // the profile is gone but the pathway is still installed
  P.setActive(() => ({ profiles: [], pathways: [state.m.template], problems: [], seeded: [] })); T.setActive(() => ({ pathways: [state.m.template], problems: [] }));
  const r = T.loadTemplates();
  assert.ok(!r.templates.some(t => t.key === 'zz'));
  assert.ok(r.errors.some(x => /zz-review/.test(x.error)), 'said in words, naming the analytic: ' + JSON.stringify(r.errors));   // the catalog check already drops it, so the message is "not in the catalog"
});

test('L3: a disease installed or switched on after start gets its analytic with no restart', async () => {
  state.on = false;
  const e = engine();
  assert.ok(!offered(e).includes('zz-review'), 'absent at start');
  state.on = true;
  assert.ok(offered(e).includes('zz-review'), 'listed once installed');
  await assert.rejects(e.run({ analyticId: 'zz-review', mode: 'v9' }), { code: 'BAD_MODE' }, 'known to the engine: the mode is checked, not the id refused');
  state.on = false;
  await assert.rejects(e.run({ analyticId: 'zz-review' }), { code: 'UNKNOWN_ANALYTIC' });
});
