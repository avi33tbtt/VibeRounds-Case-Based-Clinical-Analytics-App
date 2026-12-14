# S7.09b4 browser check (headless Chromium, real server): the "Measures this file can feed" block of the case-file check card.
# Run from the repo root: python3 test/browser/case-file-spec.check.py        PROTOTYPE. Synthetic data only.
import json, subprocess, sys, os
from playwright.sync_api import sync_playwright
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
fx = lambda n: os.path.join(root, 'test', 'fixtures', 'emr-bundles', n + '.json')
ok = fail = 0
def until(pg, js, secs=15):   # polls: the page's Content-Security-Policy blocks wait_for_function
    for _ in range(secs * 10):
        if pg.evaluate(js): return
        pg.wait_for_timeout(100)
    raise TimeoutError(js)
def check(name, cond):
    global ok, fail
    if cond: ok += 1
    else: fail += 1; print('FAIL', name)
def start(mode):
    srv = subprocess.Popen(['node', 'test/browser/case-file-spec-server.js', mode], cwd=root, stdout=subprocess.PIPE, text=True)
    return srv, f"http://127.0.0.1:{json.loads(srv.stdout.readline())['port']}"
with sync_playwright() as p:
    for mode in ('demo', 'nodemo'):
        srv, base = start(mode)
        try:
            for (w, h) in ((1200, 900), (375, 800)):
                tag = f'[{mode} {w}px] '
                b = p.chromium.launch(); ctx = b.new_context(viewport={'width': w, 'height': h})
                assert ctx.request.post(base + '/api/auth/login', data={'email': 'admin@example.org', 'password': 'a very long password'}).ok
                pg = ctx.new_page(); errors, outside = [], []
                pg.on('pageerror', lambda e: errors.append(str(e)))
                pg.on('request', lambda q: outside.append(q.url) if not q.url.startswith((base, 'data:')) else None)
                pg.goto(base + '/'); pg.click('#tabBar [data-tab="import"]'); pg.click("#cfCard summary")
                def run(name):
                    pg.set_input_files('#cfFile', fx(name)); pg.click('#cfCheck')
                    until(pg, "document.getElementById('cfMsg').textContent.startsWith('Checked')")
                    return pg.inner_text('#cfSpecs')
                t = run('pt-dm2htn-c')
                if mode == 'demo':
                    check(tag + 'DM2 case: spec ready, draft, measure and inputs named', 'all the data is there' in t and '(draft)' in t and 'Days since the last HbA1c' in t and 'Found in the file' in t and 'Not in the file' not in t)
                    t = run('pt-fever-d')
                    check(tag + 'fever case: measure not in the file, said in words', 'the measure is not in the file' in t and 'Not in the file' in pg.inner_text('#cfSpecs'))
                else:
                    check(tag + 'no demo: nothing used, hidden-draft note shown', 'the measure is not in the file' in t and 'Draft content is hidden' in t)
                check(tag + 'block is plain text, one card per spec', pg.locator('#cfSpecs .card').count() == 1 and pg.locator('#cfSpecs script, #cfSpecs a, #cfSpecs button').count() == 0)
                pg.set_input_files('#cfFile', fx('pt-dm2htn-c' if mode == 'demo' else 'pt-fever-d'))   # a file other than the last, so the browser fires change
                check(tag + 'choosing another file clears the block', pg.inner_text('#cfSpecs') == '')
                check(tag + 'no sideways scroll', pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
                check(tag + 'no page error ' + str(errors), not errors); check(tag + 'no outside request ' + str(outside), not outside)
                b.close()
        finally: srv.terminate()
print(f'{ok}/{ok + fail} passed'); sys.exit(1 if fail else 0)
