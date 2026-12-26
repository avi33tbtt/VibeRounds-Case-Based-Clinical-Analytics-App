'use strict';
// Disease profile (tracker row IR12a; docs/REPORT-V2.md section 7). Pure data check: a profile says which template runs for a disease and which
// latest values its report summary lists. It holds no thresholds, goals or code: any field not named here is refused (CD-8).
//   profile = { key, title, template, summary: [{ name, when: [analytic], from: [{ analytic, values: [column], day: column | null }] }],
//               drillCodes: [{ analytic, resource, system, code, source }],
//               charts: [{ id, analytic, mode: 'V2' | 'V4', chart: 'line' | 'bar', value, unit, pairedWith }] }   (charts: row IR12c)
// `drillCodes` (row IR12d): the codes a drill shows for the analytic, with where the app defines them: `terminology:LABS.<key>` or `sql:<key>` (a query in
// case-dm-htn.js). No name or display field: names are added only after the repo owner confirms them (docs/IR9-NAMES.md, none confirmed yet).
// `charts`: the chart section `id` an analytic returns in that mode, with its drawn value and unit; a line needs V4 (dates), a bar V2 (no dates);
// V1 draws nothing; the chart sits beside its table `pairedWith`, and its id starts with `<pairedWith>-chart` (docs/REPORT-V2.md sections 2 and 3).
// `when`: the item is listed when one of these steps is planned. `from`: where the value is read, best source first.
//   validateProfile(p, { templates })  -> { ok, errors }      loadProfiles()  -> [profile] (throws on an invalid file)
// Self-test:  node disease-profile.js --selftest

const fs = require('fs');
const path = require('path');

const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = v => typeof v === 'string' && v.trim() !== '' && v.length <= 100;
const isList = (v, max) => Array.isArray(v) && v.length > 0 && v.length <= max;
const readDir = dir => fs.readdirSync(path.join(__dirname, dir)).filter(f => f.endsWith('.json')).sort()
  .map(f => ({ file: f, data: JSON.parse(fs.readFileSync(path.join(__dirname, dir, f), 'utf8')) }));
const allTemplates = () => new Map(readDir('templates').map(t => [t.data.key, t.data]));

