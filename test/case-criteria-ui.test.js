'use strict';
// Row L8: criteria check UI (index.html, workspace section). Written, not run.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const ws = html.slice(html.indexOf('<!-- BEGIN:workspace -->'), html.indexOf('<!-- END:workspace -->'));
const fold = ws.slice(ws.indexOf('<details id="wsCriteria"'), ws.indexOf('</details>', ws.indexOf('<details id="wsCriteria"')));
const js = ws.slice(ws.indexOf('<script id="ui-criteria">'), ws.indexOf('</script>', ws.indexOf('<script id="ui-criteria">')));

test('the fold and its script sit inside the workspace section, once each', () => {
  assert.ok(fold.length > 200 && js.length > 500);
  assert.strictEqual((html.match(/id="wsCriteria"/g) || []).length, 1);
  assert.strictEqual((html.match(/id="ui-criteria"/g) || []).length, 1);
  for (const id of ['crJoin', 'crAsOf', 'crAdd', 'crRun', 'crRows', 'crMsg', 'crTable', 'crBody']) assert.ok(fold.includes('id="' + id + '"'), id);
});

test('it calls the L7 route with the basket and a model, and no more than the allowed methods', () => {
  assert.ok(js.includes("api('/api/case-criteria', { method: 'POST', body })"));
  assert.ok(js.includes('cases: basket().slice(), model: model()'));
  assert.ok(js.includes("const MODES = ['v1', 'v2', 'v4']") || js.includes("MODES = ['v1', 'v2', 'v4']"));
});

test('AND / OR on the top group, NOT as a wrapper, at most 8 conditions', () => {
  assert.ok(fold.includes('value="and"') && fold.includes('value="or"'));
  assert.ok(js.includes("op: 'not', children: [leaf]") && js.includes('MAXROWS = 8'));
});

test('each case shows its result and the failing condition by name', () => {
  assert.ok(js.includes('Meets the criteria') && js.includes('Does not meet the criteria') && js.includes('c.failing.map'));
  assert.ok(fold.includes('Condition not met'));
});

test('exact codes only, labelled; page text is set with textContent, never innerHTML', () => {
  assert.ok(fold.includes('Exact codes only') && fold.includes('not for clinical use'));
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(js));
  assert.ok(!/localStorage|sessionStorage/.test(js));
});

test('a failed check shows a short note and hides the old table', () => {
  assert.ok(js.includes("'The check did not run: ' + e.message") && js.includes("$('crOut').hidden = true"));
});

test('row L9a: a time relation in V4 only, event conditions only, anchor never NOT-ed or itself timed', () => {
  assert.ok(js.includes("mode() === 'v4' && timed(r)") && js.includes("leaf.time = { rel: r.rel.value, anchor: r.anchor.value }"));
  assert.ok(js.includes("['within_days', 'within N days of'], ['after', 'after'], ['before', 'before']"));
  assert.ok(js.includes("a !== r && timed(a) && !a.not.checked && !a.rel.value"));
  assert.ok(js.includes("r.block.value !== 'demographic' && r.block.value !== 'allergy'"));
  assert.ok(js.includes('function timeText(r)') && !/innerHTML/.test(js));
});

test('row L9c: save, load and delete use the L9b routes; rows are rebuilt from the model; text via textContent', () => {
  for (const id of ['crSaved', 'crLoad', 'crDelete', 'crName', 'crSave']) assert.ok(fold.includes('id="' + id + '"'), id);
  assert.ok(js.includes("api('/api/case-checks', { method: 'POST', body: { name, model: model() } })"));
  assert.ok(js.includes("api('/api/case-checks/' + encodeURIComponent(id))") && js.includes("{ method: 'DELETE' }"));
  assert.ok(js.includes('function fromModel(m)') && js.includes('byId[leaf.time.anchor]') && js.includes("kid.op === 'not'"));
  assert.ok(js.includes("window.confirm('Delete this saved check?')"));
  assert.ok(js.includes('It was saved for ') && !/innerHTML/.test(js) && !/localStorage|sessionStorage/.test(js));
});
