# Known limits (Case app, v0.1.0-demo candidate)
> **The EMR repository is no longer available.** Mentions of it here (feed tables, programme tracker, security review) are historical; those documents cannot be opened.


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
- 12: **fixed (S8.15g4a)**: every route reads at most `JSON_MAX_BYTES` (default 6 MB); only `POST /api/import-fhir` may take `IMPORT_MAX_BYTES` (default 512 MB).
- 13: **fixed (S8.15g4a)**: it listens on 127.0.0.1 unless `HOST` is set (or `RENDER` is set, then 0.0.0.0). If you set `HOST` to a public address, put it behind a firewall or a reverse proxy.
- 15: **fixed (S8.15g4a)**: the database certificate is checked. `DB_SSL_CA` adds a certificate authority; `DB_SSL_INSECURE=true` switches the check off (a warning is logged). Not tried against a real remote database here.
- 16: **fixed (S8.15g4b)**: every answer carries a Content-Security-Policy, frame protection (`frame-ancestors 'none'`, `X-Frame-Options`), `nosniff`, `Referrer-Policy`, and HSTS over HTTPS; `X-Powered-By` is gone; a Host check answers 421 for other names (`CASE_ALLOWED_HOSTS`). The policy still allows inline script and style because the pages use them, and `connect-src` allows http and https for the browser's own LLM calls. `innerHTML` use is accepted. Not yet seen in a real browser.
- 18: **fixed (S8.15g4c)**: before every request to a FHIR or token address (and at each redirect, at most 3, followed by hand) the name is resolved, and a name that leads to a private, loopback, link-local, shared or reserved address is refused. A host in `EHR_ALLOWED_HOSTS` is trusted as given, and a loopback name typed by the person (a server on this machine) is still allowed. DNS may change between the check and the request. The Cohort copy of `knowledge.js` still has the old rule (S8.15g5).
- 19: Case and Cohort share accounts, sessions and the audit log in the stack. `AUTH_DISABLED=true` switches sign-in off outside production.
- 14: Marketplace content is checked against checksums that travel with it; there is no signature check in the app.
- The owner decides in S8.15g which findings are fixed before the tags.

## Behaviour
- Reads the EMR feed tables `public.fhir_*_emr`; the feed is empty until `npm run feed:rebuild` is run in the EMR repo.
- Database tests collide if run in parallel on one database (they pass one at a time).

## Tests
- Run on 2026-12-11 without a database: all 204 test files in `test/` pass one by one (database tests skipped). Run as a single `npm test` it took longer than four minutes here and was stopped.
- `npm run smoke` and `node e2e-case.js` need `SMOKE_DATABASE_URL`; not run in this session. S3.08c (feed to Case) is not run.
