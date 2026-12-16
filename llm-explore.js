'use strict';
// AI case explorer, part 1 (tracker row F6a1, plan 7.2): explorer sessions held in memory. Pure: no network, no database, no model; sessions hold no case data.
//   createExploreStore({ ttlMs = 3600000, max = 100, now, randomId })  -> { start, get, begin, abort, finish, review, stop }
//   owner = { userId, sessionHash }: a session belongs to one user in one LLM session; anyone else gets EXPLORE_NOT_FOUND.
//   start({ userId, sessionHash, mode, maxRounds })     maxRounds 1 to 20, mode v1 | v2 | v4
//   begin(id, owner)                 claims the next round before anything is sent; only one round at a time
//   abort(id, owner, round)          the claimed round was refused before sending: it is not counted
//   finish(id, owner, round, { ok, findings, unverified, step })   step 'none' | 'analytic' | 'sql'. A failed send still uses the round.
//   review(id, owner, decision)      'approved' | 'rejected': ends the pause that an AI-written SQL step causes
//   stop(id, owner)                  final
// States: ready -> (sql step) awaiting-review -> ready; done when the last round is used and nothing awaits review; stopped by the person.
// Every call returns a copy { id, mode, maxRounds, rounds, state, busy, log }. The log holds times, round numbers, fixed words and counts only.
// Errors are ExploreError with status and code. Nothing is written to disk; a restart ends every session.
// Part 2 (row F6a2): one round's prompt and reply.
//   buildRoundInstructions({ catalog, mode, round, maxRounds, tried })   tried = { analytics: [ids], queries: [sql] }. Only catalog ids of tried
//        analytics are named; tried SQL is never sent, it only filters the reply.
//   parseRound(text, payload, { catalog, mode, tried }) -> { findings, counts, notes, step, next }   findings are checked by llm-evidence.js.
//        At most ONE next step: { kind: 'analytic', id, title, reason } (in the catalog, offers the mode, not tried) or
//        { kind: 'sql', title, sql, reason } (passes checkQuery, not tried). Anything else gives step 'none' and a note. Nothing is run here.
// Self-test:  node llm-explore.js --selftest

const crypto = require('crypto');
const { EVIDENCE_FORMAT, verifyFindings } = require('./llm-evidence');
const { checkQuery, COLUMNS, QUERY_ALIASES } = require('./query-guard');
const MAX_ROUNDS = 20, MODES = ['v1', 'v2', 'v4'], STEPS = ['none', 'analytic', 'sql'];

class ExploreError extends Error { constructor(m, code, status) { super(m); this.name = 'ExploreError'; this.code = code; this.status = status; } }
const bad = m => new ExploreError(m, 'BAD_REQUEST', 400);
const conflict = (m, code) => new ExploreError(m, code, 409);
const count = n => Number.isInteger(n) && n >= 0;

function createExploreStore({ ttlMs = 3600000, max = 100, now = Date.now, randomId = () => crypto.randomBytes(16).toString('hex') } = {}) {
  const map = new Map();   // insertion order = oldest first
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
      if (typeof sessionHash !== 'string' || !/^[0-9a-f]{64}$/.test(sessionHash)) throw bad('sessionHash must be 64 hex characters.');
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
      if (s.state === 'stopped') return view(s);   // stopped while the round was out: logged, stays stopped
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
    EVIDENCE_FORMAT,
    'Add to the same JSON object a key "next": null, or ONE next step: {"kind": "analytic", "id": string, "reason": string} or {"kind": "sql", "title": string, "sql": string, "reason": string}.',
    round >= maxRounds ? 'This is the last round: "next" should be null unless one step is clearly still worth doing.' : '',
    'Analytic ids (copy exactly): ' + (open.map(a => `${a.id} = ${a.title}`).join('; ') || 'none left'),
    done.length ? 'Already tried, do not repeat: ' + done.join(', ') + '.' : '',
    'SQL is one read-only PostgreSQL SELECT over these views, already limited to the case(s); a person reviews it before it runs. No "*", comments, semicolon, double quotes or "$"; never output patient_id.',
    ...QUERY_ALIASES.map(a => `${a}(${COLUMNS[a].join(', ')})`),
    `Mode ${mode.toUpperCase()}: ${MODE_LIMITS[mode]}`
  ].filter(Boolean).join('\n');
}

function parseRound(text, payload, { catalog, mode, tried = {}, refs }) {
  const checked = verifyFindings(text, payload, refs);   // throws LLM_BAD_REPLY when the reply cannot be read
  const raw = JSON.parse(text.replace(/```(?:json)?/g, '').match(/\{[\s\S]*\}/)[0]).next;
  const out = { findings: checked.findings, counts: checked.counts, notes: [...checked.notes], step: 'none', next: null };
  if (raw === undefined || raw === null) return out;
  const reason = clean(raw.reason, 300);
  if (raw.kind === 'analytic') {
    const a = catalog.find(x => x.id === raw.id);
    if (a && a.modes.includes(mode) && !(tried.analytics || []).includes(a.id)) out.next = { kind: 'analytic', id: a.id, title: a.title, reason };
  } else if (raw.kind === 'sql') {
    const c = checkQuery(raw.sql, mode);
    if (c.ok && !(tried.queries || []).some(q => sqlKey(q) === sqlKey(c.sql))) out.next = { kind: 'sql', title: clean(raw.title, 80) || 'Proposed query', sql: c.sql, reason };
  }
  if (out.next) out.step = out.next.kind;
  else out.notes.push('The proposed next step was left out: not available, already tried, or a query that failed the safety check.');
  return out;
}

module.exports = { createExploreStore, ExploreError, MAX_ROUNDS, buildRoundInstructions, parseRound };

module.exports.selftest = () => {
  const assert = require('assert'), st = createExploreStore(), o = { userId: 1, sessionHash: 'a'.repeat(64) };
  const { id } = st.start({ ...o, mode: 'v2', maxRounds: 2 });
  assert.strictEqual(st.begin(id, o).round, 1); assert.throws(() => st.begin(id, o), e => e.code === 'EXPLORE_BUSY');
  assert.strictEqual(st.finish(id, o, 1, { ok: true, step: 'sql' }).state, 'awaiting-review'); assert.throws(() => st.begin(id, o), e => e.code === 'EXPLORE_REVIEW');
  st.review(id, o, 'rejected'); st.begin(id, o); assert.strictEqual(st.finish(id, o, 2, { ok: false }).state, 'done');
  assert.throws(() => st.get(id, { ...o, userId: 2 }), e => e.status === 404);
  console.log('llm-explore selftest ok');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
