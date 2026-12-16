// Scaffold checks for row A2. Plain node:test, no network, no database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('package.json: name, engines, test script and the four cohort-app dependencies only', () => {
  const p = JSON.parse(read('package.json'));
  assert.strictEqual(p.name, 'viberounds-case-analytics');
  assert.ok(p.engines.node.includes('22'));
  assert.ok(p.scripts.test && p.scripts.smoke && p.scripts.start);
  assert.deepStrictEqual(Object.keys(p.dependencies).sort(), ['dotenv', 'express', 'pg', 'pg-copy-streams']);
});

test('.env.example defines every variable named in plan section 10', () => {
  const env = read('.env.example');
  const need = ['DATABASE_URL', 'DATABASE_READONLY_URL', 'REQUIRE_READONLY', 'IMPORT_PASSWORD', 'ADMIN_EMAIL',
    'ADMIN_PASSWORD', 'AUDIT_LEVEL',
    'SESSION_HOURS', 'AUTH_DISABLED', 'CASE_MAX_BASKET'];
  for (const k of need) assert.ok(new RegExp('^' + k + '=', 'm').test(env), 'missing ' + k);
});

test('.env.example is safe by default: auth on, read-only required, basket 20, no server AI switch', () => {
  const env = read('.env.example');
  assert.doesNotMatch(env, /LLM_CASE_DATA_ENABLED=/);   // S34.25: the model call runs in the browser, no server switch
  assert.match(env, /^AUTH_DISABLED=false$/m);
  assert.match(env, /^REQUIRE_READONLY=true$/m);
  assert.match(env, /^CASE_MAX_BASKET=20$/m);
  assert.doesNotMatch(env, /OPENROUTER/);   // A6: the server holds no AI key
});

test('.gitignore keeps secrets and dependencies out of git', () => {
  const g = read('.gitignore').split('\n');
  assert.ok(g.includes('.env') && g.includes('node_modules/'));
});

test('README carries the prototype banner and the data-use rule', () => {
  const r = read('README.md');
  assert.match(r, /Prototype\./);
  assert.match(r, /de-identified, ethically approved and legally permitted/);
  assert.match(r, /CASE_APP_PLAN_AND_TRACKER\.md/);
});

test('existing LICENSE is kept (MIT) and CI runs npm ci then npm test', () => {
  assert.match(read('LICENSE'), /MIT License/);
  const ci = read('.github/workflows/ci.yml');
  assert.ok(ci.includes('npm ci') && ci.includes('npm test'));
});
