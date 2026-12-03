# Report V2 contract (phase IR, row IR1)

Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.
Docs only. This file fixes the shapes and rules that rows IR2 to IR13 build against. It changes no code. Where it says "today", it describes the repo at row IR1; where it says "will", a later IR row builds it.

Scope: type 2 diabetes (DM2), hypertension (HTN) and both together. They are the pattern for later diseases (see section 6). CD-8 and case scoping apply to every row.

## 1. What an exported V2 report lacked (found 2026-12-04)

1. It was run in V2, so it had no dates. Dates, trends and timelines need V4.
2. The DM2 / HTN analytics in `case-dm-htn.js` return tables and text only; none returns a `series` or `timeline` section.
3. The exported HTML (`report.js` `toHtml`) names `series`, `timeline` and `graph` sections and leaves them to the JSON export. The Output tab already draws them (`chart` and `lanes` in `index.html`, reached by `window.drawSection`).
4. The report had 0 evidence references, so nothing could be traced to a source record.

## 2. Chart sections

No new section kind. `SECTION_KINDS` in `case-analytics.js` already has `series` and `timeline`. The Output drawers already read these shapes, so analytics emit them as they are:

```
series   { id, title, kind:'series', chart:'line'|'bar', unit?, xLabel?, yLabel?,
           series:[ { name, points:[ { x, y, ref? } ] } ] }
timeline { id, title, kind:'timeline', asOf?:'YYYY-MM-DD',
           lanes:[ { name, events:[ { date:'YYYY-MM-DD', label, ref? } ] } ] }
```

Rules:

- **Line series (V4 only):** `x` is a plain date `YYYY-MM-DD`, `y` a number as stored. One chart per unit. Units are never mixed or converted on one axis (HbA1c %, eGFR, UACR, potassium, BMI or weight and each BP pressure are separate or separately labelled by unit).
- **Bar series (V2):** a distribution of values in bins or counts, with no dates. A bar chart never implies a trend.
- **V1 (text):** no chart. Dates and values read from text are not drawn.
- **Limits the drawers already apply stay:** at most 6 series, 2,000 points per series, 8 lanes, 500 events per lane section; the section says when it cut or skipped anything. Points without a numeric `y` and events without a real date are counted, not drawn.
- **A chart states no judgement.** While thresholds are off (section 5), no band, target line or colour means "good" or "bad".

## 3. A chart is paired with its table

- A chart never replaces a table. Every chart section is added **beside** a table section that holds the same numbers.
- The chart section id is `<table id>-chart` (or `-timeline`) and carries `pairedWith: '<table id>'`. The table is the record; the chart is a view of it.
- Every drawn value is also available as text (the Output drawers already offer "Values as text"; the exported HTML gets a text alternative, row IR4a).
- A section that exists in one form only (a table with no chart, a chart with no table) is always shown, whatever the view choice (section 4).

## 4. View choice

- Three views: **Tables**, **Charts**, **Both**. Default **Both**.
- The choice is page state only (nothing stored, no patient data in storage). It is applied in Output (IR5a), the Report tab and the exported HTML (IR5b).
- In the exported HTML the switch is style-only (no script), and printing follows the choice.
- In **V1 / V2** a note says that dates and trends need V4, and the template run and the report offer "run again in V4" (IR2). The report header states the mode and the as-of date plainly (IR2).

## 5. Thresholds stay apart from the template

- Today the demo thresholds sit in `case-dm-htn.js` (`THRESHOLDS`) and apply only with `params.demoThresholds = true`; templates carry no thresholds. That separation stays.
- A template says **which** analytics run and in what order. It never holds a number that judges a value.
- A threshold is data owned by a rule source, marked as a demo, off by default, with a banner when on. Individual targets (for example an HbA1c or BP goal) are entered in the case context, not in a template or a chart.
- Report and UI wording uses plain words ("demo thresholds off"), not `params.demoThresholds` (IR8).
- Row IR10 needs the repo owner to review the thresholds first (CD-8). No row here invents clinical content.

## 6. Drill reference on a row or point

- A **reference** is `{ resource, id }`, the same shape as `Result.evidence` today. It names one source record. It never holds a name, a date of birth or free text.
- A table row carries references in a parallel list: `section.drill = [ [ref, ...], ... ]`, one entry per row (an empty list when a row has none). A chart point or timeline event carries `ref` (one reference, or a list).
- The case id shown to the person is the case alias already used in Compare and Report, never a raw patient id in a place that is exported by default.
- References come only from the case-scoped views, so they cannot point outside the basket.
- Opening a reference calls a **drill-down route** (IR6a): read-only connection, cases in the basket only, permission checked, audited as a patient-data read, row cap, mode respected (no dates in V2), stale replies dropped in the page (IR6c).
- Exports carry references only by default. A source-record appendix is off by default and warns that it holds case-level data (IR6d).
- `validateResult` today checks tables and text only; the series, timeline and `drill` shapes above are validated when the first row that emits them lands (IR3a, IR6b).

## 7. What stays reusable per disease (disease profile, IR12)

A disease is added as data, not as code in the report path. The profile (JSON, validated, no code) will hold:

| Part | Holds | Does not hold |
|------|-------|---------------|
| template key | which template runs for this disease | thresholds |
| charts | which analytic and value give which chart, unit, mode | a clinical verdict |
| drill codes | which codes a drill shows, with their source | names not confirmed (IR9) |
| summary items | latest values with dates (V4), found or missing, open prompts (IR7) | any judgement while thresholds are off |

Shared by every disease: the Result shape, the section kinds, the view switch, the export, the drill route and the audit. Per disease: the profile only. Mapping to Studio / CCIS artefacts is row IR13 (docs only); numbers go to rule packs, not to analytics packages.

## 8. Row map

| Need | Row |
|------|-----|
| mode and as-of in header, "run again in V4" | IR2 |
| HbA1c series (V4), distribution bars (V2) | IR3a |
| BP series and bars | IR3b |
| bundle series per unit (eGFR, UACR, potassium, BMI or weight) | IR3c |
| lanes for drug classes, screening, complications | IR3d |
| series and timeline drawn in exported HTML | IR4a, IR4b |
| Tables / Charts / Both | IR5a, IR5b |
| drill route, row and point references, panel, export appendix | IR6a to IR6d |
| summary at the top | IR7 |
| readability | IR8 |
| names for blank codes (you confirm) | IR9 |
| demo thresholds switch (you review) | IR10 |
| synthetic data for V1 and old drug courses | IR11 |
| disease profile, Studio mapping | IR12, IR13 |

## 9. Not decided here (ask before building)

- Whether `drill` stays a parallel list or becomes a column hidden from the table; the parallel list is the default above because it leaves every `cols` and `rows` check as it is.
- Which analytics beyond DM2 and HTN get charts (not in scope).
