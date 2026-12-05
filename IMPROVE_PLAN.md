# Improvement plan 2: Sign out in header, stronger FHIR import, drill-down

App: https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App
Reference (read only, the "cohort app"): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App
Baseline (2026-12-05, after `npm ci`): `npm test` = 1277 tests, 1232 pass, **2 fail**, 43 skipped. Fixed by T00 (needs the deletion in SNAPSHOT).

## SNAPSHOT (update on every delivery)
Done: 24 / 36 (D04 split into D04a to D04c; D03f, D03g, D04c, D05 to D12, T15, T16 open). Next task: D03f. Last zip: `imp-D04a-D04b.zip`.
Pending deletion (do once after extracting): `git rm -r test/first-run-cases.test.js modules CHANGES.txt`

## PROTOCOL (instructions for Claude)
Commands: `do next`, `do next N` (N tasks in order, one zip; only when each is under the size guard, else split and stop), `do T05`, `run test`, `status`, `split <id>`, `fix: <problem>`, `add: <new improvement>`.

**`do next`** builds ONE task only (the first unchecked one):
1. `git clone --depth 1` the app repo, then `npm ci`. If the previous task's change is missing, stop and say so. Clone the reference only if the task says "Ref".
2. Read PROTOCOL, RULES, FACTS and that one task. Never read `index.html` whole: `grep -n "BEGIN:" index.html`, then `sed -n` only the section needed.
3. Size guard: about 150 changed source lines and 80 test lines. If bigger, split into `T05a`, `T05b`, deliver the updated plan only.
4. Do not run tests yet (saves session limit), except T00.
5. **Deliver the zip first**: `imp-<id>.zip` with only new or changed files (repo-relative paths) plus this file with the task marked `[x] (built, untested)`, SNAPSHOT and LOG updated. Show `unzip -l`. List any files to delete separately (a zip cannot delete).
6. Then ask exactly: "Run tests, or do next?" and stop. Keep the reply to 3 sentences. For `do next N` say which of the N tasks were built, which were split and why, and what was not verified.
7. A task that changes analytic results also regenerates `docs/DRILL-COVERAGE.md` and `test/drill-coverage.allow.json` with `node scripts/drill-coverage.js --write` (this runs the stub, it is not a test run) and says the covered / partial / gap counts.

**`run test`**: apply the last zip to a fresh clone if not yet pushed, run the task's Test command, then `npm test`; fix failures; if anything changed deliver a new zip first, then ask "Do next?". Mark `(tested)` only for tests actually seen passing. In a new chat I attach the zip or push it first.

**`add:`** write the new item as one or more tasks (same format, split if large) and deliver the updated plan zip only.

I extract at the repo root, then `git add -A && git commit -m "imp-<id>" && git push`.

## RULES
- No new dependency, no external fonts or CDN.
- Keep existing element `id`s, `data-tab` values and `BEGIN:`/`END:` markers.
- Tests run the page's `<script>` blocks in a fake DOM. Give new scripts an `id`, guard against missing elements, and check how a test selects its script before moving functions (e.g. `ui-demo.test.js` picks the script containing `loadDemo`).
- No patient data, passwords or tokens in browser storage. Set text with `textContent`.
- Never weaken the data-use confirmation, import password, audit, case scoping or the "not for clinical use" notice.
- Files in `vendor-pin.json` (including `knowledge.js`, `synthetic.js`, `security.js`) are not edited unless a task says so; then update the `local` hash and `localEdit` note.
- Keep dark mode, keyboard access, 44px touch targets and the 390px layout working.

## FACTS FOUND IN THE CODE (2026-12-05)
**Header** (`index.html`, `<header>`): `#dbBadge`, `#userBadge`, `label.mode > #modeSelect`, `#basketChip` ("N cases"), `#llmBadge`. Sign out is only on Connect, in a "Session" card (`#connSignout`, function `signOut()` in the connect script; calls `POST /api/auth/logout` then goes to `/login`).

**Import today, case app** (`<!-- BEGIN:import -->`): one file only; `.json/.ndjson/.jsonl`; whole file read into memory; sent in ONE request; no preview; no progress; password cleared after the request. The FHIR server card has only URL, patient count and resource boxes, with no login.

