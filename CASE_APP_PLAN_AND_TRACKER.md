# VibeRounds Case Based Clinical Analytics App: Tracker

Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.
Project repo: https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App
Cohort app (read-only reference): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App
Plan background (decisions, architecture, API, LLM policy): `docs/PLAN_REFERENCE.md`. **Do not read it whole**; read only the section in a row's Ref column.

## PROGRESS SNAPSHOT (updated by every "do next")

| Phase | Rows | DONE | Next row |
|-------|------|------|----------|
| A Decide and scaffold | 3 | 3 | (phase done) |
| B Data in and database | 16 | 16 | (phase done) |
| C Explorer and case basket | 15 | 15 | (phase done) |
| D Case engine and analytics | 41 | 18 | D3c3 (D3b3 option (a) approved, waits for D3c4) |
| E Templates | 10 | 0 | E1a |
| F LLM | 19 | 0 | F0 |
| G V3 / V5 enrichment | 7 | 0 | G1a |
| H Multi-case | 4 | 0 | H1 |
| I Hardening and docs | 8 | 0 | I1 |
| J Marketplace / CCIS library | 5 | 0 (LOCKED) |  |
| K Cohort-app links | 2 | 0 (LOCKED) |  |

Last delivered zip: `case-D3c2-2026-12-03.zip`. Repo HEAD when cloned: `ea35f4d` (code for D3c1 is present in it). Cohort pin: `1589e5c`.

## PROGRESS LOG (newest first; one line per delivered row)

