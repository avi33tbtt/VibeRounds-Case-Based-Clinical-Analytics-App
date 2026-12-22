# UI and workflow improvement plan: Case Based app

> **PARKED (owner 2026-12-22): do not pick tasks from this file.** All work is tracked in the EMR repo: [M19](https://github.com/avi33tbtt/Vibe-Rounds---EMR/blob/main/program/plan/M19.md). Kept as history.

App: https://github.com/avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App
Look-and-feel reference (read only): https://github.com/avi33tbtt/VibeRounds-Clinical-Analytics-App
Baseline when written (2026-12-05): `npm test` = 1231 tests, 1188 pass, 0 fail, 43 skipped.

## SNAPSHOT (update on every delivery)
Done: 22 / 27 tested with `npm test`; U23 to U27 built, untested. Next task: none (run tests). Last zip: `ui-U27.zip`.

## PROTOCOL (instructions for Claude)
Commands: `do next`, `do U07`, `run test`, `status`, `split <id>`, `fix: <problem>`.

**`do next`** builds ONE task only:
1. `git clone --depth 1` the app repo. If the previous task's change is missing, stop and say so. Clone the reference only if the task says "Ref".
2. Read this file's PROTOCOL, RULES and the one task. Never read `index.html` whole: `grep -n "BEGIN:" index.html`, then `sed -n` only the section needed.
3. Size guard: at most about 150 changed source lines and 60 test lines, one UI section. If bigger, split into `U07a`, `U07b`, deliver the updated plan only.
4. Do not run tests yet (saves session limit).
5. **Deliver the zip first**: `ui-<id>.zip` with only new or changed files (repo-relative paths) plus this file with the task marked `[x]` "built, untested". Show `unzip -l`.
6. Then ask exactly: "Run tests, or do next?" and stop. Keep the reply to 3 sentences.

**`run test`**: apply the last zip to a fresh clone if not yet pushed, run the task's Test command, fix failures, and if anything changed deliver a new zip first, then ask "Do next?". Mark "tested" only for tests actually seen passing. In a new chat, I attach the zip or push it first.

I extract at the repo root, then `git add -A && git commit -m "ui-<id>" && git push`.

## RULES
- UI only unless the task says otherwise. No new dependency, no external fonts or CDN.
- Keep every existing element `id`, `data-tab` value and `BEGIN:`/`END:` marker; tests depend on them.
- Existing tests run the page's plain `<script>` blocks in a fake DOM. Give new shared scripts an `id` attribute (`<script id="ui-...">`), and guard against missing elements.
- No patient data in `localStorage`. UI preferences (such as "guide hidden") are fine.
- Never weaken consent, attestation, password, audit, case scoping or the "not for clinical use" notice.
- Do not edit vendored files listed in `vendor-pin.json`.
- Keep dark mode, keyboard access and 44px touch targets working.

## WHAT IS DIFFERENT TODAY
| Area | Reference app | Case app | Tasks |
|---|---|---|---|
| Look | One green theme, clear type scale, cards, roomy layout | Default-looking controls, one big white box per tab | U01-U04 |
| Navigation | Work tabs separated from guide tabs | 11 equal tabs | U05 |
| Guidance | "Getting started" steps with next action highlighted | No path from data to report | U06-U08 |
| Waiting | Progress bar with elapsed time and Cancel | Small text only | U09-U10 |
| Database page | Short status, details folded away | Raw text, empty table, AI settings mixed in | U11 |
| Import | Prominent data notice, one clear primary action | Long form, 3 sources stacked, password far from some buttons | U12-U13 |
| Explorer | (own design) | Must pick a scope and press Search; empty table | U14-U15 |
| Workspace | Folded sections with sub-navigation | Very long scroll; many disabled buttons | U16-U18 |
| Results | Clear empty states with a next step | "No result yet" text | U19 |
| Audit tab | Working viewer | Placeholder "Not yet built" | U20-U21 |

## TASKS

### Look
- [x] (tested) **U01 Theme tokens.** In the first `<style>`: replace colors with a green accent palette (light: accent `#0d6b50`, hover `#0a553f`, tint `#e7f3ee`, background `#f5f7f8`; add matching dark values), add radius, spacing and shadow variables. Ref: `:root` in reference `index.html`. Test: `npm test`.
- [x] (tested) **U02 Buttons and fields.** Add `.btn-primary`, secondary default, `.btn-danger`; 36px control height; solid faded disabled state (replace dashed look). Mark one primary button per tab. Test: `npm test`.
- [x] (tested) **U03 Page layout and headings.** Remove the single big box around each tab; add page title plus one-line description; `.card` class for blocks; consistent table style. Apply to Connect only as the pattern. Needs U01. Test: `node --test test/connect-login.test.js`.
- [x] (tested) **U04 Header.** App mark (own simple inline SVG), shorter title, status dot on the database chip, slim data notice, tidy Mode and basket controls. Test: `npm test`.

### Navigation and guidance
- [x] (tested) **U05 Tab bar.** Visual divider before Architecture, Capabilities, About; single scrollable row on phones; arrow-key movement between tabs. Test: `npm test`.
- [x] (tested) **U06 Guide box.** "Getting started" card above the tabs content: 1 Load data, 2 Pick cases, 3 Run analytics, 4 Build report; each button calls `showTab`. Can be hidden. Ref: `#vrGuide`, `.vr-steps`. Test: new `test/ui-guide.test.js`.
- [x] (tested) **U07 Guide progress.** Mark steps done and highlight the next one from real state (patient count, basket size, output present, report built). Needs U06. Test: `node --test test/ui-guide.test.js`.
- [x] (tested) **U08 Next-step buttons.** After success show one button: import -> Explorer; add to basket -> Workspace; run -> Output; output -> Report. No automatic tab jumps unless one exists today. Test: `npm test`.

### Feedback while working
- [x] (tested) **U09 Busy bar.** In `api()`: for requests over 700 ms show a bottom bar with spinner, label by URL and elapsed time. Ref: `#vrBusy`, `#vr-ux-js`. Test: new `test/ui-busy.test.js`.
- [x] (tested) **U10 Cancel and messages.** Cancel button using `AbortController` (not for imports or other writes); shared success/error message style for `role="status"` lines. Needs U09. Test: `node --test test/ui-busy.test.js`.

### Screens
- [x] (tested) **U11 Connect tab.** Status card ("Connected", database, table count); "Initialize schema" folded under "Manage database"; hide zero-row table behind an empty state with "Import data" button; AI settings in a folded section. Needs U03. Test: `node --test test/connect-login.test.js`.
- [x] (tested) **U12 Import layout.** Data notice and checkbox in one highlighted card; three folded sources (Demo data open, FHIR file, FHIR server); one shared batch name and password block above them. Test: `npm test`.
- [x] (tested) **U13 One-click demo.** "Load demo cases" button: generate the demo pack then import it, using the same checkbox and password checks; say what is missing next to the button. Needs U12. Test: new `test/ui-demo.test.js`.
- [x] (tested) **U14 Explorer auto-load.** Select the scope automatically when only one exists, search on scope or filter change and on Enter; put filters other than Scope and Search under "More filters". Test: `npm test`.
- [x] (tested) **U15 Explorer rows and empty states.** "Add" button in each row, visible selected state, loading and no-results messages, hide pager when one page. Keep the audit behaviour unchanged. Test: `npm test`.
- [x] (tested) **U16 Workspace sub-navigation.** Sticky links to Snapshot, Basket, Context, Run, AI; scroll to section. Test: `npm test`.
- [x] (tested) **U17 Workspace folding.** Make Saved case sets, Context and AI panels collapsible; keep Snapshot, Basket and Run open. Needs U16. Test: `npm test`.
- [x] (tested) **U18 Workspace empty state.** With an empty basket show one card with "Open Patient Data Explorer" and hide controls that cannot be used. Needs U17. Test: `npm test`.
- [x] (tested) **U19 Output, Compare, Report empty states.** Each says what is needed and has a button to get there; hide disabled toolbars until there is a result. Test: `npm test`.
- [x] (tested) **U20 Audit viewer.** Replace the placeholder: table from `GET /api/audit` (limit 100, "Load more"), admin-only message on 403. Server route should already exist in `security.js`; confirm it is mounted first. Ref: "Audit log tab" script. Test: new `test/ui-audit.test.js`.
- [x] (tested) **U21 Audit filters.** Date, user and action filters, CSV export, verify button. Needs U20. Test: `node --test test/ui-audit.test.js`.

### Finish
- [x] (tested) **U22 Visual check.** Playwright screenshots of every tab at 1280px and 390px, light and dark; list problems and fix only small CSS ones (others become new tasks). Test: `npm test`, `npm run smoke` if a throwaway database is available.

- [x] (built, untested) **U23 Remaining page layout.** Apply the U03 page pattern (`page`, `.page-head`, `.card`) to Explorer, Workspace, Output, Compare and Report; one tab per delivery if over the size guard. Test: `npm test`.
- [x] (built, untested) **U24 Phone header.** At 390px the header and guide push content below the first screen: fit Mode and basket on one row and start the guide collapsed on phones. Test: `npm test`.

- [x] (built, untested) **U25 Import messages.** After "Load demo cases" the same success text shows twice plus a counts line; show one. Test: `npm test`.
- [x] (built, untested) **U26 Output notes.** Fold the long notes block above the results (closed, with a count). Test: `npm test`.
- [x] (built, untested) **U27 Explorer preview position.** The record preview opens below the whole list; scroll it into view on open and back to the row on close. Test: `npm test`.

## LOG (newest first)
- 2026-12-05 U27 built, untested: opening a patient scrolls the preview to the top of the screen; closing it (button or Escape) scrolls back to the row, with focus kept on the row and no extra jump (`preventScroll`). Guarded where `scrollIntoView` is missing. Two tests added to `test/explorer-ui.test.js`. `index.html` in this zip also contains U23 to U26.
- 2026-12-05 U26 built, untested: Output notes are inside a closed fold "Notes (n)" (`#outNotesFold`, `#outNotesSum`); `#outNotes` and its children are unchanged, and the fold is hidden when there are no notes. One test added to `test/output-ui.test.js` (two ids added to its list). `index.html` in this zip also contains U23 to U25.
- 2026-12-05 U25 built, untested: after "Load demo cases" the result shows once beside the button; the generator line is cleared and the counts line is hidden (it still receives its text, so the next-step button and guide keep working). Other imports reset it to visible. Three test changes in `test/ui-demo.test.js`. `index.html` in this zip also contains U23 and U24.
- 2026-12-05 U24 built, untested: at 600px and below the header title has its own row, status chips follow, and Mode and the basket chip share one row (CSS only); the guide starts hidden on phones ("Show getting started guide" button, no focus move, nothing stored). Two tests added to `test/ui-guide.test.js`. `index.html` in this zip also contains U23.
- 2026-12-05 U23 built, untested: Explorer, Workspace, Output, Compare and Report use `section.tab.page` with `.page-head` and `.card` blocks (Explorer filters and list, Workspace case/basket/run blocks and Context fold, Output file loader and toolbar, Compare and Report toolbars). Markup only, all ids and `BEGIN:`/`END:` markers kept; `test/ui-pages.test.js` added.
- 2026-12-05 U22 repeated with a real server, PostgreSQL and the six demo cases: login, import, explorer, workspace, template run, output, report, case-set report, compare, audit, verify and CSV all worked. CSS fixes for phone overflow on Report and Compare, wrapped "Remove" buttons, tall audit rows and small "Notes" targets. New tasks U25-U27. `npm run smoke` 72 ok, 0 failed; `npm test` 1221 pass, 0 fail, 43 skipped.
- 2026-12-05 U22 tested: `npm test` 1264 tests, 1221 pass, 0 fail, 43 skipped. Fixed a U15 bug (two Explorer functions had landed in the AI settings script, so the Explorer list failed) and a guide test broken since U08. CSS: shorter guide on phones, audit table no longer breaks short words. Screenshots of all tabs (1280/390, light/dark, stubbed server): no page overflow or script errors. `npm run smoke` not run (no database).
- 2026-12-05 U21 built, untested: date (UTC), user and action filters, CSV export with the filters of the shown list, "Verify log integrity"; two tests added.
- 2026-12-05 U20 built, untested: audit viewer from `GET /api/audit` (route mounted by `auditMod.routes()` in `server.js`), 100 per page with "Load more", admin-only message on 403 (`<script id="ui-audit">`, `test/ui-audit.test.js`). Read only when the tab is opened.
- 2026-12-05 U19 built, untested: empty cards with a button on Output, Compare, Report and Case-set report; their toolbars are hidden until usable, and disabled print/download buttons are hidden (`<script id="ui-empty">`, `test/ui-empty.test.js`).
- 2026-12-05 U18 built, untested: with an empty basket one card with "Open Patient Data Explorer" replaces snapshot, basket, context, readiness and template controls (`<script id="ui-wsempty">`, `test/ui-wsempty.test.js`). Saved case sets, AI template suggestions and the AI panel stay.
- 2026-12-05 U17 built, untested: Saved case sets, Case context, AI template suggestions, AI case explorer, Code review and Enrichment view are folded (closed at start). The Context link opens its fold, and so does loading a saved context.
- 2026-12-05 U16 built, untested: sticky Snapshot / Basket / Context / Run / AI links (`<script id="ui-wsnav">`, `test/ui-wsnav.test.js`). AI does not open the panel; while it is closed the link goes to its button.
- 2026-12-05 U15 built, untested: "Add" button per row (does not open the preview, so no extra audited view), previewed and added rows highlighted, loading and no-results states with "Clear search and filters", pager hidden for one page; second next-step button above the list; three tests added.
- 2026-12-05 U14 built, untested: only scope preselected, search on filter change and Enter, "More filters" fold, stale replies ignored. Automatic listing happens only while the Explorer tab is open, so no extra audited reads at page load; two tests added.
- 2026-12-05 U13 built, untested: "Load demo cases" button with missing-item message; `test/ui-demo.test.js`.
- 2026-12-05 U12 built, untested: Import tab uses the page layout, one highlighted notice and checkbox card, shared batch and password card, three folded sources (Demo data open). Import result and next button sit below the sources.
- 2026-12-05 U11 built, untested: Connect status chip, folded "Manage database" and AI settings, empty state with "Import data"; one test added to `connect-login.test.js`.
- 2026-12-05 U10 built, untested: Cancel for slow reads only; shared success/error style for status lines, success style applied to Connect, AI settings and import messages.
- 2026-12-05 U09 built, untested: bottom busy bar for `api()` requests over 700 ms (`<script id="ui-busy">`, `test/ui-busy.test.js`). Direct `fetch` calls (report downloads) do not use it.
- 2026-12-05 U08 built, untested: next-step buttons after import, add to basket, run and output (`<script id="ui-next">`). Existing automatic jump to Output after a template run is unchanged.
- 2026-12-05 U07 built, untested: guide marks done and next steps from `/api/db-overview` patient count, `S.basket`, `S.result` and the report views; tests extended.
- 2026-12-05 U06 built, untested: getting started card (`<script id="ui-guide">`) and `test/ui-guide.test.js`. Hiding is not remembered after reload because `ui-shell.test.js` forbids browser storage in `index.html`.
- 2026-12-05 U05 built, untested: divider before the guide tabs, one scrollable tab row on phones, Left/Right/Home/End keys with roving tabindex (`<script id="ui-tabs">`).
- 2026-12-05 U04 built, untested: inline SVG app mark, title "VibeRounds Cases" (page `<title>` unchanged), database status dot, slimmer data notice (same wording), aligned Mode and basket controls.
- 2026-12-05 U03 built, untested: Connect uses `section.tab.page` (no outer box), `.page-head`, `.card`, `table.tbl`. Other tabs keep the old box until they adopt `page`.
- 2026-12-05 U02 built, untested: primary/danger button styles, 36px controls (44px on touch), faded disabled state. Primary: connInit, impGo, exSearch, tpRun, outDownload, ccRun, repBuild (Audit and guide tabs have no buttons).
- 2026-12-05 U01 built, untested: green palette and radius/spacing/shadow variables in `index.html`; matching colors in `login.html`.
