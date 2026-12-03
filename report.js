'use strict';
// Case report (tracker row E5a). Pure: no database, no network, no clock. Turns one validated Result (usually from a template run)
// into a report object, a JSON export and a self-contained HTML export (no scripts, no external files, every value escaped).
//   assembleReport(result, { template? })  -> { title, status, mode, asOf, cases, incomplete, summary, sections, skipped, notes, evidence, egress, prototypeNote }
//   toJson(report)  -> text (pretty JSON of the whole report, every section in full)
//   toHtml(report)  -> text (text and table sections drawn; series, timeline and graph sections are named and left to the JSON export)
//   register(app)   -> POST /api/report (row E5b1a; mounted by row E5b1b)
// The Result already holds the template's layout order, so the order is kept. The `steps-not-run` table becomes `skipped`, so a report
// never hides a step that did not run; a skipped REQUIRED step marks the report `incomplete` (shown at the top).
// Self-test:  node report.js --selftest

const { validateResult } = require('./case-analytics');
const PROTOTYPE = 'Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.';
const HTML_ROWS = 500;
const SKIP_ID = 'steps-not-run', SUMMARY_ID = 'summary';

function assembleReport(result, { template } = {}) {
  const v = validateResult(result); if (!v.ok) throw new TypeError('result is not valid: ' + v.errors[0]);
  const summary = result.sections.find(s => s.id === SUMMARY_ID && s.kind === 'text');
  const skip = result.sections.find(s => s.id === SKIP_ID && s.kind === 'table');
  const skipped = skip ? skip.rows.map(r => Object.fromEntries(skip.cols.map((c, i) => [c, r[i]]))) : [];
  const sections = result.sections.filter(s => s !== summary && s !== skip).map(s => ({ ...s }));
  const title = (template && typeof template.title === 'string' && template.title) || (summary && summary.title) || 'Case report';
  return {
    title: title.slice(0, 200), status: template && template.status ? template.status : null, mode: result.mode, asOf: result.scope.asOf || null,
    cases: result.scope.cases.slice(), incomplete: skipped.some(s => s.Required === 'yes'), summary: summary ? summary.text : '',
    sections, skipped, notes: result.notes.slice(), evidence: result.evidence.map(e => ({ resource: e.resource, id: String(e.id) })),
    egress: { sent: result.egress.sent, categories: result.egress.categories.slice(), bytes: result.egress.bytes }, prototypeNote: PROTOTYPE,
  };
}

const toJson = report => JSON.stringify(report, null, 2);

const esc = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const para = t => String(t).split('\n').map(l => `<p>${esc(l)}</p>`).join('');

function sectionHtml(s) {
  const head = `<h2>${esc(s.title)}</h2>`;
  if (s.kind === 'text') return `<section>${head}${para(s.text)}</section>`;
  if (s.kind === 'table') {
    const rows = s.rows.slice(0, HTML_ROWS), more = s.rows.length - rows.length;
    return `<section>${head}<table><thead><tr>${s.cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>${more > 0 ? `<p class="note">${more} more row(s) are in the JSON export.</p>` : ''}</section>`;
  }
  return `<section>${head}<p class="note">This ${esc(s.kind)} section is drawn in the Output tab and is in the JSON export; it is not drawn here.</p></section>`;
}

function toHtml(report) {
  const eg = report.egress.sent ? `Data was sent out (${report.egress.categories.map(esc).join(', ')}; ${esc(report.egress.bytes)} bytes).` : 'No data left this server to make this report.';
  const skipped = report.skipped.length ? `<section><h2>Steps that did not run</h2><ul>${report.skipped.map(s => `<li>Step ${esc(s.Step)} (${esc(s.Analytic)}), ${s.Required === 'yes' ? 'required' : 'optional'}: ${esc(s.Outcome)}. ${esc(s.Reason)}</li>`).join('')}</ul></section>` : '';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + `<title>${esc(report.title)}</title><style>body{font:14px/1.5 system-ui,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:17px;margin-top:22px}`
    + 'table{border-collapse:collapse;width:100%;margin:6px 0}th,td{border:1px solid #bbb;padding:4px 8px;text-align:left;vertical-align:top}.warn{border:2px solid #b00;padding:6px 10px}.note,.meta{color:#555}'
    + '@media print{body{max-width:none;margin:0}section{break-inside:avoid}}</style></head><body>'
    + `<h1>${esc(report.title)}</h1><p class="meta">Mode ${esc(String(report.mode).toUpperCase())}; as of ${esc(report.asOf || 'not set')}; ${esc(report.cases.length)} case(s): ${report.cases.map(esc).join(', ')}.</p>`
    + `<p class="warn">${esc(report.prototypeNote)}</p>`
    + (report.incomplete ? '<p class="warn">Incomplete: at least one required step did not run.</p>' : '')
    + (report.summary ? `<section>${para(report.summary)}</section>` : '')
    + report.sections.map(sectionHtml).join('') + skipped
    + (report.notes.length ? `<section><h2>Notes</h2><ul>${report.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul></section>` : '')
    + `<section><h2>Data use</h2><p>${eg}</p><p class="note">${esc(report.evidence.length)} evidence reference(s) are listed in the JSON export.</p></section></body></html>`;
}

