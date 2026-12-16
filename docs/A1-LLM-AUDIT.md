# A1: LLM audit (server-side LLM removal)

> Status 2026-12-16 (S34.25): history. The server LLM code, the `/api/llm/*` routes and `LLM_CASE_DATA_ENABLED` are deleted; the policy is CD-15 in `DECISIONS.md`.

Scope: every server file, route, env var, table and test that touches an LLM.
Classes: **DELETE** (gone for good), **KEEP** (pure, no network: stays as is), **REWRITE** (stays, but loses its model call or is rebuilt around the browser client).
Nothing in this task changes code. Later tasks do the work (task in brackets).

## 1. The only places that call a model (the thing being removed)
| Where | What |
|---|---|
| `llm.js` `createClient` -> `chat()` / `test()` | The single outbound call, to `https://openrouter.ai/api/v1/chat/completions` (`OR_URL`) using the global `fetch`. |
| `llm-send.js` `sendPreview` | Calls `client.chat` with the held preview. |
| `llm-query.js` `generateQuery`, `planQuery` | Call `client.chat`. |
| `llm-recommend.js` `recommend` | Calls `client.chat`. |
| `enrichment-propose.js` `proposeBatch`, `proposeCodes` | Call `client.chat`. |
| `llm-routes.js` | `POST /api/llm/test` (tiny prompt) and every route that passes `client` to the files above. |

No other server file makes an LLM call. (`knowledge.js` and `smoke.js` use `fetch` for FHIR and self-tests only; unrelated.)

## 2. Server files
| File | Class | Detail |
|---|---|---|
| `llm-stub.js` | **DELETE** (A6) | Fake OpenRouter gateway for tests; meaningless once the server never calls out. Replaced by browser-client tests (A7). |
| `llm-send.js` | **DELETE** (A6) | Server-side "send the previewed payload to the model". The browser sends instead. Its rules (exact previewed JSON, once, audit `llm.case_data_sent`) move to A4a/A5a: the browser posts a "sent" notice and the server audits it. |
| `llm.js` | **REWRITE** (A6) | Remove: `createClient`, `OR_URL`, `HTTP_MSG`, `getConfig`, `savedSettings`, `publicView`, `cleanSave`, `saveSettings`, key/model constants. **Keep (pure):** `LlmError`, `serialize`, `sha256`, `buildPayload` and its de-identification/caps helpers, `FEATURES`, `PAYLOAD_MODES`, `caseDataEnabled`. |
| `llm-routes.js` | **REWRITE** (A4) | Delete `GET/POST /api/llm/settings`, `POST /api/llm/test`. Keep `status`, `consent`, `requireCaseData`, `case/preview`, `explore/start|stop`. Every other route stops calling a model and instead returns messages to send (A4a-d) and accepts the reply for validation (A5). |
| `llm-preview.js` | **KEEP** | In-memory preview store; pure. Still binds "what was shown" to "what the browser may send" (confirm in A4a). |
| `llm-evidence.js` | **KEEP** | Verifies cited rows exist in the sent payload. Pure; now runs on the reply the browser posts back. |
| `llm-explore.js` | **KEEP** | Explorer session store and round prompt/reply parsing. Pure. |
| `llm-nextsteps.js` | **KEEP** | Prompt builder and reply parser. Pure. |
| `llm-query.js` | **REWRITE** (A4b) | Keep `buildMessages`, `checkQuery`, `parseReply`, `COLUMNS`, aliases. Remove `generateQuery`, `planQuery` (they take a `client`). The repair step becomes a second browser round trip. |
| `llm-recommend.js` | **REWRITE** (A4d) | Keep `cleanConcepts`, `buildMessages`, `parseReply`. Remove `recommend`. |
| `enrichment-propose.js` | **REWRITE** (A4d) | Keep `buildMessages`, `cleanReply`, `PROMPT_VERSION`, store/UPSERT logic. Remove `proposeBatch`'s model call; `proposeCodes` splits into "prepare batches" and "store the validated reply". |
| `query-runner.js` | **KEEP** | Imports only `checkQuery`, `QUERY_ALIASES`, `VIEW_OPTIONS` from `llm-query.js`; SQL guard stays on the server. |
| `explorer.js` | **KEEP** | `explorerLoadCase` for the preview; comment mentions LLM only. |
| `case-analytics.js` | **KEEP** | Provider kind `'llm'` and its honesty rule are validation only. |
| `server.js` | **REWRITE** (A6) | Remove `llmFetch` option and the `createClient({ fetchImpl })` wiring (line ~621). Keep `llm_consent` table and `SENSITIVE_TABLES`. |
| `security.js` | **REWRITE** (A4/A6) | Delete permission rule `settings:llm` (line ~208) and audit rules `settings.llm_update`, `settings.llm_test` (~664-665). Keep/adjust the other `/api/llm/*` audit rules; the `llm.case_data_sent` event must still be written (see A4a). Update its self-test lines. |
| `e2e-case.js` | **REWRITE** (A7) | Uses `createStub`; switch to a browser-client stand-in. |
| `db-readonly.sql`, `vendor-pin.json`, `package.json` | **KEEP** | Only mention `llm_consent` / the word LLM. No change except the package description (optional wording, A7). |

