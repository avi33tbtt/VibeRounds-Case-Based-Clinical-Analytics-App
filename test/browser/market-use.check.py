# Browser check for S3.10c2c (headless Chromium, real server): an installed pathway shows in the Case workspace template list only while it is on.
# Run: python3 test/browser/market-use.check.py   (from the repo root)
import json, subprocess, sys, os
from playwright.sync_api import sync_playwright
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
NAME = 'Installed new pathway'
ok = fail = 0
def check(name, cond):
    global ok, fail
    if cond: ok += 1
    else: fail += 1; print('FAIL', name)
def wait(pg, js):
    for _ in range(200):
        if pg.evaluate(js): return
        pg.wait_for_timeout(50)
    raise AssertionError('timed out waiting for ' + js)
def no_scroll(pg): return pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
with sync_playwright() as p:
    for (w, h) in ((1200, 900), (375, 800)):
        tag = f'[{w}px] '
        srv = subprocess.Popen(['node', 'test/browser/market-use-server.js'], cwd=root, stdout=subprocess.PIPE, text=True)
        info = json.loads(srv.stdout.readline()); base = f"http://127.0.0.1:{info['port']}"
        b = p.chromium.launch(); ctx = b.new_context(viewport={'width': w, 'height': h})
        assert ctx.request.post(base + '/api/auth/login', data={'email': 'admin@example.org', 'password': 'a very long password'}).ok
        pg = ctx.new_page(); errors, outside = [], []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('request', lambda q: outside.append(q.url) if not q.url.startswith(base) and not q.url.startswith('data:') else None)
        pg.goto(base + '/')
        def options():
            pg.click('#tabBar [data-tab="workspace"]'); pg.wait_for_timeout(400)
            pg.evaluate("document.getElementById('tab-workspace').classList.remove('ws-empty')")   # the template card shows only with a case in the basket; this server has no patients to add
            return pg.locator('#tpSelect option').all_inner_texts()
        def listed(): return any(NAME in t for t in options())
        def market(): pg.click('#tabBar [data-tab="import"]')
        check(tag + 'before install: not in the template list, built-in pathways there', not listed() and len(options()) > 0)
        market(); pg.click('#mkCard summary'); wait(pg, "document.getElementById('mkMsg').textContent.length>0")
        pg.click('#mkSync'); pg.wait_for_selector('#mkList .card')
        check(tag + 'synced but not installed: still not listed', not listed())
        market(); pg.get_by_role('button', name='Install').first.click(); wait(pg, "document.getElementById('mkMsg').textContent==='Installed.'")
        check(tag + 'installed and on: listed in the workspace', listed())
        sel = pg.locator('#tpSelect option', has_text=NAME).get_attribute('value'); pg.evaluate("v => { document.getElementById('tpSelect').value = v; }", sel)
        market(); pg.get_by_role('button', name='Off').click(); wait(pg, "document.getElementById('mkMsg').textContent==='Switched off.'")
        check(tag + 'off: not listed, another template is selected', not listed() and pg.input_value('#tpSelect') != sel and pg.input_value('#tpSelect') != '')
        market(); pg.get_by_role('button', name='On').click(); wait(pg, "document.getElementById('mkMsg').textContent==='Switched on.'")
        check(tag + 'on again: listed', listed())
        check(tag + 'no sideways scroll (workspace)', no_scroll(pg))
        # an altered pinned copy is left out and said in words
        d = os.path.join(info['data'], 'copies', 'pathway'); f = os.path.join(d, os.listdir(d)[0]); open(f, 'a').write(' ')
        check(tag + 'altered copy: not listed', not listed())
        check(tag + 'altered copy said in words', 'could not be loaded' in pg.inner_text('#tpMsg'))
        t = open(f).read(); open(f, 'w').write(t.rstrip(' '))
        check(tag + 'copy restored: listed again', listed())
        market(); pg.get_by_role('button', name='Remove').click(); pg.get_by_role('button', name='Yes, remove').click(); wait(pg, "document.getElementById('mkMsg').textContent.startsWith('Removed.')")
        check(tag + 'removed: not listed', not listed())
        check(tag + 'no sideways scroll (import)', (market(), no_scroll(pg))[1])
        check(tag + 'no page error', not errors); check(tag + 'no outside request', not outside)
        b.close(); srv.terminate()
print(f'{ok}/{ok + fail} passed'); sys.exit(1 if fail else 0)