| Date | Row | Zip | Result | Tests seen | Pushed commit (YOU fill) |
|------|-----|-----|--------|------------|--------------------------|
| 2026-12-03 | D3c2 | case-D3c2-2026-12-03.zip | `case-catalog.js` (analytic `allergy-profile` V1: `allergyV1`; selftest allows it V1 only), `test/case-allergy.test.js` (new), mode lists in `test/case-catalog.test.js` and `test/case-analytics-routes.test.js` | Full suite 296, PostgreSQL 16, Node 22, TZ=UTC: 295 pass, 0 fail, 1 skip (cohort checkout); in TZ=Asia/Katmandu 1 older `server.test.js` date check fails (also on `ea35f4d`); selftests pass | |
| 2026-12-02 | D3c1 | case-D3c1-2026-12-02.zip | `case-scope.js` (`TEXT_COLS.al`: code, code_system, recorded_date with `{text:true}`; selftest extended), `test/case-scope.test.js` (1 stub + 1 real-DB test, D1d2 test updated for `al`); tracker: D3b3 option (a) recorded, D3b2a/D3b2b row cells repaired | 12 pass in the file on PostgreSQL 16 (incl. 2 real-DB); related set 138 tests, 137 pass, 0 fail, 1 skip (cohort checkout); selftests pass; 5 breakage checks, all caught | |
| 2026-12-02 | D3b2b | case-D3b2b-2026-12-02.zip | `case-catalog.js` (`safetyV4` takes optional `params.supplyDays`, adds `overlap` section), `test/case-med-safety.test.js` (2 new tests) | 12 pass, 1 real-DB test skipped (no database here); related set 124 tests, 109 pass, 0 fail, 15 DB tests skipped; selftests pass; 3 breakage checks caught | |
| 2026-12-02 | D3b2a | case-D3b2a-2026-12-02.zip | `case-catalog.js` (`safetyV4`, `v4` registered for `medication-safety`), `test/case-med-safety.test.js` (3 new V4 tests; V4-refused test removed), mode lists in `test/case-catalog.test.js` and `test/case-analytics-routes.test.js` | 10 pass, 1 real-DB test skipped (no database here); with catalog, routes, medications, run, cache, readiness, scope, problems, comorbidity, permissions, audit, readonly, scaffold, vendor: 122 tests, 107 pass, 0 fail, 15 DB tests skipped; selftests pass; 2 breakage checks caught | |
| 2026-12-02 | (split) | case-D3b2-split-2026-12-02.zip | D3b2 split into D3b2a (V4 pair dates, polypharmacy as of date, no overlap) and D3b2b (optional assumed supply overlap); D3b3 and D9a now need D3b2b; D3b1 row marked DONE (code was already pushed) | n/a | |
| 2026-12-02 | D3b1 | case-D3b1-2026-12-02.zip | `case-catalog.js` (analytic `medication-safety` V1 and V2: `safetyV1`, `safetyV2`, `PAIRS`, `pairsOf`), `test/case-med-safety.test.js` (new), mode lists in `test/case-catalog.test.js` and `test/case-analytics-routes.test.js` | 9 new pass (8 stub + 1 real-DB); with catalog, routes, medications, analytics, run, cache, readiness, case-scope, permissions, audit, readonly, readiness-ui, scaffold, vendor all pass on PostgreSQL 16, Node 22; selftests pass; 7 breakage checks seen (1 survived, test strengthened) | |
| 2026-12-02 | (split) | case-D3b-split-2026-12-02.zip | D3b split into D3b1 (V1 and V2 risky pairs, polypharmacy), D3b2 (V4 from prescribed dates, optional assumed supply), D3b3 (allergy conflicts, needs your choice on a demo allergen to drug mapping); D9a now needs D3b2 (tracker only). Also repaired the D3a1 row (stray TODO cell) | n/a | |
| 2026-12-02 | (split) | case-D3c-split-2026-12-02.zip | D3c split into D3c1 (views `al` code and date, needs your OK), D3c2 (V1), D3c3 (V2), D3c4 (V4), D3c5 (snapshot allergy name fix, needs your OK); D9a now needs D3c4 (tracker only). Found on the demo pack: allergy `substance` is display text, so the snapshot's allergy name lookup by code is always empty | n/a | |
| 2026-12-02 | D3a2 | case-D3a2-2026-12-02.zip | `case-catalog.js` (`medsV4`, `SQL4.rxGaps`; analytic `medication-history` now V1, V2, V4, text columns for V1 and V4; optional `params.supplyDays` 1 to 365 adds an assumed-supply section, off by default), `test/case-medications.test.js` (V4 stub and real-DB tests), mode lists in `test/case-catalog.test.js` and `test/case-analytics-routes.test.js` | 37 pass in the 3 touched files; full suite 277: 276 pass, 1 skip (cohort checkout), PostgreSQL 16, Node 22; selftests pass; 3 breakage checks (gap vs supply edges, as-of edge) caught after 2 first survived and tests were strengthened | |
| 2026-12-02 | D3a1 | case-D3a1-2026-12-02.zip | `case-catalog.js` (analytic `medication-history` V1 and V2: `medsV1`, `medsV2`; `capRows` takes a label; matcher shared with analytic 9; selftest accepts V1+V2 only), `test/case-medications.test.js` (new), `test/case-catalog.test.js` and `test/case-analytics-routes.test.js` (catalog lists it) | 6 new pass (5 stub + 1 real-DB, incl. V1 vs V2 drug agreement on the demo pack); with comorbidity, problems, catalog, analytics, run, cache, routes, case-scope, readiness, cases, explorer-list, readonly, permissions, audit, auth, scaffold, vendor, readiness-ui 148 pass, 1 skip (cohort checkout), PostgreSQL 16, Node 22; selftests pass; 10 breakage checks seen (1 survived, test strengthened) | |
| 2026-12-02 | (split) | case-D3a-split-2026-12-02.zip | D3a split into D3a1 (V1 and V2) and D3a2 (V4, needs your decision on episodes); D3b, D6a and D6b now need D3a2 (tracker only) | n/a | |
| 2026-12-02 | D2b | case-D2b-2026-12-02.zip | `case-catalog.js` (analytic `comorbidity-burden`: `comorbidV1`, `comorbidV2`, `comorbidV4`), `test/case-comorbidity.test.js` (new), `test/case-catalog.test.js` and `test/case-analytics-routes.test.js` (catalog lists it) | 8 new pass (7 stub + 1 real-DB); with problems, catalog, analytics, run, cache, routes, case-scope, readiness, cases, explorer-list, readonly, permissions, audit, auth, scaffold, vendor, readiness-ui 142 pass, 1 skip (cohort checkout), PostgreSQL 16, Node 22; selftests pass; 12 breakage checks seen (11 caught, 1 equivalent); 2 bugs found and fixed while testing (`-0` pair count, negation across "but"); tracker: D1d4 row set DONE (code and log already present) | |
| 2026-12-02 | D2a | case-D2a-2026-12-02.zip | `case-catalog.js` (analytic `problem-list`: `problemsV1`, `problemsV2`, `problemsV4`), `test/case-problems.test.js` (new), `test/case-catalog.test.js` and `test/case-analytics-routes.test.js` (catalog lists it) | 7 new pass (6 stub + 1 real-DB); with analytics, run, cache, routes, catalog, case-scope, readiness, cases, explorer, readonly, permissions, audit, auth, scaffold, vendor, readiness-ui 137 pass, 1 skip (cohort checkout), PostgreSQL 16, Node 22; selftests pass; 16 breakage checks seen (1 survived, test strengthened) | |
| 2026-12-02 | D1d4 | case-D1d4-2026-12-02.zip | `case-catalog.js` (V4 status column on problems and drugs; `text: ['v1','v4']`), `test/case-catalog.test.js` | 2 new stub + 1 real-DB test pass; with analytics, run, cache, routes, case-scope, readiness, cases, explorer, readonly, permissions, audit, auth, scaffold, vendor, readiness-ui 130 pass, 1 skip (cohort checkout), PostgreSQL 16, Node 22; selftests pass; 11 breakage checks seen (2 survived, tests strengthened) | |
| 2026-12-02 | D1d3 | case-D1d3-2026-12-02.zip | `case-catalog.js` (`snapshotV1`, `text: ['v1']`), `case-analytics.js` (analytic `text` flag; engine builds views with `{text}`), `test/case-catalog.test.js`, `test/case-analytics-routes.test.js`, `test/case-readiness.test.js` (V1 now offered) | 5 new stub + 1 real-DB test pass; with analytics, run, cache, routes, case-scope, readiness, cases, explorer-list, explorer-db, readonly, permissions, audit, auth, scaffold, vendor, readiness-ui 128 pass, 1 skip (cohort checkout), PostgreSQL 16, Node 22; selftests pass; 10 breakage checks seen (3 survived, tests strengthened) | |
| 2026-12-02 | D1d2 | case-D1d2-2026-12-02.zip | `case-scope.js` (`TEXT_COLS`, `buildScopedViews` option `text`; selftest extended), `test/case-scope.test.js` | 2 new pass (1 static + 1 real-DB); with case-scope, catalog, analytics, run, cache, routes, readiness, cases, explorer-list, explorer-db, readonly, permissions, audit, auth, scaffold, vendor 114 pass, 1 skip (cohort checkout), PostgreSQL 16, Node 22; selftests pass; 10 breakage checks seen (1 survived, test strengthened) | |
| 2026-12-02 | D1d1 | case-D1d1-2026-12-02.zip | `case-catalog.js` (`snapshotV4`, V4 offered), `test/case-catalog.test.js`, `test/case-analytics-routes.test.js` and `test/case-readiness.test.js` (V4 now offered) | 6 new pass (5 stub + 1 real-DB, plus a boundary check in the DB test); with analytics, run, cache, routes, case-scope, readiness, cases, explorer-list, readonly, permissions, audit, auth, scaffold, vendor 110 pass, 1 skip (cohort checkout), PostgreSQL 16, Node 22; selftests pass; 12 breakage checks seen (2 survived, tests strengthened) | |
| 2026-12-02 | (split) | case-D1d-split-2026-12-02.zip | D1d split into D1d1 (V4 dates), D1d2 (views text columns, needs your OK), D1d3 (V1), D1d4 (V4 status); D2a and D9a now need D1d4 (tracker only) | n/a | |
| 2026-12-02 | C5c | case-C5c-2026-12-02.zip | `index.html` (Case workspace: readiness strip, chips V1 to V5, reasons on hover and click), `test/readiness-ui.test.js` | 8 new pass; with case-snapshot-ui, case-context-ui, case-sets-ui, ui-shell, explorer-ui, permissions, scaffold, case-readiness, vendor 92 pass, 2 skip, Node 22; 9 breakage checks seen (all caught) | |
| 2026-12-02 | C5b | case-C5b-2026-12-02.zip | `cases.js` (`GET /api/cases/:id/readiness`, `buildReadiness`), `explorer.js` (internal `ids` filter), `test/case-readiness.test.js`, `test/permissions.test.js` (matrix entry) | 9 new pass (8 stub + 1 real-DB); with cases, cases-db, explorer-list, explorer-db, permissions, audit, auth, readonly, scaffold, vendor, case-scope, case-catalog, case-analytics-routes 78 pass, 1 skip, PostgreSQL 16, Node 22; selftests pass; 13 breakage checks seen (2 survived, tests strengthened) | |
| 2026-12-02 | D1c3 | case-D1c3-2026-12-02.zip | `case-catalog.js` (new, `--selftest`), `server.js` (registers the catalog at start), `test/case-catalog.test.js`, `test/case-analytics-routes.test.js` (catalog expectation) | 8 new pass (7 stub + 1 real-DB); with case-analytics, run, cache, routes, case-scope, cases, explorer-list, readonly, permissions, audit, auth, scaffold, vendor 95 pass, 1 skip, PostgreSQL 16, Node 22; selftests pass; 13 breakage checks seen (1 survived, test strengthened) | ccaf61b |
| 2026-12-02 | D1c2 | case-D1c2-2026-12-02.zip | `case-analytics.js` (`register`, engine `requireCases`), `server.js` (mount), `security.js` (catalog audit rule; pin recorded), `vendor-pin.json`, `test/case-analytics-routes.test.js`, `test/permissions.test.js` (matrix) | 7 new pass (6 stub + 1 real-DB); matrix, audit, auth, readonly, vendor, scaffold, cases, case-scope, explorer-list, engine tests 87 pass, 1 skip, PostgreSQL 16, Node 22; selftests pass; 21 breakage checks seen (1 equivalent) | 9ac36c4 |
| 2026-12-02 | D1c1 | case-D1c1-2026-12-02.zip | `case-analytics.js` (`createResultCache`, `cacheKey`, engine `cache` option), `test/case-analytics-cache.test.js` | 7 new pass (6 stub + 1 real-DB); with case-analytics, run, case-scope, cases, readonly, permissions, scaffold, vendor 65 pass, 1 skip, PostgreSQL 16, Node 22; 19 breakage checks seen (all caught) | b753d91 |
| 2026-12-02 | (split) | case-D1c-split-2026-12-02.zip | D1c split into D1c1 (cache), D1c2 (catalog and run routes), D1c3 (Case snapshot V2); dependents C5b, D1d, D8a, F1b, F3a, G1a now need D1c3 (tracker only) | n/a | |
| 2026-12-02 | D1b | case-D1b-2026-12-02.zip | `case-analytics.js` (runner: `createEngine`, `EngineError`), `test/case-analytics-run.test.js` | 10 new pass (9 stub + 1 real-DB); with case-analytics, case-scope, cases, explorer-list, readonly, permissions, scaffold, vendor 67 pass, 1 skip, PostgreSQL 16, Node 22; 17 breakage checks seen (1 equivalent) | |
| 2026-12-02 | D1a | case-D1a-2026-12-02.zip | `case-analytics.js` (new, pure, `--selftest`), `test/case-analytics.test.js` | 12 new pass; with case-scope, cases, scaffold, vendor, permissions 45 pass, 1 skip, Node 22; selftests pass; 13 breakage checks seen (1 survived, test added) | |
| 2026-12-02 | C5a | case-C5a-2026-12-02.zip | `index.html` (Case workspace: snapshot header, case picker), `test/case-snapshot-ui.test.js` | 10 new pass; with case-context-ui, case-sets-ui, ui-shell, explorer-ui, explorer-list, permissions, scaffold, import-ui, ehr-ui, synthetic-ui, connect-login 105 pass, Node 22; 25 breakage checks seen (all caught; one test strengthened) | |
| 2026-12-02 | C4c | case-C4c-2026-12-02.zip | `index.html` (Case workspace: context form, `S.caseSet` and `case-set-changed` hook in the basket panel), `test/case-context-ui.test.js` | 9 new pass; with case-sets-ui, ui-shell, explorer-ui, permissions, cases, scaffold, import-ui, ehr-ui, synthetic-ui, connect-login 95 pass, Node 22; 20 breakage checks seen (all caught) | |
| 2026-12-02 | C4b | case-C4b-2026-12-02.zip | `index.html` (Case workspace: basket panel, saved case sets; chip is a keyboard button), `test/case-sets-ui.test.js` | 12 new pass; with ui-shell, explorer-ui, permissions, scaffold, import-ui, ehr-ui, synthetic-ui, connect-login 77 pass, Node 22; 13 breakage checks seen (all caught; one pattern mistyped, redone) | |
| 2026-12-02 | C4a | case-C4a-2026-12-02.zip | `cases.js` (new, `--selftest`), `server.js` (mounts it), `test/cases.test.js`, `test/cases-db.test.js`, `test/permissions.test.js` (matrix entries) | 9 stub + 1 real-DB test pass; safety set with explorer, audit, readonly, auth, case-scope 54 pass, 1 skip, PostgreSQL 16, Node 22; 24 breakage checks seen (1 real survivor, test added) | |
| 2026-12-02 | C3d | case-C3d-2026-12-02.zip | `index.html` (Explorer drawer: SVG timeline, Add to basket, Open as single case), `test/explorer-ui.test.js` | 24 in file pass; with ui-shell, permissions, scaffold, import-ui, ehr-ui, synthetic-ui, connect-login 65 pass, Node 22; 23 breakage checks seen (5 survived: 3 tests added, 2 equivalent) | |
| 2026-12-02 | C3c | case-C3c-2026-12-02.zip | `index.html` (Explorer: preview drawer, 7 record tabs), `test/explorer-ui.test.js` | 16 in file pass; with ui-shell, permissions, scaffold, import-ui, ehr-ui, synthetic-ui, connect-login 57 pass, Node 22; 11 breakage checks seen (3 survived, 2 tests added, 1 equivalent) | |
| 2026-12-02 | C3b | case-C3b-2026-12-02.zip | `index.html` (Explorer: richness bars, mode-fit chips, sort), `test/explorer-ui.test.js` | 10 in file pass; with ui-shell, permissions, scaffold, import-ui, ehr-ui, synthetic-ui, connect-login 51 pass, Node 22; 8 breakage checks seen (one survived, test added) | |
| 2026-12-02 | C3a | case-C3a-2026-12-02.zip | `index.html` (Explorer tab: scope picker, search and filters, paged table), `test/explorer-ui.test.js` | 7 new pass; with ui-shell, permissions, scaffold, import-ui, ehr-ui, synthetic-ui, connect-login 48 pass, Node 22; 7 breakage checks seen (one survived, test added) | |
| 2026-12-02 | C2c | case-C2c-2026-12-02.zip | `explorer.js` (`/api/explorer/patient`), `test/explorer-list.test.js`, `test/explorer-db.test.js`, `test/permissions.test.js` (matrix entry) | 2 new stub + 1 real-DB test pass; whole suite on PostgreSQL 16, Node 22: 111 pass, 1 skip; 11 breakage checks seen (4 needed stronger tests) | |
| 2026-12-02 | C2b | case-C2b-2026-12-02.zip | `explorer.js` (richness, concept/hasDates/hasCodes filters, sort), `test/explorer-list.test.js`, `test/explorer-db.test.js` (new) | 7 stub + 1 real-DB test pass; whole suite on PostgreSQL 16, Node 22: 108 pass, 1 skip (cohort checkout); 10 breakage checks seen (3 survived, tests added) | |
| 2026-12-02 | C2a | case-C2a-2026-12-02.zip | `explorer.js` (new, `--selftest`), `server.js` (mounts it), `test/explorer-list.test.js`, `test/permissions.test.js` (matrix entry) | 6 new pass; with permissions, audit, readonly, auth, scaffold, vendor, case-scope 38 pass, 2 skip, Node 22; selftest passes; 8 breakage checks seen (one survived, test added); no PostgreSQL | |
| 2026-12-02 | C1b | case-C1b-2026-12-02.zip | `case-scope.js` (`buildScopedViews`, `VIEW_ALIASES`; selftest extended), `test/case-scope.test.js` | 3 new pass (8 in file); with scaffold, vendor, permissions, audit 27 pass, 1 skip, Node 22; selftest passes; 7 breakage checks seen (one survived, test added) | |
| 2026-12-02 | C1a | case-C1a-2026-12-02.zip | `case-scope.js` (new, pure, `--selftest`), `test/case-scope.test.js` | 5 new pass (+ scaffold, 11 run), Node 22; selftest passes; agrees with server batch helpers and `case_sets` rules; fuzz; 6 breakage checks seen | |
| 2026-12-02 | B4d5 | case-B4d5-2026-12-02.zip | `index.html` (Import tab: FHIR server form, synthetic-only warning, job progress), `test/ehr-ui.test.js` | 7 new pass; with synthetic-ui, import-ui, ui-shell, connect-login, ehr-attest, ehr-routes 40 pass, Node 22; 8 breakage checks seen (one caught by a hang) |  adc7aa5 |
| 2026-12-02 | B4d4 | case-B4d4-2026-12-02.zip | `knowledge.js` (fetch requires `attested:true`, flusher forwards it), `vendor-pin.json`, `test/ehr-attest.test.js` | 3 new pass (fake HAPI, stub database); with ehr-routes, permissions, vendor, import-ui, synthetic-routes, audit 33 run: 32 pass, 1 skip, Node 22; knowledge selftest passes; 5 breakage checks seen |  5402e07 |
| 2026-12-02 | B4d3 | case-B4d3-2026-12-02.zip | `server.js` (mounts `/api/ehr/*`, `port` option, fetch behind import password), `security.js` (data:import rule), `vendor-pin.json`, `test/ehr-routes.test.js`, `test/permissions.test.js` | 5 new pass; matrix, audit, auth, vendor, import-ui, synthetic-routes pass (33 run: 32 pass, 1 skip), Node 22; knowledge and security selftests pass; 3 breakage checks seen |  f72b972 |
| 2026-12-02 | B4d2 | case-B4d2-2026-12-02.zip | `index.html` (Import tab: synthetic generator, demo pack, import of held data), `test/synthetic-ui.test.js` | 7 new pass; with import-ui, ui-shell, connect-login, synthetic-routes, permissions 33 pass, Node 22; 6 breakage checks seen |  9c96bd5 |
| 2026-12-02 | B4d1 | case-B4d1-2026-12-02.zip | `server.js` (3 synthetic routes), `security.js` (data:import rule, audit rule), `vendor-pin.json`, `test/synthetic-routes.test.js`, `test/permissions.test.js` | 5 new pass; permission matrix, audit, vendor, auth pass (22 run: 21 pass, 1 skip), Node 22; 4 breakage checks seen; no PostgreSQL needed |  ef4c6eb |
| 2026-12-02 | (split) | | B4d split into B4d1 to B4d5 (tracker only): server lacks synthetic and EHR routes, so one row was too big | n/a | |
| 2026-12-02 | B4c | case-B4c-2026-12-02.zip | `server.js` (attestation check), `index.html` (Import section), `test/import-ui.test.js`, `test/server.test.js` (DB tests send `attested:true`) | 6 new pass; whole suite 57 pass, 9 skip (no PostgreSQL, cohort checkout), Node 22; 6 breakage checks seen; DB tests not run here |  b145385 |
| 2026-12-02 | B4b | case-B4b-2026-12-02.zip | `login.html`, `index.html` (Connect section, `api()` 401 fix), `test/connect-login.test.js`, `test/ui-shell.test.js` | 7 new pass; whole suite 51 pass, 9 skip (no PostgreSQL, cohort checkout), Node 22; 6 breakage checks seen |  c6fe927 |
| 2026-12-02 | B4a | case-B4a-2026-12-02.zip | `index.html` (shell), `test/ui-shell.test.js` | 5 of 5 new pass; with scaffold, auth, permissions, audit tests 20 pass, Node 22; 5 breakage checks seen |  f324f49 |
| 2026-12-02 | B3c | case-B3c-2026-12-02.zip | `demo-pack.js` (+ `--selftest`), `test/demo-pack.test.js` | 5 of 5 new pass; with scaffold, vendor, profile tests 25 pass, 1 skip (cohort checkout), Node 22; 4 breakage checks seen |  79aebff |
| 2026-12-02 | B3b | case-B3b-2026-12-02.zip | `synthetic.js` (profiles `text-only`, `inpatient`, `no-dates`; sparse med recount fix), `vendor-pin.json`, `test/synthetic-profiles.test.js` | 7 of 7 profile tests pass; with vendor tests 14 pass, 1 skip (cohort checkout), Node 22; 4 breakage checks seen |  4e28bc7 |
| 2026-12-02 | B3a | case-B3a-2026-12-02.zip | `synthetic.js` (profiles `rich-chronic`, `sparse`), `vendor-pin.json`, `test/synthetic-profiles.test.js` | 4 of 4 new pass; vendor + synthetic selftest pass (11 pass, 1 skip cohort checkout), Node 22; 3 breakage checks seen | 33fb2df |
| 2026-12-02 | B2d | case-B2d-2026-12-02.zip | `security.js` (data:import, data:delete route permissions), `vendor-pin.json`, `test/permissions.test.js` | 3 of 3 new pass; whole suite 35 pass, 1 skip (cohort checkout), Node 22, PostgreSQL 16; 5 breakage checks seen | 77b01e8 |
| 2026-12-02 | B2c | case-B2c-2026-12-02.zip | `server.js` (read-only pool, fail-closed `REQUIRE_READONLY`, `lockReadonlyRole`, role check at start), `db-readonly.sql` (+llm_consent, case_sets), `vendor-pin.json`, `test/readonly.test.js` | 3 of 3 new pass; whole suite 32 pass, 1 skip (cohort checkout) on Node 22, PostgreSQL 16; 3 breakage checks seen (first attempt was too weak, test fixed) | 16ba42c |
| 2026-12-02 | B2b | case-B2b-2026-12-02.zip | `server.js` mounts audit before auth; `security.js` case/phi/llm rules and `caserun` capture; `vendor-pin.json`; `test/audit.test.js` | 3 of 3 new pass; vendor, scaffold, server pass (16 pass, 8 DB tests skipped, no PostgreSQL); `security.js --selftest` passes; 3 breakage checks seen | 78e2d29 |
| 2026-12-02 | B2a | case-B2a-2026-12-02.zip | `server.js` mounts the sign-in gate before the import gate; `test/auth.test.js`; `test/server.test.js` runs with `AUTH_DISABLED` | 3 of 3 new pass; scaffold and server tests pass (9 pass, 7 DB tests skipped, no PostgreSQL); 3 breakage checks seen | 1d14222 |
| 2026-12-02 | (audit) | | Tracker re-chunked for free-plan limits: 39 open rows became 96 small rows; plan background moved to `docs/PLAN_REFERENCE.md`; protocol tightened; F0 stub row added before F1 | n/a | 63dae4f |
| 2026-12-02 | B1 | case-B1-2026-12-02.zip | `server.js` (schema, `/api/init-schema`, `/api/import-fhir`, `/api/db-overview`, batch and group delete), `test/server.test.js` | 24 of 24 pass (Node 22, PostgreSQL 16, cohort checkout set); 3 breakage checks seen | 3c97a9e |
| 2026-12-02 | A3 | case-A3-2026-12-02.zip | `scripts/sync-from-cohort.js`, 5 modules vendored at cohort 1589e5c, `vendor-pin.json`, staleness test | 14 of 14 pass (Node 22); 3 breakage checks seen; vendored selftests pass | 0987d1a |
| 2026-12-02 | A2 | case-A2-2026-12-02.zip | Scaffold: package.json, lockfile, .env.example, README, CI, scaffold test | 6 of 6 pass (Node 22); 3 breakage checks seen | cbba267 |
| 2026-12-02 | A1 | case-A1-2026-12-02.zip | `DECISIONS.md` written (CD-1 to CD-11 accepted, 6 answers) | docs only, no tests | 06ba3ce |
| 2026-12-02 | (plan) | | Section 3 answered (defaults; owner Avinash; de-identified, ethical, legal data only); CD-11 added | n/a | |
| 2026-12-02 | (plan) | | Plan and tracker created; project repo has LICENSE only | n/a | |

