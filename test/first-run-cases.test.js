'use strict';
// Row U3.3c2: the first-run card on the Cases list. Fake fetch, jsdom, no database.
// Prototype. Synthetic data only. Not for clinical use.
const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { pageHtml } = require('./html');

async function page(fetchImpl) {
  const dom = new JSDOM(pageHtml(), { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/',
    beforeParse(w) { w.fetch = fetchImpl || (async () => ({ status: 401, json: async () => ({}) })); w.confirm = () => true; } });
  await new Promise((r) => setTimeout(r, 150));
  return dom.window;
}
const list = (w) => w.document.getElementById('caseList');
const card = (w) => list(w).querySelector('.first-run');
const as = (w, perms) => w.eval(`Srv.user = ${JSON.stringify({ username: 'u', role: 'x', perms })}`);

test('empty list: the old sentence and the card (local mode: New case)', async () => {
  const w = await page();
  w.eval('CASES = []; renderCases()');
  assert.match(list(w).textContent, /^No cases\./);
  assert.ok(card(w));
  const b = card(w).querySelector('button');
  assert.equal(b.getAttribute('data-act'), 'newCase');
  assert.equal(b.textContent, 'New case');
});

test('not shown when a search hides rows or when cases exist', async () => {
  const w = await page();
  w.eval('CASES = []; document.getElementById("caseQ").value = "zzz"; renderCases()');
  assert.match(list(w).textContent, /No cases\./);
  assert.equal(card(w), null);
  w.eval('document.getElementById("caseQ").value = ""; newCase(); renderCases()');
  assert.equal(card(w), null);
  assert.ok(list(w).querySelector('.item'));
});

test('signed in: Open a case from Patients (goPatients) and the admin sample note', async () => {
  const w = await page();
  as(w, ['cases:write']);
  w.eval('CASES = []; renderCases()');
  assert.equal(card(w).querySelector('button').getAttribute('data-act'), 'goPatients');
  assert.ok(!/Load the sample/.test(card(w).textContent));
  as(w, ['cases:write', 'sample:load']);
  w.eval('renderCases()');
  assert.match(card(w).textContent, /Load the sample \(synthetic\)/);
  as(w, ['cases:read']);
  w.eval('renderCases()');
  assert.equal(card(w).querySelector('button'), null);
  assert.match(card(w).textContent, /Your role cannot open cases\./);
});

test('a click on the button goes through the ACT table to the Patients tab', async () => {
  const w = await page();
  as(w, ['cases:write']);
  w.eval('CASES = []; renderCases()');
  card(w).querySelector('button').click();
  assert.ok(w.document.querySelector('[data-t=patients]').classList.contains('on'));
});

test('on a server the card waits for the load, then shows if no case came back', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = await page(async (u) => {
    if (u === '/api/me') return { status: 401, json: async () => ({}) };
    await gate;
    return { status: 200, json: async () => ({ patients: [] }) };
  });
  as(w, ['cases:write']);
  w.eval('CASES = []');
  const p = w.eval('casesShow()');
  assert.equal(card(w), null, 'no card while loading');
  release();
  await p;
  assert.ok(card(w), 'card after the load');
});

test('hostile text in the search box stays text', async () => {
  const w = await page();
  w.eval('CASES = []; document.getElementById("caseQ").value = "<img src=x onerror=alert(1)>"; renderCases()');
  assert.equal(list(w).querySelector('img'), null);
  assert.equal(card(w), null);
});
