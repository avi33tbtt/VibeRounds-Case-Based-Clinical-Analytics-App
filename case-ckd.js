'use strict';
// CKD analytic `ckd-staging`: latest eGFR and UACR, CKD stage and albuminuria category, kidney-relevant drugs and the metformin check.
// Modes: V1 text only; V2 codes without dates; V4 codes with record dates, cut at the as-of date. Reads only through ctx.query over the case views.
// DEMO THRESHOLDS, CLINICIAN REVIEW NEEDED (CD-8): no stage, category or flag is judged unless params.demoThresholds is true.
// The stage is by eGFR only. A stage needs a result that persists over 3 months; that is NOT enforced here, so a stage is a prompt to look, not a diagnosis.
const D = require('./case-dm-htn');
const { seriesOf, THRESHOLDS: TH, NOT_ENOUGH, SQL, CKD, EGFR, UACR, codedRows, group, section, dr, refsOf, checkCases, capRows, mention, writtenValue, hasCondition, drugClass, DRUG_CLASSES, realDate, daysBetween, thresholdsOn, ckdStage, albCategory, metforminCheck } = D;

const KIDNEY_DRUGS = ['acei', 'arb', 'sglt2i', 'metformin'];
const NAMES = { acei: 'ACE inhibitor', arb: 'ARB', sglt2i: 'SGLT2 inhibitor', metformin: 'metformin' };
const TITLE = 'CKD: stage, albuminuria and kidney-relevant drugs';
Object.assign(SQL, {
  ck4: `SELECT patient_id, code, code_system, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, (array_agg(fhir_resource_id ORDER BY fhir_resource_id))[1:50] AS ids FROM ob WHERE value IS NOT NULL AND code = '${EGFR.code}' AND unit = '${EGFR.unit}' GROUP BY patient_id, code, code_system, unit, effective_date::date, value ORDER BY patient_id, effective_date::date, value LIMIT ${D.MAX_ROWS + 1}`,
  egf4: SQL.egd4.replace('ORDER BY patient_id, effective_date DESC, value', 'ORDER BY patient_id, effective_date ASC, value')   // earliest result on or before the as-of date
});
const note = on => on
  ? 'DEMO thresholds are ON, clinician review needed: CKD stage by eGFR only (G1 90+, G2 60-89, G3a 45-59, G3b 30-44, G4 15-29, G5 below 15). A stage needs a result that persists over 3 months; that is NOT checked here, so it is a prompt to look, not a diagnosis. Albuminuria A1 below ' + TH.albuminuriaA2 + ', A2 ' + TH.albuminuriaA2 + ' to ' + TH.albuminuriaA3 + ', A3 above ' + TH.albuminuriaA3 + ' mg/g. Metformin: stop below eGFR ' + TH.metforminStopEgfr + ', dose review below ' + TH.metforminReviewEgfr + '.'
  : 'Demo thresholds are OFF (CD-8): no stage, category or flag is judged. To show them, run with the demo thresholds setting on.';

