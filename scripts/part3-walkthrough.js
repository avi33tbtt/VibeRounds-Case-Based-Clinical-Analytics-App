'use strict';
// Part 3 walk-through through the API (plan: PLAN_DM2_HTN_SYNTHETIC_AND_ANALYTICS.md, tasks 3.1 and 3.2).
// Needs a running app (npm start) on a scratch database. Synthetic data only. Not for clinical use.
// Usage: BASE=http://localhost:3056 ADMIN_EMAIL=... ADMIN_PASSWORD=... IMPORT_PASSWORD=... node scripts/part3-walkthrough.js
// For each coding level it generates 50 `dm2-htn` patients (seed walk1), imports them as batch dmhtn<level>, takes 20 cases (the basket limit),
// runs suggest, then the 3 new templates in V1, V2 and V4, and prints per template: steps run, steps not run, and the status of the HbA1c and BP steps.
const B = process.env.BASE || 'http://localhost:3056', E = process.env;
let cookie = '';
async function call(method, path, body, hdr = {}) {
  const r = await fetch(B + path, { method, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...hdr }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  let j = null; try { j = await r.json(); } catch { /* not json */ } return { status: r.status, j };
}
const TEMPLATES = ['dm2-comprehensive', 'htn-comprehensive', 'dm2-htn-cardiometabolic'];
const LEVELS = [['full', 'dmhtnfull'], ['partial', 'dmhtnpartial'], ['dx_only', 'dmhtndx'], ['none', 'dmhtnnone']];
const tally = (rows) => JSON.stringify(rows.reduce((c, r) => { const k = r[r.length - 1]; c[k] = (c[k] || 0) + 1; return c; }, {}));
(async () => {
  let r = await call('POST', '/api/auth/login', { email: E.ADMIN_EMAIL, password: E.ADMIN_PASSWORD });
  if (r.status !== 200) throw new Error('login failed: ' + r.status);
  for (const [coding, batch] of LEVELS) {
    r = await call('POST', '/api/synthetic/generate', { profile: 'dm2-htn', coding, count: 50, seed: 'walk1' });
    if (!r.j || !r.j.success) throw new Error('generate failed for ' + coding);
    const imp = await call('POST', '/api/import-fhir', { batchId: batch, bundle: r.j.bundle, attested: true }, { 'x-import-password': E.IMPORT_PASSWORD });
    if (imp.status !== 200) throw new Error('import failed for ' + coding + ': ' + JSON.stringify(imp.j).slice(0, 200));
    const list = await call('GET', `/api/explorer/patients?batchId=${batch}&limit=20`);
    const cases = list.j.patients.map(p => p.caseKey);
    const sg = await call('POST', '/api/templates/suggest', { cases: cases.slice(0, 1), context: { mode: 'v2' } });
    console.log(`\n=== ${coding} (${batch}), ${cases.length} cases; first suggestion order: ${sg.j.cases[0].suggestions.map(s => s.key || s.id).join(' > ')}`);
    for (const mode of ['v1', 'v2', 'v4']) for (const id of TEMPLATES) {
      const ctx = mode === 'v4' ? { mode, asOf: new Date().toISOString().slice(0, 10) } : { mode };
      const rr = await call('POST', '/api/templates/run', { id, cases, mode, context: ctx });
      if (!rr.j || !rr.j.success) { console.log(mode, id, 'ERROR', rr.status, JSON.stringify(rr.j).slice(0, 200)); continue; }
      const s = rr.j.result.sections, nr = s.find(x => x.id === 'steps-not-run');
      const hb = s.find(x => /overview/.test(x.id) && (x.cols || []).some(c => /HbA1c/.test(c)) && (x.cols || []).includes('Data status'));
      console.log(mode, id.padEnd(24), 'not run:', nr ? nr.rows.length : 0, '| HbA1c step:', hb ? tally(hb.rows) : '-');
    }
  }
})().catch(e => { console.error(e.message); process.exit(1); });