// Settings of the synthetic data profile for this disease (synthetic.js). Demo values.
// Two shapes. The kidney shape (minAge, maxAge, egfrStart, uacrMedian, share) is the one the built-in CKD profile uses. S13.08d: the data shape has a `condition`
// and builds its patients from the block alone:
//   { condition: { snomed, name }, minAge, maxAge, labs: [{ name, loinc, unit, typical, spread }], drugs?: [{ name, rxnorm, share }], comorbidities?: { diabetes?, hypertension? } }
const DATA_GEN_KEYS = ['condition', 'minAge', 'maxAge', 'labs', 'drugs', 'comorbidities'];
function checkGenerator(g, errors) {
  const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
  if (isObj(g) && g.condition !== undefined) return checkDataGenerator(g, errors, num);
  const shares = ['diabetes', 'hypertension', 'acei', 'arb', 'sglt2i'];
  const ok = isObj(g) && Object.keys(g).every(k => ['minAge', 'maxAge', 'egfrStart', 'uacrMedian', 'share'].includes(k))
    && num(g.minAge, 18, 95) && num(g.maxAge, g.minAge, 95)
    && Array.isArray(g.egfrStart) && g.egfrStart.length === 2 && num(g.egfrStart[0], 5, 120) && num(g.egfrStart[1], g.egfrStart[0], 120)
    && num(g.uacrMedian, 1, 2500) && isObj(g.share) && Object.keys(g.share).every(k => shares.includes(k)) && shares.every(k => num(g.share[k], 0, 1));
  if (!ok) errors.push('generator must hold minAge, maxAge, egfrStart [low, high], uacrMedian and share (diabetes, hypertension, acei, arb, sglt2i), or condition, minAge, maxAge, labs, drugs and comorbidities');
}
function checkDataGenerator(g, errors, num) {
  const bad = m => errors.push(`generator: ${m}`), code = (v, re) => typeof v === 'string' && re.test(v);
  for (const k of Object.keys(g)) if (!DATA_GEN_KEYS.includes(k)) bad(`field not allowed: ${k}`);
  const c = g.condition;
  if (!isObj(c) || Object.keys(c).some(k => !['snomed', 'name'].includes(k)) || !code(c.snomed, /^\d{5,18}$/) || !isText(c.name)) bad('condition must hold snomed (digits) and name only');
  if (!num(g.minAge, 18, 95) || !num(g.maxAge, g.minAge, 95)) bad('minAge and maxAge must be ages from 18 to 95, minAge first');
  if (!isList(g.labs, 8)) bad('labs must list 1 to 8 labs'); else {
    const seen = new Set();
    g.labs.forEach((l, i) => {
      if (!isObj(l) || Object.keys(l).some(k => !['name', 'loinc', 'unit', 'typical', 'spread'].includes(k)) || !isText(l.name) || !code(l.loinc, /^\d{1,7}-\d$/) || !code(l.unit, /^[A-Za-z0-9%{}\/._^*-]{1,30}$/) || !num(l.typical, 0, 1e6) || !num(l.spread, 0, 1e6)) return bad(`labs[${i}] must hold name, loinc, unit, typical (0 or more) and spread (0 or more) only`);
      if (seen.has(l.name)) bad(`labs[${i}].name repeats`); seen.add(l.name);
    });
  }
  if (g.drugs !== undefined) {
    if (!Array.isArray(g.drugs) || g.drugs.length > 10) bad('drugs must list at most 10 drugs');
    else g.drugs.forEach((d, i) => { if (!isObj(d) || Object.keys(d).some(k => !['name', 'rxnorm', 'share'].includes(k)) || !isText(d.name) || !code(d.rxnorm, /^\d{1,10}$/) || !num(d.share, 0, 1)) bad(`drugs[${i}] must hold name, rxnorm (digits) and share (0 to 1) only`); });
  }
  const cm = g.comorbidities;
  if (cm !== undefined && (!isObj(cm) || Object.keys(cm).some(k => !['diabetes', 'hypertension'].includes(k) || !num(cm[k], 0, 1)))) bad('comorbidities may hold diabetes and hypertension, each a share from 0 to 1');
}

// S13.08a: the data behind the analytic `<key>-review` (case-profile-analytic.js). Codes and units are limited to plain signs because they stand in the query text.
function checkAnalytic(a, errors) {
  const bad = m => errors.push(`analytic: ${m}`), code = (v, re) => typeof v === 'string' && re.test(v);
  if (!isObj(a)) return bad('must be an object');
  for (const k of Object.keys(a)) if (!['title', 'condition', 'labs', 'drugClasses'].includes(k)) bad(`field not allowed: ${k}`);
  if (a.title !== undefined && !isText(a.title)) bad('title must be short text');
  const c = a.condition;
  if (!isObj(c) || Object.keys(c).some(k => !['snomed', 'icd10', 'match'].includes(k)) || (c.snomed === undefined && c.icd10 === undefined)
    || (c.snomed !== undefined && !code(c.snomed, /^\d{5,18}$/)) || (c.icd10 !== undefined && !code(c.icd10, /^[A-Z]\d{2}(\.[0-9A-Z]{1,4})?$/))) bad('condition must hold snomed (digits) and/or icd10 (a code start such as I50)');
  // HM1: a profile may ask for subtypes of its condition
  if (isObj(c) && c.match !== undefined && !['exact', 'subtypes'].includes(c.match)) bad('condition.match must be exact or subtypes');
  if (isObj(c) && c.match === 'subtypes' && c.snomed === undefined) bad('condition.match subtypes needs a snomed code (ICD-10 codes already match by prefix)');
  if (!isList(a.labs, 10)) bad('labs must list 1 to 10 labs'); else {
    const seen = new Set();
    a.labs.forEach((l, i) => {
      if (!isObj(l) || Object.keys(l).some(k => !['name', 'loinc', 'unit'].includes(k)) || !isText(l.name) || !code(l.loinc, /^\d{1,7}-\d$/) || !code(l.unit, /^[A-Za-z0-9%{}\[\]\/._^*-]{1,30}$/)) return bad(`labs[${i}] must hold name, loinc and unit only`);
      if (seen.has(l.name)) bad(`labs[${i}].name repeats`); seen.add(l.name);
    });
  }
  if (a.drugClasses !== undefined) {
    if (!Array.isArray(a.drugClasses) || a.drugClasses.length > 10) bad('drugClasses must list at most 10 classes');
    else a.drugClasses.forEach((d, i) => { if (!isObj(d) || Object.keys(d).some(k => !['name', 'rxnorm'].includes(k)) || !isText(d.name) || !isList(d.rxnorm, 10) || !d.rxnorm.every(x => code(x, /^\d{1,10}$/))) bad(`drugClasses[${i}] must hold name and 1 to 10 RxNorm codes (digits)`); });
  }
}