// ---- E5b1a: the route handler (not mounted yet; row E5b1b mounts it, with audit and permission rules) ----
//   POST /api/report   { result, template?: { title, status }, format?: 'report' | 'html' | 'json' }   (default 'report')
//   'report' -> { success: true, report }    'html' -> the HTML text, as a download    'json' -> the JSON text, as a download
// Stateless: nothing is read from or written to the database, and the Result is only what the caller sent (the page holds it from a run).
// The Result is validated first, so a bad body is a 400 and never a half report. The posted Result is capped at 5 MB, as the Output file check is.
const MAX_RESULT = 5 * 1024 * 1024, FORMATS = ['report', 'html', 'json'], STATUSES = ['draft', 'starter', 'reviewed', 'user'];
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function register(app) {
  const bad = (res, m) => res.status(400).json({ success: false, error: m, code: 'BAD_REQUEST' });
  app.post('/api/report', (req, res) => {
    const b = req.body;
    if (!isObj(b) || !isObj(b.result)) return bad(res, 'Send { "result": { ... } }.');
    const format = b.format === undefined ? 'report' : b.format;
    if (!FORMATS.includes(format)) return bad(res, `format must be one of ${FORMATS.join(', ')}.`);
    let size; try { size = JSON.stringify(b.result).length; } catch { return bad(res, 'The result must be plain JSON.'); }
    if (size > MAX_RESULT) return bad(res, 'The result is larger than 5 MB.');
    let template;
    if (b.template !== undefined) {
      const t = b.template;
      if (!isObj(t) || (t.title !== undefined && (typeof t.title !== 'string' || t.title.length > 200)) || (t.status !== undefined && !STATUSES.includes(t.status))) return bad(res, 'template must be { title (text up to 200 characters), status (draft, starter, reviewed or user) }.');
      template = { title: t.title, status: t.status };
    }
    let report;
    try { report = assembleReport(b.result, { template }); } catch (e) { return bad(res, e instanceof TypeError ? e.message : 'The report could not be made.'); }
    if (format === 'report') return res.json({ success: true, report });
    res.setHeader('Content-Disposition', `attachment; filename="case-report.${format}"`);
    res.type(format === 'html' ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8').send(format === 'html' ? toHtml(report) : toJson(report));
  });
}

module.exports = { assembleReport, toJson, toHtml, esc, PROTOTYPE, register };

module.exports.selftest = () => {
  const assert = require('assert');
  const res = { provider: 'templates', runId: 'r1', mode: 'v2', scope: { cases: ['batch:b/p1'], asOf: null }, notes: ['n1'], evidence: [{ resource: 'Condition', id: 'c1' }], egress: { sent: false, categories: [], bytes: 0, payloadHash: null },
    sections: [{ id: 'summary', title: 'T', kind: 'text', text: 'a <b>\nline2' }, { id: 's1-x', title: 'X', kind: 'table', cols: ['A'], rows: [['<i>']] },
      { id: 'steps-not-run', title: 'Steps that did not run', kind: 'table', cols: ['Step', 'Analytic', 'Required', 'Outcome', 'Reason'], rows: [[2, 'lab-trends', 'yes', 'skipped', 'No dates.']] }] };
  const r = assembleReport(res, { template: { title: 'My T', status: 'starter' } });
  assert.strictEqual(r.incomplete, true); assert.strictEqual(r.sections.length, 1); assert.strictEqual(r.skipped[0].Analytic, 'lab-trends');
  const h = toHtml(r); assert.ok(!h.includes('<b>') && !h.includes('<i>') && h.includes('&lt;i&gt;') && !h.includes('<script'));
  assert.strictEqual(JSON.parse(toJson(r)).title, 'My T');
  assert.throws(() => assembleReport({}), /not valid/);
  console.log('report.js selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
