# VibeRounds Case Based Clinical Analytics App: Tracker

Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.
Project repo: https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App
Cohort app (read-only reference): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App
Plan background (decisions, architecture, API, LLM policy): `docs/PLAN_REFERENCE.md`. **Do not read it whole**; read only the section in a row's Ref column.

Finished rows, the old log and past zip names are in `docs/TRACKER_ARCHIVE.md` (do not read it). A row named in Needs but not listed here is finished.

## PROGRESS SNAPSHOT

Phases A to H are done. Next rows: see the first `TODO` below; Phase L waits for "start phase L".

## PROGRESS LOG (last 3)

| Date | Row | Zip | Result |
|------|-----|-----|--------|
| 2026-12-06 | C12 | viberounds-C12-CASE.zip | `DECISIONS.md` (CD-12 supersedes CD-8 for lab ranges, CD-13 sex and age bands), `README.md`, `CHANGES.txt`, this file, `test/lab-ranges-c12.test.js` | ne ... |
| 2026-12-04 | IR10a | case-IR10a-2026-12-04.zip | IR10 split into IR10a to IR10c; IR10a built: `cases.js` (`demoThresholds`, `bpGoal` in the context), `template-runner.js` (passed to every step), `te ... |
| 2026-12-04 | IR9 | case-IR9-2026-12-04.zip | `demo-names.js` (new, 9 names, source and how far checked), `case-catalog.js` (names merged into the dx, rx and lab name maps; shared dictionary wins), ` ... |

## PROTOCOL (instructions for Claude; built for small free-plan sessions)

Trigger phrase: **"do next"**. One row per session. A row is one chunk.

**Chunk size guard (a row must fit all of these, else split it before building):**
- at most about 250 changed lines of source and 120 lines of test;
- at most 2 source files touched plus 1 test file;
- at most one UI section (about 250 lines of `index.html`) and no more than one new endpoint family;
- reads at most about 400 lines of other files, always via `grep -n` then `sed -n`;
- no exploring beyond the row; no refactors of finished rows.

**Steps**
0. Finished rows are not kept here: when a row is done, delete it from this file and append it to `docs/TRACKER_ARCHIVE.md` with `>>` (never read that file). Keep only the last 3 log lines here.
1. **Refresh**: `git clone --depth 1` the project repo. Clone the cohort repo only if the row's Notes name a cohort file. If a clone fails, stop and say so. Check that the last commit matches the snapshot line; if not, say what differs and ask.
2. **Read** this tracker (it is small), then only the row's Ref section: `sed -n '/^## 7\./,/^## 8\./p' docs/PLAN_REFERENCE.md`. Never read `index.html` or cohort `analytics.js`/`evidence.js` whole. For `index.html` use `grep -n "BEGIN:" index.html` and edit only inside the named section markers with `str_replace`.
3. **Pick** the first row in table order with status `TODO` whose Needs are all `DONE` (a Needs list with a later row, such as C5b needing D1c3, means skip it until then). `LOCKED` phases wait for "start phase X". Rows marked (YOU) are mine; never mark them `DONE`.
4. **Size check**: if the row will not fit the guard, stop, add split rows (`D3a1`, `D3a2`), update the tracker only, and deliver that. Do not half-build.
5. **Conventions**: single-file modules, `--selftest` per module, parameterised SQL only, scoped views only, every route audited and permission-checked, no new dependency without my OK, no `localStorage` for patient data, no invented clinical content (CD-8). Never weaken a safeguard (consent gate, read-only role, case scoping, audit, de-identification defaults).
6. **Verify lightly**: run only the new or edited tests plus the safety tests the row names, not the whole suite unless the row says so. LLM is never called in tests (stub F0). Never claim a pass that was not seen.
7. **Deliver** one zip `case-<id>-<date>.zip` of repo-relative new/changed files only, with this tracker updated: the finished row moved to the archive (step 0), the next row in the snapshot, one new log line (200 characters max). Include `DECISIONS.md` or `docs/PLAN_REFERENCE.md` only if changed. Show `unzip -l`. Summary 2 to 4 sentences, then: "Extract at the repo root, commit, push."
8. **Keep replies short**: no recap of finished work, no long code echo in chat; the zip is the deliverable.
9. After each zip I extract, `git add -A && git commit -m "case-<id>" && git push`, and I note the commit hash. One row in flight at a time.
10. Attach the latest tracker when you say "do next"; if none, the repo copy is used.

Other commands: `status` (snapshot and next row only, builds nothing), `redo <id>`, `skip <id>`, `split <id>`, `start phase <X>`, `done <id>`, `do next x2` (only when the next two rows are both tiny: docs, test-only or a few lines).

## STATUS LEGEND

`TODO` | `IN PROGRESS` | `DONE` | `BLOCKED` | `SKIPPED` | `SPLIT` | `LOCKED`