function validateProfile(p, { templates = allTemplates() } = {}) {
  const errors = [], bad = m => errors.push(m);
  const only = (o, fields, where) => { for (const k of Object.keys(o)) if (!fields.includes(k)) bad(`${where} has a field that is not allowed: ${k}`); };
  if (!isObj(p)) return { ok: false, errors: ['a profile must be an object'] };
  only(p, ['key', 'title', 'template', 'summary', 'charts', 'drillCodes', 'generator', 'analytic'], 'profile');
  if (p.generator !== undefined) checkGenerator(p.generator, errors);
  if (p.analytic !== undefined) checkAnalytic(p.analytic, errors);
  if (typeof p.key !== 'string' || !KEY.test(p.key)) bad('key must be lower case letters, digits and hyphens');
  if (!isText(p.title)) bad('title is required');
  const t = templates.get(p.template);
  if (!t) bad('template must name a known template');
  const steps = new Set(t ? t.steps.map(s => s.analytic) : []);
  const inTemplate = (a, where) => { if (t && !steps.has(a)) bad(`${where}: ${a} is not a step of template ${p.template}`); };
  if (!isList(p.summary, 20)) bad('summary must be a list of 1 to 20 items');
  else {
    const seen = new Set();
    p.summary.forEach((item, i) => {
      const at = `summary[${i}]`;
      if (!isObj(item)) return bad(`${at} must be an object`);
      only(item, ['name', 'when', 'from'], at);
      if (!isText(item.name)) bad(`${at}.name is required`); else if (seen.has(item.name)) bad(`${at}.name repeats`); else seen.add(item.name);
      if (!isList(item.when, 20) || !item.when.every(isText)) bad(`${at}.when must list analytics`); else item.when.forEach(a => inTemplate(a, `${at}.when`));
      if (!isList(item.from, 10)) return bad(`${at}.from must list sources`);
      item.from.forEach((s, j) => {
        const src = `${at}.from[${j}]`;
        if (!isObj(s)) return bad(`${src} must be an object`);
        only(s, ['analytic', 'values', 'day'], src);
        if (!isText(s.analytic)) bad(`${src}.analytic is required`); else inTemplate(s.analytic, src);
        if (!isList(s.values, 4) || !s.values.every(isText)) bad(`${src}.values must list 1 to 4 column names`);
        if (s.day !== null && !isText(s.day)) bad(`${src}.day must be a column name or null`);
      });
    });
  }
  if (!isList(p.charts, 30)) bad('charts must be a list of 1 to 30 items');
  else {
    const seen = new Set();
    p.charts.forEach((c, i) => {
      const at = `charts[${i}]`;
      if (!isObj(c)) return bad(`${at} must be an object`);
      only(c, ['id', 'analytic', 'mode', 'chart', 'value', 'unit', 'pairedWith'], at);
      if (!isText(c.id) || !KEY.test(c.id)) bad(`${at}.id must be lower case letters, digits and hyphens`);
      if (!isText(c.analytic)) bad(`${at}.analytic is required`); else inTemplate(c.analytic, at);
      if (c.mode !== 'V2' && c.mode !== 'V4') bad(`${at}.mode must be V2 or V4 (V1 draws no chart)`);
      if (c.chart !== 'line' && c.chart !== 'bar') bad(`${at}.chart must be line or bar`);
      else if ((c.chart === 'line') !== (c.mode === 'V4')) bad(`${at}: a line chart needs V4 (dates) and a bar chart V2 (no dates)`);
      if (!isText(c.value)) bad(`${at}.value is required`);
      if (!isText(c.unit)) bad(`${at}.unit is required`);
      if (!isText(c.pairedWith) || !KEY.test(c.pairedWith)) bad(`${at}.pairedWith must name a table section`);
      else if (typeof c.id === 'string' && !c.id.startsWith(`${c.pairedWith}-chart`)) bad(`${at}.id must start with ${c.pairedWith}-chart`);
      const k = `${c.analytic}|${c.mode}|${c.id}`;
      if (seen.has(k)) bad(`${at} repeats`); else seen.add(k);
    });
  }
  if (!isList(p.drillCodes, 60)) bad('drillCodes must be a list of 1 to 60 items');
  else {
    const seen = new Set();
    p.drillCodes.forEach((c, i) => {
      const at = `drillCodes[${i}]`;
      if (!isObj(c)) return bad(`${at} must be an object`);
      only(c, ['analytic', 'resource', 'system', 'code', 'source'], at);
      if (!isText(c.analytic)) bad(`${at}.analytic is required`); else inTemplate(c.analytic, at);
      if (!['Observation', 'Condition', 'MedicationRequest', 'Procedure'].includes(c.resource)) bad(`${at}.resource is not a known record type`);
      if (!['LOINC', 'SNOMED CT', 'RxNorm'].includes(c.system)) bad(`${at}.system must be LOINC, SNOMED CT or RxNorm`);
      if (typeof c.code !== 'string' || !/^[0-9]{1,10}(-[0-9])?$/.test(c.code)) bad(`${at}.code must be digits (a LOINC code has one check digit)`);
      if (typeof c.source !== 'string' || !/^(terminology:[A-Z_]+\.[a-z0-9_]+|sql:[a-z0-9]+)$/.test(c.source)) bad(`${at}.source must be terminology:<TABLE>.<key> or sql:<key>`);
      const k = `${c.analytic}|${c.code}`;
      if (seen.has(k)) bad(`${at} repeats`); else seen.add(k);
    });
  }
  return { ok: errors.length === 0, errors };
}

