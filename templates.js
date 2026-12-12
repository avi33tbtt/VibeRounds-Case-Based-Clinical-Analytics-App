'use strict';
// Templates, part 1 (tracker row E1a): the template JSON shape and a pure validator. No database, no network, no code in a template.
// Plan section 7.1. A template is plain data:
//   { key, title, status, appliesWhen: { conditions: [text], minData: [kind] },
//     steps: [{ analytic, params, modes, optional }], layout: [{ step, title? }], narrative: [fixed sentence with {placeholders}] }
// The validator never runs anything and never changes its input; it returns { ok, errors }. Analytic ids and modes come from the
// case catalog (the same list the engine offers), so a template cannot name an analytic or a mode that does not exist.
//
// Self-test:  node templates.js --selftest

const STATUSES = ['starter', 'user', 'draft', 'reviewed'];
const DATA_KINDS = ['problems', 'drugs', 'allergies', 'labs', 'encounters', 'procedures', 'dates'];
const PLACEHOLDERS = ['caseCount', 'asOf', 'mode', 'stepsRun', 'stepsSkipped'];   // the only {names} a narrative sentence may use
const TOP_KEYS = ['key', 'title', 'status', 'appliesWhen', 'steps', 'layout', 'narrative'];
const LIMITS = { title: 120, condition: 60, conditions: 20, steps: 20, params: 2000, sentence: 400, narrative: 30 };
const KEY = /^[a-z0-9][a-z0-9-]{0,39}$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isText = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

// Templates run in V1, V2 and V4 only: V3 and V5 (enrichment) are offered by some analytics but template steps cannot use them yet, so they are left out here.
const TEMPLATE_MODES = ['v1', 'v2', 'v4'];
// Analytic id -> offered modes usable in a template, read from the case catalog (lazy, so this file loads on its own).
function knownAnalytics() {
  const { ANALYTICS } = require('./case-catalog'), { modesOf } = require('./case-analytics');
  return new Map([...ANALYTICS, ...require('./case-profile-analytic').analytics()].map(a => [a.id, modesOf(a).filter(m => TEMPLATE_MODES.includes(m))]));
}

// JSON data only: null, booleans, finite numbers, strings, arrays and plain objects; no functions, no cycles, no odd keys.
function jsonOnly(v, depth = 0) {
  if (depth > 6) return false;
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(x => jsonOnly(x, depth + 1));
  if (isObj(v)) return Object.keys(v).every(k => k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && jsonOnly(v[k], depth + 1));
  return false;
}

