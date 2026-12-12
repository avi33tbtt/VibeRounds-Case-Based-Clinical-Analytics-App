# Browser check for S13.08f: heart failure in the Case app. PROTOTYPE. Synthetic data only.
# Real server.js, a REAL PostgreSQL database, headless Chromium, the real Marketplace clone as the source.
# 1 clean app (the four built-in diseases only): no heart failure profile, pathway, generator or analytic;
# 2 sync and install the heart failure profile and pathway from the Marketplace card, restart: generator offers hf,
#   generated patients are imported and fill its analytic (V2, V4, V1; charts); a pathway naming it is listed;
# 3 remove both and restart: gone again (the imported rows stay, the disease does not).
# Needs: DATABASE_URL (a throwaway database; its fhir_* tables are dropped first) and MARKETPLACE_DIR (a Marketplace clone with hf).
# Run (from the repo root): DATABASE_URL=postgres://user:password@127.0.0.1:5432/db MARKETPLACE_DIR=/path/to/Vibe-Rounds---Marketplace python3 test/browser/hf-case.check.py
import json, os, shutil, socket, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
DB, MARKET = os.environ.get('DATABASE_URL'), os.environ.get('MARKETPLACE_DIR')
if not DB or not MARKET: print('skipped: DATABASE_URL and MARKETPLACE_DIR are both needed'); sys.exit(0)
EMAIL, PW = 'admin@example.org', 'a very long password'
ok = fail = 0
def check(name, cond):
    global ok, fail
    if cond: ok += 1
    else: fail += 1; print('FAIL', name)
def until(pg, js, secs=15):   # polls: the page's Content-Security-Policy blocks wait_for_function
    end = time.time() + secs
    while time.time() < end:
        if pg.evaluate(js): return True
        time.sleep(0.25)
    return False