## PROTOCOL (instructions for Claude; built for small free-plan sessions)

Trigger phrase: **"do next"**. One row per session. A row is one chunk.

**Chunk size guard (a row must fit all of these, else split it before building):**
- at most about 250 changed lines of source and 120 lines of test;
- at most 2 source files touched plus 1 test file;
- at most one UI section (about 250 lines of `index.html`) and no more than one new endpoint family;
- reads at most about 400 lines of other files, always via `grep -n` then `sed -n`;
- no exploring beyond the row; no refactors of finished rows.

**Steps**
1. **Refresh**: `git clone --depth 1` the project repo. Clone the cohort repo only if the row's Notes name a cohort file. If a clone fails, stop and say so. Check that the last commit matches the snapshot line; if not, say what differs and ask.
2. **Read** this tracker (it is small), then only the row's Ref section: `sed -n '/^## 7\./,/^## 8\./p' docs/PLAN_REFERENCE.md`. Never read `index.html` or cohort `analytics.js`/`evidence.js` whole. For `index.html` use `grep -n "BEGIN:" index.html` and edit only inside the named section markers with `str_replace`.
3. **Pick** the first row in table order with status `TODO` whose Needs are all `DONE` (a Needs list with a later row, such as C5b needing D1c3, means skip it until then). `LOCKED` phases wait for "start phase X". Rows marked (YOU) are mine; never mark them `DONE`.
4. **Size check**: if the row will not fit the guard, stop, add split rows (`D3a1`, `D3a2`), update the tracker only, and deliver that. Do not half-build.
5. **Conventions**: single-file modules, `--selftest` per module, parameterised SQL only, scoped views only, every route audited and permission-checked, no new dependency without my OK, no `localStorage` for patient data, no invented clinical content (CD-8). Never weaken a safeguard (consent gate, read-only role, case scoping, audit, de-identification defaults).
6. **Verify lightly**: run only the new or edited tests plus the safety tests the row names, not the whole suite unless the row says so. LLM is never called in tests (stub F0). Never claim a pass that was not seen.
7. **Deliver** one zip `case-<id>-<date>.zip` of repo-relative new/changed files only, with this tracker updated: row `DONE` with date and ONE line of notes (200 characters max), snapshot counts and next row, one new log line. Include `DECISIONS.md` or `docs/PLAN_REFERENCE.md` only if changed. Show `unzip -l`. Summary 2 to 4 sentences, then: "Extract at the repo root, commit, push."
8. **Keep replies short**: no recap of finished work, no long code echo in chat; the zip is the deliverable.
9. After each zip I extract, `git add -A && git commit -m "case-<id>" && git push`, and I note the commit hash. One row in flight at a time.
10. Attach the latest tracker when you say "do next"; if none, the repo copy is used.

