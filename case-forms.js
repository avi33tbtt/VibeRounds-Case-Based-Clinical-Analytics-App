'use strict';
// A VCEI form filled from one case's records. PROTOTYPE. Synthetic data only. Not clinically reviewed.
//   GET  /api/forms                       installed forms that are on (app:access)
//   POST /api/forms/fill { id, case }     per field the latest value and history; alert rules on the latest dated value
// Read-only: nothing is typed in or stored. A value is matched by LOINC code; a rule is checked only when the unit is the rule's unit.
const F = require('./market-forms');
const CS = require('./case-scope');

const LOINC = 'http://loinc.org', HISTORY = 50;
const SUFFIXES_SQL = "SELECT SUBSTRING(table_name FROM '^fhir_observation_(.+)$') AS suffix FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name ~ '^fhir_observation_' ORDER BY 1";
const OPS = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b };

function parseForm({ manifest, files }) {
  const fields = [], rules = [];
  let title = manifest.id;
  const walk = (items, group) => { for (const i of items || []) {
    if (i.type === 'group') { walk(i.item, String(i.text || group)); continue; }
    if (i.type === 'display') continue;
    const u = (i.extension || []).find(x => String(x.url).endsWith('questionnaire-unit'));
    const c = (i.code || []).find(x => x.system === LOINC);
    fields.push({ group, text: String(i.text || i.linkId), loinc: c ? String(c.code) : null, unit: (u && u.valueCoding && u.valueCoding.code) || '' });
    walk(i.item, group);
  } };
  for (const f of manifest.files) {
    const r = JSON.parse(files[f.path].toString('utf8'));
    if (f.role === 'questionnaire') { title = String(r.title || title); walk(r.item, ''); continue; }
    if (f.role !== 'rules') continue;
    for (const a of r.action || []) {
      const loinc = [].concat(a.code || []).flatMap(c => c.coding || []).find(c => c.system === LOINC);
      const m = /value\.ofType\(Quantity\)\.value\s*(<=|>=|<|>)\s*(-?\d+(?:\.\d+)?)\s*$/.exec(a.condition?.[0]?.expression?.expression || '');
      const unit = a.input?.[0]?.extension?.find(x => String(x.url).endsWith('allowedUnits'))?.valueCodeableConcept?.coding?.[0]?.code;
      rules.push({ id: String(a.id), title: String(a.title || a.id), loinc: loinc ? String(loinc.code) : null, op: m ? m[1] : null, limit: m ? Number(m[2]) : null, unit: unit || '', note: String(a.textEquivalent || '') });
    }
  }
  return { title, fields, rules };
}

// rows: { code, code_system, unit, value, day } of one patient, newest first (undated last)
function fill(form, rows) {
  const of = loinc => rows.filter(r => r.code === loinc && /loinc/i.test(r.code_system || ''));
  const fields = form.fields.map(f => {
    const all = f.loinc ? of(f.loinc) : [];
    return { ...f, total: all.length, history: all.slice(0, HISTORY).map(r => ({ day: r.day, value: r.value === null ? null : Number(r.value), unit: r.unit || '' })) };
  });
  const rules = form.rules.map(r => {
    const last = (r.loinc ? of(r.loinc) : []).find(x => x.day);
    let status = 'noData';
    if (!r.op) status = 'notChecked';
    else if (last && last.value === null) status = 'notANumber';
    else if (last && (last.unit || '') !== r.unit) status = 'unitDiffers';
    else if (last) status = OPS[r.op](Number(last.value), r.limit) ? 'fired' : 'clear';
    return { ...r, status, value: last && last.value !== null ? Number(last.value) : null, day: last ? last.day : null };
  });
  return { title: form.title, fields, rules };
}

async function patientRows(db, scope, patientId) {
  const names = (await db.query(SUFFIXES_SQL)).rows.map(r => r.suffix).filter(x => /^[a-z0-9_]{1,30}$/.test(x || ''));
  const suffixes = CS.scopeSuffixes(scope, names);   // only names that exist, checked above: safe in the query text
  if (!suffixes.length) return null;
  const from = suffixes.map(s => `SELECT code, code_system, unit, value, effective_date, fhir_resource_id FROM fhir_observation_${s} WHERE patient_id = $1`).join(' UNION ');
  return (await db.query(`SELECT code, code_system, unit, value::float8 AS value, to_char(effective_date::date, 'YYYY-MM-DD') AS day FROM (${from}) o ORDER BY effective_date DESC NULLS LAST, fhir_resource_id LIMIT 20000`, [patientId])).rows;
}

function register(app, { env = process.env } = {}) {
  const fail = (res, status, error) => res.status(status).json({ success: false, error });
  app.get('/api/forms', (req, res) => {
    res.json({ success: true, forms: F.library(env).map(p => ({ id: p.item.id, version: p.item.version, draft: p.item.draft, title: parseForm(p).title })) });
  });
  app.post('/api/forms/fill', async (req, res) => {
    const b = req.body || {}, c = CS.parseCaseKey(b.case);
    if (!c || typeof b.id !== 'string') return fail(res, 400, 'Send a form id and one case key.');
    try {
      const p = F.library(env).find(x => x.item.id === b.id);
      if (!p) return fail(res, 404, 'That form is not installed and on.');
      const rows = await patientRows(app.locals.readonly.pool, c.scope, c.patientId);
      if (!rows) return fail(res, 404, 'That batch or group does not exist.');
      res.json({ success: true, id: b.id, version: p.item.version, draft: p.item.draft, case: c.key, links: p.item.links || null, ...fill(parseForm(p), rows) });
    } catch (e) { (app.locals.logger || console).error('form fill failed:', e && e.message); fail(res, 500, 'The form could not be filled.'); }
  });
}

module.exports = { register, parseForm, fill };
