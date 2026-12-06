# Chunk 5.3a: every node input routed, validator side (written 2026-12-06, docs only; build after owner approval)

_Phase 5. Row 5.3 is split (rule 6) because most of it already exists. Found in the repo: typed outcomes (`answer`, `missing-data`, `conflicting`, `indeterminate`, one indeterminate required); a walker with route and rule trace (`ccis-walk.js`, row 3.4b); V5-001 to 008 (missing stage or node, unreachable stage, stage with no way out, first input's states, cycle warning). Gaps: only a node's **first** input has its states checked (V5-005); nothing says a missing or conflicting state of any other input must be routed; cycles are warned but never judged bounded (5.3b, 5.3c). "Stale" is not a state in the standard, so it cannot be checked and is not invented._

**Core rules:** attach `01-core.md` too. Unknown never becomes false or normal. Layout and logic checks only: no clinical number, no recommendation. Pure module; a skipped (unresolved) item is skipped, never guessed.

**Read only (3 files, ranges only):** `ccis-validator-semantic.js` lines 449-481 (`STATES_TO_COVER`, V5-005 form); `ccis-validator-entryform.js` lines 1-12 (module and rule table form); `ccis-validator.js` lines 31, 66 and 617 (import, rule spread, call site).

## Rules (layer 5, both **warning** at 0.1.0, like V5-007; promoting to error is a later row)
1. `CCIS-V5-054`: for a node input other than the first, a missing state (`absent`, `unknown`, `not-collected`, `conflicting`) is tested by no outcome of the node. Path `/nodes/<i>/outcomes`. The first input stays with V5-005.
2. `CCIS-V5-055`: an outcome of kind `answer` has conditions that all test missing states, so missing data would be answered as if it were a finding. Path `/nodes/<i>/outcomes/<j>`.
3. A node or input that is not an object is skipped. One diagnostic per node and input (list the states in the message), not one per state.

## Build (1 new module of about 45 lines, 2 small wiring edits, 1 test, 1 generated file)
New `ccis-validator-graph.js`: `GRAPH_RULES` and `nodeCoverageChecks(doc)` returning diagnostics in the existing form. `ccis-validator.js`: import, spread `GRAPH_RULES` into the rule table, call for `kind === 'pathway'` beside `entryFormChecks`. Then `npm run build:app` (index.html embeds the validator). Test `test/ccis-validator-graph.test.js` (8 cases), hand-written pathway clones: a covered second input (none); an uncovered missing state (054 names the input and states); first input uncovered (V5-005 only, not 054); a node with one input (none); an `answer` outcome on `absent` only (055); an `answer` mixing a value test and `absent` (none); malformed node skipped without throwing; byte-identical runs, input unchanged. Run the shipped snake and diabetes-CKD pathways through it and report any new warning in the summary; do not edit them.

## Verify
New test once, plus `test/ccis-validator-semantic.test.js`, any rule-count test that fails (update its count only), and `node scripts/build-app.js --check`. At most 3 breakage checks: skip the first-input exemption; flag a covered state; let a non-object node throw. Restore.

## Stop rules
If a schema, the walker, the compat module or a shipped pathway must change, STOP. No cycle logic (5.3b), no walker change (5.3c), no promotion to error, no "stale" state.

## Done when
All pass and `index.html` is rebuilt. Next: 5.3b (bounded cycles, needs your approval of a schema amendment), chunk file first.
