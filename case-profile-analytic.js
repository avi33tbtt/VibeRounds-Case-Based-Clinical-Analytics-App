'use strict';
// S13.08a: a disease analytic made from DATA. A disease profile (profiles/*.json, or one installed from the Marketplace) may carry an `analytic` block;
// this module builds the analytic `<key>-review` from it, so a new disease needs no new analytic code (stage S13). PROTOTYPE. Synthetic data only.
//   analytic = { title?, condition: { snomed?, icd10? }, labs: [{ name, loinc, unit }], drugClasses?: [{ name, rxnorm: [code] }] }   (checked by disease-profile.js `validateProfile`)
// V2 (S13.08a): codes, no dates: condition coded, lowest and highest value of each lab ever recorded, drug classes recorded.
// V4 (S13.08b): codes with record dates, cut at the as-of date: per lab the latest value and date, the earliest, the change; drug classes with a record in the last `recentRxDays` days; a table of every day and one line chart per lab.
//   Chart section ids (a profile `charts` entry names them): `detail-chart-<n>`, n = the lab's place in `analytic.labs`, 1 first; mode V4, chart line, value = the lab name, unit = the lab unit, pairedWith `detail`.
// V1 (S13.08b): text only: the condition is looked for by the PROFILE TITLE, each lab by its `name`, each drug class by its `name` (the block holds no other words, so a drug written by its own name is not found; use V2 or V4 for that).
//   A lab counts only when a number is written straight after its name, with no unit or the profile unit.
// No threshold, goal or stage is judged (CD-8). Demo codes: verify before any real use. Reads only through ctx.query over the case views.
//   analytics() -> [analytic] for every loaded profile with the block     Self-test:  node case-profile-analytic.js --selftest
const D = require('./case-dm-htn');
const T = require('./terminology');
const { SQL, NOT_ENOUGH, MAX_ROWS, codedRows, group, section, dr, refsOf, capRows, checkCases, hasCondition, ICD10, seriesOf, mention, writtenValue, realDate, daysBetween, THRESHOLDS: TH } = D;

const LIMIT = `LIMIT ${MAX_ROWS + 1}`;
// The codes and units were checked by the profile validator (letters, digits and a few signs), so they can stand in the query text like the dictionary constants do.
const labWhere = labs => labs.map(l => `(code = '${l.loinc}' AND unit = '${l.unit}')`).join(' OR ');
const labSql = labs => `SELECT patient_id, code, unit, MIN(value)::float8 AS lo, MAX(value)::float8 AS hi FROM ob WHERE value IS NOT NULL AND (${labWhere(labs)}) GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 ${LIMIT}`;
const seriesSql = labs => `SELECT patient_id, code, code_system, unit, to_char(effective_date::date, 'YYYY-MM-DD') AS d, value::float8 AS v, COUNT(*)::int AS n, (array_agg(fhir_resource_id ORDER BY fhir_resource_id))[1:50] AS ids FROM ob WHERE value IS NOT NULL AND (${labWhere(labs)}) GROUP BY patient_id, code, code_system, unit, effective_date::date, value ORDER BY patient_id, code, effective_date::date, value ${LIMIT}`;
const normUnit = u => String(u ?? '').toLowerCase().replace(/[^a-z0-9/%]/g, '');
const condOf = c => ({ snomed: c.snomed || null, icd10: c.icd10 ? new RegExp('^' + c.icd10.replace(/\./g, '\\.')) : /$^/ });
const num = v => (v === null || v === undefined ? null : Number(v));

