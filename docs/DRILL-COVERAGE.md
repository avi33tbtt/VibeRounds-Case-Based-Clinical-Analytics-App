# Drill-down coverage

Written by `node scripts/drill-coverage.js --write` (IMPROVE_PLAN D01). Do not edit by hand.

Made-up rows from a stub pool; no database. V3 and V5 are left out: the drill route refuses them (task D11).

Sections: 74 covered, 3 partial, 66 gap, 13 not exercised, 0 not run.

A summary table with one row per case holds counts, so it has no references; since task D04c it carries an `explain` (rule, what was searched) instead.

`explain` today (V1, V2, V4): the overview of every per-case summary, care gaps (screenings, with codes searched), data quality (all tables), HbA1c and blood pressure detail tables.
Still without `explain` (open): row-level explain, the other DM2 / HTN tables (treatment, screening, complications, metformin safety), and the what-changed / case-pathway event tables.

| Analytic | Mode | Section | Status | Linked / items |
|---|---|---|---|---|
| case-snapshot | V1 | overview | gap | 0 / 1 |
| case-snapshot | V1 | problems | covered | 36 / 36 |
| case-snapshot | V1 | drugs | covered | 28 / 28 |
| case-snapshot | V1 | allergies | covered | 10 / 10 |
| case-snapshot | V2 | overview | gap | 0 / 1 |
| case-snapshot | V2 | problems | covered | 36 / 36 |
| case-snapshot | V2 | drugs | covered | 28 / 28 |
| case-snapshot | V2 | allergies | covered | 10 / 10 |
| case-snapshot | V4 | overview | gap | 0 / 1 |
| case-snapshot | V4 | problems | covered | 36 / 36 |
| case-snapshot | V4 | drugs | covered | 28 / 28 |
| case-snapshot | V4 | allergies | covered | 10 / 10 |
| problem-list | V1 | overview | gap | 0 / 1 |
| problem-list | V1 | problems | covered | 36 / 36 |
| problem-list | V2 | overview | gap | 0 / 1 |
| problem-list | V2 | problems | covered | 36 / 36 |
| problem-list | V4 | overview | gap | 0 / 1 |
| problem-list | V4 | chronology | covered | 36 / 36 |
| comorbidity-burden | V1 | overview | gap | 0 / 1 |
| comorbidity-burden | V1 | conditions | covered | 16 / 16 |
| comorbidity-burden | V1 | pairs | covered | 120 / 120 |
| comorbidity-burden | V2 | overview | gap | 0 / 1 |
| comorbidity-burden | V2 | conditions | covered | 16 / 16 |
| comorbidity-burden | V2 | pairs | covered | 120 / 120 |
| comorbidity-burden | V4 | overview | gap | 0 / 1 |
| comorbidity-burden | V4 | accrual | covered | 16 / 16 |
| medication-history | V1 | overview | gap | 0 / 1 |
| medication-history | V1 | drugs | covered | 14 / 14 |
| medication-history | V1 | other | not exercised | 0 / 0 |
| medication-history | V2 | overview | gap | 0 / 1 |
| medication-history | V2 | drugs | covered | 28 / 28 |
| medication-history | V4 | overview | gap | 0 / 1 |
| medication-history | V4 | drugs | covered | 28 / 28 |
| medication-safety | V1 | overview | gap | 0 / 1 |
| medication-safety | V1 | pairs | covered | 4 / 4 |
| medication-safety | V2 | overview | gap | 0 / 1 |
| medication-safety | V2 | pairs | covered | 4 / 4 |
| medication-safety | V2 | conflicts | covered | 1 / 1 |
| medication-safety | V4 | overview | gap | 0 / 1 |
| medication-safety | V4 | pairs | covered | 4 / 4 |
| medication-safety | V4 | conflicts | covered | 1 / 1 |
| allergy-profile | V1 | overview | gap | 0 / 1 |
| allergy-profile | V1 | allergens | covered | 5 / 5 |
| allergy-profile | V1 | other | not exercised | 0 / 0 |
| allergy-profile | V2 | overview | gap | 0 / 1 |
| allergy-profile | V2 | allergens | covered | 10 / 10 |
| allergy-profile | V4 | overview | gap | 0 / 1 |
| allergy-profile | V4 | chronology | covered | 5 / 5 |
| lab-trends | V1 | overview | gap | 0 / 1 |
| lab-trends | V1 | tests | covered | 14 / 14 |
| lab-trends | V1 | other | not exercised | 0 / 0 |
| lab-trends | V2 | overview | gap | 0 / 1 |
| lab-trends | V2 | tests | covered | 28 / 28 |
| lab-trends | V4 | overview | gap | 0 / 1 |
| lab-trends | V4 | tests | covered | 14 / 14 |
| lab-trends | V4 | series | covered | 21 / 21 |
| chronic-control | V1 | overview | gap | 0 / 1 |
| chronic-control | V1 | measures | covered | 3 / 3 |
| chronic-control | V2 | overview | gap | 0 / 1 |
| chronic-control | V2 | measures | covered | 3 / 3 |
| chronic-control | V4 | overview | gap | 0 / 1 |
| chronic-control | V4 | measures | covered | 3 / 3 |
| encounter-history | V1 | overview | gap | 0 / 1 |
| encounter-history | V1 | types | covered | 1 / 1 |
| encounter-history | V1 | other | not exercised | 0 / 0 |
| encounter-history | V2 | overview | gap | 0 / 1 |
| encounter-history | V2 | classes | not exercised | 0 / 0 |
| encounter-history | V4 | overview | gap | 0 / 1 |
| encounter-history | V4 | timeline | not exercised | 0 / 0 |
| encounter-history | V4 | classes | not exercised | 0 / 0 |
| encounter-history | V4 | readmissions | not exercised | 0 / 0 |
| care-gaps | V1 | overview | gap | 0 / 1 |
| care-gaps | V1 | screenings | covered | 2 / 2 |
| care-gaps | V2 | overview | gap | 0 / 1 |
| care-gaps | V2 | screenings | covered | 2 / 2 |
| care-gaps | V4 | overview | gap | 0 / 1 |
| care-gaps | V4 | screenings | covered | 2 / 2 |
| case-pathway | V4 | overview | gap | 0 / 1 |
| case-pathway | V4 | events | covered | 4 / 4 |
| what-changed | V4 | overview | gap | 0 / 1 |
| what-changed | V4 | problems | not exercised | 0 / 0 |
| what-changed | V4 | drugs | not exercised | 0 / 0 |
| what-changed | V4 | results | covered | 14 / 14 |
| data-quality | V1 | overview | gap | 0 / 1 |
| data-quality | V1 | domains | gap | 0 / 5 |
| data-quality | V2 | overview | gap | 0 / 1 |
| data-quality | V2 | domains | gap | 0 / 6 |
| data-quality | V2 | systems | not exercised | 0 / 0 |
| data-quality | V4 | overview | gap | 0 / 1 |
| data-quality | V4 | domains | gap | 0 / 7 |
| data-quality | V4 | years | gap | 0 / 1 |
| dm2-hba1c-control | V1 | overview | gap | 0 / 1 |
| dm2-hba1c-control | V1 | detail | not exercised | 0 / 0 |
| dm2-hba1c-control | V2 | overview | gap | 0 / 1 |
| dm2-hba1c-control | V2 | detail | covered | 2 / 2 |
| dm2-hba1c-control | V2 | detail-chart | covered | 2 / 2 |
| dm2-hba1c-control | V4 | overview | gap | 0 / 1 |
| dm2-hba1c-control | V4 | detail | covered | 2 / 2 |
| dm2-hba1c-control | V4 | detail-chart | covered | 2 / 2 |
| dm2-treatment | V1 | overview | gap | 0 / 1 |
| dm2-treatment | V1 | detail | covered | 2 / 2 |
| dm2-treatment | V2 | overview | gap | 0 / 1 |
| dm2-treatment | V2 | detail | covered | 2 / 2 |
| dm2-treatment | V4 | overview | gap | 0 / 1 |
| dm2-treatment | V4 | detail | covered | 4 / 4 |
| dm2-treatment | V4 | detail-timeline-1 | covered | 4 / 4 |
| dm2-screening | V1 | overview | gap | 0 / 1 |
| dm2-screening | V1 | detail | partial | 3 / 5 |
| dm2-screening | V2 | overview | gap | 0 / 1 |
| dm2-screening | V2 | detail | partial | 3 / 5 |
| dm2-screening | V4 | overview | gap | 0 / 1 |
| dm2-screening | V4 | detail | partial | 3 / 5 |
| dm2-screening | V4 | detail-timeline-1 | covered | 3 / 3 |
| dm2-safety | V1 | overview | gap | 0 / 1 |
| dm2-safety | V2 | overview | gap | 0 / 1 |
| dm2-safety | V2 | detail | covered | 2 / 2 |
| dm2-safety | V4 | overview | gap | 0 / 1 |
| dm2-safety | V4 | detail | covered | 4 / 4 |
| dm2-complications | V1 | overview | gap | 0 / 1 |
| dm2-complications | V1 | detail | covered | 9 / 9 |
| dm2-complications | V2 | overview | gap | 0 / 1 |
| dm2-complications | V2 | detail | covered | 9 / 9 |
| dm2-complications | V4 | overview | covered | 1 / 1 |
| dm2-complications | V4 | detail | covered | 13 / 13 |
| dm2-complications | V4 | detail-timeline-1 | covered | 5 / 5 |
| htn-bp-control | V1 | overview | gap | 0 / 1 |
| htn-bp-control | V1 | detail | not exercised | 0 / 0 |
| htn-bp-control | V2 | overview | gap | 0 / 1 |
| htn-bp-control | V2 | detail | covered | 4 / 4 |
| htn-bp-control | V2 | detail-chart-systolic | covered | 1 / 1 |
| htn-bp-control | V2 | detail-chart-diastolic | covered | 1 / 1 |
| htn-bp-control | V4 | overview | covered | 1 / 1 |
| htn-bp-control | V4 | detail | covered | 1 / 1 |
| htn-bp-control | V4 | detail-chart-systolic | covered | 1 / 1 |
| htn-bp-control | V4 | detail-chart-diastolic | covered | 1 / 1 |
| htn-treatment | V1 | overview | gap | 0 / 1 |
| htn-treatment | V1 | detail | covered | 4 / 4 |
| htn-treatment | V2 | overview | gap | 0 / 1 |
| htn-treatment | V2 | detail | covered | 4 / 4 |
| htn-treatment | V4 | overview | gap | 0 / 1 |
| htn-treatment | V4 | detail | covered | 8 / 8 |
| htn-treatment | V4 | detail-timeline-1 | covered | 8 / 8 |
| htn-safety | V1 | overview | gap | 0 / 1 |
| htn-safety | V2 | overview | gap | 0 / 1 |
| htn-safety | V4 | overview | gap | 0 / 1 |
| htn-safety | V4 | detail | covered | 4 / 4 |
| htn-risk-followup | V1 | overview | gap | 0 / 1 |
| htn-risk-followup | V2 | overview | gap | 0 / 1 |
| htn-risk-followup | V4 | overview | covered | 1 / 1 |
| dm2-htn-bundle | V1 | overview | gap | 0 / 1 |
| dm2-htn-bundle | V2 | overview | gap | 0 / 1 |
| dm2-htn-bundle | V4 | overview | gap | 0 / 1 |
| dm2-htn-bundle | V4 | trend | covered | 5 / 5 |
| dm2-htn-bundle | V4 | trend-chart-egfr | covered | 2 / 2 |
| dm2-htn-bundle | V4 | trend-chart-bmi | covered | 1 / 1 |
| dm2-htn-bundle | V4 | trend-chart-weight | covered | 2 / 2 |