// S3.10c2b: profiles installed from the Marketplace and switched ON are used too. Same checks as a file; an installed profile with a built-in key REPLACES
// that built-in only while it is on (off or removed: the built-in is back). A bad one is reported and left out, never thrown (a bad built-in file still throws).
// Left out and said: not valid; or its template already has another profile; or its template is not a built-in or an installed pathway that is on.
let activeInstalled = () => ({ pathways: [], profiles: [], problems: [] });
function setActive(fn) { activeInstalled = fn; }   // server.js: what the Marketplace installs make available (market-active.js)

let builtIn = null;
function loadBuiltIn() {
  if (builtIn) return builtIn;
  const templates = allTemplates(), seen = new Set();
  builtIn = readDir('profiles').map(({ file, data }) => {
    const v = validateProfile(data, { templates });
    if (!v.ok) throw new Error(`profile ${file} is not valid: ${v.errors[0]}`);
    if (`${data.key}.json` !== file || seen.has(data.template)) throw new Error(`profile ${file}: the file name must be the key, and each template has one profile`);
    seen.add(data.template); return data;
  });
  return builtIn;
}

// -> { profiles, errors: [{ file: 'marketplace:<key>', error }], templates: Map of the pathways they were checked against }
function loadProfilesChecked() {
  const a = activeInstalled(), errors = [];
  // S13.06c2: a built-in that was seeded as an installed item comes from its installed copy, or not at all when removed or off.
  const seeded = new Set(a.seeded || []);
  const profiles = loadBuiltIn().filter(p => !seeded.has(`profile|${p.key}`));
  for (const pr of a.problems || []) if (pr.kind !== 'pathway') errors.push({ file: `marketplace:${pr.id}`, error: pr.error });
  const templates = allTemplates();
  for (const k of [...templates.keys()]) if (seeded.has(`pathway|${k}`)) templates.delete(k);
  for (const t of a.pathways || []) if (isObj(t) && typeof t.key === 'string' && Array.isArray(t.steps)) templates.set(t.key, t);
  for (const p of a.profiles || []) {
    const bad = error => errors.push({ file: `marketplace:${isObj(p) && typeof p.key === 'string' ? p.key : 'unknown'}`, error });
    const v = validateProfile(p, { templates });
    if (!v.ok) { bad(v.errors[0]); continue; }
    const rival = profiles.find(x => x.template === p.template && x.key !== p.key);
    if (rival) { bad(`template ${p.template} already has the profile ${rival.key}`); continue; }
    const i = profiles.findIndex(x => x.key === p.key);
    if (i >= 0) profiles.splice(i, 1, p); else profiles.push(p);
  }
  return { profiles, errors, templates };
}

