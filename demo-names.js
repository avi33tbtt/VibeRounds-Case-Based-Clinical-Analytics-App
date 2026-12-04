'use strict';
// Demo names for codes that showed blank in DM2 / HTN reports (tracker row IR9; list and sources in docs/IR9-NAMES.md). Local file, not vendored.
// A name is added only for a code that was looked up (page or title seen) and that the repo owner released for adding. Codes still open in IR9 are NOT here:
//   310488 (strength differs from DailyMed), 1545653, 1551291, 866427 (not looked up). They stay blank until confirmed.
// Names are labels for the demo dictionary (CD-8), not clinical statements. `source` says where the name was checked.
const DAILYMED = 'https://dailymed.nlm.nih.gov/dailymed/';
const NAMES = {
  rx: {
    '310798': { name: 'Hydrochlorothiazide 25 MG Oral Tablet', source: `${DAILYMED}lookup.cfm?setid=fa1c0b92-4360-bcfd-e053-6394a90a955a`, checked: 'page' },
    '665033': { name: 'Sitagliptin', source: `${DAILYMED}search.cfm?searchdb=rxcui&query=665033`, checked: 'page, name only (strength not confirmed)' }
  },
  dx: {
    '4855003': { name: 'Retinopathy due to diabetes mellitus', source: 'https://bioportal.bioontology.org/ontologies/SNOMEDCT?p=classes&conceptid=4855003', checked: 'title' },
    '230572002': { name: 'Neuropathy due to diabetes mellitus', source: 'https://www.findacode.com/snomed/230572002--neuropathy-due-to-diabetes-mellitus.html', checked: 'title' },
    '302866003': { name: 'Hypoglycemia', source: 'https://bioportal.bioontology.org/ontologies/SNOMEDCT?p=classes&conceptid=302866003', checked: 'title' }
  },
  ob: {
    '2823-3': { name: 'Potassium [Moles/volume] in Serum or Plasma', source: 'https://www.findacode.com/loinc/2823-3--potassium-molesvolume-in-serum-or-plasma.html', checked: 'title' },
    '2951-2': { name: 'Sodium [Moles/volume] in Serum or Plasma', source: 'https://www.findacode.com/loinc/2951-2--sodium-serpl-scnc.html', checked: 'title' },
    '9318-7': { name: 'Albumin/Creatinine [Mass Ratio] in Urine', source: 'https://www.findacode.com/loinc/9318-7--albumincreatinine-mass-ratio-in-urine.html', checked: 'title' },
    '72166-2': { name: 'Tobacco smoking status', source: 'https://www.findacode.com/loinc/72166-2--tobacco-smoking-status.html', checked: 'title' }
  }
};
module.exports = { NAMES };
module.exports.selftest = () => {
  const assert = require('assert');
  for (const [kind, m] of Object.entries(NAMES)) for (const [code, d] of Object.entries(m)) {
    assert.ok(/^[0-9]+(-[0-9])?$/.test(code), `${kind} ${code}`); assert.ok(d.name && /^https:\/\//.test(d.source) && d.checked, code);
  }
  console.log('demo-names selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
