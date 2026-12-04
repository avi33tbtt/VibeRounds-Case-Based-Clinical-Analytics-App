# IR13: mapping the disease profile to Studio / CCIS artefacts

Prototype. Synthetic or de-identified, ethically approved and legally permitted data only. Not for clinical use.
Docs only. Nothing here changes code. It is input to row J0 (marketplace, LOCKED).

Sources read (2026-12-04): Studio `docs/PACKAGE-DESIGN.md` at `7e9d207` (the HEAD of the Studio repo when cloned), `docs/REPORT-V2.md` section 7, the three files in `profiles/` and `disease-profile.js`. **Not read:** the CCIS schemas and validator, the Studio element list and rule-pack design (A6). Where a mapping needs one of those, it says so. Every "maps to" below is a proposal until J0 checks it against CCIS.

## 1. What a profile holds today (IR12a to IR12d)

`template` (one template key), `summary` (latest values), `charts` (analytic, mode, value, unit, paired table), `drillCodes` (LOINC code, source in this app). No thresholds, goals or names.

## 2. Mapping

| Profile part | Studio / CCIS artefact | Proposed mapping | Status |
|--------------|------------------------|------------------|--------|
| `key`, `title` | pathway package `manifest` | `dm2`, `htn`, `dm2-htn` as package ids; title as `manifest.name`. | Id reuse across artefact types unchecked (design point 11.5). |
| template `appliesWhen.conditions` | pathway `contexts` | The words `diabetes`, `hypertension` are the context tags of `contexts` (a context says which elements belong, never what to do). `dm2-htn` has two contexts. The case app matches free text words; a context tag is a closed tag, so each word list maps to one tag. | Closed tag list is B2; not read. |
| template `steps` (analytic ids, order) | pathway `analytics` references (`required` or `optional`) to an **analytics package** | Each analytic id is one reference. Step `optional` maps to `optional`. Step order is array order. | Analytics package schema not read. The case app analytics are code in `case-dm-htn.js`; they are not published packages. |
| `summary` items (name, value columns, day column) | analytics package output, plus the element or concept the value belongs to | `HbA1c`, `Blood pressure`, `eGFR`, `UACR`, `LDL` are concepts. The column names (`Latest HbA1c (%)`) are this app's output names and do not travel. | Concept keys for these are not confirmed (Studio design point 6 says the DM and CKD sets share no concept except two pairs). |
| `charts` (mode, kind, unit, value, pairing) | analytics package output declaration | `value` and `unit` map to an output series. `pairedWith` (chart beside its table) is a report layout rule of this app. | V2 / V4 are this app's modes. No CCIS equivalent was found in the design. |
| `drillCodes` (LOINC, code) | element field `binding` to an external code system | A LOINC code is a binding on an element field. The profile `source` (`terminology:` or `sql:`) is internal and does not map. | Whether bindings to LOINC need a value set is not checked. |
| names for codes (none, IR9) | **local terminology package** (`local` code system, concepts, value sets) | Names go there only after you confirm them. | IR9 unconfirmed. |
| thresholds, goals, bands (none in a profile) | **rule pack** referenced by the pathway `rules` | Every number is data in a rule pack. A package holds no number (CCIS-REQ-025, 027). | Rule pack type is B10, not yet in the manifest enum. |
| nothing | `entryForm`, `stages` | The case app has no entry form. It does not read or write them. | Out of scope for the profile. |

## 3. Rules that carry over

- A pathway package references; it never embeds (CCIS-REQ-014). The profile already refuses numbers, which fits.
- Numbers go to rule packs, never to analytics packages or the pathway. IR10 (thresholds switch, YOU review) is the case app side of the same rule.
- Order is array order. Profile lists are ordered; keep them so.
- Imported or published content stays demo content, with the prototype banner, until a named clinician owner reviews it (ED-2).

## 4. Findings

1. **Unit spelling differs.** Chart entries write `mmHg`, while the data unit is `mm[Hg]` (`terminology.js`). A package would use the data unit (UCUM). Decide at J0 whether a profile keeps a display unit and a data unit apart.
2. **Summary columns are app names.** They cannot be shared with a package; a package would name outputs by concept. J0 needs one concept key per summary item.
3. **Modes have no counterpart.** V1, V2 and V4 describe what the case app may read. How a package states what data it needs (for example dates) is not known from the design.
4. **Source fields stay internal.** `terminology:` and `sql:` sources let this repo test a profile against its own code. They are not part of any artefact.

## 5. Input to J0

J0 should: read the CCIS analytics-package and pathway schemas; settle a unit rule (finding 1); settle concept keys for the five summary items; decide whether the `dataEgress` declaration is per package or per output; and confirm that bare versions resolve as exact pins (design point 11.2). No row here asks for a change in the case app.