## 3. Routes
| Route | Class |
|---|---|
| `GET /api/llm/settings`, `POST /api/llm/settings`, `POST /api/llm/test` | **DELETE** (A6) |
| `GET /api/llm/status`, `POST /api/llm/consent` | **KEEP** (`configured` field in status: remove, since the server has no key; A4a) |
| `POST /api/llm/case/preview` | **KEEP** |
| `POST /api/llm/case/ask`, `/case/summary` | **REWRITE** (A4a) |
| `POST /api/llm/query/plan` | **REWRITE** (A4b) |
| `POST /api/llm/query/run` | **KEEP** (no model; SQL guard) |
| `POST /api/llm/explore/start`, `/stop` | **KEEP** |
| `POST /api/llm/explore/continue`, `/explore/review` | **REWRITE** (A4c) |
| `POST /api/llm/insights`, `/next-steps` | **REWRITE** (A4d / E-group) |
| `POST /api/llm/templates/recommend` | **REWRITE** (A4d) |
| `POST /api/enrichment/propose` | **REWRITE** (A4d) |
| `GET /api/enrichment/proposals`, `/coverage`, `PUT .../decision`, `POST .../bulk-approve` | **KEEP** (no model) |

## 4. Environment variables
| Var | Class |
|---|---|
| `OPENROUTER_API_KEY` | **DELETE** (A6): `.env.example`, `docs/DEPLOY.md` row, tests |
| `OPENROUTER_MODEL` | **DELETE** (A6): same places |
| `LLM_CASE_DATA_ENABLED` | **KEEP**: still the master switch for building/previewing patient payloads |

## 5. Database
| Item | Class |
|---|---|
| `app_settings` table | **KEEP the table** (shared shape with the cohort app, sensitive-table lists reference it). Its only LLM use is the rows `openrouter_api_key` and `openrouter_model`; **A6 must delete those two rows** on start-up or in a migration note so no key stays on the server. |
| `llm_consent` table | **KEEP** (consent per session and disclaimer version is unchanged) |
| `code_enrichment.llm_pick`, `model`, `prompt_version` | **KEEP** (storing a validated proposal, written by the server from the browser's reply) |

## 6. Browser (`index.html`)
| Lines (approx.) | Feature | Class |
|---|---|---|
| 361-389 | AI settings card -> `/api/llm/settings`, `/api/llm/test` | **REWRITE** (A3: browser settings card) |
| 1771-1859 | consent, status, case preview | **KEEP**, small edit |
| 1931-1965 | query plan / run | **REWRITE** (A5b) |
| 1991-2021 | template recommend | **REWRITE** (A5d) |
| 2035-2133 | AI case explorer | **REWRITE** (A5c) |
| 2152, 2228 | enrichment propose | **REWRITE** (A5d) |
| 2481-2564 | ask and summary | **REWRITE** (A5a) |

## 7. Tests (about 60 files)
**DELETE with their module (A6/A7):** `llm-stub.test.js`, `llm-send.test.js`, `llm-settings-route.test.js`, `llm-settings-ui.test.js`.
**REWRITE (they build a stub gateway / `createClient` and assert a server model call):** `llm.test.js`, `llm-ask-route`, `llm-summary-route`, `llm-insights-route`, `llm-nextsteps-route`, `llm-query-route`, `llm-query` (7 stub uses), `llm-recommend-route`, `llm-recommend`, `llm-explore-route`, `llm-explore-continue`, `llm-explore-review`, `llm-failclosed`, `drill-llm`, `enrichment-propose`, `enrichment-propose-route`, `enrichment-propose-store`.
**Small edits (mention `OPENROUTER`, `/api/llm/settings` or the settings card):** `llm-routes.test.js`, `permissions.test.js`, `scaffold.test.js`.
**UI tests that read `index.html`, update with A5:** `llm-ask-ui`, `llm-summary-ui`, `llm-query-ui`, `llm-explore-ui`, `llm-panel-ui`, `llm-preview-ui`, `llm-custom-analytics-ui`, `templates-ai-ui`, `llm-preview.test.js`.
**KEEP as is (pure):** `llm-caps`, `llm-deid`, `llm-payload`, `llm-evidence`, `llm-explore`, `llm-preview-route`, `llm-preview-server`, `llm-query-run-route`.
Other test files in the grep list only name "llm" in passing (e.g. `case-*-enrich`, `readonly`, `audit`); no change expected.

## 8. Docs
`README.md`, `DECISIONS.md`, `docs/DEPLOY.md`, `docs/SECURITY-REVIEW.md` (route table rows 2, 4, 7, 9, 11), `.env.example`, `CASE_APP_PLAN_AND_TRACKER.md`, `IMPROVE_PLAN.md`: update in A7 (`.env.example` in A6).

## 9. Exact delete list
Files deleted outright in A6/A7:
- `llm-stub.js`
- `llm-send.js`
- `test/llm-stub.test.js`
- `test/llm-send.test.js`
- `test/llm-settings-route.test.js`
- `test/llm-settings-ui.test.js`

Code deleted inside kept files: `llm.js` (client, settings, key code), `llm-routes.js` (settings/test routes and every `client` use), `llm-query.js` (`generateQuery`, `planQuery`), `llm-recommend.js` (`recommend`), `enrichment-propose.js` (model call), `server.js` (`llmFetch`, `createClient` wiring), `security.js` (`settings:llm`, `settings.llm_update`, `settings.llm_test`), `.env.example` and `docs/DEPLOY.md` (`OPENROUTER_*`).
Data deleted: `app_settings` rows `openrouter_api_key`, `openrouter_model`.

## 10. Points to decide before A4 (flag, not blocking)
1. `llm.case_data_sent` audit: today the server writes it when it sends. With browser sending, the server can only record what the browser reports. Proposal: browser posts `{ previewId }` to a small "sent" endpoint right before the call; server records it, using the held preview (so hash and size still come from the server's copy).
2. The "exact previewed JSON only" guarantee becomes advisory (the browser could send something else). Proposal: state this in the About text and SECURITY-REVIEW; the payload is still built and de-identified on the server.
3. `llm-preview.js` store: keep it for the hash/audit binding (see 1).
