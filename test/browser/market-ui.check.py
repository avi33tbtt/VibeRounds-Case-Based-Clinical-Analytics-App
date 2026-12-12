# Browser check for S3.10c1 (headless Chromium, real server). Run: python3 test/browser/market-ui.check.py   (from the repo root)
import json, subprocess, sys, os, time, hashlib, shutil, socket, tempfile
from playwright.sync_api import sync_playwright
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
srv = None; info = {}; base = ''
def start():
    global srv, info, base
    if srv: srv.terminate()
    srv = subprocess.Popen(['node', 'test/browser/market-ui-server.js'], cwd=root, stdout=subprocess.PIPE, text=True)
    info = json.loads(srv.stdout.readline()); base = f"http://127.0.0.1:{info['port']}"
ok = fail = 0
def check(name, cond):
    global ok, fail
    if cond: ok += 1
    else: fail += 1; print('FAIL', name)
def run(p, w, h, email):
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': w, 'height': h})
    r = ctx.request.post(base + '/api/auth/login', data={'email': email, 'password': 'a very long password'}); assert r.ok
    pg = ctx.new_page(); errors, outside, bad = [], [], []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('request', lambda q: outside.append(q.url) if not q.url.startswith(base) and not q.url.startswith('data:') else None)
    pg.goto(base + '/'); pg.click('#tabBar [data-tab="import"]')
    return b, ctx, pg, errors, outside
def wait(pg, js):
    for _ in range(200):
        if pg.evaluate(js): return
        pg.wait_for_timeout(50)
    raise AssertionError('timed out waiting for ' + js)
def no_scroll(pg): return pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
with sync_playwright() as p:
    for (w, h) in ((1200, 900), (375, 800)):
        tag = f'[{w}px] '; start()
        b, ctx, pg, errors, outside = run(p, w, h, 'admin@example.org')
        pg.click('#mkCard summary'); wait(pg, "document.getElementById('mkMsg').textContent.length>0")
        check(tag + 'not synced said in words', 'sync' in pg.inner_text('#mkMsg').lower() and pg.locator('#mkList .card').count() == 0 and not os.path.exists(os.path.join(info['data'], 'installed.json')))
        pg.click('#mkSync'); pg.wait_for_selector('#mkList .card')
        check(tag + 'sync lists two items, both draft or starter, none installed', pg.locator('#mkList .card').count() == 2 and 'not installed' in pg.inner_text('#mkList') and 'installed, on' not in pg.inner_text('#mkList'))
        check(tag + 'draft label shown', '(draft)' in pg.inner_text('#mkList'))
        check(tag + 'nothing installed by syncing', not os.path.exists(os.path.join(info['data'], 'installed.json')))
        # keyboard: focus the profile's Install button and press Enter
        pg.locator('#mkList .card', has_text='DM2 profile').get_by_role('button', name='Install').focus(); pg.keyboard.press('Enter')
        wait(pg, "document.getElementById('mkMsg').textContent==='Installed.'")
        txt = pg.inner_text('#mkList'); check(tag + 'installed by keyboard, who named', 'installed, on' in txt and 'admin@example.org' in txt)
        card = pg.locator('#mkList .card', has_text='DM2 profile')
        card.get_by_role('button', name='Off').click(); wait(pg, "document.getElementById('mkMsg').textContent==='Switched off.'")
        check(tag + 'off', 'installed, off' in pg.inner_text('#mkList'))
        pg.locator('#mkList .card', has_text='DM2 profile').get_by_role('button', name='On').click(); wait(pg, "document.getElementById('mkMsg').textContent==='Switched on.'")
        check(tag + 'on', 'installed, on' in pg.inner_text('#mkList'))
        pg.locator('#mkList .card', has_text='DM2 profile').get_by_role('button', name='Remove').click()
        check(tag + 'remove asks first', pg.get_by_role('button', name='Yes, remove').count() == 1 and 'installed, on' in pg.inner_text('#mkList'))
        pg.get_by_role('button', name='Cancel').click(); check(tag + 'cancel keeps it', 'installed, on' in pg.inner_text('#mkList') and pg.get_by_role('button', name='Yes, remove').count() == 0)
        check(tag + 'no sideways scroll', no_scroll(pg))
        # tampered synced copy: refused in words, the installed item is still listed and unchanged
        snap = os.path.join(info['data'], 'cache', 'marketplace'); d = os.path.join(snap, os.listdir(snap)[0], 'fhir/case/pathways/dm2-comprehensive.json')
        before = open(os.path.join(info['data'], 'installed.json')).read(); open(d, 'a').write(' ')
        pg.click('#mkRefresh'); wait(pg, "document.getElementById('mkMsg').textContent.includes('checksum')")
        check(tag + 'tampered file refused in words', 'Nothing was changed' in pg.inner_text('#mkMsg') and 'DM2 profile' in pg.inner_text('#mkList') and 'Install' not in [x for x in pg.locator('#mkList button').all_inner_texts()])
        check(tag + 'installed list unchanged', open(os.path.join(info['data'], 'installed.json')).read() == before)
        check(tag + 'no sideways scroll (refused)', no_scroll(pg))
        d2 = open(d).read(); open(d, 'w').write(d2.rstrip(' '))   # undo the tamper
        pg.click('#mkRefresh'); wait(pg, "document.getElementById('mkMsg').textContent.startsWith('Read from')")
        pg.locator('#mkList .card', has_text='DM2 profile').get_by_role('button', name='Remove').click(); pg.get_by_role('button', name='Yes, remove').click()
        wait(pg, "document.getElementById('mkMsg').textContent.startsWith('Removed.')"); check(tag + 'removed', 'installed, on' not in pg.inner_text('#mkList'))
        check(tag + 'no page error', not errors); check(tag + 'no outside request', not outside)
        b.close()
        # a reviewer is refused in words
        b, ctx, pg, errors, outside = run(p, w, h, 'rev@example.org')
        pg.click('#mkCard summary'); wait(pg, "document.getElementById('mkMsg').textContent.length>0")
        check(tag + 'non-admin told in words', 'administrator' in pg.inner_text('#mkMsg').lower() and pg.locator('#mkList .card').count() == 0 and not errors)
        b.close()
