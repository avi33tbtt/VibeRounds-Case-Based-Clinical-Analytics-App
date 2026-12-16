'use strict';
// End-to-end walk (tracker I1): import the demo pack, choose a case, run a template, ask a case question with a browser stand-in, compare two cases.
// One `ok` line per step; the first failed step stops the walk. Not part of `npm test`. Synthetic data only.
// Needs SMOKE_DATABASE_URL: a PostgreSQL database you can write to (creates the app tables if missing, imports a temporary batch and
// deletes it; never drops tables). The server never calls a model (TASKS.md A6): the test plays the browser,
// runs the page's own browser modules in Node, with the real Explorer and audit routes, and a canned reply for the model. Nothing leaves this machine. The server runs
// in this process with sign-in off and the LLM switch on; the audit goes to memory.
// Run:  SMOKE_DATABASE_URL=postgres://... node e2e-case.js          Self-test (no database):  node e2e-case.js --selftest
const crypto = require('crypto');

const QUESTION = 'Which conditions are recorded for this case?';
const ANSWER = JSON.stringify({ findings: [{ text: 'Stub finding.', evidence: [{ resource: 'conditions', id: 1 }] }] });
const must = (ok, why) => { if (!ok) throw new Error(why); };

// ---- pure checks: each throws with the reason ----
function checkTemplate(result, mode) {
  must(result && Array.isArray(result.sections) && result.sections.some(s => s.kind === 'table'), 'the template result has no table');
  must(result.mode === mode, `the result is in mode ${result.mode}, not ${mode}`);
  must(result.egress && result.egress.sent === false, 'the template run does not say that nothing was sent');
  // case-pathway and what-changed are V4 only, so in V2 the skipped steps must be listed
  must(mode !== 'v2' || result.sections.some(s => s.id === 'steps-not-run'), 'skipped steps are not listed');
}
function checkAnswer(reply, released, patientId) {
  must(released && Array.isArray(released.messages) && released.messages.length > 0, 'the browser released no messages');
  must(!JSON.stringify(released.messages).includes(patientId), 'the patient id is in the messages released for the model');
  must(Array.isArray(reply.findings) && reply.findings.length === 1 && reply.findings[0].verified === true, 'the finding was not verified against the sent data');
  must(reply.egress && reply.egress.model, 'the reply has no egress record');
}
function checkCompare(result) {
  must(result && result.a === 'CASE-1' && result.b === 'CASE-2', 'the two cases are not named CASE-1 and CASE-2');
  must(Array.isArray(result.tables) && result.tables.length > 0, 'the comparison has no table');
  must(result.tables.some(t => ['onlyA', 'onlyB', 'changed', 'same'].some(k => Array.isArray(t[k]) ? t[k].length : t[k])), 'every compared table is empty');
}

