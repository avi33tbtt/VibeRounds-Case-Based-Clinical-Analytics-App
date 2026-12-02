// Checks for row B4d4: the FHIR fetch needs attested:true (CD-11) and forwards it to /api/import-fhir. A fake HAPI server stands in for
// the FHIR server; the database is a stub, so a fetch that gets as far as the database shows up as a pool.connect() call.
process.env.EHR_BASE_URL = 'http://127.0.0.1:9';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const net = require('node:net');
const S = require('../server');
const { auth } = require('../security');
const { fhirConnect } = require('../knowledge');

const quiet = { log() {}, warn() {}, error() {} };
const PW = 'a very long password';
const listen = (handler, port = 0) => new Promise(r => { const s = http.createServer(handler); s.listen(port, '127.0.0.1', () => r(s)); });
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

// fake HAPI: one patient p1; every other search returns one resource of that type
function fakeHapi(hits) {
  return listen((req, res) => {
    hits.push(req.url);
    const type = (req.url.split('?')[0].split('/')[2]) || '';
    res.setHeader('content-type', 'application/fhir+json');
    if (type === 'metadata') return res.end(JSON.stringify({ resourceType: 'CapabilityStatement', fhirVersion: '4.0.1' }));
    const resource = type === 'Patient' ? { resourceType: 'Patient', id: 'p1' } : { resourceType: type, id: type.toLowerCase() + '1', subject: { reference: 'Patient/p1' } };
    res.end(JSON.stringify({ resourceType: 'Bundle', type: 'searchset', entry: [{ resource }] }));
  });
}

function memAuth() {
  const users = [], sessions = new Map();
  return { users, async init() {}, async purgeExpired() {}, async countUsers() { return users.length; },
    async findByEmail(e) { return users.find(u => u.email === e) || null; },
    async createUser({ email, hash, role }) { users.push({ id: users.length + 1, email, password_hash: hash, role, is_active: true }); return users.length; },
    async setPassword() {}, async touchLogin() {},
    async createSession({ tokenHash, userId }) { sessions.set(tokenHash, userId); },
    async findSession(th) { const u = users.find(x => x.id === sessions.get(th)); return u && u.is_active ? { id: u.id, email: u.email, role: u.role } : null; },
    async deleteSession(th) { sessions.delete(th); }, async deleteUserSessions() {} };
}

async function setupApp(hapiUrl) {
  const port = await freePort(), counts = { connects: 0 };
  const pool = { query: async () => ({ rows: [] }), connect: async () => { counts.connects++; throw new Error('db reached'); } };
  const store = memAuth();
  const app = S.createApp({ pool, port, env: { ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: PW, IMPORT_PASSWORD: 'imp' }, logger: quiet, authStore: store, auditStore: { async init() {}, async append() {} }, readonlyPool: pool });
  await app.locals.auth.ready();
  const srv = await new Promise(r => { const s = app.listen(port, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${port}`;
  const cookie = (await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@example.org', password: PW }) })).headers.get('set-cookie').split(';')[0];
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie, 'x-import-password': 'imp' }, body: body === undefined ? undefined : JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, json };
  };
  const fetchBody = extra => ({ batchId: 'hapi1', connection: { baseUrl: hapiUrl + '/fhir' }, maxPatients: 1, resources: ['Condition'], ...extra });
  return { call, counts, fetchBody, close: () => new Promise(r => srv.close(r)) };
}
const waitJob = async (s, id) => { for (let i = 0; i < 100; i++) { const j = (await s.call('GET', '/api/ehr/jobs/' + id)).json.job; if (j.status !== 'running') return j; await new Promise(r => setTimeout(r, 50)); } throw new Error('job did not finish'); };

test('fetch without attested:true is refused before any server is contacted', async () => {
  const hits = [], hapi = await fakeHapi(hits), s = await setupApp(`http://127.0.0.1:${hapi.address().port}`);
  try {
    for (const extra of [{}, { attested: false }, { attested: 'true' }, { attested: 1 }, { attested: null }]) {
      const r = await s.call('POST', '/api/ehr/fetch', s.fetchBody(extra));
      assert.strictEqual(r.status, 400, JSON.stringify(extra)); assert.strictEqual(r.json.code, 'ATTESTATION_REQUIRED');
    }
    assert.strictEqual(hits.length, 0, 'the FHIR server was never contacted');
    assert.strictEqual(s.counts.connects, 0, 'database untouched');
    assert.strictEqual((await s.call('POST', '/api/ehr/fetch', { attested: true })).status, 400, 'a bad batch name is still a plain 400');
  } finally { await s.close(); hapi.close(); }
});

test('fetch with attested:true runs, and its loopback import passes the gates and the attestation check, reaching the database', async () => {
  const hits = [], hapi = await fakeHapi(hits), s = await setupApp(`http://127.0.0.1:${hapi.address().port}`);
  try {
    const r = await s.call('POST', '/api/ehr/fetch', s.fetchBody({ attested: true }));
    assert.strictEqual(r.status, 200); assert.ok(r.json.jobId);
    const job = await waitJob(s, r.json.jobId);
    assert.ok(hits.some(u => u.startsWith('/fhir/Patient')) && hits.some(u => u.startsWith('/fhir/Condition')), 'fake HAPI was queried: ' + hits.join(' '));
    assert.ok(s.counts.connects >= 1, 'the import reached the database (token, port and attestation all accepted)');
    assert.strictEqual(job.status, 'error');
    assert.match(job.message, /Import failed/);
    assert.doesNotMatch(job.message, /ttest|password|Not signed in|AUTH_REQUIRED/i);
  } finally { await s.close(); hapi.close(); }
});

test('the flusher forwards attested only when the job carries it (a job built any other way sends false)', async () => {
  const bodies = [], imp = await listen((req, res) => { let d = ''; req.on('data', c => d += c); req.on('end', () => { bodies.push(JSON.parse(d)); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ success: true, batchSuffix: 'x' })); }); });
  const hits = [], hapi = await fakeHapi(hits);
  try {
    const { runJob, newJob, makeClient, normalizeSource, buildQueries } = fhirConnect.pure;
    const run = async attested => {
      const job = newJob('b1');
      if (attested) Object.defineProperty(job, 'attested', { value: true, enumerable: false });
      await runJob(job, { client: makeClient({ baseUrl: `http://127.0.0.1:${hapi.address().port}/fhir` }), resources: ['Condition'], maxPatients: 1, source: normalizeSource({ type: 'list' }), queries: buildQueries('default'), importUrl: `http://127.0.0.1:${imp.address().port}/api/import-fhir` });
      assert.strictEqual(job.status, 'done', job.message);
    };
    await run(false); await run(true);
    assert.deepStrictEqual(bodies.map(b => b.attested), [false, true]);
    assert.ok(bodies[1].bundle.entry.length >= 2 && bodies[1].batchId === 'b1');
  } finally { imp.close(); hapi.close(); }
});