function validateTemplate(t, known = knownAnalytics()) {
  const errors = [], bad = m => errors.push(m);
  if (!isObj(t)) return { ok: false, errors: ['a template must be a plain JSON object'] };
  for (const k of Object.keys(t)) if (!TOP_KEYS.includes(k)) bad(`unknown field "${k}"`);
  for (const k of TOP_KEYS) if (!(k in t)) bad(`missing field "${k}"`);
  if ('key' in t && !(typeof t.key === 'string' && KEY.test(t.key))) bad('key must be 1 to 40 characters: lower-case letters, digits and "-", not starting with "-"');
  if ('title' in t && !isText(t.title, LIMITS.title)) bad(`title must be text of 1 to ${LIMITS.title} characters`);
  if ('status' in t && !STATUSES.includes(t.status)) bad(`status must be one of ${STATUSES.join(', ')}`);

  if ('appliesWhen' in t) {
    const a = t.appliesWhen;
    if (!isObj(a)) bad('appliesWhen must be an object with conditions and minData');
    else {
      for (const k of Object.keys(a)) if (!['conditions', 'minData'].includes(k)) bad(`appliesWhen: unknown field "${k}"`);
      if (!Array.isArray(a.conditions) || a.conditions.length > LIMITS.conditions || !a.conditions.every(c => isText(c, LIMITS.condition))) bad(`appliesWhen.conditions must be a list of up to ${LIMITS.conditions} texts of 1 to ${LIMITS.condition} characters (it may be empty)`);
      if (!Array.isArray(a.minData) || !a.minData.every(d => DATA_KINDS.includes(d)) || new Set(a.minData).size !== a.minData.length) bad(`appliesWhen.minData must be a list of distinct kinds from ${DATA_KINDS.join(', ')} (it may be empty)`);
    }
  }

  let nSteps = 0;
  if ('steps' in t) {
    if (!Array.isArray(t.steps) || t.steps.length < 1 || t.steps.length > LIMITS.steps) bad(`steps must be a list of 1 to ${LIMITS.steps} steps`);
    else {
      nSteps = t.steps.length;
      t.steps.forEach((s, i) => {
        const at = `step ${i + 1}`;
        if (!isObj(s)) return bad(`${at} must be an object`);
        for (const k of Object.keys(s)) if (!['analytic', 'params', 'modes', 'optional'].includes(k)) bad(`${at}: unknown field "${k}"`);
        const offered = typeof s.analytic === 'string' ? known.get(s.analytic) : undefined;
        if (!offered) bad(`${at}: analytic "${typeof s.analytic === 'string' ? s.analytic.slice(0, 60) : s.analytic}" is not in the catalog`);
        if (!isObj(s.params) || !jsonOnly(s.params) || JSON.stringify(s.params).length > LIMITS.params) bad(`${at}: params must be a plain JSON object of at most ${LIMITS.params} characters`);
        if (!Array.isArray(s.modes) || s.modes.length < 1 || new Set(s.modes).size !== s.modes.length) bad(`${at}: modes must be a list of 1 or more distinct modes`);
        else for (const m of s.modes) if (!['v1', 'v2', 'v4'].includes(m)) bad(`${at}: mode "${String(m).slice(0, 20)}" is not a mode (v1, v2 or v4)`); else if (offered && !offered.includes(m)) bad(`${at}: ${s.analytic} is not offered in ${m}`);
        if (typeof s.optional !== 'boolean') bad(`${at}: optional must be true or false`);
      });
    }
  }

  if ('layout' in t) {
    if (!Array.isArray(t.layout) || t.layout.length > LIMITS.steps) bad(`layout must be a list of at most ${LIMITS.steps} items`);
    else t.layout.forEach((l, i) => {
      if (!isObj(l)) return bad(`layout item ${i + 1} must be an object`);
      for (const k of Object.keys(l)) if (!['step', 'title'].includes(k)) bad(`layout item ${i + 1}: unknown field "${k}"`);
      if (!Number.isInteger(l.step) || l.step < 0 || l.step >= nSteps) bad(`layout item ${i + 1}: step must be a whole number from 0 to ${Math.max(nSteps - 1, 0)} (the step's position, counting from 0)`);
      if ('title' in l && !isText(l.title, LIMITS.title)) bad(`layout item ${i + 1}: title must be text of 1 to ${LIMITS.title} characters`);
    });
  }

  if ('narrative' in t) {
    if (!Array.isArray(t.narrative) || t.narrative.length > LIMITS.narrative) bad(`narrative must be a list of at most ${LIMITS.narrative} sentences`);
    else t.narrative.forEach((s, i) => {
      if (!isText(s, LIMITS.sentence)) return bad(`narrative sentence ${i + 1} must be text of 1 to ${LIMITS.sentence} characters`);
      if (/[<>]|\$\{|\{\{|\}\}/.test(s)) bad(`narrative sentence ${i + 1} may not contain <, >, \${ or doubled braces`);
      for (const m of s.matchAll(/\{([^{}]*)\}/g)) if (!PLACEHOLDERS.includes(m[1])) bad(`narrative sentence ${i + 1}: {${m[1].slice(0, 30)}} is not a placeholder (${PLACEHOLDERS.join(', ')})`);
      if (/[{}]/.test(s.replace(/\{[^{}]*\}/g, ''))) bad(`narrative sentence ${i + 1} has an unmatched brace`);
    });
  }
  return { ok: errors.length === 0, errors };
}

// ---- E1b: matcher and deterministic suggestion ----
// The facts about a case are given in, never read here:  { conditions: [text], data: { problems: n, drugs: n, ... } }
//   conditions  names of the case's conditions (the caller takes them from the problem list analytic, which already leaves out negated mentions)
//   data        how many records of each kind the case has (whole numbers; a kind left out counts as 0)
// A template applies when (it names no condition, or at least one of its conditions is found in the case's conditions) AND every minData kind has at least 1 record.
// A condition is found when its words appear in a case condition as whole words ("diabetes" is found in "Type 2 diabetes mellitus", not in "prediabetes").
// Suggestion order: most conditions matched first, then templates that need more kinds of data, then key (generic ones have no match, so they come last) (a to z). Same input, same order.
const FACT_LIMITS = { conditions: 200, text: 200, templates: 200 };
const norm = s => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
const hasWords = (hay, term) => new RegExp('(^|[^a-z0-9])' + norm(term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])').test(norm(hay));

function checkFacts(f) {
  const errors = [];
  if (!isObj(f)) return { ok: false, errors: ['facts must be a plain object'] };
  for (const k of Object.keys(f)) if (!['conditions', 'data'].includes(k)) errors.push(`facts: unknown field "${k}"`);
  if (!Array.isArray(f.conditions) || f.conditions.length > FACT_LIMITS.conditions || !f.conditions.every(c => isText(c, FACT_LIMITS.text))) errors.push(`facts.conditions must be a list of up to ${FACT_LIMITS.conditions} texts of 1 to ${FACT_LIMITS.text} characters`);
  if (!isObj(f.data)) errors.push('facts.data must be an object of counts');
  else for (const [k, v] of Object.entries(f.data)) { if (!DATA_KINDS.includes(k)) errors.push(`facts.data: "${k.slice(0, 30)}" is not a data kind`); else if (!Number.isInteger(v) || v < 0) errors.push(`facts.data.${k} must be a whole number of 0 or more`); }
  return { ok: errors.length === 0, errors };
}

// One template against one case. Returns { matches, generic, matched: [template conditions found], missingData: [kinds with no records], reasons: [text] }.
function matchTemplate(t, facts, known = knownAnalytics()) {
  const v = validateTemplate(t, known); if (!v.ok) throw new TypeError('invalid template: ' + v.errors[0]);
  const c = checkFacts(facts); if (!c.ok) throw new TypeError('invalid facts: ' + c.errors[0]);
  const { conditions, minData } = t.appliesWhen, generic = conditions.length === 0;
  const matched = conditions.filter(w => facts.conditions.some(h => hasWords(h, w)));
  const missingData = minData.filter(k => !(facts.data[k] > 0)), reasons = [];
  if (generic) reasons.push('names no condition, so it applies to any case');
  else if (matched.length) reasons.push(`condition found: ${matched.join(', ')}`); else reasons.push(`none of its conditions (${conditions.join(', ')}) is in the case`);
  if (missingData.length) reasons.push(`no records of: ${missingData.join(', ')}`);
  return { matches: (generic || matched.length > 0) && missingData.length === 0, generic, matched, missingData, reasons };
}

// Many templates against one case. A draft never runs, so it is never suggested. Returns { suggestions: [...in order], notSuggested: [{ key, reasons }] }.
function suggestTemplates(templates, facts, known = knownAnalytics()) {
  if (!Array.isArray(templates) || templates.length > FACT_LIMITS.templates) throw new TypeError(`templates must be a list of at most ${FACT_LIMITS.templates}`);
  const c = checkFacts(facts); if (!c.ok) throw new TypeError('invalid facts: ' + c.errors[0]);
  const seen = new Set(), ok = [], notSuggested = [];
  for (const t of templates) {
    const v = validateTemplate(t, known), key = isObj(t) && typeof t.key === 'string' ? t.key.slice(0, 40) : '(no key)';
    if (!v.ok) { notSuggested.push({ key, reasons: ['invalid template: ' + v.errors[0]] }); continue; }
    if (seen.has(t.key)) { notSuggested.push({ key, reasons: ['another template has the same key'] }); continue; }
    seen.add(t.key);
    if (t.status === 'draft') { notSuggested.push({ key, reasons: ['a draft cannot run until a person marks it reviewed'] }); continue; }
    const m = matchTemplate(t, facts, known);
    if (!m.matches) notSuggested.push({ key, reasons: m.reasons }); else ok.push({ key: t.key, title: t.title, status: t.status, generic: m.generic, matched: m.matched, needs: t.appliesWhen.minData.length, reasons: m.reasons });
  }
  const suggestions = ok.sort((a, b) => b.matched.length - a.matched.length || b.needs - a.needs || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  notSuggested.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { suggestions, notSuggested };
}

module.exports = { validateTemplate, knownAnalytics, checkFacts, matchTemplate, suggestTemplates, STATUSES, DATA_KINDS, PLACEHOLDERS, LIMITS, FACT_LIMITS };

module.exports.selftest = () => {
  const assert = require('assert'), known = new Map([['problem-list', ['v1', 'v2', 'v4']], ['case-pathway', ['v4']]]);
  const ok = () => ({ key: 'generic', title: 'Generic case review', status: 'starter', appliesWhen: { conditions: [], minData: ['problems'] },
    steps: [{ analytic: 'problem-list', params: {}, modes: ['v2', 'v4'], optional: false }, { analytic: 'case-pathway', params: {}, modes: ['v4'], optional: true }],
    layout: [{ step: 0, title: 'Problems' }, { step: 1 }], narrative: ['{stepsRun} steps ran for {caseCount} case(s) in {mode}; {stepsSkipped} were skipped.'] });
  assert.deepStrictEqual(validateTemplate(ok(), known), { ok: true, errors: [] });
  const t = ok(); t.steps[1].modes = ['v2']; assert.match(validateTemplate(t, known).errors.join(), /case-pathway is not offered in v2/);
  const u = ok(); u.steps[0].analytic = 'nope'; assert.match(validateTemplate(u, known).errors.join(), /not in the catalog/);
  const facts = { conditions: ['Type 2 diabetes mellitus'], data: { problems: 3 } };
  assert.strictEqual(matchTemplate(ok(), facts, known).matches, true);
  const d = ok(); d.key = 'diabetes'; d.appliesWhen.conditions = ['diabetes'];
  assert.deepStrictEqual(suggestTemplates([ok(), d], facts, known).suggestions.map(s => s.key), ['diabetes', 'generic']);
  assert.strictEqual(matchTemplate(d, { conditions: ['Prediabetes'], data: { problems: 1 } }, known).matches, false);
  console.log('templates selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
