/* ==========================================================================
   sync.js — push every logged session to a cloud sheet, and pull it back
   --------------------------------------------------------------------------
   Two jobs, one request. The sheet gets flat rows worth charting, and it gets
   a full state snapshot so a wiped phone restores exactly. Neither job is ever
   on the critical path of logging a set: sets land in localStorage first
   (store.js), finished sessions queue here, and the queue drains whenever the
   network happens to be around.

   The endpoint is a Google Apps Script web app — see server/appsscript/Code.gs
   and the setup notes beside it. Requests are deliberately "simple" (text/plain
   body, no custom headers) because Apps Script cannot answer a CORS preflight,
   so anything that triggers one fails before it leaves the browser.

   The Discord webhook URL lives in the script's properties, never here. The
   phone holds one secret: the shared token, typed in once in Settings.
   ========================================================================== */

import * as store from './store.js';
import { convertLoad, e1RM, fmtLoadBare, fmtRPE, loadStep } from './rpe.js';
import { templateOf, slotHistory, entryStalled, loadOptsFor, isSubmaximalSlot, gradeSets, singleSinceFor,
         canStall } from './program.js';
import { POST_MEET } from './templates.js';
import { strengthTrend } from './coach.js';
import { nameOf } from './exercises.js';
import { weighIns, bodyTrend, addDaysISO } from './body.js';
import { rewindFor, rewindYears, REWIND_MIN_SESSIONS } from './rewind.js';

/** Bumped when the payload shape changes in a way the script must know about. */
export const PROTOCOL = 1;

/**
 * The Code.gs version this build expects.
 *
 * The script lives in a Google Apps Script editor, so updating the app does not
 * update it — they drift, silently, and the symptom is a feature that does
 * nothing rather than an error. The connection test compares this against what
 * the script reports so a stale paste is diagnosable instead of mysterious.
 */
export const EXPECTED_SCRIPT_VERSION = 8;

const TIMEOUT_MS = 25000;
/** One coach round trip: the script waits on the model, which can think for a while. */
const ASK_TIMEOUT_MS = 150000;
/**
 * A push can be the whole log ("Re-sync everything"), plus Discord and the
 * public file. The script has six minutes; the app waiting 25 s and calling a
 * finished push a failure left the queue resending it forever.
 */
const PUSH_TIMEOUT_MS = 120000;
const MAX_BACKOFF_MS = 30 * 60 * 1000;

/* ---- config ----------------------------------------------------------- */

export function config() { return store.getState().sync; }

/**
 * An Apps Script web app URL and nothing else. Checked where a request is
 * sent, not only where the URL is typed: the token and the whole training log
 * go to whatever this says, so no other route into the state may widen it.
 */
export function isValidEndpoint(url) {
  return /^https:\/\/script\.google\.com\/(a\/macros\/[A-Za-z0-9.-]+|macros)\/s\/[A-Za-z0-9_-]+\/exec$/.test(String(url || '').trim());
}

export function isConfigured() {
  const c = config();
  return !!(c.enabled && isValidEndpoint(c.endpoint) && c.token);
}

export function pendingCount() { return config().queue.length; }

/** Persist a patch to the sync block without triggering a full app redraw. */
function patch(fields) {
  store.update((s) => { Object.assign(s.sync, fields); }, { silent: true });
  emit();
}

export function configure({ endpoint, token, enabled }) {
  const next = {};
  if (endpoint !== undefined) next.endpoint = endpoint.trim();
  if (token !== undefined) next.token = token.trim();
  if (enabled !== undefined) next.enabled = !!enabled;
  // A changed endpoint or token invalidates whatever the last failure was about.
  next.lastError = null;
  next.failures = 0;
  next.nextAttemptAt = null;
  patch(next);
}

/* ---- status subscribers (the Settings panel) --------------------------- */

const subs = new Set();
export function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }
function emit() {
  for (const fn of subs) {
    try { fn(config()); } catch (e) { console.error('[sync] subscriber threw', e); }
  }
}

/* ---- the queue -------------------------------------------------------- */

export function enqueue(sessionId) {
  if (!sessionId) return;
  store.update((s) => {
    if (!s.sync.queue.includes(sessionId)) s.sync.queue.push(sessionId);
  }, { silent: true });
  emit();
}

/** Queue the entire back catalogue — used the first time sync is switched on. */
export function enqueueAll() {
  store.update((s) => {
    const ids = s.sessions.filter((x) => x.status === 'done').map((x) => x.id);
    s.sync.queue = [...new Set([...s.sync.queue, ...ids])];
  }, { silent: true });
  emit();
  return pendingCount();
}

/**
 * A weigh-in is waiting to reach the weight channel.
 *
 * Weigh-ins are not sessions, so they never enter the queue. A flag is enough:
 * every push carries the last two days' weigh-ins (`weighInCards`) and the
 * script posts each date once, so all the flag has to do is make a push happen
 * when there is no session to send. It holds the time it was raised, so a
 * second weigh-in typed while the first push is in flight is not cleared by it.
 */
export function requestWeighInPush() {
  const at = new Date().toISOString();
  store.update((s) => { s.sync.pendingWeigh = at; }, { silent: true });
  emit();
  return flush({ reason: 'weigh-in' });
}

export function weighInPending() { return !!config().pendingWeigh; }

function dequeue(ids) {
  const done = new Set(ids);
  store.update((s) => { s.sync.queue = s.sync.queue.filter((id) => !done.has(id)); }, { silent: true });
}

/* ---- flush ------------------------------------------------------------ */

let inFlight = null;

/**
 * Drain the queue. Safe to call from anywhere, as often as you like: overlapping
 * calls share one request, and a backoff window is respected unless forced.
 *
 * Resolves {ok, skipped?, error?, pushed?} and never rejects — callers are
 * fire-and-forget event handlers.
 */