Other commands: `status` (snapshot and next row only, builds nothing), `redo <id>`, `skip <id>`, `split <id>`, `start phase <X>`, `done <id>`, `do next x2` (only when the next two rows are both tiny: docs, test-only or a few lines).

## STATUS LEGEND

`TODO` | `IN PROGRESS` | `DONE` | `BLOCKED` | `SKIPPED` | `SPLIT` | `LOCKED`

## BUILD ORDER

`A` scaffold, `B` data in, `C` Explorer and basket, `D` engine and analytics, `E` templates, `F` LLM, `G` enrichment, `H` multi-case, `I` hardening, `J` marketplace (LOCKED), `K` cohort links (LOCKED). Acceptance for v1 (A to I): `docs/PLAN_REFERENCE.md` section 14.

## PHASE A: Decide and scaffold

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| A1 |  | Write `DECISIONS.md` with CD-1 to CD-11 and your answers. | DONE | 2026-12-02 |  | `DECISIONS.md` generated (11 decisions, 6 answers), ACCEPTED. |
| A2 | A1 | Repo scaffold: package.json, .gitignore, .env.example, README stub, CI. | DONE | 2026-12-02 |  | 6-case test pass. `node --test` with no path (Node 22). |
| A3 | A2 | `scripts/sync-from-cohort.js`, 5 vendored modules at pinned commit, staleness test. | DONE | 2026-12-02 |  | Pinned cohort 1589e5c. `--accept-local` records edits. |

