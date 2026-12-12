'use strict';
// Report summary (tracker row IR7; docs/REPORT-V2.md). Pure. Builds the "at a glance" tables of the diabetes, hypertension and combined reports from
// the sections the template steps already returned: latest values with their day (V4 only), whether a usable record was found, and open prompts.
// It judges nothing: no threshold is read here. Care gaps are copied only when a step itself produced them (demo thresholds switched on).
//   glanceSections(steps, { mode, cases, template })  -> [] when the template (its key) has no disease profile, else [glance table, glance-prompts table]
// Self-test:  node case-summary.js --selftest

// The step overviews the V1/V2 rows list, in this order (kept so the three reports read as before).
const TRIGGERS = ['dm2-hba1c-control', 'htn-bp-control', 'dm2-htn-bundle', 'ckd-staging'];
const FOUND = 'record found', NONE = 'no usable record found', NOT_RUN = 'step did not run', UNREAD = 'not read (row limit reached)';
// IR12b: the items (who each belongs to, and where its latest value is read from, best source first) come from the disease profile of the
// template (profiles/*.json, checked by disease-profile.js). A template with no profile gets no summary.
// S3.10c2b: read on every call (not cached), so an installed profile that is switched on or off or removed takes effect at once.
const profileFor = key => require('./disease-profile').loadProfiles().find(p => p.template === key) || null;
const has = v => v !== null && v !== undefined && v !== '';

function glanceSections(steps, { mode, cases, template }) {
  const profile = profileFor(template); if (!profile) return [];
  const items = profile.summary, triggers = TRIGGERS.filter(a => items.some(i => i.when.includes(a)));
  const done = new Map(); for (const s of steps) if (s.status === 'done' && !done.has(s.analytic)) done.set(s.analytic, s.result.sections);
  const planned = new Set(steps.map(s => s.analytic));
  if (!triggers.some(a => done.has(a))) return [];
  const table = (a, id) => (done.get(a) || []).find(s => s.id === id && s.kind === 'table') || null;
  const read = (t, id) => { const row = t && t.rows.find(r => r[0] === id); return row ? c => { const i = t.cols.indexOf(c); return i < 0 ? undefined : row[i]; } : null; };
  const v4 = mode === 'v4', rows = [], prompts = [];
  for (const id of cases) {
    if (v4) for (const item of items) {
      if (!item.when.some(a => planned.has(a))) continue;
      let hit = null, looked = false, unread = false;
      for (const { analytic: a, values: cols, day: dayCol } of item.from) {
        const get = read(table(a, 'overview'), id); if (!get || get(cols[0]) === undefined) continue;
        looked = true; if (String(get('Data status') || '').startsWith('not read')) { unread = true; continue; }
        if (cols.every(c => has(get(c)))) { hit = { value: cols.map(get).join('/'), day: dayCol && has(get(dayCol)) ? get(dayCol) : null }; break; }
      }
      const state = hit ? FOUND : unread ? UNREAD : looked ? NONE : NOT_RUN;
      rows.push([id, item.name, hit ? hit.value : null, hit ? hit.day : null, state]);
      if (!hit) prompts.push([id, `${item.name}: ${state}. Check whether a record exists.`, 'summary']);
    } else for (const a of triggers) {
      const get = read(table(a, 'overview'), id); if (!get) continue;
      const state = String(get('Data status') || 'not stated');
      rows.push([id, a, null, null, state]);
      if (/^not (enough|read)/.test(state)) prompts.push([id, `${a}: ${state}. Check whether records exist.`, a]);
    }
    const gaps = table('dm2-htn-bundle', 'gaps');
    if (gaps) for (const g of gaps.rows) if (g[0] === id) prompts.push([id, `${g[2]} (${g[3]})`, 'care gaps (demo thresholds)']);
  }
  const how = v4 ? 'Latest values are the ones the steps below read (codes and dates, up to the as-of date); an empty day means that step keeps none.'
    : 'Latest values with days need V4; this mode only says what each step found.';
  const text = `${how} A missing record is not proof of absence (check the step notes for row limits). Nothing here is judged; care gaps appear only when a step ran with demo thresholds on.`;
  return [
    { id: 'glance', title: 'At a glance: latest values and records', kind: 'table', cols: ['Case', 'Item', 'Latest value', 'Day', 'Records'], rows },
    { id: 'glance-prompts', title: 'At a glance: open prompts', kind: 'table', cols: ['Case', 'Prompt', 'From'], rows: prompts },
    { id: 'glance-note', title: 'About this summary', kind: 'text', text },
  ];
}

module.exports = { glanceSections, FOUND, NONE, NOT_RUN, UNREAD };

module.exports.selftest = () => {
  const assert = require('assert');
  const steps = [{ analytic: 'htn-bp-control', status: 'done', result: { sections: [{ id: 'overview', kind: 'table', cols: ['Case', 'Latest day', 'Latest systolic', 'Latest diastolic'], rows: [['c1', '2024-01-01', 140, 90]] }] } }];
  assert.deepStrictEqual(glanceSections(steps, { mode: 'v4', cases: ['c1'], template: 'htn-comprehensive' })[0].rows[0], ['c1', 'Blood pressure (mmHg)', '140/90', '2024-01-01', FOUND]);
  assert.deepStrictEqual(glanceSections([], { mode: 'v4', cases: ['c1'], template: 'htn-comprehensive' }), []);
  console.log('case-summary selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
