// S8.15g4 (findings 12, 13, 15): request size, listen address, database TLS. No database needed.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../server');

const quiet = { log() {}, warn() {}, error() {} };
async function serve(env) {
  const boom = { query() { throw new Error('the database must not be touched'); }, connect() { throw new Error('the database must not be touched'); } };
  const app = S.createApp({ pool: boom, env: { AUTH_DISABLED: 'true', IMPORT_PASSWORD: 'pw', ...env }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const call = async (path, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch (e) { /* not JSON */ }
    return { status: res.status, json };
  };
  return { call, close: () => new Promise(r => srv.close(r)) };
}

test('finding 12: a route other than the import route refuses a body over the small limit; the import route takes a larger one', async () => {
  const s = await serve({ JSON_MAX_BYTES: '10kb', IMPORT_MAX_BYTES: '1mb' });
  try {
    const big = { x: 'a'.repeat(50 * 1024) };
    const other = await s.call('/api/cases', big);
    assert.strictEqual(other.status, 413, 'too large for a normal route');
    assert.match(String(other.json && other.json.error), /entity\.too\.large/);
    const imp = await s.call('/api/import-fhir', big, { 'x-import-password': 'pw' });
    assert.notStrictEqual(imp.status, 413, 'the import route reads the same body');
    assert.ok(!/entity\.too\.large/.test(JSON.stringify(imp.json)));
    const tooBig = await s.call('/api/import-fhir', { x: 'a'.repeat(2 * 1024 * 1024) }, { 'x-import-password': 'pw' });
    assert.match(String(tooBig.json && tooBig.json.error), /entity\.too\.large/, 'the import route still has a limit');
  } finally { await s.close(); }
});

test('finding 12: the defaults are 6mb and 512mb (a 5 MB saved output must fit)', async () => {
  const s = await serve({});
  try {
    const r = await s.call('/api/cases', { x: 'a'.repeat(5 * 1024 * 1024) });
    assert.ok(!/entity\.too\.large/.test(JSON.stringify(r.json)), '5 MB passes the default');
    const r2 = await s.call('/api/cases', { x: 'a'.repeat(7 * 1024 * 1024) });
    assert.match(String(r2.json && r2.json.error), /entity\.too\.large/);
  } finally { await s.close(); }
});

test('finding 13: listens on this machine only unless HOST is set or the app runs on Render', () => {
  assert.strictEqual(S.listenHost({}), '127.0.0.1');
  assert.strictEqual(S.listenHost({ RENDER: 'true' }), '0.0.0.0');
  assert.strictEqual(S.listenHost({ HOST: '192.168.1.5', RENDER: 'true' }), '192.168.1.5');
  assert.strictEqual(S.listenHost({ HOST: '  ' }), '127.0.0.1');
});

test('finding 15: database TLS checks the certificate unless DB_SSL_INSECURE=true', () => {
  assert.strictEqual(S.sslOption({}, false), false);
  assert.deepStrictEqual(S.sslOption({}, true), { rejectUnauthorized: true });
  assert.strictEqual(S.sslOption({ DB_SSL_INSECURE: 'TRUE' }, true).rejectUnauthorized, false);
  assert.ok(S.sslOption({ DB_SSL_CA: '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----' }, true).ca.includes('BEGIN CERTIFICATE'));
  // the three pools take the same option
  const p = S.makePool({ DATABASE_URL: 'postgres://u:p@db.example.render.com/x' });
  assert.strictEqual(p.options.ssl.rejectUnauthorized, true); p.end();
  const q = S.makePool({ DB_SSL: 'true', DB_HOST: 'h' });
  assert.strictEqual(q.options.ssl.rejectUnauthorized, true); q.end();
});