## PHASE B: Data in and database

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| B1 | A3 | `server.js`: schema, init, import-fhir, db-overview, batch delete. | DONE | 2026-12-02 |  | 24 tests. Import password fails closed. Max batch name 30 chars. |
| B2a | B1 | Mount sign-in, sessions and roles from `security.js` in `createApp()`; protect existing routes; `AUTH_DISABLED` dev flag. Test: 401 without login, 200 with. | DONE | 2026-12-02 | §11 protocol, cohort README safeguards | `createApp` mounts auth first (`authStore` for tests); 3 new tests pass, 3 breakage fails seen. `/login` page file arrives in B4b. 7 DB tests skipped here (no PG). |
| B2b | B2a | Audit wiring: add action names `case.*`, `phi.*`, `llm.*`; audit existing routes (import, delete). Test: audit rows written, chain verifies. | DONE | 2026-12-02 | §6, §9.2 | Audit mounted first in `createApp` (`auditStore` for tests); case/phi/llm rules in `security.js` (accepted local edit). llm.js must record `llm.case_data_sent` itself (F2c). 3 tests, 3 breakage fails. |
| B2c | B2b | Read-only connection: `DATABASE_READONLY_URL`, `REQUIRE_READONLY`; add `llm_consent` to `db-readonly.sql` REVOKE (`--accept-local`). Test: read-only pool rejects INSERT. | DONE | 2026-12-02 | §6, §10 | `app.locals.readonly.pool` for generated SQL; fails closed if required. `lockReadonlyRole` runs at start and after init-schema (new tables are readable by default). case_sets also revoked. |
| B2d | B2b, B2c | Permission-matrix test: every route x role (anon, viewer, analyst, admin) returns the expected status. Test only, fix gaps found. | DONE | 2026-12-02 | | Test lists every route (new route without an entry fails). Gap fixed: reviewer could import and delete; now `data:import` and `data:delete` need admin. Roles tested: anon, no-permission, reviewer, admin. |
| B3a | B1 | `synthetic.js`: add `profile` option plumbing and profiles `rich-chronic`, `sparse`. Default output must be byte-identical to today (test). | DONE | 2026-12-02 | §4, §5 | `opts.profile` gives option defaults (explicit opts win); `sparse` trims 65% of non-Patient records, recounts stats. Unknown profile throws. Default hash pinned in test. |
| B3b | B3a | `synthetic.js`: profiles `text-only` (narrative, no codes), `inpatient`, `no-dates`. | DONE | 2026-12-02 | §5 | text-only also turns allergy reaction codes to text. no-dates keeps birthDate. Also fixed B3a bug: sparse recounted MedicationRequest, not MedicationStatement. |
| B3c | B3b | Demo case pack: 6 named deterministic synthetic patients (one per profile), fixed seed, determinism test (same bundle twice). | DONE | 2026-12-02 | | New `demo-pack.js` (`buildDemoPack()`): pinned seeds `demo-<profile>-N`, fixed end date 2026-01-01, aliases `Demo Case 1..6`. Not vendored. |
| B4a | B1 | **UI shell**: `index.html` with header (db badge, user, mode selector, basket chip placeholder), tab bar, empty tab sections wrapped in `<!-- BEGIN:name -->` / `<!-- END:name -->` markers, shared CSS and a tiny `api()` helper. No features. | DONE | 2026-12-02 | §8, §1 | 11 tabs, markers per tab, `api()`, `showTab`, `setBasket`, `setLlmBadge`; in-memory state, no storage. Tested without jsdom (B4b needs your OK to add it). |
| B4b | B4a, B2a | Connect tab + sign-in screen: init-schema button, db-overview display, login form. jsdom test (**needs your OK: new dev dependency `jsdom`**; else vm-based test like B4a). | DONE | 2026-12-02 | §8 | `login.html` + Connect section; vm tests, no jsdom added. Fixed B4a bug: `api()` sent every 401 to /login; now only `AUTH_REQUIRED`. Import password stays in page, cleared after use. |
| B4c | B4b | Import tab part 1: JSON bundle and NDJSON file import, data-use notice and attestation checkbox; **server also rejects import without `attested:true`** (CD-11). Test both. | DONE | 2026-12-02 | §2 CD-11 | Server 400 `ATTESTATION_REQUIRED` (strict `=== true`, after validation, before DB). DB tests in `server.test.js` now send `attested:true`: edited blind, run them with PostgreSQL. |
| B4d | B4c, B3c | (split 2026-12-02: server has no synthetic route and does not mount the EHR/HAPI routes; two endpoint families plus two UI parts exceed the guard) | SPLIT | 2026-12-02 | §8 | Replaced by B4d1 to B4d5. |
| B4d1 | B4c, B3c | Server: `GET /api/synthetic/profiles`, `POST /api/synthetic/generate` (`profile`, `count` max 200, `seed`, `years`; returns bundle + summary, no database write) and `POST /api/synthetic/demo-pack` (returns `buildDemoPack()`); permission `data:import` in `security.js` (`--accept-local`); audit rule; add both routes to the permission-matrix test. Test. | DONE | 2026-12-02 | §8 | Routes under `data:import`, audited (`synthetic.generate`, `synthetic.demo_pack`); no DB write; seed max 60 chars. Import still via `/api/import-fhir` with attestation. |
| B4d2 | B4d1 | Import tab part 2a (UI): synthetic generator controls (profile, count, seed, years), Generate then Import with the same attestation gate, and a Demo pack button. vm test. | DONE | 2026-12-02 | §8 | Generated data held in page memory only; reuses the shared tick, batch name and password; password cleared and data dropped after import. Demo pack lists its 6 cases. |
| B4d3 | B4c | Server: mount the cohort EHR routes (`knowledge.js` `register`, the `/api/ehr/*` family) in `createApp` with `EHR_BASE_URL`, loopback import token; permission `data:import` for `/api/ehr/fetch` and `/api/ehr/test`; add to the permission-matrix test. Test. | DONE | 2026-12-02 | §8 | `knowledge.js` `fhirConnect` mounted. `/api/ehr/fetch` also behind IMPORT_PASSWORD (loopback import skips it). `createApp({port})`. Token plumbing is tested in B4d4 (fake HAPI). |
| B4d4 | B4d3 | Attestation plumbing for HAPI fetch: `/api/ehr/fetch` requires `attested:true` and the flusher (`knowledge.js` ~line 1284) forwards it to `/api/import-fhir` (`--accept-local`). Test with a fake HAPI server. | DONE | 2026-12-02 | §2 CD-11 | Fetch 400 `ATTESTATION_REQUIRED` (strict `=== true`) before any server contact; flusher sends `attested` from the job. Fake HAPI test also proves token and port plumbing. |
| B4d5 | B4d4, B4d2 | Import tab part 2b (UI): HAPI fetch form (server URL from `/api/ehr/info`, patient count, resources), synthetic-only warning, attestation gate, job progress. vm test. | DONE | 2026-12-02 | §8 | URL, patients (max from `/api/ehr/info`), resource boxes; shared tick, batch, password (cleared at start); polls job, Cancel; extra warning for a non-default server. |

## PHASE C: Explorer and case basket

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| C1a | B1 | `case-scope.js` (pure): case key format, basket validation (1 to 20, same batch scope), orphan detection; `--selftest`. | DONE | 2026-12-02 | §2 CD-1, §4 | Case key `<batch:x or group:x>/<FHIR id>` (id: letters, digits, - . only, max 64). `validateBasket`, `basketFromSet`, `findOrphans`; same scope rules as server. |
| C1b | C1a | `case-scope.js`: scoped-view builder for `p dx ob rx pr en al im ref` restricted to patient ids; parameterised only; selftest with injection-style ids. | DONE | 2026-12-02 | §4 | `buildScopedViews(scope, suffixes, ids, {aliases})` gives a WITH clause plus `params[0]` (ids, one `$1`); no `json_content`; `ref` unfiltered. Not run on PostgreSQL here. |
| C2a | C1b, B2a | `explorer.js`: `/api/explorer/patients` with scope, text/gender/age filters, pagination; audited `phi.*` read. Basic columns only. | DONE | 2026-12-02 | §8.1, §10 | `GET /api/explorer/patients` (batchId or batchGroup, q, gender, ageMin/Max, limit max 200); read-only pool; age only, no birth date; audit `phi.list`. Not run on PostgreSQL here. |
| C2b | C2a | `explorer.js`: per-patient richness counts (conditions, meds, labs, encounters, allergies), date range, coded/dated/narrative %, mode-fit chip; concept, has-dates, has-codes filters. | DONE | 2026-12-02 | §5, §8.1 | Counts per domain, date range, coded/dated/narrative % and `modeFit` {v1,v2,v4}; filters `concept`, `hasDates`, `hasCodes`; `sort=richness`. Checked on real PostgreSQL 16. |
| C2c | C2a | `explorer.js`: `/api/explorer/patient` full record by domain plus ordered timeline; audited. | DONE | 2026-12-02 | §8.1 | `GET /api/explorer/patient` (id, batchId or batchGroup, optional batch): 7 domains, ordered timeline, undated counts; 409 if id in several batches; no name, birth date or raw FHIR; flags from source only. |
| C3a | C2a, B4a | Explorer UI part 1: scope picker, search and filters, paged result table. jsdom test. | DONE | 2026-12-02 | §8.1 | Scope from `/api/db-overview`; filters sent only when filled; 25 per page; rows built with textContent. fake-DOM test, no jsdom added. Not run against a live server. |
| C3b | C3a, C2b | Explorer UI part 2: richness bars and mode-fit chip in the table; sort by richness. | DONE | 2026-12-02 | §8.1 | 5 bars per row scaled to the page max, tooltip with counts; V1/V2/V4 chips (struck through when off); sort select. Date range and coded/dated % not shown yet. |
| C3c | C3b, C2c | Explorer UI part 3: preview drawer with record tabs (all 7 domains). | DONE | 2026-12-02 | §8.1 | Row click or Enter opens drawer via `/api/explorer/patient`; 7 tabs with counts; text only; stale replies dropped; truncation note. Timeline and basket buttons come in C3d. |
| C3d | C3c | Explorer UI part 4: drawer timeline (plain SVG), **Add to basket** and **Open as single case** buttons feeding the header chip (in-memory state). | DONE | 2026-12-02 | §8.1 | SVG lane per type, dated only, undated counted in a note. Basket = case-key strings in `S.basket`; client mirrors max 20, one scope, no repeats. Server rules arrive in C4a. |
| C4a | C1a, B2a | `/api/cases` CRUD on `case_sets` (validate via `case-scope.js`, owner-scoped, audited `case.*`). Test. | DONE | 2026-12-02 | §6, §10 | Body: name, keys (or scope+patientIds), context (reason, focusConcepts, indexEvent, window, asOf, mode). Owner-only (404 else), ids must exist, max 200 sets each. GET :id returns orphans. |
| C4b | C4a, C3d | Basket chip UI and save/load/rename/delete case set. | DONE | 2026-12-02 | §8 | Basket panel in Case workspace (chip opens it): remove, clear, save, update, load with orphan warning, inline rename, two-step delete. Fires `case-set-loaded`. In memory. No live server run. |
| C4c | C4b | Case context form (reason, focus concepts, index event, window, as-of, mode) saved in `case_sets.context`; mode selector wired. | DONE | 2026-12-02 | §2 CD-1, §8.2 | Context form in Case workspace: reason, concepts, index event, window (daysBefore/After), as-of; saved by PUT with the loaded set. Mode saved and restored. Adds S.caseSet. No live server run. |
| C5a | C4c, C2c | Case snapshot header UI (age, sex, key problems, active drugs, allergies, date range) from explorer data. | DONE | 2026-12-02 | §8.2 | Snapshot at top of Case workspace: age, sex, active problems and drugs (source status only, noted when none), allergies, date range; case picker. One audited read per case. No live server run. |
| C5b | C4c, D1c3 | `/api/cases/:id/readiness`: per mode, which catalog analytics can run and the reason when not; no full run. | DONE | 2026-12-02 | §5, §10 | `GET /api/cases/:id/readiness` in `cases.js` (`buildReadiness`); fit per mode from richness flags (explorer SQL, internal `ids` filter). Reasons grouped; orphans listed, not counted. No V3/V5 yet. |
| C5c | C5b, C5a | Readiness strip UI with hover reasons. | DONE | 2026-12-02 | §8.2 | Strip under the context form for the loaded set: chips V1 to V5 (V3, V5 "later"), reasons on hover and click, Refresh, orphans noted. Shows the saved set, not unsaved basket edits. No live server run. |