const loadProfiles = () => loadProfilesChecked().profiles;

// S13.06c3: the code analytics of a disease (case-ckd.js, case-dm-htn.js) are offered only while its profile is in use. A profile whose own pathway names
// a hidden analytic is not in use either, so the combined DM2 and HTN one goes when DM2 or HTN goes.
//   usable() -> { profiles, isHidden(analyticId) }
const GATES = [[/^ckd-/, 'ckd'], [/^dm2-htn-/, 'dm2-htn'], [/^dm2-/, 'dm2'], [/^htn-/, 'htn']];   // first match wins; the four built-in diseases
// S13.08c: an analytic made from a profile's `analytic` block (case-profile-analytic.js) is gated by that profile too. It is noted when built, so it stays
// hidden after its profile is removed or turned off, until the app restarts and does not build it any more.
const DATA_GATES = new Map();   // analytic id -> profile key
const noteDataAnalytic = (id, key) => { DATA_GATES.set(id, key); };
const gateOf = id => { const g = GATES.find(([re]) => re.test(id)); return g ? g[1] : DATA_GATES.get(id); };
function usable() {
  const { profiles: all, templates } = loadProfilesChecked();
  let profiles = all;
  for (;;) {
    const keys = new Set(profiles.map(p => p.key));
    const isHidden = id => { const k = gateOf(id); return k !== undefined && !keys.has(k); };
    const next = profiles.filter(p => !templates.get(p.template).steps.some(s => isHidden(s.analytic)));
    if (next.length === profiles.length) return { profiles, isHidden };
    profiles = next;
  }
}

module.exports = { validateProfile, loadProfiles, loadProfilesChecked, usable, setActive, noteDataAnalytic };

module.exports.selftest = () => {
  const assert = require('assert'), all = loadProfiles();
  assert.deepStrictEqual(all.map(p => p.key), ['ckd', 'dm2-htn', 'dm2', 'htn']);
  assert.ok(!validateProfile({ ...all[0], threshold: 7 }).ok);
  assert.ok(!validateProfile(null).ok);
  console.log('disease-profile selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
