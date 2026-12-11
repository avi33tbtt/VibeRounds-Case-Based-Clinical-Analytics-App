// Check a case file, screen (S3.08c). Card at the top of the Import tab: choose one EMR case file (a FHIR Bundle), see which analytics suit it
// (POST /api/case-file/check, nothing stored), then optionally hand the same file to the existing import below (data-use confirmation,
// batch name and password unchanged; the batch name emr is refused by the server and not offered here) and open the patient as a case.
// Text only (textContent). Nothing is stored in the browser. Self-test: node --test test/case-file-ui.test.js
(function () {
'use strict';
const el = id => document.getElementById(id);
const node = (tag, text) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; return n; };
const clear = n => { while (n.firstChild) n.removeChild(n.firstChild); };
const MAX_BYTES = 2 * 1024 * 1024;                 // same limit as case-file-routes.js
const ID_RE = /^[A-Za-z0-9.-]{1,64}$/;             // same rule as case-scope.js validPatientId
const RESERVED = /^emr(_\d+)?$/;                   // same rule as server.js isReservedSuffix
const suffixOf = v => String(v || '').replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
const FIT = { complete: 'all the data is there', partial: 'some of the data is there', none: 'not enough data' };
const STATE = { ready: 'all the data is there', partial: 'the measure is there, some grouping data is not', missing: 'the measure is not in the file', refused: 'cannot be used' };
let file = null, patientId = null, busy = false, token = 0, imported = null;

const say = (t, bad, good) => { const m = el('cfMsg'); m.textContent = t; m.className = bad ? 'chip bad' : good ? 'chip ok' : 'muted'; };
const list = (items, cls) => { const ul = node('ul'); ul.className = cls || 'implist'; for (const x of items) ul.appendChild(node('li', x)); return ul; };

function patientOf(bundle) {
  const e = bundle && Array.isArray(bundle.entry) ? bundle.entry.find(x => x && x.resource && x.resource.resourceType === 'Patient') : null;
  const id = e && e.resource.id;
  return typeof id === 'string' && ID_RE.test(id) ? id : null;
}

// S7.09b4: which analytics specs (what can be measured) the file can feed. Nothing is computed here: it says what is in the file.
function drawSpecs(sp) {
  const box = el('cfSpecs');
  if (!box) return;
  clear(box);
  if (!sp || !Array.isArray(sp.specs)) return;
  if (!sp.specs.length) { box.appendChild(node('p', 'No measures are installed for the case app.')); return; }
  box.appendChild(node('p', 'Measures this file can feed:'));
  for (const s of sp.specs) {
    const row = node('div'); row.className = 'card';
    row.appendChild(node('h4', `${s.name}: ${STATE[s.state] || s.state}${s.draft ? ' (draft)' : ''}`));
    if (s.measure) row.appendChild(node('p', `Measures: ${s.measure.label}.`));
    if (s.state === 'refused') row.appendChild(node('p', `This spec was refused (${s.reason}).`));
    else {
      const found = s.inputs.filter(i => i.state === 'available').map(i => i.name), lost = s.inputs.filter(i => i.state === 'missing').map(i => i.name);
      if (found.length) row.appendChild(node('p', 'Found in the file: ' + found.join(', ') + '.'));
      if (lost.length) row.appendChild(node('p', 'Not in the file: ' + lost.join(', ') + '.'));
    }
    box.appendChild(row);
  }
  if (!sp.demo && sp.counts && sp.counts.ready === 0) box.appendChild(node('p', '(Draft content is hidden unless demo mode is on.)'));
}

function draw(r) {
  const box = el('cfResult');
  clear(box);
  if (r.noMatchingProfile) {
    box.appendChild(node('p', 'No installed analytic profile matches this file.' + (r.demo ? '' : ' (Draft relations are hidden unless demo mode is on.)')));
  } else {
    box.appendChild(node('p', 'Analytics that suit this file:'));
    for (const p of r.profiles) {
      const row = node('div'); row.className = 'card';
      row.appendChild(node('h4', `${p.title}: ${FIT[p.fit] || p.fit}${p.draft ? ' (draft)' : ''}`));
      row.appendChild(node('p', `Runs the template ${p.template}.`));
      if (p.matched.length) row.appendChild(node('p', 'Found in the file: ' + p.matched.join(', ') + '.'));
      if (p.missing.length) row.appendChild(node('p', 'Not in the file: ' + p.missing.join(', ') + '.'));
      box.appendChild(row);
    }
  }
  if (r.suggestions.length) {
    box.appendChild(node('p', 'Also worth looking at:'));
    box.appendChild(list(r.suggestions.map(s => `${s.target}${s.missing.length ? ' (needs ' + s.missing.join(', ') + ')' : ''}${s.draft ? ' (draft)' : ''}`)));
  }
  el('cfImport').classList.remove('hidden');
}

async function check() {
  if (busy) return;
  const f = el('cfFile').files && el('cfFile').files[0];
  const mine = ++token;
  imported = null; el('cfOpen').classList.add('hidden'); el('cfImport').classList.add('hidden'); clear(el('cfResult')); clear(el('cfSpecs')); file = null; patientId = null;
  if (!f) { say('Choose a file.', true); return; }
  if (f.size > MAX_BYTES) { say('The file is larger than 2 MB.', true); return; }
  busy = true; el('cfCheck').disabled = true; say('Checking...');
  try {
    let bundle;
    try { bundle = JSON.parse(await f.text()); } catch (e) { say('The file is not valid JSON.', true); return; }
    const j = await api('/api/case-file/check', { method: 'POST', body: bundle });
    if (mine !== token) return;
    file = f; patientId = patientOf(bundle);
    draw(j.result); drawSpecs(j.specs);
    say('Checked. Nothing was stored.', false, true);
  } catch (e) { if (mine === token) say(e.message, true); }
  finally { busy = false; el('cfCheck').disabled = false; }
}

// Hands the checked file to the existing import (import-ui.js). Nothing is sent and nothing is confirmed on the person's behalf.
function toImport() {
  if (!file || typeof ImportUI === 'undefined') { say('The import is not available here.', true); return; }
  ImportUI.addFiles([file]);
  const batch = el('impBatch');
  if (batch && RESERVED.test(suffixOf(batch.value))) { batch.value = 'case_file_' + new Date().toISOString().slice(0, 10).replace(/-/g, '_'); batch.dispatchEvent(new Event('input')); }
  for (const d of document.querySelectorAll('#tab-import details.fold')) if (d.querySelector('#impFile')) d.open = true;
  el('impAttest').scrollIntoView({ block: 'center' }); el('impAttest').focus();
  say('The file is in the import list. Tick the data-use confirmation, check the batch name, enter the import password and press Import.');
}

function opened(detail) {
  if (!file || !patientId || !detail || !detail.batch || !Array.isArray(detail.files) || !detail.files.includes(file.name)) return;
  imported = `batch:${detail.batch}/${patientId}`;
  el('cfOpen').classList.remove('hidden');
  say('Imported. You can open this patient as a case.', false, true);
}
function openCase() {
  if (!imported) return;
  setBasket([imported]);
  showTab('workspace');
}

document.addEventListener('DOMContentLoaded', () => {
  const on = (id, type, fn) => { const n = el(id); if (n) n.addEventListener(type, fn); };
  on('cfCheck', 'click', check);
  on('cfImport', 'click', toImport);
  on('cfOpen', 'click', openCase);
  on('cfFile', 'change', () => { token++; imported = null; file = null; clear(el('cfResult')); clear(el('cfSpecs')); el('cfImport').classList.add('hidden'); el('cfOpen').classList.add('hidden'); say(''); });
  document.addEventListener('import-done', e => opened(e.detail));
});
})();
