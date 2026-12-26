# Browser check for HC3 ("Include subtypes"): real server.js, real PostgreSQL, headless Chromium, one made-up link. Needs an EMPTY
# throwaway database (it imports into it):   DATABASE_URL=postgres://user:pass@localhost:5432/hc3 python3 case-subtypes.check.py
# This app mounts no hierarchy upload route, so the link is loaded with the same loader, called directly.
import json, os, subprocess, sys, time, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
root = os.path.dirname(os.path.abspath(__file__))
PORT, PW = 4174, 'x'
BASE = f'http://127.0.0.1:{PORT}'
DM, SUB, SCT = '44054006', '900001', 'http://snomed.info/sct'
KEYS = ['batch:hc3/p-exact', 'batch:hc3/p-sub']
ok = fail = 0
def check(name, cond, info=''):
    global ok, fail
    if cond: ok += 1
    else: fail += 1; print('FAIL', name, info)
def call(path, body=None):
    req = urllib.request.Request(BASE + path, None if body is None else json.dumps(body).encode(), {'Content-Type': 'application/json', 'X-Import-Password': PW})
    try: return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e: return dict(json.load(e), success=False, status=e.code)
def resources():
    out = []
    for pid, code, name in (('p-exact', DM, 'Diabetes mellitus type 2'), ('p-sub', SUB, 'Made-up diabetes subtype')):
        out.append({'resourceType': 'Patient', 'id': pid, 'gender': 'female', 'birthDate': '1960-01-01'})
        out.append({'resourceType': 'Condition', 'id': 'c-' + pid, 'subject': {'reference': 'Patient/' + pid}, 'onsetDateTime': '2020-01-01',
                    'code': {'coding': [{'system': SCT, 'code': code, 'display': name}]}})
    return {'resourceType': 'Bundle', 'type': 'collection', 'entry': [{'resource': r} for r in out]}
LOAD = """const {Pool}=require('pg'),pool=new Pool({connectionString:process.env.DATABASE_URL}),r={},f=p=>{};
require('./knowledge').snomedQuery({get:f,delete:f,use:f,post:(p,h)=>{r[p]=h}},pool);
let a;const res={set(){},status(){return res},json(x){a=x}};
r['/api/snomed/hierarchy/load']({body:{format:'csv',text:'child,parent\\n%s,%s\\n'}},res).then(()=>{if(!a||a.success===false){console.error(a);process.exit(1)}return pool.end()})""" % (SUB, DM)

env = dict(os.environ, PORT=str(PORT), IMPORT_PASSWORD=PW, AUTH_DISABLED='true', DATABASE_SSL='false')
srv = subprocess.Popen(['node', 'server.js'], cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(150):
        try: urllib.request.urlopen(BASE + '/market-ui.js'); break
        except Exception: time.sleep(0.1)
    call('/api/init-schema', {})
    r = call('/api/import-fhir', {'attested': True, 'batchId': 'hc3', 'bundle': resources()}); check('import', r.get('success') is not False, r)
    subprocess.run(['node', '-e', LOAD], cwd=root, env=env, check=True)

    # every catalog analytic, every mode: whatever runs exact must also run with subtypes
    ran = 0
    for a in call('/api/case-analytics/catalog')['analytics']:
        for mode in a['modes']:
            body = {'id': a['id'], 'cases': KEYS, 'mode': mode}
            if not call('/api/case-analytics/run', body).get('success'): continue
            on = call('/api/case-analytics/run', dict(body, match='subtypes')); ran += 1
            check(f"runs with subtypes: {a['id']} {mode}", on.get('success'), on.get('error'))
    print(ran, 'analytic runs with subtypes')
    check('bad match refused', call('/api/templates/run', {'id': 'generic', 'cases': KEYS, 'mode': 'v2', 'match': 'fuzzy'}).get('status') == 400)

    with sync_playwright() as p:
        browser = p.chromium.launch()
        pg = browser.new_page()
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(BASE + '/', wait_until='load'); pg.wait_for_timeout(1500)
        def run(button, on):
            return pg.evaluate("""async ([keys, button, on]) => {
                S.basket = keys.slice(); S.mode = 'v2'; document.dispatchEvent(new CustomEvent('basket-changed'));
                const wait = ms => new Promise(r => setTimeout(r, ms));
                const sel = document.getElementById('tpSelect');
                for (let i = 0; i < 100 && ![...sel.options].some(o => o.value === 'generic'); i++) { document.getElementById('tpSuggest').click(); await wait(100); }
                sel.value = 'generic'; sel.dispatchEvent(new Event('change', {bubbles: true}));
                document.getElementById('tpSubtypes').checked = on;
                const got = new Promise(r => document.addEventListener('result-ready', e => r(e.detail), {once: true}));
                await wait(200);
                const b = document.getElementById(button); b.disabled = false; b.click();
                const result = await got; await wait(300);
                return { result, saved: window.outputFileObject(), text: document.body.textContent };
            }""", [KEYS, button, on])
        def codes(x): return [s for s in x['result']['sections'] if s['id'] == 'codes-used']
        for button in ('tpRun', 'tpRunAll'):
            off = run(button, False)
            check(f'{button} off: no codes table, no note', not codes(off) and 'Include subtypes is on' not in json.dumps(off['result']))
            on = run(button, True)
            check(f'{button} on: one codes table', [s['rows'] for s in codes(on)] == [[['Conditions', SUB, DM, 'Diabetes mellitus type 2', 'SNOMED CT']]], codes(on))
            notes = ' '.join(on['result']['notes'])
            check(f'{button} on: notes', 'Include subtypes is on' in notes and (button == 'tpRun' or 'own code lists' in notes), notes[:600])
            check(f'{button} on: on screen', 'Codes used: include subtypes' in on['text'] and SUB in on['text'])
            check(f'{button} on: saved with the output', 'codes-used' in json.dumps(on['saved']))
        saved = call('/api/saved-outputs', {'name': 'hc3', 'output': on['saved']})
        check('saved output accepted', saved.get('success'), saved)
        check('no page errors', not errors, errors)
        browser.close()
finally:
    srv.terminate(); srv.wait()
print(f'{ok}/{ok + fail} checks passed')
sys.exit(1 if fail else 0)