**Cohort app** (Ref: functions `processMultipleFiles`, `streamCsvBatches`, `parseSyntheaCsv`, `processFhirData`, `aggregateResults`, `importFhirData` in its `index.html`; section `#anEhr` and the `ehr*` functions): many files or a folder; JSON, NDJSON, Synthea CSV; CSV over 100 MB streamed; "Extract and normalize" preview with progress and downloadable summary; import in chunks of 5000 entries with per-chunk failures and skipped count; full FHIR server form (presets, 6 login types, patient sources, advanced search).

**Server:** `POST /api/import-fhir` (`server.js`) already uses the same bulk COPY + upsert as the cohort app, accepts Bundle / array / single resource, needs `attested:true` and header `x-import-password`, body limit `IMPORT_MAX_BYTES` (default 512mb), returns `imported` counts and `skippedSamples`. Importing again into a batch updates by resource id, so **chunking needs no server change**. Audit records each request. `knowledge.js` already serves `/api/ehr/info`, `/test`, `/fetch`, `/jobs/:id`, `/jobs/:id/cancel` with `connection.auth`, `source` {type, ids, groupId, patientQuery}, `queryProfile`, `queryOverrides`: **only the page is missing**.

**Do not copy these cohort app weaknesses:**
- CSV file type is guessed with `includes('allergy')`, which misses `allergies.csv`; immunizations are not parsed at all.
- CSV rows without an Id get random ids, so re-importing duplicates them. Use ids derived from file kind + row content.
- CSV is split on newlines (small files break on quoted newlines). Use one quote-aware reader for all sizes.
- Large NDJSON and JSON are read whole. Stream NDJSON; give a clear message for a JSON file too large to parse.
- `prompt()` / `alert()` dialogs and `innerHTML` with file content. Use page fields and `textContent`.

**Drill-down today:** `case-drill.js` (`POST /api/case-drill`, basket only, read-only pool, audited as `phi.view`) returns case alias, record type, record id, code, system, value, unit and date (V4). The Output tab opens rows and chart points that carry references (`drill` per row, `ref` on points and events; see `docs/REPORT-V2.md` section 6, `PANEL:drill`), and the report has an optional source appendix. References are filled by the DM2/HTN V4 analytics in `case-dm-htn.js` only; `case-catalog.js` has none. V3 and V5 drill is refused. The panel shows no display name, batch, import time or source file.

## DESIGN (drill-down: "Where did this information come from?")
Every data point (table cell or row, chart point, timeline event, summary card, AI statement, report line) answers four questions:
1. **Which records?** case alias, record type, record id, code and its name, value, unit, date (as the mode allows).
2. **Where from?** batch, source (file name, FHIR server host or demo generator), import time.
3. **How was it derived?** analytic, mode, as-of date, rule (latest, count, mean, threshold, grouping), records used and records left out with the reason.
4. **Can I check the original?** the stored record in a limited view, and a link to it in the Explorer.
If a point cannot be traced, it says "No source record linked" and why. It never guesses. Mode limits stay (V1 text only, V2 no dates); names, birth date, address and ids of patients are never added; every opening is audited. An "absence" (e.g. "no eye exam found") shows what was searched: record types, codes and period.

## DESIGN (Import tab, "FHIR file" fold)
Choose files or folder -> **Check files** (read in the browser only: per file kind, resources, patients, problems) -> **Import** (chunks, progress bar, Cancel between chunks) -> report (counts, skipped, failed files/chunks, Retry failed, download report) -> "Next: pick cases in Explorer".
New browser code goes in new files `import-core.js` (pure parsing and chunking, testable with `require`) and, if needed, `import-ui.js`, served by a static route like other page scripts.

## TASKS

### Fix the baseline
- [x] (tested) **T00 Make `npm test` green.** (a) `test/first-run-cases.test.js` needs `jsdom`, `./html`, and tests `modules/50-cases.js`: these and `CHANGES.txt` look like files from a different project committed by mistake. Confirm nothing refers to them, then list `test/first-run-cases.test.js`, `modules/`, `CHANGES.txt` for deletion with the exact `git rm` command (ask me first if any reference exists). (b) `test/ui-wsnav.test.js` U17 expects `class="wsfold"` but the page has `class="wsfold card"` since U23: update the assertion to accept extra classes. Run `npm test`.

