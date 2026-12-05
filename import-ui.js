// Import tab, FHIR file fold (IMPROVE_PLAN T07 to T09): choose files, check them in the browser, import in chunks.
// Text only (textContent). Nothing is stored in the browser.
(function () {
'use strict';
const el = id => document.getElementById(id);
const core = () => ImportCore;
let chosen = [], ignored = 0, busy = false, summary = null;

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
function download() {
  if (!summary) return;
  const a = node('a'), url = URL.createObjectURL(new Blob([JSON.stringify(summary, null, 2)], { type: 'application/json' }));
  a.href = url; a.download = 'import-check.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- T09: import in chunks -------------------------------------------------------------------------------------------
function progress(p, started) {
  if (!el('impRun')) return;
  el('impBar').max = p.files; el('impBar').value = p.file - 1;
  el('impProg').textContent = `File ${p.file} of ${p.files}: ${p.name}. ${p.sent} resource(s) sent, ${Math.floor((Date.now() - started) / 1000)} s.`;
}
async function doImport() {
  if (busy) return;
  if (!el('impAttest').checked) { say('Tick the data-use confirmation first.', true); return; }
  const files = selected(), batch = el('impBatch').value.trim(), pw = el('impPw').value;
  if (!files.length) { say('Choose a file.', true); return; }
  if (!batch) { say('Enter a batch name.', true); return; }
  if (!pw) { say('Enter the import password.', true); return; }
  el('impResult').textContent = ''; el('impResult').className = 'muted';
  const started = Date.now();
  let last = { file: 1, files: files.length, name: pathOf(files[0]), sent: 0 };
  const warn = e => { e.preventDefault(); e.returnValue = ''; };
  const page = typeof window !== 'undefined' && window.addEventListener ? window : null;
  resetPreview(); lock(true); say('Importing...');
  if (page) page.addEventListener('beforeunload', warn);
  if (typeof uiBusy === 'function') uiBusy.muted = '/api/import-fhir';
  if (el('impRun')) el('impRun').classList.remove('hidden');
  progress(last, started);
  const tick = typeof setInterval === 'function' ? setInterval(() => progress(last, started), 1000) : null;
  try {
    const r = await core().sendInChunks(files.map(f => ({ name: pathOf(f), read: give => core().readResources(f, give) })), {
      post: entry => api('/api/import-fhir', { method: 'POST', headers: { 'x-import-password': pw }, body: { batchId: batch, bundle: { resourceType: 'Bundle', type: 'collection', entry }, attested: true } }),
      onProgress: p => { last = p; progress(p, started); } });
    const counts = Object.entries(r.imported).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ');
    if (r.chunks) el('impResult').textContent = `Batch ${r.batchSuffix}: ${counts}`;
    const notes = r.failed.concat(r.problems).map(x => `${x.file}: ${x.message}`);
    const more = notes.slice(0, 3).join(' | ') + (notes.length > 3 ? ` (and ${notes.length - 3} more)` : '');
    if (r.stopped) say(r.sent ? `Stopped: ${r.stopped} ${r.sent} resource(s) were already saved.` : r.stopped, true);
    else if (r.failed.length) say(`${r.sent} resource(s) imported; ${r.failed.length} file or chunk failure(s). ${more}`, true);
    else if (notes.length) say(`${r.sent} resource(s) imported, with notes. ${more}`, false, r.sent > 0);
    else say((r.chunks === 1 && r.message) || `Imported ${r.sent} resource(s).`, false, true);
  } catch (e) { say(e.message, true); }
  finally {
    if (tick !== null) clearInterval(tick);
    if (page) page.removeEventListener('beforeunload', warn);
    if (typeof uiBusy === 'function') uiBusy.muted = null;
    if (el('impRun')) el('impRun').classList.add('hidden');
    el('impPw').value = ''; lock(false);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const on = (id, type, fn) => { const n = el(id); if (n) n.addEventListener(type, fn); };
  on('impAttest', 'change', gate);
  on('impGo', 'click', doImport);
  on('impCheck', 'click', check);
  on('impSummary', 'click', download);
  for (const id of ['impFile', 'impDir']) on(id, 'change', () => { addFiles(el(id).files); el(id).value = ''; });
  on('impDirBtn', 'click', () => el('impDir').click());
  on('impDrop', 'dragover', e => e.preventDefault());
  on('impDrop', 'drop', e => { e.preventDefault(); addFiles(e.dataTransfer && e.dataTransfer.files); });
  if (el('impGo')) gate();
});
})();
