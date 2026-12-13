# J0: how the Case app will run CCIS analytics packages

Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.
Written 2026-12-13. Docs only. Started before I5 (deployment) at the owner's request.

Read: CCIS `285a70f` (`ccis-import.js`, `ccis-compat.js`, `ccis-bind.js`, `ccis-exec.js`, `ccis-run.js` headers; context-envelope, analytics and run-record schemas), Studio `cc9ca98` `docs/PACKAGE-DESIGN.md` (parts), Marketplace clone of the same day.
Checked by running: all 10 analytics-package files in the Marketplace (8 ids, all draft) load with `prepareAnalytic` on Node 22 when runtime limits are given. Not run: a whole case through import, compatibility and execution.

## Decisions

1. **Engine.** Vendor the CCIS pure modules (`ccis-compile`, `-import`, `-compat`, `-exec`, `-bind`, `-walk`, `-cycles`, `-run` and `ccis/validators`) into `ccis-copy/` with a pinned commit and checksum test, as `market-copy/` does. They are ES modules: load with `await import()`. No new npm dependency. CCIS declares Node >= 22 and this app >= 18: CI and `engines` must move to 22.
2. **Packages.** Read `analytics-package` files and the `contextual-element` / `pathway` artefacts they reference from a synced Marketplace copy; verify checksums. This is a different format from `analytics-spec` (which the app already reads): keep both, separate readers, one Marketplace tab.
3. **Envelope.** One envelope per case, built from the case-scoped views only. `case.ref` = HMAC-SHA256 of the case key with a server secret (hex, 32 characters): pseudonymous, never a patient id. `applied` lists the element and pathway versions the package needs. `producer` = this app and its version.
4. **Concepts (the main work).** A record goes into the envelope only when its code maps exactly to a concept of an applied element field. No text or similarity matching. Unmapped records are counted and shown, never guessed. No units are converted here; the engine uses the package's `conversions`.
5. **Source facts.** Observations need `effective`, `recorded`, `status`, `sourceClass` and `provenance`. Times must carry a zone or offset. A record missing one of these is left out and counted; nothing is filled in.
6. **Mode.** Needs coded, dated records: offered in V4 only at first (V5 later).
7. **Parameters.** All off unless the person types a value, matching the engine's default. No app default.
8. **Data egress.** The CCIS schemas have no `dataEgress` field. The adapter runs on the server with no network call, so the app declares `egress: { sent: false }` itself. A package cannot change that.
9. **Result.** Each run record becomes a `Result`: one section per output, with its warnings, limitations and missing-data notes unchanged; `runId`, package versions and checksums go in the notes. Skipped packages are listed with their reason. Draft status is shown on every result.
10. **Scope.** Analytics only. Rule packs and EMR write-back are out. Several cases = one run per case.

## Open before J1c

- Which code systems the element fields bind to, compared with the demo codes in this app. If they do not match, packages will report "Needs data" on demo cases.
- Whether to demo with `request.runNeedsData` (off by default).

## Rows

J1a vendor engine; J1b Marketplace reader for analytics packages; J1c envelope builder; J1d run and wrap as `Result`, route and audit.
