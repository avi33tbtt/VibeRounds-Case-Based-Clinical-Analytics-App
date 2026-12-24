// Case workspace > Clinical forms: a VCEI form filled from one case's records (case-forms.js). Read-only. PROTOTYPE. Synthetic data only.
// Text only (textContent). Nothing is stored in the browser.
(function () {
'use strict';
const node = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const STATUS = { fired: 'ALERT', clear: 'within the limit', noData: 'no dated result', unitDiffers: 'unit differs, not checked', notANumber: 'not a number, not checked', notChecked: 'rule not readable, not checked' };

document.addEventListener('DOMContentLoaded', () => {
  const anchor = document.getElementById('wsSnapshot');
  if (!anchor) return;
  const card = node('div', undefined, 'needcase card');
  const head = node('h3', 'Clinical forms', 'bkh'); head.id = 'wsForms'; head.tabIndex = -1;
  const pickCase = node('select'), pickForm = node('select'), msg = node('p', '', 'muted'), body = node('div');
  msg.setAttribute('role', 'status'); body.id = 'cfBody'; pickCase.id = 'cfCase'; pickForm.id = 'cfForm';
  const button = (text, fn) => { const b = node('button', text); b.type = 'button'; b.addEventListener('click', fn); return b; };
  const copy = button('Copy', () => send('copy')), csv = button('Download CSV', () => send('csv'));
  const row = node('div', undefined, 'exrow');
  for (const [text, sel] of [['Case ', pickCase], ['Form ', pickForm]]) { const l = node('label', text); l.appendChild(sel); row.appendChild(l); }
  row.append(copy, csv);
  const connected = node('div'); connected.id = 'cfRun';
  card.append(head, node('p', 'A form filled from the case records. Read-only. Alert limits of a draft form are not clinically reviewed.', 'muted'), row, msg, body, connected);
  anchor.parentElement.after(card);
  const nav = document.querySelector('#wsNav button[data-ws="wsSnapshot"]');
  if (nav) { const b = node('button', 'Forms', 'needcase'); b.type = 'button'; b.dataset.ws = 'wsForms'; nav.after(b); }

  let shown = null, turn = 0;
  const say = t => { msg.textContent = t; };
  const json = async (url, data) => {
    const r = await fetch(url, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {});
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.success) throw new Error((j && j.error) || `HTTP ${r.status}`);
    return j;
  };
  const options = (sel, list) => { const old = sel.value; sel.textContent = ''; for (const [value, text] of list) { const o = node('option', text); o.value = value; sel.appendChild(o); } if (list.some(x => x[0] === old)) sel.value = old; };

  const rows = () => shown ? [['Group', 'Field', 'LOINC', 'Date', 'Value', 'Unit', 'Alerts'], ...shown.fields.flatMap(f => (f.history.length ? f.history : [{ day: '', value: 'no record found', unit: f.unit }])
    .map((h, i) => [f.group, f.text, f.loinc || '', h.day || '', h.value === null ? '' : h.value, h.unit, i ? '' : shown.rules.filter(r => r.loinc === f.loinc).map(r => `${r.title}: ${STATUS[r.status]}`).join('; ')]))] : [];
  const cell = v => { const s = String(v); const safe = /^[=+\-@\t]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s; return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
  async function send(how) {
    if (!shown) return;
    if (how === 'copy') { try { await navigator.clipboard.writeText(rows().map(r => r.join('\t')).join('\n')); say('Copied.'); } catch (e) { say('The browser did not allow copying.'); } return; }
    const a = node('a'); a.href = URL.createObjectURL(new Blob([rows().map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    a.download = `${shown.id}-form.csv`; a.click(); URL.revokeObjectURL(a.href);
  }

  const label = h => `${h.value === null ? '(no number)' : h.value} ${h.unit} on ${h.day || 'unknown date'}`;
  function draw(j) {
    body.textContent = '';
    body.appendChild(node('h4', `${j.title} (${j.draft ? 'draft' : 'reviewed'}, version ${j.version}) as recorded, latest first`));
    let group = null;
    for (const f of j.fields) {
      if (f.group !== group) { group = f.group; if (group) body.appendChild(node('h5', group)); }
      const box = node(f.total > 1 ? 'details' : 'div'); box.style.cssText = 'border-top:1px solid #8884;padding:4px 0;overflow-wrap:anywhere';
      const line = node(f.total > 1 ? 'summary' : 'span', `${f.text}: ${f.total ? label(f.history[0]) : 'no record found'}${f.total > 1 ? ` (${f.total} results)` : ''}`);
      box.appendChild(line);
      for (const r of j.rules.filter(x => x.loinc && x.loinc === f.loinc)) {
        const p = node('div', `${r.title} (${r.op || ''} ${r.limit ?? ''} ${r.unit}): ${STATUS[r.status]}. ${r.note}`, r.status === 'fired' ? '' : 'muted');
        if (r.status === 'fired') p.style.cssText = 'font-weight:700;border-left:4px solid #c62828;padding-left:6px';
        box.appendChild(p);
      }
      if (f.total > 1) { const ul = node('ul'); for (const h of f.history.slice(1)) ul.appendChild(node('li', label(h))); box.appendChild(ul); }
      body.appendChild(box);
    }
  }

  // The form's connected case analytics: the parts of its pathway, all ticked, run by the usual template runner into Output.
  async function analytics(j, mine) {
    const key = j.links && j.links.case && j.links.case.pathway;
    if (!key) return;
    const list = await json('/api/templates'), t = list.templates.find(x => x.key === key);
    if (mine !== turn) return;
    connected.textContent = '';
    connected.appendChild(node('h4', 'Connected case analytics'));
    if (!t) { connected.appendChild(node('p', 'They are not installed or are switched off.', 'muted')); return; }
    const boxes = t.steps.map((st, i) => {
      const l = node('label'), c = node('input'); c.type = 'checkbox'; c.checked = true; c.value = String(i); l.style.display = 'block';
      l.append(c, ` ${(t.layout.find(x => x.step === i) || {}).title || st.analytic}`); connected.appendChild(l); return c;
    });
    const all = node('label'), every = node('input'), out = node('p', '', 'muted'); every.type = 'checkbox'; out.setAttribute('role', 'status');
    all.append(every, ' Run for every case in the basket, not only this one');
    const run = button('Run selected', async () => {
      const steps = boxes.filter(c => c.checked).map(c => Number(c.value));
      if (!steps.length) { out.textContent = 'Tick at least one part.'; return; }
      run.disabled = true; out.textContent = 'Running...';
      try {
        const d = await json('/api/templates/run', { id: key, cases: every.checked ? S.basket.slice() : [j.case], mode: S.mode, context: S.context, ...(steps.length < boxes.length ? { steps } : {}) });
        if (mine !== turn) return;
        out.textContent = 'Done. The result is in the Output tab.';
        document.dispatchEvent(new CustomEvent('result-ready', { detail: d.result }));
        if (typeof showTab === 'function') showTab('output');
      } catch (e) { out.textContent = e.message; }
      finally { run.disabled = false; }
    });
    connected.append(all, run, out);
  }

  async function load() {
    const mine = ++turn;
    connected.textContent = '';
    shown = null; body.textContent = ''; copy.disabled = csv.disabled = true;
    if (!pickCase.value || !pickForm.value) return say(pickForm.value ? 'Add a case to the basket.' : 'No form is installed and on. An administrator can install one in the Marketplace.');
    say('Loading...');
    try {
      const j = await json('/api/forms/fill', { id: pickForm.value, case: pickCase.value });
      if (mine !== turn) return;
      shown = j; copy.disabled = csv.disabled = false; say(''); draw(j);
      await analytics(j, mine);
    } catch (e) { if (mine === turn) say(e.message); }
  }
  async function refresh() {
    const basket = typeof S === 'object' && Array.isArray(S.basket) ? S.basket : [];
    options(pickCase, basket.map(k => [k, k]));
    if (!basket.length) return load();
    try { options(pickForm, (await json('/api/forms')).forms.map(f => [f.id, `${f.title}${f.draft ? ' (draft)' : ''}`])); }
    catch (e) { return say(e.message); }
    return load();
  }
  pickCase.addEventListener('change', load); pickForm.addEventListener('change', load);
  document.addEventListener('basket-changed', refresh);
  head.addEventListener('focus', refresh);
  refresh();
});
})();
