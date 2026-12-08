'use strict';
// Row C10: the Reference ranges tab (list + create). Static checks on the page; no browser.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const section = html.slice(html.indexOf('<!-- BEGIN:ranges -->'), html.indexOf('<!-- END:ranges -->'));
const script = section.slice(section.indexOf('<script id="refranges-ui">'));

test('the tab has its form, demo switch and table, and sits between Report and Audit log', () => {
  const b = [...html.matchAll(/<button role="tab" data-tab="([a-z]+)"/g)].map(m => m[1]);
  assert.strictEqual(b[b.indexOf('ranges') - 1], 'report'); assert.strictEqual(b[b.indexOf('ranges') + 1], 'audit');
  for (const id of ['rrCode', 'rrUnit', 'rrSex', 'rrAgeMin', 'rrAgeMax', 'rrLow', 'rrHigh', 'rrNote', 'rrBy', 'rrAdd', 'rrDemo', 'rrTable', 'rrBody']) assert.ok(section.includes(`id="${id}"`), id);
  assert.match(section, /<th scope="col">Applies to<\/th>/); assert.match(section, /not clinician reviewed/);
});

test('the script uses only the range routes, writes text only and keeps nothing in the browser', () => {
  assert.ok(script.length > 200);
  assert.deepStrictEqual([...new Set([...script.matchAll(/api\('(\/api\/[a-z-]+(?:\/[a-z]+)?)'/g)].map(m => m[1]))].sort(), ['/api/lab-ranges', '/api/lab-ranges/import', '/api/lab-ranges/settings']);
  assert.ok(!/innerHTML|insertAdjacentHTML|localStorage|sessionStorage|eval\(/.test(script));
  assert.match(script, /useDemo: on/); assert.match(script, /not clinician reviewed \(no reviewer name\)/);
});

test('the form body matches what POST /api/lab-ranges accepts', () => {
  const { parseBody } = require('../range-routes');
  const p = parseBody({ code: '718-7', unit: 'g/dL', sex: 'F', ageMin: 18, ageMax: null, low: 12, high: 15.5, note: null, reviewedBy: null });
  assert.strictEqual(p.ok, true, p.error); assert.deepStrictEqual([p.value.sex, p.value.ageMin], ['F', 18]);
  assert.strictEqual(parseBody({ code: '718-7', unit: null, sex: 'F', ageMin: null, ageMax: null, low: 1, high: 2 }).ok, false, 'a sex needs a unit');
  for (const k of ['code', 'unit', 'sex', 'ageMin', 'ageMax', 'low', 'high', 'note', 'reviewedBy']) assert.ok(script.includes(k + ':') || script.includes(k + ' '), k + ' is sent');
});

test('C11: edit, delete or reset, override, unit suggestions and the 409 message are wired', () => {
  for (const id of ['rrCancel', 'rrUnits', 'rrUnitMsg']) assert.ok(section.includes(`id="${id}"`), id);
  assert.match(script, /method: 'DELETE'/); assert.match(script, /payload\.id = editId/); assert.match(script, /Reset to default/); assert.match(script, /'Override'/);
  assert.match(script, /\/api\/lab-units\?code=' \+ encodeURIComponent\(code\)/); assert.match(script, /e\.status === 409/); assert.match(script, /\[A-Za-z0-9\._:-\]\{1,100\}/);
  assert.deepStrictEqual([...new Set([...script.matchAll(/api\('(\/api\/[a-z-]+)/g)].map(m => m[1]))].sort(), ['/api/lab-ranges', '/api/lab-units']);
});
