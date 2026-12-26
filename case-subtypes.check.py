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
        out.append({'resourceType': 'Condition', 'id': 'o-' + pid, 'subject': {'reference': 'Patient/' + pid}, 'onsetDateTime': '2021-01-01',
                    'code': {'coding': [{'system': SCT, 'code': '195967001', 'display': 'Asthma'}]}})
    return {'resourceType': 'Bundle', 'type': 'collection', 'entry': [{'resource': r} for r in out]}
LOAD = """const {Pool}=require('pg'),pool=new Pool({connectionString:process.env.DATABASE_URL}),r={},f=p=>{};
require('./knowledge').snomedQuery({get:f,delete:f,use:f,post:(p,h)=>{r[p]=h}},pool);
let a;const res={set(){},status(){return res},json(x){a=x}};
r['/api/snomed/hierarchy/load']({body:{format:'csv',text:'child,parent\\n%s,%s\\n'}},res).then(()=>{if(!a||a.success===false){console.error(a);process.exit(1)}return pool.end()})""" % (SUB, DM)

PROFILE = """const {Pool}=require('pg'),pool=new Pool({connectionString:process.env.DATABASE_URL}),E=require('./case-analytics');
const e=E.createEngine({getPool:()=>pool});
e.register(require('./case-profile-analytic').build({key:'zz',title:'Made-up',analytic:{condition:{snomed:'%s'},labs:[{name:'x',loinc:'33762-6',unit:'pg/mL'}]}}));
e.run({analyticId:'zz-review',scope:'batch:hc3',patientIds:['p-exact','p-sub'],mode:'v2',match:'subtypes',requireCases:true}).then(r=>{console.log(JSON.stringify(r.notes));return pool.end()})""" % DM

TRIAL = """const assert=require('assert'),{Pool}=require('pg'),pool=new Pool({connectionString:process.env.DATABASE_URL}),E=require('./case-analytics'),P=require('./disease-profile');
const {generator,...ckd}=require('./profiles/ckd.json');
const prof=m=>({...ckd,key:'zz',title:'Made-up',analytic:{condition:{snomed:'%s',...(m?{match:m}:{})},labs:[{name:'x',loinc:'33762-6',unit:'pg/mL'}]}});
assert.ok(P.validateProfile(prof('subtypes')).ok,JSON.stringify(P.validateProfile(prof('subtypes')).errors));
assert.ok(!P.validateProfile(prof('fuzzy')).ok);
const run=async(m,mode)=>{const e=E.createEngine({getPool:()=>pool});e.register(require('./case-profile-analytic').build(prof(m)));return e.run({analyticId:'zz-review',scope:'batch:hc3',patientIds:['p-exact','p-sub'],mode,requireCases:true})};
const coded=r=>r.sections.find(s=>s.id==='overview').rows.map(x=>x[1]);
(async()=>{assert.deepStrictEqual(coded(await run(null,'v2')),['yes','no']);
for(const mode of ['v2','v4'])assert.deepStrictEqual(coded(await run('subtypes',mode)),['yes','yes']);
assert.ok((await run('subtypes','v1')).notes.join().includes('V1 searches text'));console.log('ok');await pool.end()})().catch(e=>{console.log(e.message);process.exit(1)})""" % DM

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
    # HC4: one check for each path that matches codes outside the plain catalog views
    def run_api(i, mode, **more): return call('/api/case-analytics/run', dict({'id': i, 'cases': KEYS, 'mode': mode}, **more))
    # case-catalog: rolls up (the planted subtype is counted under the searched code)
    on = run_api('comorbidity-burden', 'v2', match='subtypes')
    check('catalog rolls up', any(s['id'] == 'codes-used' and SUB in json.dumps(s['rows']) for s in on['result']['sections']), on)
    listed = call('/api/case-analytics/catalog')['analytics']
    # case-dm-htn, case-ckd: own code lists, so the result says exact only
    for label, match_id in (('dm-htn', lambda i: i.startswith(('dm', 'htn'))), ('ckd', lambda i: i.startswith('ckd-'))):
        picked = [a for a in listed if match_id(a['id'])]
        said = []
        for a in picked:
            for mode in a['modes']:
                r = run_api(a['id'], mode, match='subtypes')
                if r.get('success'): said.append((a['id'], mode, 'Include subtypes: exact codes only here' in json.dumps(r['result']['notes'])))
        check(f'{label}: says exact only', said and all(x[2] for x in said), said or [a['id'] for a in listed])
    # case-profile-analytic: no shipped profile carries an analytic block, so build a made-up one and run it on the real engine
    p = subprocess.run(['node', '-e', PROFILE], cwd=root, env=env, capture_output=True, text=True)
    check('profile: says exact only', 'Include subtypes: exact codes only here' in p.stdout, p.stdout + p.stderr)
    # HM1: a trial profile that asks for subtypes counts the planted one with the box off
    p = subprocess.run(['node', '-e', TRIAL], cwd=root, env=env, capture_output=True, text=True)
    check('HM1: trial profile counts the planted subtype', p.stdout.strip() == 'ok', p.stdout + p.stderr)
    # case-expected: exact, and says so
    r = call('/api/case-expected', {'keys': KEYS})
    check('expected: exact note', 'Exact codes only' in r.get('note', ''), r)
    check('expected: subtype not matched', [[d['code'] for d in c['diagnoses']] for c in r['cases']] == [[DM, '195967001'], ['195967001']], r)
    # case-patterns: exact, and says so (needs two dated records)
    r = call('/api/case-patterns', {'cases': KEYS})
    check('patterns: exact note', r.get('success') and all(any(n.startswith('Exact codes only') for n in c['notes']) for c in r['cases']), r)
    # pattern blocks (criteria check): exact only; any other match is refused, not guessed
    r = call('/api/case-criteria', {'keys': KEYS, 'model': {'version': 1, 'mode': 'v2', 'root': {'op': 'and', 'children': [{'id': 'a', 'block': 'condition', 'codes': [{'sys': 'snomed', 'code': DM}], 'match': 'descendants'}]}}})
    check('pattern blocks: subtypes refused', r.get('status') == 400 and 'exact codes only' in r.get('error', ''), r)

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
