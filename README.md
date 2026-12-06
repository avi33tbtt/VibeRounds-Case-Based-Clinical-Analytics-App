# VibeRounds Case Based Clinical Analytics App

**Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.**

Takes FHIR data, lets you choose one case (or a few) in the Patient Data Explorer, and gives exploratory analytics for that case in modes V1 to V5 from three intelligence sources: 1) templates, 2) an LLM, 3) the Clinical Intelligence Studio / CCIS analytics library via the Marketplace (future).

> **Data-use rule (CD-11).** Use only de-identified data that is ethically approved and legally permitted. The LLM features send case data to an external service; they are off by default and sit behind a disclaimer and consent step (built in phase F).

## Status

Phases A to H are built; phase I (hardening and docs) is in progress. The plan, decisions and progress tracker are in:

- [`CASE_APP_PLAN_AND_TRACKER.md`](CASE_APP_PLAN_AND_TRACKER.md): protocol, task rows, progress log
- [`DECISIONS.md`](DECISIONS.md): accepted decisions CD-1 to CD-13
- [`docs/PLAN_REFERENCE.md`](docs/PLAN_REFERENCE.md): architecture, API and LLM policy
- [`docs/SECURITY-REVIEW.md`](docs/SECURITY-REVIEW.md): what can leave the server, threats, non-guarantees

Reference app (cohort analytics, source of copied modules): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App

## Run

Needs Node 18 or newer and PostgreSQL.

```
npm ci
cp .env.example .env     # then edit it
npm start                # http://localhost:3056 unless PORT says otherwise
```

In `.env` set `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (at least 12 characters) and `IMPORT_PASSWORD` (adding data stays locked without it). The schema is created on start.

Read-only role: edit the three values at the top of `db-readonly.sql`, run it once with `psql` as the database owner, then set `DATABASE_READONLY_URL`. Keep `REQUIRE_READONLY=true`. If you have no such role on a local machine with synthetic data, set `REQUIRE_READONLY=false` and leave `DATABASE_READONLY_URL` empty.

AI features stay off unless `LLM_CASE_DATA_ENABLED=true`; each person also accepts the disclaimer and sets an AI endpoint, key and model in the Connect tab. Those are saved in that browser only and the model call runs from the browser: the server holds no key and calls no model, it only prepares, previews, checks and audits.

## Reference ranges

Lab results are marked Low, Normal or High only against a range with the same test code and unit. Order: a range saved in the **Reference ranges** tab; the range stored on the result; the source flag; a built-in demo range. Ranges can be limited to a sex and an age band; the most specific one that fits the patient wins, and an unknown sex or age falls back to a general range. A result with no usable range, or in a different unit, is "not judged" and says why. Demo ranges are on by default, labelled "demo default, not clinician reviewed", and can be switched off in the tab. Decisions: CD-12 and CD-13 in `DECISIONS.md`. **Unit conversion** (off by default, switch in the tab, CD-14): for glucose, cholesterol, triglycerides and creatinine a result in the other unit is converted for judging only. **CSV**: the tab can download the ranges and upload a CSV (code, unit, low, high, sex, age_min, age_max, note); every row is checked and previewed first, and nothing is saved unless every row is valid. Code: `lab-ranges.js` (rules, seed list, conversion table, CSV helpers), `range-routes.js` (`/api/lab-ranges`, `/api/lab-ranges/export.csv`, `/api/lab-ranges/import`, `/api/lab-units`), table `lab_ranges`. Tests: `test/lab-ranges-d.test.js`.

## Test

| Command | Needs | What it does |
|---------|-------|--------------|
| `npm test` | nothing else (no database, no real model) | unit, route and page tests |
| `npm run smoke` | `SMOKE_DATABASE_URL` | imports the demo pack and checks analytic values |
| `node e2e-case.js` | `SMOKE_DATABASE_URL` | import, choose case, template, AI question with a browser stand-in, compare |

`SMOKE_DATABASE_URL` must point at a database you can write to. Use a throwaway one.

## Deploy

Run `npm ci`, then `npm start`, with the variables from `.env.example` set on the host. Set `NODE_ENV=production` (this makes `AUTH_DISABLED` ignored), serve over HTTPS, and use the read-only role. Render steps, environment variables, the read-only role and the first admin: [`docs/DEPLOY.md`](docs/DEPLOY.md).

## License

MIT, see `LICENSE`.
