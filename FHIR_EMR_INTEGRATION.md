# FHIR EMR integration: what it means for this repo
> **The EMR repository is no longer available.** Mentions of it here (feed tables, programme tracker, security review) are historical; those documents cannot be opened.


> **Scope (owner 2026-12-22):** Install and run case analytics from the Marketplace (F10). Other open rows in this repo are parked. Current work is tracked in [TRACKER.md](https://github.com/avi33tbtt/Vibe-Rounds---Marketplace/blob/main/TRACKER.md).

Date: 2026-12-08. Master plan: `PLAN.md` in the proposed repo `VibeRounds-EMR-FHIR` (file `EMR_PLAN.md` until that repo exists). If this note and the master disagree, the master wins.
These rows are **not** part of this repo's "do next" order until the owner asks for one by id.

## The idea, so it stays intact
- **FHIR stack:** new FHIR R4 EMR, VCF, VCC-FHIR, the `fhir/` part of the Marketplace, case and cohort analytics.
- **CCIS side (already there):** EMR Enhancer, Clinical Intelligence Studio, native CCIS and `ccis-market/1`.
- **Coding:** SNOMED CT for everything except LOINC for labs (and vital signs) and RxNorm for drugs.
- **Data:** the EMR is the only writer of clinical records. It feeds de-identified rows into `fhir_*_emr` tables with the analytics apps' schema.
- **UI standard:** the case and cohort analytics apps.

## Rows for this repo
This app's schema (`FHIR_TABLES`, `batchDdl`, `mapResource`) and UI are the standard the EMR copies. Changing them is now a cross-repo change: update the EMR's vendored copy too.
- [x] **EMR-1** Refuse import and delete for batch suffix `emr` and `emr_<n>` (owned by the EMR). Done: `server.js` (`isReservedSuffix`; import and both delete routes answer 403 `BATCH_RESERVED`, `dropBatch` refuses as a backstop), `test/batch-reserved.test.js` 5/5.
- [x] **EMR-2** Test that EMR-shaped rows work: SNOMED CT vaccine codes, derived blood pressure component rows (no double counting with the panel), pseudonymous ids, year-only birth dates. Done: `test/emr-rows-db.test.js` 4/4 on PostgreSQL 16 (needs `TEST_DATABASE_URL`); rows come from `test/emr-feed.fixture.json`, written by the EMR projector. The blood pressure panel stays as a record with no value, so record counts include it; values are read once. Age is counted from 1 January of the birth year, so it can be one year high.
- [x] **EMR-3** Check `vibe_readonly` can read `fhir_*_emr` and cannot reach schema `emr`. Done: `test/emr-readonly-db.test.js` 3/3 on PostgreSQL 16 (needs `TEST_DATABASE_URL` and `EMR_REPO_DIR`). `db-readonly.sql` unchanged. If the EMR owns the feed tables under its own role, they are closed until the EMR runs `grantFeed` for `vibe_readonly` and the app's import role.