export function flush({ force = false, reason = '' } = {}) {
  if (inFlight) return inFlight;
  if (!isConfigured()) return Promise.resolve({ ok: false, skipped: 'not-configured' });
  if (!navigator.onLine) return Promise.resolve({ ok: false, skipped: 'offline' });

  const c = config();
  if (!force && c.nextAttemptAt && Date.now() < new Date(c.nextAttemptAt).getTime()) {
    return Promise.resolve({ ok: false, skipped: 'backoff' });
  }
  if (!force && !c.queue.length && !c.pendingWeigh) return Promise.resolve({ ok: true, skipped: 'nothing-queued' });

  inFlight = run(reason).finally(() => { inFlight = null; });
  return inFlight;
}

async function run(reason) {
  const st = store.getState();
  const ids = [...st.sync.queue];
  const weigh = st.sync.pendingWeigh || null;
  patch({ syncing: true });

  try {
    const res = await post(buildPayload(st, ids, reason), { timeoutMs: PUSH_TIMEOUT_MS });
    dequeue(ids);
    // Cleared only if no newer weigh-in was typed while this push was out.
    if (weigh && config().pendingWeigh === weigh) patch({ pendingWeigh: false });
    patch({
      syncing: false,
      lastSyncAt: new Date().toISOString(),
      lastError: null,
      failures: 0,
      nextAttemptAt: null,
      lastResult: {
        sessions: res.sessions ?? ids.length,
        sets: res.sets ?? null,
        discord: res.discord ?? 0,
        sheetUrl: res.sheetUrl || st.sync.lastResult?.sheetUrl || null,
      },
    });
    return { ok: true, pushed: ids.length };
  } catch (err) {
    const failures = (config().failures || 0) + 1;
    // Exponential, capped: a broken endpoint must not mean a request per minute
    // for the rest of the week, but a flaky gym connection should recover fast.
    const wait = Math.min(MAX_BACKOFF_MS, 30000 * 2 ** (failures - 1));
    patch({
      syncing: false,
      failures,
      lastError: String(err.message || err),
      nextAttemptAt: new Date(Date.now() + wait).toISOString(),
    });
    return { ok: false, error: String(err.message || err) };
  }
}

async function post(payload, { timeoutMs = TIMEOUT_MS } = {}) {
  const { endpoint } = config();
  if (!isValidEndpoint(endpoint)) throw new Error('The sync URL is not an Apps Script web app URL. Set it again in Settings.');
  const ctl = new AbortController();
  const bail = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      // text/plain keeps this a "simple request", so the browser sends it
      // without a preflight. Apps Script would 405 the OPTIONS.
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: ctl.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Timed out reaching the sheet.');
    throw new Error('Could not reach the sheet — check the web app URL.');
  } finally {
    clearTimeout(bail);
  }

  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch (e) {
    // A login page instead of JSON is the classic misdeploy: the web app was
    // published to "Only myself" rather than "Anyone".
    throw new Error(res.ok
      ? 'The endpoint answered with a page, not data. Redeploy it with access set to "Anyone".'
      : `Sheet returned HTTP ${res.status}.`);
  }
  if (!body.ok) throw new Error(body.error || 'The script rejected the request.');
  return body;
}

/* ---- connection test -------------------------------------------------- */

export async function test() {
  if (!config().endpoint || !config().token) return { ok: false, error: 'Fill in the URL and the token first.' };
  try {
    const res = await post({ app: 'powerlifter', v: PROTOCOL, kind: 'ping', token: config().token });
    patch({ lastError: null, failures: 0, nextAttemptAt: null, lastResult: { ...config().lastResult, sheetUrl: res.sheetUrl || null } });
    return {
      ok: true,
      sheetUrl: res.sheetUrl || null,
      discord: !!res.discordConfigured,
      weightDiscord: !!res.weightDiscordConfigured,
      publish: !!res.publishConfigured,
      coach: !!res.coachConfigured,
      library: Array.isArray(res.library) ? res.library : [],
      scriptVersion: res.scriptVersion || 1,
      stale: (res.scriptVersion || 1) < EXPECTED_SCRIPT_VERSION,
    };
  } catch (err) {
    patch({ lastError: String(err.message || err) });
    return { ok: false, error: String(err.message || err) };
  }
}

/* ---- coach ------------------------------------------------------------ */

/**
 * One request to the model, relayed by the script, which adds the API key and
 * picks the model. Resolves to the API's message; throws with a readable
 * reason. The sheet and the coach share an endpoint and a token, so a phone
 * that syncs can ask.
 */
export async function askClaude(request) {
  if (!config().endpoint || !config().token) throw new Error('Set up sync in Settings first — the coach goes through the same script.');
  try {
    const res = await post({ app: 'powerlifter', v: PROTOCOL, kind: 'ask', token: config().token, request }, { timeoutMs: ASK_TIMEOUT_MS });
    if (!res.message) throw new Error('The script answered without a message.');
    return res.message;
  } catch (err) {
    const m = String(err.message || err);
    if (/Unknown request kind: ask/.test(m)) throw new Error('Your Apps Script is older than this app. Paste the new Code.gs and redeploy (Settings › Sync explains how).');
    if (/Timed out/.test(m)) throw new Error('The coach took too long to answer. Try again, or ask something narrower.');
    throw err;
  }
}

const BOOK_TIMEOUT_MS = 30000;

/**
 * Search the books in the script's private Drive library. Resolves to
 * {configured, sources, passages: [{source, page, chapter, text}]}.
 */
export async function searchBook(query, { limit = 5 } = {}) {
  if (!config().endpoint || !config().token) throw new Error('Sync is not set up, so the book library cannot be reached.');
  try {
    return await post({ app: 'powerlifter', v: PROTOCOL, kind: 'book', token: config().token, query, limit }, { timeoutMs: BOOK_TIMEOUT_MS });
  } catch (err) {
    const m = String(err.message || err);
    if (/Unknown request kind: book/.test(m)) throw new Error('The Apps Script is older than this app (no book search). He needs to paste the new Code.gs and redeploy.');
    if (/Timed out/.test(m)) throw new Error('The book search timed out.');
    throw err;
  }
}