## PHASE D: Case engine and analytics

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| D1a | C1b | `case-analytics.js` part 1 (pure): Provider contract, `Result` shape validator, `FN` mode map, mode parsing (default V2, unknown mode 400); selftest. | DONE | 2026-12-02 | §7, §5 | V3/V5 listed but refused (400) until phase G; no mode means V2. Validators for Provider, analytic and Result; templates must declare egress none, LLM never none. Not wired to a route yet. |
| D1b | D1a | `case-analytics.js` part 2: scoped-view CTE runner on read-only connection, 60 s timeout, `run()` dispatch with a dummy analytic; test. | DONE | 2026-12-02 | §4, §7 | `createEngine({getPool,timeoutMs})`: one READ ONLY transaction per run, scoped views, `ctx.query` one SELECT, 60 s budget, always ROLLBACK, errors 400/404/504/500. No route yet; dummy analytic in test |
| D1c | D1b | (split 2026-12-02: cache, a route family with permission/audit/matrix test, and a first analytic file are three concerns; more than 2 source files) | SPLIT | 2026-12-02 | §5.1 row 1, §10 | Replaced by D1c1 to D1c3. |
| D1c1 | D1b | `case-analytics.js` part 3 (pure): result cache `createResultCache({max,ttlMs})` keyed by sorted case ids + scope + mode + params + as-of + enrichment version + a data stamp; `createEngine({cache})` uses it on `run`; results held in memory only, never written to disk. Test. | DONE | 2026-12-02 | §5.1, §10 | LRU+TTL in-memory cache; key = sorted cases, scope, mode, params, as-of, enrich version, data stamp (row counts read in the run's own transaction). `refresh` bypasses. Run results now carry `cached`. |
| D1c2 | D1c1, B2b | `/api/case-analytics/catalog` (GET: id, title, modes) and `/api/case-analytics/run` (POST: id, mode, args, cases, context; owner-checked basket, 400/404/504 from `EngineError`), registered from `case-analytics.js`, mounted in `server.js`; `security.js` permission (`case:run`) and audit (`case.run`) rules; add both routes to the permission-matrix test. Test. | DONE | 2026-12-02 | §10, §6 | Catalog and run routes; body {id, cases (keys), mode, args, context}. No new permission (app:access, as Explorer); no owner check (keys, not sets). Every patient must exist (404). Audit case.run. |
| D1c3 | D1c2 | `case-catalog.js` (new): analytic 1 **Case snapshot** V2 (age, sex, coded problems, drugs, allergies) registered into the engine at start; test with the stub pool plus one real-database check on the demo pack. | DONE | 2026-12-02 | §5.1 row 1 | `case-catalog.js` (`ANALYTICS`, `registerAll`), mounted in `server.js`. Snapshot V2: per-case overview, coded problems and drugs with demo names, allergies; no dates. V1/V4 refused until D1d. |
| D1d | D1c3 | (split 2026-12-02: the scoped views have no `json_content`, so V1 narrative text and active/resolved status cannot be read; a views change plus two analytic versions exceed the guard) | SPLIT | 2026-12-02 | §5.1 row 1, §4 | Replaced by D1d1 to D1d4. |
| D1d1 | D1c3 | Case snapshot V4 from the views as they are: codes with first and last recorded date up to the as-of date, records after as-of left out and counted in a note, undated counted. No active/resolved yet. Test. | DONE | 2026-12-02 | §5.1 row 1 | `snapshotV4` in `case-catalog.js`: codes with first/last date, inclusive as-of cut, after-as-of and undated counted, last encounter. No status; allergies undated. |
| D1d2 | D1c3 | **(YOU: OK needed)** `case-scope.js` views gain derived text columns only (display name, clinical status, narrative cut to 400 characters, tags removed), never `json_content` itself; reads go through the audited read-only pool. Selftest and test. | DONE | 2026-12-02 | §4, §10 | `case-scope.js`: opt-in `{text:true}` adds display, status, note (400 chars, tags stripped) to dx and rx only; default views unchanged. Engine passes the option in D1d3. OK given by you. |
| D1d3 | D1d2, D1d1 | Case snapshot V1: age, sex, problems, drugs and allergies named in text, from the new columns; V1 notes say it reads text only. `case-analytics.js` engine: an analytic with `text: true` gets views built with `{text:true}`. Test. | DONE | 2026-12-02 | §5.1 row 1 | `snapshotV1`: name else narrative (120 chars), no codes or dates, no-text records counted. Analytic `text` is true or a list of modes; snapshot uses `['v1']`, D1d4 adds `'v4'`. |
| D1d4 | D1d3 | Case snapshot V4 gains active/resolved status as of the date (from the new status column). Set the analytic `text` list to `['v1', 'v4']`. Test. | DONE | 2026-12-02 | §5.1 row 1 | Status as stored for records in the as-of window (active wins); `text: ['v1','v4']`. Row status fixed in D2b (code and log line were already pushed). |
| D2a | D1d4 | Analytic 2 Problem list and chronology (V1, V2, V4). | DONE | 2026-12-02 | §5.1 | `problem-list` in `case-catalog.js`. V4 table ordered by first recorded date (undated last), status, days to as-of; no drawn timeline yet (D8c). Later analytics can reuse its helpers. |
| D2b | D2a | Analytic 9 Comorbidity and burden (V1, V2, V4). | DONE | 2026-12-02 | §5.1 | `comorbidity-burden`: chronic = demo dictionary flag (CD-8); V1 words + negation, V2 codes and pairs, V4 accrual order and gaps. Burden is a plain count, no score. |
| D3a | D2a | (split 2026-12-02: a medication record has one date only (`prescribed_date`), no stop date, period or days supply, and the dictionary has no drug class; start/stop episodes, overlaps and class cannot be read, so V4 needs a decision and V1/V2 are separate chunks) | SPLIT | 2026-12-02 | §5.1 | Replaced by D3a1 and D3a2. |
| D3a1 | D2a | Analytic 3 Medication history, V1 and V2: V1 drugs named in text (dictionary words, simple negation as in D2b), V2 coded drugs with demo names and record counts. **No drug class** (not in the dictionary; CD-8). Test. | DONE | 2026-12-02 | §5.1 | `medication-history` V1 and V2 in `case-catalog.js`: demo-dictionary words with negation, coded drugs with demo names. No class, dates or episodes. Shared `capRows` label and matcher. |
| D3a2 | D3a1 | **(YOU decided: assumed supply, off by default)** Medication history V4 from prescription dates only: per drug first/last prescribed, records, gaps between consecutive records, stored status, cut at as-of. Optional `params.supplyDays` (assumption) adds episodes. Test. | DONE | 2026-12-02 | §5.1 | V4 per drug from prescribed dates; stop dates not in data. `params.supplyDays` 1-365, off by default, adds episodes, early renewals, assumed end, covered at as-of. No drug class. |
| D3b | D3a2 | (split 2026-12-02: risky pairs exist in `terminology.js` (`RISKY_PAIRS`), but pairs overlapping in time need stop dates the data lacks (prescribed date only, as in D3a2), and allergy vs drug conflicts need an allergen to drug mapping the demo dictionary lacks (CD-8) plus the D3c1 allergy columns; one row exceeds the guard) | SPLIT | 2026-12-02 | §5.1 row 7 | Replaced by D3b1 to D3b3. |
| D3b1 | D3a1, D2b | Analytic 7 Medication safety, V1 and V2: polypharmacy count (distinct drugs) and risky pairs from `RISKY_PAIRS` (drug keys mapped through `MEDICATIONS` to words and codes). V1 from text (dictionary words, simple negation as in D3a1), V2 from codes with demo names and the pair note. Allergy conflicts not offered yet; say so in the notes. Test. | DONE | 2026-12-02 | §5.1 row 7, §2 CD-8 | `safetyV1`, `safetyV2`, `PAIRS`, `pairsOf` in `case-catalog.js`; no allergy conflicts yet (D3b3). Row status fixed in the D3b2 split (code and log line already pushed). |
| D3b2 | D3b1, D3a2 | (split 2026-12-02: V4 pair dates plus the optional assumed-overlap are two concerns; kept small for free-plan sessions) | SPLIT | 2026-12-02 | §5.1 row 7 | Replaced by D3b2a and D3b2b. |
| D3b2a | D3b1, D3a2 | Medication safety V4 core, prescribed dates only: per risky pair, first and last prescribed date of each drug (as-of cut; after-as-of and undated counted), both drugs recorded on or before as-of, days between first records; polypharmacy count as of the date. No overlap claimed (no stop dates). Add `v4: safetyV4` and `text` list. Test. | DONE | 2026-12-02 | §5.1 row 7 | `safetyV4` in `case-catalog.js`: dated pairs with first/last dates, days between first records, polypharmacy as of date; no overlap claimed. Undated-only pairs counted apart. |
| D3b2b | D3b2a | Medication safety V4 optional `params.supplyDays` (same assumption as D3a2, off by default): adds an assumed-overlap section per risky pair (assumed end of each drug, overlap days at most, labelled ASSUMPTION). Test. | DONE | 2026-12-02 | §5.1 row 7 | `params.supplyDays` adds `overlap` section to `safetyV4`: assumed end per drug, cut at as-of, overlap days at most (0 if apart). Off by default; same 1-365 check. |
| D3b3 | D3b2b, D3c4 | **(YOU: decision needed)** Allergy vs drug conflicts (V2) and drug started after allergy recorded (V4). The demo dictionary has no allergen to drug mapping, and adding one is new clinical content (CD-8). Choose (a) add a small labelled demo mapping to `terminology.js`, then build both with the D3c1 allergy code and date columns, or (b) say `skip D3b3`. Test. | TODO |  | §5.1 row 7, §2 CD-8 | **You chose (a) 2026-12-02**: small labelled demo mapping in `terminology.js`. Build after D3c4 (needs D3c4 DONE). |
| D3c | D2a | (split 2026-12-02: the allergy view has only substance (display text), reaction and severity; no code and no date, so V2 cannot read codes and V4 cannot read recorded dates. The snapshot also looks allergy names up by code, but substance holds display text) | SPLIT | 2026-12-02 | §5.1 | Replaced by D3c1 to D3c5. Real demo data: substance `Shellfish`; code 735029006 and recordedDate exist only in `json_content`. |
| D3c1 | D2a | **(YOU: OK given)** `case-scope.js`: the `al` view gains derived columns `code`, `code_system`, `recorded_date` (first coding of the allergy code; `recordedDate`) from fixed expressions over `json_content`, never `json_content` itself, as dx does for its columns. Selftest and test. | DONE | 2026-12-02 | §4, §10 | With `{text:true}` only. code cut 50, system 255; recorded_date is YYYY-MM-DD text (null if not date-like). Engine needs `text` on analytics that read them (D3c2+ sets it per mode). |
| D3c2 | D2a | Analytic 8 Allergy profile, V1: allergens named in text (dictionary words searched in `substance`, simple negation as in D2b), reaction and severity as stored, other text listed. Test. | DONE | 2026-12-03 | §5.1 | `allergy-profile` V1 in `case-catalog.js` (`allergyV1`): whole-word allergen match, negation, other text listed; no new view columns. Tests pass (TZ=UTC). |
| D3c3 | D3c1, D3c2 | Allergy profile V2: allergen codes with demo names, reaction, severity, record counts; no dates. Test. | TODO |  | §5.1 |  |
| D3c4 | D3c3 | Allergy profile V4: recorded date per allergen (as-of cut, undated counted), order of recording. Relation to later prescriptions is left to D3b: it needs an allergen to drug mapping the demo dictionary does not have (CD-8). Test. | TODO |  | §5.1 | Say this in the notes |
| D3c5 | D3c1 | **(YOU: OK to change finished rows D1c3 and D1d1)** Case snapshot allergies in V2 and V4: name from the new code column. Finding: the lookup used display text as a key, so the demo name is always empty on real data; the stub test passed because it fed a code. Test on the demo pack. | TODO |  | §5.1 row 1 | Bug fix, not a refactor |
| D4a | D2a | Analytic 4 Lab and vital trends (V1, V2, V4). | TODO |  | §5.1 |  |
| D4b | D4a | Analytic 5 Chronic disease control (V1, V2, V4); demo thresholds `enabled:false` (CD-8). | TODO |  | §2 CD-8, §5.1 |  |
| D5a | D2a | Analytic 6 Encounter history (V1, V2, V4). | TODO |  | §5.1 |  |
| D5b | D2a | Analytic 10 Care gaps and screening (V1, V2, V4). | TODO |  | §5.1 |  |
| D6a | D3a2, D5a | Analytic 11 Case pathway swimlane data (V1 weak, V4). | TODO |  | §5.1 |  |
| D6b | D2a, D3a2, D4a | Analytic 12 What changed since (V4 only). | TODO |  | §5.1 |  |
| D7 | D2a | Analytic 13 Data quality of the case. | TODO |  | §5.1 |  |
| D8a | D1c3, B4a | Output renderer part 1: Output tab, text and table sections, egress badge slot, hide/show. | TODO |  | §8 | Read cohort Output section ranges only (grep ids) |
| D8b | D8a | Output renderer part 2: line and bar charts as plain SVG. | TODO |  | §8 |  |
| D8c | D8a | Output renderer part 3: timeline and swimlane as plain SVG. | TODO |  | §8 |  |
| D8d | D8a | Output renderer part 4: download and upload of output JSON. | TODO |  | §8 |  |
| D9a | D1d4, D2b, D3b2b, D3c4, D8a | `npm run smoke` part 1: harness over the demo pack; analytics 1, 2, 3, 7, 8, 9; value checks (counts add up, ordered timelines, no date past as-of). | TODO |  | §14 |  |
| D9b | D9a, D4b, D5b, D6b, D7 | `npm run smoke` part 2: analytics 4, 5, 6, 10, 11, 12, 13. | TODO |  | §14 |  |

## PHASE E: Templates

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| E1a | D1a | `templates.js` part 1: template JSON schema and pure validator (no code, known analytic ids and modes); selftest. | TODO |  | §7.1 |  |
| E1b | E1a | `templates.js` part 2: `appliesWhen` matcher and deterministic suggestion; selftest. | TODO |  | §7.1 |  |
| E2a | E1a, D2a | Template runner part 1: resolve params from case context, readiness check, run steps for the mode. | TODO |  | §7.1 |  |
| E2b | E2a | Template runner part 2: skip-and-list steps not offered, assemble `Result` with fixed narrative placeholders. | TODO |  | §7.1 |  |
| E3a | E2b | Starter templates 1 to 3 (Generic, Diabetes, Hypertension) in `templates/*.json`, `status:starter`, demo banner; validation test. | TODO |  | §7.1, §2 CD-8 |  |
| E3b | E3a | Starter templates 4 to 7 (CKD, Medication and allergy safety, Post-admission, Data quality). | TODO |  | §7.1 |  |
| E4a | E2b, E1b, C4c, D8a | Templates panel UI part 1: Case workspace tab, suggestions, run, show in Output. | TODO |  | §8.2 |  |
| E4b | E4a | Templates panel UI part 2: edit params, save as user template (`case_templates` API), disabled Marketplace tab placeholder text. | TODO |  | §7.3, §8 |  |
| E5a | E2b | `report.js`: assemble case report from template layout and skipped-step notes; JSON and HTML export; test. | TODO |  | §10 |  |
| E5b | E5a, D8a | Report tab UI: view, print-friendly, download. | TODO |  | §8 |  |

## PHASE F: LLM

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| F0 | B2b | **LLM stub**: local fake OpenRouter gateway (deterministic canned replies) used by every LLM test; tests never call a real model. | TODO |  | §11 rule 7 | Moved up from I2 |
| F1a | F0, B2b | `llm.js` part 1: copy OpenRouter settings and test from cohort `evidence.js` `llm`; master switch `LLM_CASE_DATA_ENABLED`; stub-aware client. | TODO |  | §7.2, §9.2 | grep `llm` block in cohort evidence.js, sed that range only |
| F1b | F1a, D1c3 | `llm.js` part 2: payload builder per feature, reduced by mode (V1 text, V2 codes no dates, V4 codes with dates). | TODO |  | §9.2, §2 CD-7 |  |
| F1c | F1b | `llm.js` part 3: de-identification (identifiers out, age, aliases, narratives off by default, optional date shift); selftest: no identifier fields, no dates in V2. | TODO |  | §9.2 | **Core safety row** |
| F1d | F1c | `llm.js` part 4: caps (records, bytes) with truncation notes, SHA-256 payload hash. | TODO |  | §9.2 |  |
| F2a | F1d | Consent API: `llm_consent`, `/api/llm/status`, `/api/llm/consent`, 403 on case-data calls without switch or consent. Test. | TODO |  | §9.1, §9.2 |  |
| F2b | F2a, B4a | LLM panel UI: `DISC-1` disclaimer banner and attestation checkbox gate; header amber badge. | TODO |  | §9.1 | Disclaimer text from §9.1 verbatim |
| F2c | F2b | Preview and Send: `/api/llm/case/preview` shows exact payload, size, categories; separate Send; audit `llm.case_data_sent`; egress badge on results. Test fail-closed without preview. | TODO |  | §9.2 |  |
| F3a | F1a, D1c3 | Query tier part 1: question to one read-only SELECT over case-scoped views; prompt plus validator enforcing mode rules; no patient data sent. | TODO |  | §7.2 | Pattern: cohort `checkQuery` (grep) |
| F3b | F3a, F2b | Query tier part 2: one automatic repair, review/edit box, run on read-only connection; UI. | TODO |  | §7.2 |  |
| F4a | F2c | Evidence verifier: model JSON `{findings:[{text, evidence:[{resource,id}]}]}`; server checks refs exist in the sent payload; unverified marking. Pure plus test. | TODO |  | §7.2 |  |
| F4b | F4a | Ask about this case (`/api/llm/case/ask`) and UI box. | TODO |  | §7.2 |  |
| F4c | F4a | Case summary (`/api/llm/case/summary`) and UI button. | TODO |  | §7.2 |  |
| F5a | F2c, D8a | Insights on a result (`/api/llm/insights`): tables with id columns aliased, rows capped. | TODO |  | §7.2 | Pattern: cohort `/api/ai/insights` (sed ~611, 80 lines) |
| F5b | F5a | Next-step suggestions (`/api/llm/next-steps`): catalog analytics or questions, never repeat tried ones. | TODO |  | §7.2 | Pattern: cohort ~700, 80 lines |
| F6a | F3b, F5b | AI case explorer engine: rounds 1 to 20, start/continue/stop, pause-to-review for AI SQL, per-round consent reminder, log. API and test only. | TODO |  | §7.2 |  |
| F6b | F6a | AI case explorer UI. | TODO |  | §7.2 |  |
| F7a | F1a, E3b | AI template recommender (concept list only, query tier), marked as AI suggestion. | TODO |  | §7.2 |  |
| F7b | F7a | AI-drafted template saved as `draft`; cannot run until a person marks `reviewed`. Test. | TODO |  | §7.1 |  |

## PHASE G: V3 / V5 enrichment

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| G1a | D1c3, B3b | `enrichment.js` part 1: `code_enrichment` table (cohort-compatible), per-case coverage of uncoded strings. | TODO |  |  | Pattern: cohort README enrichment section |
| G1b | G1a | `enrichment.js` part 2: candidate lookup from reference tables; strings and counts only. | TODO |  |  |  |
| G2a | G1b, F1a | Propose codes with the LLM (strings plus candidates only, model picks); audit `ai.request`. Test with stub. | TODO |  | §7.2 |  |
| G2b | G2a | Inline review UI: approve, edit, reject, bulk approve at confidence; audit `enrichment.review`. | TODO |  |  |  |
| G3a | G1a, D2a | V3 and V5: join approved rows to records without source code (`code_source`), `enrich` domains, source codes win. One analytic proves the pattern. | TODO |  | §5 |  |
| G3b | G3a | Roll V3/V5 across remaining analytics; Compare V2/V3 and V4/V5 for the case. | TODO |  | §5 | Split further if over guard |
| G4 | G3b | Smoke and value checks for V3/V5 on the `text-only` demo case; readiness strip shows V3/V5. | TODO |  |  |  |

## PHASE H: Multi-case

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| H1 | D9b, C4c | Multi-case run: any analytic on every case in the basket, keyed by alias; per-case readiness differences. | TODO |  | §5.1 row 14 |  |
| H2a | H1 | Compare diff engine (pure): row-by-row differences; reuse cohort `compare.diffRuns` idea; test. | TODO |  |  |  |
| H2b | H2a, D8b | Compare view UI: side-by-side timelines and measures, mode switch. | TODO |  | §8 |  |
| H3 | H2b, E5b | Case-set report: one section per case plus comparison section. | TODO |  |  |  |

## PHASE I: Hardening and docs

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| I1 | F6b, G4, H3 | `e2e-case.js`: import demo pack, choose case, run template, stub LLM question, compare two cases; one `ok` line per step. Not in `npm test`. | TODO |  | §14 |  |
| I2 | F2c | Fail-closed test: case-data calls refused with switch off, without consent, and without preview (uses F0 stub). | TODO |  | §9.2 | Test row |
| I3 | I2 | `docs/SECURITY-REVIEW.md`: egress matrix, threat notes, non-guarantees. | TODO |  | §9, §7.2 | Docs row |
| I4a | I3, E5b | Architecture tab with the egress matrix and disclaimer. | TODO |  | §9 |  |
| I4b | I4a | Capabilities and About tabs; README run/test/deploy. | TODO |  |  |  |
| I5 | I4b | Deploy notes (Render, env vars, read-only role, first admin). **(YOU)** run the deployment. | TODO |  |  |  |
| I6a | C3d | Mobile and accessibility pass: Explorer (focus order, labels, contrast, touch targets). | TODO |  |  |  |
| I6b | D8d, I6a | Mobile and accessibility pass: workspace and Output. | TODO |  |  |  |

## PHASE J: Marketplace / CCIS library

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| J0 | I5 | Read CCIS contract and Studio `PACKAGE-DESIGN.md`; decide the envelope mapping and `dataEgress` declaration. Docs only. | LOCKED |  | §7.3 |  |
| J1 | J0 | `library-adapter.js`: case data to envelope, run package through CCIS, wrap as `Result`. (Split when unlocked.) | LOCKED |  | §7.3 |  |
| J2 | J1 | Marketplace tab live: list packages, inputs, checksums, enable/disable. (Split when unlocked.) | LOCKED |  | §7.3 |  |
| J3 | J2 | Package compatibility check shown in the readiness strip. | LOCKED |  | §7.3 |  |
| J4 | J2 | First published package run end-to-end on a demo case. | LOCKED |  | §7.3 |  |

## PHASE K: Cohort-app links

| ID | Needs | Task (one chunk) | Status | Date | Ref | Notes |
|----|-------|------------------|--------|------|-----|-------|
| K1 | I5 | "Open in Case app" link from the cohort explorer and URL parameter that preloads the basket. | LOCKED |  |  |  |
| K2 | K1 | Case versus population (aggregates only, small-cell rule applies). | LOCKED |  |  |  |
