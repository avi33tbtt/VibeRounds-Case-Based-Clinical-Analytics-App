// Import tab (IMPROVE_PLAN T07 to T11): choose files, check them in the browser, import in chunks, cancel, report, retry,
// and list the imported batches.
// Text only (textContent). Nothing is stored in the browser.
(function () {
'use strict';
const el = id => document.getElementById(id);
const core = () => ImportCore;
let chosen = [], ignored = 0, busy = false, summary = null;
let run = null, stop = null, known = [];   // last file import (held for retry and report), cancel signal, batch names

const say = (t, bad, good) => { const m = el('impMsg'); m.textContent = t; m.className = bad ? 'chip bad' : good ? 'chip ok' : 'muted'; };
const gate = () => { el('impGo').disabled = busy || !el('impAttest').checked; };
const node = (tag, text) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; return n; };
const clear = n => { while (n.firstChild) n.removeChild(n.firstChild); };
const pathOf = f => f.webkitRelativePath || f.name;
const usable = f => core().detectKind(f.name).kind && !pathOf(f).split('/').some(p => p.startsWith('.'));
const sizeText = n => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.ceil((n || 0) / 1024) + ' KB');
const kindText = f => { const k = core().detectKind(f.name); return k.kind !== 'csv' ? k.kind.toUpperCase() : k.csvType ? 'CSV ' + k.csvType : 'CSV, unknown name: not imported'; };
// Organizations and patients go first.
const rank = f => { const t = core().detectKind(f.name).csvType; return t === 'organizations' ? 0 : t === 'patients' ? 1 : 2; };
const selected = () => (chosen.length ? chosen : Array.from((el('impFile') && el('impFile').files) || []).filter(usable)).slice().sort((a, b) => rank(a) - rank(b));

function resetPreview() {
  summary = null;
  if (el('impPreview')) clear(el('impPreview'));
  if (el('impSummary')) el('impSummary').classList.add('hidden');
}
function drawList() {
  const list = el('impList');
  if (!list) return;
  clear(list);
  for (const f of chosen) {
    const li = node('li', `${pathOf(f)} (${sizeText(f.size)}, ${kindText(f)}) `), b = node('button', 'Remove');
    b.type = 'button'; b.disabled = busy;
    b.addEventListener('click', () => { if (busy) return; chosen = chosen.filter(x => x !== f); resetPreview(); drawList(); });
    li.appendChild(b); list.appendChild(li);
  }
  if (el('impSkipped')) el('impSkipped').textContent = ignored ? `${ignored} hidden or unsupported file(s) ignored.` : '';
}
function addFiles(files) {
  if (busy) return;
  const all = Array.from(files || []), good = all.filter(usable);
  ignored = all.length - good.length;
  for (const f of good) if (!chosen.some(x => pathOf(x) === pathOf(f) && x.size === f.size && x.lastModified === f.lastModified)) chosen.push(f);
  resetPreview(); drawList();
}

const LOCK = ['impFile', 'impDir', 'impDirBtn', 'impCheck', 'impGo', 'impBatch', 'impPw', 'impAttest', 'demoLoad', 'synImp', 'ehrGo'];
let before = [];
function lock(on) {
  busy = on;
  if (on) before = LOCK.map(el).filter(Boolean).map(n => [n, n.disabled]);
  for (const [n, was] of before) n.disabled = on ? true : was;
  gate(); drawList();
}

// ---- T08: check files, in the browser only ---------------------------------------------------------------------------
async function check() {
  if (busy) return;
  const files = selected();
  if (!files.length) { say('Choose a file.', true); return; }
  resetPreview(); lock(true);
  const total = core().summarize([]), rows = [];
  try {
    for (let i = 0; i < files.length; i++) {
      const f = files[i], own = core().summarize([]);
      say(`Checking file ${i + 1} of ${files.length}...`);
      let problems = [];
      if (core().detectKind(f.name).kind === 'json' && f.size > 200 * 1048576) problems.push('Large JSON file (over 200 MB): if it fails, use NDJSON or split it.');
      try { const r = await core().readResources(f, list => { core().summarize(list, own); core().summarize(list, total); }); problems = problems.concat(r.problems); }
      catch (e) { problems.push(e.message); }
      rows.push({ file: pathOf(f), kind: kindText(f), resources: own.total, types: Object.assign({}, own.types), problems });
    }
  } finally { lock(false); }
  const box = el('impPreview'), table = node('table'), line = (cells, tag) => { const tr = node('tr'); for (const c of cells) { const td = node(tag || 'td', c); td.align = 'left'; tr.appendChild(td); } table.appendChild(tr); };
  table.className = 'tbl';
  line(['File', 'Kind', 'Resources', 'Problems'], 'th');
  const typeText = t => Object.entries(t).map(([k, n]) => `${k} ${n}`).join(', ');
  for (const r of rows) line([r.file, r.kind, r.resources ? `${r.resources}: ${typeText(r.types)}` : '0', r.problems.join(' ') || 'none']);
  box.appendChild(node('p', `Total: ${total.total} resource(s) in ${rows.length} file(s), ${total.patients.size} patient(s). Nothing has been sent.`));
  box.appendChild(table);
  // Counts and file names only: problem texts can quote file content, so only their number is kept.
  summary = { files: rows.map(r => ({ file: r.file, kind: r.kind, resources: r.resources, types: r.types, problems: r.problems.length })), resources: total.total, types: Object.assign({}, total.types), patients: total.patients.size };
  el('impSummary').classList.remove('hidden');
  say('Files checked.', false, true);
}
function download() { if (summary) save(summary, 'import-check.json'); }

