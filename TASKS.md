# VibeRounds Case-Based Clinical Analytics App: task list

> **PARKED (owner 2026-12-22): do not pick tasks from this file.** All work is tracked in the EMR repo: [M19](https://github.com/avi33tbtt/Vibe-Rounds---EMR/blob/main/program/plan/M19.md). Kept as history.

Repo worked on: `VibeRounds-Case-Based-Clinical-Analytics-App` (the Clinical Analytics app is the reference for the knowledge graph and AI insights).

## How we work
- Say **do next** and I do the first task marked `[ ]`, then mark it `[x]`.
- Every task ends with a zip of the **changed files only**, a list of **files to delete** (if any), and the question: **run tests, or do next?**
- A task that turns out too big is split into `a / b / c` sub-tasks here before work starts.
- `[~]` = in progress, `[x]` = done, `[!]` = blocked (reason noted).

## Decisions I am assuming (tell me if any is wrong)
1. **The LLM runs from the browser.** The key, model and endpoint are saved in this browser (localStorage) on the Connect tab and every AI call goes browser -> your LLM. The server never holds a key and never calls an LLM.
2. **Server keeps only non-LLM safety code**: building and previewing the payload (whitelist, de-identification, caps, hash) and the SQL guard. Those protect patient data, they do not call a model. Everything that talks to a model is removed from the server.
3. **Saved outputs** are stored on the server per signed-in user (like case sets), because outputs can be large and patient-level. Download/load of .json stays.
4. The project site `https://avi33tbtt.github.io/` could not be fetched from my sandbox, so the header link is built as a plain external link styled like the database chip.

## Group A: Browser-side LLM, server LLM removed
- [x] **A1** Audit: list every server file, route, env var, table and test that touches an LLM; classify each as *delete*, *keep (pure, no network)* or *rewrite*. Output: the exact delete list.
- [x] **A2** Browser LLM client (`llm-browser.js`): settings in localStorage (endpoint, key, model; presets OpenRouter / OpenAI-compatible / local Ollama), `chat()`, `test()`, safe error messages, key never logged.
- [x] **A3** Connect tab: replace "AI settings (OpenRouter), admin only, saved on the server" with the browser settings card (save, clear, test, shows last 4 characters of the key).
- [x] **A4** Server: change `/api/llm/*` so it only prepares things (payload preview, consent status) and returns messages to send. No outbound call, no key.
  - [x] A4a case summary + ask-about-case
  - [x] A4b query plan and run (SQL guard stays on the server)
  - [x] A4c AI case explorer rounds
  - [x] A4d code-enrichment proposals + template recommend + next steps
- [x] **A5** Browser side of each feature in A4 (sends to the user's LLM, posts the reply back for validation where needed).
  - [x] A5a summary + ask
  - [x] A5b query
  - [x] A5c explorer
  - [x] A5d enrichment proposals, template recommend, next steps (next steps has no page button yet: its browser side comes with E2/E3)
- [x] **A6** Delete server LLM code: `llm.js` network client, `llm-stub.js`, `llm-send.js`, settings and test routes, `OPENROUTER_*` in `.env.example`, `createClient` wiring in `server.js`. Give the final delete list.
- [x] **A7** Fix tests (replace stub-gateway tests with browser-client tests), update README, DECISIONS, docs, About tab.
  - [x] A7a `e2e-case.js` (browser stand-in), `scaffold`, `permissions` tests
  - [x] A7b rewrite the stub-based tests: `llm`, `llm-query`, `llm-recommend`, `enrichment-propose*`, `drill-llm`
  - [x] A7c rewrite the stub-based route tests: `llm-ask/summary/insights/nextsteps/query/recommend/explore*/failclosed-route`
  - [x] A7d README, DECISIONS, `docs/SECURITY-REVIEW.md`, `docs/PLAN_REFERENCE.md`, About tab

## Group B: Knowledge graph on Patient Data Explorer
- [x] **B1** Build the per-patient graph data (patient, conditions, medications, labs, procedures, encounters; links from co-timing and the terminology relations) from the already-loaded patient record.
- [x] **B2** Port the canvas graph from the Clinical Analytics app (`KGC`): drag, zoom, hover, node-type colours, focus on a node.
- [x] **B3** Add a "Knowledge graph" tab inside the patient preview drawer; it redraws for the selected patient.
- [x] **B4** Filters (node types, link types), download PNG and JSON, keyboard and mobile behaviour.
- [x] **B5** Tests.

## Group C: Project site link
- [x] **C1** Add a header chip linking to `https://avi33tbtt.github.io/` (new tab, `rel="noopener"`), same look as the "database: connected" chip, with working light/dark and mobile layout.

## Group D: Saved case sets visibility
- [x] **D1** Make "Saved case sets" a clearly visible card (not a collapsed fold): title, count badge, open by default when sets exist, strong contrast, empty-state text.
- [x] **D2** Show the same list as a compact picker on the Explorer/Workspace so it is never hidden; keep Open / Rename / Delete actions visible.

## Group E: AI insights on Output tab
- [x] **E1** Insight prompt builder in the browser (like the Clinical Analytics app): strips patient-id columns, caps rows, keeps the SQL/analytic name and parameters.
- [x] **E2** "AI insights" button on every analytic section of the output (table + chart aware).
- [x] **E3** "Overall insights" button that analyses all sections together (uses the per-section insights when present).
- [x] **E4** Show results under each section and at the top, with a "not medical advice / AI-written" label, retry and copy; keep insights with the saved output.
- [x] **E5** Tests. `test/insight-prompt.test.js` and `test/insight-prompt-edge.test.js` (ragged rows, caps, id-like columns, timeline lanes, series cut, overall skipping and the total cap); 14 tests pass.

## Group F: Save / open saved outputs
- [x] **F1** Server table + routes `saved_outputs` (per user: list, save, open, rename, delete; size limit; audit entry).
- [x] **F2** Output tab UI: "Save output", "Saved outputs" list, "Open", "Rename", "Delete"; saving includes insights from E.
- [x] **F3** Keep the existing Download JSON / Load .json working with the same format (version field).
- [x] **F4** Tests. `test/saved-outputs-db.test.js` (server) and `test/saved-outputs-ui.test.js` (fake-DOM test of the Saved outputs card: list as text, save, update, errors, two-step delete, rename, open); UI file 5 tests pass.

## Order I suggest
A1 -> A2 -> A3 -> A4/A5 -> A6 -> A7, then C1, D1, D2, B1-B5, E1-E5, F1-F4 (E and F depend on A2).

## Log
| Task | Status | Zip | Files to delete |
|------|--------|-----|-----------------|
| A1 | done | A1-changed-files.zip | none yet (list in docs/A1-LLM-AUDIT.md section 9; deleted in A6/A7) |
| A2 | done | A2-A4b-changed-files.zip | none |
| A3 | done | A2-A4b-changed-files.zip | test/llm-settings-ui.test.js |
| A4a | done | A2-A4b-changed-files.zip | none. Note: `llm.case_data_sent` is written when the server releases the messages. Summary and ask buttons wait for A5a |
| A4b | done | A2-A4b-changed-files.zip | none. Note: query buttons wait for A5b |
| A4c | done | A4c-A5b-changed-files.zip | none. Explorer buttons wait for A5c |
| A4d | done | A4c-A5b-changed-files.zip | none. Template AI suggestions and code proposals wait for A5d. Insights and next steps have no page buttons yet (E group / A5d) |
| A5a | done | A4c-A5b-changed-files.zip | none |
| A5b | done | A4c-A5b-changed-files.zip | none |
| A5c | done | A5c-A5d-changed-files.zip | none. Explorer Send: continue -> your LLM -> check (a failed model call is posted as `failed: true`, so the round closes) |
| A5d | done | A5c-A5d-changed-files.zip | none. Template AI suggestions and enrichment Propose (one model call per batch; failed batches are counted) now run in the browser. Next steps: no page button yet, done with E2/E3 |
| A6 | done | A6-changed-files.zip | llm-stub.js, llm-send.js, test/llm-stub.test.js, test/llm-send.test.js, test/llm-settings-route.test.js, test/llm-settings-ui.test.js. Note: `e2e-case.js` and about 17 tests still use the stub or `createClient` and are fixed in A7. Start-up now deletes the `openrouter_*` rows from `app_settings` |
| A7a | done | A7a-changed-files.zip | none. `test/llm-routes.test.js` still passes dummy `OPENROUTER_*` env values on purpose (it checks they never leak) |
| A7b | done | A7b-changed-files.zip | none. Also removed `generateQuery` and `planQuery` from `llm-query.js` (unused leftovers) and restored the `batch` size check in `prepareProposals`. `test/drill-llm.test.js` D10c fails on the original repo too (vm cross-realm `deepStrictEqual`), not touched |
| A7c | done | A7c-changed-files.zip | none. The 11 route tests only used the stub as a decoy, so it was removed. `vendor-pin.json` records the A6 edit to `security.js` (`--accept-local`). Other failing files (`case-compare-ui`, `first-run-cases`, `import-sources`, `llm-evidence`, `output-ui`, `ui-drill`, `drill-llm` D10c) fail on the original repo too |
| A7d | done | A7d-changed-files.zip | none. Disclaimer wording changed but version still DISC-1 (decision noted in DECISIONS.md) |
| C1 | done | C1-changed-files.zip | none. `test/ui-shell.test.js` now allows this one external link (navigation only, no loaded resource) |
| D1 | done | D1-changed-files.zip | none. Saved case sets is now always-visible card (`div#wsSaved`) with a count badge, an accent border when sets exist and an empty-state text; `ui-wsnav` and `ui-wsempty` tests updated (it is no longer a fold) |
| D2 | done | D2-changed-files.zip | none. Picker is on the Patient Data Explorer; the Case workspace already shows the full list since D1 |
| B1 | done | B1-changed-files.zip | test/llm-send.test.js, test/llm-stub.test.js, test/llm-settings-route.test.js, test/llm-settings-ui.test.js (left over from A6). Also restores `llm.js`, deleted by mistake in commit 8a64783 (the server could not start). New `patient-graph.js` builds the graph in the browser from the loaded record; nothing draws it yet (B2/B3). `test/permissions.test.js` lists the two new public script routes. Allergies and immunizations are not graph nodes |
| B2 | done | B2-changed-files.zip | none new. `patient-graph-view.js` is served and loaded but not yet placed on the page (B3). Pinch zoom, keyboard and mobile behaviour are B4 |
| B3 | done | B3-changed-files.zip | none new. Drawer has Record / Knowledge graph views; the graph uses the loaded record (no extra request or audit entry). Seen on a phone-width screen: a long node name can be cut at the canvas edge (for B4) |
| B4 | done | B4-changed-files.zip | none new. Node and link type tick boxes; PNG and JSON downloads (made in the browser, they hold patient data and are not written to the audit log); keyboard control; pinch zoom; names near the edge are kept inside. Pinch not yet tried on a real device |
| B5 | done | B5-changed-files.zip | none new. Fixed a freeze found while testing: layout of about 2,800 nodes took 39 s, now about 3 s (fewer rounds for big graphs). `test/patient-graph-db.test.js` passed on a scratch PostgreSQL 16; it needs `TEST_DATABASE_URL` and is skipped without it |
| E1-E4 | done | E-changed-files.zip | none new. `insight-prompt.js` builds the prompt (id columns, id-shaped values, case ids, record references removed; rows, cells, text capped; cuts stated). The Output tab has AI insights per section and Overall insights: it needs a saved AI model, the server switch and the accepted disclaimer, shows the exact text first and sends only on Send. Sends go browser to your AI service and are NOT in the server audit log (the older server-prepared insights route is). Notes are kept in memory, labelled AI-written / not medical advice, and travel in Download JSON / Load .json under `insights`. E5 (tests) left open: tests for E1-E4 are already in `test/insight-prompt.test.js` and `test/insight-ui.test.js`; E5 can add edge cases |
| F1-F3 | done | F-changed-files.zip | none. New `saved-outputs.js` (routes under `/api/saved-outputs`, owner-private, 5 MB each, 100 per user, audited as `phi.output_list`, `output.save`, `phi.output_view`, `output.update`, `output.delete`) and table `saved_outputs` (blocked for the read-only role; `security.js` and `db-readonly.sql` edits recorded in `vendor-pin.json`). Output tab has a Saved outputs card (Save, Save changes, Open, Rename, Delete). Download JSON / Load .json keep the same file; the server stamps `outputVersion: 1` and Load refuses other versions; Download is not stamped because `output-ui.test.js` requires the exact Result. `test/insight-ui.test.js` regex now allows `outputVersion`. `test/saved-outputs-db.test.js` passes on PostgreSQL 16 (needs `TEST_DATABASE_URL`). F4 left open: a fake-DOM test for the card (checked in a real browser instead). Full suite: same 15 failures as the original repo |
