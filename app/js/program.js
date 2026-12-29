/* ==========================================================================
   program.js — program instantiation, prescription resolution, progression
   --------------------------------------------------------------------------
   The book's model in one paragraph: within a 3-week wave, sets stay constant,
   reps drop by one per week, and load goes up one increment per week. After
   three weeks you run the deload checklist; if you need it, week 4 is a deload
   at week 3's reps and week 1's load for two-thirds of the sets. The next cycle
   restarts at the top of the rep range, one increment above the previous
   cycle's week-1 load. Load itself is chosen by first-set RPE — the listed
   %1RM is only a reference for where that ought to land.
   ========================================================================== */

import { TEMPLATES, INTERMEDIATE_PL, INTERMEDIATE_PEAK, PEAK_DAYS, EMPHASIS,
         incrementFor, assessDeload, TEST_DAY, PRACTICE_DAY, PRACTICE_KINDS, WARMUP, POST_MEET } from './templates.js';
import { SLOT_DEFAULTS, SLOT_TRADES, byId, optionsForSlot } from './exercises.js';
import { e1RM, loadFor, roundToLoadable, pctOf1RM, normalizeRPE, convertLoad, loadBand, minIncrement,
         loadStep, gridFloor, isLadder, rpeFor, fmtLoadBare, fmtRPE, RPE_TOLERANCE, PLATE_PRESETS,
         KG_PER_LB, parseNum, RPE_MIN, RPE_MAX } from './rpe.js';
import { todayISO, uid } from './store.js';
import { sessionEnd, sessionMinutes, gapWords, whenWords } from './sessiontime.js';
import { fmtDate } from './ui.js';

/* ---- construction ----------------------------------------------------- */

export function buildProgram({
  templateId = INTERMEDIATE_PL.id,
  choices = {},
  emphasis = 'balanced',
  startDate = todayISO(),
  meetDate = null,
} = {}) {
  const tpl = TEMPLATES[templateId];
  if (!tpl) throw new Error(`Unknown template: ${templateId}`);

  const slotState = {};
  for (const day of tpl.days) {
    for (const slot of day.slots) {
      slotState[slot.key] = {
        week1Load: null,        // anchor load for week 1 of the current cycle
        increment: null,        // resolved on first use, from units
        smallIncrement: false,  // halved after a stall (book step 4, p. 244)
        extendedRange: false,   // rep range widened by a rep each side (p. 244)
        stalls: 0,
        stalledThisCycle: false,
        stalledAtLoad: null,
      };
    }
  }

  const resolvedChoices = {};
  for (const day of tpl.days) {
    for (const slot of day.slots) {
      resolvedChoices[slot.key] = choices[slot.key] || slot.pick || SLOT_DEFAULTS[slot.slotType] || null;
    }
  }

  return {
    id: uid('prg'),
    templateId,
    startDate,
    emphasis,
    meetDate,
    choices: resolvedChoices,
    slots: slotState,
    cursor: { cycle: 1, week: 1, day: 1, phase: 'load' },
    cyclesSinceDeload: 0,
    pendingAssessment: false,   // set when a cycle's loading weeks are done
    pendingPeak: null,          // the peaking block is offered and waiting on an answer
    peakDeclines: 0,            // how many times "not yet" has been chosen
    /**
     * The total the lifter is chasing on the platform.
     *
     * On the program rather than on the session because it is decided weeks
     * before meet day and is the thing attempt selection is actually for — a
     * meet is one number, and every call after the opener is made against it.
     */
    goalTotal: null,
    /**
     * What the lifter is chasing on each lift, rather than on the total.
     *
     * A total is what a meet is scored on; a number on one lift is what a
     * lifter actually trains for, and it is the thing they say out loud — "I
     * want 180". The two are not derivable from each other and a lifter may
     * well have one without the other, so this is its own field. `goalPace` is
     * what turns it from a wish into this week's work.
     */
    goalLifts: { squat: null, bench: null, deadlift: null },
    forcedDeload: false,        // stalls on two lifts force week 4 regardless of checklist
    /**
     * The last session on each competition lift that came up short, or null.
     * One of those is a bad day; the next session on the same lift coming up
     * short as well is the stall. Cleared by any session on that lift that goes
     * to plan. See `assessStalls`.
     */
    shortfalls: { squat: null, bench: null, deadlift: null },
    stallRules: STALL_RULES,    // which stall rules the marks above were made under
    events: [],                 // program-level history for the coach log
  };
}

export const templateOf = (program) => TEMPLATES[program?.templateId] || INTERMEDIATE_PL;

/** Lowest RPE the app will print. The RPE scale itself stops at 5 (p. 130), so
 *  a deload that derives lower than that is described as "5" rather than as a
 *  number the lifter has no way to log. */
export const DELOAD_RPE_FLOOR = 5;

/**
 * Above this many reps a 1RM estimate stops being trustworthy (p. 116).
 *
 * This is not merely noise. High-rep sets estimate *higher*, systematically —
 * the same lifter's 12-rep set and 3-rep set do not agree, and the 12 reads
 * bigger. That matters because the obvious way to combine several sessions is
 * to take the best one, and "best" then means "whichever week had the most
 * reps". A lifter adding weight to a leg curl every week can watch the estimate
 * fall as their reps come down and they actually get stronger.
 */
export const RELIABLE_E1RM_REPS = 6;

/**
 * The high-rep week (Level 1, pp. 40-42; the checklist's `painWeek` verdict).
 *
 * Joint and tendon pain as the *only* flag does not call for a deload — it calls
 * for the same volume and the same RPE at reps high enough to bring the bar
 * load down. Twelve is the bottom of the book's 12-20 window: enough to drop
 * peak joint stress hard, few enough that a squat session is still a squat
 * session.
 */
export const PAIN_WEEK_REPS = 12;

/* ---- slot geometry ---------------------------------------------------- */

/**
 * Effective rep range for a slot, after emphasis and any widening.
 *
 * `ignorePeak` answers "what would this slot's range be if the block were not
 * running" — which is what unwinding the peak's anchor conversion needs, and
 * the only honest way to get it while the override is still in place.
 */
export function repRangeFor(slot, program, { ignorePeak = false } = {}) {
  const st = program?.slots?.[slot.key];
  const tpl = templateOf(program);
  let range = slot.repRange ? [...slot.repRange] : null;
  if (!range) return null;

  // Emphasis re-tuning (p. 228) applies only to the 3-5 @ 82.5-87.5% strength slots.
  const emph = EMPHASIS[program?.emphasis] || EMPHASIS.balanced;
  if (emph.repShift && slot.pctBand && slot.repRange[0] === 3 && slot.repRange[1] === 5) {
    range = [range[0] + emph.repShift, range[1] + emph.repShift];
  }
  // Peaking overrides the strength-day main lifts down to 1-3.
  const override = ignorePeak ? null : program?.peak?.repRangeOverrides?.[slot.key];
  if (override) range = [...override];

  if (st?.extendedRange) {
    const step = slot.repStep || 1;
    range = [range[0] - step, range[1] + step];
    if (range[0] < 1) range[0] = 1;
  }
  return range;
}

/** Reps prescribed for a given week index (1-based) of the loading wave. */
export function repsForWeek(slot, program, week, { ignorePeak = false } = {}) {
  const tpl = templateOf(program);

  if (slot.fixedReps != null) return slot.fixedReps;

  // Advanced blocks: a flat weekly delta off a base.
  if (tpl.model === 'block' && slot.baseReps != null) {
    const r = slot.baseReps + (tpl.weeklyRepDelta || -1) * (week - 1);
    return Math.max(1, r);
  }

  const range = repRangeFor(slot, program, { ignorePeak });
  if (!range) return null;
  const step = slot.repStep || 1;
  return Math.max(range[0], range[1] - step * (week - 1));
}

/** Number of loading weeks the wave needs to walk the whole rep range. */
export function loadingWeeks(program) {
  const tpl = templateOf(program);
  if (tpl.model === 'block') return tpl.cycleWeeks;
  let max = tpl.cycleWeeks;
  for (const day of tpl.days) {
    for (const slot of day.slots) {
      const range = repRangeFor(slot, program);
      if (!range) continue;
      const step = slot.repStep || 1;
      max = Math.max(max, Math.round((range[1] - range[0]) / step) + 1);
    }
  }
  return max;
}

/** Reference %1RM for a slot in a given week. */
export function pctForWeek(slot, program, week) {
  const tpl = templateOf(program);
  const emph = EMPHASIS[program?.emphasis] || EMPHASIS.balanced;

  if (tpl.model === 'block' && slot.pctBase != null) {
    return slot.pctBase + (tpl.weeklyPctDelta || 0) * (week - 1);
  }
  if (slot.pctBase != null) return slot.pctBase;
  if (!slot.pctBand) return null;

  // The band maps onto the wave: lowest % on the highest-rep week.
  const range = repRangeFor(slot, program);
  const weeks = range ? Math.round((range[1] - range[0]) / (slot.repStep || 1)) + 1 : 3;
  let [lo, hi] = slot.pctBand;
  if (emph.pctShift && slot.repRange?.[0] === 3 && slot.repRange?.[1] === 5) {
    lo += emph.pctShift; hi += emph.pctShift;
  }
  if (weeks <= 1) return hi;
  const t = Math.min(1, Math.max(0, (week - 1) / (weeks - 1)));
  return +(lo + (hi - lo) * t).toFixed(2);
}

export function incrementOf(slot, program, units) {
  const st = program?.slots?.[slot.key];
  return incrementFor(slot, units, { small: !!st?.smallIncrement });
}

/* ---- loading grids ---------------------------------------------------- */

/**
 * The rounding options for one exercise: the lifter's bar and plates, plus the
 * grid they have told the app that particular exercise is loaded on.
 *
 * Everything that turns a number into a weight someone walks up to goes through
 * here. Passing the bare profile instead is what produces a pulldown
 * prescription of 74.5 kg on a stack that only stops at 72 and 80.
 */
export function loadOptsFor(state, exerciseId) {
  const p = state?.profile || {};
  const base = { barWeight: p.barWeight, plates: p.plates, microplates: p.microplates };
  const g = exerciseId ? p.loading?.[exerciseId] : null;
  return isLadder(g) ? { ...base, loading: g } : base;
}

/** The same, for a program slot — resolves the exercise the lifter has in it. */
export function loadOptsForSlot(state, slotKey) {
  return loadOptsFor(state, state?.program?.choices?.[slotKey] || null);
}

/**
 * The ramp to a working weight, in weights rather than percentages.
 *
 * The book prints the warm-up as a table of percentages (p. 224) and leaves the
 * arithmetic to the lifter, which means it gets done badly or not at all —
 * standing over a bar with a phone, "70% of 137.5" is three seconds of mental
 * work per rung, six rungs deep, at the exact moment attention is worth most.
 *
 * Three things fall out of computing it instead of printing it:
 *  - every rung is rounded onto *this* exercise's grid, so a pulldown ramps up
 *    its own stack rather than onto weights it does not have;
 *  - rungs that collapse onto the same weight after rounding are dropped, which
 *    a coarse plate set produces constantly near the bottom;
 *  - nothing at or above the working weight is ever called a warm-up.
 */
export function warmupFor(load, reps, loadOpts = {}) {
  if (!(load > 0)) return null;
  const scheme = reps != null && reps <= 5 ? WARMUP.lowRep : WARMUP.highRep;
  const bar = loadOpts.barWeight ?? 20;
  const floor = gridFloor(loadOpts);
  const sets = [];
  for (const w of scheme.sets) {
    // The optional empty-bar set is a fact about a barbell; a weight stack has
    // no such thing and printing one would be nonsense.
    if (w.pct == null) {
      if (!isLadder(loadOpts.loading) && bar < load) sets.push({ reps: w.reps, pct: null, load: bar, label: w.label });
      continue;
    }
    const l = roundToLoadable((load * w.pct) / 100, loadOpts);
    if (l == null || l >= load - 1e-9 || l < floor - 1e-9) continue;
    if (sets.some((x) => Math.abs(x.load - l) < 1e-9)) continue;
    sets.push({ reps: w.reps, pct: w.pct, load: l });
  }
  return sets.length ? { label: scheme.label, sets } : null;
}

/* ---- history ---------------------------------------------------------- */

/**
 * Every completed entry for a slot, oldest first.
 *
 * Loads come back in the profile's current unit regardless of the unit they were
 * logged in. This is what the progression engine reads to decide the next load,
 * so a session recorded in pounds must not be compared against a kilo anchor.
 */
export function slotHistory(state, slotKey) {
  return historyOf(state, (e) => e.slotKey === slotKey);
}

/**
 * Every completed entry for an exercise, in any slot of any program, oldest
 * first — the same shape as `slotHistory`.
 *
 * A slot key belongs to one program, so on the day a lifter switches programs
 * every slot in the new one has an empty past by key. The exercise is what
 * carries across: a lat pulldown is the same lat pulldown in the accumulation
 * block as it was in the four-day program and in the light week between them.
 */
export function exerciseHistory(state, exerciseId) {
  if (!exerciseId) return [];
  return historyOf(state, (e) => e.exerciseId === exerciseId);
}

