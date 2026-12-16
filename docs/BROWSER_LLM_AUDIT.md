# Browser-only LLM audit (S34.19 / BL1)

> Status 2026-12-16 (S34.25): history. The server LLM code, the `/api/llm/*` routes and `LLM_CASE_DATA_ENABLED` are deleted; the policy is CD-15 in `DECISIONS.md`.

Docs only. No code changed. Written 2026-12-16 from a read of the repo at `736976e`.
Goal (owner 2026-12-15): the browser does every LLM step (build messages, send, read the reply, check it, show it). The server does no LLM work and has no `/api/llm/*`.
Builds on `docs/A1-LLM-AUDIT.md` (A1 removed the server's model call and key; this audit covers what A1 left).

## 1. What fails now (from the code; not run in a browser)
The app server and PostgreSQL were not started for this audit, so the failures below are read from the code, not reproduced. The first run in S34.20 should confirm them.

| Where it fails | Message the person sees | Cause in code |
|---|---|---|
| Every case-data button (summary, ask, preview, explorer, next steps, insights, query run) | "Sending case data to an AI model is switched off on this server." (403 `LLM_DISABLED`) | `requireCaseData` in `llm-routes.js`: `LLM_CASE_DATA_ENABLED` is not exactly `"true"` (default off) |
| Same buttons, after the switch is on | "Accept the AI data disclaimer in this session first." (403 `LLM_NO_CONSENT`) | consent row in `llm_consent` is tied to user, a hash of the session cookie and the disclaimer version; a new session or sign-out loses it |
| Same buttons, if the schema step was skipped | "llm_consent table is missing: run Initialize Schema first" (500) | table `llm_consent` is created only by Initialize Schema |
| Ask, summary, explorer round, after waiting | preview or ticket "expired" / "not found" | previews (10 min, 200 max), tickets and explorer sessions are held in server memory (`llm-preview.js`, `llm-prepare.js`, `llm-explore.js`); a server restart or a second instance loses them |
| Any call | "Waiting for the AI service" never ends | `index.html` shows this for any `/api/llm/` request; a failed server step looks like a slow model |
| Anything | the browser model call itself | works on its own (`llm-browser.js`, `/api/llm/*` not involved); so the failures are server steps, not the model |

Conclusion: the model call is already in the browser. Every failure above is a server gate or a server-held step, so moving those steps into the page removes the failure class.

## 2. Every route (18 under `/api/llm/`, all in `llm-routes.js`)
| Route | What it does now | Decision |
|---|---|---|
| `GET status` | switch, disclaimer version, consent | **Browser** (consent state, see section 6). Route deleted in S34.25 |
| `POST consent` | writes `llm_consent` | **Browser** or one small audit route (owner question, section 6) |
| `POST case/preview` | builds the de-identified payload, holds it | **Browser** (S34.20). Needs the case record: the page already loads it via the Explorer loader (`GET` record fetch stays, not an LLM route) |
| `POST case/ask`, `case/summary`, `insights`, `next-steps` | release the held messages | **Browser** (S34.21, S34.24) |
| `POST case/check` | checks the reply (`llm-evidence.js`) | **Browser** (S34.21) |
| `POST query/plan`, `query/check` | build query messages, check the reply (`llm-query.js`) | **Browser** (S34.22) |
| `POST query/run` | re-checks SQL, runs it on the read-only pool | **Server, renamed** to a non-LLM route (S34.22); keeps the SQL guard and `query-runner.js` |
| `POST templates/recommend`, `templates/check` | messages and reply check (`llm-recommend.js`) | **Browser** (S34.24) |
| `POST explore/start`, `stop`, `continue`, `check` | explorer session held on the server | **Browser**, session state in the page (S34.23) |
| `POST explore/review` | approve a proposed query and run it | **Browser** decides; the run goes to the same guarded non-LLM run route (S34.23) |

## 3. Files
| File | Lines | Decision |
|---|---|---|
| `llm-browser.js` | 112 | **Keep** (already the browser client) |
| `llm-routes.js` | 399 | **Delete** in S34.25 (the guarded run route moves to a non-LLM file in S34.22) |
| `llm.js` | 168 | Payload whitelist, de-identification, caps, hash move to the browser in S34.20; server file **deleted** S34.25 |
| `llm-prepare.js` | 40 | **Move** to browser (S34.20), delete from server |
| `llm-preview.js` | 72 | **Move** to browser (S34.20) |
| `llm-evidence.js` | 87 | **Move** to browser (S34.20 / S34.21) |
| `insight-prompt.js` | 103 | Already served to the browser (listed in `server.js` static files); **keep** as browser module |
| `llm-explore.js` | 145 | **Move** to browser (S34.23) |
| `llm-nextsteps.js` | 78 | **Move** to browser (S34.24) |
| `llm-recommend.js` | 81 | **Move** to browser (S34.24) |
| `llm-query.js` | 183 | Prompt and reply parsing **move** to browser (S34.22). `checkQuery`, `QUERY_ALIASES`, `VIEW_OPTIONS` are imported by `query-runner.js`: the **SQL guard stays on the server**, split into a non-LLM file (for example `sql-guard.js`) |
| `enrichment-propose.js` | | Imports `LlmError` from `llm.js` and is called from `llm-routes.js`; **move to browser** (S34.24); table `code_enrichment` and its `llm_pick` column stay (data, not LLM code) |
| `query-runner.js` | | **Keep**; change its import from `llm-query` to the guard file |
| `server.js` | | Remove the `llm-routes` mount (line 758); keep `llm-browser.js` and `insight-prompt.js` static; comment lines 754 to 757 |
| `security.js` | | Audit rules for `llm.*` (lines 759 to 767) and the "llm.js records" comment: **rewrite** per the owner answer; the run route keeps its audit rule (`llm.query_run` renamed) |
| `http-headers.js` | | `connect-src` allows `http:` and `https:` for the browser's LLM call: **keep**; reword the LLM comment only |
| `e2e-case.js` | | Uses consent, preview and the switch: **rewrite** around the browser path (S34.25) |
| `index.html` | | LLM panel, query box, explorer, ask, summary, templates, status (about 20 call sites, lines 2272 to 3809 and 275): **rewrite calls** in S34.21 to S34.24; About tab text (line 4803) in S34.25 |

## 4. Table, env, audit keys
| Item | Decision |
|---|---|
| Table `llm_consent` (`server.js` 221 to 222; also in `SENSITIVE_TABLES` and in the schema test) | Depends on the owner answer. If consent is browser-only: **drop use**, keep the table out of new schema, leave existing rows alone (no destructive migration without the owner) |
| Env `LLM_CASE_DATA_ENABLED` | **Remove** (S34.25). The browser has no server switch; the person's own endpoint and key are the control |
| Env `OPENROUTER` / key | none left (A1 done) |
| Error codes `LLM_DISABLED`, `LLM_NO_CONSENT`, `LLM_BAD_REPLY` | `LLM_BAD_REPLY` moves with the browser checks; the other two go |
| Audit actions `llm.consent`, `llm.query_request`, `llm.template_recommend`, `llm.explore_start`, `llm.explore_stop`, `llm.explore_review`, `llm.preview`, `llm.case_data_sent`, `llm.query_run` | see section 6; only `query_run` (renamed) stays by default |

## 5. Tests (59 test files mention `llm_consent`, `llm-routes` or `/api/llm`; 33 are named `llm-*`)
Most of the 59 only mention the consent table in a shared database setup helper, so they need a one-line change, not a rewrite.
- **Move to browser form, same cases** (S34.20 to S34.24): `llm-payload`, `llm-deid`, `llm-caps`, `llm-preview`, `llm-evidence`, `llm-explore`, `llm-recommend`, `llm-query` (reply parsing), `insight-prompt*`, and the `*-ui` tests.
- **Delete with their route** (S34.25): `llm-routes`, `llm-preview-route`, `llm-preview-server`, `llm-ask-route`, `llm-summary-route`, `llm-insights-route`, `llm-nextsteps-route`, `llm-query-route`, `llm-recommend-route`, `llm-explore-route`, `llm-explore-continue`, `llm-explore-review`, `llm-failclosed`.
- **Keep**: `llm-browser*`, `llm-query-run-route` (renamed, guard tests unchanged), `query-runner`, `readonly`.
- **One-line fix** (shared setup mentions `llm_consent`): the many `case-*` and DB tests.

## 6. Owner question (ANSWERED 2026-12-16: B, with a failed audit call blocking the send)
With nothing sent through the server, where do consent and the "case data left the app" audit entry live?
- **A. Browser only.** Consent is shown and kept in this browser (not in `localStorage` with the key unless you want it to persist); no server audit of data release. Simplest, fewest failures. Cost: the server can no longer prove that data was sent, and `llm.case_data_sent` disappears from the audit log.
- **B. Browser plus one small non-LLM audit route** (for example `POST /api/audit/data-release`, body: feature, mode, number of cases, byte count, hash; never the data). The browser calls it when it sends, and consent is recorded the same way. Keeps the audit trail; the server still cannot see what the browser finally sends (the About tab already says this). Cost: one route and one rule; a failed audit call must either block the send or be shown as a warning (needs your choice).
Recommendation: **B**, with a failed audit call blocking the send, because this app handles clinical data and the audit entry is the only record. **Decision: B.** S34.20 to S34.24 build the message steps and do not touch consent. The audit route and the browser consent step are added in S34.25 (the row now includes them); S34.25 deletes the server consent use and `llm.*` audit rules except the new data-release rule and the renamed query-run rule.

## 7. Rows S34.20 to S34.25
| Row | Result of the audit |
|---|---|
| S34.20 | **Split** a to c (size M: five server files plus the page loader). a: whitelist, de-identification, caps, hash (`llm.js`) as one browser module with the server cases as tests. b: preview store and ticket store (`llm-preview.js`, `llm-prepare.js`). c: evidence check and `insight-prompt.js` wiring, page loads the record |
| S34.21 | Confirmed (summary, ask, `case/check`). Size S |
| S34.22 | **Split** a, b: a. query plan and reply check in the browser; b. move the SQL guard to its own file and rename the run route. The guard keeps its tests |
| S34.23 | **Split** a, b: a. explorer session in the page, start, stop, continue, check; b. review and approve, run through the guarded route |
| S34.24 | **Split** a to c: enrichment proposals; template recommend; next steps and insights |
| S34.25 | **Split** a, b: a. delete routes, files, mount, env switch; b. tests, audit rules, docs, About tab, `e2e-case.js`. Gives the final delete list. Needs the owner answer in section 6 |
