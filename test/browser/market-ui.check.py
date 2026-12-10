# Browser check for S3.10c1 (headless Chromium, real server). Run: python3 test/browser/market-ui.check.py   (from the repo root)
import json, subprocess, sys, os, time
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
def no_scroll(pg): return pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
with sync_playwright() as p:
    for (w, h) in ((1200, 900), (375, 800)):
        tag = f'[{w}px] '; start()
        b, ctx, pg, errors, outside = run(p, w, h, 'admin@example.org')
        pg.click('#mkCard summary'); pg.wait_for_function("document.getElementById('mkMsg').textContent.length>0")
        check(tag + 'not synced said in words', 'sync' in pg.inner_text('#mkMsg').lower() and pg.locator('#mkList .card').count() == 0 and not os.path.exists(os.path.join(info['data'], 'installed.json')))
        pg.click('#mkSync'); pg.wait_for_selector('#mkList .card')
        check(tag + 'sync lists two items, both draft or starter, none installed', pg.locator('#mkList .card').count() == 2 and 'not installed' in pg.inner_text('#mkList') and 'installed, on' not in pg.inner_text('#mkList'))
        check(tag + 'draft label shown', '(draft)' in pg.inner_text('#mkList'))
        check(tag + 'nothing installed by syncing', not os.path.exists(os.path.join(info['data'], 'installed.json')))
        # keyboard: focus the profile's Install button and press Enter
        pg.locator('#mkList .card', has_text='DM2 profile').get_by_role('button', name='Install').focus(); pg.keyboard.press('Enter')
        pg.wait_for_function("document.getElementById('mkMsg').textContent==='Installed.'")
        txt = pg.inner_text('#mkList'); check(tag + 'installed by keyboard, who named', 'installed, on' in txt and 'admin@example.org' in txt)
        card = pg.locator('#mkList .card', has_text='DM2 profile')
        card.get_by_role('button', name='Off').click(); pg.wait_for_function("document.getElementById('mkMsg').textContent==='Switched off.'")
        check(tag + 'off', 'installed, off' in pg.inner_text('#mkList'))
        pg.locator('#mkList .card', has_text='DM2 profile').get_by_role('button', name='On').click(); pg.wait_for_function("document.getElementById('mkMsg').textContent==='Switched on.'")
        check(tag + 'on', 'installed, on' in pg.inner_text('#mkList'))
        pg.locator('#mkList .card', has_text='DM2 profile').get_by_role('button', name='Remove').click()
        check(tag + 'remove asks first', pg.get_by_role('button', name='Yes, remove').count() == 1 and 'installed, on' in pg.inner_text('#mkList'))
        pg.get_by_role('button', name='Cancel').click(); check(tag + 'cancel keeps it', 'installed, on' in pg.inner_text('#mkList') and pg.get_by_role('button', name='Yes, remove').count() == 0)
        check(tag + 'no sideways scroll', no_scroll(pg))
        # tampered synced copy: refused in words, the installed item is still listed and unchanged
        snap = os.path.join(info['data'], 'cache', 'marketplace'); d = os.path.join(snap, os.listdir(snap)[0], 'fhir/case/pathways/dm2-comprehensive.json')
        before = open(os.path.join(info['data'], 'installed.json')).read(); open(d, 'a').write(' ')
        pg.click('#mkRefresh'); pg.wait_for_function("document.getElementById('mkMsg').textContent.includes('checksum')")
        check(tag + 'tampered file refused in words', 'Nothing was changed' in pg.inner_text('#mkMsg') and 'DM2 profile' in pg.inner_text('#mkList') and 'Install' not in [x for x in pg.locator('#mkList button').all_inner_texts()])
        check(tag + 'installed list unchanged', open(os.path.join(info['data'], 'installed.json')).read() == before)
        check(tag + 'no sideways scroll (refused)', no_scroll(pg))
        d2 = open(d).read(); open(d, 'w').write(d2.rstrip(' '))   # undo the tamper
        pg.click('#mkRefresh'); pg.wait_for_function("document.getElementById('mkMsg').textContent.startsWith('Read from')")
        pg.locator('#mkList .card', has_text='DM2 profile').get_by_role('button', name='Remove').click(); pg.get_by_role('button', name='Yes, remove').click()
        pg.wait_for_function("document.getElementById('mkMsg').textContent==='Removed.'"); check(tag + 'removed', 'installed, on' not in pg.inner_text('#mkList'))
        check(tag + 'no page error', not errors); check(tag + 'no outside request', not outside)
        b.close()
        # a reviewer is refused in words
        b, ctx, pg, errors, outside = run(p, w, h, 'rev@example.org')
        pg.click('#mkCard summary'); pg.wait_for_function("document.getElementById('mkMsg').textContent.length>0")
        check(tag + 'non-admin told in words', 'administrator' in pg.inner_text('#mkMsg').lower() and pg.locator('#mkList .card').count() == 0 and not errors)
        b.close()
srv.terminate(); print(f'{ok}/{ok + fail} passed'); sys.exit(1 if fail else 0)
