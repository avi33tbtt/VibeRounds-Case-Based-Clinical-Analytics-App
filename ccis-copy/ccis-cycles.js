// CCIS, rows 5.3b and 5.3c: stages that sit in a cycle of transitions (shared by the validator and the walker). Prototype. Synthetic data only.
// Pure. Strongly connected groups of more than one stage, or a self-loop, in stage order. Unknown stage ids and non-objects are skipped.
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const arr = (x) => (Array.isArray(x) ? x : []);

export function cyclicGroups(stages, trans) {
  const ids = arr(stages).filter(isObj).map((s) => s.id);
  const known = new Set(ids);
  const out = new Map(ids.map((id) => [id, []]));
  for (const t of arr(trans)) if (isObj(t) && known.has(t.from) && known.has(t.to)) out.get(t.from).push(t.to);
  const index = new Map(); const low = new Map(); const on = new Set(); const stack = []; const groups = []; let n = 0;
  const visit = (v) => {
    index.set(v, n); low.set(v, n); n += 1; stack.push(v); on.add(v);
    for (const w of out.get(v)) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v), low.get(w))); } else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const g = [];
      let w;
      do { w = stack.pop(); on.delete(w); g.push(w); } while (w !== v);
      if (g.length > 1 || out.get(v).includes(v)) groups.push(g);
    }
  };
  for (const id of ids) if (!index.has(id)) visit(id);
  const pos = new Map(ids.map((id, i) => [id, i]));
  return groups.map((g) => g.sort((a, b) => pos.get(a) - pos.get(b))).sort((a, b) => pos.get(a[0]) - pos.get(b[0]));
}


// The stages of every cycle that holds a stage with a declared `maxVisits` (A-020). Those cycles are bounded.
export function boundedStages(stages, trans) {
  const list = arr(stages);
  const out = new Set();
  for (const g of cyclicGroups(list, trans)) {
    if (g.some((id) => list.some((s) => isObj(s) && s.id === id && Number.isInteger(s.maxVisits)))) g.forEach((id) => out.add(id));
  }
  return out;
}
