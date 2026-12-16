'use strict';
// Browser AI case explorer, part 1 (S34.23a / BL5a): the exploration session, start, stop, continue and check, all in the page. Nothing here talks to the app server.
// Same rules as llm-explore.js and the /api/llm/explore/{start,stop,continue,check} routes (both stay until S34.25). Review and the guarded run are here too (S34.23b1); the page switches over in S34.23b2.
//   LLMExplore (page) / require('./llm-explore-browser') (tests): { createExploreStore, ExploreError, MAX_ROUNDS, buildRoundInstructions, parseRound, create }
//   create({ payload, prepare, evidence, query, chat, audit, disclaimerVersion, getCatalog, owner? }) ->
//     { start({ mode, rounds }), stop(id), get(id), preview({ exploreId, result, mode }), continue({ exploreId, previewId, model? }), check({ exploreId, ticket, reply | failed }), round({ exploreId, previewId, model?, maxTokens?, onRelease? }) }
//   review({ exploreId, decision: 'approve'|'reject', cases?, sql? }) -> { session } | { result, rowCount, truncated, edited, session }: approve runs the proposed (or edited) SQL through `runQuery({ cases, mode, sql })`
//     (the page's POST /api/query/run, which checks it again); a refused or failed run keeps the review open. The Result goes to preview() for the next round.
//   preview builds the Result payload for the next round and keeps it (single use). continue claims the round, runs `audit(details)` first (a failed audit sends nothing) and returns the messages.
//   check reads the reply (or records that the call failed); a released round counts. round = continue + chat + check. The state is held in the page: a reload ends it.
(function (root) {
  const node = typeof module === 'object' && module.exports;
  const P = node ? require('./llm-payload-browser') : root.LLMPayload;
  const Prep = node ? require('./llm-prepare-browser') : root.LLMPrepare;
  const E0 = node ? require('./llm-evidence-browser') : root.LLMEvidence;
  const Q0 = node ? require('./llm-query-browser') : root.LLMQuery;
  const MAX_ROUNDS = 20, MODES = ['v1', 'v2', 'v4'], STEPS = ['none', 'analytic', 'sql'], MAX_REPLY = 60000;

  class ExploreError extends Error { constructor(m, code, status) { super(m); this.name = 'ExploreError'; this.code = code; this.status = status; } }
  const bad = m => new ExploreError(m, 'BAD_REQUEST', 400);
  const conflict = (m, code) => new ExploreError(m, code, 409);
  const count = n => Number.isInteger(n) && n >= 0;
  const HEX64 = /^[0-9a-f]{64}$/;
  const randomHex = n => { const c = root.crypto && root.crypto.getRandomValues ? root.crypto : require('crypto').webcrypto; return Array.from(c.getRandomValues(new Uint8Array(n)), x => x.toString(16).padStart(2, '0')).join(''); };

  function createExploreStore({ ttlMs = 3600000, max = 100, now = Date.now, randomId = () => randomHex(16) } = {}) {
    const map = new Map();
    const sweep = () => { const t = now(); for (const [id, s] of map) if (s.expiresAt <= t) map.delete(id); };
    const view = s => ({ id: s.id, mode: s.mode, maxRounds: s.maxRounds, rounds: s.rounds, state: s.state, busy: s.busy, log: s.log.map(x => ({ ...x })) });
    const note = (s, event, extra) => { s.log.push({ at: new Date(now()).toISOString(), round: s.rounds, event, ...extra }); };
    const settle = s => { s.state = s.rounds >= s.maxRounds ? 'done' : 'ready'; };
    function find(id, owner) {
      sweep();
      const s = typeof id === 'string' ? map.get(id) : undefined;
      if (!s || !owner || s.userId !== (owner.userId === undefined ? null : owner.userId) || s.sessionHash !== owner.sessionHash) throw new ExploreError('That exploration was not found: start a new one.', 'EXPLORE_NOT_FOUND', 404);
      return s;
    }
    function claimed(id, owner, round) {
      const s = find(id, owner);
      if (!s.busy || round !== s.rounds + 1) throw conflict('That round is not in progress.', 'EXPLORE_NO_ROUND');
      return s;
    }
    return {
      start({ userId = null, sessionHash, mode, maxRounds } = {}) {
        if (typeof sessionHash !== 'string' || !HEX64.test(sessionHash)) throw bad('sessionHash must be 64 hex characters.');
        if (userId !== null && !Number.isInteger(userId)) throw bad('userId must be a whole number or null.');
        if (!MODES.includes(mode)) throw bad('mode must be v1, v2 or v4.');
        if (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_ROUNDS) throw bad(`rounds must be a whole number from 1 to ${MAX_ROUNDS}.`);
        sweep();
        while (map.size >= max) map.delete(map.keys().next().value);
        const s = { id: randomId(), userId, sessionHash, mode, maxRounds, rounds: 0, state: 'ready', busy: false, log: [], expiresAt: now() + ttlMs };
        map.set(s.id, s); note(s, 'started');
        return view(s);
      },
      get: (id, owner) => view(find(id, owner)),
      begin(id, owner) {
        const s = find(id, owner);
        if (s.busy) throw conflict('A round is already in progress.', 'EXPLORE_BUSY');
        if (s.state === 'awaiting-review') throw conflict('Review the proposed query first.', 'EXPLORE_REVIEW');
        if (s.state !== 'ready') throw conflict('This exploration has ended.', 'EXPLORE_ENDED');
        s.busy = true;
        return { ...view(s), round: s.rounds + 1 };
      },
      abort(id, owner, round) { const s = claimed(id, owner, round); s.busy = false; return view(s); },
      finish(id, owner, round, { ok, findings = 0, unverified = 0, step = 'none' } = {}) {
        const s = claimed(id, owner, round);
        if (typeof ok !== 'boolean' || !count(findings) || !count(unverified) || unverified > findings || !STEPS.includes(step)) throw bad('The round outcome is not valid.');
        s.busy = false; s.rounds = round;
        note(s, ok ? 'round' : 'round failed', ok ? { findings, unverified, step } : {});
        if (s.state === 'stopped') return view(s);
        if (ok && step === 'sql') s.state = 'awaiting-review'; else settle(s);
        return view(s);
      },
      review(id, owner, decision) {
        const s = find(id, owner);
        if (decision !== 'approved' && decision !== 'rejected') throw bad('decision must be approved or rejected.');
        if (s.state !== 'awaiting-review') throw conflict('There is nothing to review.', 'EXPLORE_NO_REVIEW');
        note(s, 'query ' + decision); settle(s);
        return view(s);
      },
      stop(id, owner) {
        const s = find(id, owner);
        if (s.state !== 'stopped' && s.state !== 'done') { s.state = 'stopped'; note(s, 'stopped'); }
        return view(s);
      }
    };
  }

  const MODE_LIMITS = { v1: 'Match concepts by text only (display, note, substance, reaction): no code columns, dates, birth_date, status or abnormal_flag.', v2: 'Use source codes: no date columns and no status.', v4: 'Codes, dates and status may be used.' };
  const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n) : '');
  const sqlKey = q => String(q).trim().replace(/[\s;]+$/, '').replace(/\s+/g, ' ').toLowerCase();

  function buildRoundInstructions({ catalog, mode, round, maxRounds, tried = {} }) {
    if (!MODES.includes(mode)) throw bad('mode must be v1, v2 or v4.');
    const done = (tried.analytics || []).filter(id => catalog.some(a => a.id === id));
    const open = catalog.filter(a => a.modes.includes(mode) && !done.includes(a.id));
    return [
      `You explore de-identified case data with a clinical analyst, one round at a time. This is round ${round} of ${maxRounds}. The data given is the result tables of the last step. Do not diagnose or recommend treatment.`,
      E0.EVIDENCE_FORMAT,
      'Add to the same JSON object a key "next": null, or ONE next step: {"kind": "analytic", "id": string, "reason": string} or {"kind": "sql", "title": string, "sql": string, "reason": string}.',
      round >= maxRounds ? 'This is the last round: "next" should be null unless one step is clearly still worth doing.' : '',
      'Analytic ids (copy exactly): ' + (open.map(a => `${a.id} = ${a.title}`).join('; ') || 'none left'),
      done.length ? 'Already tried, do not repeat: ' + done.join(', ') + '.' : '',
      'SQL is one read-only PostgreSQL SELECT over these views, already limited to the case(s); a person reviews it before it runs. No "*", comments, semicolon, double quotes or "$"; never output patient_id.',
      ...Q0.QUERY_ALIASES.map(a => `${a}(${Q0.COLUMNS[a].join(', ')})`),
      `Mode ${mode.toUpperCase()}: ${MODE_LIMITS[mode]}`
    ].filter(Boolean).join('\n');
  }

  function parseRound(text, payload, { catalog, mode, tried = {}, refs }) {
    const checked = E0.verifyFindings(text, payload, refs);   // throws LLM_BAD_REPLY when the reply cannot be read
    const raw = JSON.parse(text.replace(/```(?:json)?/g, '').match(/\{[\s\S]*\}/)[0]).next;
    const out = { findings: checked.findings, counts: checked.counts, notes: [...checked.notes], step: 'none', next: null };
    if (raw === undefined || raw === null) return out;
    const reason = clean(raw.reason, 300);
    if (raw.kind === 'analytic') {
      const a = catalog.find(x => x.id === raw.id);
      if (a && a.modes.includes(mode) && !(tried.analytics || []).includes(a.id)) out.next = { kind: 'analytic', id: a.id, title: a.title, reason };
    } else if (raw.kind === 'sql') {
      const c = Q0.checkQuery(raw.sql, mode);
      if (c.ok && !(tried.queries || []).some(q => sqlKey(q) === sqlKey(c.sql))) out.next = { kind: 'sql', title: clean(raw.title, 80) || 'Proposed query', sql: c.sql, reason };
    }
    if (out.next) out.step = out.next.kind;
    else out.notes.push('The proposed next step was left out: not available, already tried, or a query that failed the safety check.');
    return out;
  }

  const reminder = (round, max) => `Round ${round} of ${max}: nothing has been sent. Sending this round sends the data shown in its preview to an external AI service, under the disclaimer you accepted. Preview and check every round.`;
  const plainCells = r => !Array.isArray(r.sections) || r.sections.every(s => !s || s.kind !== 'table' || !Array.isArray(s.rows) || s.rows.every(row => !Array.isArray(row) || row.every(c => c === null || ['string', 'number', 'boolean'].includes(typeof c))));

  function create({ payload, prepare, evidence, query, chat, audit, disclaimerVersion, getCatalog, runQuery, owner } = {}) {
    const Pl = payload || P, Pr = prepare || Prep, Ev = evidence || E0;
    const who = owner || { userId: null, sessionHash: randomHex(32) };
    const explores = createExploreStore(), previews = Pr.createPreviewStore(), tickets = Pr.createTicketStore();
    const roundPreviews = new Map(), memory = new Map();   // previewId -> { exploreId, round };  exploreId -> { analytics, queries, pending }
    const refuse = (m, c, s) => new Pl.LlmError(m, c, s || 400);
    const catalogNow = () => { const c = typeof getCatalog === 'function' ? getCatalog() : []; return Array.isArray(c) ? c : []; };
    const bound = (m, max = 200) => { while (m.size > max) m.delete(m.keys().next().value); };

    const start = ({ mode, rounds } = {}) => { const s = explores.start({ ...who, mode, maxRounds: rounds }); return { session: s, reminder: reminder(1, s.maxRounds) }; };
    const stop = id => ({ session: explores.stop(id, who) });
    const get = id => ({ session: explores.get(id, who) });

    async function preview({ exploreId, result, mode } = {}) {
      if (!MODES.includes(mode)) throw refuse('mode must be v1, v2 or v4.', 'BAD_REQUEST');
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw refuse('result is required: run something first.', 'BAD_REQUEST');
      if (!plainCells(result)) throw refuse('Every table cell in the result must be text, a number, true, false or empty.', 'BAD_REQUEST');
      const s = explores.get(exploreId, who);
      if (s.state !== 'ready' || s.busy) throw conflict('This exploration is not ready for a new round.', 'EXPLORE_NOT_READY');
      if (s.mode !== mode) throw refuse(`This exploration runs in ${s.mode.toUpperCase()}.`, 'BAD_REQUEST');
      const built = Pl.buildPayload({ feature: 'explorer', mode, result });
      if (!built.categories.length) throw refuse('The result has no tables, so there is nothing to send.', 'NOTHING_TO_SEND');
      const cases = result.scope && Array.isArray(result.scope.cases) ? result.scope.cases.length : 1;
      const previewId = previews.put({ ...who, cases, built });
      roundPreviews.set(previewId, { exploreId: s.id, round: s.rounds + 1 }); bound(roundPreviews);
      return { previewId, feature: built.feature, mode: built.mode, alias: built.alias, payload: built.payload, bytes: built.bytes, payloadHash: built.payloadHash, categories: built.categories, counts: built.counts, notes: built.notes, cases, round: s.rounds + 1, reminder: reminder(s.rounds + 1, s.maxRounds) };
    }

    async function cont({ exploreId, previewId, model } = {}) {
      if (typeof previewId !== 'string' || !/^[0-9a-f]{32}$/.test(previewId)) throw refuse('previewId is required: preview the round first.', 'BAD_REQUEST');
      const s = explores.get(exploreId, who), b = roundPreviews.get(previewId);
      if (!b || b.exploreId !== s.id || b.round !== s.rounds + 1) throw conflict('Preview this round of this exploration first.', 'PREVIEW_NOT_FOUND');
      const claim = explores.begin(s.id, who);
      try {
        const catalog = catalogNow(), tried = memory.get(s.id) || { analytics: [], queries: [] };
        const instructions = buildRoundInstructions({ catalog, mode: s.mode, round: claim.round, maxRounds: s.maxRounds, tried });
        roundPreviews.delete(previewId);
        const out = await Pr.release({ previews, tickets, audit, owner: who, disclaimerVersion, previewId, feature: 'explorer', instructions, model, extra: { exploreId: s.id, round: claim.round, mode: s.mode, catalog, tried } });
        return { round: claim.round, session: explores.get(s.id, who), ...out };
      } catch (err) {
        try { explores.abort(claim.id, who, claim.round); } catch (e) { /* the round was already closed */ }
        throw err;
      }
    }

    function check({ exploreId, ticket, reply, failed } = {}) {
      if (failed !== true && (typeof reply !== 'string' || !reply.trim())) throw refuse('The reply is empty, so it was not checked.', 'BAD_REQUEST');
      const t = tickets.get(ticket, who);
      if (!t || t.feature !== 'explorer' || t.extra.exploreId !== exploreId) throw conflict('There is no round waiting for this reply.', 'TICKET_NOT_FOUND');
      const { exploreId: id, round, mode, catalog, tried } = t.extra, sent = { sent: true, egress: t.egress };
      tickets.delete(ticket);
      if (failed === true) return { round, session: explores.finish(id, who, round, { ok: false }), ...sent };
      let r;
      try {
        if (reply.length > MAX_REPLY) throw refuse(`The reply is longer than ${MAX_REPLY} characters, so it was not checked.`, 'BAD_REPLY', 422);
        r = parseRound(reply, JSON.parse(t.json), { catalog, mode, tried, refs: t.refs });
      } catch (err) {
        const session = explores.finish(id, who, round, { ok: false });
        if (err && err.name === 'LlmError') { err.session = session; err.released = t.egress; }
        throw err;
      }
      const session = explores.finish(id, who, round, { ok: true, findings: r.counts.total, unverified: r.counts.unverified, step: r.step });
      memory.set(id, { analytics: r.step === 'analytic' ? [...tried.analytics, r.next.id] : tried.analytics, queries: r.step === 'sql' ? [...tried.queries, r.next.sql] : tried.queries, pending: session.state === 'awaiting-review' ? r.next : null }); bound(memory, 200);
      return { round, ...r, session, egress: t.egress, preview: t.preview };
    }

    // Review of the SQL a round proposed. approve runs it (as proposed or edited) through the guarded run; a refused or failed run leaves the review open. reject runs nothing.
    async function review({ exploreId, decision, cases, sql } = {}) {
      if (decision !== 'approve' && decision !== 'reject') throw refuse('decision must be approve or reject.', 'BAD_REQUEST');
      if (sql !== undefined && (typeof sql !== 'string' || sql.length > 20000)) throw refuse('sql must be text of at most 20000 characters.', 'BAD_REQUEST');
      const s = explores.get(exploreId, who), id = s.id, mem = memory.get(id) || { analytics: [], queries: [] };
      if (s.state !== 'awaiting-review' || !mem.pending || mem.pending.sql === undefined) throw conflict('There is nothing to review.', 'EXPLORE_NO_REVIEW');
      if (decision === 'reject') { memory.set(id, { ...mem, pending: null }); return { session: explores.review(id, who, 'rejected') }; }
      if (!Array.isArray(cases) || !cases.length || !cases.every(c => typeof c === 'string')) throw refuse('cases must be a list of case keys.', 'BAD_REQUEST');
      if (typeof runQuery !== 'function') throw refuse('The query run is not available.', 'EXPLORE_FAILED', 500);
      const text = sql === undefined ? mem.pending.sql : sql, edited = text !== mem.pending.sql;
      memory.set(id, { ...mem, pending: null });   // taken before the run: a second approve finds nothing to review
      let out;
      try { out = await runQuery({ cases, mode: s.mode, sql: text }); }
      catch (err) { memory.set(id, mem); throw err; }   // the review stays open
      const session = explores.review(id, who, 'approved');
      memory.set(id, { ...mem, pending: null, queries: edited ? [...mem.queries, text] : mem.queries });
      return { result: out.result, rowCount: out.rowCount, truncated: out.truncated, edited, session };
    }

    // continue + the model call + check. A failed call still uses the round (it was released).
    async function runRound({ exploreId, previewId, model, maxTokens, onRelease } = {}) {
      const out = await cont({ exploreId, previewId, model });
      if (typeof onRelease === 'function') onRelease(out.egress);
      let reply;
      try { reply = await chat(out.messages, { maxTokens: maxTokens || out.maxTokens }); }
      catch (err) { check({ exploreId, ticket: out.ticket, failed: true }); throw err; }
      return check({ exploreId, ticket: out.ticket, reply: reply && typeof reply.text === 'string' ? reply.text : '' });
    }

    const pending = id => { const m = memory.get(id); return m ? m.pending : null; };
    return { start, stop, get, preview, continue: cont, check, review, round: runRound, pending, _store: explores, _owner: who };
  }

  const api = { createExploreStore, ExploreError, MAX_ROUNDS, buildRoundInstructions, parseRound, create };
  if (node) module.exports = api; else root.LLMExplore = api;
})(typeof window === 'object' ? window : globalThis);
