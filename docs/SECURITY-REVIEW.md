# Security review: egress matrix, threat notes, non-guarantees

Row I3. Prototype for synthetic or de-identified, ethically approved and legally permitted data only (CD-11). Not for clinical use.
This is a self-review written from the code and the plan (`docs/PLAN_REFERENCE.md` sections 7.2, 9 and 10). It is **not** an independent
audit, a penetration test or legal advice. Statements below were read from the source; tests that back them are named, but at the time of
writing the tracker records that many of them have not yet been run (see the tracker log). Re-check after every change to a gated route.

## 1. Egress matrix

"Egress" means data leaving this server to a third party. Everything else stays between the browser, this server and its PostgreSQL.

| # | Path or feature | Tier | What leaves the server | Gate | Audit action | Notes |
|---|-----------------|------|------------------------|------|--------------|-------|
| 1 | Case analytics, templates, report, compare, multi, Explorer, readiness | None | Nothing | Sign-in and permission | `case.*`, `phi.*` | Every `Result` carries `egress: { sent: false }` (validator in `case-analytics.js`). Read-only pool. |
| 2 | `POST /api/llm/query/plan` | Query | The question, mode, view and column names, the demo dictionary. No patient data | Switch, consent | `llm.query_request` | The returned SQL is shown for review. |
| 3 | `POST /api/llm/query/run` | None | Nothing: the checked SQL runs locally on the read-only pool | Switch, consent | `llm.query_run` (SQL, mode, case count; never the result) | Re-checked on the server; edited SQL is never trusted. |
| 4 | `POST /api/llm/templates/recommend` | Query | A typed concept list (at most 10 short words), the mode, template keys, titles and analytic ids. No case data | Switch, consent | `llm.template_recommend` (count and hash) | Replies keep only known template keys. |
| 5 | `POST /api/enrichment/propose` | Query | Distinct record strings and candidate codes from the reference tables | Switch, consent | `ai.request` | The strings are record text, so this path is gated like case data. Decided strings are not sent again. |
| 6 | `POST /api/llm/case/preview` | Case data | Nothing yet: builds and holds the payload for the person to inspect | Switch, consent | `llm.preview` | Held in memory, single use, bound to user and session, 10 minute life. |
| 7 | `POST /api/llm/case/ask`, `/case/summary`, `/insights`, `/next-steps` | Case data | Exactly the previewed JSON (plus the question for ask; plus tried analytic ids for next-steps), from the browser to the AI service chosen in the Connect tab (the server sends nothing; it releases the messages and audits the release) | Switch, consent, a valid preview | `llm.case_data_sent` (user, time, case count, mode, model, feature, categories, bytes, SHA-256; never the payload, instructions or question) | Evidence check marks unverifiable findings. Egress badge on every reply. |
| 8 | `POST /api/llm/explore/start`, `/stop` | None | Nothing | Switch, consent | `llm.explore_start`, `llm.explore_stop` | A per-round reminder is shown. |
| 9 | `POST /api/llm/explore/continue` | Case data | One round's previewed Result, as row 7 | Switch, consent, a preview made for this round of this exploration | `llm.case_data_sent` | Never runs anything itself. |
| 10 | `POST /api/llm/explore/review` | None | Nothing: an approved or edited SQL runs locally on the read-only pool | Switch, consent | `llm.explore_review` | Rejecting runs nothing. |
| 11 | `POST /api/llm/test` | None (no case data) | One tiny prompt ("Reply OK") to the model gateway | Admin (`settings:llm`) | `settings.*` rule in `security.js` | Tests the saved key and model. |
| 12 | `POST /api/ehr/fetch`, `/api/ehr/test` | Inbound | Requests to the HAPI or FHIR server you name; no case data goes out | `data:import` plus import password, `attested:true` | `data.import` | Synthetic-only warning in the page. The server URL is chosen by the person: see threat T6. |
| 13 | `POST /api/synthetic/*`, `POST /api/import-fhir` | None | Nothing | `data:import`, import password, `attested:true` | `synthetic.*`, `data.import` | Generated data is held in the page until imported. |
| 14 | The web pages | None | No external script, style or font is loaded; the only URL text in `index.html` is a placeholder in the EHR form | n/a | n/a | Checked by `grep` for `http`; not enforced by a Content-Security-Policy (see section 3). |

What a case-data payload contains, by mode (CD-7): V1 text only, V2 codes without dates, V4 codes with dates. Identifiers are removed by
whitelist, the patient id becomes `CASE-n`, birth date becomes age, narratives are off unless ticked, dates can be shifted by one random
offset kept on the server, and caps apply (default 200 records, 60,000 bytes) with a visible truncation note. These options reduce what is
sent. They do not make identifiable data safe to send (CD-11).

## 2. Controls and where they are tested

