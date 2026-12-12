'use strict';
// Reads the shared DM2/HTN rule pack (market-copy/shared/dm2-htn.rules.json) so the case engine's thresholds come from the same file as the Cohort app's.
// Only values the pack holds are read here. Case-only values (trend, screening windows) stay in case-dm-htn.js.
// PROTOTYPE. Every value in the pack is a demo value, not reviewed by a clinician.
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, 'market-copy', 'shared', 'dm2-htn.rules.json');
let pack;
function load() {
  if (pack) return pack;
  try { pack = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { throw new Error('Shared rule pack cannot be read (' + FILE + '): ' + e.message); }
  if (!pack.diseases || !pack.diseases.dm2) throw new Error('Shared rule pack has no dm2 section.');
  return pack;
}
// One number from a disease's thresholds. A missing key is an error, never a silent default.
function value(disease, key) {
  const t = load().diseases[disease] && load().diseases[disease].thresholds, e = t && t[key];
  if (!e || typeof e.value !== 'number') throw new Error(`Shared rule pack: ${disease}.${key} is missing or not a number.`);
  return e.value;
}
module.exports = { load, value, FILE };