/* ---- restore ---------------------------------------------------------- */

/** Fetch the newest snapshot the sheet holds. Returns {ok, text, savedAt}. */
export async function pullLatest() {
  if (!config().endpoint || !config().token) return { ok: false, error: 'Fill in the URL and the token first.' };
  try {
    const res = await post({ app: 'powerlifter', v: PROTOCOL, kind: 'pull', token: config().token });
    if (!res.snapshot) return { ok: false, error: 'The sheet has no snapshot yet.' };
    return { ok: true, text: res.snapshot, savedAt: res.savedAt || null, sessions: res.sessions ?? null };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

/* ---- payload ---------------------------------------------------------- */

function buildPayload(st, ids, reason) {
  const sessions = ids
    .map((id) => st.sessions.find((s) => s.id === id))
    .filter((s) => s && s.status === 'done');

  return {
    app: 'powerlifter',
    v: PROTOCOL,
    kind: 'push',
    token: st.sync.token,
    reason,
    clientAt: new Date().toISOString(),
    profileUnits: st.profile.units,
    sets: sessions.flatMap((ses) => setRows(st, ses)),
    sessions: sessions.map((ses) => sessionRow(st, ses)),
    readiness: (st.readiness || []).map((r) => ({
      date: r.date, sleep: r.sleep, stress: r.stress, soreness: r.soreness,
      motivation: r.motivation, score: r.score,
    })),
    bodyweight: (st.bodyweightLog || []).map((b) => ({ date: b.date, value: b.value, unit: st.profile.units })),
    maxes: ['squat', 'bench', 'deadlift'].map((lift) => ({
      lift,
      value: st.maxes[lift]?.value ?? null,
      unit: st.profile.units,
      valueKg: toKg(st.maxes[lift]?.value, st.profile.units),
      date: st.maxes[lift]?.date || null,
      source: st.maxes[lift]?.source || null,
      reps: st.maxes[lift]?.reps ?? null,
    })).filter((m) => m.value != null),
    discord: sessions.map((ses) => discordCard(st, ses)),
    weighIns: weighInCards(st),
    weekly: weeklyRollup(st),
    public: publicSnapshot(st),
    snapshot: snapshotJSON(),
  };
}

/**
 * The whole state, minus the credentials that got it here — same rule as
 * store.exportJSON: a snapshot sitting in a Drive folder must not hand over
 * write access to the sheet it is sitting in.
 */
function snapshotJSON() {
  return store.exportJSON();
}

const toKg = (v, unit) => (v == null ? null : round3(convertLoad(v, unit, 'kg')));
const round3 = (n) => Math.round(n * 1000) / 1000;

function labelFor(st, ses) {
  const tpl = templateOf({ templateId: ses.templateId });
  const day = tpl.days?.find((d) => d.n === ses.day);
  const focus = day?.label ? ` · ${day.label}` : '';
  if (ses.phase === 'deload') return `Deload · Day ${ses.day}${focus}`;
  if (ses.phase === 'painWeek') return `High-rep week · Day ${ses.day}${focus}`;
  if (ses.phase === 'meetWeek') return `Meet week · Day ${ses.day}${focus}`;
  if (ses.phase === 'postMeet') return `Post-meet week · Day ${ses.day}`;
  if (ses.phase === 'test') return 'Test day';
  if (ses.phase === 'practice') return ses.practiceKind === 'primer' ? 'Practice · Primer' : 'Practice · Opener singles';
  return `C${ses.cycle} W${ses.week} · Day ${ses.day}${focus}`;
}

function setRows(st, ses) {
  const unit = ses.units || st.profile.units;
  const rows = [];
  for (const e of ses.entries) {
    (e.sets || []).forEach((s, i) => {
      if (!s.done) return;
      const rpe = s.rpe ?? null;
      rows.push({
        key: `${ses.id}:${e.slotKey}:${i}`,
        date: ses.date,
        sessionId: ses.id,
        label: labelFor(st, ses),
        cycle: ses.cycle, week: ses.week, day: ses.day, phase: ses.phase,
        slotKey: e.slotKey,
        exerciseId: e.exerciseId,
        exercise: nameOf(e.exerciseId),
        setIndex: i + 1,
        load: s.load ?? null,
        unit,
        loadKg: toKg(s.load, unit),
        reps: s.reps ?? null,
        rpe,
        // An attempt that was loaded and not completed. It travels with the row
        // rather than being dropped, because "missed 180" is a thing a training
        // log should be able to say — but everything numeric about it is already
        // zero, so nothing downstream has to know what the flag means.
        failed: !!s.failed,
        // Left blank rather than guessed: an e1RM invented from a default RPE
        // would sit in the same column as measured ones and skew every chart.
        e1rmKg: rpe != null && s.load > 0 && s.reps > 0 ? round3(e1RM(convertLoad(s.load, unit, 'kg'), s.reps, rpe)) : null,
        targetReps: e.targetReps ?? null,
        targetRPE: e.targetRPE ?? null,
        plannedLoad: e.plannedLoad ?? null,
        loggedAt: s.ts || null,
        note: e.note || '',
      });
    });
  }
  return rows;
}

/**
 * Elapsed time, or nothing.
 *
 * Forgetting to tap Finish until the next day is a real and unremarkable thing
 * to do, and it produces a "session" of 600-odd minutes. Left alone that number
 * lands in the public dashboard as fact and wrecks the axis of anything plotting
 * duration, so past the point where it stops being a workout we report nothing
 * rather than something false.
 */
const MAX_SESSION_MINUTES = 480;

function durationMinutes(ses) {
  if (!ses.startedAt || !ses.endedAt) return null;
  const mins = Math.round((new Date(ses.endedAt) - new Date(ses.startedAt)) / 60000);
  if (!(mins >= 0) || mins > MAX_SESSION_MINUTES) return null;
  return mins;
}

function stats(st, ses) {
  const unit = ses.units || st.profile.units;
  // A missed attempt is logged and reported, but it is not a set: counting it
  // as one puts a session's set count above what was actually completed, which
  // is the one number on the dashboard that has to mean exactly what it says.
  const sets = ses.entries.flatMap((e) => (e.sets || []).filter((s) => s.done && !s.failed));
  const missed = ses.entries.flatMap((e) => (e.sets || []).filter((s) => s.done && s.failed));
  const scored = sets.filter((s) => s.rpe != null);
  // Paired with avgRPE this is the only thing that answers "did I actually work
  // at the prescribed effort", which is the question the plan cares about.
  const targeted = ses.entries.flatMap((e) =>
    (e.sets || []).filter((x) => x.done && !x.failed && e.targetRPE != null).map(() => e.targetRPE));
  const tonnage = sets.reduce((n, s) => n + (s.load || 0) * (s.reps || 0), 0);
  return {
    unit,
    sets: sets.length,
    reps: sets.reduce((n, s) => n + (s.reps || 0), 0),
    tonnage: Math.round(tonnage),
    tonnageKg: Math.round(convertLoad(tonnage, unit, 'kg')),
    avgRPE: scored.length ? round3(scored.reduce((n, s) => n + s.rpe, 0) / scored.length) : null,
    avgTargetRPE: targeted.length ? round3(targeted.reduce((n, v) => n + v, 0) / targeted.length) : null,
    missed: missed.length,
    minutes: durationMinutes(ses),
  };
}

function sessionRow(st, ses) {
  const s = stats(st, ses);
  const readiness = (st.readiness || []).find((r) => r.date === ses.date) || null;
  const bw = (st.bodyweightLog || []).filter((b) => b.date <= ses.date).slice(-1)[0] || null;
  return {
    key: ses.id,
    date: ses.date,
    label: labelFor(st, ses),
    templateId: ses.templateId,
    cycle: ses.cycle, week: ses.week, day: ses.day, phase: ses.phase,
    exercises: ses.entries.filter((e) => (e.sets || []).some((x) => x.done)).length,
    sets: s.sets,
    reps: s.reps,
    missed: s.missed,
    tonnage: s.tonnage,
    unit: s.unit,
    tonnageKg: s.tonnageKg,
    avgRPE: s.avgRPE,
    sessionRPE: ses.sessionRPE ?? null,
    minutes: s.minutes,
    readiness: readiness?.score ?? null,
    bodyweight: bw?.value ?? null,
    startedAt: ses.startedAt || null,
    endedAt: ses.endedAt || null,
    notes: ses.notes || '',
  };
}

/**
 * Personal records as of this session, not as of now — flushing a backlog must
 * not credit an old session with beating a lift it was later beaten by.
 */
function prsFor(st, ses) {
  // Practice singles measure nothing, so they cannot beat anything either.
  if (ses.phase === 'practice') return [];
  const startedAt = (id) => st.sessions.find((x) => x.id === id)?.startedAt || '';
  const mine = startedAt(ses.id);
  const unit = st.profile.units;
  const out = [];
  for (const e of ses.entries) {
    if (!(e.sets || []).some((s) => s.done)) continue;
    const hist = slotHistory(st, e.slotKey);
    const before = hist.filter((h) => h.sessionId !== ses.id && startedAt(h.sessionId) < mine);
    const now = hist.find((h) => h.sessionId === ses.id);
    if (!now || !before.length) continue;
    const prev = Math.max(...before.map((h) => h.best1RM || 0));
    if (prev > 0 && now.best1RM > prev) {
      out.push({ exercise: nameOf(e.exerciseId), gain: round3(now.best1RM - prev), e1rm: round3(now.best1RM), unit });
    }
  }
  return out;
}

/* ---- what Discord gets ------------------------------------------------- */

/** Eight steps is enough to read a direction at a glance in a chat message. */
const SPARK_CHARS = '▁▂▃▄▅▆▇█';

/**
 * A trend as text.
 *
 * Discord cannot render a chart without either a bot or handing the numbers to
 * a third-party image service, and neither is worth it for a glance. Block
 * characters render identically on every client and phone, and carry the one
 * thing that matters here: which way the line is going.
 *
 * Scaled to the series' own min/max, so it shows shape rather than absolute
 * height — the number beside it supplies the magnitude.
 */
export function sparkline(values) {
  const clean = values.filter((v) => typeof v === 'number' && isFinite(v));
  if (clean.length < 2) return '';
  const lo = Math.min(...clean);
  const hi = Math.max(...clean);
  if (hi === lo) return SPARK_CHARS[3].repeat(clean.length);
  return clean
    .map((v) => SPARK_CHARS[Math.round(((v - lo) / (hi - lo)) * (SPARK_CHARS.length - 1))])
    .join('');
}

/** Where the public dashboard lives, derived rather than configured. */
function dashboardURL() {
  try {
    return new URL('dash.html', String(location.href).split('#')[0]).href;
  } catch (e) {
    return null;
  }
}

/**
 * The weigh-ins the weight channel should hear about: today's and yesterday's.
 *
 * Every push carries them, and the script posts each date once and edits the
 * message if the weight is corrected — so a post that failed is retried by the
 * next sync, a weight typed twice is one message, and switching sync on never
 * replays months of mornings. Each card carries the trend as of its own date, so
 * a later weigh-in does not rewrite an earlier day's message.
 */
export function weighInCards(st, { today = store.todayISO() } = {}) {
  const units = st.profile.units;
  const kgOf = (v) => (v == null ? null : round1(convertLoad(v, units, 'kg')));
  const from = addDaysISO(today, -1);
  const all = weighIns(st);
  return all.filter((b) => b.date >= from && b.date <= today).map((b) => {
    const t = bodyTrend(st, { today: b.date });
    const last14 = all.filter((x) => x.date <= b.date && x.date > addDaysISO(b.date, -14)).map((x) => x.value);
    return {
      date: b.date,
      value: b.value,
      unit: units,
      kg: kgOf(b.value),
      avg7: t?.avg7 ?? null,
      prevAvg7: t?.prevAvg7 ?? null,
      perWeek: t?.perWeek ?? null,
      entries: t?.entries ?? 1,
      spark: last14.length >= 3 ? sparkline(last14) : null,
      url: dashboardURL(),
    };
  });
}

/** Squares matching the dashboard's series colours, so the two surfaces agree. */
const LIFT_MARK = { squat: '🟧', bench: '🟦', deadlift: '🟪' };

function slotDefsOf(st, ses) {
  const tpl = templateOf({ templateId: ses.templateId });
  const out = {};
  for (const d of tpl.days || []) {
    for (const sl of d.slots || []) out[sl.key] = { ...sl, dayRole: d.role };
  }
  return out;
}

/**
 * Which lifts fell short of what was prescribed.
 *
 * Mirrors what `completeSession` reads for stalls (`canStall`): only the
 * competition lifts on work that is trying. Technique work is meant to stay
 * submaximal, and accessories have no prescription to fall short of — their
 * weight is whatever the machine that was free says — so neither may colour
 * the message as though something went wrong.
 */
function stalledSlots(st, ses) {
  if (ses.phase !== 'load') return [];
  const tpl = templateOf({ templateId: ses.templateId });
  const day = (tpl.days || []).find((d) => d.n === ses.day);
  const defs = slotDefsOf(st, ses);
  const out = [];
  for (const e of ses.entries) {
    const def = defs[e.slotKey];
    if (!def || !canStall(day, def)) continue;
    // With the slot's own grid step, so a prescription that landed between two
    // notches of a machine's stack is not reported as coming up short.
    if (entryStalled(e, { step: loadStep(loadOptsFor(st, e.exerciseId)) })) out.push(nameOf(e.exerciseId));
  }
  return out;
}

/** Recent estimated-max history for the competition lifts worked this session. */
function sparksFor(st, ses) {
  const defs = slotDefsOf(st, ses);
  const lifts = [...new Set(ses.entries.map((e) => defs[e.slotKey]?.lift).filter(Boolean))];
  const from = st.profile.units;
  const out = [];
  for (const lift of lifts) {
    // Deloads, high-rep estimates and technique work are plotted on the
    // dashboard but never drive a headline, and a sparkline is a headline —
    // `current` on it is read as "where the lift stands" — so it takes the
    // same points `liftBlock` does.
    const pts = strengthTrend(st, lift).filter((p) => !p.deload && !p.estimatedFromHighReps && !p.submax);
    if (pts.length < 2) continue;
    const recent = pts.slice(-8);
    out.push({
      lift,
      label: { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' }[lift] || lift,
      mark: LIFT_MARK[lift] || '',
      spark: sparkline(recent.map((p) => p.value)),
      current: round3(convertLoad(recent[recent.length - 1].value, from, 'kg')),
      change: round3(convertLoad(recent[recent.length - 1].value - recent[0].value, from, 'kg')),
      sessions: recent.length,
    });
  }
  return out;
}

/** What Discord should say. Formatted here, where the domain vocabulary lives. */
function discordCard(st, ses) {
  const s = stats(st, ses);
  const defs = slotDefsOf(st, ses);
  const lines = ses.entries.map((e) => {
    const done = (e.sets || []).filter((x) => x.done);
    if (!done.length) return null;
    const detail = done.map((x) => `${fmtLoadBare(x.load)}×${x.reps ?? '?'}${x.rpe != null ? `@${fmtRPE(x.rpe)}` : ''}`).join(', ');
    const lift = defs[e.slotKey]?.lift;
    return { exercise: nameOf(e.exerciseId), detail, note: e.note || '', mark: LIFT_MARK[lift] || '' };
  }).filter(Boolean);

  const corrections = ses.corrections || [];

  return {
    sessionId: ses.id,
    date: ses.date,
    endedAt: ses.endedAt || null,
    title: labelFor(st, ses),
    url: dashboardURL(),
    unit: s.unit,
    sets: s.sets,
    reps: s.reps,
    missed: s.missed,
    tonnage: s.tonnage,
    avgRPE: s.avgRPE,
    avgTargetRPE: s.avgTargetRPE,
    sessionRPE: ses.sessionRPE ?? null,
    minutes: s.minutes,
    deload: ses.phase === 'deload',
    stalled: stalledSlots(st, ses),
    lines,
    sparks: sparksFor(st, ses),
    prs: prsFor(st, ses),
    notes: ses.notes || '',
    // Lets the script re-render an already-posted message once a typo is fixed,
    // instead of leaving the wrong numbers in the channel forever.
    correctedAt: corrections.length ? corrections[corrections.length - 1].at : null,
  };
}

/* ---- the weekly rollup ------------------------------------------------- */

const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * How long after a training week closes its summary is still news: long enough
 * for a phone that finished the last session in a basement gym to find signal
 * the next day, short enough that the first sync after an update does not post
 * a week the lifter finished a fortnight ago.
 */
export const WEEKLY_FRESH_HOURS = 48;

/** When a session happened, for ordering: its date, then the moment it started. */
const whenOf = (ses) => `${ses.date || ''}T${ses.startedAt || ses.endedAt || ''}`;
const byWhen = (a, b) => (whenOf(a) < whenOf(b) ? -1 : whenOf(a) > whenOf(b) ? 1 : 0);

/** Which week of which program a session belongs to. */
const weekIdOf = (ses) => `${ses.templateId || ''}|${ses.cycle ?? ''}|${ses.week ?? ''}|${ses.phase || ''}`;

/** The days a session's week is made of: its program's, or the light week's. */
const daysOf = (ses) => (ses.phase === 'postMeet' ? POST_MEET.days : templateOf({ templateId: ses.templateId }).days || []);

/** Is this session the last day of its week — day 6 of a six-day block, day 4 of the four-day? */
function closesWeek(ses) {
  const days = daysOf(ses);
  return days.length > 0 && ses.day === Math.max(...days.map((d) => d.n));
}

/**
 * The log, cut into training weeks, oldest first: `{ id, sessions, closedAt }`.
 *
 * A training week is the run of sessions sharing a program, a cycle, a week
 * and a phase. It closes on its last day — whatever date that falls on, and
 * however many rest days came between — or, when it was cut short by a switch
 * of program or an early end to the light week, on the first session of
 * whatever came next. `closedAt` is null while it is still open. A test day
 * or a practice session sits outside the program, so it joins whichever week
 * it fell in.
 */
export function trainingWeeks(sessions) {
  const done = (sessions || []).filter((x) => x.status === 'done').sort(byWhen);
  const weeks = [];
  let open = null;
  const close = (w, ses) => { w.closedAt = ses.endedAt || `${ses.date}T23:59:59`; };
  for (const ses of done) {
    if (ses.phase === 'test' || ses.phase === 'practice') {
      if (!open) { open = { id: null, sessions: [], closedAt: null }; weeks.push(open); }
      open.sessions.push(ses);
      continue;
    }
    const id = weekIdOf(ses);
    if (open && open.id != null && open.id !== id) { close(open, ses); open = null; }
    if (!open) { open = { id, sessions: [], closedAt: null }; weeks.push(open); }
    open.id = id;
    open.sessions.push(ses);
    if (closesWeek(ses)) { close(open, ses); open = null; }
  }
  return weeks;
}

/** What a training week is called: "Accumulation week 1", "Cycle 3 week 2", "Post-meet week". */
function weekName(ses) {
  if (ses.phase === 'postMeet') return 'Post-meet week';
  if (ses.phase === 'meetWeek') return 'Meet week';
  const tpl = templateOf({ templateId: ses.templateId });
  const block = tpl.block ? `${tpl.block.charAt(0).toUpperCase()}${tpl.block.slice(1)}` : `Cycle ${ses.cycle}`;
  // The script adds "· deload" itself, off `deloadWeek`.
  if (ses.phase === 'deload') return block;
  if (ses.phase === 'painWeek') return `${block} high-rep week`;
  return `${block} week ${ses.week}`;
}

/**
 * A summary of the training week that has just closed.
 *
 * A week here is the program's week, not the calendar's. It used to be the
 * Monday-to-Sunday before the current one, posted by whichever sync first
 * happened after a Monday — so it arrived on a day that had nothing to do with
 * the training, and it cut across the program: four sessions of one week and
 * two of the next, or a week counted against the wrong program's plan after a
 * switch. Now the week is summarised the moment its last day is logged, and it
 * holds that week's sessions and no others, whatever days of the calendar they
 * fell on.
 *
 * It rides along with every push, and the script posts it at most once per
 * `weekKey`, so a resend or a re-sync never posts it twice. Only a week closed
 * in the last `WEEKLY_FRESH_HOURS` is sent at all.
 *
 * `weekKey` is the week's first date and its name. The script titles the post
 * "Week of <weekKey>" and remembers the last one it posted, so the key has to
 * read well after those two words and must never repeat.
 */
function weeklyRollup(st, { now = Date.now() } = {}) {
  const weeks = trainingWeeks(st.sessions).filter((w) => w.closedAt && w.id != null);
  if (!weeks.length) return null;
  const idx = weeks.length - 1;
  const week = weeks[idx];
  const closed = new Date(week.closedAt).getTime();
  if (!Number.isFinite(closed) || now - closed > WEEKLY_FRESH_HOURS * 3600e3) return null;

  const list = week.sessions;
  const inPlan = list.filter((x) => x.phase !== 'test' && x.phase !== 'practice');
  const head = inPlan[0];
  const first = list[0].date;
  const last = list[list.length - 1].date;
  const sumKg = (ss) => ss.reduce((n, ses) => n + stats(st, ses).tonnageKg, 0);

  const scored = list.flatMap((ses) =>
    ses.entries.flatMap((e) => (e.sets || []).filter((x) => x.done && x.rpe != null).map((x) => ({ x, e }))));
  const targeted = scored.filter((r) => r.e.targetRPE != null);

  const planned = daysOf(head).filter((d) => !d.off && !d.meet).length || null;

  // Up to six weeks of volume as bars, so the week lands in context rather than
  // alone. They are training weeks too, so a light week reads as one, and a
  // stretch before the log began is simply not there rather than a row of
  // empty bars.
  const bars = weeks.slice(Math.max(0, idx - 5), idx + 1).map((w) => sumKg(w.sessions));

  const from = st.profile.units;
  const kg = (v) => round3(convertLoad(v, from, 'kg'));
  const maxes = [];
  for (const lift of ['squat', 'bench', 'deadlift']) {
    // "Where each lift stands" on the same terms as the dashboard's headline.
    const pts = strengthTrend(st, lift).filter((p) => !p.deload && !p.estimatedFromHighReps && !p.submax);
    const upto = (d) => { const f = pts.filter((p) => p.date <= d); return f.length ? Math.max(...f.map((p) => p.value)) : null; };
    const nowBest = upto(last);
    const before = upto(addDays(first, -1));
    if (nowBest == null) continue;
    maxes.push({
      lift,
      label: { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' }[lift],
      mark: LIFT_MARK[lift],
      value: kg(nowBest),
      change: before == null ? null : kg(nowBest - before),
    });
  }

  return {
    weekKey: `${first} · ${weekName(head)}`,
    weekEnd: last,
    label: `${first} → ${last}`,
    sessions: inPlan.length,
    planned,
    sets: list.reduce((n, ses) => n + stats(st, ses).sets, 0),
    reps: list.reduce((n, ses) => n + stats(st, ses).reps, 0),
    tonnage: Math.round(sumKg(list)),
    prevTonnage: idx > 0 ? Math.round(sumKg(weeks[idx - 1].sessions)) : null,
    avgRPE: scored.length ? round3(scored.reduce((n, r) => n + r.x.rpe, 0) / scored.length) : null,
    avgTargetRPE: targeted.length ? round3(targeted.reduce((n, r) => n + r.e.targetRPE, 0) / targeted.length) : null,
    deloadWeek: head.phase === 'deload',
    volumeSpark: sparkline(bars),
    volumeWeeks: bars.length,
    maxes,
    url: dashboardURL(),
  };
}

/* ---- the public projection --------------------------------------------- */

/**
 * What the world is allowed to see.
 *
 * This is an allowlist, not a redaction pass, and that direction is the whole
 * point: a field only becomes public because it is named here. Adding something
 * to the log can never quietly widen what is published, and the tests assert the
 * excluded fields by name so a future edit that leaks one fails CI.
 *
 * Out, deliberately: session and exercise notes (free text, unpredictable),
 * readiness check-ins (sleep, stress, soreness — health data), the session
 * difficulty rating, and everything in `profile` except a first name.
 *
 * Every number is kilos. A lifter who logs one lift in pounds still gets one
 * continuous axis, and the dashboard converts for display if asked.
 */
export function publicSnapshot(st) {
  const done = st.sessions.filter((s) => s.status === 'done').sort(byDate);
  const from = st.profile.units;
  const kg = (v) => (v == null ? null : round1(convertLoad(v, from, 'kg')));

  return {
    v: 1,
    generatedAt: new Date().toISOString(),
    athlete: { firstName: (st.profile.name || '').trim().split(/\s+/)[0] || null },
    unit: 'kg',
    displayUnit: from,
    totals: totals(st, done),
    lifts: LIFTS.map((l) => liftBlock(st, l, kg)),
    prs: prTable(st, done),
    lastSession: done.length ? sessionDetail(st, done[done.length - 1]) : null,
    sessions: done.map((ses) => sessionSummary(st, ses)),
    // On unless switched off in Settings: the dashboard is a page anyone with
    // the link can open, and a weight logged every morning says a lot.
    bodyweight: st.settings?.publicBodyweight !== false
      ?(st.bodyweightLog || []).slice().sort(byDate).map((b) => ({ date: b.date, kg: kg(b.value) }))
      : [],
    rewind: publicRewinds(st),
  };
}

/**
 * The Rewind for each of the last few years worth one, keyed by year, for
 * rewind.html — the page a lifter shares with friends. Built by the same
 * `rewindFor` the app's own Rewind screen draws, in its public form, which
 * keeps bodyweight out when the dashboard is told to. It carries its own
 * unit (the lifter's) and holds no notes, readiness or names beyond the first.
 */
function publicRewinds(st) {
  const out = {};
  for (const year of rewindYears(st, { min: REWIND_MIN_SESSIONS }).slice(0, 3)) {
    const d = rewindFor(st, { year, publicView: true });
    if (d) out[year] = d;
  }
  return out;
}

const LIFTS = [
  { lift: 'squat', label: 'Squat' },
  { lift: 'bench', label: 'Bench press' },
  { lift: 'deadlift', label: 'Deadlift' },
];

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const round1 = (n) => Math.round(n * 10) / 10;

function totals(st, done) {
  let sets = 0, reps = 0, tonnage = 0, missed = 0;
  for (const ses of done) {
    const u = ses.units || st.profile.units;
    for (const e of ses.entries) {
      for (const s of e.sets) {
        if (!s.done) continue;
        // A miss is reported on its own, as the session cards do, not as a set.
        if (s.failed) { missed += 1; continue; }
        sets += 1;
        reps += s.reps || 0;
        tonnage += convertLoad(s.load || 0, u, 'kg') * (s.reps || 0);
      }
    }
  }
  return {
    sessions: done.length,
    sets,
    missed,
    reps,
    tonnage: Math.round(tonnage),
    firstDate: done.length ? done[0].date : null,
    lastDate: done.length ? done[done.length - 1].date : null,
  };
}

/**
 * A lift's headline number and its history.
 *
 * `soft`, `deload` and `submax` ride along per point because the app refuses to
 * treat all estimates alike — one from a set of nine, from a deliberately light
 * deload week, or from technique and primer work prescribed at RPE 5, is not
 * evidence of peak capability. The dashboard renders those points differently
 * rather than letting them bend the line.
 */
function liftBlock(st, { lift, label }, kg) {
  const raw = strengthTrend(st, lift);
  const trend = raw.map((p) => ({
    date: p.date,
    value: kg(p.value),
    deload: !!p.deload,
    soft: !!p.estimatedFromHighReps,
    submax: !!p.submax,
  }));

  // The headline is the best hard estimate, on the same terms the app's own
  // Progress tab uses (`trendSummary`): nothing from a deload, nothing from a
  // high-rep set, and nothing from work written to be easy. A technique triple
  // is rated five reps from failure, where RPE calls are least accurate, and
  // its estimate is the load over the 78.6% the table gives a triple at RPE 5
  // — so 130 × 3 called a 5 that was really an 8 went out as a public squat of
  // 165.4 against a tested 150. The points stay in `trend`, flagged, so the
  // chart can still draw them.
  const hard = trend.filter((p) => !p.deload && !p.soft && !p.submax);
  // And the rule the app's own working max follows (`bestEstimateDetail`): a
  // measured single supersedes every estimate dated before it. A squat triple
  // read as 156.4 in August, then a tested 150 in September, is not a 156.4
  // squat — so the headline is the best reading since the newest test single.
  const since = singleSinceFor(st, lift);
  const current = since ? hard.filter((p) => p.date >= since) : hard;
  const pool = current.length ? current : hard;
  const best = pool.length ? pool.reduce((a, b) => (b.value > a.value ? b : a)) : null;
  const recorded = st.maxes[lift] || {};

  return {
    lift,
    label,
    e1rm: best ? best.value : null,
    e1rmDate: best ? best.date : null,
    // The max the lifter has on file, whatever its source. The field is named
    // `tested` for the dashboards already reading it; `maxSource` says what it
    // actually is. Without it the page labelled every recorded max "Tested
    // max" — including three typed into Settings as estimates, one of them a
    // deadlift lowered on purpose to below a weight that was missed.
    tested: recorded.value != null ? kg(recorded.value) : null,
    testedDate: recorded.date || null,
    maxSource: recorded.value != null ? recorded.source || null : null,
    change28: change(hard, 28),
    trend,
  };
}

/** Movement in the last N days, against the best estimate before that window. */
function change(points, days) {
  if (points.length < 2) return null;
  const cutoff = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const recent = points.filter((p) => p.date >= cutoff);
  const older = points.filter((p) => p.date < cutoff);
  if (!recent.length || !older.length) return null;
  const now = Math.max(...recent.map((p) => p.value));
  const was = Math.max(...older.map((p) => p.value));
  return round1(now - was);
}

/**
 * Best estimate per exercise, and the day it happened.
 *
 * Two kinds of set are not eligible, and it is the same objection both times:
 * the estimate has to be extrapolated too far to call the result a record. Above
 * six reps the table is guessing. And work the program prescribed to be easy is
 * guessing harder still — a triple at RPE 5 is read as a 1RM by dividing by
 * 0.786, so it turns a half-point misjudgement into 1.6% and a three-point one
 * into 13%. That is how a technique day meant to add skill without adding
 * fatigue announced a squat record of 165.4 kg against a tested max of 150, and
 * a deadlift record above a weight that had been loaded and missed nine days
 * earlier. A day designed to be easy cannot produce a personal best.
 */
function prTable(st, done) {
  const best = new Map();
  for (const ses of done) {
    const u = ses.units || st.profile.units;
    for (const e of ses.entries) {
      if (isSubmaximalSlot(st, e.slotKey)) continue;
      for (const s of gradeSets(e.sets.filter((x) => x.done && !x.failed && x.load > 0 && x.reps > 0), e)) {
        if (s.rpe == null) continue;
        // Above six reps the estimate is not trustworthy enough to call a record.
        if (s.reps > 6) continue;
        const est = e1RM(convertLoad(s.load, u, 'kg'), s.reps, s.effRPE);
        if (!(est > 0)) continue;
        const cur = best.get(e.exerciseId);
        if (!cur || est > cur.e1rm) {
          best.set(e.exerciseId, {
            exercise: nameOf(e.exerciseId),
            e1rm: round1(est),
            date: ses.date,
            load: round1(convertLoad(s.load, u, 'kg')),
            reps: s.reps,
            rpe: s.rpe,
            // What the estimate was actually computed from, when the log and the
            // session disagreed about how hard the set was. See `gradeSets`.
            ...(s.effRPE !== s.rpe ? { readAs: s.effRPE } : {}),
          });
        }
      }
    }
  }
  return [...best.values()].sort((a, b) => b.e1rm - a.e1rm);
}

function sessionSummary(st, ses) {
  const u = ses.units || st.profile.units;
  const logged = ses.entries.flatMap((e) => e.sets.filter((s) => s.done).map((s) => ({ s, e })));
  const scored = logged.filter((x) => x.s.rpe != null);
  const targeted = logged.filter((x) => x.e.targetRPE != null);
  return {
    date: ses.date,
    label: labelFor(st, ses),
    cycle: ses.cycle, week: ses.week, day: ses.day, phase: ses.phase,
    sets: logged.length,
    reps: logged.reduce((n, x) => n + (x.s.reps || 0), 0),
    tonnage: Math.round(logged.reduce((n, x) => n + convertLoad(x.s.load || 0, u, 'kg') * (x.s.reps || 0), 0)),
    avgRPE: scored.length ? round1(scored.reduce((n, x) => n + x.s.rpe, 0) / scored.length) : null,
    // Paired with avgRPE this answers a question the raw numbers cannot: are you
    // actually hitting the prescribed effort, or drifting above or below it?
    avgTargetRPE: targeted.length ? round1(targeted.reduce((n, x) => n + x.e.targetRPE, 0) / targeted.length) : null,
    minutes: durationMinutes(ses),
  };
}

function sessionDetail(st, ses) {
  const u = ses.units || st.profile.units;
  return {
    ...sessionSummary(st, ses),
    unit: u,
    lifts: ses.entries.map((e) => {
      const done = e.sets.filter((s) => s.done);
      if (!done.length) return null;
      return {
        exercise: nameOf(e.exerciseId),
        detail: done.map((s) => `${fmtLoadBare(s.load)}×${s.reps ?? '?'}${s.rpe != null ? `@${fmtRPE(s.rpe)}` : ''}`).join(', '),
        topKg: round1(Math.max(...done.map((s) => convertLoad(s.load || 0, u, 'kg')))),
      };
    }).filter(Boolean),
    prs: prsFor(st, ses).map((p) => ({ exercise: p.exercise, gain: p.gain, e1rm: p.e1rm })),
  };
}

/* ---- triggers --------------------------------------------------------- */

let wired = false;

/**
 * Drain on the three moments a phone plausibly has signal again: the app is
 * opened, it comes back to the foreground, or the OS says the network is up.
 */
export function watch() {
  if (wired) return;
  wired = true;

  const kick = (reason) => () => { if (pendingCount() || weighInPending()) flush({ reason }); };

  window.addEventListener('online', kick('online'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (pendingCount() || weighInPending())) flush({ reason: 'foreground' });
  });
  // Not on the first paint's critical path.
  setTimeout(kick('startup'), 2000);
}
