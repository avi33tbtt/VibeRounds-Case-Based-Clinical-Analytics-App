# DECISIONS: VibeRounds Case Based Clinical Analytics App

Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.

Written by row A1 on 2026-12-02. Source: `CASE_APP_PLAN_AND_TRACKER.md` section 2 and section 3.
Status of every decision below: **ACCEPTED** by the repo owner on 2026-12-02 ("default is good", plus the answers recorded in section 3).
Rule for changes: never edit a row after it is accepted. Add a new row that supersedes it (`CD-12 supersedes CD-6`) and say why.

## Decisions

| ID | Decision | Accepted position |
|----|----------|-------------------|
| CD-1 | What is a "case"? | One patient in one batch. A **Case Set** is 1 to 20 cases. An optional **index event** (a diagnosis or admission) plus window narrows the time frame inside a case. Per-case analytics, side-by-side comparison; no pooled statistics. |
| CD-2 | New repo or extend the cohort app? | **New repo** `VibeRounds-Case-Based-Clinical-Analytics-App`. Copy needed modules from the cohort app with a pinned commit and a staleness test (the Studio's ED-11 pattern, no submodules). The cohort app's modules are huge (`analytics.js` 3,690 lines); do not drag cohort features along. |
| CD-3 | Stack | Same as the cohort app: Node 18+, Express 5, `pg`, `dotenv`, one `index.html`, no build step, each module has `--selftest`, `npm test` and `npm run smoke`. No new dependency without your OK. |
| CD-4 | Database | **Same table shape as the cohort app** (`fhir_*_<batch>`), so one imported batch works in both apps. You may point both apps at one database or use a separate one. Case app adds only its own small tables (section 6). |
| CD-5 | Three intelligence sources, one contract | A single `Provider` interface (section 7). Templates, LLM and the future library all return the same `Result` shape, so the Output, report and compare views never care where a result came from. |
| CD-6 | LLM data policy | **LLM case-data features are OFF by default** (`LLM_CASE_DATA_ENABLED=false`). Two tiers: *Query tier* sends only the question and the table/column list, SQL runs locally; *Case-data tier* sends case data. Case-data tier needs a per-session acceptance of the disclaimer, a data preview, de-identification options and an audit row. Section 9. |
| CD-7 | Mode meaning | V1 to V5 mean exactly what they mean in the cohort app (README "The five modes"). In the LLM case-data tier the mode also sets **what is sent**: V1 text only, V2 codes without dates, V4 codes with dates. Mode is data minimisation too. |
| CD-8 | Clinical content | All clinical wording, thresholds and template content are **demo content** until the named content owner, **Avinash**, reviews it (same rule as ED-2 in the Studio). Thresholds in templates ship `enabled: false` except obvious data-quality checks. Review is recorded per template (`reviewed_by`, `reviewed_at`). |
| CD-9 | FHIR | FHIR is the **input** format of this app (as in the cohort app). Inside the Studio ecosystem FHIR is not an internal format (ED-20), so the library adapter (phase J) is a deliberate translation step, not a shortcut. |
| CD-10 | Small-cell rule | The cohort app hides groups under 5 patients. For a single case that rule does not apply; the privacy control moves to the **LLM egress** (section 9). The optional "case versus population" context (row K2) keeps the small-cell rule. |
| CD-11 | Data-use rule | **Only de-identified, ethically approved and legally permitted data may be used.** Import tab: notice plus attestation checkbox that blocks import until ticked. LLM panel: same statement in the disclaimer plus attestation. The app's own de-identification options reduce what is sent; they are data minimisation, **not** a certification that data is de-identified, and the user remains responsible for the attestation. |
| CD-12 | Reference ranges (supersedes CD-8 for lab ranges only) | CD-8 said no range or abnormal flag is applied. Now a lab result is judged, per code and unit, in this order: a range a reviewer saved in the app; the range stored on the result; the source flag; a built-in **demo default** (about 40 rows, on by default, switchable off in the Reference ranges tab). Every demo-default range is labelled "demo default, not clinician reviewed" in the output and tagged UNREVIEWED in the report. A reviewer range with no reviewer name is also shown as not clinician reviewed. Nothing else is guessed: no range means "not judged", and a result in another unit is "not judged: unit differs". No unit conversion. All other thresholds, goals and template content stay under CD-8. |
| CD-13 | Sex and age bands | A range can be limited to a sex and a whole-year age band (from included, to excluded). The most specific band that fits wins (sex and age, sex, age, general). If the patient's sex or age is unknown, only ranges without that limit apply. Ranges stored on the result and source flags are the lab's own judgement, so sex and age are not applied to them. Age is worked out inside the database query as whole years on the result date; a birth date is never returned. No pediatric or older-adult bands are seeded (values not safe to invent); the reviewer adds them. |
| CD-14 | Optional unit conversion (D1) | Off by default; a switch in the Reference ranges tab turns it on. Only for glucose, total / LDL / HDL cholesterol, triglycerides (mg/dL with mmol/L) and creatinine (mg/dL with umol/L). A result in the other unit is converted to the unit of the range for the Low / High judgement only; the value shown is never changed and the range source says the result was converted. Any other code or unit is still "not judged: unit differs". |
| CD-15 | AI data policy, browser only (supersedes CD-6; S34.25) | **The model call runs in the browser; the server calls no model and holds no AI switch** (`LLM_CASE_DATA_ENABLED` and the `/api/llm/*` routes are gone). AI features are off until the person turns them on in the browser (Connect tab). Case data needs a per-session acceptance of the disclaimer in the browser, an exact-payload preview, and one audit row written first through `POST /api/ai/audit` (`ai.consent`, `ai.data_release`: user, time, feature, mode, case count, model, categories, size, SHA-256 of the payload; never the payload). **If the audit row cannot be written, nothing is sent.** Answers are checked in the page against what was sent. |

## Answers to the open questions (from plan section 3)

| # | Question | Your answer |
|---|----------|-------------|
| 1 | Case = patient or episode? | **Default:** a case is a patient; an index-event window covers episodes (CD-1). |
| 2 | Same database as the cohort app? | **Default:** separate database, same table shape (CD-4). |
| 3 | Named owner for template content | **Avinash.** He is the content owner and marks each template `reviewed`. Until he does, a template stays `starter`/`draft`, thresholds stay disabled, and the banner "not clinician reviewed" stays (CD-8). |
| 4 | LLM gateway | **Changed (TASKS.md A1-A7):** the model call runs from the browser. Endpoint, key and model (presets: OpenRouter, OpenAI-compatible, local Ollama) are saved in the browser only; the server holds no key and makes no model call (CD-6). |
| 5 | Hosting | **Default:** Render (section 10). |
| 6 | Real patient data? | **Only de-identified, ethically approved and legally permitted data.** The app tells the user this in the Import tab and in the LLM disclaimer (section 9.1), and asks for an attestation before import and before case data is sent to an LLM (CD-11). |

## Consequences for later rows

- **B4, F2** (import and LLM): the attestation checkbox (CD-11) is a hard gate, not a banner.
- **E3, E4**: template review is recorded per template by Avinash (CD-8); an unreviewed template can run but carries the "not clinician reviewed" banner and has thresholds disabled.
- **F1**: `LLM_CASE_DATA_ENABLED` defaults to false (CD-6); the server refuses case-data calls when it is false, without consent, or without a preview.
- **D1, E4**: the `Provider` contract and the disabled Marketplace tab exist from v1 (CD-5), so phase J needs no rework.
- **A3, B1**: modules are copied from the cohort app at a pinned commit, not linked (CD-2); cohort-only routes and tables are not copied.

## Not decided here

- Legal wording of the LLM disclaimer (`DISC-1`): drafted by Claude, needs review by someone with a legal or ethics role before any use beyond synthetic data.
- Whether the Marketplace/CCIS adapter (phase J) matches the CCIS contract: confirmed in row J0.

## Browser-side AI (TASKS.md A1 to A7)

> Superseded in part by CD-15 (S34.25): the server no longer builds payloads, releases messages, checks replies or has an AI switch. Lines below that say so are history.

- The server never holds an AI key and never calls a model. Settings routes, `OPENROUTER_*` and the stub gateway are gone; start-up deletes any `openrouter_*` rows left in `app_settings`.
- The server still builds and de-identifies the payload, shows the preview, releases the messages once (audit `llm.case_data_sent`, written on release), and checks the reply the browser posts back (evidence check, SQL guard).
- Consequence: "the model receives exactly the previewed JSON" is now advisory. The server cannot see the browser's call.
- The disclaimer wording was updated to say the call goes from the browser to the service you chose, but the version is still DISC-1. Open: bump to DISC-2 so everyone re-accepts (tests use DISC-1 in many places).

## AI features master switch (client side)

- AI features are **off by default** in the browser. The Connect tab has a "Turn on AI features" checkbox (saved in this browser as `vr_ai_enabled`). While off, the AI panel, AI template suggestions, AI insights and AI settings are hidden, no `/api/llm/status` call is made, and `llm-browser.js` refuses to call any model (`LLM_OFF`). The server switch `LLM_CASE_DATA_ENABLED` is unchanged and still applies when the user turns AI on.