### Header
- [x] (tested) **T01 Sign out in the header.** Add `<button id="hdrSignout">Sign out</button>` right after `#basketChip` (order: Mode, "N cases", Sign out), at the far right on desktop. At 600px and below it stays on the Mode/cases row. Use the same logout logic as `signOut()` (shared function). Hide it when no one is signed in (check how `#userBadge` learns the user, including `AUTH_DISABLED`). Remove the "Session" card on Connect but keep `connSignout` only if tests need it; prefer removing it and updating `test/connect-login.test.js` (ids list and the click near line 94). Print view must not show it. Test: new `test/ui-signout.test.js`, `node --test test/ui-signout.test.js test/connect-login.test.js test/ui-shell.test.js test/ui-guide.test.js`.

### File import: engine (no visible change)
- [x] (tested) **T02 Parser module: JSON and NDJSON.** New `import-core.js` (works in browser and `require`): `detectKind(name)`, `parseJsonText` (Bundle, array, single resource; same errors as `parseFhirText`), `toEntries()` (keeps only entries with `resource.resourceType`), `summarize(entries, acc)` (counts per type, distinct patient references including `urn:uuid:`). Serve the file from `server.js`. Keep `window.parseFhirText` working. Test: new `test/import-core.test.js`.
- [x] (tested) **T03 Streaming NDJSON.** `streamLines(file, onBatch, 5000, onProgress, signal)` using `file.stream()`; handles split multi-byte characters, BOM, CRLF, blank lines; bad lines are counted with line numbers (first 5 kept), not fatal. Needs T02. Test: `node --test test/import-core.test.js`.
- [x] (tested) **T04 Synthea CSV: patients, conditions, observations, medications.** Quote-aware streaming CSV reader (quoted commas, quotes and newlines) shared by all sizes; file kind from the file name (plural and singular); deterministic ids; text values stay text, no `NaN`. Ref: `parseSyntheaCsv`. Check each mapping against the server's `mapResource`. Needs T03. Test: `node --test test/import-core.test.js`.
- [x] (tested) **T05 Synthea CSV: encounters, procedures, allergies, immunizations, organizations.** Same rules; unknown CSV names are reported as "not imported", never silently dropped. Needs T04. Test: `node --test test/import-core.test.js`.
- [x] (tested) **T06 Chunked sender.** `sendInChunks(source, {post, size: 5000, maxBytes: 8 MB, signal, onProgress})`: split by count and size; Patients before other resources within a file; sum `imported`; collect failed chunks (file, offset, message) and `skippedSamples`; stop at once on wrong password, 429, 403 or missing attestation; retry a network error once. Needs T02. Test: `node --test test/import-core.test.js` with a stub `post`.