function build(profile) {
  const a = profile.analytic, id = `${profile.key}-review`, title = a.title || `${profile.title}: review`, drugs = a.drugClasses || [];
  const cond = condOf(a.condition), sql = labSql(a.labs);
  async function v2(params, ctx) {
    const notes = []; await checkCases(ctx, notes);
    const dx = group(capRows(await ctx.query(SQL.dx2), notes, 'problem')), rx = drugs.length ? group(capRows(await ctx.query(SQL.rx2), notes, 'medication')) : new Map();
    const labs = group(capRows(await ctx.query(sql), notes, 'lab'));
    const cols = ['Case', `${profile.title} coded`, ...a.labs.flatMap(l => [`Lowest ${l.name} (undated, ${l.unit})`, `Highest ${l.name} (undated, ${l.unit})`]), ...(drugs.length ? ['Drug classes recorded'] : []), 'Data status'];
    const rows = [];
    for (const caseId of ctx.cases) {
      const dxRows = codedRows(dx.get(caseId) || []), has = dxRows.length > 0, coded = codedRows(rx.get(caseId) || []);
      const mine = labs.get(caseId) || [], vals = a.labs.flatMap(l => { const r = mine.find(x => x.code === l.loinc && x.unit === l.unit); return [r ? num(r.lo) : null, r ? num(r.hi) : null]; });
      const row = [caseId, has ? (dxRows.some(r => hasCondition(r, cond)) ? 'yes' : 'no') : null, ...vals];
      if (drugs.length) row.push(coded.length ? drugs.filter(d => coded.some(r => d.rxnorm.includes(String(r.code).trim()))).map(d => d.name).join(', ') || 'none recorded' : null);
      row.push(has || mine.length || coded.length ? 'coded data found' : NOT_ENOUGH);
      rows.push(row);
    }
    notes.unshift('V2 uses codes only (demo SNOMED / ICD-10 / RxNorm / LOINC lists). No dates, so each lab shows the LOWEST and the HIGHEST value ever recorded, not the current one. A value is read only when its code AND unit match the profile. Nothing is judged: no stage, goal or flag. A case with no coded record says "' + NOT_ENOUGH + '".');
    return { sections: [section('overview', title, cols, rows)], notes };
  }

  async function v4(params, ctx) {
    const notes = [], asOf = ctx.asOf || null; await checkCases(ctx, notes);
    const dx = group(capRows(await ctx.query(SQL.dxd4, [asOf]), notes, 'problem')), rx = drugs.length ? group(capRows(await ctx.query(SQL.rx4, [asOf]), notes, 'medication')) : new Map();
    const series = group(capRows(await ctx.query(seriesSql(a.labs)), notes, 'lab'));
    const cols = ['Case', `${profile.title} coded`, ...a.labs.flatMap(l => [`Latest ${l.name} (${l.unit})`, `${l.name} date`, `Earliest ${l.name}`, `${l.name} change`]), ...(drugs.length ? [`Drug classes (last ${TH.recentRxDays} days)`] : []), 'Data status'];
    const overview = [], ovDrill = [], detail = [], detailDrill = [], lines = a.labs.map(() => []);
    for (const id of ctx.cases) {
      const dxRows = codedRows(dx.get(id) || []), has = dxRows.length > 0, matched = dxRows.filter(r => hasCondition(r, cond)), coded = codedRows(rx.get(id) || []);
      const per = a.labs.map(l => seriesOf(series.get(id) || [], { code: l.loinc, unit: l.unit }, asOf)), vals = [], refs = [...refsOf('Condition', matched.flatMap(r => r.ids || []))];
      per.forEach((s, i) => {
        const e = s.latest, f = s.points[0], two = e && f && f.d !== e.d;
        vals.push(e ? e.v : null, e ? e.d : null, two ? f.v : null, two ? Math.round((e.v - f.v) * 100) / 100 : null);
        if (e) refs.push(...refsOf('Observation', [...(e.ids || []), ...(two ? f.ids || [] : [])]));
        for (const p of s.points) { detail.push([id, a.labs[i].name, p.d, p.v, a.labs[i].unit]); detailDrill.push(refsOf('Observation', p.ids)); }
        if (s.points.length) lines[i].push({ name: id, points: s.points.map(p => ({ x: p.d, y: p.v, ...(p.ids ? { ref: refsOf('Observation', p.ids) } : {}) })) });
      });
      const row = [id, has ? (matched.length ? 'yes' : 'no') : null, ...vals];
      if (drugs.length) {
        const recent = coded.filter(r => !asOf || (realDate(r.last) && daysBetween(realDate(r.last), asOf) <= TH.recentRxDays));
        row.push(coded.length ? drugs.filter(d => recent.some(r => d.rxnorm.includes(String(r.code).trim()))).map(d => d.name).join(', ') || 'none recently' : null);
      }
      row.push(has || coded.length || per.some(s => s.points.length) ? 'coded data found' : NOT_ENOUGH);
      overview.push(row); ovDrill.push(refs.slice(0, 50));   // S13.08f: a drill list holds 50 records at most (a long history has more)
    }
    notes.unshift((asOf ? `V4 uses codes and record dates, cut at ${asOf}. Each lab shows the latest value on or before that date, the earliest dated value, and the change (a day with several results shows their mean).` : 'V4 uses codes and record dates. No as-of date was given: the latest results are used.')
      + ` A drug class counts as recent with a record in the last ${TH.recentRxDays} days; records have no stop date, so that is not proof of current use. A value is read only when its code AND unit match the profile. Nothing is judged: no stage, goal or flag. Demo codes only. A case with no coded diagnosis, medication or result says "${NOT_ENOUGH}".`);
    const out = { sections: [dr(ovDrill, section('overview', title, cols, overview)), dr(detailDrill, section('detail', `${a.labs.length > 1 ? 'Results' : a.labs[0].name} by day`, ['Case', 'Lab', 'Day', 'Value', 'Unit'], detail))], notes };
    a.labs.forEach((l, i) => { if (lines[i].length) out.sections.push({ id: `detail-chart-${i + 1}`, title: `${l.name} by day (chart)`, kind: 'series', chart: 'line', unit: l.unit, xLabel: 'Day', yLabel: `${l.name} (${l.unit})`, pairedWith: 'detail', series: lines[i] }); });
    return out;
  }

  async function v1(params, ctx) {
    const notes = []; await checkCases(ctx, notes);
    const dx = group(capRows(await ctx.query(SQL.dx1), notes, 'problem')), ob = group(capRows(await ctx.query(SQL.ob1), notes, 'lab')), rx = drugs.length ? group(capRows(await ctx.query(SQL.rx1), notes, 'medication')) : new Map();
    const cols = ['Case', `${profile.title} named in problems`, ...a.labs.flatMap(l => [`Lowest ${l.name} written`, `Highest ${l.name} written`]), ...(drugs.length ? ['Drug classes named'] : []), 'Data status'];
    const overview = [], ovDrill = [], detail = [], drill = [];
    for (const id of ctx.cases) {
      const dxRows = dx.get(id) || [], meds = rx.get(id) || [], obRows = ob.get(id) || [], named = dxRows.filter(r => mention(r.label, [profile.title]) !== null);
      const refs = [...refsOf('Condition', named.flatMap(r => r.ids || []))], vals = [];
      for (const l of a.labs) {
        const mine = obRows.filter(r => mention(r.label, [l.name]) !== null), got = [];
        for (const r of mine) { const w = writtenValue(mention(r.label, [l.name])); if (w && (!w.unit || normUnit(w.unit) === normUnit(l.unit))) got.push(w.value); }
        vals.push(got.length ? Math.min(...got) : null, got.length ? Math.max(...got) : null); refs.push(...refsOf('Observation', mine.flatMap(r => r.ids || [])));
      }
      const row = [id, dxRows.length ? (named.length ? 'yes' : 'not named') : null, ...vals];
      if (drugs.length) {
        const found = drugs.filter(d => meds.some(r => mention(r.label, [d.name]) !== null));
        for (const d of found) { detail.push([id, 'drug class', d.name]); drill.push(refsOf('MedicationRequest', meds.filter(r => mention(r.label, [d.name]) !== null).flatMap(r => r.ids || []))); }
        row.push(meds.length ? found.map(d => d.name).join(', ') || 'none named' : null);
      }
      row.push(dxRows.length || meds.length || obRows.length ? 'text read' : 'not enough data in text');
      overview.push(row); ovDrill.push(refs.slice(0, 50));   // S13.08f: a drill list holds 50 records at most (a long history has more)
    }
    notes.unshift(`V1 reads text only: the disease is found by the profile title "${profile.title}", each lab by its name and each drug class by its class name (a drug written by its own name is not found). A lab counts only when a number is written straight after its name, with no unit or the profile unit. No codes and no dates, so nothing is judged (V4 reads dates). A mention is not proof of a diagnosis or of current use.`);
    return { sections: [dr(ovDrill, section('overview', title, cols, overview)), dr(drill, section('detail', 'Drug classes named in text', ['Case', 'Kind', 'Name'], detail))], notes };
  }
  require('./disease-profile').noteDataAnalytic(id, profile.key);   // S13.08c: gated by its profile
  // L3: the version follows the block, so a cached result of an older definition is never shown for a new one.
  const version = '1.' + require('crypto').createHash('sha256').update(JSON.stringify([profile.title, profile.analytic])).digest('hex').slice(0, 8);
  const rollUp = a.condition.match === 'subtypes' ? { dx: [a.condition.snomed] } : null;   // HM1
  return { id, title, version, ...(rollUp ? { rollUp } : {}), text: ['v1'], v1, v3: v2, v4 };
}

