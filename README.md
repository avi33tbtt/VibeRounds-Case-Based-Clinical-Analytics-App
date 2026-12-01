# VibeRounds Case Based Clinical Analytics App

**Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.**

Takes FHIR data, lets you choose one case (or a few) in the Patient Data Explorer, and gives exploratory analytics for that case in modes V1 to V5 from three intelligence sources: 1) templates, 2) an LLM, 3) the Clinical Intelligence Studio / CCIS analytics library via the Marketplace (future).

> **Data-use rule (CD-11).** Use only de-identified data that is ethically approved and legally permitted. The LLM features send case data to an external service; they are off by default and sit behind a disclaimer and consent step (built in phase F).

## Status

Under construction, one row at a time. The plan, decisions and progress tracker are in:

- [`CASE_APP_PLAN_AND_TRACKER.md`](CASE_APP_PLAN_AND_TRACKER.md): plan, protocol, task rows, progress log
- [`DECISIONS.md`](DECISIONS.md): accepted decisions CD-1 to CD-11

Reference app (cohort analytics, source of copied modules): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App

## Run the tests

Needs Node 18 or newer. No database and no network.

```
npm test
```

## Configure

Copy `.env.example` to `.env` and edit. The server itself arrives with row B1.

## License

MIT, see `LICENSE`.
