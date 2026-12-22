# M19.10 (EMR plan): the real app on a real PostgreSQL with a real Marketplace clone: sync, install the diabetes pathway, run it on synthetic patients.
# Run from the repo root:  TEST_DATABASE_URL=<empty database> MARKETPLACE_DIR=<Marketplace clone> python3 test/browser/market-dm2.check.py
# PROTOTYPE. Synthetic data only. Not for clinical use.
import os, socket, subprocess, sys, tempfile, time, urllib.request
from playwright.sync_api import sync_playwright
db = os.environ.get('TEST_DATABASE_URL') or os.environ.get('DATABASE_URL'); market = os.environ.get('MARKETPLACE_DIR')
if not db or not market: print('skipped: set DATABASE_URL and MARKETPLACE_DIR'); sys.exit(0)
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
PW = 'a very long password'; ok = fail = 0
def check(name, cond):
    global ok, fail
    if cond: ok += 1
    else: fail += 1; print('FAIL', name)
def wait(pg, js):
    for _ in range(300):
        if pg.evaluate(js): return
        pg.wait_for_timeout(100)
    raise AssertionError('timed out waiting for ' + js)
s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close(); base = f'http://127.0.0.1:{port}'
data = tempfile.mkdtemp(prefix='case-m19-')
srv = subprocess.Popen(['node', 'server.js'], cwd=root, stdout=open(data + '/server.log', 'w'), stderr=subprocess.STDOUT,
    env=dict(os.environ, DATABASE_URL=db, PORT=str(port), HOST='127.0.0.1', ADMIN_EMAIL='admin@example.org', ADMIN_PASSWORD=PW, IMPORT_PASSWORD=PW, MARKET_DATA_DIR=data, MARKETPLACE_DIR=market))
try:
    for _ in range(200):
        try: urllib.request.urlopen(base + '/market-ui.js'); break
        except Exception: time.sleep(0.1)
    with sync_playwright() as p:
        b = p.chromium.launch()
        for n, w in enumerate((1280, 390)):
            tag = f'[{w}px] '; ctx = b.new_context(viewport={'width': w, 'height': 900})
            assert ctx.request.post(base + '/api/auth/login', data={'email': 'admin@example.org', 'password': PW}).ok
            pg = ctx.new_page(); errors = []; pg.on('pageerror', lambda e: errors.append(str(e)))
            pg.goto(base + '/')
            if n == 0:
                h = {'x-import-password': PW, 'origin': base}
                assert ctx.request.post(base + '/api/init-schema', headers=h, data={}).ok
                bundle = ctx.request.post(base + '/api/synthetic/generate', headers=h, data={'profile': 'dm2-htn', 'count': 5, 'seed': 'm19'}).json()['bundle']
                r = ctx.request.post(base + '/api/import-fhir', headers=h, data={'attested': True, 'batchId': 'm19dm', 'bundle': bundle}, timeout=120000)
                check('synthetic diabetes patients imported', r.ok)
            pg.click('#tabBar [data-tab="import"]'); pg.click('#mkCard summary'); wait(pg, "document.getElementById('mkMsg').textContent.length>0")
            pg.click('#mkSync'); wait(pg, "document.getElementById('mkMsg').textContent.startsWith('Synced')")
            card = pg.locator('#mkList .card', has=pg.locator('h4', has_text='Pathway:')).filter(has_text='Type 2 diabetes').first
            check(tag + 'diabetes pathway offered', card.count() == 1)
            if card.get_by_role('button', name='Remove').count():   # the diabetes pathway comes built in: remove it so Install is really exercised
                card.get_by_role('button', name='Remove').click(); card.get_by_role('button', name='Yes, remove').click(); wait(pg, "document.getElementById('mkMsg').textContent.startsWith('Removed.')")
                pg.click('#mkSync'); wait(pg, "document.getElementById('mkMsg').textContent.startsWith('Synced')")
            check(tag + 'not installed before Install', 'not installed' in card.inner_text())
            card.get_by_role('button', name='Install').click(); wait(pg, "document.getElementById('mkMsg').textContent==='Installed.'")
            check(tag + 'diabetes pathway installed and on', 'installed, on' in card.inner_text())
            print(tag + 'card:', card.inner_text().replace('\n', ' | '))
            found = ctx.request.get(base + '/api/explorer/patients?batchId=m19dm&limit=10').json()['patients']
            keys = [x['caseKey'] for x in found][:3]
            check(tag + 'patients can be chosen', len(keys) == 3)
            pg.evaluate('k => setBasket(k)', keys)
            pg.click('#tabBar [data-tab="workspace"]')
            wait(pg, "[...document.querySelectorAll('#tpSelect option')].some(o=>/diabetes/i.test(o.textContent))")
            value = pg.locator('#tpSelect option', has_text='Type 2 diabetes').first.get_attribute('value')
            pg.select_option('#tpSelect', value); wait(pg, "!document.getElementById('tpRun').disabled")
            with pg.expect_response(lambda r: r.url.endswith('/api/templates/run'), timeout=60000) as resp: pg.click('#tpRun')
            body = resp.value.json()
            check(tag + 'template run answered', resp.value.status == 200 and body.get('success'))
            tables = [x for x in (body.get('result') or {}).get('sections', []) if x.get('kind') == 'table']
            check(tag + 'result has tables with rows', any(x.get('rows') for x in tables))
            pg.wait_for_timeout(1000)
            print(tag + 'template', value, '| mode', body.get('result', {}).get('mode'), '| sections', [(x.get('id'), len(x.get('rows') or [])) for x in body.get('result', {}).get('sections', [])])
            pg.screenshot(path=os.path.join(data, f'case-{w}.png'))
            check(tag + 'result on screen mentions HbA1c', 'HbA1c' in pg.inner_text('body'))
            check(tag + 'no sideways scroll', pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
            check(tag + 'no page error', not errors)
            ctx.close()
        b.close()
finally:
    srv.terminate()
    if fail: print(open(data + '/server.log').read()[-1500:])
print(f'market-dm2 checks: {ok} ok, {fail} failed'); sys.exit(1 if fail else 0)