function historyOf(state, match) {
  const to = state.profile?.units;
  const out = [];
  for (const s of state.sessions) {
    if (s.status !== 'done') continue;
    const from = s.units || to;
    for (const e of s.entries) {
      if (!match(e)) continue;
      // A missed attempt is `done` — it happened, it cost the lifter something,
      // and it belongs in the log. It is not a set, though: there is no rep to
      // estimate from and nothing to compare against a prescription, so it never
      // reaches the progression engine. `missedAttempts` is where it surfaces.
      const logged = (e.sets || [])
        .filter((x) => x.done && !x.failed && x.load > 0 && x.reps > 0)
        .map((x) => (from === to ? x : { ...x, load: convertLoad(x.load, from, to) }));
      if (!logged.length) continue;
      const sets = gradeSets(logged, e);
      out.push({
        sessionId: s.id,
        date: s.date,
        slotKey: e.slotKey,
        templateId: s.templateId || null,
        cycle: s.cycle,
        week: s.week,
        day: s.day,
        phase: s.phase,
        units: to,
        exerciseId: e.exerciseId,
        targetReps: e.targetReps,
        targetRPE: e.targetRPE,
        plannedLoad: from === to ? e.plannedLoad : convertLoad(e.plannedLoad, from, to),
        sets,
        topSet: sets.reduce((a, b) => (b.load > a.load ? b : a), sets[0]),
        firstSet: sets[0],
        best1RM: Math.max(...sets.map((x) => e1RM(x.load, x.reps, x.effRPE) || 0)),
        // The same figure restricted to sets short enough to estimate from, plus
        // the rep count it came off. Callers that are about to prescribe a load
        // need both: an estimate drawn from a set of twelve is only good for
        // prescribing around twelve.
        ...reliableOf(sets, e),
      });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/**
 * Every attempt this lifter loaded and did not complete, newest first.
 *
 * Worth keeping separate from history rather than folding in as a zero-rep set:
 * a miss is evidence about a *weight*, not about a capability, and the two get
 * used for opposite purposes. History answers "what can you do"; this answers
 * "what have you already found out you cannot do today", which is the thing that
 * should stop the app cheerfully suggesting 180 kg again the morning after.
 */
export function missedAttempts(state, { lift = null, since = null } = {}) {
  const to = state.profile?.units;
  const out = [];
  for (const ses of state.sessions || []) {
    if (ses.status !== 'done') continue;
    if (since && ses.date < since) continue;
    const from = ses.units || to;
    for (const e of ses.entries || []) {
      const slotLift = liftOfSlot(state, e.slotKey);
      if (lift && slotLift !== lift) continue;
      for (const set of e.sets || []) {
        if (!set.done || !set.failed || !(set.load > 0)) continue;
        out.push({
          date: ses.date,
          sessionId: ses.id,
          slotKey: e.slotKey,
          exerciseId: e.exerciseId,
          lift: slotLift,
          phase: ses.phase,
          load: from === to ? set.load : convertLoad(set.load, from, to),
          targetReps: e.targetReps ?? null,
        });
      }
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/**
 * Every slot the app has ever prescribed, by key: every program, the peak's two
 * extra days, the test day and the light week after a meet. `program` marks the
 * ones that belong to a training program rather than to a day outside it.
 *
 * The log is written in the keys of whichever program was running, and a lifter
 * can switch programs whenever they like. Looking a key up only in the current
 * template turned every older one anonymous after a switch: a technique-day
 * squat from the four-day stopped counting as easy work, and went back on the
 * public record board as a 165 kg squat against a tested 160. The four- and
 * three-day weeks share keys, and a shared key means the same slot in both, so
 * the first definition found is as good as the second.
 */
const SLOT_REGISTRY = (() => {
  const out = new Map();
  const add = (day, slot, program) => { if (!out.has(slot.key)) out.set(slot.key, { day, slot, program }); };
  for (const tpl of Object.values(TEMPLATES)) for (const d of tpl.days) for (const s of d.slots) add(d, s, true);
  for (const d of Object.values(PEAK_DAYS)) for (const s of d.slots) add(d, s, false);
  for (const s of TEST_DAY.slots) add(TEST_DAY, s, false);
  for (const s of PRACTICE_DAY.slots) add(PRACTICE_DAY, s, false);
  for (const d of POST_MEET.days) for (const s of d.slots) add(d, s, false);
  return out;
})();

/** Where a slot lives — its day and its definition — in the current program first, then anywhere the app has put it. */
function slotContext(state, slotKey) {
  const tpl = templateOf(state.program);
  for (const d of tpl.days) {
    const f = d.slots.find((x) => x.key === slotKey);
    if (f) return { day: d, slot: f };
  }
  return SLOT_REGISTRY.get(slotKey) || null;
}

/**
 * Which competition lift a slot key trains, in any program.
 *
 * Only a slot that is the lift itself. The light week loads its RDLs and pause
 * squats off the lift they vary, but an RDL that does not come up is not a
 * missed deadlift, and it must not hold the deadlift's working max under it.
 */
function liftOfSlot(state, slotKey) {
  const slot = slotContext(state, slotKey)?.slot;
  return slot?.lift && !slot.exercise ? slot.lift : null;
}

/**
 * Every program slot, in every template, that trains `lift` as the lift itself.
 *
 * For reading a lift's history across programs: the strength trend, the
 * milestones and the RPE calibration all used to collect their keys from the
 * current template alone, so a switch to the accumulation block emptied the
 * squat chart of everything logged on the four-day.
 */
export function liftSlotKeys(lift) {
  if (!LIFT_KEYS.has(lift)) {
    const keys = [];
    for (const [key, c] of SLOT_REGISTRY) if (c.program && c.slot.lift === lift) keys.push(key);
    LIFT_KEYS.set(lift, keys);
  }
  return LIFT_KEYS.get(lift);
}
const LIFT_KEYS = new Map();

/** The RPE a slot is actually asked for: a single target, a cap, or the middle of a range. */
export function slotTargetRPE(slot) {
  if (slot?.rpeMax != null) return slot.rpeMax;
  if (slot?.rpe != null) return slot.rpe;
  if (slot?.rpeRange) return (slot.rpeRange[0] + slot.rpeRange[1]) / 2;
  return null;
}

/**
 * At or below this, the program is asking for easy work rather than for an
 * effort. RPE 6 is four or more reps in reserve; the intermediate technique day
 * is written at 5 and the primer at 4, while the lightest thing that is actually
 * trying — the volume day — sits at 7.
 */
export const SUBMAXIMAL_RPE = 6;

/**
 * Work the program prescribes to be easy, and therefore cannot learn anything
 * from.
 *
 * Technique days, primer days, and anything a template flags `technique`. Two
 * things follow, and they are one fact seen from either side:
 *
 *  - **It can never be a stall.** `completeSession` already says exactly this:
 *    the work is "meant to stay submaximal forever", so coming up short of it
 *    means nothing about the lifter.
 *  - **It can never be a max.** A set prescribed at RPE 5 is not a measurement
 *    of what someone can do, for precisely the reason `slotE1RMDetail` already
 *    gives for a deload week and for meet week.
 *
 * The first half was implemented and the second was not, and the gap between
 * them is what broke. See `plannedLoad` and `bestEstimateFor`.
 */
export function isSubmaximalSlot(state, slotKey) {
  const ctx = slotContext(state, slotKey);
  return ctx ? isSubmaximalWork(ctx.day, ctx.slot) : false;
}

const SUBMAXIMAL_ROLES = new Set(['technique', 'primer']);

/** The same question asked with the day and slot already in hand. */
function isSubmaximalWork(day, slot) {
  // The opener day is a technique-adjacent single at RPE 8 seven days out, and
  // it says so itself. It is the one light-looking day that does measure.
  if (day?.countsForMax) return false;
  // A practice single is taken to measure nothing, whatever RPE it went at.
  if (day?.practice) return true;
  if (slot?.technique) return true;
  if (!SUBMAXIMAL_ROLES.has(day?.role)) return false;
  // An accessory that happens to share a day with technique work is not
  // technique work: a row at RPE 7 on day 3 is trying, and it can stall.
  const rpe = slotTargetRPE(slot);
  return rpe != null && rpe <= SUBMAXIMAL_RPE;
}

/**
 * The same sets, each RPE read in the light of the ones that came before it.
 *
 * Fatigue only accumulates inside a session. A set at the same load as an
 * earlier one — or heavier — cannot have been *easier* than that set was, so
 * when one is logged as easier, one of the two ratings is wrong. The earlier one
 * is the one to believe: it was made fresher, against the same bar.
 *
 * This is not hypothetical. A deadlift slot logged `140x3 @5, 150x3 @7,
 * 150x3 @5` and the engine read the third set as the best of the three,
 * estimating a 190.8 kg max eleven days after 180 kg was loaded and missed. The
 * squat in the same session went `130x3 @5, 130x3 @7.5, 120x3 @5`. Taking the
 * maximum across sets does not average that kind of noise out — it selects for
 * it every time, because the mis-rating is always the flattering one.
 *
 * `effRPE` is what every estimate is computed from; `rpe` is left exactly as it
 * was logged. This corrects a reading, it does not rewrite the lifter's log.
 */
export function gradeSets(sets, entry) {
  const fallback = entry?.targetRPE ?? 8;
  const out = [];
  for (const set of sets) {
    let eff = set.rpe ?? fallback;
    for (const prev of out) {
      if (prev.load <= set.load + 1e-9 && prev.effRPE > eff) eff = prev.effRPE;
    }
    out.push({ ...set, effRPE: eff });
  }
  return out;
}

/**
 * The best estimate a session's sets support, and how far it had to reach.
 *
 * `reliable1RM` is taken only from sets at or under RELIABLE_E1RM_REPS. When a
 * slot never goes that low — a leg curl lives at 8-12 — there is no reliable
 * reading to be had, so `soft1RM` comes off the *shortest* set on record rather
 * than the biggest number. The shortest set is the least extrapolated one, and
 * picking the biggest is precisely the mistake that makes a stronger lifter's
 * estimate go down.
 */
function reliableOf(sets, entry) {
  const est = (x) => e1RM(x.load, x.reps, x.effRPE ?? x.rpe ?? entry.targetRPE ?? 8) || 0;
  const good = sets.filter((x) => x.reps <= RELIABLE_E1RM_REPS);
  if (good.length) {
    return {
      reliable1RM: Math.max(...good.map(est)),
      soft1RM: null,
      estimatedFromReps: Math.min(...good.map((x) => x.reps)),
    };
  }
  const shortest = sets.reduce((a, b) => (b.reps < a.reps ? b : a), sets[0]);
  const tied = sets.filter((x) => x.reps === shortest.reps);
  return {
    reliable1RM: null,
    soft1RM: Math.max(...tied.map(est)),
    estimatedFromReps: shortest.reps,
  };
}

/**
 * Most recent usable estimate of a slot's 1RM, with the caveats attached.
 *
 * Returns { value, reliable, fromReps, date } or null.
 *
 * Two exclusions, for the same reason in both cases: the number is about to be
 * turned into a load and put in front of a lifter, so it must not be drawn from
 * data that cannot support it.
 *
 *  - Deload weeks are deliberately light. An estimate from one says nothing
 *    about current capability — the reasoning `trendSummary` already spells out
 *    before dropping them from the progress stats, which applies with more force
 *    here than it does to a chart.
 *  - Sets above RELIABLE_E1RM_REPS estimate high and estimate inconsistently.
 *    Where a slot offers anything shorter, that wins outright; where it never
 *    does, the estimate is returned marked `reliable: false` along with the rep
 *    count behind it, so callers can decline to extrapolate away from it.
 *
 * `since` drops every session dated before it *before* the window is taken, so
 * the window is the last few sessions from that date on rather than the last
 * few overall with the old ones blanked out. `bestEstimateDetail` uses it to
 * let a measured single retire the readings that came before it.
 */
export function slotE1RMDetail(state, slotKey, { lookback = 6, window = 3, since = null } = {}) {
  // Meet week is a taper: its loads were chosen to be light, exactly as a
  // deload's are, so an estimate drawn from one is a reading on the taper rather
  // than on the lifter. The opener day is week 3 and is not excluded by this.
  const hist = slotHistory(state, slotKey)
    .filter((h) => h.phase !== 'deload' && h.phase !== 'meetWeek')
    .filter((h) => !since || h.date >= since)
    .slice(-lookback);
  return estimateFrom(hist, window);
}

/**
 * `slotE1RMDetail` over several slot keys read as one slot: their sessions in
 * the order they were logged, the same exclusions, the same window.
 */
function keysE1RMDetail(state, keys, { lookback = 6, window = 3, since = null } = {}) {
  const hist = historyOf(state, (e) => keys.has(e.slotKey))
    .filter((h) => h.phase !== 'deload' && h.phase !== 'meetWeek')
    .filter((h) => !since || h.date >= since)
    .slice(-lookback);
  return estimateFrom(hist, window);
}

/**
 * The slot keys, in every program, that do the job this slot does: the same
 * lift as the lift itself, on the same kind of day (`slotKind`). The strength-day
 * squat of the accumulation block is `a5_squat`, of the intensification block
 * `i5_squat` and of the four-day week `d3_squat`; read together they are one
 * record of strength-day squats, whichever program was running.
 */
function sameJobKeys(day, slot) {
  const id = `${slot.key}|${slotKind(day, slot)}`;
  if (!SAME_JOB.has(id)) {
    const kind = slotKind(day, slot);
    const keys = new Set([slot.key]);
    for (const [key, c] of SLOT_REGISTRY) {
      if (!c.program || c.slot.lift !== slot.lift || (c.slot.exercise || null) !== (slot.exercise || null)) continue;
      if (slotKind(c.day, c.slot) === kind) keys.add(key);
    }
    SAME_JOB.set(id, keys);
  }
  return SAME_JOB.get(id);
}
const SAME_JOB = new Map();

/**
 * The same estimate for an exercise, from every slot and program it was done in.
 *
 * This is what a variation's suggested weight comes from (`variationSuggestion`).
 * A variation's slot key belongs to one block (`a1_sqvar`, `i1_sqvar`), so by
 * key the first week of every block would have no past; the exercise is what
 * carries across. The light weeks are left out for the reason they are left out
 * of a slot's estimate, and the light week after a meet is one of them.
 */
export function exerciseE1RMDetail(state, exerciseId, { lookback = 6, window = 3 } = {}) {
  const hist = exerciseHistory(state, exerciseId)
    .filter((h) => h.phase !== 'deload' && h.phase !== 'meetWeek' && h.phase !== 'postMeet' && h.phase !== 'practice')
    .slice(-lookback);
  return estimateFrom(hist, window);
}

/** The best of the last `window` sessions in `hist`, preferring a reliable reading. */
function estimateFrom(hist, window) {
  if (!hist.length) return null;
  // Weight recency: take the best of the last few sessions, which smooths a
  // single bad day without letting a stale PR dominate.
  const recent = hist.slice(-window);

  const solid = recent.filter((h) => h.reliable1RM > 0);
  if (solid.length) {
    const pick = solid.reduce((a, b) => (b.reliable1RM > a.reliable1RM ? b : a), solid[0]);
    return { value: pick.reliable1RM, reliable: true, fromReps: pick.estimatedFromReps, date: pick.date };
  }

  // Nothing short enough on record. Take the least extrapolated reading rather
  // than the largest, and say so.
  const soft = recent.filter((h) => h.soft1RM > 0);
  if (!soft.length) return null;
  const pick = soft.reduce((a, b) => (b.estimatedFromReps < a.estimatedFromReps ? b : a), soft[0]);
  return { value: pick.soft1RM, reliable: false, fromReps: pick.estimatedFromReps, date: pick.date };
}

/** Most recent usable estimate of a slot's 1RM. */
export function slotE1RM(state, slotKey, opts) {
  return slotE1RMDetail(state, slotKey, opts)?.value ?? null;
}

/**
 * The most recent session worth showing next to today's prescription.
 *
 * "Last time" is only useful if it is comparable. Straight after a deload the
 * previous session for a slot is two light sets of the wave's lowest reps, and
 * putting that beside week 1 of the next cycle reads as though the lifter has
 * gone backwards. So: prefer the last loading session at the same rep target,
 * fall back to the last loading session, and only fall back to the deload
 * itself when there is nothing else on record.
 *
 * It is found by exercise, not only by slot. A slot key belongs to one program,
 * so the day a lifter switches programs every slot in the new one has an empty
 * past — and the first week of a new block is exactly when "what did I do on
 * this last time" matters most. So the search widens in three steps:
 *
 *  1. this slot, with this exercise in it, since this program started;
 *  2. this exercise in the same kind of slot anywhere — the volume-day bench of
 *     the last block, the technique squat of the four-day (`slotKind`);
 *  3. this exercise anywhere at all.
 *
 * A competition lift only ever compares against the same kind of work: a light
 * week's fives, a test-day single and a meet attempt say nothing about what a
 * strength day should feel like, and an RPE-5 triple is not a strength-day
 * triple. An accessory takes whatever was most recent — its loads are the
 * lifter's own choice, on whatever machine the gym had free, and the last one
 * is the useful one — so it does not prefer an older session at the same reps
 * over last week's.
 *
 * `source` says which step found it: 'slot', 'family' or 'exercise'.
 */
export function lastComparable(state, slotKey, { reps = null, excludeSessionId = null, exerciseId = null } = {}) {
  const program = state.program;
  const exId = exerciseId ?? program?.choices?.[slotKey] ?? null;
  const ctx = slotContext(state, slotKey);
  const prescribed = isCompetitionSlot(ctx?.slot);
  const preferReps = prescribed;
  const notNow = (h) => h.sessionId !== excludeSessionId;
  const sameEx = (h) => !exId || h.exerciseId === exId;

  // 1. This slot, this program.
  const since = program?.startDate || null;
  const own = slotHistory(state, slotKey).filter((h) => notNow(h) && sameEx(h) && (!since || h.date >= since));
  const mine = pickComparable(own, reps, preferReps);
  if (mine) return { ...mine, source: 'slot' };
  if (!exId) return null;

  // 2 and 3. The same exercise somewhere else.
  const easy = ctx ? isSubmaximalWork(ctx.day, ctx.slot) : false;
  const kind = ctx ? slotKind(ctx.day, ctx.slot) : null;
  const elsewhere = exerciseHistory(state, exId).filter((h) => {
    if (!notNow(h)) return false;
    const c = SLOT_REGISTRY.get(h.slotKey);
    if (!prescribed) return true;
    // Training against training: no test day, no light week, no meet.
    if (!c?.program || h.phase === 'meetWeek' || h.phase === 'test' || h.phase === 'postMeet') return false;
    return isSubmaximalWork(c.day, c.slot) === easy;
  });
  const family = kind ? elsewhere.filter((h) => {
    const c = SLOT_REGISTRY.get(h.slotKey);
    return !!c && slotKind(c.day, c.slot) === kind;
  }) : [];
  const near = pickComparable(family, reps, preferReps);
  if (near) return { ...near, source: 'family' };
  const any = pickComparable(elsewhere, reps, preferReps);
  return any ? { ...any, source: 'exercise' } : null;
}

/** The comparable pick within one set of candidates: the newest loading session, at today's reps if asked. */
function pickComparable(hist, reps, preferReps = true) {
  if (!hist.length) return null;
  const loading = hist.filter((h) => h.phase !== 'deload');
  const sameReps = !preferReps || reps == null ? [] : loading.filter((h) => h.targetReps === reps);
  const pick = sameReps[sameReps.length - 1] || loading[loading.length - 1] || hist[hist.length - 1];
  return pick ? { ...pick, matchedReps: sameReps.length > 0 } : null;
}

/**
 * What a slot is for, in terms that survive a change of program: the movement
 * it trains and the kind of day it is trained on. Work written to be easy is
 * one kind wherever it sits, which is what lets the three-day week's folded-in
 * technique squat match the four-day's technique day.
 */
function slotKind(day, slot) {
  return `${slot.slotType}|${isSubmaximalWork(day, slot) ? 'easy' : slot.backoff ? 'backoff' : day?.role || ''}`;
}

/**
 * What to put in the load box of a slot with no prescription: where the lifter
 * finished last time. The last set rather than the first, because a lifter who
 * worked up across the sets ended on the weight they would start from now, and
 * one who had to drop ended on the weight they could actually do.
 */
export function lastLoadOf(lastTime) {
  const sets = lastTime?.sets || [];
  return sets.length ? sets[sets.length - 1].load : null;
}

/* ---- records ---------------------------------------------------------- */

/**
 * One logged session of a slot as a scheme: how many sets, of how many reps, at
 * what weight. Null when it is not one.
 *
 * A record only counts against the same work. With fewer sets or fewer reps the
 * lifter would simply have taken a heavier bar, so three triples, three fives
 * and two triples are three separate records. The weight is the lightest set's,
 * the one every set reached: 82.5, 80, 80 is three triples at 80.
 *
 * The reps are the ones every set got. Sets that disagree still make a scheme
 * when every one of them reached the session's own rep target — an extra rep on
 * one triple does not stop it being three triples — and otherwise make none:
 * 5, 5, 3 is neither three fives nor three triples.
 *
 * Missed attempts are already gone (`slotHistory` drops them), so a triple that
 * did not go up leaves the session a set short rather than a set lighter.
 */
export function schemeOf(h) {
  const sets = h?.sets || [];
  if (!sets.length) return null;
  const reps = sets.map((x) => x.reps);
  const lo = Math.min(...reps);
  const target = h.targetReps > 0 ? h.targetReps : null;
  const r = lo === Math.max(...reps) ? lo : target != null && lo >= target ? target : null;
  if (!(r > 0)) return null;
  return { sets: sets.length, reps: r, load: Math.min(...sets.map((x) => x.load)) };
}

/**
 * The lightest weight this exercise can be loaded to that is heavier than
 * `load`: what beating it takes on this bar, rack or stack.
 */
export function nextLoadAbove(load, loadOpts = {}) {
  if (!(load > 0)) return null;
  const step = loadStep(loadOpts) || 2.5;
  const plus = +(load + step).toFixed(3);
  // Under the bar the grid has nothing to say (dumbbells logged on a barbell
  // profile), so the next weight is one step more.
  if (load < gridFloor(loadOpts) - 1e-9) return plus;
  let next = roundToLoadable(load, loadOpts);
  for (let i = 0; i < 3 && !(next > load + 1e-9); i++) next = roundToLoadable(next + step, loadOpts);
  return next > load + 1e-9 ? next : plus;
}

/**
 * The next weight up from one the lifter picked for themselves, on a slot the
 * app gives no weight (`lastTimeSlot`). On the grid it is the next loadable
 * weight. Off it, the weight came from a machine or a dumbbell rack the app has
 * not been told about (Settings › Equipment), so rounding onto the grid means
 * nothing: 72 on a stack would come out "a step up" at 72.5. One step more
 * instead, and `onGrid` false so a card can say the machine may step otherwise.
 */
export function stepAbove(load, loadOpts = {}) {
  if (!(load > 0)) return { next: null, onGrid: true };
  const onGrid = isLadder(loadOpts?.loading) || Math.abs(roundToLoadable(load, loadOpts) - load) < 1e-6;
  return { onGrid, next: onGrid ? nextLoadAbove(load, loadOpts) : +(load + (loadStep(loadOpts) || 2.5)).toFixed(3) };
}

/** The mean RPE a session's sets were logged at, or null when none were. */
function meanRPE(sets) {
  const r = sets.map((x) => x.rpe).filter((x) => x != null);
  return r.length ? r.reduce((a, b) => a + b, 0) / r.length : null;
}

/**
 * The sessions a lift card's record and rows are drawn from: this day's work on
 * this exercise, wherever it was logged.
 *
 * The same reach as `lastComparable`, without its narrowing to one pick. A main
 * lift's record belongs to its day: the strength day's squat triples at RPE 8
 * and the technique day's at RPE 5 are the same sets and reps of the same lift,
 * and the first is no number for the second to chase. So a competition slot
 * takes its own sessions and the same exercise in the same kind of slot
 * (`slotKind`) in any program, so the record survives a change of program, and
 * never a test day, a light week or a meet. Anything else follows the exercise
 * anywhere, as its last time does: its loads are the lifter's own, and three
 * sets of eight on it are three sets of eight whichever day they fell on. A swap
 * starts a new history either way: a front squat's best is not a back squat's.
 */
function recordPool(state, slotKey, exId, excludeSessionId) {
  const notNow = (h) => h.sessionId !== excludeSessionId;
  if (!exId) return slotHistory(state, slotKey).filter(notNow);
  const all = exerciseHistory(state, exId).filter(notNow);
  const ctx = slotContext(state, slotKey);
  if (!isCompetitionSlot(ctx?.slot)) return all;
  const kind = slotKind(ctx.day, ctx.slot);
  return all.filter((h) => {
    if (h.slotKey === slotKey) return true;
    const c = SLOT_REGISTRY.get(h.slotKey);
    if (!c?.program || h.phase === 'meetWeek' || h.phase === 'test' || h.phase === 'postMeet') return false;
    return slotKind(c.day, c.slot) === kind;
  });
}

/**
 * A lift's past for its card (`recordPool`): the sessions newest first, the
 * best of them at `sets` × `reps`, and the weight that would beat it.
 *
 * The record is the heaviest. Between equal weights it is the one logged easier
 * (80 at RPE 7 says more about the next attempt than 80 at 9), then the newer.
 *
 * Returns null when there is no history on this exercise; otherwise
 * `{ rows, pr, next }`, every row carrying its `scheme`, and `pr` and `next`
 * null when nothing logged matches the scheme asked about.
 */
export function liftRecord(state, slotKey, { exerciseId = null, sets = null, reps = null, excludeSessionId = null } = {}) {
  const ex = exerciseId || state.program?.choices?.[slotKey] || null;
  const rows = recordPool(state, slotKey, ex, excludeSessionId)
    .map((h) => ({ ...h, scheme: schemeOf(h), rpeMean: meanRPE(h.sets) }))
    .reverse();
  if (!rows.length) return null;

  let pr = null;
  if (sets > 0 && reps > 0) {
    for (const h of rows) {
      const s = h.scheme;
      if (!s || s.sets !== sets || s.reps !== reps) continue;
      const heavier = !pr || s.load > pr.scheme.load + 1e-9;
      const easier = pr && Math.abs(s.load - pr.scheme.load) <= 1e-9
        && h.rpeMean != null && (pr.rpeMean == null || h.rpeMean < pr.rpeMean - 1e-9);
      if (heavier || easier) pr = h;
    }
  }
  // A competition lift's next weight is the next one the plates make; an off-grid
  // record there is a unit conversion, and the grid is right about it. Anything
  // else steps up the way its weight to aim for does (`stepAbove`), so the card
  // never says "aim for 72" beside a next PR of 72.5 on a machine that has no 72.5.
  const opts = loadOptsFor(state, ex);
  const next = !pr ? null
    : isCompetitionSlot(slotContext(state, slotKey)?.slot) ? nextLoadAbove(pr.scheme.load, opts)
    : stepAbove(pr.scheme.load, opts).next;
  return { rows, pr, next };
}

/**
 * Whether a card should name a weight to beat.
 *
 * Only where the day is there to be pushed. Technique and primer work is written
 * to stay easy (`isSubmaximalSlot`); a deload, the meet week's taper, the
 * high-rep week and the week after a meet are light on purpose; and an opener is
 * a rehearsal at a weight chosen in advance. A number to beat on any of those is
 * an invitation to undo the day. The record itself is still shown there.
 */
export function chasesPR(state, resolved, slot) {
  if (!resolved || !slot || slot.timed) return false;
  if (resolved.isTest || resolved.isPractice || resolved.isMeet || resolved.isPostMeet || resolved.isPainWeek) return false;
  if (resolved.isDeload || slot.slotDeload) return false;
  // Peak weeks 1 and 2, and the mains that keep climbing in week 3, are loading.
  if (resolved.peakKind && resolved.peakKind !== 'load' && resolved.peakKind !== 'week3') return false;
  return !isSubmaximalSlot(state, slot.slotKey);
}

/* ---- max testing ------------------------------------------------------ */

/**
 * The date of the newest completed test-day or opener single on a lift, or
 * null — from the same history the estimate itself reads, so a session only
 * counts if it left a rep `slotE1RMDetail` could have estimated from. Readings
 * older than it are superseded by it (see `bestEstimateDetail`).
 */
function measuredSingleSince(state, singleKeys) {
  let since = null;
  for (const key of singleKeys) {
    for (const h of slotHistory(state, key)) {
      if (h.phase === 'deload' || h.phase === 'meetWeek' || !(h.reliable1RM > 0)) continue;
      if (!since || h.date > since) since = h.date;
    }
  }
  return since;
}

/** `measuredSingleSince` for a lift, for callers outside `bestEstimateDetail`. */
export function singleSinceFor(state, lift) {
  if (!lift) return null;
  return measuredSingleSince(state, [
    ...TEST_DAY.slots.filter((x) => x.lift === lift).map((x) => x.key),
    ...Object.values(PEAK_DAYS)
      .filter((d) => d.countsForMax)
      .flatMap((d) => d.slots.filter((x) => x.lift === lift).map((x) => x.key)),
  ]);
}

/**
 * The best estimate a competition lift's *measuring* work supports.
 *
 * A lift is trained in more than one place — the squat appears on the technique
 * day and the strength day — and only some of those places can measure it.
 * The strength day is the one that knows what you can actually do; the technique
 * day was written to be easy, so what it says about the lifter is whatever the
 * RPE guess says, divided by a number close to 0.78. See `isSubmaximalSlot`.
 *
 * **A logged single retires the readings older than it.** Peak week 3's opener
 * practice counts for the same reason a test day does — it is a real single,
 * taken to a real RPE, seven days out. The primer is not in this list: RPE 4 by
 * prescription, it says nothing about what the lifter can do.
 *
 * This used to be written as "a logged single beats any estimate drawn from a
 * triple" and then implemented as "the biggest reliable number wins", which is
 * not the same rule. The window is three sessions per slot, so a strength-day
 * triple from five weeks ago was still in it — 135 x 3 called RPE 8 on 22 August
 * reads 156.4 — and it outranked the 150 the lifter squatted on a test day on
 * 10 September, eighteen days *later*, for no better reason than being bigger.
 * That is the flattering-estimate problem again: the triple's number is an RPE
 * call read off a table, the single's is a bar that went up, and the older of
 * the two was winning.
 *
 * So the rule is applied as it was written, and no wider. The newest measured
 * single sets a date; every reading from before that date is set aside, in the
 * test-day and opener slots as much as the training ones, because a newer
 * measurement of the same lift is what supersedes an old one. Readings from on
 * or after that date still compete on value, the same way as before: a lifter
 * who tests at 150 and then triples 130 at RPE 8 a fortnight later has trained
 * since, and the newer triple is allowed to say so.
 *
 * **A block switch does not reset the record.** Each measuring slot is read
 * together with the slots that do the same job in the other programs
 * (`sameJobKeys`), so the accumulation block's strength-day squat starts from
 * the intensification block's strength-day squats, not from whatever it last
 * saw itself. Reading the current template's keys alone sent the estimate back
 * to the block before last on every switch — and on the first switch, with
 * nothing under the new keys yet, to no estimate at all. Within one program
 * nothing changes: no template has two measuring slots of the same kind for a
 * lift, and once the new block has logged its own window the old one is out of
 * it.
 */
export function bestEstimateDetail(state, lift) {
  const tpl = templateOf(state.program);
  // A reliable reading beats an unreliable one outright, however big the
  // unreliable one is — that is the whole point of the distinction.
  const better = (d, than) => !than || (d.reliable && !than.reliable)
    || (d.reliable === than.reliable && d.value > than.value);

  const training = [];
  for (const d of tpl.days) {
    for (const slot of d.slots) {
      if (slot.lift !== lift || isSubmaximalWork(d, slot)) continue;
      training.push(sameJobKeys(d, slot));
    }
  }
  const singleKeys = [
    ...TEST_DAY.slots.filter((x) => x.lift === lift).map((x) => x.key),
    ...Object.values(PEAK_DAYS)
      .filter((d) => d.countsForMax)
      .flatMap((d) => d.slots.filter((x) => x.lift === lift).map((x) => x.key)),
  ];

  const since = measuredSingleSince(state, singleKeys);

  let best = null;
  const readings = [
    ...training.map((keys) => keysE1RMDetail(state, keys, { since })),
    ...singleKeys.map((key) => slotE1RMDetail(state, key, { since })),
  ];
  for (const d of readings) if (d?.value && better(d, best)) best = d;
  return best;
}

/** The estimate alone, without the reconciliation `workingMaxDetail` does. */
export function bestEstimateFor(state, lift) {
  return bestEstimateDetail(state, lift)?.value ?? null;
}

/**
 * How long a missed attempt stands as evidence about a weight.
 *
 * Three weeks is roughly a mesocycle: long enough that the app is not handing
 * back a weight the lifter has just failed, short enough that it is not still
 * holding it against them after a whole cycle of training.
 */
export const MISS_MEMORY_DAYS = 21;

/**
 * Which recorded maxes count as observations rather than as estimates.
 *
 * `tested` is written by a logged test day or meet; `entered` is the lifter
 * saying, at onboarding, that they know this number because they have done it.
 * `estimated` is an e1RM — the app's or theirs — and is not in the same class.
 */
const MEASURED_MAX = new Set(['tested', 'entered']);

/**
 * How fast this lift moves, in the program's own opinion, per week.
 *
 * Exported because it is also the honest answer to "can I get there from
 * here": a goal that needs more than this per week needs more than the program
 * is offering, and `goalPace` says so rather than quietly hoping.
 */
export function driftPerWeek(state, lift) {
  const tpl = templateOf(state.program);
  let slot = null;
  for (const d of tpl.days) {
    for (const x of d.slots) {
      if (x.lift !== lift || isSubmaximalWork(d, x)) continue;
      if (d.role === 'strength' && x.role === 'main') slot = slot || x;
    }
  }
  if (!slot) return 0;
  // One weekly increment per completed cycle at a matched rep target — which is
  // not a guess, it is literally what `startNextCycle` adds and what the engine
  // test pins: "one cycle = +5 kg at the same rep target".
  return incrementOf(slot, state.program, state.profile.units) / Math.max(1, loadingWeeks(state.program));
}

/** Every completed set on a lift, across every slot in every program that trains it. */
function completedOn(state, lift) {
  const keys = new Set();
  for (const [key, c] of SLOT_REGISTRY) if (c.slot.lift === lift && !c.slot.exercise) keys.add(key);
  for (const d of templateOf(state.program).days) for (const s of d.slots) if (s.lift === lift) keys.add(s.key);
  const out = [];
  for (const h of historyOf(state, (e) => keys.has(e.slotKey))) for (const set of h.sets) out.push({ ...set, date: h.date });
  return out;
}

/**
 * The max every prescription is built from — and the one number in this app
 * that is not allowed to flatter the lifter.
 *
 * `bestEstimateFor` is an extrapolation: it takes a set of three and a rating
 * out of ten and reads a one-rep max off a table. That is fine for a trend line
 * and dangerous as a prescription, because the errors are not symmetric. Every
 * way an RPE can be wrong in the lifter's favour — calling a hard triple RPE 5,
 * a good day, warming into the third set — raises the estimate; the raised
 * estimate then picks the next load; and that load is graded on the same
 * optimistic scale. Nothing inside that loop ever pushes back on it.
 *
 * Two things from outside it do push back, and both are already on record:
 *
 *  - **A tested max.** A weight that went up under a measured attempt — logged
 *    on a test day, or stated by the lifter as something they have actually
 *    done. It is the only figure here that was observed rather than inferred, so
 *    it sets the ceiling: the working max may pass it, but only by as much as
 *    the program itself claims this lift can gain in the time since, which is
 *    one weekly increment per cycle. A figure the app or the lifter *estimated*
 *    is a starting point and not a ceiling — it is the same kind of guess as the
 *    number it would be constraining, and freezing one guess behind another is
 *    how a lifter who never runs a test day stops being able to progress at all.
 *
 *  - **A missed attempt.** A bar that was loaded and did not move is proof of the
 *    opposite kind, and it outranks any estimate: you cannot have a 190.8 kg max
 *    eleven days after failing 180. `milestones` already refuses to call a
 *    recently-missed weight "in range", and says why at length; this applies the
 *    same finding to the number that chooses the loads. A miss stops counting
 *    once it expires, or once the lifter completes a rep at that weight or more
 *    — that is the difference between a bad day and a wall.
 *
 * Returns { value, basis, estimate, reliable, tested, recorded, ceiling, cappedBy }
 * or null — `value` is the figure to prescribe from and `basis` says which of
 * the three arguments above won.
 */
export function workingMaxDetail(state, lift, { today = todayISO() } = {}) {
  const est = bestEstimateDetail(state, lift);
  const rec = state.maxes?.[lift];
  const known = rec?.value > 0 ? { ...rec, value: Number(rec.value) } : null;
  // Only a measured attempt with a date on it can act as a ceiling: without the
  // date there is no elapsed time to allow progress over, and a value that was
  // itself estimated has no more authority than the estimate it would be capping.
  const tested = known && known.date && MEASURED_MAX.has(known.source) ? known : null;
  if (!est && !known) return null;

  // An estimate drawn from a set too long to estimate from does not get to
  // overrule a measured attempt. `slotE1RMDetail` already marks those `soft` and
  // explains why; a nine-rep bench read as a 1RM is a reading on the lifter's
  // endurance, and it has no business moving the number that picks their singles.
  const usable = est && (est.reliable || !tested) ? est.value : null;

  let value = usable ?? known.value;
  let basis = usable ? 'estimate' : 'tested';
  let ceiling = null;

  if (tested) {
    const weeks = tested.date ? Math.max(0, -daysUntil(tested.date, today)) / 7 : 0;
    ceiling = tested.value + driftPerWeek(state, lift) * weeks;
    if (value > ceiling) { value = ceiling; basis = 'tested'; }
  }

  // The lowest recent miss that the lifter has not since answered with a rep.
  let cappedBy = null;
  const step = state.profile?.units === 'lb' ? 5 : 2.5;
  for (const miss of standingMisses(state, lift, { today })) {
    const cap = miss.load - step;
    if (cap < value) { value = cap; basis = 'miss'; cappedBy = miss; }
  }

  return { value: +value.toFixed(2), basis, estimate: est?.value ?? null, reliable: !!est?.reliable,
           tested, recorded: known, ceiling, cappedBy };
}

/**
 * Misses that still count as evidence about a weight: recent enough to remember
 * (`MISS_MEMORY_DAYS`), and not since answered by a completed rep at that load
 * or more. Newest first.
 *
 * One definition, used both by the working max — which holds itself under these
 * — and by `goalPace`, which will not call a goal "already yours" while one of
 * them sits at or above it.
 */
function standingMisses(state, lift, { today = todayISO() } = {}) {
  const recent = missedAttempts(state, { lift }).filter((m) => -daysUntil(m.date, today) <= MISS_MEMORY_DAYS);
  if (!recent.length) return [];
  const completed = completedOn(state, lift);
  return recent.filter((miss) => !completed.some((x) => x.date > miss.date && x.load >= miss.load - 1e-9));
}

/**
 * The max that easy work and meet attempts are built from: the lower of the
 * app's working max and the max the lifter has recorded, whatever its source.
 *
 * `workingMaxDetail` is the right number for a heavy day and the wrong one for
 * an easy one, and the reason is where the RPE calls it rests on were made. On a
 * strength day the first set lands at RPE 8 or 9, close enough to failure that
 * lifters rate it accurately (Zourdos et al. 2016, JSCR 30(1); 2021, JSCR
 * 35(S1)), and the day autoregulates from that set anyway — a load that comes
 * out a notch heavy is corrected by the set that follows it. A technique day is
 * written at RPE 5, "4-6 reps shy of failure" (Helms, Pyramid Training v2,
 * p. 242), which is exactly where calls are least reliable and where nothing on
 * the day pushes back: an RPE-5 triple is completable at almost any load, so it
 * never fails, and it never tells the app it was wrong. The book's answer is to
 * use %1RM alongside RPE rather than instead of it (pp. 65-66, 217), and a
 * percentage is only as good as the max it is a percentage *of*.
 *
 * So where being wrong costs something in one direction only, the app picks the
 * direction that is free. An easy day that comes out a little light costs
 * nothing; one that comes out heavy costs fatigue, in the one block where
 * fatigue decides the meet. The same asymmetry holds for an opener. And it
 * closes a hole that was not hypothetical: a lifter who *lowered* their own
 * deadlift in Settings, from 181 to 175.7, was answered by the app dropping the
 * figure it had been treating as a ceiling and prescribing from a higher
 * estimate instead. Lowering your own number must never make the app heavier.
 *
 * No drift is added to the recorded figure. Easy work does not chase growth —
 * it is not trying to progress, it is trying to stay easy — so it moves when a
 * new max is recorded, on a test day or in Settings, and not because a week
 * went by. Heavy days keep the working max and carry on progressing off it.
 *
 * But a record only binds while it is recent: `RECORD_BINDS_DAYS` from its own
 * date, and never when it has no date. A number the lifter wrote down is the
 * best evidence there is in the weeks after they wrote it, and a stale one is
 * not evidence of anything — a lifter who tested 140 in January and has
 * trained honestly since would otherwise open a meet in April off January,
 * fifteen kilos light, with every heavy card warning them and the coach
 * calling their calls light. Once the record ages out this returns the
 * working max exactly, ceiling and all, as though it had never been consulted.
 *
 * Returns the working detail, with `working` (the working value) added; when the
 * recorded max is the lower of the two, `value` is the recorded figure and
 * `basis` is 'recorded'. `recorded` stays what `workingMaxDetail` puts there —
 * the record itself, with its date and source.
 */
export function easyMaxDetail(state, lift, { today = todayISO() } = {}) {
  return easyFromWorking(state, lift, workingMaxDetail(state, lift, { today }), today);
}

/**
 * How long a max the lifter recorded holds the easy max, the attempts and the
 * heavy-card check down, counted from the record's own date.
 *
 * Six weeks is long enough to carry a max recorded before a peak through to the
 * meet it was recorded for — the book's peak is four weeks (Helms, Pyramid
 * Training v2, p. 245) and the test sits a week or two before it — and short
 * enough that a lifter who has trained a whole cycle since is not held to it.
 * The window deliberately does not grow the record by the program's weekly
 * rate while it binds: over a taper that allowance reaches the flattering
 * estimate by meet week, which is exactly the day it must not.
 */
export const RECORD_BINDS_DAYS = 42;

/** Whether the lifter's record for `lift` is recent enough to bind. Undated records never do. */
function recordBinds(state, lift, today = todayISO()) {
  const rec = state?.maxes?.[lift];
  if (!(Number(rec?.value) > 0) || !rec.date) return false;
  const age = -daysUntil(rec.date, today);
  return age != null && Number.isFinite(age) && age <= RECORD_BINDS_DAYS;
}

/** `easyMaxDetail` with the working max already in hand, so a caller resolving a whole day computes it once. */
function easyFromWorking(state, lift, working, today = todayISO()) {
  if (!working) return null;
  const recorded = Number(state?.maxes?.[lift]?.value);
  if (recorded > 0 && recorded < working.value - 1e-9 && recordBinds(state, lift, today)) {
    return { ...working, value: recorded, basis: 'recorded', working: working.value };
  }
  return { ...working, working: working.value };
}

/**
 * The best current figure for a competition lift, honest about what it rests on.
 *
 * Every load and every attempt in the app is built from this. See
 * `workingMaxDetail` for why it is not simply the largest estimate on record.
 */
export function bestMaxFor(state, lift) {
  return workingMaxDetail(state, lift)?.value ?? null;
}

/**
 * Where a working max came from, as a phrase that fits inside the note under a
 * load — because a lifter who is handed a number is owed the reason for it, and
 * because the reason is the only way they can tell the app it is wrong.
 */
export function maxBasisLabel(detail, lift) {
  if (!detail) return null;
  // A max is an estimate rather than something anyone loads, so it is shown to a
  // tenth and is not snapped to the plate grid.
  const v = String(Math.round((Number(detail.value) + 1e-9) * 10) / 10);
  // Dates in the same form as every other date on the screen (`fmtDate`), not
  // as ISO — this phrase sits in a paragraph next to "Oct 16" and "Sep 8".
  if (detail.basis === 'miss') {
    return `your ${lift} max, ${v} — held under the ${fmtLoadBare(detail.cappedBy.load)} you loaded and missed on ${fmtDate(detail.cappedBy.date)}`;
  }
  if (detail.basis === 'tested') {
    return `your tested ${lift} max, ${v}${detail.tested?.date ? ` from ${fmtDate(detail.tested.date)}` : ''}`;
  }
  // From `easyMaxDetail`: the lifter's own number, lower than the app's.
  if (detail.basis === 'recorded') {
    return `the ${lift} max you recorded, ${v}${detail.recorded?.date ? ` on ${fmtDate(detail.recorded.date)}` : ''}`;
  }
  return `your ${lift} max, ${v}, estimated from your recent sets`;
}

/* ---- the lifter's own numbers ----------------------------------------- */

/** The lowest RPE the Update maxes sheet offers; a set called lighter is too far from failure to read a max off. */
const MAX_SHEET_MIN_RPE = 7;

/**
 * What the Update maxes sheet shows for one lift before anything is typed:
 * `{ load, reps, rpe, touched: false }`.
 *
 * The sheet shows the set a max came from and the estimate that set implies,
 * so the prefill has to imply the max that is actually on file. It did not. A
 * record with no set behind it — a known max typed in at onboarding, or one
 * written before `fromLoad` existed — was prefilled as its value "× 3 @ RPE 9",
 * which reads a 150 kg squat as 168.2; and because the sheet saved every lift
 * whether or not it had been touched, opening it and pressing Save raised a max
 * nobody had changed by eighteen kilos.
 *
 * So the set on file is used only when it reproduces the value on file, and
 * otherwise the value itself is shown as a single at RPE 10 — the one set whose
 * estimate *is* its load. A record that has neither gets the book's preferred
 * test shape, a triple at RPE 9, for the lifter to fill in.
 */
export function maxDraftFor(record) {
  const m = record || {};
  const value = Number(m.value) > 0 ? Number(m.value) : null;
  const load = Number(m.fromLoad) > 0 ? Number(m.fromLoad) : null;
  if (load != null) {
    const reps = Number(m.reps) >= 1 ? Math.round(Number(m.reps)) : 1;
    const rpe = m.fromRPE != null && Number.isFinite(Number(m.fromRPE)) ? normalizeRPE(m.fromRPE) : 10;
    const est = e1RM(load, reps, rpe);
    const agrees = value == null || (est && Math.abs(Math.round(est * 10) / 10 - value) < 0.051);
    if (agrees && rpe >= MAX_SHEET_MIN_RPE) return { load, reps, rpe, touched: false };
  }
  if (value != null) return { load: value, reps: 1, rpe: 10, touched: false };
  return { load: '', reps: 3, rpe: 9, touched: false };
}

/**
 * Save what the lifter typed into Update maxes. Mutates `state`, so call it
 * inside `store.update`. `drafts[lift]` is `{ load, reps, rpe, touched }`;
 * returns `[{ lift, value, source }]` for the lifts it rewrote.
 *
 * Two rules, and both are the lifter's number being taken at its word.
 *
 *  - **Only a lift the lifter touched is rewritten.** The sheet used to save all
 *    three, each stamped `estimated` and dated today. Lowering one deadlift
 *    therefore also demoted a squat tested three days earlier from a measured
 *    max to a guess, which lifted the ceiling off it, and the app went back to
 *    prescribing from a higher RPE-derived estimate: a lifter who took his own
 *    numbers *down* on 10 and 13 September was handed heavier easy days for
 *    it. An untouched lift keeps its record exactly — value, date and source.
 *
 *  - **A single at RPE 10 is saved as `entered`.** That is a weight the lifter
 *    has done, which is precisely what `MEASURED_MAX` means by the word — "they
 *    know this number because they have done it" — so it acts as a ceiling on
 *    the working max from today. So is a measured max the lifter *lowers*,
 *    whatever set they lower it with: that is their number overruling a
 *    measurement downward, and demoting it to an estimate would lift the
 *    ceiling it was put there to be. Anything else is an estimate off a table,
 *    the same kind of number the app makes itself, and is saved as one.
 *
 * One case sits between the two. A lift whose boxes were edited and then put
 * back to exactly what the sheet prefilled is the set already on file; saving
 * it is a statement about that set, not a new one. If the record is already a
 * measurement it is left alone: rewriting it would re-date it, and a tested
 * triple would come back as an estimate — the demotion this function exists to
 * stop — over an edit the lifter undid. If it is an estimate, the save goes
 * through, because that is how a lifter whose 150 was filed as a guess says
 * "I did this one": the same single at RPE 10, saved on purpose, is `entered`.
 */
export function applyMaxUpdate(state, drafts, { today = todayISO() } = {}) {
  const changed = [];
  if (!state.maxes) state.maxes = {};
  for (const lift of ['squat', 'bench', 'deadlift']) {
    const d = drafts?.[lift];
    if (!d?.touched) continue;
    const load = parseNum(d.load);
    const repsIn = parseNum(d.reps);
    const reps = repsIn >= 1 ? Math.round(repsIn) : 1;
    const rpeIn = parseNum(d.rpe);
    const rpe = rpeIn == null ? 10 : normalizeRPE(rpeIn);
    const est = load > 0 ? e1RM(load, reps, rpe) : null;
    if (!est) continue;
    const onFile = state.maxes[lift];
    const prefill = onFile?.value > 0 && MEASURED_MAX.has(onFile.source) ? maxDraftFor(onFile) : null;
    if (prefill && Math.abs(parseNum(prefill.load) - load) < 1e-9 && prefill.reps === reps && prefill.rpe === rpe) continue;
    const value = Math.round(est * 10) / 10;
    // Taking a measured max *down* is the lifter overruling a measurement with
    // their own, lower number, and it keeps the measurement's authority: saved
    // as an estimate it would stop being a ceiling, and the working max would
    // climb back to the RPE-built figure the lifter was correcting.
    const lowered = MEASURED_MAX.has(onFile?.source) && value < Number(onFile.value) - 1e-9;
    const source = (reps === 1 && rpe === 10) || lowered ? 'entered' : 'estimated';
    state.maxes[lift] = { value, date: today, source, reps, fromLoad: load, fromRPE: rpe };
    changed.push({ lift, value, source });
  }
  return changed;
}

/**
 * Opener, second and third for one lift, plus the ramp to get there.
 *
 * The book's rule, made literal: "open with your current 3RM, do your current
 * 2RM as a second attempt, and then go for the next incremental personal
 * record" (Helms, Pyramid Training v2, p. 141). Openers and seconds come off
 * the RPE table rather than off flat percentages — a weight you could triple
 * *is* your opener, and the table already knows what that is relative to a
 * max. The third is the next thing you have not done: one increment past the
 * max, because a PR attempt that is not a PR is a wasted attempt.
 *
 * The max is `easyMaxDetail`'s — the lower of the working max and the one the
 * lifter recorded — and not the working max on its own. The rule is stated
 * against a *personal record*, which is a number the lifter has, not one the
 * app has inferred; and the loss is as lopsided here as it is on an easy day.
 * An opener a notch light is a free first lift and a total on the board. An
 * opener a notch heavy is the attempt the whole meet stands on, at a weight
 * the app got by believing an RPE call: a working max of 185 read off a
 * five-rep set at "RPE 8" opened a lifter at 170 — his best-ever pull — with a
 * recorded max of 175.7 and a miss at 180 the month before.
 *
 * Every number is rounded onto the lifter's own plate grid. These are loads
 * someone walks up to a bar and lifts; a figure they cannot load is not an
 * attempt, it is a suggestion.
 *
 * `test` is a test day, and there the third is different. On a test day the
 * lifter is alone with the plan — meet day has the board and `attemptAdvice`
 * re-pricing the third off how the second moved; a test day has neither — and
 * the whole reason for the day is to find out whether the recorded max is still
 * true. A third one increment past the recorded max can only ever re-measure
 * it: a lifter whose recorded 175.7 is stale by ten kilos would be handed a
 * third they could double, and the test would come back "175.7, confirmed".
 * So when the working max is the higher of the two, the third moves one more
 * increment toward it — and only one. The working max is built from RPE calls,
 * and for a lifter whose calls run light it is exactly the number that must not
 * set a weight unchecked: taken whole it put a 187.5 third after a 167.5 second,
 * seven and a half kilos past a 180 he had missed. One step keeps the third a
 * real PR attempt past the recorded max without making the second meaningless
 * as a test of it. The opener and second stay on the conservative base — they
 * are the attempts the day stands on. The note under the third says to take it
 * only if the second moved. `thirdFrom` says which max nudged it, when one did.
 */
export function attemptsFor(state, lift, { max = null, platform = true, test = false } = {}) {
  const est = max ?? easyMaxDetail(state, lift)?.value ?? null;
  if (!est) return null;
  const opts = {
    barWeight: state.profile.barWeight,
    plates: state.profile.plates,
    microplates: state.profile.microplates,
  };
  // Where is this weight going to be loaded?
  //
  // On the platform the answer is the meet's plates, whose smallest change is
  // 2.5 kg (5 lb) in every federation not handling a record attempt — so a
  // lifter with microplates at home was being handed an opener of 141.25, a
  // number no loader will put on the bar and no card will accept.
  //
  // In their own gym for a test day or the opener rehearsal it is their own
  // plate set, which may be coarser than the platform's. Declaring 157.5 and
  // rehearsing 160 is fine; being told to rehearse a weight your gym cannot
  // make is not.
  const inc = state.profile.units === 'kg' ? 2.5 : 5;
  const grid = platform ? { ...opts, loading: { mode: 'fixed', start: 0, step: inc } } : opts;
  const opener = roundToLoadable(loadFor(est, 3, 10), grid);
  const second = roundToLoadable(loadFor(est, 2, 10), grid);
  let third = roundToLoadable(est + inc, grid);
  let thirdFrom = null;
  if (test && max == null) {
    const working = workingMaxDetail(state, lift);
    if (working?.value > est + 1e-9) {
      // At most one increment further than the conservative third. The
      // working max is the RPE-built figure — for a lifter whose calls run
      // light, a five at "RPE 8" read as 185 when he had missed 180 — so it
      // may nudge the third up a step, and never turn a test into a 20 kg
      // leap from the second with nothing on the day to check it.
      const fromWorking = Math.min(roundToLoadable(working.value + inc, grid), roundToLoadable(third + inc, grid));
      if (fromWorking > third) {
        third = fromWorking;
        thirdFrom = { value: working.value, basis: working.basis };
      }
    }
  }
  // Rounding can collapse the jumps; keep them ordered and distinct, or the
  // lifter is handed the same weight three times.
  const step = platform ? inc : Math.max(inc, minIncrement(state.profile.plates, { microplates: state.profile.microplates }));
  const second2 = Math.max(second, opener + step);
  third = Math.max(third, second2 + step);

  // Ramp to the opener, not to the third: the warm-up is there to prepare the
  // first attempt, and the attempts themselves are the rest of the ramp.
  const ramp = WARMUP.lowRep.sets
    .filter((w) => w.pct != null)
    .map((w) => ({ reps: w.reps, load: roundToLoadable((opener * w.pct) / 100, opts), pct: w.pct }))
    .filter((w, i, xs) => i === 0 || w.load > xs[i - 1].load);

  return { lift, max: est, opener, second: second2, third, thirdFrom, ramp, platform };
}

/* ---- a number on one lift, and the weeks between here and it ---------- */

/**
 * Where "behind the pace" turns into "a different kind of number".
 *
 * Being short of the line is ordinary — it is what a goal is for, and the app
 * should say so without alarm. Needing more than twice what the block claims to
 * add is not a shortfall on the same plan, and it is worth telling the two
 * apart: a lifter warned in the same tone every session for four weeks stops
 * reading the warning well before the week it matters.
 */
const OUTSIZED_GOAL_RATIO = 2;

/**
 * The goal the lifter has set for one lift, or null.
 *
 * Read through a function because a program built before goals existed does
 * not have the field at all, and every caller would otherwise have to remember
 * that.
 */
export function goalFor(state, lift) {
  const v = Number(state?.program?.goalLifts?.[lift]);
  return v > 0 ? v : null;
}

/** Store or clear one lift's goal. Mutates, so call it inside `store.update`. */
export function setGoalFor(state, lift, value) {
  const program = state?.program;
  if (!program) return null;
  if (!program.goalLifts) program.goalLifts = { squat: null, bench: null, deadlift: null };
  const v = Number(value);
  program.goalLifts[lift] = v > 0 ? v : null;
  return program.goalLifts[lift];
}

/**
 * The miss that stands against a goal, or null: loaded within
 * `RECORD_BINDS_DAYS`, at the goal weight or less than one platform step above
 * it, and not answered since — on that day or after — by a completed rep at the
 * goal or more.
 *
 * The upper bound is what keeps this honest in the other direction. A miss at
 * 182.5 on a day 180 went up says nothing against a 180 goal: the lifter has
 * lifted it. Only a miss that could hold the max under what the goal needs is
 * evidence against it.
 */
function goalMissFor(state, lift, goal, platformStep, today = todayISO()) {
  const misses = missedAttempts(state, { lift })
    .filter((m) => -daysUntil(m.date, today) <= RECORD_BINDS_DAYS)
    .filter((m) => m.load >= goal - 1e-9 && m.load < goal + platformStep - 1e-9);
  if (!misses.length) return null;
  const done = completedOn(state, lift);
  return misses.find((m) => !done.some((x) => x.date >= m.date && x.load >= goal - 1e-9)) || null;
}

/**
 * A goal on one lift, turned into a schedule you can check today's bar against.
 *
 * "I want 180" is a sentence about a day in October. What a lifter standing in
 * a rack in September can act on is a weight, and the arithmetic between the
 * two is short enough that nobody does it and important enough that it decides
 * whether the goal happens.
 *
 * Three steps, each borrowed from something already in here rather than
 * invented for this:
 *
 *  - **What max the goal asks for.** A goal is a third attempt — the next thing
 *    you have not done — because that is what `attemptsFor` makes a third, and
 *    a goal that resolved to a different weight than the attempt card prints
 *    would be two apps arguing. So `maxNeeded` is the goal minus one platform
 *    increment, and the invariant is exact: a lifter whose max — the one the
 *    attempt card is built from — reaches `maxNeeded` gets the goal printed as
 *    their third attempt.
 *
 *  - **Where that max has to be today.** The program adds `driftPerWeek` to a
 *    lift per week and says so — it is literally what `startNextCycle` and the
 *    wave do, not a forecast. Walking that back from meet day gives the figure
 *    the max has to be at *now* to arrive on time, and that figure is what
 *    today's loads get priced from.
 *
 *  - **How far off the pace it is.** `requiredPerWeek` is what closing the
 *    remaining gap would actually take, and `perWeekShortfall` is how much
 *    faster than the program's own claimed rate that is. Note that "is the
 *    lifter on the line" and "does the goal fit in the weeks left" are the same
 *    inequality written twice — `have >= maxNeeded - perWeek * weeksOut` — so
 *    this deliberately does not report them as two findings. What is genuinely
 *    separate is the *size* of the miss, and `outsized` is the only threshold
 *    here: a goal needing more than twice what the block adds is not a plan
 *    with a shortfall, it is a different kind of number, and it is told apart
 *    so the app can stop crying wolf about the ordinary kind.
 *
 * `have` comes from `easyMaxDetail`, never from a bare estimate: the whole
 * point of measuring against a goal is that the measurement pushes back. It is
 * the easy max rather than the working max for the invariant above — that is
 * the figure `attemptsFor` builds the card from, so "have reaches maxNeeded"
 * and "the goal is printed as your third" stay the same statement. Measured
 * against the working max instead, a lifter with a recorded 175.7 and an
 * RPE-inferred 185 was told "180 kg is already in your deadlift — nothing left
 * to build" beside an attempt card whose third was 177.5.
 *
 * `reached` also needs the bar to agree. A goal the lifter loaded and missed,
 * and has not since answered with a rep at that weight or more, is not
 * "carried by your max" however the arithmetic comes out — and it can come out
 * exactly level, because the working max is itself held one platform step under
 * the miss, which is `maxNeeded` to the kilo. The miss counts for this meet's
 * preparation (`RECORD_BINDS_DAYS`), not only the working max's three weeks: a
 * 180 missed on 8 September was otherwise forgotten on the 30th and the goal
 * line went back to calling it done. `goalMiss` is that attempt, for the note
 * to name — see `goalMissFor` for which misses count.
 *
 * In the final week (`inFinalWeek`) there is no second week to spread the gap
 * over, so `requiredPerWeek` is the whole of it — due by meet day, not "a
 * week" — rather than the gap divided by a fraction, which doubled it on the
 * card three and a half days out.
 */
export function goalPace(state, lift, { today = todayISO() } = {}) {
  const program = state?.program;
  const goal = goalFor(state, lift);
  if (!goal || !program?.meetDate) return null;
  const days = daysUntil(program.meetDate, today);
  if (days == null) return null;

  // The platform's increment, not the lifter's plates: a goal is a weight you
  // declare on a card, and every federation moves in 2.5 kg / 5 lb.
  const platformStep = state.profile?.units === 'lb' ? 5 : 2.5;
  const maxNeeded = +(goal - platformStep).toFixed(2);
  const weeksOut = Math.max(0, days / 7);
  const perWeek = driftPerWeek(state, lift);
  const detail = easyMaxDetail(state, lift, { today });
  // A recorded max does not move with training — only a test day or Settings
  // moves it — so walking the line back from meet day at the program's weekly
  // rate would measure a number that cannot move against one that moves every
  // day, and "on track" would decay with the calendar alone. Against a
  // recorded max the line is simply the max the goal needs.
  const frozen = detail?.basis === 'recorded';
  const needNow = frozen ? maxNeeded : +Math.max(0, maxNeeded - perWeek * weeksOut).toFixed(2);
  const have = detail?.value ?? null;
  const gap = have == null ? null : +(needNow - have).toFixed(2);
  const toGo = have == null ? null : +(maxNeeded - have).toFixed(2);
  const inFinalWeek = weeksOut < 1;
  const requiredPerWeek = toGo == null ? null : +(inFinalWeek ? toGo : toGo / weeksOut).toFixed(2);

  const goalMiss = goalMissFor(state, lift, goal, platformStep, today);
  const reached = toGo != null && toGo <= 1e-9 && !goalMiss;
  return {
    lift, goal, meetDate: program.meetDate, days,
    weeksOut: +weeksOut.toFixed(2),
    maxNeeded, needNow, perWeek: +perWeek.toFixed(2),
    have, detail, gap, toGo, requiredPerWeek,
    /** Under a week to go: `requiredPerWeek` is the whole gap, due by meet day. */
    inFinalWeek,
    /** `have` is the lifter's recorded max, which training does not move — see above. */
    frozen,
    /** A recent, unanswered miss at or above the goal — see above. */
    goalMiss,
    /** Already at or past the figure this week needs. */
    onTrack: gap != null && gap <= 1e-9,
    /** Already at or past the figure the *goal* needs, with no standing miss against it. */
    reached,
    /** How much faster than the block's own rate the rest of the gap would need. */
    perWeekShortfall: requiredPerWeek == null || reached ? null
      : +(requiredPerWeek - perWeek).toFixed(2),
    /** Off the pace by a different order of magnitude — see `OUTSIZED_GOAL_RATIO`. */
    outsized: !reached && requiredPerWeek != null && perWeek > 0
      && requiredPerWeek > perWeek * OUTSIZED_GOAL_RATIO,
    past: days < 0,
  };
}

/**
 * Today's prescribed sets, priced against the goal.
 *
 * Takes a slot as `resolveDay` returns it, so the reps and the RPE are the ones
 * actually on the card — a deloaded slot asks a different question from a
 * loading one and must not be priced as though it were loading.
 *
 * `load` is what a lifter who was exactly on schedule would have on the bar for
 * this set, and it is rounded onto *this exercise's* grid, because "you should
 * be hitting X" is a prescription like any other and a weight that cannot be
 * loaded is not a target, it is noise.
 *
 * `impliedRPE` is the number that keeps this honest. It reads `load` back
 * against the max the app actually trusts, so the app can say "that is RPE 9.5
 * for you today" instead of pretending a goal changes what a weight feels like.
 *
 * `cardImpliedRPE` reads the *card's* load back against the max the session
 * banner judges it by (`heavyCheckMax`: the lower of the card's own rating max
 * and the recorded one — on a card from `resolveDay` that is `have`), and it
 * outranks everything else here. A goal line that says "you are ahead — take
 * the prescription as written" under a card the session banner is already
 * telling the lifter to take down is the app contradicting itself on one
 * screen, and the lifter will believe whichever half they wanted to. So when
 * the card reads heavy by the banner's own test (`readsHeavy`, one
 * `CARD_RPE_SLACK` over its target) the verdict is `cardHeavy`, whatever the
 * pace says, and `rpeLoad` — `cardDropLoad`, the same weight the banner names —
 * is the weight to take it down to.
 *
 * Null when there is no max to price against: a line with nothing on the other
 * end of it is not a target.
 */
export function goalTargetFor(state, slot, { today = todayISO(), pace = null } = {}) {
  const lift = slot?.slot?.lift || null;
  if (!lift || !(slot.reps > 0)) return null;
  const p = pace || goalPace(state, lift, { today });
  if (!p || p.past || !(p.needNow > 0) || !(p.have > 0)) return null;

  const rpe = slot.targetRPE ?? (slot.rpeRange ? (slot.rpeRange[0] + slot.rpeRange[1]) / 2 : null);
  if (rpe == null) return null;

  const grid = loadOptsFor(state, slot.exerciseId);
  const load = roundToLoadable(loadFor(p.needNow, slot.reps, rpe), grid);
  if (!(load > 0)) return null;

  const planned = slot.plannedLoad ?? null;
  const delta = planned == null ? null : +(load - planned).toFixed(2);
  const impliedRPE = rpeFor(p.have, load, slot.reps);
  // The card is judged exactly as the session banner judges it — same max, same
  // threshold, same weight to come down to — so the two cannot disagree about it.
  const check = heavyCheckMax(slot)?.value ?? p.have;
  const cardImpliedRPE = planned > 0 ? rpeFor(check, planned, slot.reps) : null;
  const rpeLoad = cardDropLoad(state, slot) ?? roundToLoadable(loadFor(check, slot.reps, rpe), grid);
  const cardHeavy = planned > 0 && readsHeavy(check, planned, slot.reps, rpe);

  // `verdict` answers one question only: is the line's weight inside the set
  // that is already on the card? That is a different question from how far
  // behind the line the lifter is, because the plate grid and the RPE table
  // both have a resolution. A 2.5 kg gap on a 177.5 max is 1.4% — finer than
  // either — so a lifter who is genuinely short on the max can still be handed
  // a target identical to their prescription, and telling them to chase
  // something heavier would be inventing a difference the equipment cannot
  // express. `pace.outsized` is what carries the size of the gap instead.
  const verdict = cardHeavy ? 'cardHeavy'
    : p.onTrack ? 'ahead'
    : impliedRPE != null && impliedRPE <= rpe + RPE_TOLERANCE ? 'close'
    : 'behind';

  return { lift, pace: p, sets: slot.sets, reps: slot.reps, rpe, load, planned, delta, impliedRPE,
           cardImpliedRPE, rpeLoad, verdict };
}

/* ---- "this card is too heavy": one threshold, one max, one weight ------ */

/**
 * How far over its own target RPE a weight may read before the app says it is
 * too heavy for the card — one RPE, used by both of the places that say it: the
 * session's "Check this weight" banner (views/session.js `weightWarning`, via
 * `readsHeavy`) and the goal line's `cardHeavy` verdict (`goalTargetFor`, via
 * the same). There used to be a copy of this number in each, and a copy of the
 * max it is measured against too, and the two had drifted: on a 165 × 2 at
 * RPE 8 the goal line said "take the top set down to 157.5" while the banner
 * underneath it said nothing at all.
 *
 * A point either way is ordinary noise in a rating out of ten, and the table's
 * own window around a prescription is half that (`RPE_TOLERANCE`), so one RPE
 * over is a weight that is no longer the set on the card.
 */
export const CARD_RPE_SLACK = 1;

/**
 * The max a card's weight is judged "too heavy" against: the lower of the
 * slot's `rateBasis` and the lifter's recorded max, as `{ value, basis, lift }`.
 *
 * On easy work that is `rateBasis` itself — it is already `easyMaxDetail`, the
 * lower of the two. On a heavy day `rateBasis` is the working max, which the
 * card was built from and which can sit above what the lifter has recorded on
 * the strength of RPE calls; judged against it alone, a strength-day card can
 * never read heavy however far past the lifter's own number it goes, because
 * it is a percentage of the very max it is being checked against. The lower
 * figure is the same one `goalPace` measures `have` with, so the banner and the
 * goal line are judging the card by one number. Whether the working max *also*
 * finds it heavy is a separate question, and the banner asks it separately —
 * a card that is heavy against one and not the other is a disagreement to be
 * shown, not a verdict to be handed down.
 *
 * It is `easyMaxDetail`'s figure, recency rule and all (`RECORD_BINDS_DAYS`), so
 * a record months old does not flag every heavy card of a lifter who has simply
 * got stronger since. And two maxes within one load step of each other are one
 * max as far as this is concerned: the readout already treats them so, and a
 * 0.6 kg difference sitting on a table boundary must not turn into "your two
 * maxes disagree, drop 5 kg". `resolveDay` stores the answer as `checkMax`.
 *
 * Null on a slot with nothing to rate against.
 */
export function heavyCheckMax(slot) {
  const rate = slot?.rateBasis;
  if (!(rate?.value > 0)) return null;
  if (slot.checkMax !== undefined) return slot.checkMax?.value > 0 ? slot.checkMax : rate;
  return rate;
}

/**
 * `heavyCheckMax`'s figure, worked out once while the day is resolved: the easy
 * max when it sits more than one grid step under the max the card is rated
 * against, and that max otherwise.
 */
function checkMaxFor(rateDetail, easyDetail, lift, gridStep) {
  if (!(rateDetail?.value > 0)) return null;
  const pick = easyDetail?.value > 0 && easyDetail.value < rateDetail.value - (gridStep || 0) - 1e-9
    ? easyDetail : rateDetail;
  return { value: pick.value, basis: pick.basis, lift: lift ?? null };
}

/**
 * Whether `load` × `reps` reads more than `CARD_RPE_SLACK` over `targetRPE`
 * against `max` — or past the top of the table, which `rpeFor` would otherwise
 * report as a plain RPE 10 and so let through on a card written at 9.5.
 */
export function readsHeavy(max, load, reps, targetRPE) {
  if (!(max > 0) || !(load > 0) || !(reps >= 1) || targetRPE == null) return false;
  if ((load / max) * 100 > pctOf1RM(reps, RPE_MAX) + 0.05) return true;
  const implied = rpeFor(max, load, reps);
  return implied != null && implied > targetRPE + CARD_RPE_SLACK + 1e-9;
}

/**
 * The weight a too-heavy card comes down to: the card's reps at the card's RPE
 * against `heavyCheckMax`, on this exercise's grid. The banner names it and the
 * goal line names it, and because both get it from here it is one number.
 */
export function cardDropLoad(state, slot) {
  const max = heavyCheckMax(slot);
  const rpe = slot?.targetRPE ?? (slot?.rpeRange ? (slot.rpeRange[0] + slot.rpeRange[1]) / 2 : null);
  if (!max || rpe == null || !(slot.reps > 0)) return null;
  const load = roundToLoadable(loadFor(max.value, slot.reps, rpe), loadOptsFor(state, slot.exerciseId));
  return load > 0 ? load : null;
}

/**
 * The percentage printed beside a card's load, on the Today list and in the
 * session caption alike.
 *
 * On a wave slot `pct` is the book's printed band for the week and the load is
 * built from the lifter's own anchor, so "82.5% ref" is what it says it is: a
 * reference. On easy work it was a misprint. The load there is a percentage of
 * the lower of the working max and the recorded one (see `easyMaxDetail`),
 * capped by what the slot's RPE allows and rounded onto the plates — so the
 * caption said 82.5% over a bar that was 81.7% of the lifter's own 150. It now
 * prints what the bar actually is, of the max it was actually built from: the
 * loaded weight over that max, which is why it can differ by a few tenths from
 * the target percentage the load note states before rounding. The note shows
 * both steps ("81.1% … is 121.7 — 122.5 on your plates"), so the two agree on
 * the screen rather than looking like two answers.
 */
export function pctCaption(slot, state) {
  if (!slot) return null;
  const basis = slot.rateBasis?.value;
  if (basis && slot.plannedLoad && isSubmaximalSlot(state, slot.slotKey)) {
    return `${+((slot.plannedLoad / basis) * 100).toFixed(1)}% of ${+Number(basis).toFixed(1)}`;
  }
  return slot.pct != null ? `${slot.pct}% ref` : null;
}

/**
 * Which exercise the lifter actually competes in for a lift.
 *
 * A lift is trained in several slots and they can hold different exercises — a
 * front squat on the volume day, a low-bar on the strength day. The strength
 * day's main is the one that is the competition lift, so it wins; anything else
 * is a fallback for a program that does not have one. Null when no slot for the
 * lift has a choice recorded; callers wanting an exercise regardless fall back
 * to `SLOT_DEFAULTS`. Exported for the Library's calculator, which rounds onto
 * this exercise's grid and used to carry its own copy of the rule.
 */
export function competitionChoice(state, lift) {
  const tpl = templateOf(state.program);
  const choices = state.program?.choices || {};
  let fallback = null;
  for (const day of tpl.days) {
    for (const slot of day.slots) {
      if (slot.lift !== lift || slot.technique) continue;
      if (day.role === 'strength' && slot.role === 'main' && choices[slot.key]) return choices[slot.key];
      if (!fallback && choices[slot.key]) fallback = choices[slot.key];
    }
  }
  return fallback;
}

/**
 * A test day: three attempts on each lift, resolved like any other day so the
 * session screen, the logger and the history need to know nothing new.
 *
 * It sits outside the program. `completeSession` neither advances the cursor nor
 * touches a wave anchor for one of these, so taking a heavy single on a whim
 * costs you nothing except the fatigue of having taken it.
 */
export function resolveTestDay(state, { lifts = null, platform = false, meet = false } = {}) {
  const wanted = lifts && lifts.length ? lifts : TEST_DAY.slots.map((s) => s.lift);
  const opts = {
    barWeight: state.profile.barWeight,
    plates: state.profile.plates,
    microplates: state.profile.microplates,
  };

  const slots = TEST_DAY.slots
    .filter((slot) => wanted.includes(slot.lift))
    .map((slot, i) => {
      // Meet day keeps the conservative third: the board and `attemptAdvice`
      // re-price it live off the second. A test day has no such thing, so its
      // third may come off the working max (see `attemptsFor`).
      const a = attemptsFor(state, slot.lift, { platform, test: !meet });
      const exId = competitionChoice(state, slot.lift) || SLOT_DEFAULTS[slot.slotType] || null;
      return {
        index: i,
        slot,
        slotKey: slot.key,
        exerciseId: exId,
        exercise: byId(exId),
        role: 'main',
        sets: 3,
        reps: 1,
        targetRPE: null,
        rpeRange: null,
        rpeMax: null,
        pct: null,
        timed: false,
        prescription: null,
        plannedLoad: a ? a.opener : null,
        // Opener, second, third — the logger fills each set with its own weight
        // rather than repeating the first.
        setLoads: a ? [a.opener, a.second, a.third] : null,
        attempts: a,
        loadRange: null,
        loadSource: a ? 'test' : 'discover',
        loadNote: a
          ? `Opener ${a.opener}, second ${a.second}, third ${a.third}.`
            + (a.thirdFrom
              ? ` The opener and second come off ${maxBasisLabel(easyMaxDetail(state, slot.lift), slot.lift)}; the third`
                + ` one step further, because the app's working max (${String(+a.thirdFrom.value.toFixed(1))}) sits above it and a`
                + ` test day is where a recorded max that has gone stale gets overturned. Only one step, because that working max`
                + ` rests on how hard you rated your sets.`
              : '')
            + ' Take the third only if the second moved well — and change it on the spot if it did not.'
          : 'No estimate yet for this lift. Work up by feel and stop at the first grinder.',
        rpeCheckLoad: null,
        increment: null,
        lastTime: null,
      };
    });

  return {
    template: templateOf(state.program),
    dayDef: TEST_DAY,
    cycle: state.program?.cursor?.cycle ?? 1,
    week: state.program?.cursor?.week ?? 1,
    day: TEST_DAY.n,
    phase: 'test',
    isDeload: false,
    isPainWeek: false,
    isTest: true,
    label: 'Test day',
    scheduleNote: null,
    why: TEST_DAY.why,
    title: TEST_DAY.title,
    slots,
  };
}

/**
 * Practice singles: one single per lift, outside the program, that records
 * nothing (see `PRACTICE_DAY`).
 *
 * The opener kind loads the test day's own opener — the book's opener practice
 * is "work up to your proposed openers", so the weight practised is the weight
 * the test will open with, off the same conservative max (`attemptsFor`). The
 * primer loads the book's 77.5% (p. 268) of that max, to be taken at RPE 5 or
 * under. Either is a suggestion: the lifter's gym decides the plates, and the
 * card says which way to move if the bar disagrees.
 */
export function resolvePracticeDay(state, { lifts = null, kind = 'opener' } = {}) {
  const k = PRACTICE_KINDS[kind] ? kind : 'opener';
  const spec = PRACTICE_KINDS[k];
  const wanted = lifts && lifts.length ? lifts : PRACTICE_DAY.slots.map((s) => s.lift);
  const opts = {
    barWeight: state.profile.barWeight,
    plates: state.profile.plates,
    microplates: state.profile.microplates,
  };

  const slots = PRACTICE_DAY.slots
    .filter((slot) => wanted.includes(slot.lift))
    .map((slot, i) => {
      const load = practiceLoad(state, slot.lift, k, opts);
      const exId = competitionChoice(state, slot.lift) || SLOT_DEFAULTS[slot.slotType] || null;
      return {
        index: i,
        slot,
        slotKey: slot.key,
        exerciseId: exId,
        exercise: byId(exId),
        role: 'main',
        sets: 1,
        reps: 1,
        targetRPE: null,
        rpeRange: spec.rpeRange ? [...spec.rpeRange] : null,
        rpeMax: spec.rpeMax ?? null,
        pct: null,
        timed: false,
        prescription: null,
        plannedLoad: load,
        loadRange: null,
        loadSource: load != null ? 'practice' : 'discover',
        loadNote: load == null
          ? (k === 'primer'
            ? 'No estimate yet for this lift. One easy single, RPE 5 at most.'
            : 'No estimate yet for this lift. Work up to a single at about RPE 8 and stop there.')
          : k === 'primer'
            ? `${fmtLoadBare(load)} is ${spec.pct}% of ${maxBasisLabel(easyMaxDetail(state, slot.lift), slot.lift)}. One single at RPE 5 or under, then stop. This does not count as a test and changes no max.`
            : `${fmtLoadBare(load)} is the opener a test day would give you today. It should feel like RPE 7.5-8.5. If it felt like 7 or easier, one more single a jump heavier is fine. Then stop. This does not count as a test and changes no max.`,
        rpeCheckLoad: null,
        increment: null,
        lastTime: null,
      };
    });

  return {
    template: templateOf(state.program),
    dayDef: PRACTICE_DAY,
    cycle: state.program?.cursor?.cycle ?? 1,
    week: state.program?.cursor?.week ?? 1,
    day: PRACTICE_DAY.n,
    phase: 'practice',
    practiceKind: k,
    isDeload: false,
    isPainWeek: false,
    isTest: false,
    isPractice: true,
    label: spec.label,
    scheduleNote: null,
    why: spec.why,
    title: spec.label,
    slots,
  };
}

/** The weight a practice single is loaded at, or null with no max to work from. */
export function practiceLoad(state, lift, kind = 'opener', opts = null) {
  const o = opts || { barWeight: state.profile.barWeight, plates: state.profile.plates, microplates: state.profile.microplates };
  if (kind === 'primer') {
    const est = easyMaxDetail(state, lift)?.value;
    return est ? roundToLoadable((est * PRACTICE_KINDS.primer.pct) / 100, o) : null;
  }
  return attemptsFor(state, lift, { platform: false, test: true })?.opener ?? null;
}

/**
 * What an opener-practice single says about the test day's opener.
 *
 * An opener is "a weight you could triple" (pp. 245-246). A single at a rated
 * RPE implies a max, and that max implies a triple, so the single answers the
 * one question the practice is for: is the planned opener still a weight you
 * could triple? A single that came in heavier than called says to open lower.
 * One that came in easy does not say to open higher — the opener is insurance,
 * and an easy day is what the third is for. Advice only: like everything else
 * about this day, it moves no number the app keeps.
 */
function practiceNotes(state, session) {
  const notes = [];
  const kind = session.practiceKind || 'opener';
  const units = session.units || state.profile?.units;
  const opts = { barWeight: state.profile.barWeight, plates: state.profile.plates, microplates: state.profile.microplates };
  for (const entry of session.entries || []) {
    const lift = PRACTICE_DAY.slots.find((x) => x.key === entry.slotKey)?.lift;
    if (!lift) continue;
    const sets = (entry.sets || []).filter((x) => x.done && !x.failed && x.load > 0 && x.reps >= 1 && x.rpe != null);
    if (!sets.length) continue;
    // The heaviest single; at the same weight, the one rated hardest.
    const top = sets.reduce((a, b) => (b.load > a.load || (b.load === a.load && b.rpe > a.rpe) ? b : a));
    const name = lift.charAt(0).toUpperCase() + lift.slice(1);
    const said = `${fmtLoadBare(top.load)}${top.reps > 1 ? ` × ${top.reps}` : ''} at RPE ${fmtRPE(top.rpe)}`;

    if (kind === 'primer') {
      if (top.rpe > PRACTICE_KINDS.primer.rpeMax + 1) {
        notes.push({
          kind: 'practice', slotKey: entry.slotKey, title: `${name} primer ran heavy`,
          text: `${said} is more than a primer is for. It is done now; keep the next one at RPE 5 or under, so it wakes the lift up without costing the test.`,
        });
      }
      continue;
    }

    const planned = attemptsFor(state, lift, { platform: false, test: true })?.opener ?? null;
    const implied = e1RM(top.load, top.reps, top.rpe);
    const triple = implied > 0 ? roundToLoadable(loadFor(implied, 3, 10), opts) : null;
    if (planned == null || triple == null) continue;
    // Harder than the book's 7.5-8.5 at the opener, or a lighter single that
    // already reads under it: either way the planned opener is not a triple.
    const [, ceiling] = PRACTICE_KINDS.opener.rpeRange;
    if (triple < planned && (top.rpe > ceiling || top.load < planned)) {
      notes.push({
        kind: 'practice', slotKey: entry.slotKey, title: `Open the ${lift} lighter`,
        text: `${said} says a weight you could triple is about ${fmtLoadBare(triple)} ${units}, under the ${fmtLoadBare(planned)} a test day would open with. Open at ${fmtLoadBare(triple)} instead, and let the second come from how the opener moves.`,
      });
    } else if (top.rpe <= 7) {
      notes.push({
        kind: 'practice', slotKey: entry.slotKey, title: `${name} moved well`,
        text: `${said}. Keep the opener at ${fmtLoadBare(planned)} anyway: an opener is insurance, and a good day is what the third attempt is for.`,
      });
    } else {
      notes.push({
        kind: 'practice', slotKey: entry.slotKey, title: `${name} opener looks right`,
        text: `${said} is where opener practice should land. Open with ${fmtLoadBare(planned)} on test day.`,
      });
    }
  }
  return notes;
}

/* ---- the peaking cycle ------------------------------------------------ */

/**
 * Four weeks, ending on the platform.
 *
 * The book prints this as a separate program (pp. 245-246), but it is not one —
 * it is the same template with three changes layered over it, and treating it as
 * a template switch would throw away every wave anchor and every stall the
 * lifter has accumulated, at the exact moment those numbers matter most. So the
 * peak is a *mode*: `program.peak` is set, the base template is untouched, and
 * the rules below are applied on top of it.
 *
 *   W1  strength-day mains at 1-3 reps instead of 3-5. The wave does the rest.
 *   W2  the same, one rep lower and one increment heavier.
 *   W3  everything that is not a competition lift deloads; Day 4 is replaced by
 *       squat, bench and deadlift in meet order, one opener single each.
 *   W4  the competition lifts deload too. Day 3 is the primer; Day 4 is the meet.
 */
export const PEAK_WEEKS = INTERMEDIATE_PEAK.cycleWeeks;

/**
 * How close the meet has to be before the peak takes over.
 *
 * Four training weeks, and the check runs at a week boundary, so a lifter who
 * finishes a week 26 days out starts peaking the following Monday and the meet
 * lands in week 4 — which is the whole point.
 *
 * The block compresses from the front when less than that is left (see
 * `enterPeak`), because the loading weeks are the part that can be given up and
 * the opener rehearsal and the taper are not. The floor is where even those two
 * stop fitting: under a fortnight there is no room for an opener week followed
 * by a taper, and what is left is not a peak but a week off before a max
 * attempt. The app says so rather than dressing it up as a block.
 */
const PEAK_TRIGGER_DAYS = 28;
export const PEAK_MIN_DAYS = 14;

/** Whole days from today to an ISO date; negative once it is past. */
export function daysUntil(iso, from = todayISO()) {
  if (!iso) return null;
  const a = new Date(`${from}T00:00:00`), b = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

/** Only the intermediate wave has a peaking cycle written for it. */
function peakable(program) {
  const tpl = TEMPLATES[program?.templateId];
  return !!tpl && tpl.trainingAge === 'intermediate' && tpl.model !== 'block' && tpl.goal !== 'cut';
}

/**
 * Should the cycle about to start be the peaking cycle?
 *
 * Asked at week boundaries only. `peakDoneFor` stops a meet that has been and
 * gone — or one the lifter has already peaked for and then kept training past —
 * from launching a second block off the same date.
 */
export function shouldEnterPeak(state, { today = todayISO() } = {}) {
  const program = state?.program;
  if (!program || program.peak) return false;
  if (!program.meetDate || program.peakDoneFor === program.meetDate) return false;
  // Already asked and waiting: raising it a second time would stack prompts.
  if (program.pendingPeak) return false;
  if (!peakable(program)) return false;
  const d = daysUntil(program.meetDate, today);
  return d != null && d <= PEAK_TRIGGER_DAYS && d >= PEAK_MIN_DAYS;
}

/**
 * Why the peak has not started, in words, when the lifter asks.
 *
 * Returns null when it either has started or has nothing to say.
 */
export function peakStatus(state, { today = todayISO() } = {}) {
  const program = state?.program;
  if (!program?.meetDate) return null;
  const out = daysUntil(program.meetDate, today);
  if (program.peak) {
    const week = peakWeek(program);
    return { kind: 'running', week, out, weeks: PEAK_WEEKS };
  }
  if (out == null) return null;
  // Waiting on the lifter, not on the calendar.
  if (program.pendingPeak) return { kind: 'pending', out, weeks: PEAK_WEEKS, declined: program.peakDeclines || 0 };
  if (out < 0) return { kind: 'past', out };
  if (program.peakDoneFor === program.meetDate) return { kind: 'done', out };
  // Put off at least once, and still inside the window where it would fit.
  if (program.peakDeclines && out >= PEAK_MIN_DAYS && out <= PEAK_TRIGGER_DAYS) {
    return { kind: 'declined', out, weeks: PEAK_WEEKS, declined: program.peakDeclines };
  }
  if (!peakable(program)) return { kind: 'unsupported', out };
  if (out < PEAK_MIN_DAYS) return { kind: 'tooLate', out };
  if (out > PEAK_TRIGGER_DAYS) return { kind: 'waiting', out, startsIn: out - PEAK_TRIGGER_DAYS };
  return { kind: 'nextWeek', out };
}

/**
 * Where the peak's three special days land in a given template.
 *
 * The book writes the peak against the four-day program and names the days by
 * number — openers and the meet on Day 4, the primer on Day 3. Taken literally
 * that is a rule about a template rather than about training, and on the
 * three-day week it names days that do not exist: the block would resolve every
 * meet-week day as a taper, never reach a competition day, and never end.
 *
 * What the numbers actually mean is "last day of the week" and "the day before
 * it", which is a statement about the taper and survives the translation.
 */
export function peakDayNumbers(tpl) {
  const days = tpl.days.map((d) => d.n).sort((a, b) => a - b);
  const last = days[days.length - 1];
  return {
    openersDay: last,
    competitionDay: last,
    primerDay: days.length > 1 ? days[days.length - 2] : last,
  };
}

/** Which of the four peak weeks the cursor is in, or null. */
export function peakWeek(program) {
  if (!program?.peak) return null;
  if (program.cursor.phase === 'meetWeek') return PEAK_WEEKS;
  return Math.min(PEAK_WEEKS - 1, Math.max(1, program.cursor.week));
}

/** The three lifts as they are contested, as opposed to trained around. */
const COMP_SLOT_TYPES = new Set(['squat', 'bench', 'deadlift']);
export const isCompetitionSlot = (slot) => !!slot?.lift && COMP_SLOT_TYPES.has(slot.slotType);

/**
 * The work the peak is made of — the only thing in the block that keeps its
 * full prescription.
 *
 * Two kinds qualify. The strength-day mains, which is what the rep-range
 * override names, are the peak: their volume comes down through the reps
 * (3 x 5 becomes 3 x 3, then 3 x 2, then a single) while the bar goes up, which
 * is the taper's "maintain or slightly increase intensity" done properly. And
 * the technique slots, which are 1-3 reps at RPE 5 on the competition lifts —
 * the taper asks for exactly that and it costs nothing to recover from.
 *
 * Everything else is the volume the taper exists to remove: see
 * `INTERMEDIATE_PEAK.rules.taperNonCompSets`.
 */
export function peakKeepsFullSets(slot, program) {
  if (program?.peak?.repRangeOverrides?.[slot?.key]) return true;
  return !!slot?.technique;
}

/** Sets for a slot in a given peak week, once the block's volume cut applies. */
export function peakSetsFor(slot, program, peakKind) {
  const thinned = Math.max(1, Math.floor((slot.sets * 2) / 3));
  if (!program?.peak || !peakKind || peakKind === 'meet' || peakKind === 'primer' || peakKind === 'openers') return slot.sets;
  if (peakKeepsFullSets(slot, program)) return slot.sets;
  return thinned;
}

/**
 * What the peak does to a given day — the single place the four weeks are
 * turned into instructions, so the resolver, the schedule and the coach cannot
 * drift apart.
 *
 * Returns null when the peak is not running or the day is untouched by it
 * (weeks 1-2 need nothing here: the rep-range override in `repRangeFor` is the
 * whole change, and the wave carries it).
 */
export function peakPlanFor(program, { week, day, phase }) {
  if (!program?.peak) return null;
  const pd = peakDayNumbers(TEMPLATES[program.templateId] || INTERMEDIATE_PL);

  if (phase === 'meetWeek') {
    if (day === pd.competitionDay) return { kind: 'meet', week: PEAK_WEEKS };
    if (day === pd.primerDay) return { kind: 'primer', week: PEAK_WEEKS };
    return { kind: 'taper', week: PEAK_WEEKS };
  }
  if (week === INTERMEDIATE_PEAK.deloadWeek) {
    if (day === pd.openersDay) return { kind: 'openers', week };
    return { kind: 'week3', week };
  }
  return { kind: 'load', week };
}

/**
 * The opener day and the primer day, resolved the way a test day is.
 *
 * Both sit outside the wave, so they are built here rather than threaded through
 * `resolveDay`'s anchor machinery: there is no week-1 load to progress from and
 * nothing either day could stall. The loads come from the same `attemptsFor`
 * the meet plan and the test day use, so the opener rehearsed on Sunday is the
 * opener printed on the attempt card, to the kilo.
 */
function resolvePeakDay(state, kind, { week, day, phase }) {
  const program = state.program;
  const dayDef = kind === 'openers' ? PEAK_DAYS.openers : PEAK_DAYS.primer;
  const loadOpts = {
    barWeight: state.profile.barWeight,
    plates: state.profile.plates,
    microplates: state.profile.microplates,
  };

  const slots = dayDef.slots.map((slot, i) => {
    // Rehearsed on the lifter's own plates; the figure they declare is the
    // platform-legal one, which is only different when their gym is coarser.
    const a = attemptsFor(state, slot.lift, { platform: false });
    const declared = attemptsFor(state, slot.lift);
    const exId = competitionChoice(state, slot.lift) || SLOT_DEFAULTS[slot.slotType] || null;
    // The primer is a fraction of the opener, not of a max: it is the same ramp
    // the lifter will walk on meet day, stopped early. Expressing it off the
    // opener keeps the two days on the same scale even when the estimate moves.
    const load = !a ? null
      : kind === 'openers' ? a.opener
      : roundToLoadable(a.opener * 0.85, loadOpts);
    // The same readout basis `resolveDay` hands its slots, by the same rule: the
    // primer is easy work and is read against the easy max, the opener single
    // is a measurement and is read against the working max.
    const working = workingMaxDetail(state, slot.lift);
    const rate = isSubmaximalWork(dayDef, slot) ? easyFromWorking(state, slot.lift, working) : working;
    const recorded = Number(state.maxes?.[slot.lift]?.value);

    return {
      index: i,
      slot,
      slotKey: slot.key,
      exerciseId: exId,
      exercise: byId(exId),
      role: 'main',
      sets: slot.sets,
      reps: 1,
      targetRPE: slot.rpe ?? null,
      rpeRange: slot.rpeRange ? [...slot.rpeRange] : null,
      rpeMax: slot.rpeMax ?? null,
      pct: null,
      timed: false,
      prescription: null,
      plannedLoad: load,
      loadRange: null,
      rateBasis: rate?.value ? { value: rate.value, basis: rate.basis, lift: slot.lift } : null,
      checkMax: checkMaxFor(rate, easyFromWorking(state, slot.lift, working), slot.lift, loadStep(loadOptsFor(state, exId))),
      recordedMax: recorded > 0 ? recorded : null,
      recordedFresh: recordBinds(state, slot.lift),
      loadSource: a ? 'peak' : 'discover',
      loadNote: !a
        ? 'No estimate for this lift yet — work up by feel and stop well short.'
        : kind === 'openers'
          ? `Your opener: ${a.opener}.${declared && declared.opener !== a.opener ? ` Declare ${declared.opener} on the day — your plates do not make that weight, so rehearse the nearest one you can load.` : ''} Ramp to it and take one. If it does not move like a warm-up, it is not your opener — lower it now, while lowering it is free.`
          : 'One easy single. If you are thinking about whether to add weight, you have finished.',
      rpeCheckLoad: null,
      increment: null,
      lastTime: lastComparable(state, slot.key, { reps: 1 }),
      attempts: kind === 'openers' ? { ...a, declared: declared || a } : null,
    };
  });

  return {
    template: templateOf(program),
    dayDef,
    cycle: program.cursor.cycle,
    week, day, phase,
    isDeload: false,
    isPainWeek: false,
    isTest: false,
    isPeak: true,
    peakKind: kind,
    peakWeek: kind === 'openers' ? week : PEAK_WEEKS,
    label: kind === 'openers' ? `Peak week ${week} · Openers` : 'Meet week · Primer',
    scheduleNote: dayDef.note || null,
    why: dayDef.why,
    title: dayDef.title,
    slots,
  };
}

/**
 * Meet day.
 *
 * Three attempts a lift, in meet order, off the same `attemptsFor` the plan has
 * been printing for four weeks — so this is a test day with a date on it, and it
 * is built as one deliberately. What it does not share with a test day is the
 * aftermath: logging it is what ends the peak. Nor the third: a test day may
 * reach for the working max with it, and meet day keeps the card's, because on
 * meet day the board re-prices the third off the second (`attemptAdvice`).
 */
function resolveMeetDay(state, { week, day, phase }) {
  const base = resolveTestDay(state, { lifts: ['squat', 'bench', 'deadlift'], platform: true, meet: true });
  return {
    ...base,
    // Its own day definition: inheriting the test day's would have every pill
    // and heading on the biggest day of the block read "Test".
    dayDef: { n: day, role: 'meet', label: 'Meet', meet: true, slots: [] },
    week, day, phase,
    isTest: false,
    isMeet: true,
    isPeak: true,
    peakKind: 'meet',
    peakWeek: PEAK_WEEKS,
    label: 'Meet day',
    title: 'The meet',
    why: 'Nine attempts, three that count. Open with something you could triple — the opener is insurance, not a statement. Take the second only if the opener moved, and the third only if the second did. Going three for three beats going one for three with a bigger number on the card.',
  };
}

/**
 * Turn the cycle that is starting into the peaking cycle.
 *
 * Called instead of `startNextCycle`, not after it — the anchor roll is the part
 * that has to change. A slot whose rep range drops from 3-5 to 1-3 is being
 * asked for a triple where it did a set of five at the same RPE, and the bar has
 * to go up for that to still be RPE 8. The conversion runs through the RPE table
 * off the lifter's own anchor, exactly as the high-rep week does in the other
 * direction, and it *replaces* the weekly increment rather than stacking on top
 * of it: the rep drop is this slot's progression for the week.
 */
export function enterPeak(state, { today = todayISO() } = {}) {
  const program = state.program;
  startNextCycle(state, { intoPeak: true });

  // How much of the block actually fits. A lifter who answers the deload
  // checklist honestly four weeks out spends a week on the deload and arrives
  // here with three, and running the block from its own week 1 regardless would
  // put meet week after the meet. Starting partway in gives up the loading
  // weeks — which is the right thing to give up, because the taper and the
  // opener rehearsal are the parts that cannot be shortened.
  const days = daysUntil(program.meetDate, today);
  // Meet week is the last week and the meet sits partway through it, on the
  // week's final training day. So the weeks that fit are meet week plus however
  // many whole weeks clear the days before it — counted from the meet's own
  // position in the week rather than from a round seven, which would put the
  // opener rehearsal on the morning of the meet.
  const tpl = templateOf(program);
  const meetDayOffset = tpl.days.findIndex((d) => d.n === peakDayNumbers(tpl).competitionDay) + 1;
  const weeksLeft = days == null
    ? PEAK_WEEKS
    : 1 + Math.floor(Math.max(0, days - meetDayOffset) / 7);
  const start = Math.min(INTERMEDIATE_PEAK.deloadWeek, Math.max(1, PEAK_WEEKS - weeksLeft + 1));
  if (start > 1) {
    program.cursor.week = start;
    program.peak.startedAtWeek = start;
  }

  program.events.push({
    date: todayISO(), kind: 'peakStart', meetDate: program.meetDate,
    week: start, weeks: PEAK_WEEKS,
  });
  return program.peak;
}

/**
 * Convert a slot's wave anchor between its ordinary rep range and the peak's.
 *
 * `dir` is +1 going in (fives become triples, so the bar goes up to keep the
 * RPE) and -1 coming out. The ratio of table percentages is the whole
 * conversion, and it stays tied to the lifter's own anchor rather than to an
 * estimate.
 */
function peakAnchor(slot, program, slotState, dir = 1) {
  const override = INTERMEDIATE_PEAK.rules.repRangeOverrides[slot.key];
  if (!override || !slotState.week1Load) return null;
  const rpe = slot.rpe ?? (slot.rpeRange ? (slot.rpeRange[0] + slot.rpeRange[1]) / 2 : null);
  // Both ends are derived rather than read off the live range, because
  // `program.peak` is unset on the way in and set on the way out — asking the
  // range what it currently is would give the same answer in both directions
  // and the conversion would only ever run one way. `ignorePeak` gives the
  // ordinary wave's week-1 reps with emphasis and any widening applied; the
  // peak end is the override's top, widened the same way if the range is.
  const waveReps = repsForWeek(slot, program, 1, { ignorePeak: true });
  const widened = program?.slots?.[slot.key]?.extendedRange ? (slot.repStep || 1) : 0;
  const peakReps = override[1] + widened;
  const fromReps = dir > 0 ? waveReps : peakReps;
  const toReps = dir > 0 ? peakReps : waveReps;
  if (!rpe || !fromReps || !toReps || fromReps === toReps) return null;
  const a = pctOf1RM(fromReps, rpe);
  const b = pctOf1RM(toReps, rpe);
  if (!a || !b) return null;
  return +((slotState.week1Load * b) / a).toFixed(2);
}

/**
 * The peak is over the moment the meet is logged — or the moment the lifter
 * says it is.
 *
 * `meetStillOn` is the difference between the two ways out. Someone who
 * competed, or whose meet date has gone by unlogged, is done with that meet:
 * `peakDoneFor` is stamped with the date rather than cleared, so training on
 * afterwards without changing it cannot launch a second block off the same day.
 * Someone who simply decided this was not the month to be peaking has not
 * cancelled their meet, so nothing is stamped and the block is offered again at
 * the next week boundary while there is still room for it.
 */
export function exitPeak(state, { competed = true, meetStillOn = false } = {}) {
  const program = state.program;
  if (!program?.peak) return null;
  const meetDate = program.peak.meetDate || program.meetDate;

  // Undo the rep-range conversion before the peak flag goes, or the lifter comes
  // out of the block with a triples anchor and a rep range back at 3-5.
  //
  // Entering the peak raised these anchors because the reps were coming down:
  // a slot asked for a triple where it did a set of five needs ~6.5% more bar to
  // still be RPE 8. Nothing used to put that back, so the first ordinary week
  // after a meet asked for *fives* at the triples anchor plus an increment — on
  // a 125 kg week-1 squat that is 137.5 kg for 5, a load a long way past RPE 10.
  // The lifter misses it, the miss reads as a stall, the stall forces a deload
  // and cuts 7.5% off the anchor, and the week after a meet is spent digging out
  // of a hole the app dug. The conversion runs back through the same table.
  const tpl = templateOf(program);
  for (const day of tpl.days) {
    for (const slot of day.slots) {
      const st = program.slots[slot.key];
      if (!st?.week1Load) continue;
      const back = peakAnchor(slot, program, st, -1);
      if (back != null) st.week1Load = back;
    }
  }

  if (!meetStillOn) program.peakDoneFor = meetDate;
  program.peak = null;
  program.pendingPeak = null;
  program.events.push({ date: todayISO(), kind: 'peakEnd', meetDate, competed, meetStillOn });
  // Meet week was a taper and the meet itself is three singles: the lifter is
  // beaten up but not accumulating fatigue, so the deload counter starts clean
  // rather than dragging the pre-meet cycles into the next block.
  program.cyclesSinceDeload = 0;
  startNextCycle(state);
  return { meetDate, competed };
}

/* ---- after the meet ---------------------------------------------------- */

/**
 * When the next block may start, in days after the meet.
 *
 * About a week of nothing heavy is where most post-meet guidance lands, and the
 * light week is four sessions long, so the usual answer is the Monday ten days
 * out. Six is the floor for a lifter who came through the week with nothing
 * aching and the bar moving; seventeen is for one who did not.
 */
export const POST_MEET_START = { earliest: 6, usual: 10, late: 17 };

/** How long after a meet the light week is still worth offering. */
const POST_MEET_OFFER_DAYS = 14;

const MEET_LIFTS = ['squat', 'bench', 'deadlift'];

/** `iso` plus `n` days, as ISO. */
export function isoPlusDays(iso, n) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * The logged platform session for a meet: the meet-week session that carries
 * attempts. Logged on the day, or within a few days of it by a lifter who
 * typed it in afterwards.
 */
function meetSession(state, meetDate) {
  if (!meetDate) return null;
  const testKeys = new Set(TEST_DAY.slots.map((x) => x.key));
  const found = (state.sessions || []).filter((x) => x.status === 'done' && x.phase === 'meetWeek'
    && x.entries?.some((e) => testKeys.has(e.slotKey))
    && Math.abs(daysUntil(meetDate, x.date) ?? Infinity) <= 3);
  return found.length ? found[found.length - 1] : null;
}

/** The heaviest attempt made on each lift. Missed attempts are not results. */
function meetResults(session) {
  const out = {};
  for (const entry of session?.entries || []) {
    const lift = TEST_DAY.slots.find((x) => x.key === entry.slotKey)?.lift;
    if (!lift) continue;
    for (const x of entry.sets || []) {
      if (!x.done || x.failed || !(x.load > 0) || !(x.reps >= 1)) continue;
      if (!(out[lift] >= x.load)) out[lift] = x.load;
    }
  }
  return out;
}

/**
 * Start the light week after a meet.
 *
 * Runs on its own when the meet is logged, and from the Today screen for a meet
 * logged before this existed.
 *
 * It sets no training max. It used to: 90% of the meet result, for the next two
 * blocks to build from. That is the rule of percentage-only programs, where
 * nothing else moves the weight, and not the book's. Helms takes the
 * percentages from the current max as a guide for the first set and lets the
 * RPE range move the load from there (Pyramid Training v2, pp. 242, 246), and
 * his percentages are already chosen to land on the day's RPE — so building
 * them off 90% counted the caution twice. On the technique day it asked for
 * deadlift triples at 72% of a 180 kg meet pull: RPE 4 by the card's own
 * readout, on a day written at 5-7. The light week is what eases a lifter back
 * in; after it, the first set of each lift does.
 *
 * Meets logged before the platform rule in `recordTestedMaxes` wrote the
 * table's estimate as the tested max — 100 x 1 at RPE 9 went in as 104.7. That
 * is the same session the results come from, so the stored figure is brought
 * down to the bar that was lifted. Nothing the lifter typed is touched: only a
 * record dated that session and marked as tested, and only ever downwards.
 */
export function startPostMeet(state, { meetDate = null, today = todayISO() } = {}) {
  const program = state.program;
  meetDate = meetDate || program.peakDoneFor || program.meetDate;
  const ses = meetSession(state, meetDate);
  const results = meetResults(ses);

  for (const lift of MEET_LIFTS) {
    const rec = state.maxes?.[lift];
    if (ses && results[lift] && rec?.source === 'tested' && rec.date === ses.date && rec.value > results[lift]) {
      rec.value = results[lift];
    }
  }

  // A lift with no made attempt on file is taken at its recorded max, so the
  // light week still has a number to take its percentages of.
  for (const lift of MEET_LIFTS) {
    const r = results[lift] ?? (Number(state.maxes?.[lift]?.value) || null);
    if (r > 0) results[lift] = r;
  }

  program.afterMeet = {
    meetDate,
    results,
    startedAt: today,
    sessions: 0,
    doneAt: null,
    introPending: true,
  };
  program.cursor.phase = 'postMeet';
  program.cursor.day = POST_MEET.days[0].n;
  program.events.push({ date: today, kind: 'postMeetStart', meetDate });
  return program.afterMeet;
}

/** One light session done: move to the next, or close the week after the last. */
function advancePostMeet(state) {
  const program = state.program;
  const cur = program.cursor;
  if (program.afterMeet) program.afterMeet.sessions = (program.afterMeet.sessions || 0) + 1;
  const days = POST_MEET.days.map((d) => d.n);
  const idx = days.indexOf(cur.day);
  if (program.afterMeet && idx >= 0 && idx < days.length - 1) {
    cur.day = days[idx + 1];
    return [];
  }
  finishPostMeet(state);
  return [{
    kind: 'postMeetDone',
    title: 'Light week done',
    text: 'That is the post-meet week. The Today screen now suggests when to start your next block.',
  }];
}

/**
 * Was the light week actually done? Three of its four sessions — the fourth is
 * optional, and `postMeetStatus` reads the week as finished at three too.
 */
export function lightWeekDone(afterMeet) {
  return (afterMeet?.sessions || 0) >= POST_MEET.days.length - 1;
}

/**
 * Close the light week and put the cursor back on the program's first day.
 *
 * A light week that was done also cancels the intro week. The intro thins the
 * first loading week to two-thirds of its sets for a lifter coming straight off
 * the taper, and the light week is the same job done better: four sessions of
 * twenty-odd sets each have brought the volume back already. Running the intro
 * after it as well gave the lifter a second light-looking week with full
 * weights on the bar, which reads as neither. Only a lifter who skipped the
 * light week, or stopped it early, still gets the intro.
 */
export function finishPostMeet(state, { today = todayISO() } = {}) {
  const program = state.program;
  if (program.afterMeet && !program.afterMeet.doneAt) program.afterMeet.doneAt = today;
  if (program.afterMeet && lightWeekDone(program.afterMeet)) program.afterMeet.introPending = false;
  if (program.cursor.phase === 'postMeet') {
    program.cursor.phase = 'load';
    program.cursor.day = templateOf(program).days[0].n;
    program.events.push({ date: today, kind: 'postMeetEnd', meetDate: program.afterMeet?.meetDate || null });
  }
}

/** Is this the thinned first loading week after a meet? */
export function introWeekActive(program, { week, phase }) {
  return !!program?.afterMeet?.introPending && phase === 'load' && week === 1;
}

/**
 * One day of the light week, in the same shape `resolveDay` returns.
 *
 * Loads are a percentage of what was lifted at the meet, not of a training or
 * working max: this is the week the rule was written for, and it is light
 * enough that the difference only matters if it runs the other way.
 */
function resolvePostMeetDay(state, { cycle, week, day, phase }) {
  const program = state.program;
  const dayDef = POST_MEET.days.find((d) => d.n === day) || POST_MEET.days[0];
  const results = program.afterMeet?.results || {};

  const slots = dayDef.slots.map((slot, i) => {
    const exId = slot.exercise || competitionChoice(state, slot.lift) || SLOT_DEFAULTS[slot.slotType] || null;
    const loadOpts = loadOptsFor(state, exId);
    const result = slot.lift ? (results[slot.lift] ?? (Number(state.maxes?.[slot.lift]?.value) || null)) : null;
    const load = result && slot.pctOfMeet ? roundToLoadable((result * slot.pctOfMeet) / 100, loadOpts) : null;
    // A variation is loaded off the lift it varies, but it is not that lift:
    // rating an RDL against a deadlift max would call every set of it easy.
    const isLift = !!slot.lift && !slot.exercise;
    const recorded = slot.lift ? Number(state.maxes?.[slot.lift]?.value) : 0;
    const liftName = slot.lift === 'bench' ? 'bench' : slot.lift;

    const loadNote = !slot.lift
      ? `Pump work: a weight you could lift ${slot.fixedReps + 5} times or more, stopped about three reps short. By feel — this is the work peaking took away, not a test of anything.`
      : load == null
        ? 'No meet result on file for this lift — work up by feel and stop well short.'
        : `${slot.pctOfMeet}% of the ${fmtLoadBare(result)} you lifted at the meet${isLift ? '' : `, on the ${liftName}`}.`
          + `${slot.cue ? ` ${slot.cue}` : ''} Stop every set with four or more reps left.`;

    return {
      index: i,
      slot,
      slotKey: slot.key,
      exerciseId: exId,
      exercise: byId(exId),
      role: slot.role,
      sets: slot.sets,
      reps: slot.fixedReps,
      targetRPE: null,
      rpeRange: null,
      rpeMax: slot.rpeMax ?? null,
      pct: slot.pctOfMeet ?? null,
      timed: false,
      prescription: null,
      peakThinned: false,
      introThinned: false,
      slotDeload: false,
      plannedLoad: load,
      loadRange: null,
      gridStep: loadStep(loadOpts),
      impliedRPE: null,
      rateBasis: isLift && result ? { value: result, basis: 'tested', lift: slot.lift } : null,
      checkMax: null,
      recordedMax: isLift && recorded > 0 ? recorded : null,
      recordedFresh: isLift ? recordBinds(state, slot.lift) : false,
      loadSource: load != null ? 'postMeet' : 'discover',
      loadNote,
      rpeCheckLoad: null,
      increment: null,
      lastTime: lastComparable(state, slot.key, { reps: slot.fixedReps, exerciseId: exId }),
    };
  });

  return {
    template: templateOf(program),
    dayDef,
    cycle, week, day: dayDef.n, phase,
    isDeload: false,
    isPainWeek: false,
    isTest: false,
    isIntro: false,
    isPeak: false,
    isPostMeet: true,
    peakKind: null,
    peakWeek: null,
    label: `Post-meet week · Day ${dayDef.n}`,
    scheduleNote: null,
    why: dayDef.why,
    title: dayDef.title,
    slots,
  };
}

/**
 * Where the lifter is between the meet and the next block, for the Today card.
 *
 * Returns null when there is nothing to say, or one of:
 *  - `offer`: a meet was logged before the light week existed; offer it.
 *  - `transition`: the light week is running.
 *  - `ready`: enough of it is done to talk about the next block.
 *
 * `hot` lists light-week sets that ran past RPE 7 or were missed. The lifter's
 * calls run light rather than heavy, so these can only ever argue for waiting —
 * an easy-looking log is never taken as permission to start early.
 */
export function postMeetStatus(state, { today = todayISO() } = {}) {
  const program = state?.program;
  if (!program) return null;
  const am = program.afterMeet;

  if (!am) {
    const meetDate = program.peakDoneFor;
    const since = meetDate ? -(daysUntil(meetDate, today) ?? -Infinity) : null;
    if (!(since >= 0) || since > POST_MEET_OFFER_DAYS) return null;
    if (!meetSession(state, meetDate)) return null;
    const trained = (state.sessions || []).some((x) => x.status === 'done' && x.date > meetDate && x.phase === 'load');
    return trained ? null : { kind: 'offer', meetDate, since };
  }

  const since = -(daysUntil(am.meetDate, today) ?? -Infinity);
  const dates = {
    earliest: isoPlusDays(am.meetDate, POST_MEET_START.earliest),
    usual: isoPlusDays(am.meetDate, POST_MEET_START.usual),
    late: isoPlusDays(am.meetDate, POST_MEET_START.late),
  };
  // Once a block is chosen, or long after the window, there is nothing to suggest.
  if (templateOf(program).model === 'block' || since > POST_MEET_START.late + 14) return null;

  const hot = [];
  for (const x of state.sessions || []) {
    if (x.status !== 'done' || x.phase !== 'postMeet') continue;
    for (const e of x.entries || []) {
      for (const set of e.sets || []) {
        if (!set.done) continue;
        if (set.failed || (set.rpe != null && set.rpe > 7)) hot.push({ date: x.date, exerciseId: e.exerciseId, rpe: set.rpe });
      }
    }
  }

  const inWeek = program.cursor.phase === 'postMeet';
  const enough = !!am.doneAt || (am.sessions || 0) >= POST_MEET.days.length - 1;
  return {
    kind: inWeek && !enough ? 'transition' : 'ready',
    meetDate: am.meetDate,
    since,
    day: inWeek ? program.cursor.day : null,
    days: POST_MEET.days.length,
    sessions: am.sessions || 0,
    inWeek,
    dates,
    hot,
    canStart: enough && today >= dates.earliest,
    results: am.results,
  };
}

/**
 * Start a different program, keeping what should survive the switch.
 *
 * History and maxes live outside the program and are untouched. A meet already
 * lifted stays lifted. The after-meet record carries over too — the intro week
 * belongs to whichever program runs first, unless the light week already did
 * its job (see `finishPostMeet`) — but a light week still running is closed,
 * because the new program starts at its own day 1.
 *
 * The exercise choices carry by what each slot is for (`carriedChoices`), so
 * moving from accumulation to intensification keeps the pause squat, the dips
 * and the cable row the lifter picked, rather than resetting every slot whose
 * key happens to differ to the book's default.
 */
export function switchProgram(state, templateId, { today = todayISO() } = {}) {
  const old = state.program;
  const next = buildProgram({
    templateId, emphasis: old.emphasis, startDate: today, meetDate: old.meetDate, choices: carriedChoices(old, templateId),
  });
  // A peak abandoned *by this switch* deliberately does not carry: the meet is
  // still on the calendar, and someone moving to the three-day week three
  // weeks out wants the block to pick them up again on the new program.
  if (old.peakDoneFor) next.peakDoneFor = old.peakDoneFor;
  // A test week sits outside any program, so changing program does not end it.
  if (old.testWeek) next.testWeek = old.testWeek;
  if (old.peak) next.events.push({ date: today, kind: 'peakEnd', meetDate: old.peak.meetDate, competed: false });
  if (old.afterMeet) {
    next.afterMeet = { ...old.afterMeet, doneAt: old.afterMeet.doneAt || today };
    if (lightWeekDone(next.afterMeet)) next.afterMeet.introPending = false;
  }
  next.events.push({ date: today, kind: 'switched', from: old.templateId, to: templateId });
  state.program = next;
  state.profile.trainingAge = TEMPLATES[templateId].trainingAge || state.profile.trainingAge;
  state.profile.daysPerWeek = TEMPLATES[templateId].daysPerWeek || state.profile.daysPerWeek;
  return next;
}

/**
 * The exercises a new program starts with, taken from the old one.
 *
 * By key where the two share one (the four- and three-day weeks do). Otherwise
 * by what the slot is for: the old slot of the same type on the same kind of
 * day, then the old slot of the same type on any day. A slot with no match
 * gets the book's default from `buildProgram`.
 */
function carriedChoices(old, templateId) {
  const tpl = TEMPLATES[templateId];
  const from = templateOf(old);
  const picked = old?.choices || {};
  const oldSlots = from.days.flatMap((d) => d.slots.map((s) => ({ s, role: d.role })))
    .filter((x) => picked[x.s.key]);
  const out = {};
  for (const d of tpl?.days || []) {
    for (const s of d.slots) {
      if (picked[s.key]) { out[s.key] = picked[s.key]; continue; }
      // A slot that names its own exercise starts on it, not on the old program's.
      if (s.pick) continue;
      const same = oldSlots.filter((x) => x.s.slotType === s.slotType);
      const match = same.find((x) => x.role === d.role) || same[0];
      if (match) out[s.key] = picked[match.s.key];
    }
  }
  return out;
}

/* ---- prescription ---------------------------------------------------- */

/** The program's own slot of a kind, and its day: what a traded slot borrows its numbers from. */
function donorSlot(tpl, slotType) {
  for (const d of tpl.days) {
    const s = d.slots.find((x) => x.slotType === slotType);
    if (s) return { slot: s, day: d.n };
  }
  return null;
}

/**
 * The slot a template slot becomes with this exercise in it.
 *
 * Usually itself. A slot traded for a different kind of work (`SLOT_TRADES`),
 * the grip holds for ab work, takes the sets, reps and RPE of the program's own
 * slot of that kind, so it runs on the book's numbers for that work (Wt Ab,
 * 3 x 10/9/8 @ RPE 6-8, pp. 265-266) and not on three timed holds at 90-110%.
 * The key stays, so in the log it is still this day's slot.
 */
export function slotFor(tpl, slot, exId) {
  const ex = byId(exId);
  if (!ex || ex.slots.includes(slot.slotType)) return slot;
  for (const type of SLOT_TRADES[slot.slotType] || []) {
    const donor = ex.slots.includes(type) ? donorSlot(tpl, type) : null;
    if (donor) return { ...donor.slot, key: slot.key, tradedFrom: slot.slotType };
  }
  return slot;
}

/** What a slot can be traded for in this program: only work the program has a slot of its own for. */
export function tradeOptions(tpl, slot) {
  return (SLOT_TRADES[slot.slotType] || []).flatMap((type) => {
    const donor = donorSlot(tpl, type);
    return donor ? optionsForSlot(type).map((exercise) => ({ exercise, slotType: type, day: donor.day })) : [];
  });
}

/**
 * Resolve one training day into concrete prescriptions.
 * Returns { template, day, week, cycle, phase, slots: [...] }
 *
 * `exercises` puts a different exercise in a slot than the program's choice,
 * by key: a session that traded a slot for today only (see `slotFor`).
 */
export function resolveDay(state, { cycle, week, day, phase, exercises = null } = {}) {
  const program = state.program;
  const tpl = templateOf(program);
  const cur = program.cursor;
  cycle = cycle ?? cur.cycle;
  week = week ?? cur.week;
  day = day ?? cur.day;
  phase = phase ?? cur.phase;

  if (phase === 'test') return resolveTestDay(state, { lifts: state.program?.testLifts });
  if (phase === 'practice') return resolvePracticeDay(state, state.program?.practice || {});
  if (phase === 'postMeet') return resolvePostMeetDay(state, { cycle, week, day, phase });

  // The peaking cycle replaces two of its sixteen days outright and deloads
  // part of a third. Everything it does not name falls through to the wave.
  const peak = peakPlanFor(program, { week, day, phase });
  if (peak?.kind === 'openers' || peak?.kind === 'primer') {
    return resolvePeakDay(state, peak.kind, { week, day, phase });
  }
  if (peak?.kind === 'meet') return resolveMeetDay(state, { week, day, phase });

  const units = state.profile.units;
  const dayDef = tpl.days.find((d) => d.n === day) || tpl.days[0];
  // Meet week is a deload the lifter does not get a vote on: the competition
  // lifts come down too, which is the one week of the year that is true.
  const isDeload = phase === 'deload' || peak?.kind === 'taper';
  const isPainWeek = phase === 'painWeek';

  // Both maxes, once per lift per day: every slot on a lift reads the same two
  // numbers, and each one is a walk over the whole log.
  const maxMemo = new Map();
  const maxesOf = (lift) => {
    if (!lift) return null;
    if (!maxMemo.has(lift)) {
      const working = workingMaxDetail(state, lift);
      maxMemo.set(lift, { working, easy: easyFromWorking(state, lift, working) });
    }
    return maxMemo.get(lift);
  };
  const intro = introWeekActive(program, { week, phase });

  const slots = dayDef.slots.map((tplSlot, i) => {
    const exId = exercises?.[tplSlot.key] ?? program.choices[tplSlot.key];
    const slot = slotFor(tpl, tplSlot, exId);
    const st = program.slots[slot.key] || {};
    const ex = byId(exId);
    // Every load below is rounded onto *this exercise's* grid, not the lifter's
    // barbell. A machine slot and a squat slot round differently.
    const loadOpts = loadOptsFor(state, exId);
    const inc = incrementOf(slot, program, units);
    const weeksInWave = loadingWeeks(program);

    // --- sets / reps -------------------------------------------------
    // A pain week sits at week `loadingWeeks + 1`, which is off the end of the
    // wave. Anything the rep raise below does not touch still has to resolve
    // against a real week, or `repsForWeek` walks past the bottom of the rep
    // range and `plannedLoad` adds a fourth increment — which is how asking for
    // relief from joint pain produced the heaviest session in the program.
    const waveWeek = isPainWeek ? Math.min(week, weeksInWave) : week;

    let sets = slot.sets;
    let reps = repsForWeek(slot, program, waveWeek);
    let targetRPE = slot.rpe ?? null;
    let rpeRange = slot.rpeRange ? [...slot.rpeRange] : null;
    let pct = pctForWeek(slot, program, waveWeek);
    let repsRaised = false;

    // Peak week 3 deloads everything the block is not made of — the variants
    // and the volume day included — while the strength-day mains keep climbing
    // to their opener and the technique work carries on. That is a per-slot
    // decision, so it cannot ride on the day-level flag.
    //
    // The book draws this line at "not a competition lift" (p. 245), which
    // leaves the volume day's bench loading at seven reps seven days out. Seven
    // reps at RPE 7 is not specificity, it is fatigue; the line that matters is
    // the one between the peak and everything else.
    const slotDeload = isDeload || (peak?.kind === 'week3' && !peakKeepsFullSets(slot, program));

    // Weeks 1-2 of the block: the same work is still loading, but at two-thirds
    // of its sets. Week 3 and meet week are handled by the deload above, which
    // already thins to two-thirds and takes the load down as well.
    const peakThinned = !slotDeload && peakSetsFor(slot, program, peak?.kind) !== slot.sets;

    if (slotDeload) {
      // Intermediate: lowest reps and lowest load of the wave, two-thirds of the sets.
      // Advanced: repeat week 3 at two-thirds sets, %1RM -5, and the bottom of
      // the book's RPE window lowered a point (below).
      sets = Math.max(1, Math.floor((slot.sets * 2) / 3));
      if (tpl.model === 'block') {
        reps = repsForWeek(slot, program, tpl.cycleWeeks);
        // The book lowers each RPE window by a point (p. 246): 7-9 becomes
        // 6-8. The card asks for the bottom of the lowered window, which is
        // two below the loading weeks' target: RPE 6 on the strength days and
        // the floor of 5 everywhere else. That is the same RPE 6 the
        // intermediate deload lands its strength work on, and it is what the
        // load below already is: week 1's anchor at week 3's reps sits two
        // reps further from failure than week 1 did. The middle of 6-8 asked
        // for a 7, and a deload that is meant to be easy came back at 7.
        if (targetRPE != null) targetRPE = Math.max(DELOAD_RPE_FLOOR, targetRPE - 2);
        // "Repeat week 3" — so the percentage is week 3's, minus five points.
        const w3pct = pctForWeek(slot, program, tpl.cycleWeeks);
        pct = w3pct == null ? null : w3pct - 5;
      } else {
        reps = repsForWeek(slot, program, weeksInWave);   // the lowest rep week
        pct = pctForWeek(slot, program, 1);               // the lightest load

        // ...and therefore a lower RPE, which has to be said out loud.
        //
        // Week 1's load was chosen so that week 1's reps landed on the slot's
        // RPE. The deload takes that same load for the wave's lowest rep count,
        // and at a fixed load every rep you do not do is one more rep in
        // reserve — so the honest target is the slot's RPE minus the reps the
        // wave walked off. On the 3-5 strength slots that is RPE 8 minus two:
        // RPE 6.
        //
        // Leaving the loading week's RPE on the card is not cosmetic. It made
        // the load window, the RPE-check suggestion and the stored history all
        // describe a hard set, so the app would tell a lifter mid-deload that
        // their own data says to put week 3's weight back on the bar.
        const dropped = repsForWeek(slot, program, 1) - reps;
        if (dropped > 0 && !slot.technique) {
          // Technique work is submaximal by design and never progresses, so it
          // is already its own deload; dropping it further says nothing.
          const floorTo = (r) => Math.max(DELOAD_RPE_FLOOR, r - dropped);
          if (targetRPE != null) targetRPE = floorTo(targetRPE);
          if (rpeRange) rpeRange = rpeRange.map(floorTo);
        }
      }
    }

    if (isPainWeek && !slotDeload && !slot.technique && !slot.timed && !slot.fixedReps && reps != null) {
      // Same sets, same RPE, reps raised until the bar load comes down. Only the
      // reps move: dropping the RPE too would make this a deload, which is the
      // thing the checklist just decided against, and cutting sets would give up
      // the volume this week exists to preserve.
      //
      // Technique work is left alone. It is 1-3 reps of skill practice at RPE 5
      // that never progresses, and taking it to twelve would not be the same
      // exercise.
      reps = Math.max(reps, PAIN_WEEK_REPS);
      pct = targetRPE != null ? pctOf1RM(reps, targetRPE) : pct;
      repsRaised = true;
    }

    if (peakThinned) sets = peakSetsFor(slot, program, peak?.kind);

    // The first loading week after a meet: same loads and RPE, two-thirds of
    // the sets. Coming off a taper, full volume is soreness, not training.
    const introThinned = intro && !slotDeload && !isPainWeek && sets > 1;
    if (introThinned) sets = Math.max(1, Math.floor((sets * 2) / 3));

    // Only the competition lifts are given a weight. See `lastTimeSlot`.
    if (!isCompetitionSlot(slot)) {
      return lastTimeSlot(state, {
        slot, i, exId, ex, loadOpts, sets, reps, targetRPE, rpeRange, peakThinned, introThinned, slotDeload,
        repsRaised, fromReps: repsRaised ? repsForWeek(slot, program, 1) : null,
      });
    }

    // --- load --------------------------------------------------------
    const submaximal = isSubmaximalWork(dayDef, slot);
    const maxes = maxesOf(slot.lift);
    const plan = plannedLoad({ state, program, slot, week: waveWeek, isDeload: slotDeload, repsRaised,
                               inc, pct, reps, targetRPE, rpeRange, submaximal, maxes, loadOpts });
    const planned = plan.load == null ? null : roundToLoadable(plan.load, loadOpts);
    const loadRange = submaximal
      ? easyBandFor(planned, reps, targetRPE, rpeRange, loadOpts)
      : bandFor(planned, reps, targetRPE, rpeRange, loadOpts);
    // The max this card's RPE is read against: the one its load was built from.
    const rateDetail = !slot.lift ? null : submaximal ? maxes?.easy : maxes?.working;
    const recordedMax = slot.lift && Number(state.maxes?.[slot.lift]?.value) > 0
      ? Number(state.maxes[slot.lift].value) : null;

    return {
      index: i,
      slot,
      slotKey: slot.key,
      exerciseId: exId,
      exercise: ex,
      role: slot.role,
      sets,
      reps,
      targetRPE,
      rpeRange,
      rpeMax: slot.rpeMax ?? null,
      pct,
      timed: !!slot.timed,
      prescription: slot.prescription || null,
      peakThinned,
      introThinned,
      /**
       * Whether *this slot* is deloaded, which is not the same question as
       * whether the day is. Peak week 3 deloads everything the block is not
       * made of while the strength-day mains carry on climbing, so a caller
       * that reads `resolved.isDeload` gets the wrong answer for half the day.
       * Anything that decides whether to push has to read this one.
       */
      slotDeload,
      plannedLoad: planned,
      loadRange,
      /**
       * One notch of whatever this exercise is loaded in.
       *
       * Worth carrying to the UI because when it is bigger than the weekly
       * increment — an eight-kilo stack against a 2.5 kg increase — the printed
       * load holds for two or three weeks and then steps. The anchor is moving
       * the whole time; the bar simply cannot say so. That is the book's own
       * answer for a lifter without small plates (p. 241: "increase the load
       * every other session"), and it reads as a broken program unless the app
       * says otherwise.
       */
      gridStep: loadStep(loadOpts),
      /**
       * What the prescribed load actually asks for, measured against the
       * lifter's working max rather than against the machinery that produced it.
       *
       * The two can drift apart, and when they do nothing downstream notices: a
       * load is prescribed, the lifter completes it, the target RPE is written
       * into the log beside it, and the app reads its own prescription back as
       * evidence. That is how a day written at RPE 5 came to be asking for 87%
       * of a tested max. The engine no longer produces that particular drift,
       * but the check is cheap and it is the only thing in here that can catch
       * the next one.
       *
       * Only computed up to `RELIABLE_E1RM_REPS`, and for the same reason that
       * constant exists everywhere else: past about six reps the table stops
       * describing individuals. Rep endurance varies far more between lifters
       * than maximal strength does, so a nine-rep set the lifter has settled on
       * by feel reads as RPE 4 against a max the table derived from their
       * triples. Left unrestricted this fired on one competition-lift slot in
       * six, almost all of them the volume day's bench, and a warning that
       * common is one nobody reads by the time it is true.
       *
       * Submaximal work is read against the max it was built from — the lower
       * of the working max and the recorded one, see `easyMaxDetail` — so the
       * figure is the cautious reading rather than the flattering one.
       */
      impliedRPE: rateDetail?.value && planned && reps && reps <= RELIABLE_E1RM_REPS
        ? rpeFor(rateDetail.value, planned, reps) : null,
      /**
       * The max a readout on this card should rate a weight against, for a
       * view that re-rates the load as the lifter steps it or types over it:
       * `easyMaxDetail` on submaximal work, the working max everywhere else —
       * the same figure `impliedRPE` above uses, so the two can never disagree
       * about the prescription itself. Null on a slot with no competition lift.
       */
      rateBasis: rateDetail?.value ? { value: rateDetail.value, basis: rateDetail.basis, lift: slot.lift } : null,
      /** The max "is this card too heavy" is judged against — see `heavyCheckMax`. */
      checkMax: checkMaxFor(rateDetail, maxes?.easy, slot.lift, loadStep(loadOpts)),
      /** The lifter's own recorded max for this lift, whatever its source, or null. */
      recordedMax,
      /** Whether that record is recent enough to bind (`RECORD_BINDS_DAYS`) — a stale one is not quoted. */
      recordedFresh: slot.lift ? recordBinds(state, slot.lift) : false,
      loadSource: plan.source,
      loadNote: plan.note,
      rpeCheckLoad: plan.rpeCheck == null ? null : roundToLoadable(plan.rpeCheck, loadOpts),
      increment: inc,
      lastTime: plan.lastTime,
    };
  });

  return {
    template: tpl,
    dayDef,
    cycle, week, day, phase,
    isDeload,
    isPainWeek,
    isTest: false,
    isIntro: intro,
    isPeak: !!peak,
    peakKind: peak?.kind || null,
    peakWeek: peak?.week || null,
    label: dayLabel(tpl, dayDef, { week, cycle, phase, peak }),
    scheduleNote: tpl.scheduleNote || null,
    why: dayDef.why || null,
    title: dayDef.title || null,
    slots,
  };
}

/**
 * A weight to aim for on a barbell variation, from the lifter's own sets on it.
 *
 * Variations lost their prescribed weight with the accessories (`lastTimeSlot`),
 * for the accessories' reason: a number carried from one machine to the next
 * meant nothing. A barbell variation is not that. The plates are the same
 * plates every time, so the same arithmetic that loads the competition lifts
 * means something here too: the best recent estimate of this exercise's max
 * (`exerciseE1RMDetail`), read back through the RPE table at today's reps and
 * today's RPE. A high-bar squat at 127.5 x 5 @ 7.5 puts the next 3 x 8 @ 7 at
 * a weight, rather than at "work up by feel".
 *
 * Only for `variation` slots on free weights the lifter has not put on a weight
 * stack, and only from an estimate that may speak for today's reps: the rule
 * `plannedLoad` uses, that a reading off a long set is only good near its own
 * rep count. With nothing on record it says nothing, and the card falls back to
 * last time.
 */
function variationSuggestion(state, { slot, exId, ex, loadOpts, reps, targetRPE }) {
  if (slot.role !== 'variation' || !ex?.freeWeight || isLadder(loadOpts?.loading)) return null;
  if (!reps || targetRPE == null) return null;
  const est = exerciseE1RMDetail(state, exId);
  if (!est?.value) return null;
  if (!est.reliable && Math.abs(est.fromReps - reps) > 2) return null;
  const load = roundToLoadable(loadFor(est.value, reps, targetRPE), loadOpts);
  return load > 0 ? { load, est } : null;
}

/* ---- accessory targets ------------------------------------------------ */

/** How far back a session of an accessory still says what to load on it today. */
const TARGET_LOOKBACK_DAYS = 42;
/** A step up bigger than this share of the weight gets a word on the card. */
const BIG_STEP = 0.06;
/** Sessions that rest, measure or change the reps: never a basis for a target, nor a failure run. */
const NOT_WORK = new Set(['deload', 'painWeek', 'test', 'practice', 'meetWeek', 'postMeet']);

/** "72 × 10, 10, 9", or "80 × 10, 72 × 10, 72 × 9" when the weights differ. */
function setsWords(sets) {
  const same = sets.every((x) => x.load === sets[0].load);
  return same
    ? `${fmtLoadBare(sets[0].load)} × ${sets.map((x) => x.reps).join(', ')}`
    : sets.map((x) => `${fmtLoadBare(x.load)} × ${x.reps}`).join(', ');
}

/**
 * A weight to aim for on an accessory: double progression on the program's reps.
 *
 * The sets, reps and RPE are the program's. The weight is the lifter's, from
 * their own last session of this exercise, because a number carried from one
 * machine to the next means nothing (`lastTimeSlot`). The rule is the old one
 * for this kind of work, with W the weight they finished on last time:
 *
 *   - every set got its reps at W or more, and none ran past the RPE asked for
 *     by more than the cards' usual point of slack: one step up from W;
 *   - otherwise: W again, until they do.
 *
 * On a rep wave the reps come down one a week at the same RPE (the advanced
 * blocks go 10, 9, 8). A rep fewer at the same weight is easier, so the step up
 * is taken only when the RPE table says the dropped rep is worth at least half
 * of it, which on a 2.5 kg plate it is and on a 7 kg pin it is not. When the
 * wave starts again at more reps, the comparison is with the last session at
 * those reps, the same week of the wave before, if it is within six weeks.
 * More reps than any recent session, or nothing recent at all, and there is
 * no target: the card says start from last time, as it always has.
 *
 * The target fills the load box and leads the card. It is never written to the
 * session as `prescribedLoad`, so lifting something else is not a short session
 * and can never count towards a stall.
 */
export function accessoryTarget(state, { exId, loadOpts = {}, sets, reps, targetRPE = null, rpeMax = null }) {
  if (!exId || !(reps > 0) || !(sets > 0)) return null;
  const work = exerciseHistory(state, exId).filter((h) => !NOT_WORK.has(h.phase) && h.targetReps > 0
    && h.sets?.length && -daysUntil(h.date) <= TARGET_LOOKBACK_DAYS);
  if (!work.length) return null;
  const latest = work[work.length - 1];
  let basis = latest.targetReps >= reps ? latest : null;
  for (let i = work.length - 1; !basis && i >= 0; i--) if (work[i].targetReps === reps) basis = work[i];
  if (!basis) return null;

  // Made: today's number of sets got their reps last time. W is then the
  // weight that many sets reached, the way a record reads a session
  // (`schemeOf`): 80, 72, 72 for ten each is three tens at 72, and a lighter
  // extra set after them does not drag it down. Not made, W is where they
  // finished, the weight they would start from now (`lastLoadOf`).
  const full = basis.sets.filter((x) => x.reps >= basis.targetReps).map((x) => x.load).sort((a, b) => b - a);
  const made = full.length >= sets;
  const W = made ? full[sets - 1] : lastLoadOf(basis);
  if (!(W > 0)) return null;
  const asked = basis.targetRPE ?? targetRPE;
  const limit = rpeMax ?? (asked != null ? asked + CARD_RPE_SLACK : null);
  const rpes = basis.sets.map((x) => x.rpe).filter((x) => x != null);
  const peak = rpes.length ? Math.max(...rpes) : null;
  const hot = limit != null && peak != null && peak > limit;
  const fewer = basis.targetReps > reps;
  // Off the grid, a step more than W rather than W rounded onto it, and the
  // card says the machine may step differently (`stepAbove`).
  const { onGrid, next } = stepAbove(W, loadOpts);
  const rpeToday = targetRPE ?? asked ?? 8;

  let outcome = made && !hot && next > W ? 'add' : 'hold';
  let worth = null;
  if (outcome === 'add' && fewer) {
    // What the dropped reps are worth at today's RPE, in weight.
    worth = W * (pctOf1RM(reps, rpeToday) / pctOf1RM(basis.targetReps, rpeToday)) - W;
    if (worth < (next - W) / 2) outcome = 'hold';
  }
  const load = outcome === 'add' ? next : W;

  const unit = state.profile?.units || 'kg';
  const last = `Last time: ${setsWords(basis.sets)}${peak != null ? `, the hardest at RPE ${fmtRPE(peak)}` : ''}.`;
  const easyBy = limit != null ? ` at RPE ${fmtRPE(limit)} or easier` : '';
  let why;
  if (outcome === 'add') {
    why = fewer
      ? `${last} Every set got its ${basis.targetReps}. Today is ${basis.targetReps - reps === 1 ? 'a rep' : `${basis.targetReps - reps} reps`} fewer at the same RPE, which the RPE table puts at about ${fmtLoadBare(Math.round((W + worth) * 2) / 2)}, so the weight goes up a step to ${fmtLoadBare(load)}.`
      : `${last} Every set got its ${basis.targetReps}, so today goes up a step to ${fmtLoadBare(load)}. It goes up again when all ${sets} sets get their ${reps}${easyBy}; until then it stays.`;
    const jump = (load - W) / W;
    if (!onGrid) {
      why += ` If your machine steps differently, take the next weight it has above ${fmtLoadBare(W)}.`;
    } else if (jump > BIG_STEP) {
      why += ` That is a big step on this ${isLadder(loadOpts?.loading) ? 'stack' : 'equipment'} (+${Math.round(jump * 100)}%), so the last set may come up short. If it does, stay at ${fmtLoadBare(load)} until it does not.`;
    }
  } else if (made && !hot) {
    // A rep fewer, but the step up is more than the rep is worth.
    why = `${last} Every set got its ${basis.targetReps}. A rep fewer is worth about ${fmtLoadBare(Math.max(0.5, Math.round(worth * 2) / 2))} ${unit}, less than the step to ${fmtLoadBare(next)}, so the weight stays at ${fmtLoadBare(W)} and the sets should feel easier.`;
  } else {
    const shortBy = !made ? `short of ${sets} × ${basis.targetReps}` : null;
    const hotBy = hot ? `past the RPE ${fmtRPE(asked ?? limit)} asked for` : null;
    why = `${last.slice(0, -1)}: ${[shortBy, hotBy].filter(Boolean).join(' and ')}. The weight stays at ${fmtLoadBare(W)} until every set gets its reps${easyBy}, then it goes up a step.`
      + (fewer ? ` Today is ${basis.targetReps - reps === 1 ? 'a rep' : `${basis.targetReps - reps} reps`} fewer, which leaves room for that.` : '');
  }

  return {
    exerciseId: exId,
    load,
    from: W,
    sets,
    reps,
    outcome,
    reason: outcome === 'add' ? 'made' : !made ? 'short' : hot ? 'hot' : 'step',
    basisDate: basis.date,
    basisReps: basis.targetReps,
    why,
  };
}

/**
 * How many of the last three working sessions of an exercise went to failure.
 *
 * Failure as a log shows it: a missed rep, a set at RPE 9.5 or more, or a set
 * short of its reps at RPE 9 or more. Read off the raw sessions rather than
 * `exerciseHistory`, which drops missed attempts, the plainest failure there is.
 */
export function failureRun(state, exId) {
  const done = (state.sessions || [])
    .filter((s) => s.status === 'done' && !NOT_WORK.has(s.phase))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.startedAt || '').localeCompare(String(b.startedAt || ''))));
  const runs = [];
  for (let i = done.length - 1; i >= 0 && runs.length < 3; i--) {
    const e = (done[i].entries || []).find((x) => x.exerciseId === exId && (x.sets || []).some((y) => y.done));
    if (!e) continue;
    runs.push(e.sets.some((x) => x.done && (x.failed || x.rpe >= 9.5 || (e.targetReps > 0 && x.reps < e.targetReps && x.rpe >= 9))));
  }
  return { of: runs.length, failed: runs.filter(Boolean).length };
}

/** A word on the card when an accessory keeps going to failure that the program does not ask for. */
function failureNote(state, { exId, ex, targetRPE, rpeMax }) {
  const asked = rpeMax ?? targetRPE;
  if (!exId || asked == null || asked > 8) return null;
  const run = failureRun(state, exId);
  if (run.failed < 2) return null;
  const name = ex?.short || ex?.name || 'this exercise';
  const left = Math.round(10 - asked);
  return {
    title: run.failed === run.of
      ? `Your last ${run.of} ${name} sessions all went to failure`
      : `${run.failed} of your last ${run.of} ${name} sessions went to failure`,
    text: `A missed rep, or a set at RPE 9.5 or more. The program asks for RPE ${fmtRPE(asked)}, about ${left} rep${left === 1 ? '' : 's'} short of failure. `
      + 'Take a little weight off and stop the sets there: the reps left in the tank are recovery the squat, bench and deadlift get back.',
  };
}

/**
 * A slot with no prescribed weight: every variation, accessory and isolation
 * slot. It keeps its sets, its reps and the RPE to aim for, and beside them is
 * what the lifter did on this exercise last time. The weight is theirs to pick.
 *
 * The wave used to prescribe these the way it prescribes a squat, and on this
 * kind of work a number was worse than no number. Accessories get done on
 * whichever machine is free, two machines that both say "40" are not the same
 * 40, and some stacks say "7" and mean nothing in kilos at all. So the
 * prescription carried from one machine to the next was routinely wrong, the
 * lifter routinely lifted something else, and each of those sessions read as
 * "the bar was lighter than prescribed": a stall, and a forced deload, off a
 * face pull. What a lifter wants to see beside a pulldown is the last pulldown.
 * The competition lifts keep their weights. There the plates are the same
 * every time, so the number means something.
 *
 * `lastLoad` is where they finished last time, for display. `startLoad` is the
 * same number pre-filled into the load box, except on a deload or a high-rep
 * week, where last time's weight is exactly what the week asks you not to lift.
 */
function lastTimeSlot(state, { slot, i, exId, ex, loadOpts, sets, reps, targetRPE, rpeRange,
                               peakThinned, introThinned, slotDeload, repsRaised, fromReps }) {
  const lastTime = lastComparable(state, slot.key, { reps, exerciseId: exId });
  const lastLoad = lastLoadOf(lastTime);
  const rpeMax = slot.rpeMax ?? null;
  const rpe = rpeRange ? `${rpeRange[0]}-${rpeRange[1]}` : targetRPE != null ? fmtRPE(targetRPE) : null;
  const aim = rpe ? `${!reps ? 'it lands' : reps === 1 ? 'the single lands' : `${reps} reps land`} at RPE ${rpe}` : 'it feels right';
  const last = lastLoad != null ? fmtLoadBare(lastLoad) : null;
  const suggest = variationSuggestion(state, { slot, exId, ex, loadOpts, reps, targetRPE });
  // A deload or a high-rep week asks for less than last time, and a timed hold
  // has no reps to progress, so neither gets a weight to aim for.
  const target = suggest || slotDeload || repsRaised || slot.timed ? null
    : accessoryTarget(state, { exId, loadOpts, sets, reps, targetRPE, rpeMax });
  const failure = slotDeload || repsRaised || slot.timed ? null : failureNote(state, { exId, ex, targetRPE, rpeMax });

  const loadNote = suggest
    ? `${slotDeload ? 'Deload: ' : repsRaised ? `High-rep week, ${reps} reps instead of ${fromReps}: ` : ''}`
      + `${fmtLoadBare(suggest.load)} for ${reps} rep${reps === 1 ? '' : 's'} at RPE ${rpe}, worked out from your recent sets on this lift, `
      + `which put your max at about ${fmtLoadBare(Math.round(suggest.est.value * 2) / 2)} (${suggest.est.fromReps} rep${suggest.est.fromReps === 1 ? '' : 's'} on ${fmtDate(suggest.est.date)}). `
      + 'It is a starting point, not a prescription: if the first set lands off the RPE, move the weight, and nothing here counts as a stall.'
    : target
    ? target.why
    : !lastTime
    ? `First time on this one. Work up until ${aim}, then log it — next time the app shows you what you did here.`
    : slotDeload
      ? `Deload: go lighter than last time's ${last}, so ${aim}.`
      : repsRaised
        ? `High-rep week: ${reps} reps instead of ${fromReps}, so take weight off last time's ${last} until ${aim}.`
        : `No set weight here: start from last time's ${last} and adjust so ${aim}. `
          + 'Log whatever the machine says, even a pin number. Nothing here is checked against a set weight.';

  return {
    index: i,
    slot,
    slotKey: slot.key,
    exerciseId: exId,
    exercise: ex,
    role: slot.role,
    sets,
    reps,
    targetRPE,
    rpeRange,
    rpeMax: slot.rpeMax ?? null,
    // No max to take a percentage of.
    pct: null,
    timed: !!slot.timed,
    prescription: slot.prescription || null,
    peakThinned,
    introThinned,
    slotDeload,
    plannedLoad: null,
    lastLoad,
    /**
     * A weight for a barbell variation, worked out from the lifter's own sets
     * on it (`variationSuggestion`), or null. It is a suggestion, not a
     * prescription: it pre-fills the load box, and it is never written to the
     * session as `prescribedLoad`, so going lighter is not a short session.
     */
    suggestedLoad: suggest?.load ?? null,
    /**
     * An accessory's weight to aim for (`accessoryTarget`), or null: last time's
     * weight or one step up, by whether every set got its reps. Like the
     * suggestion above it fills the load box and is stored with the session,
     * and is never a prescription.
     */
    target,
    /** A word when this exercise keeps going to failure the program does not ask for (`failureNote`). */
    failureNote: failure,
    startLoad: suggest ? suggest.load : target ? target.load : slotDeload || repsRaised ? null : lastLoad,
    loadRange: null,
    gridStep: loadStep(loadOpts),
    impliedRPE: null,
    rateBasis: null,
    checkMax: null,
    recordedMax: null,
    recordedFresh: false,
    loadSource: suggest ? 'exerciseEstimate' : target ? 'target' : lastTime ? 'lastTime' : 'discover',
    loadNote,
    rpeCheckLoad: null,
    // Nothing progresses on a schedule here, so there is no increment to explain.
    increment: null,
    lastTime,
  };
}

/**
 * Where the suggested load comes from, in priority order:
 *   0. work that is submaximal by prescription: a percentage of the lower of the
 *      working max and the recorded one (`easyMaxDetail`), recomputed every week
 *      and never waved
 *   1. the wave anchor from this cycle's week 1, plus one increment per week
 *   2. the %1RM reference against the working max
 *   3. what your own recent RPE data implies for these reps at this RPE
 *   4. nothing — you work up by feel and the app learns from it
 *
 * `maxes` is `{ working, easy }` for the slot's lift, computed once per day by
 * `resolveDay`; it is looked up here when a caller does not pass it.
 */
function plannedLoad({ state, program, slot, week, isDeload, repsRaised, inc, pct, reps, targetRPE, rpeRange,
                       submaximal = false, maxes = null, loadOpts = null }) {
  const st = program.slots[slot.key] || {};
  const hist = slotHistory(state, slot.key);
  const last = hist.length ? hist[hist.length - 1] : null;

  const targetForRPE = rpeRange ? (rpeRange[0] + rpeRange[1]) / 2 : targetRPE;
  // The same supersession the working max applies: a reading older than the
  // lifter's newest measured single is not what they can do now.
  const detail = slotE1RMDetail(state, slot.key, { since: singleSinceFor(state, slot.lift) });
  const est = detail?.value ?? null;

  // Whether the estimate is allowed to argue with the program today.
  //
  //  - On a deload the load *is* the prescription: it was picked to be light,
  //    not to hit an RPE, so a second opinion drawn from loading weeks can only
  //    argue for more weight, which is the one thing a deload must not do.
  //  - An estimate that came off a set of twelve is only good for prescribing
  //    around twelve. The bias in a high-rep e1RM cancels when you prescribe at
  //    the reps you measured and compounds when you do not, so an unreliable
  //    estimate may only speak near its own rep count.
  const canCheck = detail && (detail.reliable || Math.abs(detail.fromReps - reps) <= 2);
  const rpeCheck = !isDeload && !submaximal && canCheck && est && reps && targetForRPE
    ? loadFor(est, reps, targetForRPE)
    : null;

  // 0. Work the program prescribes to be easy is pinned to the lifter's max and
  //    recomputed from scratch every week. It is never waved.
  //
  //    A wave is a ratchet. It adds an increment a week and relies on a set
  //    failing to tell it when to stop — which is why `completeSession` can
  //    afford to exempt this work from stalls: three triples at RPE 8 are
  //    perfectly completable, so there is nothing here that *can* fail. What
  //    that leaves is a ratchet with nothing pushing back on it. Left alone it
  //    climbed 5 kg a week and another 5 kg a cycle against a max that moves
  //    about 5 kg a cycle in total, and three cycles in, a day labelled "RPE 5 —
  //    deliberately easy" was asking for triples at 87% of a tested max: RPE 8,
  //    on the day whose entire purpose is to add skill without adding fatigue.
  //
  //    Pinned to the max it finally behaves the way the day is described. The
  //    load moves when the max moves, and not because a week passed.
  //
  //    *Which* max is the second half of the fix. The working max is allowed to
  //    run ahead of what the lifter has recorded on the strength of RPE calls,
  //    and the calls it rests on are the ones this day cannot check — see
  //    `easyMaxDetail`. So this is a percentage of the lower of the two. On the
  //    log that prompted it, a 150 kg squat tested on 10 September and a
  //    working max of 156.4 read off a triple from 22 August, the day asked for
  //    127.5 x 2 "at RPE 5" with 130 at the top of its window: RPE 7 against
  //    the number the lifter had actually squatted.
  if (submaximal && slot.lift) {
    const max = (maxes || { easy: easyMaxDetail(state, slot.lift) }).easy;
    // Two ceilings, and the lower one wins. `pct` is the book's printed band for
    // the slot; `rpePct` is what the slot's own RPE target allows. They disagree
    // by half a point of RPE at the top of the range, and on a day that exists
    // to stay at RPE 5 the RPE is the promise being made.
    const rpePct = reps && targetForRPE ? pctOf1RM(reps, targetForRPE) : null;
    const p = pct == null ? rpePct : (rpePct == null ? pct : Math.min(pct, rpePct));
    if (max?.value && p != null) {
      const rpe = normalizeRPE(targetForRPE);
      // Half up, and past the float error in the product: 81.1% of 150 is
      // 121.65, which `toFixed` alone prints as 121.6.
      const tenth = (v) => String(Math.round((Number(v) + 1e-9) * 10) / 10);
      const label = maxBasisLabel(max, slot.lift);
      // The note states the arithmetic all the way to the bar: the target
      // percentage, what it comes to, and what that loads as. The caption beside
      // the load prints the loaded weight over the max (`pctCaption`), which is
      // a few tenths off the target once the plates have had their say — 81.1%
      // here, 81.7% there — and without the middle step the note and the caption
      // read as two different answers about the same bar.
      const exact = (max.value * p) / 100;
      const loaded = loadOpts ? roundToLoadable(exact, loadOpts) : null;
      const onBar = !(loaded > 0) || Math.abs(loaded - Number(tenth(exact))) < 1e-9 ? ''
        : isLadder(loadOpts?.loading) ? ` — ${fmtLoadBare(loaded)} is the nearest it loads` : ` — ${fmtLoadBare(loaded)} on your plates`;
      const sum = `${+p.toFixed(1)}% of ${label}, is ${tenth(exact)}${onBar}.`;
      // Two notes, because the load moves for two different reasons. Built
      // off the recorded figure it moves only when a new max is recorded; built
      // off the working max — which is already the lower of the two — it moves
      // with that. The recorded figure is only named in the second case when it
      // is genuinely higher, so the note never offers a choice that was not one.
      const higherRecord = max.basis !== 'recorded' && max.recorded?.value > max.value + 0.05;
      const note = max.basis === 'recorded'
        ? `${sum} It is built from that rather than from the app's working max, ${tenth(max.working)}, because `
          + `easy work takes the lower of the two: an easy day that comes out light costs nothing and one that comes `
          + `out heavy costs fatigue. It stays at RPE ${rpe} and moves when you record a new max, not when a week goes by; `
          + `a max you record holds for six weeks from the day you record it.`
        : sum
          + (higherRecord ? ` That is lower than the ${tenth(max.recorded.value)} you recorded, and easy work is built from the lower of the two.` : '')
          + ` It stays at RPE ${rpe}, so it moves when that max does, not when a week goes by.`;
      return {
        load: exact,
        source: 'submax',
        note,
        rpeCheck: null,
        lastTime: last,
      };
    }
  }

  // A high-rep week has to leave the wave behind: the anchor was chosen for a
  // set of five, and this is a set of twelve at the same RPE. Scale it through
  // the RPE table instead — the ratio of percentages is the whole conversion,
  // and it stays tied to the lifter's own anchor rather than to an estimate.
  if (repsRaised && st.week1Load) {
    const fromReps = repsForWeek(slot, program, 1);
    const a = fromReps && targetForRPE ? pctOf1RM(fromReps, targetForRPE) : null;
    const b = reps && targetForRPE ? pctOf1RM(reps, targetForRPE) : null;
    // When the slot already lived at these reps the ratio is 1 and this lands
    // exactly on the week-1 anchor, which is the right answer: for a leg curl
    // prescribed 8-12, the high-rep week simply is its week 1.
    if (a && b) {
      return {
        load: (st.week1Load * b) / a,
        source: 'painWeek',
        note: reps === fromReps
          ? `High-rep week: this slot already lives at ${reps} reps, so it runs at its week-1 load.`
          : `High-rep week: same sets, same RPE, ${reps} reps instead of ${fromReps} so the bar load drops. This is converted from your week-1 anchor through the RPE table — nobody can predict a ${reps}RM from a ${fromReps}RM, so treat it as a starting guess and let the RPE decide.`,
        rpeCheck,
        lastTime: last,
      };
    }
  }

  if (isDeload) {
    const anchor = st.week1Load;
    if (anchor) return { load: anchor, source: 'deload', note: 'Deload: week 1 load, week 3 reps, two-thirds of the sets. It should feel easy — that is the prescription, not a bonus.', rpeCheck, lastTime: last };
  }

  // 1. wave anchor
  if (st.week1Load) {
    const load = st.week1Load + inc * (week - 1);
    return {
      load,
      source: 'wave',
      note: week === 1
        ? 'Week 1 anchor — carried from last cycle plus one increment.'
        : `Week ${week} of the wave: ${week - 1} × ${inc} above this cycle's week 1.`,
      rpeCheck,
      lastTime: last,
    };
  }

  // 2. %1RM reference against the working max
  if (pct != null && slot.lift) {
    const max = maxes ? maxes.working : workingMaxDetail(state, slot.lift);
    if (max?.value) {
      return {
        load: (max.value * pct) / 100,
        source: 'pct',
        note: `${pct}% of ${maxBasisLabel(max, slot.lift)} — a reference. Adjust so set 1 lands on the target RPE.`,
        rpeCheck,
        lastTime: last,
      };
    }
  }

  // 3. inferred from your own logged RPE
  if (rpeCheck) {
    return {
      load: rpeCheck,
      source: 'estimated',
      note: 'Estimated from your recent sets on this exercise. Treat it as a starting guess.',
      rpeCheck: null,
      lastTime: last,
    };
  }

  // 4. work up by feel
  return {
    load: null,
    source: 'discover',
    note: targetForRPE
      ? `First time on this one. Work up until ${reps} reps feels like RPE ${targetForRPE}, then log it — the app takes over from here.`
      : 'First time on this one. Work up by feel and log what you do.',
    rpeCheck: null,
    lastTime: last,
  };
}

/**
 * The loadable weight window to aim for — an objective target for lifters who
 * would rather not stake the session on an RPE call made mid-set.
 *
 * Both ends are rounded onto the lifter's own plate grid, so every number in a
 * displayed range is a weight that can literally be loaded. Because rounding is
 * monotonic and the band is built around `load`, the prescribed load always
 * falls inside the window.
 *
 * A program-declared rpeRange is used as-is; a single target RPE gets
 * ± RPE_TOLERANCE. `exact` means the window came out narrower than the smallest
 * available plate jump, so there is only one weight to aim for.
 */
function bandFor(load, reps, targetRPE, rpeRange, loadOpts) {
  if (load == null || !reps) return null;
  const center = rpeRange ? (rpeRange[0] + rpeRange[1]) / 2 : targetRPE;
  if (center == null) return null;

  const band = loadBand(load, reps, center, rpeRange
    ? { low: rpeRange[0], high: rpeRange[1] }
    : { tolerance: RPE_TOLERANCE });
  if (!band) return null;

  const low = roundToLoadable(band.low, loadOpts);
  const high = roundToLoadable(band.high, loadOpts);
  if (low == null || high == null) return null;
  return { low: Math.min(low, high), high: Math.max(low, high), exact: low === high };
}

/**
 * The same window for work that is meant to be easy, topped at the prescription.
 *
 * A window centred on the load hands the lifter a number above it, and on a
 * technique day that number is the one that gets loaded. A lifter reading
 * "Aim for 125 – 130" under a 127.5 prescription reads 130, and 130 x 2 against
 * a 150 kg squat is RPE 7 on a day written at 5: the upper half of a symmetric
 * band is exactly the half an RPE-5 day has no use for. Nothing is lost by
 * cutting it off, because an easy set that comes out lighter than planned is
 * still an easy set — and nothing on an easy day ever fails to tell the app it
 * was too heavy.
 *
 * So the top of the window is the prescribed load itself and the bottom is the
 * light end of the tolerance: RPE target − `RPE_TOLERANCE`, or the bottom of a
 * declared RPE range. For a technique double off a 150 kg squat that is
 * "Aim for 120 – 122.5".
 */
function easyBandFor(load, reps, targetRPE, rpeRange, loadOpts) {
  if (load == null || !reps) return null;
  const center = rpeRange ? (rpeRange[0] + rpeRange[1]) / 2 : targetRPE;
  if (center == null) return null;
  const band = loadBand(load, reps, center, { low: rpeRange ? rpeRange[0] : center - RPE_TOLERANCE, high: center });
  if (!band) return null;
  const low = roundToLoadable(band.low, loadOpts);
  if (low == null) return null;
  const lo = Math.min(low, load);
  return { low: lo, high: load, exact: lo === load };
}

function dayLabel(tpl, dayDef, { week, cycle, phase, peak }) {
  if (dayDef.off) return 'Rest day';
  if (dayDef.meet) return 'Meet day';
  if (peak?.kind === 'taper') return `Meet week · Day ${dayDef.n} · Taper`;
  if (peak) return `Peak week ${peak.week} · Day ${dayDef.n} · ${dayDef.label}`;
  if (phase === 'deload') return `Deload · Day ${dayDef.n}`;
  if (phase === 'postMeet') return `Post-meet week · Day ${dayDef.n}`;
  if (phase === 'painWeek') return `High-rep week · Day ${dayDef.n}`;
  return `${tpl.name.includes('Advanced') ? tpl.block ? cap(tpl.block) : 'Block' : 'Week'} ${week} · Day ${dayDef.n} · ${dayDef.label}`;
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/* ---- session lifecycle ----------------------------------------------- */

export function startSession(state, position) {
  const resolved = resolveDay(state, position);
  return {
    id: uid('ses'),
    date: todayISO(),
    startedAt: new Date().toISOString(),
    endedAt: null,
    status: 'active',
    templateId: state.program.templateId,
    // The unit these loads get written in. Switching units later leaves them
    // alone, so this is the only record of what the numbers mean.
    units: state.profile.units,
    cycle: resolved.cycle,
    week: resolved.week,
    day: resolved.day,
    phase: resolved.phase,
    ...(resolved.practiceKind ? { practiceKind: resolved.practiceKind } : {}),
    entries: resolved.slots.map((s) => ({
      slotKey: s.slotKey,
      exerciseId: s.exerciseId,
      targetSets: s.sets,
      targetReps: s.reps,
      targetRPE: s.targetRPE,
      rpeRange: s.rpeRange,
      // What the program asked for, kept apart from `plannedLoad` and never
      // written to again. `plannedLoad` is the *working* load: logging a set at
      // a different weight carries it forward to the remaining sets, so by the
      // end of an exercise it holds whatever the lifter chose. Comparing that
      // against itself is how "did you lift what you were asked for" came out
      // yes on a session where the answer was no, and no on one where the
      // prescription was simply not loadable.
      //
      // A slot with no prescription (`lastTimeSlot`) starts its working load
      // where the lifter finished last time, so the same machine is one tap —
      // but `prescribedLoad` stays empty, because nothing was prescribed.
      prescribedLoad: s.plannedLoad ?? null,
      // A barbell variation's suggested weight (`variationSuggestion`), kept
      // with the session so the card shows the number its sets were filled
      // with, not one worked out again later. See `syncSuggestedLoads`.
      suggestedLoad: s.suggestedLoad ?? null,
      // An accessory's weight to aim for (`accessoryTarget`), for the same
      // reason, and the exercise it was worked out for: a swap makes it stale.
      target: s.target ?? null,
      targetFor: s.exerciseId ?? null,
      plannedLoad: s.plannedLoad ?? s.startLoad ?? null,
      pct: s.pct,
      note: '',
      sets: Array.from({ length: s.sets }, (_, i) => ({ load: s.setLoads?.[i] ?? s.plannedLoad ?? s.startLoad ?? null, reps: null, rpe: null, done: false, ts: null })),
    })),
    sessionRPE: null,
    notes: '',
    readiness: null,
  };
}

/**
 * Put a running session's untouched variation cards on their suggested weight.
 *
 * The weight on a card is the one stored in the session when it started; the
 * suggestion beside it used to be worked out again every time the card was
 * drawn. Anything that touched one and not the other split them, and the card
 * showed two weights. The way it happened first: the app opened on the cached
 * version from before suggestions existed, the session started on last time's
 * 120, and after the update the card suggested 117.5 next to it.
 *
 * So the suggestion is stored with the session (`startSession`), the card shows
 * the stored one, and this brings a card back in line when the two disagree: on
 * launch, and after a swap. It only touches a card with nothing prescribed and
 * nothing logged, and only when the suggestion itself is new to it, so a weight
 * the lifter stepped to by hand stays where they put it. Each card is resolved
 * as the exercise actually on it, so a swap for today gets that exercise's
 * suggestion, not the program's. Returns how many cards moved.
 */
export function syncSuggestedLoads(state, ses) {
  if (!state?.program || ses?.status !== 'active') return 0;
  let resolved;
  try {
    const exercises = Object.fromEntries((ses.entries || []).map((e) => [e.slotKey, e.exerciseId]));
    resolved = resolveDay(state, { cycle: ses.cycle, week: ses.week, day: ses.day, phase: ses.phase, exercises });
  } catch {
    return 0;   // runs at launch: an odd old session must not stop the app from drawing
  }
  let moved = 0;
  for (const e of ses.entries || []) {
    if (e.prescribedLoad != null || (e.sets || []).some((x) => x.done)) continue;
    const slot = resolved.slots?.find((x) => x.slotKey === e.slotKey);
    const sug = slot?.suggestedLoad ?? null;
    if (sug != null) {
      if (e.suggestedLoad === sug) continue;
      e.suggestedLoad = sug;
      e.plannedLoad = sug;
      for (const set of e.sets || []) set.load = sug;
      moved++;
      continue;
    }
    // An accessory's target, worked out once for the exercise on the card: a
    // session started before targets existed has none yet, and a swap leaves
    // the old exercise's. Otherwise it stays as it was, so a weight typed into
    // the box is never overwritten by one worked out again.
    if (e.targetFor === e.exerciseId) continue;
    e.targetFor = e.exerciseId;
    e.target = slot?.target ?? null;
    if (e.target) {
      e.plannedLoad = e.target.load;
      for (const set of e.sets || []) set.load = e.target.load;
      moved++;
    }
  }
  return moved;
}

/**
 * Throw away a session that was started and not wanted.
 *
 * Starting a session is how you find out what is in one, so it has to be
 * undoable — otherwise the only way out of a session opened out of curiosity is
 * to finish it, which writes a training day that never happened into the log and
 * moves the cycle on.
 *
 * Only an unfinished session can go. A completed one is history, and history
 * that can be deleted by a stray tap is not history; the caller gets a null back
 * rather than an exception so a double-tap on the button is harmless.
 *
 * Nothing else needs unwinding: `startSession` is pure — the cursor only moves in
 * `completeSession` — so discarding leaves the program exactly where it was.
 */
export function discardSession(state, sessionId) {
  const i = (state.sessions || []).findIndex((x) => x.id === sessionId);
  if (i < 0) return { discarded: null };
  const ses = state.sessions[i];
  if (ses.status === 'done') return { discarded: null };

  const logged = (ses.entries || []).reduce((n, e) => n + (e.sets || []).filter((x) => x.done).length, 0);
  state.sessions.splice(i, 1);
  if (state.activeSessionId === sessionId) state.activeSessionId = null;
  if (ses.phase === 'test' && state.program) delete state.program.testLifts;
  if (ses.phase === 'practice' && state.program) delete state.program.practice;
  return { discarded: { id: ses.id, phase: ses.phase, date: ses.date, logged } };
}

/**
 * Correct a logged set to what actually happened: the bar did not go up.
 *
 * The session screen has had a "missed" button since mid-September; the logs
 * from before it do not know that. A 180 kg deadlift missed on a test day
 * sits in them as a completed 180 x 1 @ RPE 10, and nothing in the correction
 * sheet could fix it — it only edits loads, reps and RPEs, and only to reps
 * above zero. So the one fact that should hold a working max down, and keep a
 * goal from being called "already yours", was unrecordable, and an opener at
 * the lifter's best-ever pull followed from it.
 *
 * This writes exactly the set `markMissed` in views/session.js writes — reps 0,
 * no RPE, `failed`, `done` — so every reader downstream already knows what it
 * means: `slotHistory` drops it, `missedAttempts` finds it, and the working max
 * is held a platform step under it for `MISS_MEMORY_DAYS`. And it appends one
 * record to `session.corrections` in the shape the correction sheet appends
 * (`{ at, slotKey, setIndex, field, from, to }`, field 'missed'), so it shows on
 * the session and travels with it into every backup and every sync — the
 * caller still has to enqueue the session, as the sheet does. The record also
 * carries `was`, the reps and RPE the set held before, because a correction
 * that throws away what it corrected is not traceable.
 *
 * `missed: false` is the undo: the set's reps come back from `reps` — the
 * number the lifter types — or, failing that, from the `was` of the correction
 * that marked it. It does not re-run anything `completeSession` already worked
 * out from the session, for the reason the correction sheet gives.
 *
 * `at` is the correction's timestamp, as the sheet writes it; `today` is
 * accepted in its place (a date or a full ISO time), so a caller that already
 * carries the app's notion of today can pass that. Neither changes the
 * session's own date — the miss happened when the session did.
 *
 * Mutates `session`; call it inside `store.update`. Returns the correction
 * record, or null when there was nothing to do.
 */
export function markSetMissed(session, slotKey, i, { at = null, today = null, missed = true, reps = null, rpe = null } = {}) {
  const entry = (session?.entries || []).find((e) => e.slotKey === slotKey);
  const set = entry?.sets?.[i];
  if (!set) return null;
  at = at || today || new Date().toISOString();

  let record;
  if (missed) {
    if (set.failed) return null;
    record = { at, slotKey, setIndex: i, field: 'missed', from: false, to: true,
               was: { reps: set.reps ?? null, rpe: set.rpe ?? null } };
    entry.sets[i] = {
      ...set,
      load: set.load ?? entry.plannedLoad,
      reps: 0, rpe: null, failed: true, done: true,
      ts: set.ts || at,
    };
  } else {
    if (!set.failed) return null;
    const marked = [...(session.corrections || [])].reverse()
      .find((c) => c.slotKey === slotKey && c.setIndex === i && c.field === 'missed' && c.to === true);
    const n = reps != null ? parseNum(reps) : marked?.was?.reps ?? null;
    if (!(n > 0) || !Number.isInteger(n)) return null;
    // An RPE typed now is range-checked rather than clamped, for the reason the
    // correction sheet gives: clamping turns a typo into a plausible number.
    const typed = rpe != null ? parseNum(rpe) : null;
    if (typed != null && (typed < RPE_MIN || typed > RPE_MAX)) return null;
    const r = typed != null ? normalizeRPE(typed) : reps == null ? marked?.was?.rpe ?? null : null;
    record = { at, slotKey, setIndex: i, field: 'missed', from: true, to: false, was: { reps: 0, rpe: null } };
    entry.sets[i] = { ...set, reps: n, rpe: r, failed: false, done: true };
  }
  session.corrections = [...(session.corrections || []), record];
  return record;
}

/**
 * Fold a test day's singles into the lifter's recorded maxes.
 *
 * Only a completed single counts. A missed third attempt is information about
 * the day, not about the lifter, and writing it in as a max would hand the next
 * cycle a number the lifter has never actually lifted.
 *
 * On the platform the max is the bar, not what the table reads off it. A test
 * day turns 100 x 1 at RPE 9 into 104.7, which is a fair estimate; a meet that
 * went 100 made and 110 missed has a result, and the result is 100. Writing
 * 104.7 down as "tested" hands the lifter a number they never lifted with the
 * one label that says they did.
 */
function recordTestedMaxes(state, session, { platform = false } = {}) {
  const notes = [];
  for (const entry of session.entries) {
    const def = TEST_DAY.slots.find((x) => x.key === entry.slotKey);
    if (!def) continue;
    // Reps of zero are missed attempts. They are the most important thing on a
    // meet card and the least useful thing in a max, so they are filtered out
    // here and kept in the log for the summary to show.

    const singles = (entry.sets || []).filter((x) => x.done && !x.failed && x.load > 0 && x.reps >= 1);
    if (!singles.length) continue;

    // The heaviest completed set, expressed as a one-rep max. A clean double at
    // the end is worth more than a missed single, and the table knows it.
    //
    // The heaviest, not whichever set reads highest. Picking the best e1RM let
    // an opener extrapolate past the attempts that followed it: 172.5 called
    // RPE 7 reads 193.4, so a lifter who then made 180 and missed 190 was told
    // his deadlift max was 193.4, and one who made 190 at 9.5 was told "180 x 1
    // recorded". The attempts above the opener are the test; the opener is the
    // warm-up that counts.
    const e1 = (x, rpe = x.rpe ?? 10) => e1RM(x.load, x.reps, rpe) || x.load;
    const best = singles.reduce((a, b) => {
      if (b.load !== a.load) return b.load > a.load ? b : a;
      if (b.reps !== a.reps) return b.reps > a.reps ? b : a;
      return e1(b) > e1(a) ? b : a;
    }, singles[0]);
    let rpe = best.rpe ?? 10;
    let value = platform ? best.load : +e1(best).toFixed(1);

    // A miss above it answers the RPE call on it. "RPE 8.5" on 180 says 190
    // was there; a 190 that did not move says it was not. So when the call
    // reaches a weight that was missed, it is set aside and the set is read as
    // everything the lifter had. Short of that, the max is still held one step
    // under the miss — the rule the working max keeps (`workingMaxDetail`), so
    // the two never disagree about a bar that did not go up. Never below the
    // weight that did.
    let wall = null;
    let disproved = false;
    if (!platform) {
      const missed = (entry.sets || []).filter((x) => x.done && x.failed && x.load > best.load).map((x) => x.load);
      const step = (session.units || state.profile?.units) === 'lb' ? 5 : 2.5;
      const lowest = missed.length ? Math.min(...missed) : null;
      if (lowest != null && value >= lowest) {
        wall = lowest; disproved = true; rpe = 10;
        value = +Math.max(best.load, Math.min(e1(best, 10), wall - step)).toFixed(1);
      } else if (lowest != null && value > lowest - step) {
        wall = lowest;
        value = +Math.max(best.load, lowest - step).toFixed(1);
      }
    }
    const prev = state.maxes?.[def.lift]?.value || 0;

    state.maxes[def.lift] = {
      value,
      date: session.date,
      source: 'tested',
      reps: best.reps,
      fromLoad: best.load,
      fromRPE: rpe,
    };
    const missNote = wall == null ? ''
      : disproved ? ` ${wall} did not go, so ${best.load} is read as all you had today rather than at the RPE you called it.`
      : ` ${wall} did not go, so the max is held a step under it.`;
    notes.push({
      kind: 'tested',
      title: value > prev ? `New ${def.lift} max` : `${def.lift.charAt(0).toUpperCase() + def.lift.slice(1)} tested`,
      slotKey: entry.slotKey,
      text: (value > prev && prev > 0
        ? `${best.load} × ${best.reps} recorded. Your ${def.lift} max is now ${value}, up ${+(value - prev).toFixed(1)} from ${prev}. Every load the program gives you from here is built on this number.`
        : `${best.load} × ${best.reps} recorded as your ${def.lift} max (${value}).`) + missNote,
    });
  }
  return notes;
}

/**
 * How far under its prescription a day's heaviest set can sit and still count
 * as the weight that was asked for — 5%, or 7 kg on a 140 kg squat. See
 * `entryShortfall`.
 */
export const LIGHT_BAR_SLACK = 0.05;

/**
 * How far short of the prescription an entry came, and how seriously.
 *
 * The book is explicit that these are not the same question. Missing reps
 * "should only occasionally occur in pursuit of the planned progression on your
 * final sets. This will happen as you push the limits of your strength week to
 * week and cycle to cycle" (p. 243) — that is the program working, not failing.
 * A stall is being "unable to complete the progression as outlined on a given
 * exercise" (p. 244), and the novice version of the same rule spells out what
 * that looks like: "if you go two weeks in a row and do not get your target
 * repetitions" (p. 241).
 *
 * So one rep off the last set is `soft`. Everything that is not that is `hard`:
 * a weight that did not go up, a first set that fell short, more than one set
 * short, two or more reps missing, or a day whose heaviest set never got within
 * reach of the weight asked for. Neither is a stall on its own: that takes two
 * short sessions running on the same lift (`assessStalls`).
 *
 * "Within reach" is the larger of one notch of whatever the exercise loads in
 * (`step`) and `LIGHT_BAR_SLACK` of the prescription. The notch is there so a
 * prescription of 74.5 kg on a stack that stops at 72 is not a shortfall every
 * single week; the slack is there because the RPE is the prescription and the
 * number is a guess at it, and a lifter who takes 2.5 kg off a 130 kg squat
 * because the warm-ups felt slow is doing what the program asks, not failing
 * it. And it is the heaviest set that is compared, not every set: working up
 * to the weight, or taking a little off the last set to keep the reps, is not
 * a bar that was too heavy.
 *
 * Only `prescribedLoad` counts as a prescription. It used to fall back to
 * `plannedLoad`, which is the working load and ends a session holding the last
 * weight logged, so a lifter who worked up across the sets — 40, then 45 on a
 * slot with no weight on it at all — was told the first set was lighter than
 * prescribed.
 */
export function entryShortfall(entry, { step = 0 } = {}) {
  const done = (entry?.sets || []).filter((s) => s.done);
  const targetSets = entry?.targetSets || done.length;
  const missingSets = Math.max(0, targetSets - done.length);
  if (!done.length) return { kind: missingSets ? 'hard' : 'none', reasons: missingSets ? ['nothing logged'] : [] };

  const target = entry.targetReps;
  const prescribed = entry.prescribedLoad ?? null;

  const reasons = [];
  const shortAt = [];
  let worstReps = 0;
  let failed = false;

  done.forEach((s, i) => {
    let short = false;
    if (s.failed) { failed = true; short = true; }
    if (target != null && s.reps != null && !s.failed && s.reps < target) {
      worstReps = Math.max(worstReps, target - s.reps);
      short = true;
    }
    if (short) shortAt.push(i);
  });

  const lifted = done.filter((s) => !s.failed && s.load > 0).map((s) => s.load);
  const slack = prescribed != null ? Math.max(0, step, prescribed * LIGHT_BAR_SLACK) + 1e-6 : 0;
  const lightBar = prescribed != null && lifted.length > 0 && Math.max(...lifted) < prescribed - slack;

  if (!shortAt.length && !missingSets && !lightBar) return { kind: 'none', reasons: [] };

  // Ordered so `reasons[0]` is the most serious thing that happened, because
  // that is the one the note in front of the lifter quotes.
  if (failed) reasons.push('a weight that did not go up');
  if (lightBar) reasons.push(`the bar stayed well under the ${fmtLoadBare(prescribed)} prescribed`);
  if (shortAt.includes(0)) reasons.push('the first set fell short');
  if (shortAt.length > 1) reasons.push(`${shortAt.length} sets fell short`);
  if (worstReps > 1) reasons.push(`${worstReps} reps short on a set`);
  if (missingSets) reasons.push(`${missingSets} set${missingSets === 1 ? '' : 's'} not logged`);
  if (!reasons.length && worstReps === 1) reasons.push('a rep short on the last set');

  const hard = failed || lightBar || shortAt.includes(0) || shortAt.length > 1 || worstReps > 1 || missingSets > 1;
  return { kind: hard ? 'hard' : 'soft', reasons, shortSets: shortAt.length, missingSets, repsShort: worstReps };
}

/**
 * Did a slot fall short of what was prescribed, at all?
 *
 * The loose question, which is the one a session summary wants to answer. The
 * progression engine asks the strict one through `entryShortfall`.
 */
export function entryStalled(entry, opts) {
  return entryShortfall(entry, opts).kind !== 'none';
}

/** The summary's word on a session timed to its last set rather than to a late Finish. */
function timedNote(session, tapped) {
  const gap = (Date.parse(tapped) - Date.parse(session.endedAt)) / 60000;
  const mins = sessionMinutes(session);
  return {
    kind: 'timed',
    title: 'Timed to your last set',
    text: `Finish came ${gapWords(gap)} after your last set, logged ${whenWords(session.endedAt, tapped)}, so the session ends there${mins != null ? `: ${mins} minutes` : ''}. Nothing else changes: every set counts as logged.`,
  };
}

/**
 * Close out a session: fold what actually happened back into the program's
 * progression state and advance the cursor.
 */
export function completeSession(state, sessionId) {
  const program = state.program;
  const tpl = templateOf(program);
  const session = state.sessions.find((s) => s.id === sessionId);
  if (!session) return { state, notes: [] };

  const notes = [];
  // A program carrying marks from the old stall rules is brought up to date
  // before this session is read against them.
  reviewStalls(state);

  session.status = 'done';
  // A Finish tapped long after the last set was a Finish forgotten: the
  // session is timed to that set, and the summary says so.
  const tapped = new Date().toISOString();
  session.endedAt = sessionEnd(session, tapped) || tapped;
  if (session.endedAt !== tapped) notes.push(timedNote(session, tapped));

  // A test day sits outside the program: it is not part of a wave, so it has no
  // anchor to set and nothing it can stall. What it does have is the best data
  // the app will ever get about this lifter, so it writes the maxes.
  if (session.phase === 'test') {
    notes.push(...recordTestedMaxes(state, session));
    return { state, notes };
  }

  // Practice singles sit outside the program too, and unlike a test they
  // measure nothing: no max, no anchor, no stall. What they can do is say
  // whether the opener the test day is planning still looks right.
  if (session.phase === 'practice') {
    notes.push(...practiceNotes(state, session));
    return { state, notes };
  }

  // Meet day is a test day that also closes the block. Recording the maxes and
  // ending the peak have to happen together: a lifter who logs the platform and
  // then opens the app the next morning must not be shown the meet again.
  if (session.phase === 'meetWeek' && session.day === peakDayNumbers(tpl).competitionDay) {
    notes.push(...recordTestedMaxes(state, session, { platform: true }));
    const ended = exitPeak(state, { competed: true });
    if (ended) {
      startPostMeet(state, { meetDate: ended.meetDate });
      notes.push({
        kind: 'meetDone',
        title: 'That is the meet',
        text: `Your peaking block is closed. Next is a light week: ${POST_MEET.days.length} short sessions at 50-65% of what you just lifted, plus the rows, arms and single-leg work peaking left out. Take two or three days off first. When the light week is done the app will suggest when to start your next block.`,
      });
    }
    return { state, notes };
  }

  // The light week after a meet sits outside the wave like a test day does:
  // nothing in it anchors, progresses or stalls. It only moves itself along.
  if (session.phase === 'postMeet') {
    notes.push(...advancePostMeet(state));
    return { state, notes };
  }

  const sessionDay = tpl.days.find((d) => d.n === session.day);

  for (const entry of session.entries) {
    const slot = findSlot(tpl, entry.slotKey);
    if (!slot) continue;
    const st = program.slots[entry.slotKey];
    if (!st) continue;

    const doneSets = (entry.sets || []).filter((s) => s.done && s.load > 0);
    if (!doneSets.length) continue;

    const grid = loadOptsFor(state, entry.exerciseId);

    // The week-1 load of a cycle is the anchor the whole wave is built from —
    // for the work that waves. Submaximal work is prescribed off the max every
    // week (see `plannedLoad`), so it has no anchor to set, and writing one
    // anyway would leave a stale number for `startNextCycle` to march upward.
    // Nor does anything without a prescription (`lastTimeSlot`): its weight is
    // the lifter's own, and last time is read straight off the log.
    if (session.week === 1 && session.phase === 'load' && isCompetitionSlot(slot) && !isSubmaximalWork(sessionDay, slot)) {
      // Only overwritten when the lifter actually chose a different weight.
      // The anchor is carried unrounded on purpose (see `startNextCycle`): a
      // halved increment, or a weekly increment smaller than one notch of a
      // machine's stack, has to accumulate across weeks before the bar can
      // express it. Writing the rounded load back here threw that fraction away
      // every cycle — which on an eight-kilo stack means the load never moves
      // again, and on a gym without 1.25s froze every post-stall lift.
      const logged = doneSets[0].load;
      const held = st.week1Load != null && Math.abs(roundToLoadable(st.week1Load, grid) - logged) < 1e-6;
      if (!held) st.week1Load = logged;
    }
  }

  if (session.phase === 'load') notes.push(...assessStalls(state, session));

  const hot = deloadRanHot(session, tpl);
  if (hot) notes.push(hot);

  advanceCursor(state);
  return { state, notes };
}

/* ---- stalls ------------------------------------------------------------ */

/**
 * Which version of the stall rules a program's marks were made under. A
 * program from before this one is brought up to date by `reviewStalls`.
 */
export const STALL_RULES = 2;

/** How many lifts have to stall in one cycle before the deload stops being the checklist's call. */
export const FORCED_DELOAD_LIFTS = 2;

const LIFT_NAMES = { squat: 'squat', bench: 'bench', deadlift: 'deadlift' };

/**
 * Work that can stall: a competition lift, on a day that is trying.
 *
 * Not technique or primer work, which is written to stay easy forever, and
 * not anything without a prescribed weight — the variations, accessories and
 * isolation work (`lastTimeSlot`). Their weight is the lifter's own choice on
 * whatever machine was free, so "lighter than last time" says nothing about
 * the lifter, and a stall recorded off one used to force the whole program's
 * deload.
 */
export function canStall(day, slot) {
  return isCompetitionSlot(slot) && !slot.technique && !slot.backoff && day?.role !== 'technique' && !isSubmaximalWork(day, slot);
}

/** The lifts with a slot marked stalled this cycle, in the current program. */
export function stalledLifts(program) {
  const out = new Set();
  for (const d of templateOf(program).days) {
    for (const s of d.slots) if (program?.slots?.[s.key]?.stalledThisCycle && canStall(d, s)) out.add(s.lift);
  }
  return ['squat', 'bench', 'deadlift'].filter((l) => out.has(l));
}

/** "squat", "squat and bench", "squat, bench and deadlift". */
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * Read one loading session for stalls, lift by lift, and say what it found.
 * Mutates the program.
 *
 * A stall is two short sessions running on the same lift. One short session —
 * a missed rep, a first set that came up short, a day the bar stayed well under
 * the prescription (`entryShortfall`) — is a bad day: it is noted and nothing
 * else happens. The next session on that lift decides. If it goes to plan the
 * slate is wiped; if it comes up short too, that is the book's "two weeks in a
 * row and do not get your target repetitions" (p. 241), and the lift is
 * stalled.
 *
 * By lift rather than by slot, because the question is whether the lift is
 * moving. The volume-day bench and the strength-day bench are two readings on
 * one bench, and a bad volume day followed by a bad strength day is two in a
 * row. A session holding the same lift twice gives one reading.
 *
 * A stalled lift gets the book's reset next cycle (p. 244): it restarts about
 * 7.5% lighter than the weight it stalled at, with halved increments — every
 * slot of it that came up short in either session. What it no longer gets on
 * its own is a forced deload. That used to follow any single stall, and a
 * single stall used to follow any single short session, on any slot, so one
 * face pull taken on a different machine made the week-4 deload mandatory.
 * Now the deload is forced when `FORCED_DELOAD_LIFTS` lifts have stalled in the
 * same cycle — the lifter is stuck, not one lift — and until then the
 * checklist at the end of the cycle decides, as it does for everyone else.
 */
function assessStalls(state, session) {
  const program = state.program;
  const tpl = templateOf(program);
  const day = tpl.days.find((d) => d.n === session.day);
  if (!program.shortfalls) program.shortfalls = {};
  const notes = [];

  const byLift = new Map();
  for (const entry of session.entries || []) {
    const slot = findSlot(tpl, entry.slotKey);
    if (!slot || !program.slots[entry.slotKey] || !canStall(day, slot)) continue;
    const done = (entry.sets || []).filter((s) => s.done && s.load > 0);
    if (!done.length) continue;
    const short = entryShortfall(entry, { step: loadStep(loadOptsFor(state, entry.exerciseId)) });
    const rec = byLift.get(slot.lift) || { lift: slot.lift, short: [] };
    if (short.kind !== 'none') {
      rec.short.push({ slotKey: entry.slotKey, load: done[0].load, short, name: byId(entry.exerciseId)?.short || entry.slotKey });
    }
    byLift.set(slot.lift, rec);
  }

  for (const { lift, short } of byLift.values()) {
    const before = program.shortfalls[lift] || null;
    if (!short.length) { program.shortfalls[lift] = null; continue; }

    const word = LIFT_NAMES[lift] || lift;
    const first = short[0];
    // A lift already stalled this cycle has been told what happens next; saying
    // it again after every set of the cycle's remaining sessions is noise.
    const already = stalledLifts(program).includes(lift);

    if (!before) {
      program.shortfalls[lift] = {
        date: session.date, cycle: session.cycle, week: session.week, day: session.day,
        slots: short.map((x) => ({ slotKey: x.slotKey, load: x.load })),
      };
      if (!already) {
        notes.push({
          kind: 'shortfall',
          title: 'Noted, not a stall',
          slotKey: first.slotKey,
          text: `${first.name} came up short: ${first.short.reasons[0]}. One short session is a bad day, not a stall, and nothing changes because of it. If the next ${word} session comes up short too, that is a stall.`,
        });
      }
      continue;
    }

    // Two in a row. The newest load first, so a slot short in both sessions is
    // reset from the weight it stalled at most recently.
    program.shortfalls[lift] = null;
    let marked = false;
    for (const hit of [...short.map((x) => ({ slotKey: x.slotKey, load: x.load })), ...(before.slots || [])]) {
      const st = program.slots[hit.slotKey];
      if (!st || st.stalledThisCycle) continue;
      st.stalledThisCycle = true;
      st.stalledAtLoad = hit.load;
      st.stalls = (st.stalls || 0) + 1;
      marked = true;
    }
    if (!marked || already) continue;

    const stuck = stalledLifts(program);
    const forced = stuck.length >= FORCED_DELOAD_LIFTS;
    notes.push({
      kind: 'stall',
      title: `${word.charAt(0).toUpperCase()}${word.slice(1)} has stalled`,
      slotKey: first.slotKey,
      text: `Second ${word} session running that came up short (${fmtDate(before.date)} and today): ${first.short.reasons[0]}. `
        + `Finish this cycle at weights you can complete for every set and rep. Next cycle the ${word} restarts about 7.5% lighter, with smaller weekly jumps. `
        + (forced
          ? `That is ${stuck.length} stalled lifts this cycle (${andList(stuck)}), so the week-4 deload is now part of the plan, whatever the checklist says.`
          : 'One stalled lift does not force a deload. The checklist at the end of the cycle still decides.'),
    });
  }

  program.forcedDeload = stalledLifts(program).length >= FORCED_DELOAD_LIFTS;
  return notes;
}

/**
 * Bring a program's stall marks up to the current rules (`STALL_RULES`).
 *
 * The marks made under the old rules are still sitting in programs on phones:
 * accessories stalled for being lighter than a prescription they should never
 * have had, single short sessions counted as stalls, and a deload forced off
 * them. Clearing the flags is not enough on its own, because a real stall may
 * be among them. So this cycle's marks are undone — the counter given back for
 * each — and this cycle's loading sessions are read again, in order, under the
 * new rules. Earlier cycles are left as they are: their resets are already in
 * the anchors, and there is no honest way to take them back out.
 *
 * Idempotent; runs once per program. Mutates `state`.
 */
export function reviewStalls(state) {
  const program = state?.program;
  if (!program || (program.stallRules || 0) >= STALL_RULES) return false;

  for (const st of Object.values(program.slots || {})) {
    if (st.stalledThisCycle) st.stalls = Math.max(0, (st.stalls || 0) - 1);
    st.stalledThisCycle = false;
    st.stalledAtLoad = null;
    delete st.lastShortfall;
  }
  program.shortfalls = { squat: null, bench: null, deadlift: null };

  const cycle = program.cursor?.cycle;
  const when = (s) => `${s.date || ''}T${s.startedAt || ''}`;
  const sessions = (state.sessions || [])
    .filter((s) => s.status === 'done' && s.phase === 'load' && s.cycle === cycle
      && (!s.templateId || s.templateId === program.templateId)
      && (!program.startDate || s.date >= program.startDate))
    .sort((a, b) => (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0));
  for (const s of sessions) assessStalls(state, s);

  program.forcedDeload = stalledLifts(program).length >= FORCED_DELOAD_LIFTS;
  program.stallRules = STALL_RULES;
  return true;
}

/** How far above the deload's target RPE still counts as "went to plan". */
const DELOAD_HARD_MARGIN = 1.5;

/**
 * A deload that still felt like work is worth saying out loud.
 *
 * The checklist that sent the lifter here is five self-reported questions asked
 * once, before the week started. What the week actually felt like is a second,
 * better-informed reading of the same thing: two light sets of the wave's
 * lowest reps should land around RPE 6, and if they came in at 8 the fatigue
 * was deeper than the checklist knew. That is a recovery signal, not a strength
 * one, and the app has it for free the moment the week is logged.
 */
function deloadRanHot(session, tpl) {
  if (session.phase !== 'deload') return null;

  const hot = [];
  for (const entry of session.entries) {
    const slot = findSlot(tpl, entry.slotKey);
    // Technique work is prescribed at RPE 5 and left there, so it is not part
    // of the comparison the deload's own target sets up.
    if (!slot || slot.technique || entry.targetRPE == null) continue;
    const logged = (entry.sets || []).filter((x) => x.done && x.rpe != null).map((x) => x.rpe);
    if (!logged.length) continue;
    const avg = logged.reduce((a, b) => a + b, 0) / logged.length;
    if (avg - entry.targetRPE >= DELOAD_HARD_MARGIN) {
      hot.push({ name: byId(entry.exerciseId)?.short || entry.slotKey, avg, target: entry.targetRPE });
    }
  }
  if (!hot.length) return null;

  const worst = hot.reduce((a, b) => (b.avg - b.target > a.avg - a.target ? b : a), hot[0]);
  const named = hot.map((h) => h.name).join(', ');
  return {
    kind: 'deloadHard',
    title: 'Your deload ran hot',
    text: `${named} came in around RPE ${worst.avg.toFixed(1)} where ${worst.target} was the target — this week was meant to feel easy. A deload that still feels like work is a reading on your recovery, not on your strength. If next cycle's first week lands the same way, take another easy week rather than training through it.`,
  };
}

function findSlot(tpl, key) {
  for (const d of tpl.days) {
    const s = d.slots.find((x) => x.key === key);
    if (s) return s;
  }
  return null;
}

/** Move to the next scheduled day, raising the deload question at a cycle end. */
export function advanceCursor(state) {
  const program = state.program;
  const tpl = templateOf(program);
  const cur = program.cursor;
  const days = tpl.days.map((d) => d.n).sort((a, b) => a - b);
  const idx = days.indexOf(cur.day);

  if (idx < days.length - 1) {
    cur.day = days[idx + 1];
    return;
  }

  // end of a training week
  cur.day = days[0];

  // The peaking cycle is four fixed weeks with a date at the end of it. There is
  // no checklist to run and no decision to make: the deload is week 3 whether or
  // not the lifter feels they need one, because the meet is on Saturday.
  if (program.peak) {
    if (cur.phase === 'meetWeek') { exitPeak(state); return; }

    // The block is counted in training weeks; the meet is on a date. A lifter
    // who trains three times in a week rather than four falls behind the
    // calendar, and carrying on by week number would have the app prescribing
    // heavy doubles two days before they compete. The date wins.
    const out = daysUntil(program.meetDate);
    if (out != null && out <= 7) { cur.phase = 'meetWeek'; cur.week = PEAK_WEEKS; return; }
    if (out != null && out <= 14 && cur.week < INTERMEDIATE_PEAK.deloadWeek) {
      cur.week = INTERMEDIATE_PEAK.deloadWeek;   // straight to the opener week
      return;
    }

    if (cur.week < INTERMEDIATE_PEAK.deloadWeek) { cur.week += 1; return; }
    cur.phase = 'meetWeek';
    cur.week = PEAK_WEEKS;
    return;
  }

  // A meet inside the next four weeks outranks the rest of the cycle. The peak
  // is its own mesocycle and starts at its own week 1, so this cuts the current
  // cycle short rather than peaking from wherever the wave happened to be.
  if (shouldEnterPeak(state)) {
    if (peakNeedsConfirming(state)) { askAboutPeak(program, 'week'); return; }
    enterPeak(state);
    return;
  }

  endOfWeek(state);
}

/**
 * What an ordinary week boundary does once the peak has had its say.
 *
 * Split out so declining the peak can run it afterwards: the block is offered
 * at the boundary, and if the answer is no the week has to end the way it
 * always would have.
 */
function endOfWeek(state) {
  const program = state.program;
  const cur = program.cursor;

  // Both of the checklist's non-proceed answers are a single week that stands in
  // for the normal cycle break, so both roll into the next cycle when they are
  // done. Without this the cursor stayed pinned to the pain week and re-asked
  // the checklist every time it came round, with no way out but answering
  // differently.
  if (cur.phase === 'deload' || cur.phase === 'painWeek') { startNextCycle(state); return; }

  // The post-meet intro is one loading week long, whichever program it lands in.
  if (cur.phase === 'load' && cur.week === 1 && program.afterMeet?.introPending) {
    program.afterMeet.introPending = false;
  }

  const weeks = loadingWeeks(program);
  if (cur.week < weeks) {
    cur.week += 1;
    return;
  }

  // Loading weeks are done — the checklist decides what happens next.
  program.pendingAssessment = true;
}

/* ---- confirming the peak ---------------------------------------------- */

/**
 * Does the block need the lifter's word before it takes over?
 *
 * It switched on its own, on a date typed in weeks earlier, and then ran four
 * weeks that cannot be unwound without losing the wave. That is the right
 * default only if the date is still right — and a meet gets moved, a lifter
 * gets ill, a cycle lands badly. Asking costs one tap; not asking costs a month.
 */
export function peakNeedsConfirming(state) {
  return state?.settings?.confirmPeak !== false;
}

function askAboutPeak(program, onDecline) {
  program.pendingPeak = { meetDate: program.meetDate, askedOn: todayISO(), onDecline };
}

/**
 * Answer the question. `start` runs the block; anything else carries on
 * training and asks again at the next week boundary, for as long as the meet is
 * still far enough out for a block to fit.
 */
export function resolvePeakPrompt(state, { start = false } = {}) {
  const program = state?.program;
  const pending = program?.pendingPeak;
  if (!pending) return null;
  program.pendingPeak = null;

  if (start) {
    enterPeak(state);
    return { started: true, week: program.cursor.week };
  }

  program.peakDeclines = (program.peakDeclines || 0) + 1;
  program.events.push({ date: todayISO(), kind: 'peakDeclined', meetDate: program.meetDate });
  if (pending.onDecline === 'cycle') startNextCycle(state);
  else endOfWeek(state);
  return { started: false, declines: program.peakDeclines };
}

/**
 * Start the block now, from anywhere the lifter asks for it.
 *
 * The automatic trigger is a week boundary; this is the manual one, for the
 * lifter who said "not yet" and then changed their mind on the Wednesday.
 */
export function startPeakNow(state) {
  const program = state?.program;
  if (!program || program.peak) return null;
  if (!shouldEnterPeak(state)) return null;
  program.pendingPeak = null;
  enterPeak(state);
  return { started: true, week: program.cursor.week };
}

/** Answer the deload checklist and route accordingly. */
export function resolveAssessment(state, answers) {
  const program = state.program;
  // Never force a deload off marks the current rules would not have made.
  reviewStalls(state);
  const verdict = assessDeload(answers);
  const forced = program.forcedDeload;
  const mandatory = program.cyclesSinceDeload >= 2;   // 3rd cycle with no deload

  let action = verdict.verdict;
  const reasons = [verdict.why];

  if (forced) {
    action = 'deload';
    const stuck = stalledLifts(program);
    const all = stuck.length === 2 ? ' both' : stuck.length > 2 ? ' all' : '';
    reasons.push(stuck.length
      ? `Your ${andList(stuck)}${all} stalled this cycle, which forces the deload regardless of the checklist.`
      : 'Stalls this cycle force the deload regardless of the checklist.');
  } else if (mandatory && action === 'proceed') {
    action = 'deload';
    reasons.push('Three cycles without a deload — take one anyway.');
  }

  program.pendingAssessment = false;
  program.events.push({
    date: todayISO(), kind: 'assessment', verdict: action, flags: verdict.flags, answers,
  });

  if (action === 'deload') {
    program.cursor.phase = 'deload';
    program.cursor.week = loadingWeeks(program) + 1;
  } else if (action === 'painWeek') {
    program.cursor.phase = 'painWeek';
    program.cursor.week = loadingWeeks(program) + 1;
  } else if (shouldEnterPeak(state)) {
    // Declining here has to fall through to a fresh cycle rather than back into
    // `endOfWeek`, which would see the loading weeks finished and ask the
    // checklist the lifter has just answered.
    if (peakNeedsConfirming(state)) askAboutPeak(program, 'cycle');
    else enterPeak(state);
  } else {
    startNextCycle(state);
  }
  return { action, reasons, verdict };
}

/** Roll the wave anchors forward and begin the next cycle. */
export function startNextCycle(state, { intoPeak = false } = {}) {
  const program = state.program;
  const tpl = templateOf(program);
  const units = state.profile.units;
  // Meet week counts as a deload for this purpose, because that is what it is:
  // two-thirds of the sets at the wave's lightest load, then a primer at RPE 4.
  // Without this a lifter came out of a meet one cycle closer to a mandatory
  // deload than they went in, having just taken the easiest week of the year.
  const wasDeload = program.cursor.phase === 'deload' || program.cursor.phase === 'meetWeek';

  for (const day of tpl.days) {
    for (const slot of day.slots) {
      const st = program.slots[slot.key];
      if (!st) continue;

      if (st.stalledThisCycle) {
        // Step 3-4 of the stall protocol: restart 5-10% lighter than the load
        // you stalled with, and halve the weekly increment from here on.
        //
        // Rounded onto the plate grid and floored at the empty bar. A 7.5% cut
        // is far bigger than any plate step, so snapping it costs nothing, and
        // it is a load the lifter will be asked to walk out and lift. Without
        // the floor a light accessory that stalls near the bar reduces to an
        // anchor below the bar itself, and every later stall shrinks it again.
        const base = st.stalledAtLoad || st.week1Load;
        if (base) {
          // On this exercise's own grid, and floored at the lightest weight that
          // grid can make — the empty bar, or the bottom of the stack.
          const grid = loadOptsFor(state, program.choices[slot.key]);
          const floor = gridFloor(grid);
          const cut = roundToLoadable(base * 0.925, grid);
          st.week1Load = Math.max(cut ?? floor, floor);
        }
        st.smallIncrement = true;
        st.stalledThisCycle = false;
        st.stalledAtLoad = null;
        program.events.push({
          date: todayISO(), kind: 'stallReset', slotKey: slot.key,
          text: `Restarting ${slot.key} about 7.5% lighter with smaller weekly jumps.`,
        });
      } else if (st.week1Load && intoPeak && peakAnchor(slot, program, st) != null) {
        // Peaking: this slot's rep range is dropping, and the rep drop is its
        // progression for the week. See `peakAnchor`. Safe to read the old rep
        // range here — `program.peak` is not set until the loop has finished.
        st.week1Load = peakAnchor(slot, program, st);
      } else if (st.week1Load && isSubmaximalWork(day, slot)) {
        // Submaximal work does not progress on a calendar: it is a percentage of
        // the lifter's max and it moves when the max does. Adding an increment
        // here is what turned "RPE 5 — deliberately easy" into an RPE 8 triple
        // over three cycles, with nothing able to stall and pull it back.
      } else if (st.week1Load) {
        // Deliberately NOT snapped to the plate grid, unlike the stall reset
        // above. After a stall the weekly increment is halved (2.5 kg, 5 lb),
        // which in a gym without the small plates is less than one step on the
        // bar. Rounding here would throw that increment away every cycle and
        // freeze the lifter's progression; carrying the exact figure lets it
        // accumulate until it crosses a step the bar can actually express.
        // Rounding happens once, at prescription time, in `resolveDay`.
        st.week1Load = +(st.week1Load + incrementOf(slot, program, units)).toFixed(2);
      }
    }
  }

  program.cursor.cycle += 1;
  program.cursor.week = 1;
  program.cursor.phase = 'load';
  program.cursor.day = tpl.days[0].n;
  program.forcedDeload = false;
  program.cyclesSinceDeload = wasDeload ? 0 : program.cyclesSinceDeload + 1;
  program.events.push({ date: todayISO(), kind: 'cycleStart', cycle: program.cursor.cycle });

  if (intoPeak) {
    program.peak = {
      meetDate: program.meetDate,
      startedAt: todayISO(),
      cycle: program.cursor.cycle,
      repRangeOverrides: { ...INTERMEDIATE_PEAK.rules.repRangeOverrides },
    };
  }
}

/* ---- graduation signal ------------------------------------------------ */

/**
 * The book's trigger for moving up: you stall again after already halving your
 * increments, on most of your strength-day main lifts (pp. 244-245).
 */
export function graduationCheck(state) {
  const program = state.program;
  const tpl = templateOf(program);
  // Stalling on a cut says you are eating less, not that you have outgrown the program.
  if (tpl.trainingAge !== 'intermediate' || tpl.goal === 'cut') return { ready: false };

  // The competition lifts on the strength days: the only slots that can stall.
  const strengthMains = [];
  for (const day of tpl.days) {
    if (day.role !== 'strength') continue;
    for (const slot of day.slots) {
      if (canStall(day, slot)) strengthMains.push(slot);
    }
  }
  const stuck = strengthMains.filter((s) => {
    const st = program.slots[s.key];
    return st && st.smallIncrement && st.stalls >= 2;
  });

  const ready = stuck.length >= Math.ceil(strengthMains.length / 2);
  return {
    ready,
    stuck: stuck.map((s) => s.key),
    total: strengthMains.length,
    text: ready
      ? 'You have stalled again on most of your strength-day lifts even after cutting your increments. By the book\'s own criterion this is the point to move to an advanced, block-periodised approach.'
      : null,
  };
}

/* ---- helpers for the UI ---------------------------------------------- */

/** A compact plan of the whole current cycle, for the schedule view. */
export function cyclePlan(state) {
  const program = state.program;
  const tpl = templateOf(program);
  const weeks = loadingWeeks(program);
  const peaking = !!program.peak;

  const planSlot = (tplSlot, w, peakKind = null) => {
    // A traded slot is planned as the work it was traded for (`slotFor`).
    const slot = slotFor(tpl, tplSlot, program.choices[tplSlot.key]);
    return {
      key: slot.key,
      name: byId(program.choices[slot.key] || SLOT_DEFAULTS[slot.slotType])?.short || slot.slotType,
      sets: peakKind === 'week3' && !peakKeepsFullSets(slot, program)
        ? Math.max(1, Math.floor((slot.sets * 2) / 3))
        : peakSetsFor(slot, program, peakKind),
      reps: repsForWeek(slot, program, w),
      pct: pctForWeek(slot, program, w),
      rpe: slot.rpe ?? null,
      rpeRange: slot.rpeRange || null,
    };
  };

  // A compressed block starts partway in, and the weeks it skipped are not part
  // of anyone's plan. Showing them would have the schedule promise two loading
  // weeks to a lifter who is going straight to opener practice.
  const from = peaking ? (program.peak.startedAtWeek || 1) : 1;

  const out = [];
  for (let w = from; w <= weeks; w++) {
    const plan = peaking ? peakPlanFor(program, { week: w, day: tpl.days[0].n, phase: 'load' }) : null;
    out.push({
      week: w,
      phase: 'load',
      // The schedule is the one screen whose whole job is to say what is coming,
      // so a peaking week that swaps a day out has to say so here or the sheet
      // is quietly wrong for a month.
      peakKind: plan?.kind || null,
      note: plan?.kind === 'week3'
        ? 'Everything the block is not made of deloads this week, and the last day is replaced by opener singles.'
        : plan?.kind === 'load'
          ? 'Your strength-day mains keep their sets and climb. Everything else runs at two-thirds of its sets — the block is a taper, and the volume is what comes off.'
          : null,
      days: tpl.days.map((d) => {
        if (peaking && peakPlanFor(program, { week: w, day: d.n, phase: 'load' })?.kind === 'openers') {
          return { day: d.n, label: PEAK_DAYS.openers.label, role: 'strength', peakKind: 'openers',
                   slots: PEAK_DAYS.openers.slots.map((slot) => planSlot(slot, w, 'openers')) };
        }
        return { day: d.n, label: d.label, role: d.role, peakKind: null,
                 slots: d.slots.map((slot) => planSlot(slot, w, plan?.kind || null)) };
      }),
    });
  }

  if (peaking) {
    const pd = peakDayNumbers(tpl);
    out.push({
      week: PEAK_WEEKS,
      phase: 'meetWeek',
      peakKind: 'taper',
      note: 'The competition lifts come down too. Everything before the primer is there to keep you moving, not to train you.',
      days: tpl.days.map((d) => {
        if (d.n === pd.competitionDay) {
          return { day: d.n, label: 'Meet day', role: 'meet', peakKind: 'meet', slots: [] };
        }
        if (d.n === pd.primerDay) {
          return { day: d.n, label: PEAK_DAYS.primer.label, role: 'primer', peakKind: 'primer',
                   slots: PEAK_DAYS.primer.slots.map((slot) => planSlot(slot, weeks, 'primer')) };
        }
        return { day: d.n, label: `${d.label} · taper`, role: d.role, peakKind: 'taper',
                 slots: d.slots.map((slot) => ({ ...planSlot(slot, weeks, 'taper'),
                                                 sets: Math.max(1, Math.floor((slot.sets * 2) / 3)) })) };
      }),
    });
  }

  return { weeks: out, template: tpl, peaking };
}

/** Weekly set counts per movement category, to check against the book's targets. */
export function volumeAudit(state) {
  const program = state.program;
  const tpl = templateOf(program);
  const cats = { 'UB Push': 0, 'UB Pull': 0, Lower: 0 };
  let main = 0, accessory = 0, total = 0;

  let excluded = 0;
  for (const day of tpl.days) {
    for (const slot of day.slots) {
      const sets = slot.sets || 0;
      const ex = byId(program.choices[slot.key]);
      const pattern = ex?.pattern || slot.slotType;

      // The book's own breakdown for the intermediate program leaves the leg
      // curl out of its headline figures, so the template marks it as such.
      if (slot.excludeFromTotals) { excluded += sets; continue; }

      total += sets;
      if (slot.role === 'main' || slot.role === 'variation') main += sets;
      else accessory += sets;

      const push = /horizontal_pus|vertical_push/.test(pattern) || /bench|Push|triceps/i.test(slot.slotType);
      const pull = /vertical_pull|horizontal_pul/.test(pattern) || /Pull/i.test(slot.slotType);
      const lower = /squat|hinge|single_leg/.test(pattern) || /squat|dead|hinge|legCurl/i.test(slot.slotType);

      if (push) cats['UB Push'] += sets;
      if (pull) cats['UB Pull'] += sets;
      if (lower) cats.Lower += sets;
      // The deadlift counts toward both lower body and upper-back pulling.
      if (slot.lift === 'deadlift' && !pull) cats['UB Pull'] += sets;
    }
  }
  return {
    cats, main, accessory, total, excluded,
    target: tpl.volumeTarget || { sets: [13, 15], note: 'Intermediate: 13-15 sets per muscle group or movement pattern per week (p. 208).' },
  };
}

/* ---- units ------------------------------------------------------------ */

/**
 * Convert a lifter's equipment, maxes and slot anchors between kg and lb.
 *
 * Mutates `state` in place; a no-op if it is already in the target unit. Logged
 * sets are deliberately left alone — they are a record of what happened, and
 * rewriting history to a converted approximation would be worse than leaving it
 * in the unit it was recorded in.
 *
 * Anchors get rounded onto the target unit's plate grid rather than to the
 * nearest half. They are prescriptions the app puts in front of you as "load
 * this and go", and a plain half-unit round turned a 145 kg squat anchor into
 * 319.5 lb — a load no arrangement of a 45 lb bar and pairs of plates makes.
 */
export function convertUnits(state, to) {
  if (to !== 'kg' && to !== 'lb') return state;
  if (state.profile.units === to) return state;

  const f = to === 'kg' ? KG_PER_LB : 1 / KG_PER_LB;

  // Pin down what the existing history means before the profile changes under
  // it. Sessions written by this build already carry their unit; one restored
  // from an older backup does not, and this is the last moment at which the
  // answer is still knowable.
  for (const ses of state.sessions || []) {
    if (!ses.units) ses.units = state.profile.units;
  }

  // Equipment first: everything below is rounded against the plates the lifter
  // will actually be standing in front of afterwards.
  state.profile.units = to;
  state.profile.barWeight = PLATE_PRESETS[to].barWeight;
  state.profile.plates = [...PLATE_PRESETS[to].plates];

  for (const k of ['squat', 'bench', 'deadlift']) {
    const m = state.maxes[k];
    if (!m) continue;
    // A max is an estimate, not something you load, so half a unit is fine.
    if (m.value) m.value = Math.round(m.value * f * 2) / 2;
    // fromLoad was a real bar load, so it has to stay loadable.
    if (m.fromLoad) m.fromLoad = roundToLoadable(m.fromLoad * f, state.profile);
  }

  // A machine's stack is described in the unit it is labelled in, so the grids
  // convert with everything else. Left alone, an 8 kg step would come out of a
  // switch to pounds still claiming to be 8 — and every accessory would round
  // onto a ladder three and a half times too fine.
  for (const [id, g] of Object.entries(state.profile.loading || {})) {
    if (!isLadder(g)) continue;
    state.profile.loading[id] = {
      ...g,
      start: +(Number(g.start || 0) * f).toFixed(2),
      step: +(Number(g.step) * f).toFixed(2),
    };
  }

  // The numbers the lifter is chasing. They are declarations rather than loads,
  // so they round onto the platform's increment rather than onto a plate grid —
  // and they have to round onto something, because a 180 kg goal left alone
  // through a switch to pounds silently becomes a 180 lb one.
  const goalStep = to === 'kg' ? 2.5 : 5;
  const asGoal = (v) => Math.round((Number(v) * f) / goalStep) * goalStep;
  if (state.program?.goalTotal > 0) state.program.goalTotal = asGoal(state.program.goalTotal);
  for (const k of ['squat', 'bench', 'deadlift']) {
    const g = state.program?.goalLifts?.[k];
    if (g > 0) state.program.goalLifts[k] = asGoal(g);
  }

  for (const key of Object.keys(state.program?.slots || {})) {
    const sl = state.program.slots[key];
    const grid = loadOptsFor(state, state.program.choices?.[key]);
    if (sl.week1Load) sl.week1Load = roundToLoadable(sl.week1Load * f, grid);
    if (sl.stalledAtLoad) sl.stalledAtLoad = roundToLoadable(sl.stalledAtLoad * f, grid);
  }
  // A short session waiting on the next one is carrying the weight it came up
  // short at, and that becomes the stall load if the next one is short too.
  for (const short of Object.values(state.program?.shortfalls || {})) {
    for (const hit of short?.slots || []) {
      if (hit.load) hit.load = roundToLoadable(hit.load * f, loadOptsFor(state, state.program.choices?.[hit.slotKey]));
    }
  }

  // Bodyweight is stored in the profile's unit with no unit of its own, so a
  // switch has to carry it across or a 93.4 kg morning reads as 93.4 lb.
  const asWeight = (v) => Math.round(Number(v) * f * 10) / 10;
  if (state.profile.bodyweight > 0) state.profile.bodyweight = asWeight(state.profile.bodyweight);
  for (const b of state.bodyweightLog || []) {
    if (b && Number(b.value) > 0) b.value = asWeight(b.value);
  }
  // The waist goes with it: centimetres beside kilos, inches beside pounds.
  const inch = to === 'kg' ? 2.54 : 1 / 2.54;
  for (const w of state.waistLog || []) {
    if (w && Number(w.value) > 0) w.value = Math.round(Number(w.value) * inch * 10) / 10;
  }
  return state;
}
