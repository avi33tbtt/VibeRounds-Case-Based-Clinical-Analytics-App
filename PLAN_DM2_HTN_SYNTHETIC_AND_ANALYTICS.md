# Plan: coding-level options, DM2+HTN synthetic cohort, and DM2 / HTN analytics templates

> **PARKED (owner 2026-12-22): do not pick tasks from this file.** All work is tracked in the EMR repo: [M19](https://github.com/avi33tbtt/Vibe-Rounds---EMR/blob/main/program/plan/M19.md). Kept as history.

Repo: https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App
Reference (read-only): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App (`synthetic.js` already has `uncoded: none | partial | all | dx_only`)

Prototype. Synthetic data only. Not for clinical use.

---

## How we work (saves your free limit)

1. **One task per chat.** Paste the task's "Prompt" line. Claude must not read whole big files (`case-catalog.js` 1,895 lines, `knowledge.js` 1,787, `index.html` 2,264): use `grep -n` + `sed -n 'A,Bp'` only.
2. **Order of delivery for every task:** (a) make the change, (b) update this tracker (tick the box, add a Progress log row, add leftovers), (c) give you the **zip of every changed file, always including this updated tracker file**, (d) ask "Run tests?", (e) run tests **only if you say yes**.
3. After a task: unzip over your clone, commit, tick the box below, note the zip name in the log.
4. If a task still feels big, stop at a natural point, commit, and write what is left under "Notes / leftovers".
5. Tests when you say yes: run only the relevant file first (`node --test test/<file>.test.js`, `node synthetic.js --selftest`), full `npm test` only in the last task of each part.

## What I found in the repo (so nobody re-explores)

| Thing | Where | Fact |
|---|---|---|
| Generator | `synthetic.js` (780 lines) | `generateBundle(opts)`; `PROFILES` at ~line 354 (`rich-chronic, sparse, text-only, inpatient, no-dates`); `applyUncoded(entries, rng2, mode)` ~line 319 supports only `none/partial/all` (cohort app also has `dx_only`); chronic model ~line 512 (`chance('diabetes' ...)`, `chance('hypertension' ...)`); meds ~line 535; HbA1c/SBP/LDL/eGFR series ~line 556-570 |
| Route | `server.js` ~line 365 | `/api/synthetic/generate` only passes `count, years, seed, profile` (no coding option) |
| UI | `index.html` ~lines 182-190 and 258-285 | Profile / Patients / Years / Seed + Generate button; nothing for coding level |
| Demo pack | `demo-pack.js` | 6 pinned cases, one per profile (do not change; it must stay stable) |
| Templates | `templates/*.json` (`diabetes.json`, `hypertension.json` exist) | Pure JSON; steps may only use **catalog analytic ids** in modes `v1, v2, v4`; validator in `templates.js` |
| Analytics catalog | `case-catalog.js` | Analytic = `{ id, title, version, text, enrich, v1, v3, v4 }`; already has `chronic-control`, `lab-trends`, `care-gaps`, `medication-safety`, `comorbidity-burden` |
| Tests | `test/synthetic-profiles.test.js`, `synthetic-routes.test.js`, `synthetic-ui.test.js`, `templates.test.js`, `template-runner.test.js` | Extend these, do not make new styles |

## Design decisions (so we agree before coding)

- **Coding level** is a new independent option `coding` (separate from `profile`), values:
  `full` (default) | `partial` | `none` | `dx_only`. Internally mapped to the existing `uncoded` option (`full -> none`, `partial -> partial`, `none -> all`, `dx_only -> dx_only`). Old `uncoded` and old profile `text-only` keep working.
- **DM2 + HTN cohort** is a new profile `dm2-htn`: every patient has both diseases (T2DM E11 / SNOMED, HTN I10 / SNOMED), with realistic extra data. It is combined with any coding level, so "fully coded DM2+HTN" = `profile: dm2-htn` + `coding: full`.
- **Analytics templates** can only call catalog analytics. To make them clinically rich we add **new catalog analytics in a new file `case-dm-htn.js`** (registered in `case-catalog.js` with a few lines), then two new templates use them. Reason: `case-catalog.js` is huge; a new file keeps every task small.
- New analytics are written for **V1 (text), V2 (codes), V4 (codes + dates)** like the others, so they also behave sensibly on partially coded and non-coded data (they report "not enough coded data" instead of guessing).

---

## PART 1: Coding-level options and DM2+HTN data (generator)

- [x] **1.1 Add `dx_only` to `applyUncoded`** (small)
  Port the `dx_only` branch from the cohort app (`synthetic.js` lines ~337-338 and its selftest lines ~733-735): diagnoses stay coded, every other domain loses its code.
  Prompt: "Task 1.1 of PLAN_DM2_HTN_SYNTHETIC_AND_ANALYTICS.md. Clone the Case app. In `synthetic.js` only, add `dx_only` support to `applyUncoded` and the `uncoded` option parsing, copying the approach from the cohort app's `synthetic.js`. Add selftest lines. Zip first, then ask me whether to run tests."

- [x] **1.2 New `coding` option in the generator** (small)
  `generateBundle({coding})` maps to `uncoded` as above; unknown value throws a clear error; summary shows `coding`. Do not change output when `coding` is absent (existing seeds must stay identical).
  Prompt: "Task 1.2. In `synthetic.js` add the `coding` option (full/partial/none/dx_only) mapped to `uncoded`. Existing output with no `coding` must stay byte-identical. Add selftest lines. Zip first, then ask about tests."

- [x] **1.3 Route + validation for `coding`** (small)
  `server.js` `/api/synthetic/generate`: accept `coding`, 400 on unknown value, return it in summary. `/api/synthetic/profiles` also returns `codings: [...]`. Extend `test/synthetic-routes.test.js`.
  Prompt: "Task 1.3. Edit only the two synthetic routes in `server.js` and `test/synthetic-routes.test.js` (add tests, do not run them until I say). Zip first, then ask."

- [x] **1.4 UI dropdown "Coding level"** (small)
  `index.html` synthetic block (~lines 182-190, 258-285): add a select with 4 options labelled "Fully coded", "Partially coded", "Non coded (text only)", "Diagnosis coded only"; send `coding`; show it in the info line. Extend `test/synthetic-ui.test.js`.
  Prompt: "Task 1.4. Use `sed -n` on `index.html` lines 175-195 and 255-290 only. Add the Coding select and wire it. Extend `test/synthetic-ui.test.js`. Zip first, then ask."

- [x] **1.5 Audit what DM2/HTN data the generator already makes** (read-only, report only)
  Generate 200 patients with seed `audit`, and print (counts only): share with diabetes / HTN / both; which codes exist for HbA1c, glucose, SBP/DBP, LDL, eGFR, creatinine, potassium, UACR, BMI, smoking; which drug classes (metformin, SU, DPP4, SGLT2i, GLP1, insulin, ACEi, ARB, CCB, thiazide, beta-blocker, statin, aspirin); which procedures/screenings (retinal exam, foot exam, UACR test, flu vaccine). Output a short table "present / missing". No code changes.
  Prompt: "Task 1.5. Do not change any file. Write a throwaway script that generates 200 patients and prints the present/missing table for DM2+HTN data elements. Give me only the table and the list of what 1.6 must add."

- [x] **1.6 `dm2-htn` profile: both diseases in every patient** (medium; split 1.6a/1.6b if needed)
  1.6a: profile forces `diabetes` and `hypertension` onset for every patient (T2DM onset age 35-70, HTN onset around or before DM), keeps deterministic seeding, adds the profile to `PROFILE_NAMES` (route and UI pick it up automatically).
  1.6b: add the missing data elements found in 1.5 (examples: UACR, potassium, creatinine, BMI, smoking status, SGLT2i / GLP1 / sulfonylurea / thiazide / beta-blocker / statin, retinal and foot exam procedures, hypoglycemia episodes, complications such as CKD, neuropathy, retinopathy, CAD, HF, stroke) with realistic correlation: poorer adherence -> higher HbA1c and SBP, treatment intensification lagging by months (therapeutic inertia), CKD risk rising with long duration and high HbA1c. Only inside the `dm2-htn` profile so other profiles stay unchanged.
  Prompt: "Task 1.6a / 1.6b. Work only in `synthetic.js` around lines 354-365 and 512-600. ..."

- [x] **1.7 Tests for Part 1** (small, run only if you say yes)
  `test/synthetic-profiles.test.js`: `dm2-htn` + `full` -> 100% patients with both diagnoses coded, ~0% uncoded; `partial` -> some uncoded; `none` -> zero codes anywhere; `dx_only` -> dx coded, everything else uncoded; same seed -> identical output.
  Prompt: "Task 1.7. Add the tests only. Zip, then ask whether to run."

- [x] **1.8 Part 1 zip + full test run** (you decide)
  Final zip `case-DMHTN-part1-<date>.zip`; run `npm test` only if you say yes.

---

## PART 2: DM2 and HTN analytics (new catalog analytics + templates)

Clinical content (guideline-style, editable constants at the top of `case-dm-htn.js`, flagged "demo thresholds, clinician review needed"):

**Type 2 diabetes**
1. Glycaemic control: latest HbA1c; bands (<7.0, 7.0-8.0, 8.0-9.0, >9.0); trend over last 4 values; time in target (share of readings at or below the individual target, default 7.0, 8.0 if age 75+ or advanced CKD); days since last HbA1c; HbA1c testing interval (every 3 months if uncontrolled, 6 if stable).
2. Treatment and inertia: drug classes in use (metformin, SU, DPP4, SGLT2i, GLP1-RA, insulin); first-line metformin present; **inertia** = HbA1c above target on two consecutive readings with no new drug class or dose change within 90 to 180 days; SGLT2i / GLP1-RA present when CKD, HF or ASCVD is coded.
3. Safety: metformin with eGFR < 30 (contraindicated) or 30-45 (review dose); hypoglycaemia risk (insulin or SU with HbA1c < 6.5 in age 75+ or CKD); SU with CKD.
4. Complication screening (annual): UACR, eGFR, retinal exam, foot exam, lipid panel; each "done within 12 months / overdue / never".
5. Complications and comorbidity: CKD stage by eGFR, albuminuria category (A1/A2/A3), retinopathy, neuropathy, CAD, HF, stroke, obesity (BMI).
6. Cardiovascular protection: statin use if age 40-75 (or ASCVD), ACEi/ARB if HTN or albuminuria, LDL goal (< 100, < 70 with ASCVD), aspirin only with ASCVD (secondary prevention).

**Hypertension**
1. BP control: latest and mean of last 3 BP; at goal (< 130/80 default, < 140/90 alternative toggle); stage by latest reading; trend; share of readings at goal; time from first elevated reading to first controlled reading.
2. Treatment: classes in use (ACEi, ARB, CCB, thiazide, beta-blocker, MRA, other); number of classes; **resistant hypertension** = uncontrolled on 3 classes including a diuretic; **inertia** = two uncontrolled readings and no change within 90 to 180 days; ACEi + ARB dual blockade flag.
3. Monitoring and safety: potassium and creatinine within 2 weeks to 3 months after ACEi/ARB start; hyperkalaemia and eGFR drop > 30% after start; thiazide with hyponatraemia; beta-blocker with asthma/COPD flag (demo).
4. Target-organ and risk: eGFR/UACR, LV hypertrophy or HF coded, stroke, CAD, AF; lipid, smoking, BMI; simple 10-year-risk placeholders are **not** computed (no invented scores).
5. Follow-up: visit interval since last BP, missed follow-up, BP measured at last 3 encounters.

**Combined DM2 + HTN "cardiometabolic bundle"**
- ABCS goals table: A1c at goal, BP at goal, cholesterol/statin, smoking status; "all goals met" flag.
- Renal-cardiac protection: ACEi/ARB in albuminuria, SGLT2i in CKD or HF.
- Highest-priority gaps list (ordered): uncontrolled both, no recent labs, missing statin, missing UACR, etc.

### Tasks

- [x] **2.1 Skeleton `case-dm-htn.js` + shared helpers** (small)
  New file with: threshold constants, helpers to read latest/series values by LOINC or text, age at as-of, drug-class lookup by RxNorm/text, and ONE tiny analytic (`dm2-hba1c-control`: latest HbA1c, band, trend, days since test) for V1/V2/V4, registered in `case-catalog.js` with the smallest possible edit. Pattern to copy: `chronic-control` (`case-catalog.js` ~line 1854) via `grep -n "controlV1\|controlMid\|controlDated"`.
  Prompt: "Task 2.1. Read only the `chronic-control` analytic code in `case-catalog.js` (grep -n, small ranges). Create `case-dm-htn.js` with helpers and `dm2-hba1c-control`, register it. Zip first, then ask about tests."

- [x] **2.2 DM2 treatment and inertia analytic** `dm2-treatment` (small-medium)
- [x] **2.3 DM2 monitoring and screening analytic** `dm2-screening` (UACR, eGFR, retinal, foot, lipids overdue/due)
- [x] **2.4 DM2 safety analytic** `dm2-safety` (metformin vs eGFR, hypoglycaemia risk, SU with CKD)
- [x] **2.5 DM2 complications and CV protection analytic** `dm2-complications` (CKD/albuminuria stage, statin/ACEi/ARB/SGLT2i gaps)
- [x] **2.6 HTN BP control analytic** `htn-bp-control`
- [x] **2.7 HTN treatment analytic** `htn-treatment` (classes, resistant HTN, inertia, dual RAAS)
- [x] **2.8 HTN monitoring and safety analytic** `htn-safety` (K and creatinine after ACEi/ARB, eGFR drop, electrolytes)
- [x] **2.9 HTN target-organ and follow-up analytic** `htn-risk-followup`
- [x] **2.10 Combined analytic** `dm2-htn-bundle` (ABCS goals, priority gap list)
  Each of 2.2 to 2.10: one analytic = one chat. Prompt pattern: "Task 2.N. Add analytic `<id>` to `case-dm-htn.js` (V1, V2, V4) using the helpers already there and the clinical rules in section 'Clinical content' of the plan; register it; zip first, then ask about tests." Every analytic must: return `{overview, detail}` tables like the others, state thresholds used, say "not enough coded data" when inputs are missing, never invent values.

- [x] **2.11 Template `dm2-comprehensive.json`** (small)
  Steps: case-snapshot, problem-list, `dm2-hba1c-control`, `dm2-treatment`, `dm2-screening`, `dm2-safety`, `dm2-complications`, lab-trends, medication-history, care-gaps (optional), what-changed (V4, optional). Layout titles + narrative placeholders only from the allowed list (`caseCount, asOf, mode, stepsRun, stepsSkipped`). Keep the existing `diabetes.json` untouched.
- [x] **2.12 Template `htn-comprehensive.json`** (small): same style with the HTN analytics.
- [x] **2.13 Template `dm2-htn-cardiometabolic.json`** (small): bundle + both sets (key steps only, rest optional).
  Prompt for 2.11-2.13: "Copy the shape of `templates/diabetes.json`; validate with `node templates.js --selftest` only if I say yes."

- [x] **2.14 Template tests** (small): extend `test/templates.test.js` and `test/template-runner.test.js` so the 3 new templates validate and run on a generated `dm2-htn` cohort in V1/V2/V4; one test per coding level proves graceful "not enough data" on `none`.
- [x] **2.15 Demo pack addition (optional, ask first)**: add one pinned `dm2-htn` demo case. This changes `demo-pack.js` and its tests, so do it last and only if you want it.

---

## PART 3: See it work (manual walk-through, no code)

- [x] **3.1** Start the app, Settings > Synthetic data: generate `dm2-htn` + Fully coded, 50 patients, import, run the 3 new templates in V2 and V4.
- [x] **3.2** Same seed with Partially coded, Diagnosis coded only, Non coded; compare how each template degrades (V1 text works, V2/V4 shrink).
- [x] **3.3** Write findings (what looks clinically wrong or unrealistic) into "Notes / leftovers" below; those become fix tasks.

### Part 3 checklist (added 2026-12-04, matches the real tab and field names)

**Setup (once).** Scratch Postgres database, `.env` from `.env.example` (`DATABASE_URL`, `DATABASE_READONLY_URL` after running `db-readonly.sql`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `IMPORT_PASSWORD`), `npm ci`, `npm start`, open `http://localhost:3056`, sign in, **Connect** tab: initialise the schema. Optional before the walk-through: `TEST_DATABASE_URL=<scratch db> npm test` and `npm run smoke` (the only way the DB tests and the untested `en4` query in `htn-risk-followup` get run).

**3.1 Fully coded cohort**
1. **Import data** tab, synthetic block: Profile `dm2-htn`, Coding level "Fully coded", Patients 50, Seed `walk1`, Generate. Tick the data-use confirmation, batch name `dmhtn-full`, import password, Import.
2. **Patient Data Explorer**: pick the batch, add up to 20 cases to the basket (limit 20), including a few with CKD or many drugs.
3. **Case workspace**: set the mode to V2, click "Suggest templates". Expect `dm2-htn-cardiometabolic` first for a case with both diseases, then `diabetes`, `dm2-comprehensive`, `htn-comprehensive`, `hypertension`.
4. Run each of the three new templates in V2. Then set mode V4 and "As of" to a date near the end of the data (the generator end date is the day you generated it), and run them again. Open the **Output** tab each time.
5. Look for: no step "failed" (the "Steps that did not run" section should list only `what-changed`, which needs a since date); the HbA1c step says "coded results found"; the banner says "not clinician reviewed" and no HbA1c bands, targets, inertia or overdue judgements are shown (CD-8: thresholds are off in starter templates); `htn-risk-followup` in V4 (the `en4` query) runs without a database error; no "row limit reached" note on 50 cases.
6. Optional: the 7th demo case through the API: `POST /api/synthetic/demo-pack` with body `{"includeDm2Htn": true}` (needs an admin session), then import the returned bundle.

**3.2 Same seed, other coding levels.** Repeat step 1 with Seed `walk1` and Coding level "Partially coded" (batch `dmhtn-partial`), "Diagnosis coded only" (`dmhtn-dx`), "Non coded (text only)" (`dmhtn-none`). Run the same template in V1, V2 and V4 on the same cases. Expect: V1 still shows text findings; V2 and V4 shrink as coding drops; on "Diagnosis coded only" and "Non coded" every HbA1c and BP step says "not enough coded data" and no value is invented; nothing errors.

**3.3 Findings.** Write anything clinically wrong, unrealistic or confusing into "Notes / leftovers" as one line each (template or analytic id, mode, coding level, what you saw). Things worth checking: HbA1c and BP trends that look implausible; drug classes that never appear (MRA, loop are not generated); the smoking "S" of ABCS (not readable, see 2.9); whether a hypertension-only case being offered the DM2+HTN template first is acceptable (see 2.13); whether you want thresholds on (needs Avinash's review per CD-8, or a user-level switch).

---

## Progress log

| Date | Task | Zip | Tests run? | Commit |
|---|---|---|---|---|
| 2026-12-03 | 1.1-1.4 (found already in repo) | - | not by Claude | 5th commit |
| 2026-12-03 | 1.5 audit (read-only) | - | n/a | - |
| 2026-12-03 | 1.6a `dm2-htn` profile | case-DMHTN-task1.6a.zip | selftest only | |
| 2026-12-03 | 1.6b dm2-htn extra data elements | case-DMHTN-task1.6b.zip | selftest + identity check (other profiles byte-identical with fixed endDate) | |
| 2026-12-03 | 1.7 Part 1 tests (`test/synthetic-profiles.test.js`) | case-DMHTN-task1.7.zip | not yet (waiting for your yes) | |
| 2026-12-03 | 1.8 Part 1 bundle | case-DMHTN-part1-2026-12-03.zip | not yet (waiting for your yes) | |
| 2026-12-03 | 2.1 `case-dm-htn.js` + `dm2-hba1c-control` | case-DMHTN-task2.1.zip | not yet (waiting for your yes) | |
| 2026-12-03 | 2.2 `dm2-treatment` | case-DMHTN-task2.2.zip | not yet (waiting for your yes) | |
| 2026-12-03 | 2.3 `dm2-screening` | case-DMHTN-task2.3.zip | not yet (waiting for your yes) | |
| 2026-12-03 | 2.4 `dm2-safety` | case-DMHTN-task2.4.zip | selftest only (`node case-dm-htn.js --selftest`); test files not run | |
| 2026-12-04 | 2.5 `dm2-complications` | case-DMHTN-task2.5.zip | selftest + `node --test test/case-dm-htn.test.js` (21 pass, run once to check probed values); other test files not run | |
| 2026-12-04 | 2.6 `htn-bp-control` | case-DMHTN-task2.6.zip | selftest + `node --test test/case-dm-htn.test.js` (25 pass, run to check probed values); other test files not run | |
| 2026-12-04 | 2.7 `htn-treatment` | case-DMHTN-task2.7.zip | selftest + `node --test test/case-dm-htn.test.js` (29 pass, run to check probed values); other test files not run | |
| 2026-12-04 | 2.8 `htn-safety` | case-DMHTN-task2.8.zip | selftest + `node --test test/case-dm-htn.test.js` (33 pass, run to check probed values); other test files not run | |
| 2026-12-04 | 2.9 `htn-risk-followup` | case-DMHTN-task2.9.zip | selftest + `node --test test/case-dm-htn.test.js` (36 pass, run to check probed values); other test files not run | |
| 2026-12-04 | 2.10 `dm2-htn-bundle` | case-DMHTN-task2.10.zip | selftest + `node --test test/case-dm-htn.test.js` (39 pass, run to check probed values); other test files not run | |
| 2026-12-04 | 2.11 template `dm2-comprehensive.json` | case-DMHTN-task2.11.zip | not yet (waiting for your yes); validated once with `validateTemplate` (ok) and suggestion order probed with a throwaway script | |
| 2026-12-04 | 2.12 template `htn-comprehensive.json` | case-DMHTN-task2.12.zip | not yet (waiting for your yes); validated once with `validateTemplate` (ok), suggestion order probed with a throwaway script | |
| 2026-12-04 | 2.13 template `dm2-htn-cardiometabolic.json` (+ fix of stale key list in `test/template-facts.test.js` missed in 2.11/2.12) | case-DMHTN-task2.13.zip | not yet (waiting for your yes); validated with `validateTemplate` (ok), suggestion order probed | |
| 2026-12-04 | 2.14 template tests (`test/templates.test.js` +4, `test/template-runner.test.js` +7) | case-DMHTN-task2.14.zip | only the 11 NEW tests, once, through a throwaway shim (all pass); the two files and all other test files not run with `node --test` | |
| 2026-12-04 | 2.15 opt-in 7th demo case (`demo-pack.js`, `server.js` route flag, `test/demo-pack.test.js` +3, `test/synthetic-routes.test.js` +1) | case-DMHTN-task2.15.zip | `node demo-pack.js --selftest` (pass) and only the 4 NEW tests via a throwaway shim (pass); no `node --test` run, other tests not run | |
| 2026-12-04 | Part 3 checklist written (3.1-3.3 NOT done: manual, needs a database) | case-DMHTN-part3-checklist.zip | n/a | |
| 2026-12-04 | 3.1-3.3 walk-through done through the API on a scratch Postgres 16 (`scripts/part3-walkthrough.js`; findings below) | case-DMHTN-part3-walkthrough.zip | no `npm test`, no `npm run smoke` (waiting for your yes); the app and all queries ran against a real database | |

## Notes / leftovers
- 1.6b: extra DM2/HTN terms live in `DMX` at the top of `synthetic.js` (not in `knowledge.js`, so the graph and other profiles stay unchanged). Codes are representative demo codes, verify before real use. Because they are not in `knowledge.js`, catalog analytics keyed on those dictionaries will not recognise them; Part 2 helpers must match by code/text directly.
- 1.6b: HF, stroke and AF are still sparse in `dm2-htn` (CAD x1.8 and CKD risk raised only). Revisit if Part 2 analytics need more.
- 1.6b: hypoglycaemia is a Condition (not a lab/ED visit). Smoking is a categorical Observation (LOINC 72166-2, SNOMED value).
- 1.7: also fixed the stale `PROFILE_NAMES` assertion (now includes `dm2-htn`). Expected values were probed with a throwaway script, not by running the test file.
- 2.1: HbA1c bands show only with `params.demoThresholds = true` (CD-8, same as `chronic-control`). Templates 2.11-2.13 must pass it if bands are wanted.
- 2.1: registration is one spread line in `case-catalog.js`; each new analytic also needs the catalog lists in `test/case-catalog.test.js` and `test/case-analytics-routes.test.js` updated. `npm run smoke` part lists do not include the new analytic yet.
- 2.1: `DRUG_CLASSES` and `ageAt` are ready for 2.2 onwards; individualised HbA1c target and testing interval are not in this small analytic.
- 2.2: target and inertia show only with `params.demoThresholds = true` (CD-8), and inertia only in V4 (needs dates). A change = first record of a new glucose-lowering RxNorm code; medication records have no stop date or dose field, so a dose change under the same code is not seen.
- 2.2: "advanced CKD" = ICD-10 N18.4-N18.6 or latest eGFR < 30; SNOMED-coded CKD carries no stage, so it relies on eGFR.
- 2.2: the shared HbA1c query is capped at 2000 rows; in large baskets later cases show "not enough coded data" for inertia. Revisit before 2.14.
- 2.2: catalog lists in the two tests updated; `npm run smoke` part lists still do not include the DM2 analytics.
- 2.3: overdue shows only with `params.demoThresholds = true` and in V4. A case with no coded lab (or procedure) records at all is "not enough coded data" rather than "never".
- 2.3: lipid panel = any one of LDL / HDL / total cholesterol / triglycerides. UACR, retinal and foot exam codes are the demo `DMX` codes, repeated in `case-dm-htn.js`.
- 2.4: judgements show only with `params.demoThresholds = true` (CD-8); the eGFR, drug and coded facts always show. Thresholds are in `THRESHOLDS` (`metforminStopEgfr` 30, `metforminReviewEgfr` 45, `hypoHba1c` 6.5, `hypoAge` 75, `ckdEgfr` 60), demo values, clinician review needed.
- 2.4: V4 uses the latest eGFR on or before the as-of date (new query `egd4`, with its date; flagged when older than a year). Hypoglycaemia risk and sulfonylurea with CKD are V4 only. V2 uses the LOWEST eGFR ever recorded (new query `eg2`) for the metformin check only and words it as "possible ... undated"; coded advanced CKD (N18.4-N18.6) outweighs a higher eGFR there. V1 judges nothing.
- 2.4: "recent" = a medication record in the last 365 days of the as-of date (any record when no as-of date). Medication records have no stop date, so recent is not proof of current use.
- 2.4: "CKD" for hypoglycaemia risk and sulfonylurea = CKD coded, or latest eGFR below 60 (one low reading is not a CKD diagnosis; the inputs are shown in the `checks` section so a clinician can judge).
- 2.4: hypoglycaemia episodes are read from coded Conditions only (SNOMED 302866003 or ICD-10 E16.0-E16.2 / E11.64x); they are shown as a count and are not an input to the risk flag (the flag is about the risk, not past events).
- 2.4: catalog lists updated in `test/case-catalog.test.js` (2 places) and `test/case-analytics-routes.test.js`; 5 new tests added in `test/case-dm-htn.test.js` (expected values probed with a throwaway script, test files not run). `npm run smoke` part lists still do not include the DM2 analytics. HbA1c series in V4 safety has the same 2000-row cap as 2.2.
- 2.5: judgements show only with `params.demoThresholds = true` (CD-8); coded complications, latest eGFR / UACR and recent drug classes always show. Thresholds added to `THRESHOLDS` (`statinAgeMin/Max` 40/75, `ldlGoal` 100, `ldlGoalAscvd` 70, `albuminuriaA2/A3` 30/300, `obeseBmi` 30), demo values, clinician review needed.
- 2.5: CKD stage is by eGFR only (G1-G5) and says so in a note; a stage needs a result persisting over 3 months and is not a diagnosis. Albuminuria category A1-A3 from the latest UACR (mg/g, demo `DMX` code 9318-7).
- 2.5: V4 uses the latest eGFR / UACR / LDL / BMI on or before the as-of date (new queries `uc4`, `ld4`, `bm4`, reuse `egd4`; one row per patient). V2 uses the LOWEST eGFR and HIGHEST UACR ever (undated, a prompt only); the age-based statin rule and the LDL goal need dates and are not judged in V2. V1 judges nothing.
- 2.5: hypertension for the ACEi / ARB rule = SNOMED 38341003 or ICD-10 I10-I16. Obesity = coded (SNOMED 414916001 / E66) or latest BMI >= 30. SGLT2i / GLP1-RA reuses the 2.2 rule (CKD coded or eGFR < 60, HF, ASCVD). Aspirin is flagged when recorded without ASCVD coded (review prompt, not an instruction).
- 2.5: no coded medication -> the drug checks say "not enough coded data" (absence cannot be told from missing data). `npm run smoke` part lists still do not include the DM2 analytics. Catalog lists updated in `test/case-catalog.test.js` and `test/case-analytics-routes.test.js`; 5 new tests in `test/case-dm-htn.test.js`.
- 2.6: judgements show only with `params.demoThresholds = true` (CD-8). `params.bpGoal` = '130/80' (default) or '140/90' (else 400). At goal = systolic AND diastolic both below the goal. Stage (normal / elevated / stage 1 / stage 2 / severe above 180/120) is by the latest reading, demo values in `THRESHOLDS` (`bpGoals`, `bpMeanN` 3, `bpTrendDelta` 5 mmHg, `bpSevere`), clinician review needed.
- 2.6: V4 pairs systolic and diastolic by day (daily mean); days with only one are counted, not used. Mean = last 3 paired days. Time to control = days from the first above-goal reading to the first later at-goal reading ("not controlled yet" / "never above goal" otherwise). Share at goal is over all paired days up to the as-of date.
- 2.6: V2 has no dates: counts, lowest, highest, and (with thresholds) systolic and diastolic shares below goal counted separately, not paired. V1 reads "bp 150/92" pairs and a number after "systolic" / "diastolic"; it judges only the written pair (goal yes / no).
- 2.6: unlike 2.2, the V4 BP query is cut off at 2000 rows like the others, but cases after the cut are shown as "not read (row limit reached)" instead of guessing. Home vs clinic BP, measurement setting and "BP measured at last 3 encounters" are not distinguished (2.9 follow-up). Catalog lists updated in the two tests; `npm run smoke` part lists still do not include the new analytics.
- 2.7: two classes added to `DRUG_CLASSES`: `mra` (spironolactone / eplerenone, demo RxNorm 313096, NOT in the generator or `terminology.js`, verify before real use) and `loop` (furosemide, from `terminology.js`). The `dm2-htn` generator makes ACEi, ARB, CCB, thiazide and beta blocker only, so MRA and loop show only in real or hand-made data. "Other" antihypertensives (alpha blockers, centrally acting, etc.) are not read; the note says so.
- 2.7: judgements show only with `params.demoThresholds = true` (CD-8); `params.bpGoal` as in 2.6. Dual RAAS blockade = ACEi and ARB both recent (V4) or both recorded at any time (V2, may be a switch). Resistant = latest paired BP not below goal on 3+ recent classes (`THRESHOLDS.resistantClasses`) including a diuretic (thiazide, loop or MRA); adherence, measurement technique and secondary causes are NOT checked, so it is a prompt to review.
- 2.7: inertia reuses `inertiaPairs` / `changesOf` from 2.2 (consecutive readings not at goal, no new class or drug / dose change within 90-180 days). Same limits: a dose change under an unchanged RxNorm code is not seen; a case with no coded medication says "not enough coded data". V4 reads the BP query only when thresholds are on, with the same 2000-row handling as 2.6.
- 2.7: catalog lists updated in the two tests; 4 new tests in `test/case-dm-htn.test.js`. `npm run smoke` part lists still do not include the new analytics.
- 2.8: judgements show only with `params.demoThresholds = true` (CD-8). New `THRESHOLDS`: `raasMonitorMinDays/MaxDays` 14/90, `hyperK` 5.5 mmol/L, `egfrDropPct` 30 within `egfrDropDays` 90, `hypoNa` 135; demo values, clinician review needed.
- 2.8: "start" = first record of any ACEi or ARB in the data (may predate it). Monitoring = potassium, and creatinine OR eGFR, in the window 14-90 days after the start; "window still open" when the as-of date is inside it. eGFR fall = last eGFR on or before the start vs the lowest within 90 days after it; no baseline or no later result = "cannot judge".
- 2.8: a case with no coded lab record at all (new query `obc4`) is "not enough coded data" for monitoring, not "gap". Undated labs are not read in V4. Potassium and sodium are read only in mmol/L, creatinine in mg/dL, eGFR in the dictionary unit (demo codes 2823-3 and 2951-2 are the `DMX` ones).
- 2.8: V2 has no dates: highest potassium and lowest sodium ever, worded "possible ... undated"; monitoring and eGFR fall are not judged. Beta blocker with asthma / COPD (SNOMED or ICD-10 J45, J43-J44) is judged on recent records in V4, on any record in V2. V1 judges nothing.
- 2.8: hyperkalaemia, hyponatraemia and eGFR fall are not tied to a cause (diet, other drugs, acute illness); they are prompts to review. The lab query is capped at 2000 rows; cases after the cut show "not read (row limit reached)". Catalog lists updated in the two tests; 4 new tests in `test/case-dm-htn.test.js`.
- 2.9: judgements show only with `params.demoThresholds = true` (CD-8); `params.bpGoal` as in 2.6. New `THRESHOLDS`: `followupDaysAtGoal` 180, `followupDaysAbove` 90, `encountersLookedAt` 3 (demo values). No risk score is computed (plan).
- 2.9: SMOKING CATEGORY IS NOT READABLE: the case view `ob.value` is numeric only, so the generator's categorical smoking status (never / former / current) is not visible to analytics. The analytic shows only the number of smoking-status records (LOINC 72166-2) and the latest record date. Reading the category would need a change to `case-scope.js` (not done here). Revisit if the 2.13 bundle needs the "S" of ABCS.
- 2.9: target-organ findings = coded CKD, LVH (SNOMED 55827005 / ICD-10 I51.7, demo code), HF, stroke, CAD, AF. LVH and AF are not made by the `dm2-htn` generator (AF and HF sparse, see 1.6b), so they will mostly show "none coded" on synthetic data. CKD stage / albuminuria category / obesity reuse the 2.5 helpers and say "eGFR only, not a diagnosis".
- 2.9: follow-up is read from the latest paired BP day (see 2.6) and from encounters (view `en`, `start_date`). "BP at the last 3 encounters" = a systolic or diastolic result on the same date as the encounter start. The new `en4` query uses a sub-select with a window function and EXISTS; it passes the engine's "one SELECT" rule and the stub tests, but like the other queries it has NOT been run against a real database here: run it once in 3.1. V2 shows encounter and smoking-record counts only (no dates).
- 2.9: catalog lists updated in the two tests; 3 new tests in `test/case-dm-htn.test.js`.
- 2.10: judgements show only with `params.demoThresholds = true` (CD-8); `params.bpGoal` as in 2.6. No new thresholds: it reuses the HbA1c target (2.2), BP goal (2.6), statin / albuminuria / CKD rules (2.5) and `screenDays` (365) for "recent".
- 2.10: ABCS: A = latest HbA1c at or below the individual target; B = latest paired BP below goal; C = statin recorded when expected (or "no statin indication by demo rule"), LDL shown as a fact; S = only the number of smoking-status records, NEVER judged (category not readable, see 2.9). "All goals met" therefore covers A, B and C and says "(A, B, C; S not assessable)". Any unmet goal = "no"; a goal with no data = "cannot judge".
- 2.10: renal-cardiac = ACEi / ARB (recent) when UACR is 30+ mg/g; SGLT2 inhibitor (recent) when CKD (coded or eGFR < 60) or HF is present (GLP1-RA does not satisfy this one, unlike 2.2 / 2.5).
- 2.10: gap order (fixed in code, change by editing the `add` calls in `buV4`): 1 uncontrolled both, 2 no recent HbA1c or BP, 3 HbA1c above target (alone), 4 BP above goal (alone), 5 ACEi / ARB with albuminuria, 6 SGLT2i with CKD or HF, 7 statin, 8 no recent UACR. The order is a demo choice for clinician review.
- 2.10: a case with no coded data at all gets no goals and no gaps ("not enough coded data"). A bug found while testing (a data-less case showed "no recent" gaps) was fixed before the zip. HbA1c and BP query rows are capped at 2000 like the others: cases after the cut show "not read (row limit reached)". V2 judges only the two renal-cardiac checks (undated, any record of the drug); V1 judges nothing.
- 2.10: catalog lists updated in the two tests; 3 new tests in `test/case-dm-htn.test.js` (V4 test covers ordered gaps and the all-goals-met "yes"). `npm run smoke` part lists still do not include the new analytics.
- 2.11: `templates/dm2-comprehensive.json` has 11 steps (case-snapshot, problem-list, the 5 `dm2-*` analytics, lab-trends, medication-history, care-gaps optional, what-changed V4 optional). All steps offer v1, v2, v4. `diabetes.json` is untouched.
- 2.11: **CD-8 conflict, resolved in favour of CD-8.** The plan note in 2.1 said templates must pass `demoThresholds: true` to get bands and judgements. But `DECISIONS.md` CD-8 and `test/templates-starter.test.js` forbid starter templates from switching thresholds on (until Avinash marks a template `reviewed`). So the `dm2-*` steps run with empty params: coded facts show, HbA1c bands, targets, inertia, overdue and safety judgements stay off and say so. Revisit: either Avinash reviews and the template becomes `reviewed` with `demoThresholds: true`, or the run route gets a user-level switch for demo thresholds. Same will apply to 2.12 and 2.13.
- 2.11: adding a second diabetes-matching template changed count and order assertions: `test/template-routes.test.js` (7 -> 8 in four places, suggestions for the diabetic stub case now `diabetes, dm2-comprehensive, data-quality, generic`) and `test/templates-starter.test.js` (KEYS list, file list, suggestion order). Values probed with a throwaway script, test files not run. `test/case-quality.test.js:123` (`q.length, 7`) looked unrelated and was not touched. 2.12 and 2.13 will need the same kind of edits (HTN keys also match `hypertension`).
- 2.12: `templates/htn-comprehensive.json` has 10 steps (case-snapshot, problem-list, `htn-bp-control`, `htn-treatment`, `htn-safety`, `htn-risk-followup`, lab-trends, medication-history, medication-safety optional, what-changed V4 optional). All offer v1, v2, v4 (what-changed V4 only). Empty params everywhere (CD-8, see 2.11), so BP goal defaults to 130/80 only where judgements are on; `bpGoal` is not set. `hypertension.json` is untouched.
- 2.12: counts and orders changed again: `test/template-routes.test.js` (8 -> 9 in all places) and `test/templates-starter.test.js` (KEYS and the hypertension suggestion order, now `htn-comprehensive, hypertension, data-quality, generic`; ties sort by key). Values probed, test files not run. A case with both DM2 and HTN now gets suggestions `diabetes, dm2-comprehensive, htn-comprehensive, hypertension, data-quality, generic`; 2.13 (`dm2-htn-cardiometabolic`) will join that list, and its conditions should be chosen so it ranks first for a case with both.
- 2.13: `templates/dm2-htn-cardiometabolic.json` has 15 steps. Required: case-snapshot, problem-list, `dm2-htn-bundle`, `dm2-hba1c-control`, `htn-bp-control`. Optional (the rest): both treatment analytics, `dm2-screening`, `dm2-complications`, `dm2-safety`, `htn-safety`, `htn-risk-followup`, lab-trends, medication-history, what-changed (V4). Empty params (CD-8, see 2.11), so the bundle's goals and gaps are NOT judged until thresholds are allowed; the bundle still shows coded facts.
- 2.13: conditions are the union of the DM2 and HTN words, so a case with both ranks it first (it matches two conditions), and a DM2-only or HTN-only case also gets it. QUIRK: for an HTN-only case it ranks above `htn-comprehensive` (ties sort by key, and `dm2-` sorts before `htn-`). Fix options: rename the key (e.g. `htn-dm2-cardiometabolic`, file name must match) or leave it. Not changed, to keep the plan's file name.
- 2.13: **missed in 2.11 and 2.12:** `test/template-facts.test.js` line 22 lists every template key; it is now updated to all 10 sorted keys (probed, not run). Tests changed for 2.13: `test/template-routes.test.js` (7 -> 10 counts, diabetic stub suggestions), `test/templates-starter.test.js` (KEYS, diabetes and hypertension suggestion orders, new both-diseases assertion), `test/template-facts.test.js`. Other tests that stub their own template lists were left alone.
- 2.14 should add: run the 3 new templates on a generated `dm2-htn` cohort in V1/V2/V4 and one test per coding level (graceful "not enough data").
- 2.14: NO DATABASE in these tests. The runner tests use the real engine and catalog with a stub pool, fed only with the HbA1c observations that a generated `dm2-htn` cohort (4 patients, seed `t214`, endDate 2026-01-31) CODES (LOINC 4548-4). So what is proven is the template plumbing and the graceful "not enough coded data" path for the HbA1c step at each coding level (full, partial, none, dx_only). Every other analytic gets empty rows, so their real queries (for example the `en4` window-function query noted in 2.9) are still NOT run against a real database: do that in 3.1.
- 2.14: asserted facts: step counts (dm2-comprehensive 10 of 11, htn-comprehensive 9 of 10, cardiometabolic 14 of 15 in V1 / V2 / V4 without a since date, all steps with one); only `what-changed` is skipped; V2 HbA1c result count equals the cohort's coded HbA1c count (37 for full); `none` and `dx_only` give zero coded HbA1c and every case says "not enough coded data" with no invented value. `htn-comprehensive` has no HbA1c step, so the HbA1c checks skip it (and assert it has none).
- 2.14: `test/templates.test.js` +4: files valid against the real catalog, required / optional step lists per template, V1+V2+V4 modes (what-changed V4 only), layout covers every step with distinct headings, bundle template leads with `dm2-htn-bundle`, DM2 template has no HTN steps and the reverse.
- 2.14: the new runner tests are slower than the old ones in that file (they generate cohorts and run the engine 3 x 3 x 4 times); still no network and no database. If the runner test file's "no database ... in the runner" source check matters, it reads `template-runner.js` only, which is unchanged.
- 2.15: **design change from the plan wording.** The plan said "add one pinned `dm2-htn` demo case". Putting it in the default pack would change totals that many tests (several need a real database and could not be run here) assert as 6: `test/explorer-db.test.js`, `test/case-scope.test.js`, `test/synthetic-routes.test.js`, `test/demo-pack.test.js`, `test/case-readiness.test.js`, `smoke.js`. So it is OPT-IN: `buildDemoPack({ includeDm2Htn: true })`, and the route `POST /api/synthetic/demo-pack` takes `{ "includeDm2Htn": true }` (only the boolean true counts). The default pack is byte-identical to before (asserted in a test and in the selftest). The 7th case is exported as `DM2_HTN_CASE`.
- 2.15: seed `demo-dm2-htn-8` (picked by a search over seeds 1-60): both diseases coded, 15 HbA1c and 27 systolic readings, 6 conditions, 7 drug classes (metformin, sulfonylurea, insulin, ACEi, thiazide, beta blocker, statin), 366 resources, fully coded, end date 2026-01-01 like the others. Alias "Demo Case 7 (DM2 + HTN)".
- 2.15: NOT done: no checkbox in the UI (`index.html`), so the 7th case is reachable only through the API or `buildDemoPack({ includeDm2Htn: true })`. Add a small checkbox "Include DM2 + HTN case" in the synthetic block if you want it in the app (touches `index.html` and `test/synthetic-ui.test.js`). `smoke.js` and the DB tests still use the six-case default and were not changed.
- 2.15: for 3.1, the 7th case is a quick way to try the three new templates on one rich patient before generating a 50-patient cohort. Dependencies were installed in the sandbox (`npm ci`) only to run the route test; `node_modules` is not in the zip.

### Part 3 findings (2026-12-04)
How it was done: scratch Postgres 16 in the sandbox, schema initialised on start, read-only role from `db-readonly.sql` (the file's `\set` lines override `-v` values, so edit the three CHANGE_ME values in a copy), 4 batches of 50 `dm2-htn` patients (seed `walk1`; `dmhtnfull`, `dmhtnpartial`, `dmhtndx`, `dmhtnnone`), 20 cases each (basket limit), all through the HTTP API, NOT by clicking in the browser. So what the UI draws (Output tab layout, the banner as shown on screen) is not checked; the result JSON is.
- 3.1 PASS: all 36 runs (3 templates x V1/V2/V4 x 4 coding levels) returned success, no database error, no "row limit reached" note on 20 cases. `htn-risk-followup` V4 (the `en4` window-function query from 2.9) ran on a real database and returned "coded data found" for all 20 cases. Only `what-changed` is listed under "Steps that did not run" (needs a since date). Banner text says "not clinician reviewed"; no band, target, inertia, overdue or goal judgement appears (CD-8 holds; words like "overdue" occur only in the notes saying they are off).
- 3.1 PASS: suggestion order for a case with both diseases is `dm2-htn-cardiometabolic > ckd > diabetes > dm2-comprehensive > htn-comprehensive > hypertension > medication-safety > post-admission > data-quality > generic` (cases with CKD also get `ckd`; it ranks right after the cardiometabolic template). The plan's checklist listed `dm2-htn-cardiometabolic` first, then `diabetes`, `dm2-comprehensive`, `htn-comprehensive`, `hypertension`: matches, with `ckd` and others added.
- 3.2 PASS: HbA1c and BP steps by coding level, V2 and V4: full and partial = "coded results found" / "dated results found" for 20 of 20; `dx_only` = "not enough coded data" for 20 of 20 (no value invented); `none` = see next line.
- 3.2 `none`, V2 and V4: NOT what the checklist expected. Every step is skipped as a whole ("20 of 20 case(s) have no coded records, so V2 cannot run for them"), the output has only the summary and "Steps that did not run" (0 of 10 to 15 steps ran), instead of each step saying "not enough coded data". No error and no invented value, so it degrades safely; decide whether the wording is clear enough for a user or whether the summary should say "use V1 for this cohort".
- 3.2 V1 on EVERY coding level (full too): HbA1c and BP steps say "not enough data in text" for 20 of 20, although 1 to 23 records per case name HbA1c ("Distinct written values" = 0). The generator's observation text does not contain a written value the V1 reader can parse, so V1 shows record counts only. The checklist expected "V1 text works": it works only for counts. Fix option: write values into the synthetic observation text for `dm2-htn` (generator) or accept it as a V1 limit.
- Dictionary gaps (`dm2-htn`, full, V4, 20 cases): 39 of 113 drug rows have no name (RxNorm 1545653, 1551291, 866427, 310488, 665033, 310798; these are the extra drugs added in 1.6b and are not in the demo dictionary) and 11 of 83 problem rows have no name (SNOMED 4855003, 230572002, 302866003: the 1.6b complication and hypoglycaemia codes). Snapshot tables show these as blank names. Fix option: add names to the dictionary shown by `case-snapshot` (not `knowledge.js`, see the 1.6b note) or print the code description from `DMX`.
- Drug status: all 113 drug rows say "active" (status as stored), including drugs last recorded years before the as-of date. Records have no stop date (see 2.2), so "active" cannot be read as current use. Fix option: generator writes `completed` / `stopped` for old courses.
- Plausibility (full cohort, V4, as of 2026-12-03, 20 cases): latest HbA1c min 4.6, max 8.5, mean 6.7 (well controlled for a DM2 cohort, and 4.6 is low on drug treatment); trends falling 10, stable 7, rising 2, none 1; days since latest HbA1c 3 to 256; latest systolic about 129 to 158 mmHg. BP and HbA1c both look mostly controlled, so the "uncontrolled" and inertia paths of 2.2 and 2.7 will rarely show once thresholds are on. Fix option: raise the share of poor control (and the therapeutic-inertia lag) in the `dm2-htn` profile.
- Still not checked: a hypertension-only case being offered the DM2+HTN template first (the cohort has both diseases in every patient; probe with the default profile), thresholds on (needs Avinash's review per CD-8), the UI itself, and `npm test` / `npm run smoke` against the database (not run; say yes to run them).