### File import: screen
- [x] (tested) **T07 Many files and folder.** In the FHIR file fold: `#impFile` becomes `multiple` and accepts `.csv`; add "Choose folder" (`#impDir`, `webkitdirectory`) and a drop zone; show a file list (name, size, kind, remove button); ignore hidden and unsupported files and say how many. A single input must not be folder-only (the cohort app's mistake). Needs T05. Test: new `test/ui-import-files.test.js`.
- [x] (tested) **T08 Check files (preview).** Button `#impCheck`: reads the files in the browser, sends nothing; table per file (kind, resources by type, problems) plus totals and patient count; "Download summary" (counts and file names only, no patient values). Warn when a single JSON file is over 200 MB (suggest NDJSON or splitting). Needs T07. Test: `node --test test/ui-import-files.test.js`.
- [x] (tested) **T09 Chunked import with progress.** `#impGo` uses `sendInChunks`: progress bar with file i of n, resources sent, elapsed time; password held in memory until the run ends, then cleared; controls locked while running; leaving the page warns. Check the busy bar (`ui-busy`) does not stack on top. Keep `#impResult` and the next-step button behaviour. Update tests that expect the old single request. Needs T06, T07. Test: `npm test`.
- [x] (built, untested) **T10 Cancel, report, retry.** Cancel stops after the current chunk and says what was already saved; final report card (imported by type, skipped with samples, failed files/chunks); "Retry failed"; "Download report"; "Delete this partial batch" is NOT added unless a delete control already exists (then link to it). Needs T09. Test: `node --test test/ui-import-files.test.js`.
- [x] (built, untested) **T11 Batch overview on Import.** Card "Imported batches": from `GET /api/db-overview` (name, patients, resources), refresh after each import; default batch name `import_YYYY_MM_DD`; warn when the name already exists ("will update matching records"). Needs T09. Test: new `test/ui-import-batches.test.js`.

### FHIR server connector
- [x] (built, untested) **T12 Presets, test connection, patient source.** Preset list from `/api/ehr/info` (`presets`), "Test connection" (`/api/ehr/test`), source: first N (+ search params), specific ids, group, bulk export. Keep the synthetic / de-identified warning and show the preset note. Ref: `#anEhr`, `ehrApplyPreset`, `ehrShowSrc`. Test: new `test/ui-ehr.test.js`.
- [x] (built, untested) **T13 Login types.** None, token, username/password, client secret, private key (PEM file or text), custom headers; show only the fields needed; secrets in password fields, cleared after use, never stored; confirm audit and logs do not record them (read `security.js` `ehr.fetch` rule). Ref: `ehrShowAuth`. Needs T12. Test: `node --test test/ui-ehr.test.js`.
- [x] (built, untested) **T14 Progress and advanced search.** Progress bar from job fields, error list, Cancel; "Advanced search settings" (standard / strict, override JSON checked before sending). Needs T12. Test: `node --test test/ui-ehr.test.js`, `node knowledge.js --selftest`.

### Drill-down: "Where did this information come from?"
- [x] (built, untested) **D01 Coverage inventory.** A test helper that runs every registered analytic in every offered mode with a stub pool and lists sections, points and events with and without `drill` / `ref`. Output `docs/DRILL-COVERAGE.md` (analytic, mode, covered, gap) and an allowlist that later tasks shrink. Split D03 further here if the gaps need it. Test: new `test/drill-coverage.test.js`.
- [x] (built, untested) **D02 "No source" is visible.** In Output, every row, point and event is openable; one without references opens the panel with "No source record linked" and the reason. Openable items are marked and work with keyboard and touch. Test: `node --test test/output-ui.test.js`.
- [x] (built, untested) **D03a References: snapshot, labs, vitals.** Add record ids to the SQL and `drill` / `ref` to results for these analytics in `case-catalog.js`. Same shape as `test/drill-refs.test.js`; ids only. Needs D01. Test: `node --test test/drill-refs.test.js test/drill-coverage.test.js`.
- [x] (built, untested) **D03b References: medications, medication safety, allergies.** Same rules. Test: as D03a.
- [x] (built, untested) **D03c References: problem list, comorbidity, chronic control, care gaps.** Same rules, all of V1, V2 and V4; then `node scripts/drill-coverage.js --write`. Test: as D03a.
- [x] (built, untested) **D03d References: encounters, case pathway, what changed, data quality.** Same rules. The stub in `scripts/drill-coverage.js` leaves some encounter sections empty: give it rows that fill them. Test: as D03a.
- [x] (built, untested) **D03e References: DM2 / HTN analytics outside V4** (`case-dm-htn.js`, V1 and V2, plus the one `dm2-screening` V4 partial). Split again if over the size guard. Test: as D03a; the allowlist then holds only counts and entries explained here.
- [ ] **D03f Real database check of the new `ids` columns.** D03c to D03e added `array_agg(fhir_resource_id ...)` to many grouped queries (`SQL.dx2`, `SQL.rx2`, `SQL.ob2`, `SQL.bp2`, `screen2`, `labelSql`, `SQL_CTL2/4`, `SQL_PR2/4`, `SQL_EN2/4`). Only stub pools have run them. With the throwaway PostgreSQL of the smoke test: run every analytic in V1, V2 and V4 for the demo cases; check no SQL error, every `drill` list has the same length as its `rows`, and every ref resolves through `/api/case-drill`. Fix what fails; list what cannot be fixed as tasks. Test: new `test/drill-real-db.test.js` (skipped without PostgreSQL), `npm test`.
- [ ] **D03g First-record references for the case pathway.** The pathway events "first coded problem" and "first coded drug prescribed" have no reference, because the grouped queries list every record of a code, not the first one. Add a small query that returns the id of the first dated record per case and domain (ties: lowest id), then link those two events. Needs D03f. Test: `node --test test/drill-refs.test.js test/drill-coverage.test.js`.
- [x] (split) **D04** replaced by D04a to D04c (the validator, two analytics and the rest are over the size guard together). Original text: Optional `explain` on a section or row: {rule, used, excluded:[{count, reason}], searched:{types, codes, from, to}}; check it in `validateResult`; fill it for derived values and absences, starting with HbA1c, BP and care gaps, the per-case summary tables and the data-quality sections (counts, no single record), and rows that show an absence (a screening with no record: say what was searched); list the rest in `docs/DRILL-COVERAGE.md` and split. Needs D03a-e. Test: new `test/drill-explain.test.js`.
- [x] (built, untested) **D04a `explain` check.** `validateResult` accepts an optional `explain` on a table section: `{ rule, used?, excluded?: [{count, reason}], searched?: {types, codes, from, to} }`, text and counts only. Test: new `test/drill-explain.test.js` (not written yet; add with D04c).
- [x] (built, untested) **D04b `explain` for HbA1c and blood pressure (V4).** `dm2-hba1c-control` and `htn-bp-control` fill it on their `detail` section: rule, rows used, records left out (after as-of, undated, other unit, single reading) and what was searched. Row-level explain and V1/V2 are not done.
- [ ] **D04c `explain` for care gaps and the rest.** Care gaps (a screening with no record: what was searched), the per-case summary tables, data quality, and V1/V2 of HbA1c and blood pressure; list what is still open in `docs/DRILL-COVERAGE.md`; write `test/drill-explain.test.js` for all of D04. Test: `node --test test/drill-explain.test.js`.
- [ ] **D05 Record import source.** New table `import_sources` (batch, resource type, resource id, source label, import id, time, user), written by `/api/import-fhir` from an optional `source` field; the file import sends the file name, the connector the host, demo "generator". Do not change the shared `fhir_*` table shape. Batch delete removes its rows; read-only role gets SELECT only. File names can hold names: store the base name, cut to 120 characters. Editing `knowledge.js` / `db-readonly.sql` means updating `vendor-pin.json`. Needs T09. Test: new `test/import-sources.test.js`, `npm run smoke`.
- [ ] **D06 Drill route returns provenance.** `/api/case-drill` adds code display name (not in V1), batch, source label and import time ("not recorded" for older imports). Import time is not a clinical date, so label it as such. Needs D05. Test: `node --test test/case-drill.test.js`.
- [ ] **D07 Original record view.** One record at a time: allowlisted fields per resource type from `json_content` (status, codes, values, reference range, interpretation, dates as the mode allows), never name, address, birth date, identifiers or patient reference; narrative cut as in `explorer.js`; none in V2/V4 if it is free text only. Audited as `phi.view`. Test: `node --test test/case-drill.test.js` including a planted-name check.
- [ ] **D08 Source panel redesign.** The panel shows the four questions above, breadcrumb (analytic > point > record), Previous / Next, "Open in Explorer", copy source reference. Needs D04, D06, D07. Test: new `test/ui-drill.test.js`.
- [ ] **D09 Charts, timelines, summary cards, Compare, Case-set report.** Same panel everywhere a value is drawn, including these views. Split per view if large. Needs D08. Test: `npm test`.
- [ ] **D10 AI statements.** Read `llm-evidence.js` first. Each AI statement links only to records that were actually in the sent preview; unknown or missing citations are shown as "not supported by a source record"; never invent a link. Needs D08. Test: new `test/drill-llm.test.js` with the stub model.
- [ ] **D11 Enriched values (V3, V5).** Show the original record text, the approved code, who approved it and when, marked as enrichment and not source data. Extend the drill route only for approved decisions. Needs D08. Test: new `test/drill-enrich.test.js`.
- [ ] **D12 Report and export.** Numbered source markers on report lines and charts that point to the appendix, which gains provenance and rules; appendix stays off by default with its warning; handle more than 1000 references by saying what was left out. Needs D06, D09. Test: `node --test test/report-view.test.js`.

### Finish
- [ ] **T15 Large import check.** Script `scripts/make-large-fixture.js` (synthetic, about 100k resources as NDJSON, CSV and several bundles); with a throwaway PostgreSQL: import through the page in Playwright, import twice (no duplicates), record time and browser memory; fix small problems, others become tasks. Needs T10. Test: `npm run smoke`, `npm test`.
- [ ] **T16 Visual check and docs.** Screenshots of header and Import tab at 1280px and 390px, light and dark; README import and drill-down sections and Architecture/Capabilities text updated; include the source panel in the screenshots. Test: `npm test`.

## BACKLOG (my further improvements, to be turned into tasks with `add:`)
- Per-case summary tables could show "records counted" as a link that opens all records of that case and domain (needs a decision on how many; D04 first).
- The tracker (`CASE_APP_PLAN_AND_TRACKER.md`) still lists IR10b and IR10c as TODO; they are separate from this plan.

## LOG (newest first)
- 2026-12-05 D04 split; D04a and D04b built (my request: next 2 tasks). `case-analytics.js` `okExplain` and the `explain` check (a bad `explain` is reported, a good one passes: seen with two direct calls, no test file). `case-dm-htn.js` `explainOf`; `explain` on the `detail` section of `dm2-hba1c-control` V4 and `htn-bp-control` V4. Coverage unchanged (72/4/67/13). Not shown in the UI yet (D08). Tests not run.
- 2026-12-05 D03c, D03d, D03e built together (my request: next 5 tasks; D03c to D03e are the tasks left before D04, so D03f and D03g were added instead of padding). `case-catalog.js`: references for problem list, comorbidity, chronic control, care gaps, encounters, case pathway (labs and admissions) and what changed, in V1, V2 and V4 (a pair row lists the records of both conditions; at most 50 per row). Grouped queries gained `ids`. `case-dm-htn.js`: V1 and V2 references for HbA1c (table and bar chart), diabetes and hypertension treatment, screening, metformin safety, complications and blood pressure (table and both bar charts); helper `dr`. `scripts/drill-coverage.js`: the stub now holds procedure records that match the demo screening rules, so care gaps are exercised. Coverage now: 72 covered, 4 partial, 67 gap, 13 not exercised; what is left is the per-case summary tables and data-quality (D04), pathway first problem and drug (D03g), and rows that show an absence. Only `node --check` and the coverage script were run; real SQL on PostgreSQL not run (D03f). Tests not run.
- 2026-12-05 D01, D02, D03a, D03b built together. `scripts/drill-coverage.js` writes `docs/DRILL-COVERAGE.md` and the allowlist (it was run to produce them). Every run result row, point and event now opens; unlinked ones are marked and say why, including V3 / V5. References added for case snapshot, labs and vitals, medication history, medication safety and allergy profile in V1, V2 and V4 (at most 50 per row; per-case summary tables stay unlinked until D04). The engine drops references from V3 / V5 results. D03c split into D03c, D03d, D03e. Existing drill panel test updated. Tests not run; new SQL not tried against a real PostgreSQL.
- 2026-12-05 T12 to T14 built together: presets, Test connection, patient source, six login types, progress bar and error list, advanced search settings with an override check. Secrets are cleared after a fetch starts or when the preset or login type changes (kept after Test connection so Fetch can follow). Private key and headers are text areas masked with CSS, which some browsers may ignore. From reading `security.js`, the `ehr.fetch` and `ehr.test` audit rules keep no body fields. Tests not run; not tried against a real FHIR server.
- 2026-12-05 T10 and T11 built together: Cancel between chunks, import report, Retry failed (password asked again), Download report; "Imported batches" card, default batch name, warning for an existing name. `sendInChunks` gained `only` (retry offsets) and `index` on failures. No batch delete control exists on the page, so none is linked. Tests not run.
- 2026-12-05 T06 to T09 built together: `sendInChunks` and `readResources` in `import-core.js`, new `import-ui.js` (several files, folder, drop, Check files, chunked import with progress). Fixed two failures left by T01 (phone header assertion) and T02 (route missing from the permission POLICY). With the stray files deleted, `npm test` passes. Cancel, report and retry are T10. Not tried against a real PostgreSQL (T15).
- 2026-12-05 T02 to T05 built together (my request): new `import-core.js` (`detectKind`, `parseJsonText`, `toEntries`, `summarize`, `streamLines`, `csvParser`, `streamCsvResources`), served by `server.js` and loaded by the page; the page does not use it yet (T07, T09). CSV choices: Synthea encounter classes become AMB / EMER / IMP; a medication stop date is kept as a note; identical rows get one id. Tests not run.
- 2026-12-05 T01 built: `#hdrSignout` in the header (hidden when signed out or `AUTH_DISABLED`), `signOut()` moved to the base script, Connect "Session" card removed, sign-out test moved to `test/ui-signout.test.js`. Tests not run.
- 2026-12-05 T00: U17 accepts extra classes on `wsfold`; stray files `test/first-run-cases.test.js`, `modules/50-cases.js`, `CHANGES.txt` listed for deletion (nothing else refers to them). With them deleted, `npm test`: 1276 tests, 1233 pass, 0 fail, 43 skipped.
- 2026-12-05 Added drill-down tasks D01 to D12 ("Where did this information come from?"). No app code changed.
- 2026-12-05 Plan written. No app code changed.
