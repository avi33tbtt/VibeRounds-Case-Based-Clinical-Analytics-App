// CCIS VALIDATOR, row 5.3a: layer 5 checks that every input of a decision node has its missing states routed. Prototype. Synthetic data only.
// Pure. A node or input that is not an object is skipped, never guessed. Layout and logic only: no clinical number, no recommendation.
import { cyclicGroups } from './ccis-cycles.js';
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const arr = (x) => (Array.isArray(x) ? x : []);
const diag = (severity, ruleId, path, message, hint) => ({ severity, ruleId, path, message, hint });

export const MISSING_STATES = ['absent', 'unknown', 'not-collected', 'conflicting'];

export const GRAPH_RULES = [
  { ruleId: 'CCIS-V5-054', layer: 5, severity: 'warning', summary: 'A decision node input other than the first has a missing state that no outcome tests.' },
  { ruleId: 'CCIS-V5-055', layer: 5, severity: 'warning', summary: 'An answer outcome tests only missing states, so missing data would be answered as a finding.' },
  { ruleId: 'CCIS-V5-056', layer: 5, severity: 'error', summary: 'A stage declares maxVisits but no cycle passes through it.' },
  { ruleId: 'CCIS-V5-057', layer: 5, severity: 'warning', summary: 'A cycle is bounded only by a declared maxVisits; the walker does not enforce it yet (row 5.3c).' },
];

const states = (w) => (Array.isArray(w.is) ? w.is : [w.is]);

export function nodeCoverageChecks(doc) {
  const out = [];
  if (!isObj(doc)) return out;
  arr(doc.nodes).forEach((node, i) => {
    if (!isObj(node)) return;
    const base = `/nodes/${i}`;
    const outcomes = arr(node.outcomes).filter(isObj);
    const inputs = arr(node.inputs).filter(isObj);
    inputs.slice(1).forEach((inp) => {
      if (typeof inp.key !== 'string') return;
      const seen = new Set();
      outcomes.forEach((o) => arr(o.when).forEach((w) => isObj(w) && w.input === inp.key && states(w).forEach((s) => seen.add(s))));
      const lost = MISSING_STATES.filter((s) => !seen.has(s));
      if (lost.length > 0) {
        out.push(diag('warning', 'CCIS-V5-054', `${base}/outcomes`,
          `No outcome of node "${node.id}" handles the input "${inp.key}" when it is in the state ${lost.map((s) => `"${s}"`).join(', ')}.`,
          'Add an outcome for each missing state. A missing input must never fall through as normal.'));
      }
    });
    arr(node.outcomes).forEach((o, j) => {
      if (!isObj(o) || o.kind !== 'answer') return;
      const when = arr(o.when).filter(isObj);
      if (when.length > 0 && when.every((w) => states(w).every((s) => MISSING_STATES.includes(s)))) {
        out.push(diag('warning', 'CCIS-V5-055', `${base}/outcomes/${j}`,
          `The answer outcome "${o.id}" of node "${node.id}" tests only missing states, so missing data would be answered as a finding.`,
          'Use the kind missing-data, conflicting or indeterminate for an outcome that tests only missing states.'));
      }
    });
  });
  return out;
}

// Row 5.3b: bounded cycles. A stage's `maxVisits` (A-020) must sit in a cycle (056); a cycle that holds one is bounded, and says so (057).
export function cycleChecks(doc) {
  const out = [];
  if (!isObj(doc)) return out;
  const stages = arr(doc.stages);
  const groups = cyclicGroups(stages, doc.transitions);
  const inCycle = new Set(groups.flat());
  stages.forEach((s, i) => {
    if (isObj(s) && s.maxVisits !== undefined && !inCycle.has(s.id)) {
      out.push(diag('error', 'CCIS-V5-056', `/stages/${i}/maxVisits`,
        `Stage "${s.id}" declares maxVisits, but no cycle of transitions passes through it.`,
        'Remove maxVisits, or add the transition that makes the stage part of a loop.'));
    }
  });
  groups.forEach((g) => {
    const at = stages.findIndex((s) => isObj(s) && g.includes(s.id) && Number.isInteger(s.maxVisits));
    if (at >= 0) {
      out.push(diag('warning', 'CCIS-V5-057', `/stages/${at}/maxVisits`,
        `The cycle through stage "${stages[at].id}" is bounded only by its declared maxVisits. A run does not count visits yet.`,
        'The bound is a declaration. Counting visits at run time arrives in a later row.'));
    }
  });
  return out;
}
