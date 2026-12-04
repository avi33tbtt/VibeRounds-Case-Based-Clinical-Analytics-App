'use strict';
// Disease profile (tracker row IR12a; docs/REPORT-V2.md section 7). Pure data check: a profile says which template runs for a disease and which
// latest values its report summary lists. It holds no thresholds, goals or code: any field not named here is refused (CD-8).
//   profile = { key, title, template, summary: [{ name, when: [analytic], from: [{ analytic, values: [column], day: column | null }] }] }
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

function validateProfile(p, { templates = allTemplates() } = {}) {
  const errors = [], bad = m => errors.push(m);
  const only = (o, fields, where) => { for (const k of Object.keys(o)) if (!fields.includes(k)) bad(`${where} has a field that is not allowed: ${k}`); };
  if (!isObj(p)) return { ok: false, errors: ['a profile must be an object'] };
  only(p, ['key', 'title', 'template', 'summary'], 'profile');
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
  return { ok: errors.length === 0, errors };
}

function loadProfiles() {
  const templates = allTemplates(), seen = new Set();
  return readDir('profiles').map(({ file, data }) => {
    const v = validateProfile(data, { templates });
    if (!v.ok) throw new Error(`profile ${file} is not valid: ${v.errors[0]}`);
    if (`${data.key}.json` !== file || seen.has(data.template)) throw new Error(`profile ${file}: the file name must be the key, and each template has one profile`);
    seen.add(data.template); return data;
  });
}

module.exports = { validateProfile, loadProfiles };

module.exports.selftest = () => {
  const assert = require('assert'), all = loadProfiles();
  assert.deepStrictEqual(all.map(p => p.key), ['dm2-htn', 'dm2', 'htn']);
  assert.ok(!validateProfile({ ...all[0], threshold: 7 }).ok);
  assert.ok(!validateProfile(null).ok);
  console.log('disease-profile selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