async function v1(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx1), notes, 'medication')), ob = group(capRows(await ctx.query(SQL.ob1), notes, 'lab'));
  const overview = [], detail = [], drill = [], ovDrill = [];
  for (const id of ctx.cases) {
    const dxRows = dx.get(id) || [], meds = rx.get(id) || [], obRows = ob.get(id) || [];
    const named = dxRows.filter(r => mention(r.label, CKD.terms) !== null);
    const drugs = KIDNEY_DRUGS.filter(c => meds.some(r => DRUG_CLASSES[c].some(d => mention(r.label, d.terms) !== null)));
    const values = [];
    for (const r of obRows) { const after = mention(r.label, EGFR.terms); const w = after === null ? null : writtenValue(after); if (w && !w.unit) values.push(w.value); }
    for (const c of drugs) { detail.push([id, 'drug', NAMES[c]]); drill.push(refsOf('MedicationRequest', meds.filter(r => DRUG_CLASSES[c].some(d => mention(r.label, d.terms) !== null)).flatMap(r => r.ids || []))); }
    const text = dxRows.length || meds.length || obRows.length;
    ovDrill.push([...refsOf('Condition', named.flatMap(r => r.ids || [])), ...refsOf('Observation', obRows.filter(r => mention(r.label, EGFR.terms) !== null).flatMap(r => r.ids || []))]);
    overview.push([id, dxRows.length ? (named.length ? 'yes' : 'not named') : null, values.length ? Math.min(...values) : null, meds.length ? drugs.map(c => NAMES[c]).join(', ') || 'none named' : null, text ? 'text read' : 'not enough data in text']);
  }
  notes.unshift('V1 reads text only: CKD and drugs are found by demo dictionary words; an eGFR counts only when a number is written straight after the word. No codes and no dates, so nothing is judged (V4 reads dates). A mention is not proof of a diagnosis or of current use.', note(false));
  return { sections: [dr(ovDrill, section('overview', TITLE, ['Case', 'CKD named in problems', 'Lowest eGFR written', 'Kidney-relevant drugs named', 'Data status'], overview)), dr(drill, section('detail', 'Drugs named in text', ['Case', 'Kind', 'Name'], detail))],
    notes: on ? [...notes, 'V1 judges nothing: the demo thresholds setting has no effect in text mode.'] : notes };
}

async function v2(params, ctx) {
  const notes = [], on = thresholdsOn(params); await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx2), notes, 'medication'));
  const egfr = new Map((await ctx.query(SQL.eg2)).map(r => [r.patient_id, Number(r.v)])), uacr = new Map((await ctx.query(SQL.uc2)).map(r => [r.patient_id, Number(r.v)]));
  const overview = [];
  for (const id of ctx.cases) {
    const coded = codedRows(rx.get(id) || []), ok = coded.length > 0, found = new Set(coded.map(r => drugClass({ code: r.code })).filter(c => KIDNEY_DRUGS.includes(c)));
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, e = egfr.get(id), u = uacr.get(id), ckd = dxRows.some(r => hasCondition(r, CKD));
    const row = [id, has ? (ckd ? 'yes' : 'no') : null, e === undefined ? null : e, u === undefined ? null : u, ok ? KIDNEY_DRUGS.filter(c => found.has(c)).map(c => NAMES[c]).join(', ') || 'none recorded' : null];
    if (on) row.push(ckdStage(e), albCategory(u), found.has('metformin') ? metforminCheck(true, e, false) : 'no metformin recorded');
    row.push(has || ok || e !== undefined || u !== undefined ? 'coded data found' : NOT_ENOUGH);
    overview.push(row);
  }
  notes.unshift('V2 uses codes only (demo SNOMED / ICD-10 / RxNorm / LOINC lists). No dates, so the eGFR is the LOWEST value ever recorded and the UACR the HIGHEST, not the current ones. A record without a code is not read.', note(on));
  return { sections: [section('overview', TITLE, ['Case', 'CKD coded', 'Lowest eGFR (undated)', 'Highest UACR (undated, mg/g)', 'Kidney-relevant drugs recorded', ...(on ? ['CKD stage by eGFR (demo, undated)', 'Albuminuria category (demo, undated)', 'Metformin check (demo)'] : []), 'Data status'], overview)], notes };
}