const analytics = () => require('./disease-profile').loadProfiles().filter(p => p.analytic).map(build);
module.exports = { build, analytics };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert'), { validateProfile } = require('./disease-profile'), E = require('./case-analytics');
  const ckd = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'profiles', 'ckd.json'), 'utf8')), { generator, ...rest } = ckd;   // a valid profile to build on
  const profile = { ...rest, key: 'zz', title: 'Test disease',
    analytic: { condition: { snomed: '84114007', icd10: 'I50' }, labs: [{ name: 'NT-proBNP', loinc: '33762-6', unit: 'pg/mL' }], drugClasses: [{ name: 'beta blocker', rxnorm: ['866427'] }] } };
  assert.ok(validateProfile(profile).ok, 'a profile with the block is valid: ' + JSON.stringify(validateProfile(profile).errors));
  const refuse = (mut, frag) => { const q = JSON.parse(JSON.stringify(profile)); mut(q.analytic); const r = validateProfile(q); assert.ok(!r.ok && r.errors.some(e => e.includes(frag)), frag + ' -> ' + JSON.stringify(r.errors)); };
  refuse(x => { x.extra = 1; }, 'field not allowed'); refuse(x => { x.condition = {}; }, 'condition'); refuse(x => { x.condition = { snomed: "1'; DROP" }; }, 'condition');
  refuse(x => { x.labs = []; }, 'labs'); refuse(x => { x.labs[0].unit = "mg'/dL"; }, 'labs[0]'); refuse(x => { x.labs[0].loinc = 'abc'; }, 'labs[0]');
  refuse(x => { x.drugClasses[0].rxnorm = ['x1']; }, 'drugClasses[0]'); refuse(x => { x.labs.push({ ...x.labs[0] }); }, 'repeats');
  assert.ok(validateProfile({ ...profile, analytic: undefined }).ok, 'the block is optional');
  const a = build(profile); assert.strictEqual(a.id, 'zz-review'); assert.deepStrictEqual(E.modesOf(a), ['v1', 'v2', 'v4']); assert.ok(E.validateAnalytic(a).ok);
  const rowsOf = { dx: [{ patient_id: 'A', code: '84114007', code_system: 'http://snomed.info/sct', n: 1 }, { patient_id: 'B', code: 'I50.9', code_system: ICD10, n: 1 }, { patient_id: 'C', code: 'E11.9', code_system: ICD10, n: 1 }],
    ob: [{ patient_id: 'A', code: '33762-6', unit: 'pg/mL', lo: 400, hi: 2100 }, { patient_id: 'A', code: '33762-6', unit: 'ng/L', lo: 1, hi: 2 }], rx: [{ patient_id: 'A', code: '866427', n: 2 }, { patient_id: 'C', code: '999', n: 1 }] };
  const ctx = { cases: ['A', 'B', 'C', 'D'], query: async s => (/FROM ob/.test(s) ? rowsOf.ob : /medication_code/.test(s) ? rowsOf.rx : /FROM dx/.test(s) ? rowsOf.dx : /DISTINCT patient_id FROM p/.test(s) ? ['A', 'B', 'C'].map(x => ({ patient_id: x })) : []) };
  a.v3({}, ctx).then(out => {
    const r = out.sections[0].rows, byId = Object.fromEntries(r.map(x => [x[0], x]));
    assert.deepStrictEqual(out.sections[0].cols.slice(0, 4), ['Case', 'Test disease coded', 'Lowest NT-proBNP (undated, pg/mL)', 'Highest NT-proBNP (undated, pg/mL)']);
    assert.deepStrictEqual(byId.A, ['A', 'yes', 400, 2100, 'beta blocker', 'coded data found'], 'SNOMED match, the lab with the right unit only, drug by RxNorm');
    assert.strictEqual(byId.B[1], 'yes', 'ICD-10 prefix match'); assert.strictEqual(byId.C[1], 'no'); assert.strictEqual(byId.C[4], 'none recorded');
    assert.strictEqual(byId.D[5], NOT_ENOUGH, 'no data is said, not guessed'); assert.strictEqual(byId.D[1], null);
    assert.ok(/FROM ob WHERE value IS NOT NULL AND \(\(code = '33762-6' AND unit = 'pg\/mL'\)\)/.test(labSql(profile.analytic.labs)));
    return v4and1();
  }).then(() => console.log('case-profile-analytic selftest ok')).catch(e => { console.error(e); process.exit(1); });
  async function v4and1() {
    const dxd = [{ patient_id: 'A', code: '84114007', code_system: 'http://snomed.info/sct', ids: ['c1'] }, { patient_id: 'B', code: 'I50.9', code_system: ICD10, ids: ['c2'] }, { patient_id: 'C', code: 'E11.9', code_system: ICD10 }];
    const lab = (p, unit, d, v, id) => ({ patient_id: p, code: '33762-6', code_system: 'http://loinc.org', unit, d, v, n: 1, ids: [id] });
    const obd = [lab('A', 'pg/mL', '2026-01-10', 2100, 'o1'), lab('A', 'pg/mL', '2026-05-01', 900, 'o2'), lab('A', 'pg/mL', '2026-08-01', 300, 'o3'), lab('A', 'ng/L', '2026-02-01', 5, 'o4'), lab('B', 'pg/mL', '2026-03-01', 700, 'o5')];
    const rxd = [{ patient_id: 'A', code: '866427', last: '2026-03-01' }, { patient_id: 'B', code: '866427', last: '2024-01-01' }, { patient_id: 'C', code: '999', last: '2026-03-01' }];
    const lbl = (p, label, id) => ({ patient_id: p, label, n: 1, ids: [id] });
    const q = async s => (/DISTINCT patient_id FROM p/.test(s) ? ['A', 'B', 'C', 'D'].map(x => ({ patient_id: x })) : /AS label[\s\S]*FROM dx /.test(s) ? [lbl('A', 'Test disease, stage 2', 'c1'), lbl('B', 'No test disease', 'c2')] : /AS label[\s\S]*FROM ob /.test(s) ? [lbl('A', 'NT-proBNP 1800', 'o1'), lbl('A', 'NT-proBNP: 600 pg/mL', 'o2'), lbl('A', 'NT-proBNP 40 mg/dL', 'o9')] : /AS label[\s\S]*FROM rx /.test(s) ? [lbl('A', 'Metoprolol, beta blocker 50 mg', 'r1')]
      : /FROM ob/.test(s) ? obd : /FROM dx/.test(s) ? dxd : /FROM rx/.test(s) ? rxd : []);
    const a = build(profile), ctx = { cases: ['A', 'B', 'C', 'D'], query: q, asOf: '2026-06-30' }, by = out => Object.fromEntries(out.sections[0].rows.map(x => [x[0], x]));
    const o4 = await a.v4({}, ctx), r4 = by(o4), c4 = o4.sections[0].cols;
    assert.deepStrictEqual(c4.slice(0, 6), ['Case', 'Test disease coded', 'Latest NT-proBNP (pg/mL)', 'NT-proBNP date', 'Earliest NT-proBNP', 'NT-proBNP change']);
    assert.deepStrictEqual(r4.A, ['A', 'yes', 900, '2026-05-01', 2100, -1200, 'beta blocker', 'coded data found'], 'cut at the as-of date, the other unit left out, change = latest - earliest');
    assert.deepStrictEqual(r4.B, ['B', 'yes', 700, '2026-03-01', null, null, 'none recently', 'coded data found'], 'one point: no earliest and no change; an old drug is not recent');
    assert.strictEqual(r4.C[1], 'no'); assert.strictEqual(r4.C[6], 'none recently'); assert.strictEqual(r4.D[7], NOT_ENOUGH); assert.strictEqual(r4.D[2], null);
    assert.deepStrictEqual(o4.sections[0].drill[0], [{ resource: 'Condition', id: 'c1' }, { resource: 'Observation', id: 'o2' }, { resource: 'Observation', id: 'o1' }], 'drill ids: condition, latest, earliest');
    assert.strictEqual(o4.sections[1].rows.length, 3, 'A has two points, B one'); assert.deepStrictEqual(o4.sections[1].rows[0], ['A', 'NT-proBNP', '2026-01-10', 2100, 'pg/mL']);
    const ch = o4.sections.find(x => x.id === 'detail-chart-1'); assert.ok(ch && ch.kind === 'series' && ch.chart === 'line' && ch.unit === 'pg/mL' && ch.pairedWith === 'detail' && ch.series.length === 2, 'one line chart per lab, one line per case with data');
    const secErr = o => E.validateResult(o).errors.filter(e => /section/.test(e)); assert.deepStrictEqual(secErr(o4), [], 'the engine accepts the sections');
    const n4 = await a.v4({}, { ...ctx, asOf: null }); assert.strictEqual(by(n4).A[2], 300, 'no as-of date: the latest result is used'); assert.strictEqual(by(n4).B[6], 'beta blocker', 'no as-of date: every drug record counts');
    const o1 = await a.v1({}, ctx), r1 = by(o1);
    assert.deepStrictEqual(o1.sections[0].cols, ['Case', 'Test disease named in problems', 'Lowest NT-proBNP written', 'Highest NT-proBNP written', 'Drug classes named', 'Data status']);
    assert.deepStrictEqual(r1.A, ['A', 'yes', 600, 1800, 'beta blocker', 'text read'], 'a number with another unit (mg/dL) is not read; the profile unit is');
    assert.strictEqual(r1.B[1], 'not named', 'a negated mention is not a mention'); assert.strictEqual(r1.D[5], 'not enough data in text'); assert.strictEqual(r1.D[1], null);
    assert.deepStrictEqual(o1.sections[1].rows, [['A', 'drug class', 'beta blocker']]); assert.deepStrictEqual(secErr(o1), []);
    const bare = build({ ...profile, analytic: { condition: profile.analytic.condition, labs: profile.analytic.labs } }), o = await bare.v4({}, ctx);
    assert.ok(!o.sections[0].cols.some(c => /Drug/.test(c)) && (await bare.v1({}, ctx)).sections[0].cols.length === 5, 'without drug classes there is no drug column and no medication query');
  }
}
