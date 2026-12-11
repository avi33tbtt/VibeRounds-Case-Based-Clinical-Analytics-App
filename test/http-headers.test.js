// S8.15g4b (finding 16): security headers and Host check. No database.
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const H = require('../http-headers');
const S = require('../server');

const quiet = { log() {}, warn() {}, error() {} };
async function serve(env) {
  const boom = { query() { throw new Error('no database here'); }, connect() { throw new Error('no database here'); } };
  const app = S.createApp({ pool: boom, env: { AUTH_DISABLED: 'true', ...env }, logger: quiet, auditStore: { async init() {}, async append() {} } });
  const srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  // fetch cannot set Host, so use http.request
  const get = (path, headers = {}) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: srv.address().port, path, headers }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); }).on('error', reject);
  });
  return { get, close: () => new Promise(r => srv.close(r)) };
}

test('allowedHostList: loopback by default, named hosts added, no check on Render without a name', () => {
  assert.deepStrictEqual(H.allowedHostList({}), ['localhost', '127.0.0.1', '[::1]']);
  assert.deepStrictEqual(H.allowedHostList({ CASE_ALLOWED_HOSTS: 'Case.Example.org, b.org' }), ['case.example.org', 'b.org', 'localhost', '127.0.0.1', '[::1]']);
  assert.ok(H.allowedHostList({ RENDER_EXTERNAL_HOSTNAME: 'x.onrender.com' }).includes('x.onrender.com'));
  assert.strictEqual(H.allowedHostList({ RENDER: 'true' }), null);
});

test('headers on every answer; no X-Powered-By; no HSTS over plain HTTP, HSTS when forwarded as HTTPS', async () => {
  const s = await serve({});
  try {
    const r = await s.get('/login');
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers['x-powered-by'], undefined);
    assert.strictEqual(r.headers['content-security-policy'], H.CSP);
    assert.match(H.CSP, /frame-ancestors 'none'/);
    assert.strictEqual(r.headers['x-frame-options'], 'DENY');
    assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(r.headers['referrer-policy'], 'no-referrer');
    assert.strictEqual(r.headers['strict-transport-security'], undefined);
    const t = await s.get('/login', { 'X-Forwarded-Proto': 'https' });
    assert.match(t.headers['strict-transport-security'], /max-age=/);
    const api = await s.get('/api/db-info');   // an API answer carries them too
    assert.strictEqual(api.headers['content-security-policy'], H.CSP);
  } finally { await s.close(); }
});

test('Host check: a foreign Host is refused with 421 on pages and API; loopback and named hosts pass', async () => {
  const s = await serve({ CASE_ALLOWED_HOSTS: 'case.example.org' });
  try {
    for (const h of ['evil.example', 'evil.example:3056', '127.0.0.1.evil.example', 'localhost@evil.example']) {
      const r = await s.get('/login', { Host: h });
      assert.strictEqual(r.status, 421, h);
      assert.strictEqual(JSON.parse(r.body).code, 'BAD_HOST');
      assert.strictEqual(r.headers['content-security-policy'], H.CSP, 'a refusal carries the headers too');
    }
    assert.strictEqual((await s.get('/login', { Host: 'case.example.org:443' })).status, 200);
    assert.strictEqual((await s.get('/login', { Host: 'localhost:3056' })).status, 200);
    assert.strictEqual((await s.get('/login')).status, 200);
  } finally { await s.close(); }
});
