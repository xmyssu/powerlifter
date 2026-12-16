/* ==========================================================================
   projection.js — where the plan takes your maxes if you hit it
   --------------------------------------------------------------------------
   "If I lift every weight the app gives me, what is my max at the end of
   this block, and the one after?" The honest answer is not a formula. The
   advanced blocks progress on a wave (`plannedLoad`: week-1 anchor plus one
   increment a week), roll the anchor forward each cycle (`startNextCycle`),
   and start a new block from the working max (`switchProgram`). So this runs
   the real engine forward on a copy of the log: every session started the way
   the app would start it, every set logged at its prescribed weight, reps and
   RPE, the deload checklist answered "all fine", and the blocks switched in
   the book's order. The estimate at each block's end is then read exactly the
   way the Progress chart reads one (`strengthTrend`), from that block's last
   loading week.

   Nothing here touches the real state: it works on a deep copy, and the
   engine's clock is moved only inside `asOf`.
   ========================================================================== */

import { asOf, todayISO } from './store.js';
import { templateOf, startSession, completeSession, resolveAssessment, switchProgram, loadingWeeks, isSubmaximalSlot } from './program.js';
import { e1RM } from './rpe.js';
import { strengthTrend, trendSummary } from './coach.js';
import { ADVANCED_ACCUMULATION, ADVANCED_INTENSIFICATION } from './templates.js';

export const PROJECTED_LIFTS = ['squat', 'bench', 'deadlift'];

/** The book's order: accumulation, then intensification, then round again. */
const NEXT_BLOCK = {
  [ADVANCED_ACCUMULATION.id]: ADVANCED_INTENSIFICATION.id,
  [ADVANCED_INTENSIFICATION.id]: ADVANCED_ACCUMULATION.id,
};

/** The deload checklist with nothing wrong: a deload comes only when one is mandatory. */
const ALL_FINE = { dread: false, sleep: false, perf: false, stress: false, pain: false };

/** Two blocks of six-day weeks with a deload between is under 60 sessions; this is a backstop. */
const MAX_SESSIONS = 90;

const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return todayISO(d);
};

/** Exported for tests: the estimate the Progress card shows as "latest" for a lift. */
export function latestEstimate(state, lift) {
  const points = strengthTrend(state, lift);
  if (!points.length) return null;
  const sum = trendSummary(points);
  return sum ? sum.last.value : points[0].value;
}

/** The last estimate from sets the Progress stats trust, on or after `since`. */
function trustedSince(state, lift, since) {
  const pts = strengthTrend(state, lift)
    .filter((p) => !p.deload && !p.submax && !p.estimatedFromHighReps && p.date >= since);
  return pts.length ? pts[pts.length - 1].value : null;
}

/**
 * Log every set of a just-started session as written: its weight, its reps, and
 * its RPE moved by `rpeOffset` (0 is the card's RPE; -1 a point easier).
 */
function hitEverything(ses, date, rpeOffset) {
  const ts = `${date}T12:00:00.000Z`;
  for (const e of ses.entries) {
    const load = e.plannedLoad > 0 ? e.plannedLoad : e.suggestedLoad > 0 ? e.suggestedLoad : null;
    const rpe = e.targetRPE != null ? Math.max(4, e.targetRPE + rpeOffset) : null;
    e.sets = e.sets.map((s) => ({
      ...s,
      load: s.load > 0 ? s.load : load,
      reps: e.targetReps ?? s.reps ?? null,
      rpe: rpe ?? s.rpe ?? null,
      done: true,
      ts,
    }));
  }
}

/**
 * The heavy work a session did on each lift, as the card would show it: the
 * sets the Progress stats trust (no technique or primer work, nothing past six
 * reps), keyed by lift.
 */
function heavyWork(state, tpl, ses) {
  const out = {};
  for (const e of ses.entries) {
    const slot = tpl.days.flatMap((d) => d.slots).find((x) => x.key === e.slotKey);
    if (!slot || !PROJECTED_LIFTS.includes(slot.lift) || isSubmaximalSlot(state, e.slotKey)) continue;
    const load = e.sets[0]?.load;
    if (!(load > 0) || !(e.targetReps > 0) || e.targetReps > 6) continue;
    out[slot.lift] = { sets: e.sets.length, reps: e.targetReps, load, rpe: e.sets[0].rpe, date: ses.date };
  }
  return out;
}

/** Whether this program is one of the two blocks this knows the order of. */
export function canProject(state) {
  const p = state?.program;
  if (!p || !NEXT_BLOCK[p.templateId]) return false;
  if (p.peak || p.pendingPeak) return false;
  return !['meetWeek', 'postMeet', 'test'].includes(p.cursor?.phase);
}

/**
 * The end of the current block and the one after it, if every set is hit.
 *
 * Returns null when the program is not one of the advanced blocks (or is in a
 * peak), else:
 *   { now: { squat, bench, deadlift },
 *     switchFirst: bool,       // the current block is finished and the next one has not been started yet
 *     blocks: [{ templateId, name, block, endDate, sessions,
 *                e1rm: { squat, bench, deadlift },
 *                heavy: { squat: { sets, reps, load, rpe, date }, … } }] }
 * An e1rm entry is null when that block's last loading week has no set the
 * Progress stats would count for the lift; `heavy` is that week's last heavy
 * work on the lift, the sets the estimate comes from.
 */
