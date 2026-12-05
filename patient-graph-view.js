'use strict';
// Canvas view of one patient's knowledge graph (TASKS.md B2), ported from the cohort app's `KGC` drawing engine. Draws the data of patient-graph.js.
// Drag a node (it stays where dropped), drag the background to pan, wheel to zoom, hover to fade everything unconnected, click to select,
// double-click (or "Focus on this") to show only a node and its neighbours.
//   PatientGraphView (page) / require('./patient-graph-view') (tests):
//     create(host, graph) -> { setGraph(graph), select(id), focus(id|null), reset(), fit(), destroy(), canvas, state }
//   Pure helpers, tested without a DOM: layout, neighbours, visible, radius, fitView, zoomAt, hitTest.
// Text only (textContent and canvas text). Nothing is stored and nothing is sent anywhere.
(function (root) {
  const KIND_COL = { patient: ['#fff59d', '#f57f17'], condition: ['#ffcdd2', '#c62828'], medication: ['#bbdefb', '#1565c0'], lab: ['#c8e6c9', '#2e7d32'], procedure: ['#e1bee7', '#6a1b9a'], encounter: ['#ffe0b2', '#e65100'] };
  const KIND_NAME = { patient: 'patient', condition: 'condition', medication: 'drug', lab: 'lab / vital', procedure: 'procedure', encounter: 'encounter' };
  const TYPE_NAME = { has: 'in the record', treated_by: 'treated by', monitored_by: 'monitored by', interacts_with: 'interacts with', screened_by: 'screened by', leads_to: 'can lead to', during: 'during encounter', same_day: 'same day' };
  const LINE = { record: { col: '#bdbdbd', dash: [], width: 1, alpha: 0.5 }, terminology: { col: '#5e35b1', dash: [], width: 2.5, alpha: 0.85 }, co_timing: { col: '#607d8b', dash: [5, 4], width: 1.2, alpha: 0.6 } };
  const W = 1000, H = 700, TAU = Math.PI * 2, MIN_K = 0.1, MAX_K = 8;

  const radius = n => (n.kind === 'patient' ? 20 : Math.min(18, 7 + 3 * Math.sqrt(Math.max(0, n.count - 1))));

  // Deterministic force layout. The patient starts (and stays pulled to) the middle; "has" links are weak so the other links shape the picture.
  function layout(graph, { iterations = 260, positions = {}, pinned = new Set() } = {}) {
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
  function hitTest(nodes, pos, view, px, py) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const p = pos[nodes[i].id]; if (!p) continue;
      if (Math.hypot(p.x * view.k + view.tx - px, p.y * view.k + view.ty - py) <= screenR(nodes[i], view.k) + 4) return nodes[i].id;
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
    const canvas = make('canvas', 'pgraph-canvas', '', stage); canvas.style.cssText = 'display:block;width:100%;height:480px;background:#fafafa;border-radius:8px;touch-action:none;cursor:grab';
    canvas.setAttribute('role', 'img');
    const tip = make('div', 'pgraph-tip', '', stage); tip.style.cssText = 'position:absolute;display:none;pointer-events:none;max-width:260px;padding:4px 8px;border-radius:6px;background:#212121;color:#fff;font-size:12px';
    const info = make('div', 'pgraph-info', '', box); info.setAttribute('aria-live', 'polite');
    const S = { graph: null, pos: {}, pinned: new Set(), view: { k: 1, tx: 0, ty: 0 }, focus: null, selected: null, hover: null, drag: null };
    const size = () => ({ w: canvas.clientWidth || 800, h: canvas.clientHeight || 480 });
    const shown = () => visible(S.graph, S.focus);
    const byId = id => S.graph.nodes.find(n => n.id === id);

    button('Fit', () => fit()); button('Zoom in', () => zoomBy(1.25)); button('Zoom out', () => zoomBy(0.8));
    const bFocus = button('Focus on this', () => focus(S.selected)), bClear = button('Clear focus', () => focus(null));
    button('Reset layout', () => reset());
    for (const kind of Object.keys(KIND_COL)) {
      const l = make('span', 'pgraph-key', '', bar); l.style.cssText = 'display:inline-flex;align-items:center;gap:4px;margin-left:8px;font-size:12px';
      const dot = make('span', '', '', l); dot.style.cssText = `width:10px;height:10px;border-radius:50%;background:${KIND_COL[kind][0]};border:1.5px solid ${KIND_COL[kind][1]}`;
      make('span', '', KIND_NAME[kind], l);
    }
    make('span', 'muted', 'Grey: in the record. Purple: known relation. Dashed: same time (not cause).', bar).style.cssText = 'display:block;width:100%;font-size:12px';

    function paint() {
      const ctx = canvas.getContext && canvas.getContext('2d'); if (!ctx || !S.graph) return;
      const { w, h } = size(), dpr = (win && win.devicePixelRatio) || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.globalAlpha = 1; ctx.setLineDash([]); ctx.fillStyle = '#fafafa'; ctx.fillRect(0, 0, w, h);
      const v = S.view, vis = shown(), center = S.hover || S.selected, active = center ? neighbours(S.graph, center) : null;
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
        ctx.strokeText(t, x, y); ctx.fillStyle = '#222'; ctx.fillText(t, x, y);
      }
    }
    function drawInfo() {
      while (info.firstChild) info.removeChild(info.firstChild);
      const g = S.graph, n = S.selected && byId(S.selected), vis = shown();
      bFocus.disabled = !S.selected || S.selected === S.focus; bClear.disabled = !S.focus;
      const summary = `${vis.nodes.length} nodes, ${vis.edges.length} links` + (S.focus ? `, focused on ${byId(S.focus).label}` : '');
      canvas.setAttribute('aria-label', 'Knowledge graph of ' + g.nodes[0].label + ': ' + summary);
      make('div', 'muted', summary + '. Click a node for details; double-click to focus.', info);
      if (n) {
        make('div', '', describe(n), info);
        const links = describeLinks(g, n.id);
        for (const t of links.slice(0, 12)) make('div', 'muted', t, info);
        if (links.length > 12) make('div', 'muted', `and ${links.length - 12} more links`, info);
      }
      for (const t of g.notes || []) make('div', 'muted', t, info);
    }
    const refresh = () => { drawInfo(); paint(); };
    function fit() { const { w, h } = size(); S.view = fitView(shown().nodes, S.pos, w, h); paint(); }
    function zoomBy(f) { const { w, h } = size(); S.view = zoomAt(S.view, w / 2, h / 2, f); paint(); }
    function select(id) { S.selected = id && byId(id) ? id : null; refresh(); }
    function focus(id) { S.focus = id && byId(id) ? id : null; if (S.focus) S.selected = S.focus; drawInfo(); fit(); }
    function reset() { S.pinned.clear(); S.focus = null; S.selected = null; S.hover = null; S.pos = layout(S.graph); drawInfo(); fit(); }
    function setGraph(next) { S.graph = next; S.drag = null; tip.style.display = 'none'; reset(); }

    const at = ev => { const r = canvas.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
    const under = p => hitTest(shown().nodes, S.pos, S.view, p.x, p.y);
    canvas.addEventListener('pointerdown', ev => {
      if (ev.button) return;
      const p = at(ev); S.drag = { id: under(p), x: p.x, y: p.y, moved: false };
      if (canvas.setPointerCapture) canvas.setPointerCapture(ev.pointerId);
      tip.style.display = 'none';
    });
    canvas.addEventListener('pointermove', ev => {
      const p = at(ev), d = S.drag;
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
    canvas.addEventListener('pointerup', () => { const d = S.drag; S.drag = null; canvas.style.cursor = 'grab'; if (d && !d.moved) select(d.id); });
    canvas.addEventListener('pointercancel', () => { S.drag = null; });
    canvas.addEventListener('pointerleave', () => { tip.style.display = 'none'; if (!S.drag && S.hover) { S.hover = null; paint(); } });
    canvas.addEventListener('dblclick', ev => { const id = under(at(ev)); focus(id); });
    canvas.addEventListener('wheel', ev => { ev.preventDefault(); const p = at(ev); S.view = zoomAt(S.view, p.x, p.y, Math.exp(-ev.deltaY * 0.0015)); tip.style.display = 'none'; paint(); }, { passive: false });
    const observer = win && win.ResizeObserver ? new win.ResizeObserver(() => { if (S.graph) fit(); }) : null;
    if (observer) observer.observe(canvas);

    setGraph(graph);
    return { setGraph, select, focus, reset, fit, canvas, state: S, destroy() { if (observer) observer.disconnect(); if (box.parentNode) box.parentNode.removeChild(box); } };
  }

  const api = { create, layout, neighbours, visible, radius, fitView, zoomAt, hitTest, describe, describeLinks, KIND_COL };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.PatientGraphView = api;
})(typeof window === 'object' ? window : globalThis);
