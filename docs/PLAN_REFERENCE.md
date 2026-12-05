# VibeRounds Case App: Plan Reference (read-only background)

Sections of the original plan. Sessions read ONLY the section named in a tracker row's Ref column, e.g.
`sed -n '/^## 7\./,/^## 8\./p' docs/PLAN_REFERENCE.md`
Never read this whole file in one session.

## 0. Links (everything this plan is built from)

| What | Link |
|------|------|
| **Project repo (this app)** | https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App |
| Cohort app (the model for this app) | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App |
| Studio repo | https://github.com/avi33tbtt/Vibe-Rounds---Clinical-Intelligence-Studio |
| Studio tracker (protocol style copied here) | https://github.com/avi33tbtt/Vibe-Rounds---Clinical-Intelligence-Studio/blob/main/STUDIO_TASK_TRACKER.md |
| CCIS (analytics library contract, future intelligence 3) | https://github.com/avi33tbtt/Vibe-Rounds---CCIS |
| Marketplace (future analytics marketplace) | https://github.com/avi33tbtt/Vibe-Rounds---Marketplace |
| EMR Enhancer | https://github.com/avi33tbtt/Vibe-Rounds---EMR-Enhancer-App |
| Studio package design (artefact types, checksums) | `docs/PACKAGE-DESIGN.md` in the Studio repo |
| HAPI FHIR public test server (synthetic fetch) | https://hapi.fhir.org/baseR4 |
| OpenRouter (LLM gateway the cohort app already uses) | https://openrouter.ai |

Cohort app files this plan reuses (open them on GitHub; line numbers are approximate, re-run `grep -n` before a row):

| File | Reuse | Link |
|------|-------|------|
| `README.md` | the spec for modes, scope, safeguards | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/README.md |
| `population.js` | pattern for scope keys (`batch:` / `group:`); becomes `case-scope.js` | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/population.js |
| `analytics.js` | engine, `FN` mode map, scoped views `p dx ob rx pr en al im ref`, cache, custom query guard | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/analytics.js |
| `evidence.js` | `llm` (OpenRouter settings), `patientExplorer` (~line 1533), `/api/ai/insights` (~611), `/api/ai/next-steps` (~700), `enrichPropose`, `enrichReview`, `compare` | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/evidence.js |
| `security.js` | sign-in, roles, audit chain, read-only SQL guard | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/security.js |
| `synthetic.js` | deterministic FHIR R4 generator | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/synthetic.js |
| `terminology.js`, `knowledge.js` | demo code dictionary, SNOMED tools | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/knowledge.js |
| `server.js` | schema (`SCHEMA_SQL`), `/api/import-fhir`, per-batch tables | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/server.js |
| `db-readonly.sql` | SELECT-only role | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/db-readonly.sql |
| `index.html` (11k lines) | one-page UI, tabs, SVG charts, Output section | https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App/blob/main/index.html |

## 1. What the app is (one paragraph)

**VibeRounds Case Based Clinical Analytics App** takes FHIR data and answers questions about **one patient case, or a small set of cases**, instead of a cohort. You import or fetch FHIR, use the **Patient Data Explorer** to choose the case(s), set the **case context** (why you are looking, which condition, which time window, as-of date), pick a **mode** (V1 to V5), and then get exploratory analytics from one of three intelligence sources: **1) Templates** (deterministic, reviewed, no data leaves), **2) LLM** (plain-English questions, narratives, insights; case data can leave, behind an explicit disclaimer), **3) Clinical Intelligence Studio / CCIS analytics library via the Marketplace** (future; the plug point is built now, the content later).

Cohort app answers "what happens in this population". This app answers "what is going on with this patient, and what does the record show". It never pools patients into population statistics (that stays in the cohort app).

## 2. Decisions (row A1 copies these into `DECISIONS.md`; prefix `CD-`)