async function main(env = process.env, out = console.log) {
  const url = env.SMOKE_DATABASE_URL;
  if (!url) { out('e2e: SMOKE_DATABASE_URL is not set, so nothing was run. Point it at a PostgreSQL database you can write to.'); return 2; }
  const { Pool } = require('pg'), S = require('./server'), { buildDemoPack } = require('./demo-pack'), { validateResult } = require('./case-analytics');
  const pool = new Pool({ connectionString: url }), quiet = { log() {}, info() {}, warn() {}, error() {} };
  const pw = 'e2e-' + crypto.randomBytes(8).toString('hex'), cookie = 'vr_session=e2e-' + crypto.randomBytes(16).toString('hex');
  const batch = 'e2e_' + Date.now().toString(36);
  const audited = [];
  let srv = null, base = '', imported = false, passed = 0, failed = 0, step = 'start the server';
  const call = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-import-password': pw, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    must(r.status === 200, `${path.split('?')[0]}: HTTP ${r.status} ${String(j.code || '')} ${String(j.error || '').slice(0, 160)}`);
    return j;
  };
  const ok = text => { passed++; out(`ok   ${text}`); };
  try {
    const app = S.createApp({ pool, logger: quiet, auditStore: { async init() {}, async append(row) { audited.push(row); } },
      env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: pw } });
    await app.locals.audit.ready();   // the real start-up does this; the audit route refuses every send until then
    srv = await new Promise((res, rej) => { const x = app.listen(0, '127.0.0.1', () => res(x)); x.on('error', rej); });
    base = `http://127.0.0.1:${srv.address().port}`;

    step = 'import the demo pack';
    await call('/api/init-schema', {});
    const pack = buildDemoPack();
    await call('/api/import-fhir', { attested: true, batchId: batch, bundle: pack.bundle }); imported = true;
    ok(`import demo pack (${pack.cases.length} cases)`);

    step = 'choose a case';
    const idOf = profile => pack.cases.find(c => c.profile === profile).patientId;
    const list = await call(`/api/explorer/patients?batchId=${batch}&limit=50`);
    const find = id => list.patients.find(p => p.patientId === id);
    const first = find(idOf('default')), second = find(idOf('rich-chronic'));
    must(list.total === pack.cases.length, `the Explorer lists ${list.total} cases, expected ${pack.cases.length}`);
    must(first && first.caseKey && first.modeFit.v2 && second && second.caseKey, 'the two demo cases cannot be chosen for V2');
    ok('choose case (default profile, fits V2)');

    step = 'run a template';
    const run = await call('/api/templates/run', { id: 'generic', cases: [first.caseKey], mode: 'v2' });
    const valid = validateResult(run.result); must(valid.ok, `bad result: ${(valid.errors || []).slice(0, 3).join('; ')}`);
    checkTemplate(run.result, 'v2');
    ok('run template (generic, V2): nothing sent, skipped steps listed');

    step = 'ask a case question';
    const P = require('./llm-payload-browser'), { loadCase } = require('./llm-case-load-browser');
    const headers = { 'x-import-password': pw, cookie };
    const recorder = require('./ai-audit-browser').create({ post: (path, body) => call(path, body), sha256: P.sha256 });
    let released = null;
    const asker = require('./llm-case-browser').create({ payload: P, prepare: require('./llm-prepare-browser'), evidence: require('./llm-evidence-browser'), disclaimerVersion: 'DISC-1',
      loadCase: key => loadCase(key, { fetchImpl: (path, opts) => fetch(base + path, { ...opts, headers: { ...opts.headers, ...headers } }) }),
      audit: d => recorder.release(d),
      chat: async messages => { released = { messages }; return { text: ANSWER }; } });
    const shown = await asker.preview({ caseKey: first.caseKey, feature: 'case-ask', mode: 'v2' });
    const reply = await asker.send({ previewId: shown.previewId, feature: 'case-ask', question: QUESTION, model: 'stub/model' });
    checkAnswer(reply, released, first.patientId);
    must(audited.filter(r => r.action === 'ai.data_release').length === 1, 'the release did not write exactly one audit row');
    ok('ask a case question: audit row first, no patient id sent, finding verified');

    step = 'compare two cases';
    const diff = await call('/api/case-analytics/compare-cases', { id: 'case-snapshot', cases: [first.caseKey, second.caseKey], mode: 'v2' });
    checkCompare(diff.result);
    ok('compare two cases (case-snapshot, V2)');
  } catch (e) {
    failed++; out(`FAIL ${step}`); out(`     ${e && e.message || e}`);
  } finally {
    const warn = what => { failed++; out(`FAIL cleanup: ${what}`); };
    if (imported) await call(`/api/batches/${batch}`, undefined, 'DELETE').then(() => out(`ok   temporary batch ${batch} deleted`), () => warn(`batch ${batch} was not deleted`));
    if (srv) await new Promise(r => srv.close(r));
    await pool.end();
  }
  out(`e2e: ${passed} steps ok, ${failed} failed`);
  return failed ? 1 : 0;
}

module.exports = { main, checkTemplate, checkAnswer, checkCompare };

module.exports.selftest = () => {
  const assert = require('assert');
  const res = { mode: 'v2', egress: { sent: false }, sections: [{ id: 'a', kind: 'table' }, { id: 'steps-not-run', kind: 'table' }] };
  checkTemplate(res, 'v2');
  assert.throws(() => checkTemplate({ ...res, sections: [res.sections[0]] }, 'v2'), /skipped steps/);
  const good = { findings: [{ verified: true }], egress: { model: 'stub/model' } };
  const rel = { messages: [{ role: 'user', content: 'x' }] };
  checkAnswer(good, rel, 'pat-1');
  assert.throws(() => checkAnswer(good, { ...rel, messages: [{ content: 'pat-1' }] }, 'pat-1'), /patient id/);
  assert.throws(() => checkAnswer(good, { messages: [] }, 'pat-1'), /no messages/);
  checkCompare({ a: 'CASE-1', b: 'CASE-2', tables: [{ same: 1 }] });
  assert.throws(() => checkCompare({ a: 'CASE-1', b: 'CASE-2', tables: [{ onlyA: [], same: 0 }] }), /empty/);
  console.log('e2e-case selftest ok');
};

if (require.main === module) {
  if (process.argv.includes('--selftest')) module.exports.selftest();
  else main().then(c => process.exit(c), e => { console.error('e2e: ' + (e && e.message || e)); process.exit(1); });
}