async function v4(params, ctx) {
  const notes = [], on = thresholdsOn(params), asOf = ctx.asOf || null; await checkCases(ctx, notes);
  const dx = group(capRows(await ctx.query(SQL.dxd4, [asOf]), notes, 'problem')), rx = group(capRows(await ctx.query(SQL.rx4, [asOf]), notes, 'medication'));
  const latest = async sql => new Map((await ctx.query(sql, [asOf])).map(r => [r.patient_id, { v: Number(r.v), d: realDate(r.d), id: r.id }]));
  const egfr = await latest(SQL.egd4), first = await latest(SQL.egf4), uacr = await latest(SQL.uc4);
  const series = group(capRows(await ctx.query(SQL.ck4), notes, 'eGFR'));
  const overview = [], ovDrill = [], detail = [], detailDrill = [], lines = [];
  for (const id of ctx.cases) {
    const s = seriesOf(series.get(id) || [], EGFR, asOf);
    for (const p of s.points) { detail.push([id, p.d, p.v, on ? ckdStage(p.v) : undefined].filter(x => x !== undefined)); detailDrill.push(refsOf('Observation', p.ids)); }
    if (s.points.length) lines.push({ name: id, points: s.points.map(p => ({ x: p.d, y: p.v, ...(p.ids ? { ref: refsOf('Observation', p.ids) } : {}) })) });
    const coded = codedRows(rx.get(id) || []), ok = coded.length > 0;
    const recent = new Set(coded.map(r => ({ cls: drugClass({ code: r.code }), last: realDate(r.last) })).filter(d => KIDNEY_DRUGS.includes(d.cls) && (!asOf || (d.last && daysBetween(d.last, asOf) <= TH.recentRxDays))).map(d => d.cls));
    const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, e = egfr.get(id), f = first.get(id), u = uacr.get(id), ckd = dxRows.some(r => hasCondition(r, CKD));
    const change = e && f && f.d && e.d && f.d !== e.d ? Math.round((e.v - f.v) * 10) / 10 : null;
    const row = [id, has ? (ckd ? 'yes' : 'no') : null, e ? e.v : null, e ? e.d : null, f && e && f.d !== e.d ? f.v : null, change, u ? u.v : null, u ? u.d : null, ok ? KIDNEY_DRUGS.filter(c => recent.has(c)).map(c => NAMES[c]).join(', ') || 'none recently' : null];
    if (on) row.push(e ? ckdStage(e.v) : null, u ? albCategory(u.v) : null, recent.has('metformin') ? metforminCheck(true, e ? e.v : undefined, false) : 'no recent metformin');
    row.push(has || ok || e || u ? 'coded data found' : NOT_ENOUGH);
    overview.push(row);
    ovDrill.push([e, f && e && f.d !== e.d ? f : null, u].flatMap(x => (x && x.id !== null && x.id !== undefined ? refsOf('Observation', [x.id]) : [])));
  }
  notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}. eGFR and UACR are the latest on or before that date; the earlier eGFR is the first dated result.` : 'V4 uses codes and record dates. No as-of date was given: the latest results are used.')
    + ` A drug counts as recent with a record in the last ${TH.recentRxDays} days; records have no stop date, so that is not proof of current use. Demo codes only. A case with no coded diagnosis, medication or result is "${NOT_ENOUGH}".`, note(on));
  const out = { sections: [section('overview', TITLE, ['Case', 'CKD coded', 'Latest eGFR', 'eGFR date', 'Earliest eGFR', 'eGFR change', 'Latest UACR (mg/g)', 'UACR date', `Kidney-relevant drugs (last ${TH.recentRxDays} days)`, ...(on ? ['CKD stage by eGFR (demo)', 'Albuminuria category (demo)', 'Metformin check (demo)'] : []), 'Data status'], overview)], notes };
  out.sections.push(dr(detailDrill, section('detail', 'eGFR by day', ['Case', 'Day', 'eGFR', ...(on ? ['CKD stage by eGFR (demo)'] : [])], detail)));
  if (lines.length) out.sections.push({ id: 'detail-chart', title: 'eGFR by day (chart)', kind: 'series', chart: 'line', unit: EGFR.unit, xLabel: 'Day', yLabel: 'eGFR (' + EGFR.unit + ')', pairedWith: 'detail', series: lines });
  if (ovDrill.some(l => l.length)) out.sections[0].drill = ovDrill;
  return out;
}

const ANALYTICS = [{ id: 'ckd-staging', title: TITLE, version: '1', text: ['v1'], v1, v3: v2, v4 }];
module.exports = { ANALYTICS, TITLE };
