# Case analytics app architecture
> **PROTOTYPE. Synthetic data only. Not for clinical use.** Stack overview: `program/STACK_ARCHITECTURE.md` in the EMR repo (https://github.com/avi33tbtt/Vibe-Rounds---EMR).
> Rule for sessions: read this file first, then open **only** the files the task needs (use "Where to look" and the file map). Do not read the whole repo, `test/` as a whole, or a big plan file beyond the cited section (`grep -n`, then read those lines).

## What it is
Node >= 18, Express 5, PostgreSQL (`pg`, `pg-copy-streams`), single `index.html` UI, port 3056. Takes FHIR rows (the EMR feed tables `public.fhir_*_emr`), you pick one case (or a few) and get analytics modes V1 to V5 from templates, an LLM (off by default, consent step, CD-11 data-use rule) or the CCIS library (future). The **schema and UI standard** for the stack (the EMR vendors `case-schema.js`, `case-map.js`, `ui-tokens.css` from here). Flat layout: ~60 root `.js` modules named by feature prefix.

## Module families (root)
| Prefix | Job |
|---|---|
| `server.js`, `security.js`, `smoke.js` | app, sign-in, audit, read-only SQL guard |
| `case-*.js`, `cases.js` | case catalog, scope, diff, drill, enrich, summary, multi-case, DM+HTN |
| `llm-*.js`, `insight-prompt.js` | LLM provider, prepare/preview/egress, explore, recommend, routes |
| `template*.js`, `user-templates.js`, `templates/` | analytic templates and runner |
| `enrichment*.js` | enrichment propose / review / routes |
| `import-*.js`, `demo-*.js`, `synthetic.js` | import and demo data |
| `lab-ranges.js`, `range-routes.js`, `terminology.js`, `knowledge.js` | lab ranges, terminology, knowledge |
| `report*.js`, `saved-outputs.js`, `patient-graph*.js`, `explorer.js` | reports, saved outputs, patient graph, explorer |

## Where to look
| Task | Open |
|---|---|
| architecture, API, LLM policy | `docs/PLAN_REFERENCE.md` (grep section), `docs/SECURITY-REVIEW.md` |
| tracker / decisions | `CASE_APP_PLAN_AND_TRACKER.md`, `IMPROVE_PLAN.md`, `TASKS.md`, `DECISIONS.md` (grep; they are large) |
| tests | `test/<feature>*.test.js` (~190 files, `node --test`; DB tests need a throwaway PostgreSQL) |
| one canonical patient read from a FHIR source (S27.03c1) | `ehr-source-read.js` (uses the connector's auth), `interop/` (pinned copies from the EMR repo, never edit), `test/ehr-source-read.test.js` |
| EMR feed shape | `FHIR_EMR_INTEGRATION.md`, `case-schema` side in EMR `vendor/` |
| check a case file against the slices (S3.08) | `slice-check.js`, `case-file-routes.js` (POST /api/case-file/check), `connectome/PROVENANCE.json` (copies from VCC, never edit), `test/slice-check.test.js`, `test/case-file-routes.test.js` |
| what the Marketplace offers and what an admin installed (S3.10) | `market-install.js` (record), `market-routes.js` (admin routes `/api/market/*`), `market-ui.js` (the card in the Import tab), `market-active.js` (what the app uses: only items that are on; `template-routes.js` and `disease-profile.js` `setActive` hooks; installed profiles also reach `case-summary.js`), `test/browser/market-ui.check.py`, `test/browser/market-use.check.py` (installed pathway shows in the workspace only while on), `connectome/marketplace/` (VCC reader and sync copies, never edit), `test/market-install.test.js`, `test/market-routes.test.js`, `test/market-active.test.js`, `test/market-profiles.test.js` |
| the Marketplace copy for analytics specs (S7.09b2) | `market-copy-sync.js` (copy and `--check` against a Marketplace clone), `market-copy/PROVENANCE.json` (byte copies, never edit), `test/market-copy.test.js` |
| which analytics specs a case file can feed (S7.09b3) | `spec-check.js` (pure; reads `market-copy/`), `case-file-routes.js` (answers `specs` too), `case-file-ui.js` (block `cfSpecs`), `test/spec-check.test.js`, `test/browser/case-file-spec.check.py` |
| a disease analytic made from data (S13.08a, b) | `case-profile-analytic.js` (builds `<key>-review` from a profile's `analytic` block; V1, V2 and V4 (S13.08b); `node case-profile-analytic.js --selftest`), `disease-profile.js` `checkAnalytic` (the block's validator), hooks in `case-catalog.js` `registerAll` and `templates.js` `knownAnalytics`, `test/case-profile-analytic.test.js`; S13.08c gate: `disease-profile.js` `noteDataAnalytic` and `usable().isHidden` hide `<key>-review` with its profile, `test/case-profile-analytic-gate.test.js` |
| a disease generator made from data (S13.08d) | `disease-profile.js` `checkGenerator` (kidney shape or data shape: `condition`, `labs` with `typical` and `spread`, `drugs` with `share`, `comorbidities`), `synthetic.js` `dataDictionary` (per-run dictionary the resource helpers fall back to; existing profiles draw the same), `test/synthetic-data-generator.test.js` |
| case patterns: what stands out in one case's dated record, and kinds shared across 2 to 5 cases (CP1 to CP7) | `case-patterns.js` (pure engine, `analyze` and `compare`; route `POST /api/case-patterns`; `node case-patterns.js --selftest`), the Patterns section of `index.html` (markers `BEGIN:patterns`), `test/case-patterns.test.js`, `test/case-patterns-ui.test.js`, check in `smoke.js` (`patternsProblems`) |
| ignore | `CCIS_TASK_TRACKER.md` (belongs to the CCIS side) |

## File map (generated)

<!-- FILEMAP:START (generated by program/tools/gen_filemap.py; do not hand-edit) -->

### Root
- `.env.example` (39 lines)
- `.gitignore` (9 lines)
- `index.html` (4971 lines): VibeRounds Case Based Clinical Analytics App
- `login.html` (59 lines): Sign in - VibeRounds Case Based Clinical Analytics App
- `patterns.html` (185 lines): Case patterns - VibeRounds Case Based Clinical Analytics App
- `ai-audit-browser.js` (24 lines): Browser release audit (S34.25a3 / BL7a3, owner answer B). Before anything goes to the person's AI model, one audit row is written through /api/ai/audit. If that fails, no
- `ai-audit-route.js` (55 lines): AI audit route (S34.25a1 / BL7a1, owner answer B). With the model called from the browser, the server can no longer see that case data left the app, so the page tells it.
- `ai-consent-browser.js` (23 lines): Browser consent step (S34.25a2 / BL7a2, owner answer B). The AI data disclaimer is accepted in this page; the server only writes the audit row.
- `case-analytics.js` (424 lines): Case analytics engine. Part 1 (tracker row D1a): the contracts and mode rules, pure. Part 2 (row D1b): the runner at the bottom (read-only database).
- `case-catalog.js` (2084 lines): Case analytic catalog (tracker row D1c3). The analytics themselves; the engine, routes and cache live in case-analytics.js.
- `case-checks.js` (103 lines): Saved checks, server (tracker row L9b). A saved check is one criteria-check model (a cohort block tree, row L6c) kept for the signed-in user.
- `case-ckd.js` (88 lines): CKD analytic `ckd-staging`: latest eGFR and UACR, CKD stage and albuminuria category, kidney-relevant drugs and the metformin check.
- `case-criteria-routes.js` (45 lines): Criteria check, route (tracker row L7). POST /api/case-criteria
- `case-criteria-views.js` (90 lines): Row L6b: the scoped views the cohort block compiler (pattern-query.js compile()) reads, built over ONE case basket only.
- `case-criteria.js` (95 lines): Row L6c: criteria check, core. Runs a cohort block tree (pattern-query.js) over ONE case basket and says, per case and per block, met or not met.
- `case-diff.js` (65 lines): Case versus case differences (tracker row H2a). Pure: no database, no route, no model. The idea of the cohort app's compare.diffRuns, for two cases.
- `case-dm-htn.js` (1481 lines): DM2 / HTN analytics (PLAN_DM2_HTN_SYNTHETIC_AND_ANALYTICS.md, Part 2). Tasks 2.1-2.10: constants, shared helpers, `dm2-hba1c-control`, `dm2-treatment`, `dm2-screening`, `
- `case-drill-enrich.js` (87 lines): D11b: "Where did this enriched value come from?" Reached through POST /api/case-drill with { enriched: true, mode: "v3" | "v5", refs } (case-drill.js register).
- `case-drill.js` (212 lines): Drill-down (tracker row IR6a1; docs/REPORT-V2.md section 6). Opens references { resource, id } as source records. Not mounted yet (row IR6a2 mounts it,
- `case-enrich.js` (64 lines): Enrichment lookup for V3 / V5 (tracker row G3a1). A SEPARATE layer: the scoped views (case-scope.js) are NOT changed, so V1, V2 and V4 read exactly what they read before.
- `case-evidence.js` (78 lines): Evidence search (tracker row L17): a case question turned into PICO and a literature query. NO LLM, and the server sends nothing anywhere: it returns
- `case-expected.js` (97 lines): Expected versus done, core (tracker row L12). For each diagnosis of a case that the demo dictionary knows, the drugs, labs and screening that the
- `case-file-routes.js` (46 lines): Check a case file, route (S3.08b). POST /api/case-file/check: one FHIR Bundle in, { success, result, specs } out, result as slice-check.js `checkCase`,
- `case-file-ui.js` (124 lines): Check a case file, screen (S3.08c). Card at the top of the Import tab: choose one EMR case file (a FHIR Bundle), see which analytics suit it
- `case-flags.js` (120 lines): Readmission and risk flags (tracker row L16). For each case in the basket: flags that LIST the recorded facts behind them. No score, no level, no
- `case-multi.js` (149 lines): Multi-case results (tracker row H1a). Pure: no database, no route, no model.
- `case-patterns.js` (375 lines): Case patterns, core (tracker row CP1). PROTOTYPE. Synthetic or de-identified data only. Not for clinical use.
- `case-profile-analytic.js` (160 lines): S13.08a: a disease analytic made from DATA. A disease profile (profiles/*.json, or one installed from the Marketplace) may carry an `analytic` block;
- `case-rules.js` (21 lines): Reads the shared DM2/HTN rule pack (market-copy/shared/dm2-htn.rules.json) so the case engine's thresholds come from the same file as the Cohort app's.
- `case-run-all.js` (95 lines): Run everything that fits (tracker row L15). One call runs every catalog analytic that is ready for the WHOLE basket in the chosen mode, one after
- `case-scope.js` (235 lines): Case scope (tracker row C1a): the one place that decides what a "case" and a "case basket" are. Pure functions, no database.
- `case-similar.js` (141 lines): Similar patients, server (tracker row L10). For each case in the basket: how many OTHER patients in the same batch scope are alike, and what
- `case-suggest.js` (98 lines): Suggested problems and drug links, accept or reject (tracker row L18). Suggestions come from the demo dictionary's treated_by links and exact codes
- `case-summary.js` (66 lines): Report summary (tracker row IR7; docs/REPORT-V2.md). Pure. Builds the "at a glance" tables of the diabetes, hypertension and combined reports from
- `case-vs-cohort.js` (106 lines): Case versus cohort, server (tracker row L4). Where each case's LATEST value of a lab sits among the latest values of every patient in the
- `cases.js` (234 lines): Saved case sets API (tracker row C4a): a case set is a saved basket (1 to 20 patients of ONE batch or group) plus an optional context.
- `ccis-copy-sync.js` (92 lines): J1a: byte-identical copy of the CCIS pure modules the Case app will run analytics packages with, from a CCIS clone, into ccis-copy/
- `demo-names.js` (32 lines): Demo names for codes that showed blank in DM2 / HTN reports (tracker row IR9; list and sources in docs/IR9-NAMES.md). Local file, not vendored.
- `demo-pack.js` (54 lines): Demo case pack (tracker B3c): six named, deterministic synthetic patients, one per data profile.
- `disease-profile.js` (229 lines): Disease profile (tracker row IR12a; docs/REPORT-V2.md section 7). Pure data check: a profile says which template runs for a disease and which
- `e2e-case.js` (115 lines): End-to-end walk (tracker I1): import the demo pack, choose a case, run a template, ask a case question with a browser stand-in, compare two cases.
- `ehr-source-read.js` (16 lines): ehr-source-read.js: S27.03c1: one canonical patient read from a registry source, through the shared adapter, with the FHIR connector's own sign-in and URL guards (knowled
- `enrichment-propose-browser.js` (63 lines): Browser enrichment proposals, part 1 (S34.24a1 / BL6a1): the prompt and the reply check for one batch of record strings, in the page. Pure: no network, no database, nothi
- `enrichment-propose.js` (195 lines): Code enrichment, proposals part 1 (tracker row G2a1): the prompt, the reply check and ONE model call for a batch. No database, no route, nothing stored.
- `enrichment-review.js` (87 lines): Code enrichment, review store (tracker row G2b1): a PERSON decides on a stored proposal. No model, no route (rows G2b2 and G2b4), nothing is read from patient data.
- `enrichment-routes.js` (118 lines): Code enrichment, review routes (tracker row G2b2). A PERSON decides on stored proposals; the model is not involved and no patient data is read.
- `enrichment.js` (168 lines): Code enrichment, part 1 (tracker row G1a): per-case COVERAGE of uncoded strings. Part 2 (row G1b, below): CANDIDATE codes for those strings. Read only; no model, no route
- `explorer.js` (303 lines): Patient Data Explorer API (tracker row C2a): the list of patients in one batch or batch group, with filters and paging.
- `http-headers.js` (32 lines): Response headers and Host check (S8.15g4b, security finding 16). PROTOTYPE. Synthetic data only. Not for clinical use.
- `import-core.js` (341 lines): Import helpers (IMPROVE_PLAN T02 to T05): pure parsing, used by the page and by tests with require(). No network, no storage.
- `import-ui.js` (318 lines): Import tab (IMPROVE_PLAN T07 to T11): choose files, check them in the browser, import in chunks, cancel, report, retry,
- `insight-prompt.js` (103 lines): Insight prompt builder (TASKS.md E1). Pure: no network, no storage, no DOM. Runs in the browser (window.InsightPrompt) and in tests (require).
- `knowledge.js` (1828 lines): knowledge.js: terminology, SNOMED query builder, cohort knowledge graph and the FHIR server connector, in one file
- `lab-ranges.js` (411 lines): Reference ranges, shared by both VibeRounds apps (same file in MAIN and CASE). Pure functions, no database, no network.
- `library-adapter.js` (132 lines): Case data -> CCIS context envelope (tracker row J1c, docs/J0-CCIS-MAPPING.md decisions 3 to 8). PROTOTYPE. Synthetic data only.
- `library-load.js` (63 lines): Loader for the analytics library (tracker row J1d1, docs/J0-CCIS-MAPPING.md decisions 3 and 5). PROTOTYPE. Synthetic data only.
- `library-reader.js` (66 lines): Marketplace reader for CCIS analytics packages (tracker row J1b, docs/J0-CCIS-MAPPING.md decision 2). PROTOTYPE. Synthetic data only.
- `llm-browser.js` (112 lines): Browser LLM client (TASKS.md A2). The endpoint, key and model are kept in THIS browser (localStorage) and calls go browser -> your LLM. Nothing here talks to the app serv
- `llm-case-browser.js` (55 lines): Browser case summary and ask-about-case (S34.21 / BL3). Preview, release, send to the person's own model and check the reply, all in the page.
- `llm-case-load-browser.js` (24 lines): Browser case-record loader (S34.20c3 / BL2d). Reads ONE case record from the read-only Explorer route (GET /api/explorer/patient), which is not an LLM route and stays.
- `llm-evidence-browser.js` (71 lines): Browser evidence verifier (S34.20c1 / BL2c1). The same pure code as llm-evidence.js: checks that what a model cites really is in what was sent. No network, no model.
- `llm-evidence.js` (87 lines): Evidence verifier (tracker row F4a, plan 7.2): checks that what a model cites really is in what was sent. Pure: no network, no database, no model.
- `llm-explore-browser.js` (232 lines): Browser AI case explorer, part 1 (S34.23a / BL5a): the exploration session, start, stop, continue and check, all in the page. Nothing here talks to the app server.
- `llm-explore.js` (145 lines): AI case explorer, part 1 (tracker row F6a1, plan 7.2): explorer sessions held in memory. Pure: no network, no database, no model; sessions hold no case data.
- `llm-nextsteps-browser.js` (67 lines): Browser next-step suggestions, part 1 (S34.24c1 / BL6c1). The same pure code as llm-nextsteps.js, made to run in the page and in node: no network, no database, no model.
- `llm-nextsteps.js` (78 lines): Next-step suggestions (tracker row F5b, plan 7.2). Pure: no network, no database, no model.
- `llm-payload-browser.js` (173 lines): Browser payload builder (S34.20a / BL2a). The same pure code as the payload part of llm.js (F1b to F1d), made to run in the page and in node:
- `llm-prepare-browser.js` (90 lines): Browser preview and ticket stores, and release (S34.20b / BL2b). Same rules as llm-preview.js and llm-prepare.js, running in the page (and in node for tests).
- `llm-prepare.js` (40 lines): Prepare and check for browser-side AI calls (TASKS.md A4a). Pure of any model: the server releases the messages to send and later checks the reply the browser posts back.
- `llm-preview.js` (72 lines): Preview store (tracker row F2c1): holds what a person was SHOWN in "Preview what will be sent" until it is sent, so Send can only ever send exactly that.
- `llm-query-browser.js` (222 lines): Browser query planning (S34.22a / BL4a): a plain-English question becomes the messages for the person's own model, and the model's reply is checked, all in the page.
- `llm-query.js` (106 lines): Query tier, part 1 (tracker row F3a): a plain-English question becomes ONE read-only SELECT over the case-scoped views.
- `llm-recommend-browser.js` (64 lines): Browser template recommender (S34.24b / BL6b). The same pure code as llm-recommend.js, made to run in the page and in node: no network, no database, no case data.
- `llm-recommend.js` (81 lines): Template recommender (tracker row F7a1, plan 7.1 and 7.2). Pure: no network, no database, no case data (the browser makes the model call).
- `llm.js` (168 lines): LLM, server side (TASKS.md A6): the server never calls a model and holds no key. The model call runs in the browser (llm-browser.js).
- `market-active.js` (45 lines): What the app uses from the Marketplace installs (S3.10c2a): only items that are ON, read from the pinned copies. PROTOTYPE. Synthetic data only.
- `market-copy-sync.js` (85 lines): S7.09b2: byte-identical copy of what the analytics-spec reader needs, from a Marketplace clone, into market-copy/ with market-copy/PROVENANCE.json.
- `market-install.js` (149 lines): S3.10a: what the Marketplace offers the Case app, and the record of what an admin installed. PROTOTYPE. Synthetic data only.
- `market-routes.js` (96 lines): S3.10b: Marketplace install routes for the Case app. PROTOTYPE. Synthetic data only. Admin only (security.js ROUTE_PERMISSIONS: market:admin).
- `market-ui.js` (81 lines): Marketplace install, screen (S3.10c1). Card in the Import tab, for administrators: what the last synced Marketplace offers to the Case app
- `output-key-insights.js` (47 lines): Key insights (plain words) for the Output tab. Rule-based: no AI, nothing is sent anywhere. Reads a Result and returns short sentences.
- `patient-graph-view.js` (298 lines): Canvas view of one patient's knowledge graph (TASKS.md B2), ported from the cohort app's `KGC` drawing engine. Draws the data of patient-graph.js.
- `patient-graph.js` (139 lines): Per-patient knowledge graph data (TASKS.md B1). Pure: no network, no storage, no DOM. Built in the browser from the record the Explorer already loaded
- `pattern-blocks.js` (169 lines): Pattern block catalog (task P4b). Pure data and validators, no database.
- `pattern-query.js` (616 lines): Pattern query model (task P6): validator and normalizer. Pure, no database. The compiler is P7 and goes in this file.
- `query-guard.js` (111 lines): Query guard (S34.22b / BL4b): the checks every SQL text must pass before the guarded run route runs it. Not an LLM file: it does no prompting and calls no model.
- `query-run-route.js` (28 lines): Guarded query run route (rows F3b4, S34.22b; moved out of llm-routes.js in S34.25a4a). The page writes the SQL with the person's own model; this route calls no model.
- `query-runner.js` (95 lines): Query tier, part 3 (tracker row F3b2): runs ONE checked SELECT over the case-scoped views on the read-only connection. No model, no route.
- `range-routes.js` (232 lines): Reference range routes (tracker row C2). Reviewer-edited ranges live in the table lab_ranges (server.js); the "use demo defaults" switch lives
- `report-charts.js` (161 lines): Report charts (tracker row IR4a). Pure: no database, no network, no clock. Draws a Result `series` section as inline SVG for the exported
- `report.js` (358 lines): Case report (tracker row E5a). Pure: no database, no network, no clock. Turns one validated Result (usually from a template run)
- `result-check-browser.js` (80 lines): Browser Result check (S34.20c2 / BL2c2). The same pure code as validateResult in case-analytics.js (which is server-only: it needs the database layer).
- `saved-outputs.js` (132 lines): Saved outputs API (TASKS.md F1): a saved output is one Result from the Output tab, with its AI notes, kept on the server for the signed-in user.
- `security.js` (1207 lines): security.js: sign-in, audit log and the read-only SQL guard, in one file (replaces sql-guard.js, auth.js, audit.js).
- `server.js` (833 lines): VibeRounds Case Based Clinical Analytics App: server (row B1).
- `slice-check.js` (56 lines): Check a case file (S3.08a, program/CONNECTOME_SLICES.md in the EMR repo). Pure: no database, no network, no clock, nothing stored or logged from the file.
- `smoke.js` (272 lines): npm run smoke (tracker D9a: analytics 1, 2, 3, 7, 8, 9; D9b: analytics 4, 5, 6, 10, 11, 12, 13). Runs the case analytics over the six-case demo pack
- `spec-check.js` (56 lines): Which analytics specs can this case file feed? (S7.09b3; Marketplace encyclopedia chunk 7.3). Pure: no database, no network, no clock, nothing stored or logged from the f
- `synthetic.js` (962 lines): Synthetic FHIR R4 data generator for Vibe Rounds.
- `template-routes.js` (231 lines): Template routes (tracker rows E4a1, E4a2a, E4a3): load the template files, build the suggestion facts for cases, and the list, suggest
- `template-runner.js` (161 lines): Template runner, part 1 (tracker row E2a): turn a validated template into a plan for ONE mode, then run the plan's steps one by one.
- `templates.js` (169 lines): Templates, part 1 (tracker row E1a): the template JSON shape and a pure validator. No database, no network, no code in a template.
- `terminology.js` (336 lines): Shared clinical terminology used by the synthetic generator (synthetic.js)
- `user-templates.js` (103 lines): User-saved templates API (tracker row E4b2). A user template is a template JSON (templates.js) the signed-in user edited and saved.
- `package.json` (23 lines)
- `vendor-pin.json` (43 lines)
- `ARCHITECTURE.md` (383 lines): Case analytics app architecture
- `CASE_APP_PLAN_AND_TRACKER.md` (90 lines): VibeRounds Case Based Clinical Analytics App: Tracker
- `CCIS_TASK_TRACKER.md` (304 lines): CCIS: Agent Protocol and Task Tracker (slim)
- `DECISIONS.md` (61 lines): DECISIONS: VibeRounds Case Based Clinical Analytics App
- `FHIR_EMR_INTEGRATION.md` (17 lines): FHIR EMR integration: what it means for this repo
- `IMPROVE_PLAN.md` (201 lines): Improvement plan 2: Sign out in header, stronger FHIR import, drill-down
- `PLAN_DM2_HTN_SYNTHETIC_AND_ANALYTICS.md` (257 lines): Plan: coding-level options, DM2+HTN synthetic cohort, and DM2 / HTN analytics templates
- `README.md` (98 lines): VibeRounds Case Based Clinical Analytics App
- `TASKS.md` (96 lines): VibeRounds Case-Based Clinical Analytics App: task list
- `UI_PLAN.md` (117 lines): UI and workflow improvement plan: Case Based app
- `db-readonly.sql` (51 lines): Vibe Rounds: SELECT-only database role for every query that runs user-written SQL (cohort criteria) and all analytics.

### `.github/workflows/`
- `ci.yml` (17 lines)

### `ccis-copy/`
- `ccis-bind.js` (454 lines): CCIS binder and result mapper (row 3.4a). Prototype. Synthetic data only. Not for clinical use.
- `ccis-compat.js` (614 lines): CCIS compatibility resolver and execution policy v0 (row 3.2). Prototype. Synthetic data only. Not for clinical use.
- `ccis-compile.js` (320 lines): CCIS COMPILER (row 2.4): canonical form, checksum, equivalence harness. Fails closed.
- `ccis-concept-owners.js` (67 lines): CCIS CONCEPT OWNERS, row ECO-B2a: who owns each concept, who uses it, and layer 5 rows for one element (ED-12, ED-29). Prototype. Synthetic data only.
- `ccis-cycles.js` (38 lines): CCIS, rows 5.3b and 5.3c: stages that sit in a cycle of transitions (shared by the validator and the walker). Prototype. Synthetic data only.
- `ccis-exec.js` (431 lines): Prototype. Synthetic data only. Not for clinical use.
- `ccis-import.js` (248 lines): CCIS importer (row 3.1). Prototype. Synthetic data only. Not for clinical use.
- `ccis-run.js` (339 lines): CCIS run planner and run records (row 3.5). Prototype. Synthetic data only. Not for clinical use.
- `ccis-validator-concept-package.js` (40 lines): CCIS VALIDATOR, row ECO-B2c: layer 5 check that a field's concept exists in the terminology package its element names (ED-28). Prototype. Synthetic data only.
- `ccis-validator-concept.js` (52 lines): CCIS VALIDATOR, row ECO-B2: layer 5 checks for `concept` and `contexts` on one contextual element (ED-9, ED-27). Prototype. Synthetic data only.
- `ccis-validator-contexts.js` (49 lines): CCIS VALIDATOR, row ECO-B6a: layer 5 checks for a pathway `contexts` list (design: PACKAGE-DESIGN section 4). Prototype. Synthetic data only.
- `ccis-validator-entryform.js` (85 lines): CCIS VALIDATOR, row B6: layer 5 checks for a pathway entryForm (design: PACKAGE-DESIGN sections 3 and 9). Prototype. Synthetic data only.
- `ccis-validator-governance.js` (179 lines): CCIS VALIDATOR, layers 6 to 8 (row 2.3): executable safety, test verification, governance.
- `ccis-validator-graph.js` (74 lines): CCIS VALIDATOR, row 5.3a: layer 5 checks that every input of a decision node has its missing states routed. Prototype. Synthetic data only.
- `ccis-validator-group.js` (100 lines): CCIS VALIDATOR, row 4.5c.1: layer 5 checks for an element group (CCIS-REQ-023, 024). Prototype. Synthetic data only.
- `ccis-validator-owner.js` (51 lines): CCIS VALIDATOR, row ECO-B1e: layer 5 checks for a field that points at the owner of its concept (ED-12, ED-16). Prototype. Synthetic data only.
- `ccis-validator-rulepack-cases.js` (44 lines): CCIS VALIDATOR, row ECO-B13a: layer 7 for a rule pack (RULE-PACK-DESIGN sections 8 and 10; ED-45). Prototype. Synthetic data only.
- `ccis-validator-rulepack-checks.js` (67 lines): CCIS VALIDATOR, row ECO-B12a: layer 5 checks for a rule pack (RULE-PACK-DESIGN sections 4, 6 and 8; ED-43). Prototype. Synthetic data only.
- `ccis-validator-rulepack-governance.js` (35 lines): CCIS VALIDATOR, row ECO-B13c: layer 8 for a rule pack (RULE-PACK-DESIGN sections 7 to 9; ED-47). Prototype. Synthetic data only.
- `ccis-validator-rulepack-shape.js` (34 lines): CCIS VALIDATOR, row ECO-B13: layer 6 shape check for a data-quality rule pack (RULE-PACK-DESIGN sections 2 and 8; ED-18, ED-44). Prototype. Synthetic data only.
- `ccis-validator-rulepack.js` (72 lines): CCIS VALIDATOR, row ECO-B12: layer 4 checks for a rule pack (design: RULE-PACK-DESIGN sections 4 and 8). Prototype. Synthetic data only.
- `ccis-validator-semantic.js` (609 lines): CCIS VALIDATOR, layers 4 and 5 (row 2.2): semantic, and graph and compatibility.
- `ccis-validator-terminology.js` (48 lines): CCIS VALIDATOR, row ECO-B1f: layer 5 checks for a local terminology package, against itself. Prototype. Synthetic data only.
- `ccis-validator.js` (653 lines): CCIS VALIDATOR, layers 1 to 3 (row 2.1): syntax, structural, reference integrity.
- `ccis-walk.js` (186 lines): CCIS decision-node walker (row 3.4b). Prototype. Synthetic data only. Not for clinical use.
- `PROVENANCE.json` (138 lines)
- `package.json` (5 lines)

### `ccis-copy/ccis/validators/`
- `ccis-validators.js` (8 lines): GENERATED by scripts/build-validators.js. Do not edit.

### `connectome/`
- `PROVENANCE.json` (60 lines)

### `connectome/connectome/`
- `matcher.js` (201 lines): Shared matcher, S6.14 (program/CONNECTOME_SLICES.md in the EMR repo, docs/SLICES.md). Pure, no dependencies, no clock, no network. By code, no LLM.
- `schema.js` (427 lines): VCC-FHIR contracts: concept, package node, edge, connectome (T-010). Pure, no dependencies.
- `slice.js` (272 lines): Connectome slice contract, S6.13 (program/CONNECTOME_SLICES.md in the EMR repo, docs/SLICES.md here). Pure, no dependencies.

### `connectome/fhir/`
- `extract.js` (133 lines): FHIR R4 extraction (T-030). Pure, read-only, no dependencies. docs/FHIR-VERSIONS.md says what differs in R4B and R5.

### `connectome/marketplace/`
- `reader.js` (275 lines): VCC-FHIR Marketplace reader (T-040). Read-only. No dependencies (Node >= 18).
- `sync.js` (232 lines): VCC-FHIR Marketplace sync, the "Update" engine (T-044). No dependencies (Node >= 18).

### `connectome/slices/`
- `case-profile-dm2-htn.slice.json` (153 lines)
- `case-profile-dm2.slice.json` (89 lines)
- `case-profile-htn.slice.json` (89 lines)
- `dm2-htn-module.slice.json` (218 lines)

### `docs/`
- `A1-LLM-AUDIT.md` (108 lines): A1: LLM audit (server-side LLM removal)
- `BROWSER_LLM_AUDIT.md` (87 lines): Browser-only LLM audit (S34.19 / BL1)
- `DEPLOY.md` (81 lines): Deploy notes (Render)
- `DRILL-COVERAGE.md` (253 lines): Drill-down coverage
- `IR13-STUDIO-MAPPING.md` (42 lines): IR13: mapping the disease profile to Studio / CCIS artefacts
- `IR9-NAMES.md` (34 lines): IR9: names for blank DM2 / HTN codes (awaiting your confirmation)
- `J0-CCIS-MAPPING.md` (29 lines): J0: how the Case app will run CCIS analytics packages
- `KNOWN-LIMITS.md` (32 lines): Known limits (Case app, v0.1.0-demo candidate)
- `PLAN_REFERENCE.md` (336 lines): VibeRounds Case App: Plan Reference (read-only background)
- `REPORT-V2.md` (101 lines): Report V2 contract (phase IR, row IR1)
- `SECURITY-REVIEW.md` (90 lines): Security review: egress matrix, threat notes, non-guarantees
- `TRACKER_ARCHIVE.md` (790 lines): Tracker archive (finished history). Do not read in a "do next" session.

### `interop/`
- `adapter.js` (89 lines): S27.03a (W158): the source adapter: capability discovery and one canonical read of one patient from any source described in registry/. PROTOTYPE. Synthetic data only. Not
- `PROVENANCE.json` (19 lines)
- `hapi.json` (49 lines)
- `vibe-emr.json` (50 lines)

### `market-copy/`
- `PROVENANCE.json` (188 lines)

### `market-copy/encyclopedia/analytics-spec/dm.hba1c-recency/`
- `0.1.0.json` (24 lines)

### `market-copy/encyclopedia/encyclopedia-element/ckd.core/`
- `0.1.0.json` (25 lines)

### `market-copy/encyclopedia/encyclopedia-element/ckd.creatinine/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/ckd.egfr/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/ckd.kidney-function/`
- `0.1.0.json` (37 lines)

### `market-copy/encyclopedia/encyclopedia-element/ckd.urine-albumin-creatinine-ratio/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.assessment-plan/`
- `0.1.0.json` (17 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.blood-pressure/`
- `0.1.0.json` (25 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.body-height/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.body-mass-index/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.body-temperature/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.body-weight/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.event-times/`
- `0.1.0.json` (17 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.examination/`
- `0.1.0.json` (17 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.fever/`
- `0.1.0.json` (34 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.fluid-balance/`
- `0.1.0.json` (31 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.presentation/`
- `0.1.0.json` (17 lines)

### `market-copy/encyclopedia/encyclopedia-element/core.vitals/`
- `0.1.0.json` (55 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.core/`
- `0.1.0.json` (25 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.fasting-glucose/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.glycaemic-monitoring/`
- `0.1.0.json` (31 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.hba1c/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.ldl-cholesterol/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.metformin/`
- `0.1.0.json` (25 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.plasma-glucose/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.total-cholesterol/`
- `0.1.0.json` (33 lines)

### `market-copy/encyclopedia/encyclopedia-element/dm.type-2-diabetes/`
- `0.1.0.json` (34 lines)

### `market-copy/encyclopedia/encyclopedia-element/htn.amlodipine/`
- `0.1.0.json` (25 lines)

### `market-copy/encyclopedia/encyclopedia-element/htn.core/`
- `0.1.0.json` (37 lines)

### `market-copy/encyclopedia/encyclopedia-element/htn.hypertension/`
- `0.1.0.json` (62 lines)

### `market-copy/encyclopedia/encyclopedia-element/htn.lisinopril/`
- `0.1.0.json` (25 lines)

### `market-copy/scripts/`
- `analytics-spec-reader.js` (69 lines): Encyclopedia chunk 7.3 (S7.09d): the one reader the Case and Cohort apps can reuse for an analytics spec. No LLM, no network, no patient data.
- `analytics-spec-schema.js` (136 lines): Encyclopedia chunk 4.4: analytics specs, what the case and cohort apps may compute on elements. Pure, no dependencies.
- `graph-queries.js` (110 lines): Encyclopedia chunk 3.4: graph queries over the relation sets. By code and id only, no LLM, no patient data kept. Prototype, synthetic data only.
- `resolve-inbound.js` (69 lines): Encyclopedia chunk 2.3: inbound resolver, a code from any system -> element. By code only, no LLM, no network, no patient data.

### `market-copy/shared/`
- `dm2-htn.rules.json` (734 lines)

### `plan-chunks/`
- `chunk-5.3a-node-input-coverage.md` (24 lines): Chunk 5.3a: every node input routed, validator side (written 2026-12-06, docs only; build after owner approval)

### `profiles/`
- `ckd.json` (71 lines)
- `dm2-htn.json` (36 lines)
- `dm2.json` (36 lines)
- `htn.json` (38 lines)

### `scripts/`
- `drill-coverage.js` (87 lines): IMPROVE_PLAN D01: which parts of each analytic result can be traced to source records. Runs every registered analytic in every offered mode
- `make-large-fixture.js` (67 lines): IMPROVE_PLAN T15: made-up data for a large import check, about 100,000 resources in each of three forms. No real patient data.
- `part3-walkthrough.js` (38 lines): Part 3 walk-through through the API (plan: PLAN_DM2_HTN_SYNTHETIC_AND_ANALYTICS.md, tasks 3.1 and 3.2).
- `sync-from-cohort.js` (133 lines): Copies named modules from the cohort app into this repo at a pinned commit (CD-2, no submodules).

### `templates/`
- 10 `.json` files: `ckd.json`, `data-quality.json`, `diabetes.json`, `dm2-comprehensive.json`, `dm2-htn-cardiometabolic.json`, `generic.json`, `htn-comprehensive.json`, `hypertension.json`, `medication-safety.json`, `post-admission.json`

### `test/`
- 250 `.js` files (tests, one per module or route): `about-ui.test.js`, `ai-audit-browser.test.js`, `ai-audit-route.test.js`, `ai-consent-browser.test.js`, `architecture-ui.test.js`, `audit.test.js`, `auth.test.js`, `batch-reserved.test.js`, `bp-charts.test.js`, `bundle-charts.test.js`, `case-allergy-enrich.test.js`, `case-allergy.test.js`, `case-analytics-cache.test.js`, `case-analytics-enrich.test.js`, `case-analytics-routes.test.js`, `case-analytics-run.test.js`, `case-analytics.test.js`, `case-caregaps-enrich.test.js`, `case-caregaps.test.js`, `case-catalog.test.js`, `case-changed.test.js`, `case-checks.test.js`, `case-ckd.test.js`, `case-comorbidity-enrich.test.js`, `case-comorbidity.test.js`, `case-compare-draw.test.js`, `case-compare-ui.test.js`, `case-compare.test.js`, `case-context-ui.test.js`, `case-control-enrich.test.js`, `case-control.test.js`, `case-criteria-routes.test.js`, `case-criteria-ui.test.js`, `case-criteria-views.test.js`, `case-criteria.test.js`, `case-diff.test.js`, `case-dm-htn.test.js`, `case-drill-route.test.js`, `case-drill.test.js`, `case-encounters.test.js` ...
- `case-summary-profile.golden.json` (400 lines)
- `drill-coverage.allow.json` (103 lines)
- `emr-feed.fixture.json` (78 lines)

### `test/browser/`
- `case-file-spec-server.js` (16 lines): Starts the real app (in-memory sign-in, fake pool) for test/browser/case-file-spec.check.py. Argument: demo | nodemo (SLICES_DEMO). Prints one JSON line.
- `market-ui-server.js` (24 lines): Starts the real app (in-memory sign-in, fake pool, a small Marketplace in a temp folder) for test/browser/market-ui.check.py. Prints one JSON line.
- `market-use-server.js` (23 lines): Starts the real app (in-memory sign-in, fake pool, a Marketplace in a temp folder offering one valid pathway) for test/browser/market-use.check.py. Prints one JSON line.
- `case-file-spec.check.py` (50 lines)
- `copd-case.check.py` (104 lines)
- `hf-case.check.py` (104 lines)
- `market-ui.check.py` (130 lines)
- `market-use.check.py` (58 lines)

### `test/fixtures/emr-bundles/`
- `pt-dm2-a.json` (228 lines)
- `pt-dm2htn-c.json` (388 lines)
- `pt-fever-d.json` (228 lines)
- `pt-htn-b.json` (288 lines)

<!-- FILEMAP:END -->
Refresh after adding or moving files: `python3 <EMR>/program/tools/gen_filemap.py . ARCHITECTURE.md`.