srv.terminate()

# S13.06c4: built-in diseases on the real server.js, across restarts. Needs a throwaway PostgreSQL in DATABASE_URL.
def restart_checks(p):
    tmp = tempfile.mkdtemp(prefix='mk-real-'); data = os.path.join(tmp, 'data'); src = os.path.join(tmp, 'src'); files = []
    for (folder, role, built) in (('pathways', 'template', 'templates'), ('profiles', 'profile', 'profiles')):
        rel = f'fhir/case/{folder}/ckd.json'; raw = open(os.path.join(root, built, 'ckd.json'), 'rb').read()
        os.makedirs(os.path.dirname(os.path.join(src, rel)), exist_ok=True); open(os.path.join(src, rel), 'wb').write(raw)
        files.append({'path': rel, 'role': role, 'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)})
    json.dump({'format': 'ccis-market/1', 'entries': []}, open(os.path.join(src, 'index.json'), 'w'))
    json.dump({'format': 'vibe-market-fhir/1', 'files': files}, open(os.path.join(src, 'fhir', 'manifest.json'), 'w'))
    with socket.socket() as s: s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]
    url = f'http://127.0.0.1:{port}'
    env = dict(os.environ, PORT=str(port), MARKET_DATA_DIR=data, MARKETPLACE_DIR=src, ADMIN_EMAIL='admin@example.org', ADMIN_PASSWORD='a very long password', IMPORT_PASSWORD='imp')
    def boot():
        proc = subprocess.Popen(['node', 'server.js'], cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(100):
            try: socket.create_connection(('127.0.0.1', port), 0.2).close(); return proc
            except OSError: time.sleep(0.1)
        proc.kill(); raise AssertionError('server.js did not start')
    for (w, h) in ((1200, 900), (375, 800)):
        tag = f'[real {w}px] '; shutil.rmtree(data, ignore_errors=True); proc = boot()
        try:
            b = p.chromium.launch(); ctx = b.new_context(viewport={'width': w, 'height': h})
            pg = ctx.new_page(); errors = []; pg.on('pageerror', lambda e: errors.append(str(e)))
            def open_card():
                assert ctx.request.post(url + '/api/auth/login', data={'email': 'admin@example.org', 'password': 'a very long password'}).ok
                pg.goto(url + '/'); pg.click('#tabBar [data-tab="import"]'); pg.click('#mkCard summary'); wait(pg, "document.querySelectorAll('#mkList .card').length>0")
            def ckd():
                get = lambda path: ctx.request.get(url + path).json()
                return ('ckd' in [t['key'] for t in get('/api/templates')['templates']], 'ckd' in get('/api/synthetic/profiles')['profiles'],
                        'ckd-staging' in [a['id'] for a in get('/api/case-analytics/catalog')['analytics']])
            def restart():
                nonlocal proc
                proc.terminate(); proc.wait(); proc = boot(); open_card()
            open_card(); text = pg.inner_text('#mkList')
            check(tag + 'first start: eight built-in items, said in words', pg.locator('#mkList .card').count() == 8 and text.count('built in, installed on the first start') == 8)
            check(tag + 'before a sync: says to press Sync', 'Press Sync' in text)
            check(tag + 'CKD there', ckd() == (True, True, True))
            for label in ('Pathway: CKD review', 'Profile: Chronic kidney disease'):
                card = lambda: pg.locator('#mkList .card', has_text=label)
                card().get_by_role('button', name='Remove').click(); card().get_by_role('button', name='Yes, remove').click()
                wait(pg, "document.getElementById('mkMsg').textContent.startsWith('Removed.') && ![...document.querySelectorAll('#mkList h4')].some(n => n.textContent.startsWith(%s))" % json.dumps(label))
            check(tag + 'removed: said it can be installed again', 'installed again' in pg.inner_text('#mkMsg'))
            check(tag + 'removed: CKD gone', ckd() == (False, False, False))
            restart(); check(tag + 'after restart: still gone', ckd() == (False, False, False) and pg.locator('#mkList .card').count() == 6)
            pg.click('#mkSync'); wait(pg, "document.getElementById('mkMsg').textContent.startsWith('Synced')")
            for label in ('Pathway: CKD review', 'Profile: Chronic kidney disease'):
                pg.locator('#mkList .card', has_text=label).get_by_role('button', name='Install').click()
                wait(pg, "[...document.querySelectorAll('#mkList .card')].some(c => c.textContent.startsWith(%s) && c.textContent.includes('installed, on'))" % json.dumps(label))
            check(tag + 'installed again: CKD back', ckd() == (True, True, True))
            restart(); check(tag + 'after another restart: still back', ckd() == (True, True, True))
            check(tag + 'no sideways scroll', no_scroll(pg)); check(tag + 'no page error', not errors)
            b.close()
        finally: proc.terminate(); proc.wait()

if os.environ.get('DATABASE_URL'):
    with sync_playwright() as p: restart_checks(p)
else: print('restart checks not run: set DATABASE_URL to a throwaway PostgreSQL')
print(f'{ok}/{ok + fail} passed'); sys.exit(1 if fail else 0)
