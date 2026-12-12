'use strict';
// Check a case file (S3.08a, program/CONNECTOME_SLICES.md in the EMR repo). Pure: no database, no network, no clock, nothing stored or logged from the file.
//   checkCase(bundle, { demo }) -> { format, status, noMatchingProfile, profiles, suggestions, matchedElements }
// One FHIR Bundle in (one patient; extractBundle throws an error with a `code` for anything else). Out: which installed profiles suit the data (and the template each
// one runs), what is matched and missing, and which elements to look for next. The matcher and the slices are byte copies from VCC (connectome/PROVENANCE.json);
// this file only reads the installed profiles and puts the answers together. Draft relations are hidden unless demo is true and then labelled draft.
// Self-test: node --test test/slice-check.test.js

const fs = require('fs');
const path = require('path');
const { extractBundle } = require('./connectome/fhir/extract');
const { mergeSlices, validateSlice } = require('./connectome/connectome/slice');
const { match, matchSpecs } = require('./connectome/connectome/matcher');

const FORMAT = 'case-slice-check/1';
const read = dir => fs.readdirSync(path.join(__dirname, dir)).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(fs.readFileSync(path.join(__dirname, dir, f), 'utf8')));

let cache = null;
// A profile slice is installed when its package is case.profile.<key> of a profile in use (disease-profile.js usable()). The module slice has no profile and is always installed.
function installed() {
  // S13.06c3: the profiles in use now (built-in, or installed and on), not the files; the merge is kept until that set changes.
  const profiles = new Map(require('./disease-profile').usable().profiles.map(p => [p.key, { key: p.key, title: p.title, template: p.template }]));
  const stamp = JSON.stringify([...profiles.values()]);
  if (cache && cache.stamp === stamp) return cache;
  const slices = read('connectome/slices').filter(s => {
    const m = /^case\.profile\.(.+)$/.exec(s.package.id);
    return !m || profiles.has(m[1]);
  });
  for (const s of slices) { const v = validateSlice(s); if (!v.ok) throw new Error(`slice ${s.id}: ${v.errors[0]}`); }
  const merged = mergeSlices(slices);
  if (merged.conflicts.length) throw new Error(`slice conflict: ${merged.conflicts[0].kind} ${merged.conflicts[0].key}`);
  return (cache = { stamp, profiles, merged });
}

function checkCase(bundle, opts = {}) {
  const demo = opts.demo === true;
  const { profiles, merged } = installed();
  const items = extractBundle(bundle).items;
  const sp = matchSpecs(merged, items, { demo });
  const m = match(merged, items, { demo });
  const list = sp.specs.map(x => {
    const key = x.spec.replace(/^case\.profile\./, '');
    const p = profiles.get(key);
    return { key, title: p.title, template: p.template, fit: x.fit, matched: x.matched, missing: x.missing, draft: x.draft };
  });
  return {
    format: FORMAT, demo,
    status: sp.status,
    noMatchingProfile: sp.status === 'no-matching-profile',
    profiles: list,
    suggestions: m.results.map(r => ({ kind: r.kind, target: r.target, missing: r.missing, draft: r.draft })),
    matchedElements: sp.matchedElements
  };
}

module.exports = { FORMAT, checkCase };
