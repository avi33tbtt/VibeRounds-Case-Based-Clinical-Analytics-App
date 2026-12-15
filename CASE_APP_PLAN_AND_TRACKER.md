# VibeRounds Case Based Clinical Analytics App: Tracker

Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.
Project repo: https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App
Cohort app (read-only reference): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App
Plan background (decisions, architecture, API, LLM policy): `docs/PLAN_REFERENCE.md`. **Do not read it whole**; read only the section in a row's Ref column.

Finished rows, the old log and past zip names are in `docs/TRACKER_ARCHIVE.md` (do not read it). A row named in Needs but not listed here is finished.

## PROGRESS SNAPSHOT

Phases A to I and IR are done. Phase CP (case patterns, one mode) is in progress and comes first in the table: next row CP8a. Phase J resumes at J1d2 after it.

## PROGRESS LOG (last 3)

| Date | Row | Zip | Result |
|------|-----|-----|--------|
| 2026-12-15 | CP8 | none (tracker only) | CP8 was too big for one chunk (gate, login, new page file, page script): split into CP8a to CP8d. Nothing built. |
| 2026-12-15 | CP7 | none (pushed direct) | Pattern kinds across 2 to 5 cases: `compare()`, `comparison` in the route, table in the Patterns section; README and ARCHITECTURE; `smoke.js` check (not run, no DB). 8 UI tests, 29 pattern tests pass. |
| 2026-12-15 | CP6 | none (pushed direct) | Patterns section: SVG timeline (row per record kind, dots, tooltips) and lab sparkline with flagged points; text line per case for screen readers. 8 UI tests pass. |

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

## PHASE IR: DM2 / HTN report improvements

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|

## PHASE CP: Case patterns (added 2026-12-15, one mode only)

What stands out in ONE case's own dated record: care use, lab trends, what follows a diagnosis, repeats and gaps, busy periods, order of events. **One mode** (no Lite / Advanced): every pattern is shown with its evidence. Descriptive only, never a finding or advice (CD-8): "no record found" is not "not done". Source: the Explorer record (`explorerLoadCase` and `shapeDetail` in `explorer.js`: `timeline`, `labs` with flags, `conditions`, `medications`, `undated`). Dictionary links come from `case-expected.js` (`expectedFor`). Cohort-style counting (lift, Sankey, minimum cell sizes) does not apply to one patient. Sign-in already exists (`login.html`, `security.js`); the Patterns section lives in the Case workspace behind it.

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| CP8 | CP7 | SPLIT into CP8a to CP8d. Stand-alone page `GET /patterns` behind sign-in, mode-free, no browser storage. Owner OK given 2026-12-15; the Case workspace section (CP5) comes first and also sits behind login. | SPLIT | 2026-12-15 |  | `security.js` gate | Too big for one chunk: gate, login redirect, a new page file and the page's own form and drawings. Earlier draft not kept |
| CP8a | CP7 | `security.js`: `/patterns` added to `wantsPage` (GET only) so it redirects to `/login?next=/patterns` when not signed in; `GET /patterns` serves a new `patterns.html` shell (heading, demo wording, no script yet; `Cache-Control: no-store`); pin update in `vendor-pin.json`; test with the existing gate test pattern (302 without session, 200 with, `/login` still public). | TODO |  | `security.js` gate | Needs `wantsPage` edit and a pin update. 2 source files (`security.js`, `patterns.html`) |
| CP8b | CP8a | `login.html`: after sign-in go to `/patterns` only when `?next=` is exactly `/patterns`; anything else (other paths, full URLs, `//host`, encoded forms) goes to `/` as now; the `#handoff=` rule is unchanged; no browser storage; test. | TODO |  |  | One allowed target only |
| CP8c | CP8b | `patterns.html` script: a box for 1 to 5 case keys (one per line, checked as `batch:<id>/<id>` shape before sending), the two settings, `POST /api/case-patterns`, one card per case with a collapsed "Records behind this" table; textContent only, stale call never leaves a half answer; test. | TODO |  | CP5 code in `index.html` BEGIN:patterns | Read that block with `sed -n`; copy the card code, do not edit `index.html` |
| CP8d | CP8c | Same page: the comparison table across cases (CP7) and the SVG timeline and lab sparkline (CP6); screen-reader line per case; test. | TODO |  | CP5 to CP7 code in `index.html` | Copy, do not edit `index.html`; add a line to `README.md` |

## PHASE J: Marketplace / CCIS library

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| J1d | J1c | Run through CCIS, wrap as `Result`; route, permission, audit; test. Too big for one chunk: split below. | SPLIT | 2026-12-14 | `docs/J0-CCIS-MAPPING.md` | J1d1 to J1d4 |
| J1d2 | J1c | `library-run.js`: load vendored CCIS with `await import()`, importEnvelope, planRun, executeRun; returns the run record or the refusal; parameters off unless typed; test with a stub package. | TODO |  | `docs/J0-CCIS-MAPPING.md` | No route. Decision 7 and 8 |
| J1d3 | J1d2 | `library-result.js`: run record to `Result` (one section per output, warnings, limitations, missing-data notes unchanged; runId, versions, checksums in notes; skipped packages and draft status shown); test. | TODO |  | `docs/J0-CCIS-MAPPING.md` | Decision 9 |
| J1d4 | J1d3 | Route `POST` run for one case: permission check, audit, V4 only, one run per case; test. | TODO |  | `docs/J0-CCIS-MAPPING.md` | One endpoint family |
| J2 | J1d4 | Marketplace tab live: list packages, inputs, checksums, enable/disable. (Split when unlocked.) | LOCKED |  | §7.3 |  |
| J3 | J2 | Package compatibility check shown in the readiness strip. | LOCKED |  | §7.3 |  |
| J4 | J2 | First published package run end-to-end on a demo case. | LOCKED |  | §7.3 |  |

## PHASE L: Cohort-inspired features (started 2026-12-13)

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| L3 | L2 | SPLIT into L3a to L3c (Cohort repo, delivered as Cohort zips). Open in Case app from patient lists, at most 20 ids. | SPLIT | 2026-12-13 |  | Found: Cohort explorer list is a sample with no batch name; Pattern Builder shows no patient list yet. |
| L6 |  | SPLIT into L6a to L6c. Criteria check, core: run a cohort block tree for basket cases only; met / not met per block. | SPLIT | 2026-12-13 |  | Found: the cohort compiler `compile()` reads views this app does not build: `j` (json_content) on dx, ob, rx, pr, al, im, en; `cls` on en; an as-of `ref` CTE (`ref(d date)`), which clashes with this app's `ref` (organization); `lf` lab flags; `cv`, `cl`. `knowledge.snomedQuery._test` already exists here. |
