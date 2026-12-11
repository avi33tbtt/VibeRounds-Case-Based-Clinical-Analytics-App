# Known limits (Case app, v0.1.0-demo candidate)

> **PROTOTYPE. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.** Written 2026-12-11 (S8.15d).

## Content
- Analytics, templates, reference ranges and enrichment suggestions are drafts. Demo ranges are labelled "demo default, not clinician reviewed". Nothing is clinically reviewed.
- Codes are demo or draft placeholders; no licensed terminology is loaded (programme stage S10, on hold).
- Analytics installed from the Marketplace are checked against their checksums but are drafts until reviewed.
- Drill-down to source records does not cover every analytic: see `docs/DRILL-COVERAGE.md`.
- Case app items IR10b and IR10c are not built.

## AI features
- Off by default (`LLM_CASE_DATA_ENABLED`). When on, case data is sent from the browser to the endpoint the person sets, after a disclaimer and consent. The server holds no key and calls no model.
- Not run against a real model in this programme; the end-to-end script uses a browser stand-in. Model answers are not clinical advice.

## Security (programme review `docs/SECURITY_REVIEW_S8_14.md` in the EMR repo; findings 11 to 19 cover Case and Cohort)
- 12: a signed-in user may send up to 512 MB in one request.
- 13: started on its own it listens on every network address; the stack holds it to this machine. In any other set-up, put it behind a firewall or a reverse proxy.
- 15: with a remote database over TLS the server certificate is not checked.
- 16: no Content-Security-Policy or frame protection; `X-Powered-By` is sent; no Host header check; pages use `innerHTML` widely.
- 18: the FHIR server fetch accepts private-network addresses unless `EHR_ALLOWED_HOSTS` is set.
- 19: Case and Cohort share accounts, sessions and the audit log in the stack. `AUTH_DISABLED=true` switches sign-in off outside production.
- 14: Marketplace content is checked against checksums that travel with it; there is no signature check in the app.
- The owner decides in S8.15g which findings are fixed before the tags.

## Behaviour
- Reads the EMR feed tables `public.fhir_*_emr`; the feed is empty until `npm run feed:rebuild` is run in the EMR repo.
- Database tests collide if run in parallel on one database (they pass one at a time).

## Tests
- Run on 2026-12-11 without a database: all 204 test files in `test/` pass one by one (database tests skipped). Run as a single `npm test` it took longer than four minutes here and was stopped.
- `npm run smoke` and `node e2e-case.js` need `SMOKE_DATABASE_URL`; not run in this session. S3.08c (feed to Case) is not run.