| Control | Behaviour | Tests |
|---------|-----------|-------|
| Master switch | `LLM_CASE_DATA_ENABLED` is on only when exactly `true`; otherwise every gated route is 403 `LLM_DISABLED` and the database is not read | `test/llm-failclosed.test.js`, `test/llm-routes.test.js` |
| Consent | Per user, session and disclaimer version (`DISC-1`), stored in `llm_consent` with a hash of the session id; another session does not count | `test/llm-failclosed.test.js`, `test/llm-routes.test.js` |
| Preview before send | A send needs a held preview of the right feature; no preview, an expired one, another session's, or another feature's is 409 and nothing is sent | `test/llm-failclosed.test.js`, `test/llm-ask-route.test.js`, `test/llm-preview.test.js` |
| Exact payload | The released messages hold exactly the previewed JSON text; the hash is checked when it is taken from the store. Advisory: the browser makes the call and the server cannot see it | `test/llm-ask-route.test.js`, `test/llm-preview.test.js` |
| No key or model | Refused before any request leaves; no send recorded | `test/llm-failclosed.test.js` |
| Audit | Hash-chained audit log; send records hold no payload | `test/audit.test.js`, `test/llm-ask-route.test.js` |
| Read-only pool | Generated and edited SQL runs on `DATABASE_READONLY_URL`; the app fails closed at start when `REQUIRE_READONLY=true` and none is set | `test/readonly.test.js`, `test/query-runner.test.js` |
| Case scoping | Analytics and generated SQL see only scoped views of the basket's patients (`$1` id list, parameterised); `$` is refused in model SQL | `test/case-scope.test.js`, `test/llm-query.test.js` |
| Permission matrix | Every route is listed with its required role; a new route not in the list fails | `test/permissions.test.js` |
| No server model call | The server has no client, key or model route; `llm.js` exports none | `test/llm.test.js` |

## 3. Threat notes

| # | Threat | Mitigation in the code | Residual risk |
|---|--------|------------------------|---------------|
| T1 | Identifiable data sent to an external model | Attestation gate (import and LLM), de-identification defaults, mode minimisation, preview, caps, audit hash | A person can attest falsely. Free text can hold names the scrubber cannot find (the tests say so). The provider's retention is outside this app. |
| T2 | Model output taken as fact | Evidence-linked findings, "unverified" marking, "AI suggestion, not reviewed" labels, DISC-1 text | Verified only means the cited rows exist in what was sent, not that the statement is right. |
| T3 | Prompt injection in record text or in a question | Question and record text are sent as data; the model can only propose: SQL is re-checked (`checkQuery`) and run read-only after a person approves; template and code picks must be known keys or candidates | A model can still write a misleading answer or a poor query. |
| T4 | Model-written SQL reads too much or changes data | One SELECT, views and own CTEs only, mode rules, row cap, 60 s limit, READ ONLY transaction always rolled back, read-only database role | Depends on the read-only role being configured. Without `DATABASE_READONLY_URL` the app warns and falls back to the owner connection unless `REQUIRE_READONLY=true`. |
| T5 | One user reads another's cases, previews or templates | Owner checks (404 else) on case sets and user templates; previews and explorations bound to user and session | Every signed-in user with `app:access` can read any imported patient; there is no per-patient access control. |
| T6 | Server-side request forgery through the EHR fetch | Admin-level `data:import`, import password, attestation, synthetic-only warning | The server URL is free text for an authorised importer; no allow-list is applied. Deploy with network egress limits. |
| T7 | Secrets in logs, audit or replies | The API key is never returned; the session token is stored hashed; audit rows exclude payloads, questions, SQL results and record text; refusal bodies are tested for leaks | Application logs of other kinds were not reviewed. |
| T8 | Weak sign-in or session handling | Vendored `security.js` (cohort app) with roles, hashed sessions, lockout rules from the cohort app | Not independently reviewed here. `AUTH_DISABLED` exists for development and must never be set in deployment. |
| T9 | Script injection in the page | Record text is drawn with `textContent` only; report HTML is escaped | No Content-Security-Policy or security-header middleware was found in `server.js` or `security.js` by search; add one before any deployment beyond a trusted network. |
| T10 | Changes to vendored code drift from the cohort app | `vendor-pin.json` and a staleness test | A deliberate local edit is recorded with `--accept-local`, not re-reviewed. |

## 4. Non-guarantees

The app and this document do not promise any of the following:

- **De-identification.** Nothing here certifies that data is de-identified. Removing fields and shifting dates is data minimisation only.
- **Provider behaviour.** Once a payload leaves the browser for the AI service you chose, retention, logging and training use are governed by
  their terms, not by this app.
- **Correct or safe AI output.** Findings can be wrong, incomplete or invented. Nothing is medical advice, a diagnosis or a treatment
  recommendation. A qualified clinician must check each statement against the source record.
- **Clinical content.** Demo dictionaries, screening rules and thresholds are labelled demo (CD-8). Thresholds are off by default. They have
  not been clinically reviewed.
- **Legal compliance.** The disclaimer wording was drafted by the project owner's assistant, not by a lawyer. Have someone with a legal or
  ethics role confirm it before any use beyond synthetic data.
- **Completeness of this review.** It covers what the tracker's rows built. It did not cover the operating system, the network, the
  database host, backups, browser behaviour, dependency vulnerabilities (no `npm audit` result is recorded) or load and abuse testing.
- **Test status.** The tracker records that most tests from rows F onward were written but not all of them run together. A full run on
  PostgreSQL, plus `npm run smoke`, is needed before relying on any statement above.

## 5. Before any use beyond synthetic data

1. Run the full test suite and `npm run smoke` on PostgreSQL; fix failures.
2. Set `DATABASE_READONLY_URL` and `REQUIRE_READONLY=true`; confirm the role is SELECT-only.
3. Keep `LLM_CASE_DATA_ENABLED` unset unless case data may go to the chosen model provider; read that provider's retention terms.
4. Never set `AUTH_DISABLED` in deployment; change the admin and import passwords.
5. Add security headers and a Content-Security-Policy; limit outbound network access from the server (EHR fetch, model gateway).
6. Get the disclaimer and the data-use statement reviewed by a legal or ethics reviewer.
7. Run `npm audit` and review the result.
