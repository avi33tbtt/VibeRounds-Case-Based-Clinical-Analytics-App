'use strict';
// Checks for UI tasks U09 and U10 (busy bar, cancel). Fake timers and a tiny fake DOM; no browser.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.match(/<script id="ui-busy">([\s\S]*?)<\/script>/)[1];

function run() {
  const hidden = new Set(['hidden']);
  const els = { busyBar: { classList: { toggle(c, on) { if (on) hidden.add(c); else hidden.delete(c); } } }, busyLabel: { textContent: '' }, busyTime: { textContent: '' } };
  const off = new Set(['hidden']);
  els.busyCancel = { classList: { toggle(c, on) { if (on) off.add(c); else off.delete(c); } }, addEventListener(type, f) { els.busyCancel.click = f; } };
  const t = { now: 0, id: 0, jobs: new Map() };
  const add = (f, ms, every) => { t.jobs.set(++t.id, { f, at: t.now + ms, ms, every }); return t.id; };
  const sb = { AbortController, document: { getElementById: id => els[id] }, Date: { now: () => t.now }, setTimeout: (f, ms) => add(f, ms), setInterval: (f, ms) => add(f, ms, true),
    clearTimeout: id => t.jobs.delete(id), clearInterval: id => t.jobs.delete(id) };
  vm.runInNewContext(script, sb);
  const advance = ms => { for (const end = t.now + ms; t.now < end;) { t.now += 100; for (const [id, j] of t.jobs) if (j.at <= t.now) { if (j.every) j.at += j.ms; else t.jobs.delete(id); j.f(); } } };
  return { busy: sb.uiBusy, els, t, advance, shown: () => !hidden.has('hidden'), canShown: () => !off.has('hidden') };
}

test('a quick request never shows the bar', () => {
  const r = run(), stop = r.busy('/api/db-info');
  r.advance(600); stop(); r.advance(1000);
  assert.strictEqual(r.shown(), false);
  assert.strictEqual(r.t.jobs.size, 0);
});

test('a slow request shows a label and elapsed time, then clears', () => {
  const r = run(), stop = r.busy('/api/import-fhir');
  r.advance(700);
  assert.strictEqual(r.shown(), true);
  assert.strictEqual(r.els.busyLabel.textContent, 'Importing data...');
  r.advance(2000);
  assert.strictEqual(r.els.busyTime.textContent, '2 s');
  stop();
  assert.strictEqual(r.shown(), false);
  assert.strictEqual(r.t.jobs.size, 0, 'no timer left');
});

test('the bar stays while another slow request is still open', () => {
  const r = run(), a = r.busy('/api/explorer/patients'), b = r.busy('/api/unknown');
  r.advance(800); a();
  assert.strictEqual(r.shown(), true);
  assert.strictEqual(r.els.busyLabel.textContent, 'Working...');
  b();
  assert.strictEqual(r.shown(), false);
});

test('api() starts and stops the bar, also when the request fails', () => {
  assert.match(html, /const stop = typeof uiBusy === 'function' \? uiBusy\(path, init\.method\) : null;/);
  assert.match(html, /finally \{ if \(stop\) stop\(\); \}/);
});

test('Cancel aborts a slow read', () => {
  const r = run(), stop = r.busy('/api/explorer/patients', 'POST');
  r.advance(800);
  assert.strictEqual(r.canShown(), true);
  r.els.busyCancel.click();
  assert.strictEqual(stop.signal.aborted, true);
  stop();
  assert.strictEqual(r.shown(), false);
});

test('imports, writes, AI calls and FHIR server jobs get no Cancel', () => {
  for (const [p, m] of [['/api/import-fhir', 'POST'], ['/api/init-schema', 'POST'], ['/api/cases', 'POST'], ['/api/enrichment/accept', 'POST'], ['/api/ehr/jobs/1', 'GET'], ['/api/templates/user/x', 'DELETE']]) {
    const r = run(), stop = r.busy(p, m);
    r.advance(800);
    assert.strictEqual(stop.signal, undefined, p);
    assert.strictEqual(r.canShown(), false, p);
    stop();
  }
});
