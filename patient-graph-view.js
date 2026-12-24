'use strict';
// Canvas view of one patient's knowledge graph (TASKS.md B2), ported from the cohort app's `KGC` drawing engine. Draws the data of patient-graph.js.
// Drag a node (it stays where dropped), drag the background to pan, wheel to zoom, hover to fade everything unconnected, click to select,
// double-click (or "Focus on this") to show only a node and its neighbours. Pinch zooms on touch screens (TASKS.md B4).
// Tick boxes hide node types and link types. Keyboard, with the graph focused: arrows pan, + and - zoom, 0 fits, n and p step through the nodes,
// Enter focuses the selected node, Escape clears the focus, then the selection. "Download PNG" saves the picture as shown; "Download JSON" saves the
// nodes and links as shown. Both are made in the browser. They hold patient data.
//   PatientGraphView (page) / require('./patient-graph-view') (tests):
//     create(host, graph) -> { setGraph(graph), select(id), focus(id|null), reset(), fit(), destroy(), canvas, state }
//   Pure helpers, tested without a DOM: layout, neighbours, filtered, visible, radius, fitView, zoomAt, hitTest, labelX, exportData, iterationsFor.
// Text only (textContent and canvas text). Nothing is stored in the browser and nothing is sent anywhere.
(function (root) {
  const KIND_COL = { patient: ['#fff59d', '#f57f17'], condition: ['#ffcdd2', '#c62828'], medication: ['#bbdefb', '#1565c0'], lab: ['#c8e6c9', '#2e7d32'], procedure: ['#e1bee7', '#6a1b9a'], encounter: ['#ffe0b2', '#e65100'] };
  const KIND_NAME = { patient: 'patient', condition: 'condition', medication: 'drug', lab: 'lab / vital', procedure: 'procedure', encounter: 'encounter' };
  const TYPE_NAME = { has: 'in the record', treated_by: 'treated by', monitored_by: 'monitored by', interacts_with: 'interacts with', screened_by: 'screened by', leads_to: 'can lead to', during: 'during encounter', same_day: 'same day' };
  const LINE = { record: { col: '#bdbdbd', dash: [], width: 1, alpha: 0.5 }, terminology: { col: '#5e35b1', dash: [], width: 2.5, alpha: 0.85 }, co_timing: { col: '#607d8b', dash: [5, 4], width: 1.2, alpha: 0.6 } };
  const BASIS_NAME = { record: 'record links', terminology: 'known relations', co_timing: 'same-time links' };
  const W = 1000, H = 700, TAU = Math.PI * 2, MIN_K = 0.1, MAX_K = 8;

  const radius = n => (n.kind === 'patient' ? 20 : Math.min(18, 7 + 3 * Math.sqrt(Math.max(0, n.count - 1))));

  // Work is roughly nodes² x rounds, so big records get fewer rounds: otherwise the page stops responding.
  const WORK = 3e7, iterationsFor = n => Math.max(20, Math.min(260, Math.floor(WORK / Math.max(1, n * (n - 1) / 2))));
  // Deterministic force layout. The patient starts (and stays pulled to) the middle; "has" links are weak so the other links shape the picture.
  function layout(graph, { iterations = iterationsFor(graph.nodes.length), positions = {}, pinned = new Set() } = {}) {
    const nodes = graph.nodes, n = nodes.length, cx = W / 2, cy = H / 2;
    if (!n) return {};
    const idx = new Map(nodes.map((x, i) => [x.id, i])), x = [], y = [];
    nodes.forEach((node, i) => {
      const p = positions[node.id], a = TAU * i / n, R = node.kind === 'patient' ? 0 : Math.min(W, H) * 0.38;
      x[i] = p ? p.x : cx + R * Math.cos(a); y[i] = p ? p.y : cy + R * Math.sin(a);
    });
    const E = graph.edges.map(e => [idx.get(e.a), idx.get(e.b), e.basis === 'terminology' ? 0.9 : e.basis === 'co_timing' ? 0.3 : 0.15]).filter(e => e[0] !== undefined && e[1] !== undefined && e[0] !== e[1]);
    const k = Math.sqrt(W * H / n) * 0.7, fixed = nodes.map(node => pinned.has(node.id) && !!positions[node.id]), rr = nodes.map(radius);
    for (let it = 0; it < iterations; it++) {
      const dx = new Array(n).fill(0), dy = new Array(n).fill(0);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        let ox = x[i] - x[j], oy = y[i] - y[j], d = Math.hypot(ox, oy);
        if (d < 0.01) { ox = 0.01 * (i + 1); oy = 0.01 * (j + 1); d = Math.hypot(ox, oy); }
        if (d > 4 * k) continue;
        const min = rr[i] + rr[j] + 18, f = (k * k) / d + (d < min ? (min - d) * 6 : 0);
        dx[i] += ox / d * f; dy[i] += oy / d * f; dx[j] -= ox / d * f; dy[j] -= oy / d * f;
      }
      for (const [a, b, w] of E) {
        const ox = x[a] - x[b], oy = y[a] - y[b], d = Math.hypot(ox, oy) || 0.01, f = (d * d) / k * w;
        dx[a] -= ox / d * f; dy[a] -= oy / d * f; dx[b] += ox / d * f; dy[b] += oy / d * f;
      }
      const temp = (W / 12) * (1 - it / iterations) + 0.5;
      for (let i = 0; i < n; i++) {
        if (fixed[i]) continue;
        const pull = nodes[i].kind === 'patient' ? 0.5 : 0.04;
        dx[i] += (cx - x[i]) * pull; dy[i] += (cy - y[i]) * pull;
        const d = Math.hypot(dx[i], dy[i]) || 0.01, s = Math.min(d, temp);
        x[i] += dx[i] / d * s; y[i] += dy[i] / d * s;
      }
    }
    return Object.fromEntries(nodes.map((node, i) => [node.id, { x: x[i], y: y[i] }]));
  }

  // The node and everything one link away (every node is one link from the patient).
  function neighbours(graph, id) {
    const set = new Set([id]);
    for (const e of graph.edges) { if (e.a === id) set.add(e.b); else if (e.b === id) set.add(e.a); }
    return set;
  }
  // Only conditions and medications carry a status. One stays under "Active only" if any of its records is active, or none states a status.
  const ACTIVE = new Set(['active', 'recurrence', 'relapse', 'unknown']);
  const isActive = n => !n.statuses || !n.statuses.length || n.statuses.some(s => ACTIVE.has(s.toLowerCase()));
  // The graph without the hidden node types and link types (and, if asked, inactive conditions and medications); a link goes when either end goes.
  function filtered(graph, { hiddenKinds = new Set(), hiddenBases = new Set(), activeOnly = false } = {}) {
    const nodes = graph.nodes.filter(n => !hiddenKinds.has(n.kind) && (!activeOnly || isActive(n))), ids = new Set(nodes.map(n => n.id));
    return { nodes, edges: graph.edges.filter(e => !hiddenBases.has(e.basis) && ids.has(e.a) && ids.has(e.b)) };
  }
  // The file behind "Download JSON": what is on screen, with the filters that produced it.
  function exportData(graph, shownNow, { focus = null, hiddenKinds = new Set(), hiddenBases = new Set(), activeOnly = false } = {}) {
    return { format: 'viberounds-patient-graph', version: 1, patient: graph.patient, filters: { focus, hiddenNodeTypes: [...hiddenKinds].sort(), hiddenLinkTypes: [...hiddenBases].sort(), ...(activeOnly ? { activeOnly: true } : {}) },
      nodes: shownNow.nodes, edges: shownNow.edges, undated: graph.undated || {}, truncated: graph.truncated || {}, notes: [...(graph.notes || []), 'Timing links show timing only, not cause. Some known relations are demo links, not a clinical reference.'] };
  }
  // Where to centre a label of this width so that a node near an edge keeps a readable name. A node that is off screen keeps its label with it.
  const labelX = (x, textWidth, width) => (x < 0 || x > width ? x : Math.max(textWidth / 2 + 4, Math.min(x, width - textWidth / 2 - 4)));
  // What is drawn: everything, or the focus node with its neighbours and the links among them.
  function visible(graph, focus) {
    if (!focus || !graph.nodes.some(n => n.id === focus)) return { nodes: graph.nodes, edges: graph.edges };
    const keep = neighbours(graph, focus);
    return { nodes: graph.nodes.filter(n => keep.has(n.id)), edges: graph.edges.filter(e => keep.has(e.a) && keep.has(e.b)) };
  }

  // view = { k, tx, ty }: screen = world * k + t
  function fitView(nodes, pos, width, height) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const n of nodes) { const p = pos[n.id]; if (!p) continue; const r = radius(n); x0 = Math.min(x0, p.x - r); x1 = Math.max(x1, p.x + r); y0 = Math.min(y0, p.y - r); y1 = Math.max(y1, p.y + r); }
    if (!Number.isFinite(x0)) return { k: 1, tx: 0, ty: 0 };
    const k = Math.max(MIN_K, Math.min(2, width / (x1 - x0 + 120), height / (y1 - y0 + 80)));
    return { k, tx: width / 2 - k * (x0 + x1) / 2, ty: height / 2 - k * (y0 + y1) / 2 };
  }
  function zoomAt(view, px, py, factor) {
    const k = Math.min(MAX_K, Math.max(MIN_K, view.k * factor)), r = k / view.k;
    return { k, tx: px - (px - view.tx) * r, ty: py - (py - view.ty) * r };
  }
  const screenR = (n, k) => radius(n) * Math.min(Math.max(k, 0.5), 2);
  // The id of the node under a screen point (the one drawn last wins), or null.
  function hitTest(nodes, pos, view, px, py, slack = 4) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const p = pos[nodes[i].id]; if (!p) continue;
      if (Math.hypot(p.x * view.k + view.tx - px, p.y * view.k + view.ty - py) <= screenR(nodes[i], view.k) + slack) return nodes[i].id;
    }
    return null;
  }

  const dates = n => (n.first ? (n.last && n.last !== n.first ? `${n.first} to ${n.last}` : n.first) : 'no date');
  function describe(n) {
    if (n.kind === 'patient') return [n.label, [n.gender, n.ageYears === null || n.ageYears === undefined ? null : n.ageYears + ' years'].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    const parts = [n.label, KIND_NAME[n.kind], `${n.count} record${n.count === 1 ? '' : 's'}`, dates(n)];
    if (n.latest) parts.push(`latest ${n.latest.value}${n.latest.unit ? ' ' + n.latest.unit : ''}${n.latest.flag && n.latest.flag !== 'normal' ? ' (' + n.latest.flag + ')' : ''}`);
    return parts.join(' · ');
  }
  function describeLinks(graph, id) {
    const name = new Map(graph.nodes.map(n => [n.id, n.label]));
    return graph.edges.filter(e => e.basis !== 'record' && (e.a === id || e.b === id)).map(e => {
      const why = e.basis === 'terminology' ? (e.source === 'demo' ? 'demo link, not a clinical reference' : 'terminology') + (e.note ? ': ' + e.note : '') : `${e.n} day${e.n === 1 ? '' : 's'}; timing only`;
      return `${name.get(e.a)} - ${TYPE_NAME[e.type] || e.type} - ${name.get(e.b)} (${why})`;
    });
  }

  function create(host, graph) {
    const doc = host.ownerDocument, win = doc.defaultView;
    const make = (tag, cls, text, parent) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; if (parent) parent.appendChild(e); return e; };
    const box = make('div', 'pgraph', '', host), bar = make('div', 'pgraph-bar', '', box);
    const button = (text, fn) => { const b = make('button', '', text, bar); b.type = 'button'; b.addEventListener('click', fn); return b; };
    const stage = make('div', 'pgraph-stage', '', box); stage.style.cssText = 'position:relative';
    const canvas = make('canvas', 'pgraph-canvas', '', stage); canvas.style.cssText = 'display:block;width:100%;height:min(480px,65vh);background:#fafafa;border-radius:8px;touch-action:none;cursor:grab';
    canvas.setAttribute('role', 'application'); canvas.tabIndex = 0;
    const tip = make('div', 'pgraph-tip', '', stage); tip.style.cssText = 'position:absolute;display:none;pointer-events:none;max-width:260px;padding:4px 8px;border-radius:6px;background:#212121;color:#fff;font-size:12px';
    const info = make('div', 'pgraph-info', '', box); info.setAttribute('aria-live', 'polite');
    const S = { graph: null, pos: {}, pinned: new Set(), view: { k: 1, tx: 0, ty: 0 }, focus: null, selected: null, hover: null, drag: null, hiddenKinds: new Set(), hiddenBases: new Set(), activeOnly: false, pointers: new Map(), pinch: null };
    const size = () => ({ w: canvas.clientWidth || 800, h: canvas.clientHeight || 480 });
    const shown = () => visible(filtered(S.graph, S), S.focus);
    const byId = id => S.graph.nodes.find(n => n.id === id);

    button('Fit', () => fit()); button('Zoom in', () => zoomBy(1.25)); button('Zoom out', () => zoomBy(0.8));
    const bFocus = button('Focus on this', () => focus(S.selected)), bClear = button('Clear focus', () => focus(null));
    button('Reset layout', () => reset());
    button('Download PNG', () => downloadPng()); button('Download JSON', () => downloadJson());
    const checks = [];
    const group = title => { const g = make('div', 'pgraph-filter', '', bar); g.setAttribute('role', 'group'); g.setAttribute('aria-label', title); g.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px 12px;width:100%;align-items:center;font-size:12px'; make('span', 'muted', title + ':', g); return g; };
    const tick = (parent, text, set, value, colour) => {
      const l = make('label', 'pgraph-key', '', parent); l.style.cssText = 'display:inline-flex;flex-direction:row;align-items:center;gap:4px';
      const c = make('input', '', '', l); c.type = 'checkbox'; c.checked = true;
      c.addEventListener('change', () => { if (c.checked) set.delete(value); else set.add(value); filtersChanged(); });
      if (colour) { const dot = make('span', '', '', l); dot.style.cssText = `width:10px;height:10px;border-radius:50%;background:${colour[0]};border:1.5px solid ${colour[1]}`; }
      make('span', '', text, l); checks.push(c);
    };
    const status = group('Conditions and drugs'), pick = make('select', 'pgraph-status', '', status);
    pick.setAttribute('aria-label', 'Show all or only active conditions and drugs');
    for (const [value, text] of [['all', 'All'], ['active', 'Active only']]) make('option', '', text, pick).value = value;
    pick.value = 'all';
    pick.addEventListener('change', () => { S.activeOnly = pick.value === 'active'; filtersChanged(); });
    const kinds = group('Node types'); for (const kind of Object.keys(KIND_COL)) tick(kinds, KIND_NAME[kind], S.hiddenKinds, kind, KIND_COL[kind]);
    const bases = group('Link types'); for (const basis of Object.keys(BASIS_NAME)) tick(bases, BASIS_NAME[basis], S.hiddenBases, basis);
    make('span', 'muted', 'Grey: in the record. Purple: known relation. Dashed: same time (not cause). Keys: arrows, + -, 0, n p, Enter, Esc.', bar).style.cssText = 'display:block;width:100%;font-size:12px';

    function paint() {
      const ctx = canvas.getContext && canvas.getContext('2d'); if (!ctx || !S.graph) return;
      const { w, h } = size(), dpr = (win && win.devicePixelRatio) || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1; ctx.setLineDash([]); ctx.fillStyle = '#fafafa'; ctx.fillRect(0, 0, w, h);
      const v = S.view, vis = shown(), center = S.hover || S.selected, active = center ? neighbours(vis, center) : null;
      const X = p => p.x * v.k + v.tx, Y = p => p.y * v.k + v.ty;
      for (const basis of ['record', 'co_timing', 'terminology']) for (const e of vis.edges) {
        if (e.basis !== basis) continue;
        const a = S.pos[e.a], b = S.pos[e.b]; if (!a || !b) continue;
        const st = LINE[basis], bright = !center || e.a === center || e.b === center;
        ctx.globalAlpha = bright ? st.alpha : 0.06; ctx.strokeStyle = st.col; ctx.lineWidth = st.width + (center && bright ? 0.8 : 0); ctx.setLineDash(st.dash);
        ctx.beginPath(); ctx.moveTo(X(a), Y(a)); ctx.lineTo(X(b), Y(b)); ctx.stroke();
      }
      ctx.setLineDash([]);
      const crowded = vis.nodes.length > 40, labels = [];
      for (const n of vis.nodes) {
        const p = S.pos[n.id]; if (!p) continue;
        const r = screenR(n, v.k), lit = !active || active.has(n.id), col = KIND_COL[n.kind] || KIND_COL.encounter;
        ctx.globalAlpha = lit ? 1 : 0.15; ctx.beginPath(); ctx.arc(X(p), Y(p), r, 0, TAU); ctx.fillStyle = col[0]; ctx.fill();
        ctx.lineWidth = n.id === S.selected ? 4 : n.abnormal ? 2.5 : 1.5; ctx.strokeStyle = n.id === S.selected ? '#000' : col[1]; ctx.stroke();
        if (lit && (!crowded || v.k >= 1.2 || active || n.kind === 'patient')) labels.push([n, X(p), Y(p) + r + 2]);
      }
      ctx.globalAlpha = 1; ctx.font = '11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.lineWidth = 3; ctx.strokeStyle = '#fafafa';
      for (const [n, x, y] of labels) {   // after all circles, so no node covers a name
        const t = n.label.length > 28 ? n.label.slice(0, 27) + '…' : n.label;
        const lx = ctx.measureText ? labelX(x, ctx.measureText(t).width, w) : x;
        ctx.strokeText(t, lx, y); ctx.fillStyle = '#222'; ctx.fillText(t, lx, y);
      }
    }
    function drawInfo() {
      while (info.firstChild) info.removeChild(info.firstChild);
      const g = S.graph, n = S.selected && byId(S.selected), vis = shown(), now = filtered(g, S);
      bFocus.disabled = !S.selected || S.selected === S.focus; bClear.disabled = !S.focus;
      const summary = `${vis.nodes.length} nodes, ${vis.edges.length} links` + (S.focus ? `, focused on ${byId(S.focus).label}` : '');
      canvas.setAttribute('aria-label', 'Knowledge graph of ' + g.nodes[0].label + ': ' + summary);
      make('div', 'muted', summary + '. Click a node for details; double-click to focus.', info);
      if (n) {
        make('div', '', describe(n), info);
        const links = describeLinks(now, n.id);
        for (const t of links.slice(0, 12)) make('div', 'muted', t, info);
        if (links.length > 12) make('div', 'muted', `and ${links.length - 12} more links`, info);
      }
      if (!vis.nodes.length) make('div', 'muted', 'Every node type is hidden: tick one above.', info);
      if (S.activeOnly) make('div', 'muted', 'Active only: inactive conditions and drugs are hidden. Those with no stated status are kept.', info);
      for (const t of g.notes || []) make('div', 'muted', t, info);
    }
    const refresh = () => { drawInfo(); paint(); };
    function fit() { const { w, h } = size(); S.view = fitView(shown().nodes, S.pos, w, h); paint(); }
    function zoomBy(f) { const { w, h } = size(); S.view = zoomAt(S.view, w / 2, h / 2, f); paint(); }
    function select(id) { S.selected = id && byId(id) ? id : null; refresh(); }
    function focus(id) { S.focus = id && byId(id) ? id : null; if (S.focus) S.selected = S.focus; drawInfo(); fit(); }
    // Hiding a type drops a selection or focus that can no longer be seen. Node positions are kept.
    function filtersChanged() {
      const ids = new Set(filtered(S.graph, S).nodes.map(n => n.id));
      if (S.focus && !ids.has(S.focus)) S.focus = null;
      if (S.selected && !ids.has(S.selected)) S.selected = null;
      S.hover = null; drawInfo(); fit();
    }
    // Keyboard: step through the visible nodes and bring the chosen one into view.
    function step(by) {
      const nodes = shown().nodes; if (!nodes.length) return;
      const i = nodes.findIndex(n => n.id === S.selected), n = nodes[i < 0 ? (by > 0 ? 0 : nodes.length - 1) : (i + by + nodes.length) % nodes.length];
      const p = S.pos[n.id], { w, h } = size(), x = p.x * S.view.k + S.view.tx, y = p.y * S.view.k + S.view.ty;
      if (x < 30 || x > w - 30 || y < 30 || y > h - 30) S.view = { k: S.view.k, tx: w / 2 - p.x * S.view.k, ty: h / 2 - p.y * S.view.k };
      S.hover = null; select(n.id);
    }
    const fileName = ext => `patient-graph-${String(S.graph.patient.id).replace(/[^A-Za-z0-9.-]/g, '_')}.${ext}`;
    function save(blob, name) {
      const url = win.URL.createObjectURL(blob), a = doc.createElement('a'); a.href = url; a.download = name; a.click(); win.URL.revokeObjectURL(url);
    }
    function downloadJson() { save(new win.Blob([JSON.stringify(exportData(S.graph, shown(), S), null, 2)], { type: 'application/json' }), fileName('json')); }
    function downloadPng() {
      const ctx = canvas.getContext && canvas.getContext('2d'); if (!ctx || !canvas.toBlob) return;
      S.hover = null; tip.style.display = 'none'; paint();
      const { h } = size(), name = fileName('png');
      ctx.textAlign = 'left'; ctx.textBaseline = 'bottom'; ctx.font = '11px sans-serif'; ctx.fillStyle = '#555';
      ctx.fillText(`${S.graph.nodes[0].label}. Purple: known relation. Dashed: same time (not cause). Prototype, not for clinical use.`, 8, h - 6);
      canvas.toBlob(blob => { if (blob) save(blob, name); });   // the bitmap is copied at the call, so the caption can be painted over right after
      paint();
    }
    function reset() { S.pinned.clear(); S.hiddenKinds.clear(); S.hiddenBases.clear(); S.activeOnly = false; pick.value = 'all'; for (const c of checks) c.checked = true; S.focus = null; S.selected = null; S.hover = null; S.pos = layout(S.graph); drawInfo(); fit(); }
    function setGraph(next) { S.graph = next; S.drag = null; S.pinch = null; S.pointers.clear(); tip.style.display = 'none'; reset(); }

    const at = ev => { const r = canvas.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
    const under = (p, type) => hitTest(shown().nodes, S.pos, S.view, p.x, p.y, type === 'touch' ? 14 : 4);
    const twoFingers = () => { const [a, b] = [...S.pointers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 }; };
    canvas.addEventListener('pointerdown', ev => {
      if (ev.button) return;
      const p = at(ev); S.pointers.set(ev.pointerId, p);
      if (canvas.setPointerCapture) canvas.setPointerCapture(ev.pointerId);
      tip.style.display = 'none';
      if (S.pointers.size === 2) { S.drag = null; S.pinch = twoFingers(); return; }
      if (S.pointers.size === 1) S.drag = { id: under(p, ev.pointerType), x: p.x, y: p.y, moved: false };
    });
    canvas.addEventListener('pointermove', ev => {
      const p = at(ev), d = S.drag;
      if (S.pointers.has(ev.pointerId)) S.pointers.set(ev.pointerId, p);
      if (S.pinch) {
        if (S.pointers.size < 2) return;
        const now = twoFingers(), v = zoomAt(S.view, S.pinch.x, S.pinch.y, now.d / S.pinch.d);
        S.view = { k: v.k, tx: v.tx + now.x - S.pinch.x, ty: v.ty + now.y - S.pinch.y }; S.pinch = now; paint(); return;
      }
      if (d) {
        const dx = p.x - d.x, dy = p.y - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 4) return;
        d.moved = true; d.x = p.x; d.y = p.y; canvas.style.cursor = 'grabbing';
        if (d.id) { const w = S.pos[d.id]; S.pos[d.id] = { x: w.x + dx / S.view.k, y: w.y + dy / S.view.k }; S.pinned.add(d.id); }
        else S.view = { k: S.view.k, tx: S.view.tx + dx, ty: S.view.ty + dy };
        paint(); return;
      }
      const id = under(p);
      canvas.style.cursor = id ? 'pointer' : 'grab';
      if (id) { tip.textContent = describe(byId(id)); tip.style.display = 'block'; tip.style.left = Math.max(0, Math.min(p.x + 12, size().w - 270)) + 'px'; tip.style.top = (p.y + 12) + 'px'; } else tip.style.display = 'none';
      if (id !== S.hover) { S.hover = id; paint(); }
    });
    const lift = ev => { S.pointers.delete(ev.pointerId); if (S.pointers.size < 2) S.pinch = null; };
    canvas.addEventListener('pointerup', ev => { lift(ev); const d = S.drag; S.drag = null; canvas.style.cursor = 'grab'; if (d && !d.moved) select(d.id); });
    canvas.addEventListener('pointercancel', ev => { lift(ev); S.drag = null; });
    canvas.addEventListener('keydown', ev => {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const pan = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[ev.key];
      if (pan) { S.view = { k: S.view.k, tx: S.view.tx + pan[0], ty: S.view.ty + pan[1] }; paint(); }
      else if (ev.key === '+' || ev.key === '=') zoomBy(1.25);
      else if (ev.key === '-') zoomBy(0.8);
      else if (ev.key === '0') fit();
      else if (ev.key === 'n') step(1);
      else if (ev.key === 'p') step(-1);
      else if (ev.key === 'Enter' && S.selected) focus(S.selected);
      else if (ev.key === 'Escape' && (S.focus || S.selected)) { if (S.focus) focus(null); else select(null); }
      else return;   // anything else, and Escape with nothing to clear (it closes the drawer), carries on
      ev.preventDefault(); ev.stopPropagation();
    });
    canvas.addEventListener('pointerleave', () => { tip.style.display = 'none'; if (!S.drag && S.hover) { S.hover = null; paint(); } });
    canvas.addEventListener('dblclick', ev => { const id = under(at(ev)); focus(id); });
    canvas.addEventListener('wheel', ev => { ev.preventDefault(); const p = at(ev); S.view = zoomAt(S.view, p.x, p.y, Math.exp(-ev.deltaY * 0.0015)); tip.style.display = 'none'; paint(); }, { passive: false });
    const observer = win && win.ResizeObserver ? new win.ResizeObserver(() => { if (S.graph) fit(); }) : null;
    if (observer) observer.observe(canvas);

    setGraph(graph);
    return { setGraph, select, focus, reset, fit, downloadPng, downloadJson, canvas, state: S, destroy() { if (observer) observer.disconnect(); if (box.parentNode) box.parentNode.removeChild(box); } };
  }

  const api = { create, layout, iterationsFor, neighbours, filtered, isActive, exportData, labelX, visible, radius, fitView, zoomAt, hitTest, describe, describeLinks, KIND_COL };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.PatientGraphView = api;
})(typeof window === 'object' ? window : globalThis);
