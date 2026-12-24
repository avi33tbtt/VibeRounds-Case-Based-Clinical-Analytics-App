# VibeRounds Case Based Clinical Analytics App

**Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.**

Takes FHIR data, lets you choose one case (or a few) in the Patient Data Explorer, and gives exploratory analytics for that case in modes V1 to V5 from three intelligence sources: 1) templates, 2) an LLM, 3) the Clinical Intelligence Studio / CCIS analytics library via the Marketplace (future).

> **Data-use rule (CD-11).** Use only de-identified data that is ethically approved and legally permitted. The LLM features send case data to an external service; they are off by default and sit behind a disclaimer and consent step (built in phase F).

## Status

A working prototype (programme stages S1 to S8). It can read de-identified `public.fhir_*_emr` feed tables ([`FHIR_EMR_INTEGRATION.md`](FHIR_EMR_INTEGRATION.md)), and can install extra pathways and analytics from the Marketplace. **Read [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md) before relying on anything.** The plan, decisions and progress tracker are in:

- [`CASE_APP_PLAN_AND_TRACKER.md`](CASE_APP_PLAN_AND_TRACKER.md): protocol, task rows, progress log
- [`DECISIONS.md`](DECISIONS.md): accepted decisions CD-1 to CD-13 (and later)
- [`docs/PLAN_REFERENCE.md`](docs/PLAN_REFERENCE.md): architecture, API and LLM policy
- [`docs/SECURITY-REVIEW.md`](docs/SECURITY-REVIEW.md): what can leave the server, threats, non-guarantees

Reference app (cohort analytics, source of copied modules): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App

## Forms from VCEI
In the Marketplace card, under **Forms from VCEI**, an admin can install a form package published by VCEI, switch it on or off, remove it, read its fields and alert rules, and download its files. The app does not fill in the form, store answers or run the rules. Code: `market-forms.js`, `market-forms-ui.js`; record: `data/market/forms.json`.

## Removed repositories

The EMR and CCIS repositories are no longer available. `ccis-copy/` is now the only copy of the CCIS code this project has: it cannot be re-synced, and `ccis-copy/PROVENANCE.json` records its checksums. Older documents still mention both repositories as history.

## Run

Needs Node 18 or newer and PostgreSQL.

```
npm ci
cp .env.example .env     # then edit it
npm start                # http://localhost:3056 unless PORT says otherwise
```