export function projectBlocks(state, { today = todayISO(), count = 2, rpeOffset = 0 } = {}) {
  if (!canProject(state)) return null;

  const sim = JSON.parse(JSON.stringify(state));
  sim.activeSessionId = null;
  sim.sessions = sim.sessions.filter((s) => s.status === 'done');

  const now = Object.fromEntries(PROJECTED_LIFTS.map((l) => [l, latestEstimate(state, l)]));

  // A block whose loading weeks are behind it is finished: the next thing the
  // plan does is the deload (if one is running) and then the other block. That
  // is also true at the very start of a second cycle of the same block, which
  // is where the app lands when a block ends without a deload — the accumulation
  // block says so out loud (`blockInsights`), and this follows the same order.
  const cur0 = sim.program.cursor;
  const tpl0 = templateOf(sim.program);
  const since0 = sim.program.startDate || '';
  const atCycleStart = cur0.phase === 'load' && cur0.week === 1 && cur0.day === tpl0.days[0].n && cur0.cycle >= 2
    && !sim.sessions.some((s) => s.templateId === sim.program.templateId && s.cycle === cur0.cycle && s.date >= since0);
  let needSwitch = sim.program.pendingAssessment || cur0.phase === 'deload' || atCycleStart;
  const switchFirst = needSwitch;

  let date = sim.sessions.some((s) => s.date === today) ? addDays(today, 1) : today;
  const blocks = [];
  let finalWeekStart = null;
  let blockSessions = 0;
  let heavy = {};

  for (let guard = 0; blocks.length < count && guard < MAX_SESSIONS * 2; guard++) {
    const p = sim.program;
    if (p.peak || p.pendingPeak) break;
    if (p.pendingAssessment) {
      asOf(date, () => resolveAssessment(sim, ALL_FINE));
      continue;
    }
    if (needSwitch && p.cursor.phase !== 'deload') {
      asOf(date, () => switchProgram(sim, NEXT_BLOCK[p.templateId], { today: date }));
      needSwitch = false;
      finalWeekStart = null;
      blockSessions = 0;
      heavy = {};
      continue;
    }
    if (blockSessions > MAX_SESSIONS) break;

    const tpl = templateOf(p);
    const cur = { ...p.cursor };
    const firstDay = tpl.days[0].n;
    const lastDay = tpl.days[tpl.days.length - 1].n;
    const finalWeek = cur.phase === 'load' && cur.week === loadingWeeks(p);
    if (finalWeek && cur.day === firstDay) { finalWeekStart = date; heavy = {}; }

    asOf(date, () => {
      const ses = startSession(sim, cur);
      ses.date = date;
      hitEverything(ses, date, rpeOffset);
      if (finalWeek) Object.assign(heavy, heavyWork(sim, tpl, ses));
      sim.sessions.push(ses);
      completeSession(sim, ses.id);
    });
    blockSessions++;

    if (finalWeek && cur.day === lastDay && !needSwitch) {
      const since = finalWeekStart || date;
      blocks.push({
        templateId: p.templateId,
        name: tpl.name,
        block: tpl.block,
        endDate: date,
        sessions: blockSessions,
        e1rm: Object.fromEntries(PROJECTED_LIFTS.map((l) => [l, trustedSince(sim, l, since)])),
        heavy: { ...heavy },
      });
      needSwitch = true;
    }

    // Six days on, one off: the rest day falls after the week's last day.
    date = addDays(date, cur.day === lastDay ? 2 : 1);
  }

  return { now, switchFirst, blocks };
}

/* ---- cached, for the Progress screen ----------------------------------- */

let cacheKey = null;
let cacheVal = null;

/** Everything a projection depends on: the log, where the program is, what it prescribes from, the plates, the date. */
function keyFor(state, today) {
  const done = state.sessions.filter((s) => s.status === 'done');
  const last = done[done.length - 1];
  const p = state.profile;
  return JSON.stringify([
    today, done.length, last?.id, last?.endedAt, done.reduce((n, s) => n + (s.corrections?.length || 0), 0),
    state.program.templateId, state.program.cursor, state.program.pendingAssessment, state.program.choices,
    state.program.emphasis, state.maxes, p.units, p.barWeight, p.plates, p.microplates, p.loading,
  ]);
}

/**
 * `projectBlocks` twice — every set at the card's RPE, and every set a point
 * easier — remembered until something it depends on changes. The second is
 * `easier`, its blocks in the same order as `blocks`.
 *
 * A point easier is the honest way to show progress here. The weights are built
 * so that landing every set exactly on the card's RPE confirms the max they were
 * built from; the estimate moves when the same weights feel easier than that.
 */
export function projectionFor(state, { today = todayISO() } = {}) {
  if (!canProject(state)) return null;
  const key = keyFor(state, today);
  if (key !== cacheKey) {
    let val = null;
    try {
      const target = projectBlocks(state, { today });
      const easier = target && projectBlocks(state, { today, rpeOffset: -1 });
      val = target && { ...target, easier: easier?.blocks || [] };
    } catch (e) { console.error('[projection]', e); val = null; }
    cacheKey = key;
    cacheVal = val;
  }
  return cacheVal;
}

/**
 * The remembered projection while it is still current; `undefined` when it
 * would have to be worked out again. Lets a screen draw at once and fill the
 * card in a moment later rather than wait on the simulation.
 */
export function projectionCached(state, { today = todayISO() } = {}) {
  if (!canProject(state)) return null;
  return keyFor(state, today) === cacheKey ? cacheVal : undefined;
}