| ID | Decision | Recommendation (my default; change it before A1) |
|----|----------|--------------------------------------------------|
| CD-1 | What is a "case"? | One patient in one batch. A **Case Set** is 1 to 20 cases. An optional **index event** (a diagnosis or admission) plus window narrows the time frame inside a case. Per-case analytics, side-by-side comparison; no pooled statistics. |
| CD-2 | New repo or extend the cohort app? | **New repo** `VibeRounds-Case-Based-Clinical-Analytics-App`. Copy needed modules from the cohort app with a pinned commit and a staleness test (the Studio's ED-11 pattern, no submodules). The cohort app's modules are huge (`analytics.js` 3,690 lines); do not drag cohort features along. |
| CD-3 | Stack | Same as the cohort app: Node 18+, Express 5, `pg`, `dotenv`, one `index.html`, no build step, each module has `--selftest`, `npm test` and `npm run smoke`. No new dependency without your OK. |
| CD-4 | Database | **Same table shape as the cohort app** (`fhir_*_<batch>`), so one imported batch works in both apps. You may point both apps at one database or use a separate one. Case app adds only its own small tables (section 6). |
| CD-5 | Three intelligence sources, one contract | A single `Provider` interface (section 7). Templates, LLM and the future library all return the same `Result` shape, so the Output, report and compare views never care where a result came from. |
| CD-6 | LLM data policy | **LLM case-data features are OFF by default** (`LLM_CASE_DATA_ENABLED=false`). Two tiers: *Query tier* sends only the question and the table/column list, SQL runs locally; *Case-data tier* sends case data. Case-data tier needs a per-session acceptance of the disclaimer, a data preview, de-identification options and an audit row. Section 9. |
| CD-7 | Mode meaning | V1 to V5 mean exactly what they mean in the cohort app (README "The five modes"). In the LLM case-data tier the mode also sets **what is sent**: V1 text only, V2 codes without dates, V4 codes with dates. Mode is data minimisation too. |
| CD-8 | Clinical content | All clinical wording, thresholds and template content are **demo content** until the named content owner, **Avinash**, reviews it (same rule as ED-2 in the Studio). Thresholds in templates ship `enabled: false` except obvious data-quality checks. Review is recorded per template (`reviewed_by`, `reviewed_at`). |
| CD-9 | FHIR | FHIR is the **input** format of this app (as in the cohort app). Inside the Studio ecosystem FHIR is not an internal format (ED-20), so the library adapter (phase J) is a deliberate translation step, not a shortcut. |
| CD-11 | Data-use rule | **Only de-identified, ethically approved and legally permitted data may be used.** Import tab: notice plus attestation checkbox that blocks import until ticked. LLM panel: same statement in the disclaimer plus attestation. The app's own de-identification options reduce what is sent; they are data minimisation, **not** a certification that data is de-identified, and the user remains responsible for the attestation. |
| CD-10 | Small-cell rule | The cohort app hides groups under 5 patients. For a single case that rule does not apply; the privacy control moves to the **LLM egress** (section 9). The optional "case versus population" context (row K2) keeps the small-cell rule. |

## 3. Your answers (recorded 2026-12-02; row A1 copies them into `DECISIONS.md`)

| # | Question | Your answer |
|---|----------|-------------|
| 1 | Case = patient or episode? | **Default:** a case is a patient; an index-event window covers episodes (CD-1). |
| 2 | Same database as the cohort app? | **Default:** separate database, same table shape (CD-4). |
| 3 | Named owner for template content | **Avinash.** He is the content owner and marks each template `reviewed`. Until he does, a template stays `starter`/`draft`, thresholds stay disabled, and the banner "not clinician reviewed" stays (CD-8). |
| 4 | LLM gateway | **Changed (TASKS.md A1-A7):** the model call runs from the browser. Endpoint, key and model (presets: OpenRouter, OpenAI-compatible, local Ollama) are saved in the browser only; the server holds no key and makes no model call (CD-6). |
| 5 | Hosting | **Default:** Render (section 10). |
| 6 | Real patient data? | **Only de-identified, ethically approved and legally permitted data.** The app tells the user this in the Import tab and in the LLM disclaimer (section 9.1), and asks for an attestation before import and before case data is sent to an LLM (CD-11). |

## 4. Architecture

```
FHIR in ──> import (files / HAPI / synthetic) ──> fhir_*_<batch> tables (Postgres)
                                                        │
                       Patient Data Explorer ──> Case Basket (1..N cases) + Case Context
                                                        │
                                  Case Engine  (scoped views p dx ob rx pr en al im ref,
                                                restricted to basket patient ids; modes V1..V5)
                          ┌─────────────┬──────────────┴─────────────┐
                    Provider:         Provider:                  Provider:
                    TEMPLATES         LLM                        LIBRARY (future)
                    (no egress)       (query tier / case tier)   (Marketplace + CCIS)
                          └─────────────┴──────────────┬─────────────┘
                                          Result  ──>  Output (charts, tables, report)
                                                        │
                                          Compare cases · Case report · Audit log
```

Modules (one file each, copied or new; `*` = copied from the cohort app at a pinned commit):

| Module | Role |
|--------|------|
| `server.js` | Express app, schema, FHIR import, registers all modules (from the cohort `server.js`, with cohort routes removed) |
| `case-scope.js` | **new**: case keys, basket validation (max 20), scoped-view builder restricted to patient ids; replaces `population.js` |
| `security.js` * | sign-in, roles, audit chain, SQL guard (adds audit actions `case.*`, `llm.case_data_sent`) |
| `synthetic.js` * | generator, extended with "case richness profiles" (row B3) |
| `terminology.js`, `knowledge.js` * | demo codes, terminology tools |
| `explorer.js` | **new**: Patient Data Explorer API (list with richness, one patient's record and timeline) |
| `case-analytics.js` | **new**: provider contract, engine, mode map, the case analytic catalog |
| `templates.js` | **new**: template schema, validator, runner, starter templates in `templates/*.json` |
| `llm.js` | **new** (settings code copied from `evidence.js` `llm`): egress policy, payload builder, de-identification, evidence verifier, query tier, case tier, researcher loop |
| `enrichment.js` | **new** (logic copied from `evidence.js` `enrichPropose`/`enrichReview`): V3 / V5 |
| `providers.js` | **new**: registry; today templates + LLM; later library |
| `report.js` | **new**: case report assembly and export |
| `index.html` | the whole UI (section 8) |
| `db-readonly.sql` * | SELECT-only role |

## 5. Modes V1 to V5 for a case

Same definitions as the cohort app (https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App#the-five-modes):

| Mode | Uses | Does not use |
|------|------|--------------|
| V1 Text | narratives, display text, synonyms, simple negation | codes, dates |
| V2 Codes | SNOMED CT / LOINC / RxNorm ids from the data | dates |
| V3 Enriched codes | V2 plus approved enrichment codes for text-only records | dates |
| V4 Codes + time | codes plus onset / effective / prescribed / performed / encounter dates | none |
| V5 Enriched codes + time | V4 plus approved enrichment codes | none (enrichment adds codes, never dates) |

Internal map as in the cohort app: `FN = { v1:'v1', v2:'v3', v3:'v3', v4:'v4', v5:'v4' }`; V3 / V5 take an `enrich` domain list. Source codes always win over enriched ones. A run without `mode` uses V2.

**A case has fewer rows than a cohort, so modes matter differently.** A single patient often has the text but not the code, or the code but not the date. So every case shows a **Case readiness** strip (row C5): per mode, which analytics can run and why not ("no medication dates, so V4 medication timeline cannot run"). This replaces the cohort app's "Check all analytics" for one case and is instant because the data is small.

### 5.1 Case analytic catalog (14 analytics, all with a V1/V2/V4 function; V3/V5 follow)

| # | Analytic | V1 (text) | V2 (codes) | V4 (codes + time) |
|---|----------|-----------|------------|-------------------|
| 1 | **Case snapshot** | age, sex, problems/drugs/allergies named in text | same, coded | same, with as-of status (active, resolved, last seen) |
| 2 | **Problem list and chronology** | conditions found in narratives | coded conditions | onset-ordered timeline, first/last recorded, active vs resolved |
| 3 | **Medication history** | drugs named in text | coded drugs, class | exposure episodes, start/stop, overlaps, gaps, duration |
| 4 | **Lab and vital trends** | test mentioned by name, value if in text | per LOINC: n, min, max, last, abnormal flag | trend over time, slope, first-vs-last change, latest vs goal |
| 5 | **Chronic disease control** | mean/last result named in text | latest result vs goal (demo thresholds) | control status as of date, months since last test, time in range |
| 6 | **Encounter history** | visit types inferred from text | encounters by class, length of stay | timeline, ED visits, admissions, 30-day readmission flag |
| 7 | **Medication safety** | polypharmacy count and risky pairs from text | distinct drug codes, risky pairs, allergy vs drug conflicts | pairs overlapping in time, drug started after allergy recorded |
| 8 | **Allergy profile** | allergens in text | allergen codes, severity, reaction | recorded when, relation to later prescriptions |
| 9 | **Comorbidity and burden** | chronic conditions from text | distinct chronic codes, pairs | accrual order, gaps between diagnoses |
| 10 | **Care gaps and screening** | screening named in text | ever screened (coded) | inside interval, overdue, never, as of date |
| 11 | **Case pathway** | order of mentions (weak, labelled as such) | not offered (needs order) | single-patient swimlane: diagnosis, first drug, labs, admissions, with day gaps |
| 12 | **What changed since** | not offered | not offered | delta between two dates: new problems, new/stopped drugs, changed results |
| 13 | **Data quality of the case** | narrative coverage | coding coverage, unknown code systems | date completeness, impossible dates, record density per year |
| 14 | **Case versus case** (multi-case) | runs any analytic above on every case in the basket and diffs side by side | same | same |

Optional later (row K2, LOCKED): **Case versus population** (where a case's value sits against a batch the user picks; small-cell rule applies).

## 6. Data model

Reused as is: `fhir_patient`, `fhir_encounter`, `fhir_observation`, `fhir_diagnosis`, `fhir_procedure`, `fhir_immunization`, `fhir_medication`, `fhir_allergy` (per batch `_<suffix>`), `app_settings`, `code_enrichment`, `users`, `sessions`, `audit_log`.

New (created at start with `CREATE TABLE IF NOT EXISTS`; no clinical data inside):

```
case_sets (            -- a saved basket
  id SERIAL PRIMARY KEY, name VARCHAR(255) NOT NULL, owner_id INT,
  batch_scope VARCHAR(255) NOT NULL,        -- batch:<suffix> or group:<base>
  patient_ids TEXT[] NOT NULL,              -- 1..20 ids (identifiers only)
  context JSONB,                            -- reason, focus concepts, index event, window, asOf, mode
  created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW()
);
case_templates (       -- user-saved or AI-drafted templates
  id SERIAL PRIMARY KEY, key VARCHAR(80) UNIQUE, title TEXT, body JSONB NOT NULL,
  status VARCHAR(12) CHECK (status IN ('draft','reviewed','retired')),
  origin VARCHAR(12) CHECK (origin IN ('starter','user','ai')),
  reviewed_by VARCHAR(60), reviewed_at TIMESTAMP
);
llm_consent (          -- who accepted the disclaimer, which version
  id SERIAL PRIMARY KEY, user_id INT, disclaimer_version VARCHAR(20),
  accepted_at TIMESTAMP DEFAULT NOW(), session_hash CHAR(64)
);
provider_registry (    -- future library providers; empty in v1
  id VARCHAR(80) PRIMARY KEY, kind VARCHAR(12), manifest JSONB, enabled BOOLEAN DEFAULT FALSE
);
```

Patient ids in `case_sets` are identifiers; treat the table like the cohort app treats patient-list reads (audited). The read-only role cannot read `llm_consent`, `app_settings`, `users`, `sessions`, `audit_log`.

## 7. The three intelligence sources and the Provider contract

```
Provider {
  id, kind: 'template' | 'llm' | 'library', label, version,
  dataEgress: 'none' | 'query-only' | 'case-data' | 'declared',
  supports(caseCtx, mode)  -> { ok, reasons[] },
  run(ctx, services)       -> Result
}
ctx    = { cases:[patient ids], scope, mode, enrich, asOf, indexEvent, window, params }
Result = { provider, runId, mode, scope:{cases, asOf},
           sections:[{ id, title, kind:'table'|'series'|'timeline'|'text'|'graph', cols, rows, ... }],
           notes:[], evidence:[{ resource, id }],
           egress:{ sent:boolean, categories:[], bytes, payloadHash } }
```

Every provider reads data only through the **case engine's scoped views** (restricted to the basket's patient ids), so no provider can see outside the chosen case(s). Output, report and compare views render `Result` and never branch on provider kind, except to show the egress badge.

### 7.1 Intelligence 1: Templates (no data leaves the server)

- A template is JSON: `{ key, title, appliesWhen:{conditions, minData}, steps:[{ analytic, params, modes, optional }], layout:[...], narrative:[fixed sentences with {placeholders}], status }`. Validated by a pure schema check; no code in templates.
- **Runner**: resolves parameters from the case context, checks case readiness, runs the steps for the selected mode (a step not offered in that mode is skipped and listed, never faked), and assembles a case report.
- **Starter templates (demo wording, CD-8):** Generic case review; Diabetes review; Hypertension review; CKD review; Medication and allergy safety review; Post-admission review; Data quality of this case. Each ships with `status: starter` and a banner "not clinician reviewed".
- **Template suggestion** is deterministic: match `appliesWhen` against the case's conditions and data. The LLM may *also* suggest (row F7), clearly marked.
- User can save an edited template as `user`; AI-drafted ones are saved only as `draft` and cannot run until a person marks them `reviewed`.

### 7.2 Intelligence 2: LLM

| Feature | Tier | What leaves the server | Rows |
|---------|------|------------------------|------|
| Plain-English question to a read-only SQL query over the case-scoped views | Query | the question, mode, and view/column names only; **no patient data** | F3 |
| Result insight ("explain this output") and next-step suggestions | Case data | the result tables of that run (patient-id columns replaced by aliases, capped rows), reduced by mode | F5 |
| Ask about this case / case narrative summary | Case data | a minimised case record built by the payload builder, reduced by mode | F4 |
| AI case explorer (loop of rounds as in the cohort app's AI researcher) | Case data | per round, as F5 | F6 |
| AI template recommender / draft | Query for recommender (concept list only); Case data never | F7 |
| V3/V5 code proposals | Query (distinct strings and candidate codes only) | G2 |

Rules that apply to every LLM call: default off; gated by consent (section 9); audited (`ai.request` for query tier, `llm.case_data_sent` for case tier); output shown with an egress badge; **evidence-linked answers**: the model must return findings as JSON with `evidence: [{resource, id}]`; the server checks each reference exists in what was sent and marks unverifiable findings "unverified" in the UI. A model answer is a lead to check, never a finding (same stance as the cohort app's AI researcher).

### 7.3 Intelligence 3: Clinical Intelligence Studio / CCIS library (future)

Built now: the `Provider` contract, `providers.js` registry, `provider_registry` table, and a disabled **Analytics Marketplace (coming later)** tab that explains what will appear there. Not built now: loading packages, running CCIS analytics, any mapping.

When unlocked (phase J), the intended path, native per ED-20 and still to be confirmed against the CCIS contract (I have read the Studio tracker and `PACKAGE-DESIGN.md`, not the CCIS source):

1. Studio authors analytics packages; the Marketplace publishes them as checksummed, immutable artefacts.
2. The case app lists installed/available packages, shows each package's declared inputs and `dataEgress`.
3. An **adapter** (`library-adapter.js`) converts the case's scoped data into the CCIS context envelope (the app's FHIR is the external edge here, so the translation is an explicit step), runs the package through CCIS (command line or the pure modules), and wraps the CCIS run record as a `Result`.
4. Results appear in the same Output, report and compare views.

## 8. UI plan (single `index.html`, same look and tab idiom as the cohort app)

Header: database badge, signed-in user, **mode selector V1 to V5**, **Case basket chip** ("2 cases"), and an **amber LLM badge** that shows only while case-data LLM features are enabled this session.

| Tab | Content |
|-----|---------|
| Connect | DB init, connection details (as cohort app) |
| Import data | files, HAPI fetch, synthetic generator with case richness profiles; data-use notice with confirmation box |
| **Patient Data Explorer** | find and choose the case (section 8.1) |
| **Case workspace** | case snapshot header, context form, readiness strip, then three intelligence panels: **Templates**, **LLM**, **Marketplace (disabled)** |
| Output | results as charts + tables (reuse the cohort Output section); download/upload output |
| Compare | side-by-side cases (row H2) |
| Report | assembled case report, print/export |
| Audit log | admin, same as cohort app |
| Architecture, Capabilities, About | guide tabs, include the data-egress matrix |

### 8.1 Patient Data Explorer (chooses the case)

- Scope picker: batch or batch group (as the cohort app's Population / Batch).
- Search and filters: free text, concept (code or name), gender, age range, has-dates, has-codes, has-inpatient-stay, record-count range.
- Result table, one row per patient: alias/id, age, sex, **richness bars** (conditions, meds, labs, encounters, allergies counts), date range, coded %, dated %, narrative %, and a **mode-fit chip** (V1 / V2 / V4 ready).
- Row click opens a preview drawer: the patient's full record tabs (conditions, observations, medications, encounters, procedures, allergies, immunizations) and a timeline (the cohort app's Preprocessing explorer and `patientExplorer` already do this).
- **Add to case basket** (max 20), **Open as single case**, and **Find similar data profile** (optional, later).
- Every patient list and record read is audited as a PHI read (`phi.*`), as in the cohort app.

### 8.2 Case workspace

```
┌ Case snapshot: age/sex · key problems · active drugs · allergies · date range ┐
├ Context: reason for review [text] · focus concepts · index event · window · as-of ┤
├ Readiness strip: V1 ✓ V2 ✓ V3 · V4 ✓ V5 · (reasons on hover)                      ┤
├ [ Templates ] [ LLM ⚠ ] [ Marketplace (later) ]                                    ┤
│   active panel: choose template / ask a question / ...   → Run → Output            │
└────────────────────────────────────────────────────────────────────────────────────┘
```

## 9. LLM disclaimer, consent and egress controls (required)

### 9.1 Disclaimer text (version `DISC-1`; shown in the LLM panel, on first use per session, and in the Architecture tab)

> **Data leaves this app when you use the AI features in this section.**
> The Query-tier features send only your question and the names of tables and columns. The **case-data features** (case summary, ask about this case, result insights, AI case explorer) send **clinical data of the selected case** to an external large-language-model service, from your browser to the AI service and model you set on the Connect tab (the server holds no key and makes no model call). What is sent depends on the mode you picked (V1 text only, V2 codes without dates, V4 codes with dates) and on the de-identification options below. You can see the exact payload before it is sent.
> **Use only de-identified data that is ethically approved and legally permitted for this use.** Do not enter identifiable patient data. The app's own de-identification options reduce what is sent but do not make identifiable data safe to send; you are responsible for the data you load.
> AI output can be wrong, incomplete or invented. It is not medical advice, not a diagnosis and not a treatment recommendation. A qualified clinician must check every statement against the source record. This is a prototype for synthetic data and has not been clinically reviewed.
> ☐ I confirm the loaded data is de-identified and its use here is ethically approved and legally permitted, I understand that case data will be sent to an external AI service, and I accept this for this session.

(Disclaimer wording is drafted by me, not by a lawyer. Your answer to question 6 sets the rule; have someone with a legal or ethics role confirm the wording before any use beyond synthetic data. Disclaimer version bumps to `DISC-1` as written here; any later edit bumps the version and re-asks consent.)

### 9.2 Controls (all built in phase F)

| Control | Behaviour |
|---------|-----------|
| Master switch | `LLM_CASE_DATA_ENABLED=false` by default. When false, case-data features are hidden and the server refuses them (HTTP 403) even if called directly. |
| Consent gate | The attestation checkbox above (de-identified, approved, permitted, accepts transfer) must be ticked each session; acceptance stored in `llm_consent` with the disclaimer version; changing the version re-asks. |
| Data preview | "Preview what will be sent" shows the exact JSON payload, size, and field categories; **Send** is a separate click. |
| De-identification (defaults ON) | no name, address, phone, e-mail, MRN or other identifiers; exact birth date becomes age; patient id becomes alias `CASE-1`; narratives (free text) **off unless ticked**; in V4, optional **date shifting** (one random offset per case, intervals preserved). |
| Mode as minimiser | V1 sends text only, V2 codes without dates, V4 codes with dates (CD-7). |
| Caps | maximum records per domain and total bytes; larger cases are truncated with a visible note ("sent 200 of 1,350 observations"). |
| Audit | `llm.case_data_sent`: user, time, case alias count, mode, model, feature, categories, bytes, SHA-256 of the payload. **Never the payload itself.** |
| Egress badge | every LLM result carries "Case data sent to <model> at <time>" and the disclaimer version. |
| Evidence check | findings without verifiable record references are shown as "unverified". |
| Provider note | the gateway forwards to third-party model providers; choose models and settings whose retention terms you accept. The app cannot enforce provider retention. |

## 10. API sketch

```
GET  /api/explorer/patients?batchId|batchGroup&q&concept&gender&ageMin&ageMax&hasDates&hasCodes&limit&offset
GET  /api/explorer/patient?id&batchId|batchGroup
GET/POST /api/cases           (case_sets)        PUT/DELETE /api/cases/:id
GET  /api/cases/:id/readiness
GET  /api/case-analytics/catalog
POST /api/case-analytics/run          { id, mode, args, enrich?, cases[], context }
POST /api/case-analytics/compare      { id, mode, args, cases[] }
GET  /api/templates                   POST /api/templates/suggest   POST /api/templates/run
GET/POST/PUT /api/templates/user
GET  /api/llm/status                  POST /api/llm/consent
POST /api/llm/query/plan              (query tier)
POST /api/llm/case/preview            POST /api/llm/case/ask   POST /api/llm/case/summary
POST /api/llm/insights                POST /api/llm/next-steps
POST /api/llm/explore/start|continue|stop
GET  /api/providers                   (templates, llm; library later)
GET  /api/enrichment/*                (as the cohort app, per case: coverage, candidates, propose, review)
GET  /api/report/:caseSetId           GET /api/report/:caseSetId/export
```

Environment: `DATABASE_URL`, `DATABASE_READONLY_URL`, `REQUIRE_READONLY=true`, `IMPORT_PASSWORD`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `LLM_CASE_DATA_ENABLED`, `AUDIT_LEVEL`, `SESSION_HOURS`, `AUTH_DISABLED` (dev only), `CASE_MAX_BASKET=20`.

## 13. BUILD ORDER

`A` decide and scaffold → `B` data in and database → `C` Patient Data Explorer and case basket → `D` case engine and analytics (V1, V2, V4) → `E` templates → `F` LLM → `G` V3 / V5 enrichment → `H` multi-case → `I` hardening and docs → `J` Analytics Marketplace / CCIS library (LOCKED, future) → `K` optional links to the cohort app (LOCKED).

Why this order: the Explorer needs data; the engine needs the case scope; templates and LLM both sit on the engine and the Provider contract; the LLM comes after templates so the safe, deterministic path exists first. Phase J is not needed for a complete v1.

## 14. Done means (acceptance for a complete v1, phases A to I)

- Import FHIR (file, HAPI, synthetic), open the Explorer, choose 1 to 20 cases, set a context.
- V1 to V5 selectable; readiness strip explains what each mode can and cannot run for the case.
- Templates run with no data leaving the server; skipped steps are listed.
- Import and LLM both require the de-identified / ethical / legal attestation; LLM features are off by default; with the switch on, the disclaimer, consent, preview, de-identification, audit and egress badge all work; tests prove fail-closed behaviour offline.
- Case report and compare view export.
- `npm test`, `npm run smoke`, `e2e-case.js` pass on the demo case pack.
- The Marketplace tab exists as a disabled placeholder; the Provider contract is ready for phase J.

## 15. What I verified and what I did not

- Read in full: the cohort app README (modes, scope, safeguards, enrichment, AI, audit). Read in part: the Studio tracker (protocol, decisions, phases), Studio README, `PACKAGE-DESIGN.md` (first lines), cohort `package.json`, and grep hits in `evidence.js`.
- **Not read:** the cohort app's source beyond those hits, so row line ranges are approximate. The README does not describe `patterns.js`, `pattern-ai.js`, `patterns-ui.js` or `diseases.js`, which exist in the repo; they are out of scope here unless you want pattern features per case.
- **Not read:** the CCIS contract and Marketplace source. Section 7.3 is therefore an intent, to be confirmed in row J0.
- The disclaimer is a draft, not legal advice. I do not know Avinash's qualifications; the plan records him as the content owner, and clinical review status is whatever he marks per template.
- Per-row sizes are estimates from the cohort app's module sizes; rows will split (`C3a`, `D2a`) if they exceed the guard.

