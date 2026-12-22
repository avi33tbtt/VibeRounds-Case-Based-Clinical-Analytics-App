'use strict';
// For the page tests: the one allowed use of browser storage is the AI master switch, a single on/off flag (no case data). This checks that
// the switch does only that and returns the page without it, so "no browser storage" still holds for everything else.
const assert = require('node:assert');
const GATE = /<script>\n\/\/ AI master switch[\s\S]*?<\/script>/;

module.exports = function withoutAiGate(html) {
  const found = html.match(GATE);
  assert.ok(found, 'the AI master switch script is in the page');
  const gate = found[0];
  assert.match(gate, /var KEY = 'vr_ai_enabled';/);
  const uses = gate.match(/\w*[sS]torage(\.\w+\([^)]*\))?/g) || [];
  assert.deepStrictEqual(uses.filter(u => u.includes('(')).sort(), ["localStorage.getItem(KEY)", "localStorage.removeItem(KEY)", "localStorage.setItem(KEY, '1')"]);
  assert.doesNotMatch(gate, /sessionStorage|indexedDB|innerHTML|fetch\(/);
  return html.replace(GATE, '');
};
