'use strict';
// S13.08a: a disease analytic made from DATA. A disease profile (profiles/*.json, or one installed from the Marketplace) may carry an `analytic` block;
// this module builds the analytic `<key>-review` from it, so a new disease needs no new analytic code (stage S13). PROTOTYPE. Synthetic data only.
//   analytic = { title?, condition: { snomed?, icd10? }, labs: [{ name, loinc, unit }], drugClasses?: [{ name, rxnorm: [code] }] }   (checked by disease-profile.js `validateProfile`)
// V2 only here (codes, no dates): condition coded, lowest and highest value of each lab ever recorded, drug classes recorded. V4 and V1: row S13.08b.
// No threshold, goal or stage is judged (CD-8). Demo codes: verify before any real use. Reads only through ctx.query over the case views.
//   analytics() -> [analytic] for every loaded profile with the block     Self-test:  node case-profile-analytic.js --selftest
const D = require('./case-dm-htn');
const T = require('./terminology');
const { SQL, NOT_ENOUGH, MAX_ROWS, codedRows, group, section, capRows, checkCases, hasCondition, ICD10 } = D;

const LIMIT = `LIMIT ${MAX_ROWS + 1}`;
// The codes and units were checked by the profile validator (letters, digits and a few signs), so they can stand in the query text like the dictionary constants do.
const labSql = labs => `SELECT patient_id, code, unit, MIN(value)::float8 AS lo, MAX(value)::float8 AS hi FROM ob WHERE value IS NOT NULL AND (${labs.map(l => `(code = '${l.loinc}' AND unit = '${l.unit}')`).join(' OR ')}) GROUP BY 1, 2, 3 ORDER BY 1, 2, 3 ${LIMIT}`;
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
  return { id, title, version: '1', v3: v2 };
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
  const a = build(profile); assert.strictEqual(a.id, 'zz-review'); assert.deepStrictEqual(E.modesOf(a), ['v2']);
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
    console.log('case-profile-analytic selftest ok');
  }).catch(e => { console.error(e); process.exit(1); });
}
