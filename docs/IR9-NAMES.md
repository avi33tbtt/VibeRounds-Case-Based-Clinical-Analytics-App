# IR9: names for blank DM2 / HTN codes (awaiting your confirmation)

Nothing here has been added to the app. Mark each row yes, no, or give your own wording. Sources were checked on 2026-12-04.
"Page" means the page was opened; "title" means only a search result title was seen; "none" means not confirmed.

| # | Type | Code | Proposed name | Check | Source | Confirm |
|---|------|------|---------------|-------|--------|---------|
| 1 | Drug (RxNorm) | 310488 | Glipizide 10 MG Oral Tablet (**synthetic data says 5 MG**) | page | https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=155216cf-4bad-479a-83b6-032d4bd11c2e | |
| 2 | Drug | 310798 | Hydrochlorothiazide 25 MG Oral Tablet | page | https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=fa1c0b92-4360-bcfd-e053-6394a90a955a | |
| 3 | Drug | 665033 | Sitagliptin (strength not confirmed; synthetic data says 100 MG tablet) | page, name only | https://dailymed.nlm.nih.gov/dailymed/search.cfm?searchdb=rxcui&query=665033 | |
| 4 | Drug | 1545653 | Empagliflozin 10 MG Oral Tablet (from synthetic data) | none | | |
| 5 | Drug | 1551291 | Dulaglutide 1.5 MG/0.5ML Injectable (from synthetic data) | none | | |
| 6 | Drug | 866427 | Metoprolol Succinate Extended Release Oral Tablet (strength not confirmed; synthetic data says 50 MG) | none | | |
| 7 | Problem (SNOMED CT) | 4855003 | Retinopathy due to diabetes mellitus | title | https://bioportal.bioontology.org/ontologies/SNOMEDCT?p=classes&conceptid=4855003 | |
| 8 | Problem | 230572002 | Neuropathy due to diabetes mellitus | title | https://www.findacode.com/snomed/230572002--neuropathy-due-to-diabetes-mellitus.html | |
| 9 | Problem | 302866003 | Hypoglycemia | title | https://bioportal.bioontology.org/ontologies/SNOMEDCT?p=classes&conceptid=302866003 | |
| 10 | Lab (LOINC) | 2823-3 | Potassium [Moles/volume] in Serum or Plasma | title | https://www.findacode.com/loinc/2823-3--potassium-molesvolume-in-serum-or-plasma.html | |
| 11 | Lab | 2951-2 | Sodium [Moles/volume] in Serum or Plasma | title | https://www.findacode.com/loinc/2951-2--sodium-serpl-scnc.html | |
| 12 | Lab | 9318-7 | Albumin/Creatinine [Mass Ratio] in Urine | title | https://www.findacode.com/loinc/9318-7--albumincreatinine-mass-ratio-in-urine.html | |
| 13 | Lab | 72166-2 | Tobacco smoking status | title | https://www.findacode.com/loinc/72166-2--tobacco-smoking-status.html | |

## Also not in the shared dictionary (not seen as blank in the walkthrough findings)

| Type | Code | Name in synthetic data | Check |
|------|------|------------------------|-------|
| Procedure (SNOMED CT) | 401191002 | Diabetic foot examination | title: https://www.findacode.com/snomed/401191002--diabetic-foot-examination.html |
| Procedure | 274795007 | Retinal examination | none |
| Smoking value | 266919005 | Never smoker | none |
| Smoking value | 8517006 | Former smoker | none |
| Smoking value | 77176002 | Smoker | none |

## To check yourself

Look up rows 1 and 3 to 6 in RxNav (https://mor.nlm.nih.gov/RxNav/). Where a strength differs from the synthetic data, decide whether to correct the name or the code (a code change belongs with IR11).