// ---- T09, T10: import in chunks, cancel, report, retry ---------------------------------------------------------------
function progress(p, started) {
  if (!el('impRun')) return;
  el('impBar').max = p.files; el('impBar').value = p.file - 1;
  el('impProg').textContent = `File ${p.file} of ${p.files}: ${p.name}. ${p.sent} resource(s) sent, ${Math.floor((Date.now() - started) / 1000)} s.` + (stop && stop.aborted ? ' Cancelling after the current chunk...' : '');
}
function cancel() {
  if (!busy || !stop) return;
  stop.aborted = true;
  if (el('impCancel')) el('impCancel').disabled = true;
  say('Cancelling after the current chunk...');
}
// Adds the result of one run to the total. A retry that did not finish keeps the failures it may not have reached.
function merge(total, r, source) {
  const failed = r.failed.map(x => Object.assign({}, x, { index: source[x.index].origin }));
  if (!total) return Object.assign({}, r, { failed });
  if (r.stopped || r.cancelled) for (const old of total.failed) if (!failed.some(x => x.index === old.index && x.offset === old.offset)) failed.push(old);
  const imported = Object.assign({}, total.imported);
  for (const [k, n] of Object.entries(r.imported)) imported[k] = (imported[k] || 0) + n;
  const retried = new Set(source.map(x => x.name));
  const problems = r.stopped || r.cancelled ? total.problems.concat(r.problems) : total.problems.filter(x => !retried.has(x.file)).concat(r.problems);
  return { imported, failed, problems, skippedSamples: total.skippedSamples.concat(r.skippedSamples).slice(0, 20), sent: total.sent + r.sent, chunks: total.chunks + r.chunks,
    stopped: r.stopped, cancelled: r.cancelled, batchSuffix: r.batchSuffix || total.batchSuffix, message: r.message };
}
const countsText = imported => Object.entries(imported).filter(([k, n]) => n && k !== 'skipped').map(([k, n]) => `${k} ${n}`).join(', ');
const failText = x => `${x.file}${x.offset === null ? ' (whole file)' : `, ${x.count} resource(s) from position ${x.offset + 1}`}: ${x.message}`;
const outcome = t => (t.cancelled ? 'cancelled' : t.stopped ? 'stopped' : t.failed.length ? 'finished with failures' : 'finished');
function drawReport() {
  const box = el('impReport');
  if (!box) return;
  clear(box);
  for (const id of ['impRetry', 'impReportDl']) if (el(id)) el(id).classList.add('hidden');
  if (!run || !run.total) { box.classList.add('hidden'); return; }
  const t = run.total;
  const list = (title, items) => { if (!items.length) return; box.appendChild(node('p', title)); const ul = node('ul'); ul.className = 'implist'; for (const x of items) ul.appendChild(node('li', x)); box.appendChild(ul); };
  box.appendChild(node('h4', `Import report: ${outcome(t)}`));
  box.appendChild(node('p', `Batch ${t.batchSuffix || run.batch}. ${t.sent} resource(s) sent. Imported: ${countsText(t.imported) || 'nothing'}.`));
  if (t.cancelled) box.appendChild(node('p', `${t.sent ? 'The chunks sent before you cancelled are saved.' : 'Nothing was saved.'} To finish, press Import again: matching records are updated, not duplicated.`));
  if (t.stopped) box.appendChild(node('p', `Stopped: ${t.stopped}`));
  if (t.imported.skipped) list(`Skipped by the server: ${t.imported.skipped}. Samples:`, t.skippedSamples);
  list(`Failed files or chunks: ${t.failed.length}`, t.failed.map(failText));
  list('Notes from reading the files:', t.problems.map(x => `${x.file}: ${x.message}`));
  box.classList.remove('hidden');
  if (el('impReportDl')) el('impReportDl').classList.remove('hidden');
  if (t.failed.length && el('impRetry')) el('impRetry').classList.remove('hidden');
}
function save(data, name) {
  const a = node('a'), url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Counts, file names and server messages. Notes from reading can quote file content, so only their number is kept.
function downloadReport() {
  if (!run || !run.total) return;
  const t = run.total;
  save({ batch: t.batchSuffix || run.batch, outcome: outcome(t), stopped: t.stopped, resourcesSent: t.sent, imported: t.imported,
    files: run.files.map(pathOf), skippedSamples: t.skippedSamples, failed: t.failed.map(x => ({ file: x.file, offset: x.offset, count: x.count, message: x.offset === null ? 'File could not be read or sent.' : x.message })),
    readingNotes: t.problems.length }, 'import-report.json');
}
async function send(retry) {
  if (busy) return;
  if (retry && !(run && run.total && run.total.failed.length)) return;
  if (!el('impAttest').checked) { say('Tick the data-use confirmation first.', true); return; }
  const files = retry ? run.files : selected(), batch = retry ? run.batch : el('impBatch').value.trim(), pw = el('impPw').value;
  if (!files.length) { say('Choose a file.', true); return; }
  if (!batch) { say('Enter a batch name.', true); return; }
  if (!pw) { say('Enter the import password.', true); return; }
  // A retry sends only what failed: whole files, or the chunks at the failed positions.
  const failed = retry ? run.total.failed : null;
  const source = [];
  files.forEach((f, origin) => {
    const mine = failed && failed.filter(x => x.index === origin);
    if (mine && !mine.length) return;
    source.push({ name: pathOf(f), origin, read: give => core().readResources(f, give), only: mine && !mine.some(x => x.offset === null) ? new Set(mine.map(x => x.offset)) : null });
  });
  el('impResult').textContent = ''; el('impResult').className = 'muted';
  if (!retry) run = { files, batch, total: null };
  const started = Date.now();
  let last = { file: 1, files: source.length, name: source[0].name, sent: 0 };
  const warn = e => { e.preventDefault(); e.returnValue = ''; };
  const page = typeof window !== 'undefined' && window.addEventListener ? window : null;
  stop = { aborted: false };
  resetPreview(); lock(true); say(retry ? 'Retrying...' : 'Importing...');
  if (el('impReport')) el('impReport').classList.add('hidden');
  for (const id of ['impRetry', 'impReportDl']) if (el(id)) el(id).classList.add('hidden');
  if (el('impCancel')) el('impCancel').disabled = false;
  if (page) page.addEventListener('beforeunload', warn);
  if (typeof uiBusy === 'function') uiBusy.muted = '/api/import-fhir';
  if (el('impRun')) el('impRun').classList.remove('hidden');
  progress(last, started);
  const tick = typeof setInterval === 'function' ? setInterval(() => progress(last, started), 1000) : null;
  try {
    const r = await core().sendInChunks(source, { signal: stop,
      post: (entry, file) => api('/api/import-fhir', { method: 'POST', headers: { 'x-import-password': pw }, body: { batchId: batch, bundle: { resourceType: 'Bundle', type: 'collection', entry }, attested: true, source: file && file.name ? String(file.name) : undefined } }),
      onProgress: p => { last = p; progress(p, started); } });
    run.total = merge(run.total, r, source);
    const t = run.total, counts = countsText(t.imported) + (t.imported.skipped ? `, skipped ${t.imported.skipped}` : '');
    if (t.chunks) el('impResult').textContent = `Batch ${t.batchSuffix}: ${counts}`;
    const notes = t.failed.concat(t.problems).map(x => `${x.file}: ${x.message}`);
    const more = notes.slice(0, 3).join(' | ') + (notes.length > 3 ? ` (and ${notes.length - 3} more)` : '');
    if (r.cancelled) say(t.sent ? `Cancelled. ${t.sent} resource(s) were already saved.` : 'Cancelled. Nothing was saved.', true);
    else if (r.stopped) say(t.sent ? `Stopped: ${r.stopped} ${t.sent} resource(s) were already saved.` : r.stopped, true);
    else if (t.failed.length) say(`${t.sent} resource(s) imported; ${t.failed.length} file or chunk failure(s). ${more}`, true);
    else if (notes.length) say(`${t.sent} resource(s) imported, with notes. ${more}`, false, t.sent > 0);
    else say((t.chunks === 1 && t.message) || `Imported ${t.sent} resource(s).`, false, true);
    // S3.08c: tells the case-file screen that its file went in whole (batch name and file names only).
    if (!r.cancelled && !r.stopped && !t.failed.length && t.sent > 0 && typeof document !== 'undefined' && typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent('import-done', { detail: { batch: t.batchSuffix || suffixOf(batch), files: files.map(pathOf) } }));
  } catch (e) { say(e.message, true); }
  finally {
    if (tick !== null) clearInterval(tick);
    if (page) page.removeEventListener('beforeunload', warn);
    if (typeof uiBusy === 'function') uiBusy.muted = null;
    if (el('impRun')) el('impRun').classList.add('hidden');
    stop = null; el('impPw').value = ''; lock(false); drawReport();
  }
}

// ---- T11: imported batches -------------------------------------------------------------------------------------------
// Same rule as sanitizeBatchId in server.js.
const suffixOf = v => String(v || '').replace(/[^a-zA-Z0-9]/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
const defaultBatch = d => `import_${d.getFullYear()}_${String(d.getMonth() + 1).padStart(2, '0')}_${String(d.getDate()).padStart(2, '0')}`;
function warnName() {
  const w = el('impBatchWarn');
  if (!w) return;
  const name = suffixOf(el('impBatch').value);
  w.textContent = name && known.includes(name) ? `Batch ${name} already exists: importing will update matching records.` : '';
}
// Delete a batch or a group of batches (server: DELETE /api/batches/:id, /api/batch-groups/:base). The server drops the batch tables (patients and all their records)
// and the saved case sets bound to the population in one transaction. The person confirms here first, after seeing which saved case sets will go too.
async function askDelete(t) {
  const host = delHost; if (!host) return;
  clear(host);
  const value = t.kind === 'group' ? 'group:' + t.name : 'batch:' + t.name, what = t.kind === 'group' ? `group ${t.name} (${t.batches} batches)` : `batch ${t.name}`;
  const box = node('div'); box.className = 'note'; box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-label', 'Confirm delete');
  const msg = node('p', 'Checking what will be deleted...'); box.appendChild(msg); host.appendChild(box);
  let sets = [];
  try { const j = await api('/api/populations/' + encodeURIComponent(value) + '/case-sets'); sets = j.caseSets || []; }
  catch (e) { msg.textContent = 'Could not check this ' + t.kind + ': ' + e.message; return; }
  msg.textContent = `Delete ${what}? This permanently deletes its ${t.patients} patient(s) and all their records (diagnoses, observations, medications and the rest). This cannot be undone.`;
  if (sets.length) { const p = node('p', `Saved case sets that will also be deleted (${sets.length}): ` + sets.map(x => x.name).join(', ')); box.appendChild(p); }
  const pwRow = node('p'), pwLab = node('label', 'Import password (the same one the import uses) '), pw = node('input'); pw.type = 'password'; pw.autocomplete = 'off'; pwLab.appendChild(pw); pwRow.appendChild(pwLab); box.appendChild(pwRow);
  const row = node('p'), yes = node('button', 'Yes, delete'), no = node('button', 'Cancel'); yes.type = 'button'; no.type = 'button'; yes.className = 'btn-primary';
  no.addEventListener('click', () => clear(host));
  yes.addEventListener('click', async () => {
    if (!pw.value) { msg.textContent = 'Type the import password to confirm the delete.'; return; }
    const given = pw.value; pw.value = '';   // the password is never kept
    yes.disabled = true; no.disabled = true; msg.textContent = 'Deleting...';
    try {
      const r = await api(t.kind === 'group' ? '/api/batch-groups/' + encodeURIComponent(t.name) : '/api/batches/' + encodeURIComponent(t.name), { method: 'DELETE', headers: { 'x-import-password': given } });
      document.dispatchEvent(new CustomEvent('batches-deleted', { detail: { deleted: r.deleted || [] } }));
      await loadBatches(); if (el('impBatchesMsg')) el('impBatchesMsg').textContent = r.message || 'Deleted.';
    } catch (e) { msg.textContent = 'Delete failed: ' + e.message; yes.disabled = false; no.disabled = false; }
  });
  row.appendChild(yes); row.appendChild(document.createTextNode(' ')); row.appendChild(no); box.appendChild(row); yes.focus && no.focus();
}
let asked = 0, delHost = null;
async function loadBatches() {
  const box = el('impBatches');
  if (!box) return;
  const mine = ++asked, note = t => { if (el('impBatchesMsg')) el('impBatchesMsg').textContent = t; };
  note('Loading...');
  try {
    const o = await api('/api/db-overview');
    if (mine !== asked) return;
    const batches = o.batches || [];
    known = batches.map(b => b.batchId);
    clear(box);
    if (batches.length) {
      const reserved = n => /^emr(_\d+)?$/.test(String(n));   // the EMR feed batch cannot be deleted here (the server refuses it too)
      const table = node('table'), head = node('tr');
      table.className = 'tbl';
      for (const c of ['Batch', 'Patients', 'Resources', 'Delete']) { const th = node('th', c); th.align = 'left'; head.appendChild(th); }
      table.appendChild(head);
      for (const b of batches) {
        const v = b.overview || {}, tr = node('tr');
        for (const c of [b.batchId, String(v.Patients || 0), String(Object.values(v).reduce((a, n) => a + (Number(n) || 0), 0))]) { const td = node('td', c); td.align = 'left'; tr.appendChild(td); }
        const act = node('td'); act.align = 'left';
        if (reserved(b.batchId)) act.textContent = 'EMR feed: kept';
        else { const d = node('button', 'Delete batch'); d.type = 'button'; d.setAttribute('aria-label', 'Delete batch ' + b.batchId); d.addEventListener('click', () => askDelete({ kind: 'batch', name: b.batchId, patients: Number(v.Patients || 0) })); act.appendChild(d); }
        tr.appendChild(act); table.appendChild(tr);
      }
      box.appendChild(table);
      const groups = (o.batchGroups || []).filter(g => g.batchCount > 1 && !reserved(g.baseName));
      if (groups.length) {   // a group is the set of batches that share a base name (name, name_2, name_3 ...)
        box.appendChild(node('h4', 'Groups (batches that share a name)'));
        const gt = node('table'), gh = node('tr'); gt.className = 'tbl';
        for (const c of ['Group', 'Batches', 'Patients', 'Delete']) { const th = node('th', c); th.align = 'left'; gh.appendChild(th); }
        gt.appendChild(gh);
        for (const g of groups) {
          const tr = node('tr');
          for (const c of [g.baseName, String(g.batchCount), String((g.overview || {}).Patients || 0)]) { const td = node('td', c); td.align = 'left'; tr.appendChild(td); }
          const act = node('td'), d = node('button', 'Delete group'); act.align = 'left'; d.type = 'button'; d.setAttribute('aria-label', 'Delete group ' + g.baseName);
          d.addEventListener('click', () => askDelete({ kind: 'group', name: g.baseName, patients: Number((g.overview || {}).Patients || 0), batches: g.batchCount }));
          act.appendChild(d); tr.appendChild(act); gt.appendChild(tr);
        }
        box.appendChild(gt);
      }
      delHost = box.appendChild(node('div'));   // the confirmation appears here
    }
    note(batches.length ? `${batches.length} batch(es).` : 'No batches imported yet.');
    warnName();
  } catch (e) { if (mine === asked) { known = []; clear(box); note('Batches unavailable: ' + e.message); warnName(); } }
}

if (typeof window !== 'undefined') window.ImportUI = { addFiles };   // S3.08c: the case-file screen hands its file to the import

document.addEventListener('DOMContentLoaded', () => {
  const on = (id, type, fn) => { const n = el(id); if (n) n.addEventListener(type, fn); };
  on('impAttest', 'change', gate);
  on('impGo', 'click', () => send(false));
  on('impRetry', 'click', () => send(true));
  on('impCancel', 'click', cancel);
  on('impReportDl', 'click', downloadReport);
  on('impBatch', 'input', warnName);
  on('impBatchesRefresh', 'click', loadBatches);
  if (el('impBatch') && !el('impBatch').value) el('impBatch').value = defaultBatch(new Date());
  const tab = document.querySelector && document.querySelector('#tabBar [data-tab="import"]');
  if (tab && tab.addEventListener) tab.addEventListener('click', loadBatches);
  if (typeof location !== 'undefined' && location.hash === '#import') loadBatches();
  // Every import (file, demo, generator, server) writes its summary to #impResult.
  if (el('impResult') && typeof MutationObserver === 'function') new MutationObserver(() => { if (el('impResult').textContent) loadBatches(); }).observe(el('impResult'), { childList: true });
  on('impCheck', 'click', check);
  on('impSummary', 'click', download);
  for (const id of ['impFile', 'impDir']) on(id, 'change', () => { addFiles(el(id).files); el(id).value = ''; });
  on('impDirBtn', 'click', () => el('impDir').click());
  on('impDrop', 'dragover', e => e.preventDefault());
  on('impDrop', 'drop', e => { e.preventDefault(); addFiles(e.dataTransfer && e.dataTransfer.files); });
  if (el('impGo')) gate();
});
})();