proc = None
def boot(port, data):
    global proc
    if proc: proc.terminate(); proc.wait()
    env = dict(os.environ, DATABASE_URL=DB, PORT=str(port), IMPORT_PASSWORD='x', MARKET_DATA_DIR=data, MARKETPLACE_DIR=MARKET, ADMIN_EMAIL=EMAIL, ADMIN_PASSWORD=PW)
    proc = subprocess.Popen(['node', 'server.js'], cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(200):
        try: socket.create_connection(('127.0.0.1', port), 0.2).close(); return
        except OSError: time.sleep(0.1)
    raise RuntimeError('server.js did not start')
subprocess.run(['psql', DB, '-q', '-c', "DO $$ DECLARE t text; BEGIN FOR t IN SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'fhir\\_%' LOOP EXECUTE 'DROP TABLE ' || quote_ident(t) || ' CASCADE'; END LOOP; END $$"], check=True)
data = tempfile.mkdtemp(prefix='hf-case-'); s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
base = f'http://127.0.0.1:{port}'
with sync_playwright() as p:
    b = p.chromium.launch()
    try:
        boot(port, data)
        ctx = b.new_context(viewport={'width': 1200, 'height': 900}); errors = []
        def login():
            r = ctx.request.post(base + '/api/auth/login', data={'email': EMAIL, 'password': PW}); assert r.ok, r.status
        def get(path): return ctx.request.get(base + path).json()
        def post(path, body, headers=None):
            r = ctx.request.post(base + path, data=body, headers=headers or {}); return r.status, r.json()
        def state():
            prof = get('/api/synthetic/profiles')['profiles']
            return ('hf' in prof, 'hf' in [t['key'] for t in get('/api/templates')['templates']], 'hf-review' in [a['id'] for a in get('/api/case-analytics/catalog')['analytics']])
        login(); pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.route('**/*', lambda r: r.continue_() if r.request.url.startswith(base) or r.request.url.startswith('data:') else r.abort())
        def card(restarted=False):
            if restarted: login()
            pg.goto(base + '/'); pg.click('#tabBar [data-tab="import"]'); pg.click('#mkCard summary')
            check('market card drawn', until(pg, "document.querySelectorAll('#mkList .card').length > 0"))
        def act(label, button, done):
            pg.evaluate("document.getElementById('mkMsg').textContent = ''")   # else the message of the click before can satisfy the wait (a race found in S13.11)
            pg.locator('#mkList .card', has_text=label).get_by_role('button', name=button).click()
            if button == 'Remove': pg.get_by_role('button', name='Yes, remove').click()
            check(f'{button} {label}', until(pg, "document.getElementById('mkMsg').textContent.startsWith(%s)" % json.dumps(done)))
        # 1. clean app
        check('clean: no heart failure profile, pathway or analytic ' + str(state()), state() == (False, False, False))
        st, d = post('/api/synthetic/generate', {'count': 20, 'seed': 'a', 'profile': 'hf'}); check('clean: generate hf refused in words', st == 400 and 'Unknown profile' in d.get('error', ''))
        card(); check('clean: card lists no heart failure', 'Heart failure' not in pg.inner_text('#mkList'))
        # 2. sync, install both items from the card, restart
        pg.click('#mkSync'); check('sync done', until(pg, "document.getElementById('mkMsg').textContent.startsWith('Synced')"))
        check('sync offers heart failure', 'Heart failure' in pg.inner_text('#mkList'))
        label_profile = 'Profile: Heart failure'; label_path = 'Pathway: Heart failure'
        check('card names both items', pg.locator('#mkList .card', has_text=label_profile).count() == 1 and pg.locator('#mkList .card', has_text=label_path).count() == 1)
        act(label_profile, 'Install', 'Installed'); act(label_path, 'Install', 'Installed')
        boot(port, data); login()
        check('installed, after restart: profile, pathway, analytic ' + str(state()), state() == (True, True, True))
        # generated patients fill its analytic
        st, g = post('/api/synthetic/generate', {'count': 60, 'seed': 'hf-1', 'profile': 'hf'}); check('generate hf', st == 200 and g.get('success'))
        n = len([e for e in g['bundle']['entry'] if e['resource']['resourceType'] == 'Patient'])
        st, r = post('/api/import-fhir', {'batchId': 'hfdata', 'bundle': g['bundle'], 'attested': True}, {'x-import-password': 'x'}); check('import ok ' + str(r)[:100], st == 200)
        ids = [e['resource']['id'] for e in g['bundle']['entry'] if e['resource']['resourceType'] == 'Patient'][:20]
        def run(mode):
            return post('/api/case-analytics/run', {'id': 'hf-review', 'cases': ['batch:hfdata/' + i for i in ids], 'mode': mode, 'context': {'mode': mode, 'asOf': '2026-12-31'}})
        for mode in ('v2', 'v4', 'v1'):
            st, r = run(mode); res = r.get('result') or {}; secs = res.get('sections') or []
            rows = sum(len(x.get('rows') or []) for x in secs)
            check(f'{mode}: ran ' + str(r)[:120], st == 200 and r.get('success') and secs)
            check(f'{mode}: has rows ({rows})', rows > 0)
            if mode == 'v4':
                check('v4: a line chart per lab (5) ' + str([x.get('id') for x in secs]), len([x for x in secs if x.get('id', '').startswith('detail-chart-')]) == 5)
        pg.goto(base + '/'); check('app page opens, no page error ' + str(errors), not errors)
        card(True); check('card shows both installed and on', pg.inner_text('#mkList').count('installed, on') >= 2)
        pg.screenshot(path='/tmp/hf-case.png', full_page=False)
        # 3. remove both, restart
        act(label_profile, 'Remove', 'Removed.'); act(label_path, 'Remove', 'Removed.')
        check('removed: gone at once ' + str(state()), state()[0] is False and state()[1] is False)
        boot(port, data); login()
        check('removed, after restart: gone ' + str(state()), state() == (False, False, False))
        st, d = post('/api/synthetic/generate', {'count': 5, 'seed': 'a', 'profile': 'hf'}); check('removed: generate hf refused', st == 400)
        st, r = run('v2'); check('removed: hf-review cannot run', st >= 400)
        check('built-ins untouched: ckd still there', 'ckd' in get('/api/synthetic/profiles')['profiles'])
        check('no page error ' + str(errors), not errors)
    finally:
        if proc: proc.terminate()
        b.close()
print(f'{ok}/{ok + fail} passed'); sys.exit(1 if fail else 0)