In `.env` set `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (at least 12 characters) and `IMPORT_PASSWORD` (adding data stays locked without it). The schema is created on start.

Read-only role: edit the three values at the top of `db-readonly.sql`, run it once with `psql` as the database owner, then set `DATABASE_READONLY_URL`. Keep `REQUIRE_READONLY=true`. If you have no such role on a local machine with synthetic data, set `REQUIRE_READONLY=false` and leave `DATABASE_READONLY_URL` empty.

AI features are off until a person turns them on in the Connect tab, accepts the disclaimer for the session and sets an AI endpoint, key and model. Those are saved in that browser only and the whole model call runs from the browser: the server holds no key, calls no model and has no AI switch. Before each send the page writes one audit row through `POST /api/ai/audit` (never the payload); if that fails, nothing is sent.

## Import

On the Import tab choose files or a folder (`.json`, `.ndjson`/`.jsonl`, or Synthea CSV tables), then **Check files**: the browser reads them and shows resources, patients and problems per file before anything is sent. **Import** sends the data in chunks of up to 5000 entries (and at most 8 MB a request) with a progress bar. **Cancel** stops after the current chunk and says what was already saved. The final report lists imported counts by type, skipped records with samples, and failed files or chunks; **Retry failed** and **Download report** are on it. Re-importing the same records does not duplicate them. The import password from `.env` is asked for and is not kept.

Data can also come from a FHIR server (presets, six login types: none, token, username and password, client secret, private key, custom headers). Secrets are cleared after use and are not stored or audited.

Every imported record remembers where it came from (the file name, or the FHIR server host, or `demo generator`) in the `import_sources` table. Only the base file name is kept, no record content.

## Where did this value come from? (drill-down)

In an analytic result (Output tab, Compare, the case-set report) a row, chart point or timeline event that has record references opens the **source panel**. It shows the source records behind the value, a breadcrumb, Previous and Next, the batch, the source label and import time (labelled as not a clinical date), and an **Original record** button.

- V1, V2 and V4 rows open the source records. V3 and V5 rows that used an approved enrichment decision open the enrichment (original text, approved code, status, who approved it), marked as not source data.
- **Original record** returns only allowlisted fields. Names, addresses, birth dates, identifiers, patient references, performers, notes and extensions are never returned.
- A request is checked again on the server against the case basket, the mode and the as-of date, and audited as `phi.view` with counts only. At most 50 references are kept per row.
- AI findings link only to records that were in the previewed data that was sent.
- `docs/DRILL-COVERAGE.md` lists which analytics have references and which do not yet.

## Patterns in a case (demo)

`POST /api/case-patterns` (1 to 5 cases; no longer shown in the Case workspace) describes what stands out in one case's own dated record: hospital and emergency use, lab trends, what was recorded after a diagnosis, repeats, the busiest period and what follows what, each with the records behind it. With 2 or more found cases it also shows a small table of which pattern kinds each case has and which kinds are shared. These are counts of kinds only; nothing statistical is claimed from 2 to 5 cases, nothing is a diagnosis or advice, and "no record found" is not "not done". The stand-alone page `/patterns` (`patterns.html`) shows the same table of pattern kinds across 2 or more cases, one screen-reader line per case, and drawings: a timeline (one row per record kind) and a lab sparkline with flagged points. Engine: `case-patterns.js` (`node case-patterns.js --selftest`).

## Saved outputs

**Save output** on the Output tab stores exactly what **Download JSON** writes, including AI notes, per user on the server (up to 100 outputs of 5 MB each). Open, rename and delete are in the same card; delete asks twice. **Load .json** opens a file with the same checker.

## Screenshots

Taken from the running app with the synthetic demo pack (1280px and 390px wide, light and dark). The source panel shows a coded problem row opened from the Output tab: the record, its place in the result, and the batch it came from.

| | Light | Dark |
|---|---|---|
| Header and Import tab, 1280px | ![Import tab, desktop, light](docs/screenshots/import-desktop-light.png) | ![Import tab, desktop, dark](docs/screenshots/import-desktop-dark.png) |
| Header and Import tab, 390px | ![Import tab, mobile, light](docs/screenshots/import-mobile-light.png) | ![Import tab, mobile, dark](docs/screenshots/import-mobile-dark.png) |
| Source panel, 1280px | ![Source panel, desktop, light](docs/screenshots/source-panel-desktop-light.png) | ![Source panel, desktop, dark](docs/screenshots/source-panel-desktop-dark.png) |
| Source panel, 390px | ![Source panel, mobile, light](docs/screenshots/source-panel-mobile-light.png) | ![Source panel, mobile, dark](docs/screenshots/source-panel-mobile-dark.png) |

## Architecture

One Node (Express) server (`server.js`) with PostgreSQL, and one page (`index.html`) with plain scripts. Imported FHIR resources are stored per batch. Case analytics read them only through scoped read-only views (`case-scope.js`) that give each analytic only the columns and modes it declares; the read-only database role is a second guard. Analytics are defined in `case-catalog.js` and `case-dm-htn.js` and run by `case-analytics.js` in modes V1 to V5. Case choice, compare, reports, saved outputs and the explorer are routes on the same server. The AI model is called from the browser with the person's own key; the server only builds the previewed request, checks the answer against what was sent, and audits. Details: `docs/PLAN_REFERENCE.md` and `docs/SECURITY-REVIEW.md`.

## Reference ranges

Lab results are marked Low, Normal or High only against a range with the same test code and unit. Order: a range saved in the **Reference ranges** tab; the range stored on the result; the source flag; a built-in demo range. Ranges can be limited to a sex and an age band; the most specific one that fits the patient wins, and an unknown sex or age falls back to a general range. A result with no usable range, or in a different unit, is "not judged" and says why. Demo ranges are on by default, labelled "demo default, not clinician reviewed", and can be switched off in the tab. Decisions: CD-12 and CD-13 in `DECISIONS.md`. **Unit conversion** (off by default, switch in the tab, CD-14): for glucose, cholesterol, triglycerides and creatinine a result in the other unit is converted for judging only. **CSV**: the tab can download the ranges and upload a CSV (code, unit, low, high, sex, age_min, age_max, note); every row is checked and previewed first, and nothing is saved unless every row is valid. Code: `lab-ranges.js` (rules, seed list, conversion table, CSV helpers), `range-routes.js` (`/api/lab-ranges`, `/api/lab-ranges/export.csv`, `/api/lab-ranges/import`, `/api/lab-units`), table `lab_ranges`. Tests: `test/lab-ranges-d.test.js`.

## Test

| Command | Needs | What it does |
|---------|-------|--------------|
| `npm test` | nothing else (no database, no real model; database tests are skipped) | unit, route and page tests (204 files). Run as one command it can take over four minutes; running the files one by one is faster |
| `npm run smoke` | `SMOKE_DATABASE_URL` | imports the demo pack and checks analytic values |
| `node e2e-case.js` | `SMOKE_DATABASE_URL` | import, choose case, template, AI question with a browser stand-in, compare |

`SMOKE_DATABASE_URL` must point at a database you can write to. Use a throwaway one.

## Deploy

Run `npm ci`, then `npm start`, with the variables from `.env.example` set on the host. Set `NODE_ENV=production` (this makes `AUTH_DISABLED` ignored), serve over HTTPS, and use the read-only role. Render steps, environment variables, the read-only role and the first admin: [`docs/DEPLOY.md`](docs/DEPLOY.md).

## License

MIT, see `LICENSE`.

## Clinical forms and connected analytics

Marketplace: Sync, then Install (or Update) a form. Its connected pathway and profile install with it.
Then open Case workspace > Clinical forms, choose a case and the form, and run all or chosen parts.
A profile analytic takes up to 10 labs. Prototype, synthetic data only, not clinically reviewed.