## PHASE I: Hardening and docs

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| I5 | I4b | Deploy notes (Render, env vars, read-only role, first admin). **(YOU)** run the deployment. | IN PROGRESS | 2026-12-04 |  | Notes in `docs/DEPLOY.md`, not tried on Render. Open: YOU run the deployment, then `done I5`. |

## PHASE IR: DM2 / HTN report improvements

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| IR9 | IR1 | **(YOU confirm names)** Demo dictionary names for DM2 / HTN codes that show blank (drugs, problems, labs). Claude lists each code with a proposed name and source; only confirmed ones are added. | IN PROGRESS | 2026-12-04 | §7, §8 | You said "do ir 9": 9 looked-up names added in `demo-names.js` (not vendored). Open, still blank: 310488 (10 MG vs 5 MG), 1545653, 1551291, 866427. YOU decid... |
| IR10b | IR10a | Individual HbA1c target in the case context (`hba1cTarget`, a number you type; the analytics use it instead of the default `THRESHOLDS.target` only when the thresholds setting is on). Checked as a number, no clinical default added. Test. | TODO |  | §7, §8 |  |
| IR10c | IR10a, IR10b | Case context form (workspace): visible demo thresholds switch (off), banner when on, blood pressure goal and HbA1c target fields; template run sends them. vm test. | TODO |  | §7, §8 |  |

## PHASE J: Marketplace / CCIS library

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| J0 | I5 | Read CCIS contract and Studio `PACKAGE-DESIGN.md`; decide the envelope mapping and `dataEgress` declaration. Docs only. | LOCKED |  | §7.3 |  |
| J1 | J0 | `library-adapter.js`: case data to envelope, run package through CCIS, wrap as `Result`. (Split when unlocked.) | LOCKED |  | §7.3 |  |
| J2 | J1 | Marketplace tab live: list packages, inputs, checksums, enable/disable. (Split when unlocked.) | LOCKED |  | §7.3 |  |
| J3 | J2 | Package compatibility check shown in the readiness strip. | LOCKED |  | §7.3 |  |
| J4 | J2 | First published package run end-to-end on a demo case. | LOCKED |  | §7.3 |  |

## PHASE L: Cohort-inspired features (LOCKED; say "start phase L")

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| L1 |  | Case receives a handoff: read a batch and patient ids from the URL, check scope, fill the basket (1 to 20); audit; test. | LOCKED |  |  |  |
| L2 | L1 | Explorer: paste a patient-id list (from Cohort Patterns or trajectory) into the basket, same checks; test. | LOCKED |  |  |  |
| L3 | L2 | Cohort repo: "Open in Case app" on Pattern Builder and explorer patient lists (at most 20 ids). Delivered as a Cohort zip. | LOCKED |  |  |  |
| L4 |  | Case versus cohort, server: aggregates for latest lab values in the same batch, minimum group 5; percentile per case; test. | LOCKED |  |  |  |
| L5 | L4 | Case versus cohort, UI: "compared with similar patients" column in the snapshot, labelled unadjusted. | LOCKED |  |  |  |
| L6 |  | Criteria check, core: copy cohort `pattern-blocks.js` / `pattern-query.js` (vendor-pin); run a block tree for basket cases only; met / not met per block; test. | LOCKED |  |  |  |
| L7 | L6 | Criteria check, route: audited, permission-checked, scoped views only; test. | LOCKED |  |  |  |
| L8 | L7 | Criteria check, UI: simple condition list (no drag canvas), AND / OR / NOT, result per case with the failing criterion shown. | LOCKED |  |  |  |
| L9 | L8 | Criteria check: "within N days" time relation and saved checks (V4 only). | LOCKED |  |  |  |
| L10 | L4 | Similar patients, server: match on problems, drugs, age and sex; aggregate outcomes, minimum group 5; test. | LOCKED |  |  |  |
| L11 | L10 | Similar patients, UI: who matched and why, outcomes, unadjusted warning. | LOCKED |  |  |  |
| L12 |  | Expected versus done, core: per diagnosis drugs, labs and screening from `terminology.js` links, marked demo data; test. | LOCKED |  |  |  |
| L13 | L12 | Expected versus done, UI: one checklist in Care gaps. | LOCKED |  |  |  |
| L14 |  | Patient journey chart from the Case pathway events (diagnosis, drug, admission, outcome). | LOCKED |  |  |  |
| L15 |  | "Run everything that fits": one button runs all ready analytics for the basket into Output. | LOCKED |  |  |  |
| L16 |  | Readmission and risk flags that list their factors (no score); test. | LOCKED |  |  |  |
| L17 |  | Evidence search: case question to PICO and a literature query, no patient identifiers sent; test. | LOCKED |  |  |  |
| L18 |  | Accept / reject suggested problems and drug links, per user, audited; test. | LOCKED |  |  |  |
