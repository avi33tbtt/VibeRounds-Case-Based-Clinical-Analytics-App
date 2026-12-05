'use strict';
// IMPROVE_PLAN T12 to T14: presets, connection test, patient source, login types, search settings. Fake DOM.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const index = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(x => x.includes('/api/ehr/fetch'));
const INFO = { baseUrl: 'https://a.example/fhir', resources: ['Condition', 'Observation'], maxPatients: 2000,
  presets: [{ id: 'epic', name: 'Epic', baseUrl: 'https://e.example/r4', auth: 'private_key_jwt', source: 'ids', queryProfile: 'strict', note: 'Register first.' }] };

async function boot() {
  const els = {}, calls = [];
  const mk = () => { const cls = new Set(); return { value: '', textContent: '', className: '', checked: false, disabled: false, files: [], children: [], on: {}, cls,
    classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)) }, appendChild(c) { this.children.push(c); }, addEventListener(t, f) { this.on[t] = f; } }; };
  const $ = id => els[id] || (els[id] = mk());
  let ready;
  const sb = { $, document: { createElement: mk, createTextNode: t => ({ t }), addEventListener: (t, f) => { ready = f; } }, setTimeout,
    api: async (p, o) => { calls.push([p, o]);
      if (p === '/api/ehr/info') return INFO;
      if (p === '/api/ehr/test') return { host: 'a.example', fhirVersion: '4.0.1', listPatients: false };
      if (p === '/api/ehr/fetch') return { jobId: 'j' };
      return { job: { status: 'done', phase: 'done', patientsDone: 2, patientsTotal: 2, imported: 3, errors: ['one problem'], resources: { Condition: 3 } } }; } };
  vm.runInNewContext(script, sb);
  ready();
  await new Promise(r => setImmediate(r));
  $('ehrCount').value = '5'; $('impBatch').value = 'b'; $('impPw').value = 'pw'; $('impAttest').checked = true;
  return { $, calls, fetches: () => calls.filter(c => c[0] === '/api/ehr/fetch') };
}

test('a preset fills the form, shows its note and the matching fields', async () => {
  const t = await boot();
  t.$('ehrPreset').value = 'epic'; t.$('ehrPreset').on.change();
  assert.strictEqual(t.$('ehrUrl').value, 'https://e.example/r4');
  assert.strictEqual(t.$('ehrNote').textContent, 'Register first.');
  assert.ok(!t.$('ehrAuthKey').cls.has('hidden'));
  assert.ok(t.$('ehrAuthBearer').cls.has('hidden'));
  assert.ok(!t.$('ehrSrcIds').cls.has('hidden'));
  assert.strictEqual(t.$('ehrProfile').value, 'strict');
});

test('Test connection reports the server', async () => {
  const t = await boot();
  await t.$('ehrTest').on.click();
  assert.match(t.$('ehrTestMsg').textContent, /Connected to a\.example: FHIR 4\.0\.1.*cannot be listed/);
});

test('Fetch sends login, source and searches, clears secrets and shows progress', async () => {
  const t = await boot();
  t.$('ehrAuth').value = 'bearer'; t.$('ehrToken').value = 'tok';
  t.$('ehrSrc').value = 'group'; t.$('ehrGroup').value = 'g1';
  t.$('ehrOverrides').value = '{"Observation":[{"category":"laboratory"}]}';
  await t.$('ehrGo').on.click();
  await new Promise(r => setImmediate(r));
  const body = JSON.parse(JSON.stringify(t.fetches()[0][1].body));
  assert.deepStrictEqual(body.connection.auth, { type: 'bearer', token: 'tok' });
  assert.deepStrictEqual(body.source, { type: 'group', groupId: 'g1' });
  assert.deepStrictEqual(body.queryOverrides, { Observation: [{ category: 'laboratory' }] });
  assert.strictEqual(t.$('ehrToken').value, '');
  assert.strictEqual(t.$('ehrBar').value, 2);
  assert.strictEqual(t.$('ehrErrors').children[0].textContent, 'one problem');
});

test('bad overrides and bad header lines send nothing and do not repeat the secret', async () => {
  const t = await boot();
  t.$('ehrOverrides').value = '{';
  await t.$('ehrGo').on.click();
  assert.match(t.$('ehrMsg').textContent, /not valid JSON/);
  t.$('ehrOverrides').value = ''; t.$('ehrAuth').value = 'headers'; t.$('ehrHeaders').value = 'topsecret';
  await t.$('ehrGo').on.click();
  assert.match(t.$('ehrMsg').textContent, /Header line 1/);
  assert.doesNotMatch(t.$('ehrMsg').textContent, /topsecret/);
  assert.strictEqual(t.fetches().length, 0);
});

test('secret fields are masked', () => {
  for (const id of ['ehrToken', 'ehrUserPw', 'ehrSecret']) assert.match(index, new RegExp(`id="${id}" type="password"`));
  for (const id of ['ehrKey', 'ehrHeaders']) assert.match(index, new RegExp(`id="${id}" class="secret"`));
});
