/* ==========================================================================
   templates.js — program templates from Eric Helms, "The Muscle & Strength
   Pyramid: Training" (2nd ed).
   --------------------------------------------------------------------------
   Slot fields
     key            stable id, used to key progression state and history
     slotType       which exercise-picker fills it (see exercises.js)
     lift           'squat'|'bench'|'deadlift'|null — links to maxes for %1RM
     role           'main' | 'variation' | 'accessory' | 'isolation'
     sets           number of working sets
     repRange       [low, high]; the wave runs high -> low
     repStep        reps dropped per week (1, or 2 for the 8-12 hypertrophy range)
     pctBand        [lowPct, highPct] reference %1RM; low% pairs with the high-rep
                    week, high% with the low-rep week. null = RPE-driven only.
     rpe            the RPE to aim for. On the intermediate programs it is the
                    1st set's target, and the load holds for the rest. The
                    advanced tables print a two-point window instead (6-8,
                    7-9); the app asks for its middle (see `advSlot`)
     rpeRange       [lo, hi] RPE window. No template uses it any more, but
                    sessions logged before the change still carry one
     inc            'lower' (+5 kg / +10 lb) or 'other' (+2.5 kg / +5 lb)
   ========================================================================== */

import { repsLeftWords } from './rpe.js';

/** Weekly load increments by unit, per p. 243. */
export const INCREMENTS = {
  kg: { lower: 5, other: 2.5, small: 2.5, micro: 1.25 },
  lb: { lower: 10, other: 5, small: 5, micro: 2.5 },
};

export function incrementFor(slot, units = 'kg', { small = false } = {}) {
  const table = INCREMENTS[units] || INCREMENTS.kg;
  if (small) return table.small;
  return slot.inc === 'lower' ? table.lower : table.other;
}

/* ==========================================================================
   INTERMEDIATE POWERLIFTING — 4 days/week, 3-week wave + optional deload
   Book: overview pp. 227-228, table p. 263, progression pp. 241-244
   ========================================================================== */

export const INTERMEDIATE_PL = {
  id: 'intermediate-pl',
  name: 'Intermediate Powerlifting',
  source: 'Helms — Muscle & Strength Pyramid: Training 2e, p. 263',
  trainingAge: 'intermediate',
  daysPerWeek: 4,
  cycleWeeks: 3,
  model: 'wave',
  loadMode: 'firstSetRPE',
  allowDeloadWeek: true,
  scheduleNote: 'Put a rest day between Day 3 and Day 4 if you can — they are your two heavy competition-lift sessions.',
  days: [
    {
      n: 1,
      role: 'volume',
      label: 'Volume',
      title: 'Squat variation + bench, higher reps',
      why: 'Moderate loads, RPE 7 on the first set. You should never come close to failure here — form stays clean and you avoid muscle damage bleeding into the rest of the week.',
      slots: [
        { key: 'd1_sqvar',   slotType: 'squatVariant', lift: null,   role: 'variation', sets: 3, repRange: [7, 9], repStep: 1, pctBand: null,          rpe: 7, inc: 'lower' },
        { key: 'd1_bench',   slotType: 'bench',        lift: 'bench', role: 'main',      sets: 3, repRange: [7, 9], repStep: 1, pctBand: [67.5, 72.5], rpe: 7, inc: 'other' },
        { key: 'd1_verpull', slotType: 'verticalPull', lift: null,   role: 'accessory', sets: 3, repRange: [7, 9], repStep: 1, pctBand: null,          rpe: 8, inc: 'other' },
      ],
    },
    {
      n: 2,
      role: 'technique',
      label: 'Technique',
      title: 'Competition big 3, low reps, deliberately easy',
      why: 'RPE 5 — four to six reps shy of failure. This day builds skill on the competition lifts without adding fatigue. It is meant to stay submaximal forever, so do not treat a lack of progress here as a stall.',
      slots: [
        // technique: true marks work that is meant to stay submaximal forever, so
        // it never counts as a stall. On this template the day role says the same
        // thing; the flag is what carries that meaning into schedules where the
        // technique work is folded into other days.
        { key: 'd2_squat',   slotType: 'squat',        lift: 'squat',    role: 'main',      sets: 3, repRange: [1, 3], repStep: 1, pctBand: [80, 85], rpe: 5, inc: 'lower', technique: true },
        { key: 'd2_bench',   slotType: 'bench',        lift: 'bench',    role: 'main',      sets: 3, repRange: [1, 3], repStep: 1, pctBand: [80, 85], rpe: 5, inc: 'other', technique: true },
        { key: 'd2_dead',    slotType: 'deadlift',     lift: 'deadlift', role: 'main',      sets: 3, repRange: [1, 3], repStep: 1, pctBand: [80, 85], rpe: 5, inc: 'lower', technique: true },
        { key: 'd2_verpush', slotType: 'verticalPush', lift: null,       role: 'accessory', sets: 3, repRange: [4, 6], repStep: 1, pctBand: null,     rpe: 8, inc: 'other' },
      ],
    },
    {
      n: 3,
      role: 'strength',
      label: 'Strength',
      title: 'Squat + bench for strength',
      why: 'RPE 8 on the first set. This is where you push. Pick the load so all three sets are completable — if you blow past RPE 10 on set 3 you started too heavy.',
      slots: [
        { key: 'd3_squat',   slotType: 'squat',          lift: 'squat', role: 'main',      sets: 3, repRange: [3, 5],  repStep: 1, pctBand: [82.5, 87.5], rpe: 8, inc: 'lower' },
        { key: 'd3_bench',   slotType: 'bench',          lift: 'bench', role: 'main',      sets: 3, repRange: [3, 5],  repStep: 1, pctBand: [82.5, 87.5], rpe: 8, inc: 'other' },
        { key: 'd3_horpull', slotType: 'horizontalPull', lift: null,    role: 'accessory', sets: 3, repRange: [4, 6],  repStep: 1, pctBand: null,         rpe: 8, inc: 'other' },
        // Printed as a flat 12 in the book, but p. 242 says every lift in this
        // program waves. Implemented as the book's 8-12 two-rep wave (12/10/8).
        { key: 'd3_legcurl', slotType: 'legCurl',        lift: null,    role: 'isolation', sets: 3, repRange: [8, 12], repStep: 2, pctBand: null,         rpe: 8, inc: 'other', bookLiteralReps: 12, excludeFromTotals: true },
      ],
    },
    {
      n: 4,
      role: 'strength',
      label: 'Strength',
      title: 'Deadlift for strength + bench variation',
      why: 'RPE 8 again. If you bench with a wide grip, a close-grip variation is the default recommendation here — otherwise pick the variation that attacks your weak point.',
      slots: [
        { key: 'd4_bevar',   slotType: 'benchVariant',   lift: null,       role: 'variation', sets: 3, repRange: [6, 8],  repStep: 1, pctBand: null,         rpe: 8, inc: 'other' },
        { key: 'd4_dead',    slotType: 'deadlift',       lift: 'deadlift', role: 'main',      sets: 3, repRange: [3, 5],  repStep: 1, pctBand: [82.5, 87.5], rpe: 8, inc: 'lower' },
        { key: 'd4_horpull', slotType: 'horizontalPull2', lift: null,      role: 'accessory', sets: 3, repRange: [8, 12], repStep: 2, pctBand: null,         rpe: 8, inc: 'other' },
      ],
    },
  ],
};

/* ==========================================================================
   A three-day week.
   --------------------------------------------------------------------------
   NOT a printed template. The book gives the intermediate powerlifting program
   as four days (p. 263); this rearranges that same work for someone who can
   only train three times a week.

   What is preserved: every working set. All fourteen slots survive with their
   sets, rep waves, RPE targets, percentage bands and increments untouched, so
   weekly volume stays at 15/15/15 per pattern — the same as the four-day, and
   inside the book's 13-15 target (p. 208). Weekly frequency per lift is also
   unchanged: squat 3x, bench 4x, deadlift 2x.

   What it costs: the Technique day dissolves, so its skill work is spread over
   the remaining days and two of them run to five exercises. The book keeps
   technique work on its own day specifically so it happens fresh, which is the
   one thing a three-day week cannot reproduce. Each day therefore leads with
   its technique sets while the lifter is fresh, before the heavy work.

   The slot keys deliberately match the four-day template's, so switching in
   either direction carries exercise choices, load anchors and logged history
   across intact.
   ========================================================================== */
export const INTERMEDIATE_PL_3DAY = {
  id: 'intermediate-pl-3day',
  name: 'Intermediate Powerlifting (3-day)',
  source: 'Adapted from Helms — Muscle & Strength Pyramid: Training 2e, p. 263. Not a printed template.',
  adapted: true,
  trainingAge: 'intermediate',
  daysPerWeek: 3,
  cycleWeeks: 3,
  model: 'wave',
  loadMode: 'firstSetRPE',
  allowDeloadWeek: true,
  character: 'The same weekly volume as the four-day, compressed into three longer sessions. Technique work moves to the front of each day instead of having its own.',
  scheduleNote: 'Spread the three days out — Monday/Wednesday/Friday or similar. Days 2 and 3 are both heavy, so avoid stacking them back to back.',
  days: [
    {
      n: 1,
      role: 'volume',
      label: 'Volume',
      title: 'Deadlift technique, then higher-rep squat and bench',
      why: 'Deadlift triples at RPE 5 come first, while you are fresh — this is skill practice, not a test, and it is the deadlift exposure that the four-day puts on its own technique day. The rest is the volume work: moderate loads, RPE 7 on the first set, never close to failure.',
      slots: [
        { key: 'd2_dead',    slotType: 'deadlift',     lift: 'deadlift', role: 'main',      sets: 3, repRange: [1, 3], repStep: 1, pctBand: [80, 85],     rpe: 5, inc: 'lower', technique: true },
        { key: 'd1_sqvar',   slotType: 'squatVariant', lift: null,       role: 'variation', sets: 3, repRange: [7, 9], repStep: 1, pctBand: null,         rpe: 7, inc: 'lower' },
        { key: 'd1_bench',   slotType: 'bench',        lift: 'bench',    role: 'main',      sets: 3, repRange: [7, 9], repStep: 1, pctBand: [67.5, 72.5], rpe: 7, inc: 'other' },
        { key: 'd1_verpull', slotType: 'verticalPull', lift: null,       role: 'accessory', sets: 3, repRange: [7, 9], repStep: 1, pctBand: null,         rpe: 8, inc: 'other' },
      ],
    },
    {
      n: 2,
      role: 'strength',
      label: 'Strength',
      title: 'Squat + bench for strength',
      why: 'RPE 8 on the first set — this is where you push. Pick the load so all three sets are completable. The vertical push moves here from the four-day\'s technique day.',
      slots: [
        { key: 'd3_squat',   slotType: 'squat',          lift: 'squat', role: 'main',      sets: 3, repRange: [3, 5],  repStep: 1, pctBand: [82.5, 87.5], rpe: 8, inc: 'lower' },
        { key: 'd3_bench',   slotType: 'bench',          lift: 'bench', role: 'main',      sets: 3, repRange: [3, 5],  repStep: 1, pctBand: [82.5, 87.5], rpe: 8, inc: 'other' },
        { key: 'd3_horpull', slotType: 'horizontalPull', lift: null,    role: 'accessory', sets: 3, repRange: [4, 6],  repStep: 1, pctBand: null,         rpe: 8, inc: 'other' },
        { key: 'd2_verpush', slotType: 'verticalPush',   lift: null,    role: 'accessory', sets: 3, repRange: [4, 6],  repStep: 1, pctBand: null,         rpe: 8, inc: 'other' },
        { key: 'd3_legcurl', slotType: 'legCurl',        lift: null,    role: 'isolation', sets: 3, repRange: [8, 12], repStep: 2, pctBand: null,         rpe: 8, inc: 'other', bookLiteralReps: 12, excludeFromTotals: true },
      ],
    },
    {
      n: 3,
      role: 'strength',
      label: 'Strength',
      title: 'Squat + bench technique, then deadlift for strength',
      why: 'The competition squat and bench singles at RPE 5 open the session as skill work — four to six reps shy of failure, and never a stall no matter what the loads look like. Then the heavy deadlift and your bench variation.',
      slots: [
        { key: 'd2_squat',   slotType: 'squat',           lift: 'squat',    role: 'main',      sets: 3, repRange: [1, 3],  repStep: 1, pctBand: [80, 85],     rpe: 5, inc: 'lower', technique: true },
        { key: 'd2_bench',   slotType: 'bench',           lift: 'bench',    role: 'main',      sets: 3, repRange: [1, 3],  repStep: 1, pctBand: [80, 85],     rpe: 5, inc: 'other', technique: true },
        { key: 'd4_dead',    slotType: 'deadlift',        lift: 'deadlift', role: 'main',      sets: 3, repRange: [3, 5],  repStep: 1, pctBand: [82.5, 87.5], rpe: 8, inc: 'lower' },
        { key: 'd4_bevar',   slotType: 'benchVariant',    lift: null,       role: 'variation', sets: 3, repRange: [6, 8],  repStep: 1, pctBand: null,         rpe: 8, inc: 'other' },
        { key: 'd4_horpull', slotType: 'horizontalPull2', lift: null,       role: 'accessory', sets: 3, repRange: [8, 12], repStep: 2, pctBand: null,         rpe: 8, inc: 'other' },
      ],
    },
  ],
};

/* ==========================================================================
   CUT — 4 days/week, upper/lower
   --------------------------------------------------------------------------
   NOT a printed template. Bodybuilding-style training for a long, gentle cut:
   one heavy set per competition lift to hold strength, back-off sets, then
   higher-rep accessory work. Weekly volume sits around the book's advice for a
   long cut (10-12 sets, p. 219) and isolation work uses its 8-20 rep range.

   Slot fields only this template uses
     pick      the exercise the slot starts with, ahead of the slot type's default
     backoff   lighter sets after the heavy one: never a stall, and read apart
               from the heavy set when a load is worked out
   ========================================================================== */

const cutSlot = (key, slotType, role, sets, repRange, repStep, rpe, extra = {}) =>
  ({ key, slotType, lift: null, role, sets, repRange, repStep, pctBand: null, rpe, inc: 'other', ...extra });
const cutTop = (key, lift) => cutSlot(key, lift, 'main', 1, [4, 6], 1, 8,
  { lift, pctBand: [80, 85], inc: lift === 'bench' ? 'other' : 'lower' });
const cutBackoff = (key, lift, sets) => cutSlot(key, lift, 'main', sets, [6, 8], 1, 7,
  { lift, pctBand: [70, 75], inc: lift === 'bench' ? 'other' : 'lower', backoff: true });

export const CUT_4DAY = {
  id: 'cut-4day',
  name: 'Cut, 4 days',
  source: 'Upper/lower split for a cut. Not a printed template.',
  adapted: true,
  goal: 'cut',
  trainingAge: 'intermediate',
  daysPerWeek: 4,
  cycleWeeks: 3,
  model: 'wave',
  loadMode: 'firstSetRPE',
  allowDeloadWeek: true,
  volumeTarget: { sets: [10, 15], note: 'On a long cut, about 10-15 sets per movement pattern per week. Holding your loads is the goal.' },
  character: 'Upper/lower for losing fat: one heavy set per big lift to keep your strength, then higher-rep work for size. No meet peaking.',
  scheduleNote: 'Lower, upper, rest, lower, upper works well. Put the easy cardio after lifting or on rest days.',
  days: [
    {
      n: 1, role: 'strength', label: 'Lower 1', title: 'Squat, then legs',
      why: 'One heavy set tells your body to keep its strength. The rest is there for muscle. On a cut, holding your loads is a win.',
      slots: [
        cutTop('c1_squat', 'squat'),
        cutBackoff('c1_squat_bo', 'squat', 2),
        cutSlot('c1_rdl', 'deadliftVariant', 'variation', 3, [8, 10], 1, 8, { pick: 'romanian-deadlift', inc: 'lower' }),
        cutSlot('c1_legpress', 'legPress', 'accessory', 3, [10, 14], 2, 8, { pick: 'leg-press', inc: 'lower' }),
        cutSlot('c1_legcurl', 'legCurl', 'isolation', 3, [10, 14], 2, 8, { excludeFromTotals: true }),
        cutSlot('c1_calf', 'calf', 'isolation', 3, [10, 14], 2, 8, { excludeFromTotals: true }),
      ],
    },
    {
      n: 2, role: 'strength', label: 'Upper 1', title: 'Bench, then back and shoulders',
      why: 'One heavy bench set, lighter back-offs, then rows and shoulders. Push the small lifts closer to failure than the big ones.',
      slots: [
        cutTop('c2_bench', 'bench'),
        cutBackoff('c2_bench_bo', 'bench', 2),
        cutSlot('c2_row', 'horizontalPull', 'accessory', 3, [6, 10], 2, 8, { pick: 'barbell-row' }),
        cutSlot('c2_ohp', 'verticalPush', 'accessory', 3, [8, 12], 2, 8, { pick: 'dumbbell-overhead-press' }),
        cutSlot('c2_lateral', 'lateralRaise', 'isolation', 3, [12, 20], 4, 9, { excludeFromTotals: true }),
        cutSlot('c2_triceps', 'triceps', 'isolation', 3, [10, 14], 2, 9),
      ],
    },
    {
      n: 3, role: 'strength', label: 'Lower 2', title: 'Deadlift, then legs and abs',
      why: 'The deadlift costs the most to recover from, so it gets one heavy set and one back-off. Stop there and move on.',
      slots: [
        cutTop('c3_dead', 'deadlift'),
        cutBackoff('c3_dead_bo', 'deadlift', 1),
        cutSlot('c3_sqvar', 'squatVariant', 'variation', 3, [8, 10], 1, 8, { pick: 'back-squat-high-bar', inc: 'lower' }),
        cutSlot('c3_legcurl', 'legCurl', 'isolation', 3, [10, 14], 2, 8, { excludeFromTotals: true }),
        cutSlot('c3_calf', 'calf', 'isolation', 3, [10, 14], 2, 8, { excludeFromTotals: true }),
        cutSlot('c3_ab', 'weightedAb', 'isolation', 3, [10, 14], 2, 8, { excludeFromTotals: true }),
      ],
    },
    {
      n: 4, role: 'volume', label: 'Upper 2', title: 'Higher-rep upper body',
      why: 'No heavy set today. Controlled reps, full range, and chase the pump.',
      slots: [
        cutSlot('c4_bevar', 'benchVariant', 'variation', 3, [8, 10], 1, 8, { pick: 'close-grip-bench-press' }),
        cutSlot('c4_pulldown', 'verticalPull', 'accessory', 3, [8, 12], 2, 8, { pick: 'lat-pulldown' }),
        cutSlot('c4_row', 'horizontalPull2', 'accessory', 3, [8, 12], 2, 8, { pick: 'chest-supported-row' }),
        cutSlot('c4_dips', 'verticalPush', 'accessory', 3, [8, 12], 2, 8, { pick: 'dips' }),
        cutSlot('c4_lateral', 'lateralRaise', 'isolation', 3, [12, 20], 4, 9, { excludeFromTotals: true }),
        cutSlot('c4_biceps', 'biceps', 'isolation', 3, [10, 14], 2, 9, { excludeFromTotals: true }),
      ],
    },
  ],
};

/** Emphasis re-tuning, p. 228. Applied to the 3-5 @ 82.5-87.5% strength slots. */
export const EMPHASIS = {
  balanced:  { label: 'Balanced',          repShift: 0,  pctShift: 0,    note: 'The program as written.' },
  volume:    { label: 'Volume-focused',    repShift: 1,  pctShift: -2.5, note: '3-5 reps @ 82.5-87.5% becomes 4-6 @ 80-85%.' },
  intensity: { label: 'Intensity-focused', repShift: -1, pctShift: 2.5,  note: '3-5 reps @ 82.5-87.5% becomes 2-4 @ 85-90%.' },
};

/* ==========================================================================
   INTERMEDIATE PEAKING — 4-week meet cycle, pp. 245-246
   W1/W2/W3 are the three weeks before the meet; W4 is meet week.
   ========================================================================== */

export const INTERMEDIATE_PEAK = {
  id: 'intermediate-pl-peak',
  name: 'Intermediate Peaking (4 weeks out)',
  extends: 'intermediate-pl',
  cycleWeeks: 4,
  /** Which of the four weeks the deload and the meet fall in. */
  deloadWeek: 3,
  meetWeek: 4,
  rules: {
    // 1. Strength-day main lifts drop from 3-5 to 1-3 reps for the whole cycle.
    //    The wave then walks 3, 2, 1 across the three training weeks, which is
    //    what makes week 3's opener practice a single rather than a special case.
    repRangeOverrides: {
      d3_squat: [1, 3],
      d3_bench: [1, 3],
      d4_dead:  [1, 3],
    },
    // 2. Week 3: deload everything that is not a competition lift, including
    //    the squat/bench/deadlift variants.
    week3DeloadNonComp: true,
    /**
     * 2a. And from week 1, that same work runs at two-thirds of its sets.
     *
     * NOT in the peaking section's list of modifications — but the peaking
     * section opens by saying to combine the intermediate program "with the
     * approach shown at the end of Level 3", and that approach is the taper on
     * p. 140, whose tenets are: begin roughly 1-4 weeks out, reduce volume by a
     * third up to two-thirds, and maintain or slightly increase intensity.
     *
     * Taken literally the peak implements only the intensity half. The rep
     * range drops on the strength days so the bar goes up, but because the block
     * starts a fresh cycle every other slot restarts at the *top* of its rep
     * range — so a lifter four weeks out does 3x9 on the volume day, the highest
     * -volume week in the program, and then deloads before the wave ever walks
     * down. That is fatigue bought at the one time of year there is nothing left
     * to spend it on.
     *
     * Two-thirds of the sets is the low end of the book's own range, and it is
     * the same fraction the book uses for a deload, so nothing new is invented.
     * The strength-day mains and the technique work are exempt: the first is the
     * peak, and the second is RPE 5 skill practice that the taper explicitly
     * wants kept (p. 140: train all three lifts, low reps, low RPE).
     */
    taperNonCompSets: true,
    // 3. Week 3 reshuffle: the week's last day becomes squat, bench, deadlift in
    //    meet order, working up to a single at your opener on each.
    // 4. Meet week: the day before the last is the primer, 24-48 h out; the last
    //    day is the meet.
    //
    // The book names these as Day 4 and Day 3 because it writes the peak against
    // the four-day program. `peakDayNumbers` resolves them per template instead,
    // so the three-day week gets a meet day rather than a block with no end.
  },
  attemptSelection: {
    opener: { basis: '3RM', pctOf1RM: [87.5, 92.5], rpe: [7.5, 8.5] },
    second: { basis: '2RM' },
    third:  { basis: 'PR',  note: 'Next incremental PR if it is there — typically +2.5 kg. Otherwise a conservative jump.' },
  },
};

/**
 * The two days the peaking cycle inserts that the base template has no slot for.
 *
 * They carry their own keys rather than borrowing the training slots', for two
 * reasons that pull the same way: a slot's key is what its wave anchor and its
 * stall history hang off, and neither of these days is part of a wave. An opener
 * single is a rehearsal, and a primer single at RPE 4 is a warm-up with a date
 * on it — writing either into `d3_squat`'s history would have the next cycle
 * prescribe loads from them.
 *
 * `countsForMax` marks the opener day: a single at RPE 7.5-8.5, seven days out,
 * is the best read on current strength the app will get before the platform, so
 * it is allowed to inform the estimate. The primer is not — it is RPE 4 by
 * design and says nothing about capability.
 */
const peakSlot = (key, lift, sets, rpe, extra = {}) => ({
  key, slotType: lift, lift, role: 'main', sets, fixedReps: 1, rpe,
  repRange: null, pctBase: null, inc: lift === 'bench' ? 'other' : 'lower', ...extra,
});

export const PEAK_DAYS = {
  openers: {
    n: 4,
    role: 'strength',
    label: 'Openers',
    title: 'Squat, bench, deadlift — one single each, at your opener',
    why: 'Seven days out, in meet order, in your meet gear. The point is not the weight — it is walking through the day once so nothing on the platform is new. Your opener is a weight you could triple: it should move like a warm-up and it should feel almost disappointing.',
    countsForMax: true,
    slots: [
      // The book puts openers at RPE 7.5-8.5 (p. 248); the card asks for the middle.
      peakSlot('peak_open_squat', 'squat', 1, 8),
      peakSlot('peak_open_bench', 'bench', 1, 8),
      peakSlot('peak_open_dead',  'deadlift', 1, 8),
    ],
  },
  primer: {
    n: 3,
    role: 'primer',
    label: 'Primer',
    title: 'The primer — 24 to 48 hours out',
    why: 'Singles at RPE 4, then leave. This is not training and it cannot make you stronger by Friday; it exists so the first attempt is not the first time you have touched a barbell in four days. If any of it feels like work, you have already done enough — rack it and go home.',
    note: 'Work up to these singles and do nothing else. No accessories, no extra sets, no "one more because it felt light".',
    slots: [
      peakSlot('peak_primer_squat', 'squat', 2, 4, { rpeMax: 4 }),
      peakSlot('peak_primer_bench', 'bench', 2, 4, { rpeMax: 4 }),
      peakSlot('peak_primer_dead',  'deadlift', 1, 4, { rpeMax: 4 }),
    ],
  },
};

/* ==========================================================================
   ADVANCED POWERLIFTING — 6 days/week, two 3-week blocks
   Book: overview pp. 229-230, tables pp. 265-267, progression p. 246
   ========================================================================== */

/**
 * One slot of the advanced tables, which print every RPE as a two-point window:
 * 5-7 on technique days, 6-8 on volume days, 7-9 on strength days.
 *
 * The card asks for the middle of the window instead. A window on the card was
 * read as permission to drift to its top, and a load window built across it
 * stretched two RPE wide, so "6-8" on a deload put RPE 8 weights in front of
 * the lifter in the one week that is meant to be easy. One number is what
 * gets logged against anyway, and the middle is what the loads were already
 * built from (`plannedLoad` read the window's middle all along).
 */
const advSlot = (key, slotType, lift, role, sets, reps, pct, [lo, hi], inc) =>
  ({ key, slotType, lift, role, sets, repRange: [reps - 2, reps], repStep: 1, baseReps: reps, pctBase: pct, rpe: (lo + hi) / 2, inc });

export const ADVANCED_ACCUMULATION = {
  id: 'advanced-pl-accumulation',
  name: 'Advanced — Accumulation Block',
  source: 'Helms — Muscle & Strength Pyramid: Training 2e, pp. 265-266',
  trainingAge: 'advanced',
  daysPerWeek: 6,
  cycleWeeks: 3,
  model: 'block',
  block: 'accumulation',
  loadMode: 'rpeTarget',
  /** Every rep target -1 per week; every prescribed %1RM +2.5 points per week. */
  weeklyRepDelta: -1,
  weeklyPctDelta: 2.5,
  character: 'More accessory work, higher reps, lower intensity. Builds the hypertrophy and work capacity that the intensification block then converts into strength. Half the volume comes from competition lifts.',
  days: [
    { n: 1, role: 'volume', label: 'Volume', slots: [
      advSlot('a1_sqvar',   'squatVariant',   null,       'variation', 3, 8,  null, [6, 8], 'lower'),
      advSlot('a1_bench',   'bench',          'bench',    'main',      3, 8,  70,   [6, 8], 'other'),
      advSlot('a1_verpull', 'verticalPull',   null,       'accessory', 3, 10, null, [6, 8], 'other'),
    ]},
    { n: 2, role: 'volume', label: 'Volume', slots: [
      advSlot('a2_hhvar',   'hipHingeVariant', null,      'accessory', 3, 8,  null, [6, 8], 'lower'),
      advSlot('a2_verpush', 'verticalPush',    null,      'accessory', 3, 8,  null, [6, 8], 'other'),
      advSlot('a2_tri',     'triceps',         null,      'isolation', 3, 10, null, [6, 8], 'other'),
    ]},
    { n: 3, role: 'technique', label: 'Technique', slots: [
      advSlot('a3_squat',   'squat',           'squat',   'main',      3, 4,  77.5, [5, 7], 'lower'),
      advSlot('a3_bench',   'bench',           'bench',   'main',      3, 4,  77.5, [5, 7], 'other'),
      advSlot('a3_horpull', 'horizontalPull',  null,      'accessory', 3, 8,  null, [6, 8], 'other'),
    ]},
    { n: 4, role: 'technique', label: 'Technique', slots: [
      advSlot('a4_dead',    'deadlift',        'deadlift', 'main',     3, 4,  77.5, [5, 7], 'lower'),
      advSlot('a4_bevar',   'benchVariant',    null,      'variation', 3, 8,  null, [6, 8], 'other'),
      advSlot('a4_ab',      'weightedAb',      null,      'isolation', 3, 10, null, [6, 8], 'other'),
    ]},
    { n: 5, role: 'strength', label: 'Strength', slots: [
      advSlot('a5_squat',   'squat',           'squat',   'main',      3, 5,  82.5, [7, 9], 'lower'),
      advSlot('a5_bench',   'bench',           'bench',   'main',      3, 5,  82.5, [7, 9], 'other'),
      advSlot('a5_facepull','facePull',        null,      'isolation', 3, 12, null, [6, 8], 'other'),
    ]},
    { n: 6, role: 'strength', label: 'Strength', slots: [
      advSlot('a6_dead',    'deadlift',        'deadlift', 'main',     3, 5,  82.5, [7, 9], 'lower'),
      advSlot('a6_verpush', 'verticalPush',    null,      'accessory', 3, 5,  null, [6, 8], 'other'),
      { key: 'a6_grip', slotType: 'grip', lift: null, role: 'accessory', sets: 3, timed: true,
        prescription: '10-20 s hold at 90-110% of your max, out of the rack near lockout — or a single-arm bodyweight hang for 10-20 s.',
        repRange: null, pctBase: null, rpe: null, inc: 'other' },
    ]},
  ],
};

export const ADVANCED_INTENSIFICATION = {
  id: 'advanced-pl-intensification',
  name: 'Advanced — Intensification Block',
  source: 'Helms — Muscle & Strength Pyramid: Training 2e, pp. 266-267',
  trainingAge: 'advanced',
  daysPerWeek: 6,
  cycleWeeks: 3,
  model: 'block',
  block: 'intensification',
  loadMode: 'rpeTarget',
  weeklyRepDelta: -1,
  weeklyPctDelta: 2.5,
  character: 'Volume and reps come down, intensity goes up, accessory work is stripped back. 75% of volume now comes from the competition lifts. Day 5 becomes a full big-3 strength day and Day 6 becomes heavy-ish primer singles.',
  days: [
    { n: 1, role: 'volume', label: 'Volume', slots: [
      advSlot('i1_sqvar',   'squatVariant',   null,       'variation', 3, 7,  null, [6, 8], 'lower'),
      advSlot('i1_bench',   'bench',          'bench',    'main',      3, 7,  72.5, [6, 8], 'other'),
      advSlot('i1_verpull', 'verticalPull',   null,       'accessory', 3, 10, null, [6, 8], 'other'),
    ]},
    { n: 2, role: 'volume', label: 'Volume', slots: [
      advSlot('i2_hhvar',   'hipHingeVariant', null,      'accessory', 3, 7,  null, [6, 8], 'lower'),
      advSlot('i2_verpush', 'verticalPush',    null,      'accessory', 3, 7,  null, [6, 8], 'other'),
    ]},
    { n: 3, role: 'technique', label: 'Technique', slots: [
      advSlot('i3_squat',   'squat',           'squat',   'main',      3, 3,  80,   [5, 7], 'lower'),
      advSlot('i3_bench',   'bench',           'bench',   'main',      4, 3,  80,   [5, 7], 'other'),
      advSlot('i3_horpull', 'horizontalPull',  null,      'accessory', 3, 8,  null, [6, 8], 'other'),
    ]},
    { n: 4, role: 'technique', label: 'Technique', slots: [
      advSlot('i4_dead',    'deadlift',        'deadlift', 'main',     4, 3,  80,   [5, 7], 'lower'),
      advSlot('i4_bevar',   'benchVariant',    null,      'variation', 4, 7,  null, [6, 8], 'other'),
    ]},
    { n: 5, role: 'strength', label: 'Strength', slots: [
      advSlot('i5_squat',   'squat',           'squat',    'main',     3, 4,  85,   [7, 9], 'lower'),
      advSlot('i5_bench',   'bench',           'bench',    'main',     3, 4,  85,   [7, 9], 'other'),
      advSlot('i5_dead',    'deadlift',        'deadlift', 'main',     3, 4,  85,   [7, 9], 'lower'),
    ]},
    { n: 6, role: 'primer', label: 'Primer', slots: [
      advSlot('i6_squat',   'squat',           'squat',   'main',      3, 1,  77.5, [4, 6], 'lower'),
      advSlot('i6_bench',   'bench',           'bench',   'main',      3, 1,  77.5, [4, 6], 'other'),
    ]},
  ],
};

/* ==========================================================================
   POST-MEET WEEK — the light week between the platform and the next block
   ========================================================================== */

/**
 * A competition lift, as a percentage of what was lifted on the platform.
 *
 * `exercise` names a variation outright; left null, the slot uses the lifter's
 * own competition choice. `rpeMax` is a ceiling rather than a target: these
 * days exist to be repeatable, so nothing on them should get past RPE 6.
 */
const pmMain = (key, lift, sets, reps, pctOfMeet, exercise = null, cue = null) => ({
  key, slotType: lift, lift, exercise, role: 'main', sets, fixedReps: reps, pctOfMeet,
  rpeMax: 6, cue, inc: lift === 'bench' ? 'other' : 'lower',
});

/** The work the peaking block took away, in pump ranges, by feel. */
const pmAcc = (key, slotType, exercise, sets, reps) => ({
  key, slotType, lift: null, exercise, role: 'accessory', sets, fixedReps: reps, rpeMax: 7, inc: 'other',
});

/**
 * Four light sessions in the week or so after a meet.
 *
 * A meet max is a peaked, tapered, adrenaline-assisted number, and the block
 * before it cut volume to almost nothing. Walking straight back into a full
 * accumulation week from there is how a lifter spends the next fortnight too
 * sore to train. So squat and bench come back at 50-65% of the meet result,
 * the deadlift stays the lightest of the three (RDLs first, then light pulls),
 * and the rest of each day is the rows, arms, single-leg and core work that
 * peaking stripped out.
 */
export const POST_MEET = {
  id: 'post-meet',
  name: 'Post-meet week',
  days: [
    { n: 1, role: 'transition', label: 'Light', title: 'Back under the bar',
      why: 'Half of what you lifted on the platform, paused. This is not training the lifts — it is reminding them what a set of five feels like. Leave feeling like you could do the whole session again.',
      slots: [
        pmMain('pm1_squat', 'squat', 3, 5, 50, 'pause-squat', '2 s pause in the hole.'),
        pmMain('pm1_bench', 'bench', 3, 5, 50, null, 'Pause every rep on the chest, like on the platform.'),
        pmMain('pm1_rdl', 'deadlift', 3, 8, 40, 'romanian-deadlift', 'Slow on the way down. The deadlift stays the lightest lift this week.'),
        pmAcc('pm1_row', 'horizontalPull2', 'chest-supported-row', 3, 12),
        pmAcc('pm1_face', 'facePull', 'face-pull', 3, 15),
        pmAcc('pm1_curl', 'biceps', 'bicep-curl', 3, 15),
        pmAcc('pm1_ab', 'weightedAb', 'weighted-ab-exercise', 3, 10),
      ] },
    { n: 2, role: 'transition', label: 'Light', title: 'A little more, still easy',
      why: 'One more set and a few more kilos. Slow the squat down rather than speeding it up — control is the point of the week.',
      slots: [
        pmMain('pm2_squat', 'squat', 4, 5, 55, null, '3 s on the way down.'),
        pmMain('pm2_bench', 'bench', 4, 5, 55),
        pmMain('pm2_rdl', 'deadlift', 3, 8, 45, 'romanian-deadlift'),
        pmAcc('pm2_split', 'singleLeg', 'bulgarian-split-squat', 3, 10),
        pmAcc('pm2_pulldown', 'verticalPull', 'lat-pulldown', 3, 12),
        pmAcc('pm2_tri', 'triceps', 'triceps-extension', 3, 15),
        pmAcc('pm2_ab', 'weightedAb', 'weighted-ab-exercise', 3, 10),
      ] },
    { n: 3, role: 'transition', label: 'Light', title: 'The deadlift comes back',
      why: 'First conventional pulls since the platform, at half the meet number. If the bar speed on squat and bench is still good at 60%, the next block is close.',
      slots: [
        pmMain('pm3_squat', 'squat', 4, 5, 60),
        pmMain('pm3_bench', 'bench', 4, 5, 60),
        pmMain('pm3_dead', 'deadlift', 3, 5, 50),
        pmAcc('pm3_row', 'horizontalPull2', 'chest-supported-row', 3, 12),
        pmAcc('pm3_face', 'facePull', 'face-pull', 3, 15),
        pmAcc('pm3_curl', 'biceps', 'bicep-curl', 3, 12),
        pmAcc('pm3_backext', 'hipHingeVariant', 'weighted-back-extension', 3, 15),
      ] },
    { n: 4, role: 'transition', label: 'Light', title: 'Last light day',
      why: 'Optional. 65% for fives; go to 70% only if every rep at 65% moved fast. No singles, no top sets — the heavy work starts with the next block, not here.',
      slots: [
        pmMain('pm4_squat', 'squat', 4, 5, 65),
        pmMain('pm4_bench', 'bench', 4, 5, 65),
        pmMain('pm4_dead', 'deadlift', 3, 5, 55),
        pmAcc('pm4_split', 'singleLeg', 'bulgarian-split-squat', 3, 10),
        pmAcc('pm4_pulldown', 'verticalPull', 'lat-pulldown', 3, 12),
        pmAcc('pm4_tri', 'triceps', 'triceps-extension', 3, 15),
        pmAcc('pm4_ab', 'weightedAb', 'weighted-ab-exercise', 3, 10),
      ] },
  ],
};

/** Advanced competition taper — meet week, p. 268. */
export const ADVANCED_TAPER = {
  id: 'advanced-pl-taper',
  name: 'Advanced Competition Taper (meet week)',
  source: 'Helms — Muscle & Strength Pyramid: Training 2e, p. 268',
  daysPerWeek: 6,
  cycleWeeks: 1,
  loadMode: 'rpeTarget',
  days: [
    { n: 1, role: 'volume', label: 'Light volume', slots: [
      { key: 't1_sqvar',   slotType: 'squatVariant', lift: null,    role: 'variation', sets: 2, fixedReps: 5, pctBase: null, rpe: 6, inc: 'lower' },
      { key: 't1_bench',   slotType: 'bench',        lift: 'bench', role: 'main',      sets: 2, fixedReps: 5, pctBase: 75,   rpe: 6, inc: 'other' },
      { key: 't1_verpull', slotType: 'verticalPull', lift: null,    role: 'accessory', sets: 2, fixedReps: 6, pctBase: null, rpe: 6, inc: 'other' },
    ]},
    { n: 2, role: 'off', label: 'Off', off: true, slots: [] },
    { n: 3, role: 'technique', label: 'Singles', slots: [
      { key: 't3_squat', slotType: 'squat',    lift: 'squat',    role: 'main', sets: 3, fixedReps: 1, pctBase: 82.5, rpe: 6, inc: 'lower' },
      { key: 't3_bench', slotType: 'bench',    lift: 'bench',    role: 'main', sets: 3, fixedReps: 1, pctBase: 82.5, rpe: 6, inc: 'other' },
      { key: 't3_dead',  slotType: 'deadlift', lift: 'deadlift', role: 'main', sets: 2, fixedReps: 1, pctBase: 82.5, rpe: 6, inc: 'lower' },
    ]},
    { n: 4, role: 'technique', label: 'Singles', slots: [
      { key: 't4_squat', slotType: 'squat',    lift: 'squat',    role: 'main', sets: 2, fixedReps: 1, pctBase: 80, rpe: 5, inc: 'lower' },
      { key: 't4_bench', slotType: 'bench',    lift: 'bench',    role: 'main', sets: 2, fixedReps: 1, pctBase: 80, rpe: 5, inc: 'other' },
      { key: 't4_dead',  slotType: 'deadlift', lift: 'deadlift', role: 'main', sets: 1, fixedReps: 1, pctBase: 80, rpe: 5, inc: 'lower' },
    ]},
    { n: 5, role: 'primer', label: 'Primer (24-48 h out)', note: 'Do not exceed RPE 5. Deadlift single is optional.', slots: [
      { key: 't5_squat', slotType: 'squat', lift: 'squat', role: 'main', sets: 1, fixedReps: 1, pctBase: 77.5, rpeMax: 5, inc: 'lower' },
      { key: 't5_bench', slotType: 'bench', lift: 'bench', role: 'main', sets: 1, fixedReps: 1, pctBase: 77.5, rpeMax: 5, inc: 'other' },
    ]},
    { n: 6, role: 'meet', label: 'Meet day', meet: true, slots: [] },
  ],
};

export const TEMPLATES = {
  [INTERMEDIATE_PL.id]: INTERMEDIATE_PL,
  [INTERMEDIATE_PL_3DAY.id]: INTERMEDIATE_PL_3DAY,
  [CUT_4DAY.id]: CUT_4DAY,
  [ADVANCED_ACCUMULATION.id]: ADVANCED_ACCUMULATION,
  [ADVANCED_INTENSIFICATION.id]: ADVANCED_INTENSIFICATION,
  [ADVANCED_TAPER.id]: ADVANCED_TAPER,
};

/* ---- reference data used by the coach + reference screens -------------- */

/** Deload assessment checklist, pp. 123 & 218. */
export const DELOAD_CHECKLIST = [
  { key: 'dread',  q: 'Are you dreading going to the gym?' },
  { key: 'sleep',  q: 'Is your sleep worse than normal?' },
  { key: 'perf',   q: 'Are your loads or reps decreasing?' },
  { key: 'stress', q: 'Is life stress worse than normal?' },
  { key: 'pain',   q: 'Are aches and pains worse than normal?' },
];

export function assessDeload(answers) {
  const yes = DELOAD_CHECKLIST.filter((c) => answers[c.key]).map((c) => c.key);
  const n = yes.length;
  if (n >= 2) return { verdict: 'deload', yes: n, flags: yes, why: `You answered yes to ${n} of 5. Take the deload week before starting the next, heavier wave.` };
  if (n === 1 && yes[0] === 'pain') {
    return {
      verdict: 'painWeek', yes: n, flags: yes,
      why: 'Aches and pains are your only flag. Rather than a full deload, run a normal-volume, normal-RPE week but raise the reps to 12-20. Keeps the stimulus while giving the joints a break.',
    };
  }
  return { verdict: 'proceed', yes: n, flags: yes, why: n === 0 ? 'Nothing flagged. Start the next cycle.' : 'One flag only. Start the next cycle.' };
}

/** Rep and RPE ranges by exercise role, p. 210. */
export const ROLE_RANGES = [
  { role: 'Main lift — strength',   reps: '1-5',  rpe: '7-10', note: 'Specific strength in the competition lifts and their variants.' },
  { role: 'Main lift — volume',     reps: '4-8',  rpe: '5-8',  note: 'Specific hypertrophy and work capacity.' },
  { role: 'Main lift — technique',  reps: '1-3',  rpe: '4-7',  note: 'Skill work and active recovery.' },
  { role: 'Compound accessory',    reps: '4-8',  rpe: '6-9',  note: 'Overhead press, good morning, barbell row.' },
  { role: 'Machine / isolation',   reps: '8-15', rpe: '7-10', note: 'Pushdowns, curls, machine rows.' },
];

/** Volume and frequency by training age, p. 208. */
export const VOLUME_BY_AGE = [
  { age: 'Novice',       sets: '10-12', freq: '2-3x / week' },
  { age: 'Intermediate', sets: '13-15', freq: '3-4x / week' },
  { age: 'Advanced',     sets: '16-20', freq: '3-5x / week' },
];

/**
 * RPE scale, after p. 65 — read as exact reps in reserve.
 *
 * The book's chart stops giving each point its own row below 7: it lumps RPE 5
 * and 6 together as "4 to 6" reps left, and everything under that as very light
 * effort. That is fine on a printed page and wrong in this app, for two reasons.
 * The app does not use the chart's wording, it uses its definition — RPE = 10 −
 * RIR, stated in the rpe.js header — and every percentage it prescribes or reads
 * back is indexed on that exact figure, so to the engine RPE 6 *is* four reps
 * left and RPE 5 *is* five. And printing both as "4-6" made the two calls look
 * identical in the picker, on the day that is made of nothing else: the
 * technique day is written at RPE 5, and the difference between a set with four
 * left and one with six is the difference between technique work and a
 * strength-day triple. RPE 4 is the app's own floor, for the primer and taper
 * singles (see RPE_MIN in rpe.js); the book has no row for it.
 *
 * `left` is the short label on each button of the RPE picker — reps left, in the
 * words a lifter would use between sets — and `meaning` is the full sentence.
 * `left` is not written out here: it is `repsLeftWords` in rpe.js, the same
 * phrasing the session card's readout and the Library's calculator use, so the
 * button a lifter presses and the line that later reads the set back to them
 * cannot describe the same RPE two different ways.
 */
export const RPE_SCALE = [
  { rpe: 10,  rir: '0',   meaning: 'Could not do more reps or more load.' },
  { rpe: 9.5, rir: '0+',  meaning: 'Could not do more reps, could do slightly more load.' },
  { rpe: 9,   rir: '1',   meaning: 'Could do 1 more rep.' },
  { rpe: 8.5, rir: '1-2', meaning: 'Could definitely do 1 more rep, chance at 2.' },
  { rpe: 8,   rir: '2',   meaning: 'Could do 2 more reps.' },
  { rpe: 7.5, rir: '2-3', meaning: 'Could definitely do 2 more reps, chance at 3.' },
  { rpe: 7,   rir: '3',   meaning: 'Could do 3 more reps.' },
  { rpe: 6,   rir: '4',   meaning: 'Could do 4 more reps.' },
  { rpe: 5,   rir: '5',   meaning: 'Could do 5 more reps. Light — technique work.' },
  { rpe: 4,   rir: '6+',  meaning: 'Could do 6 or more reps. Primer and taper work.' },
].map((r) => ({ ...r, left: repsLeftWords(r.rpe, { short: true }) }));

/**
 * The test day — a day outside the program, for going heavy on purpose.
 *
 * The program never asks for a single. That is deliberate (p. 246: "just gauge
 * if you are getting stronger via observing if loads are increasing at the same
 * RPEs"), because maxing costs fatigue and teaches little. But a lifter who
 * never gets to take one never gets to *feel* a personal record, only to read
 * one off a chart, and "four plates" is not a number you experience by
 * inference. So this exists, off to one side: it does not advance the cycle and
 * it cannot stall anything.
 */
export const TEST_DAY = {
  n: 0,
  role: 'test',
  label: 'Test',
  title: 'Max testing',
  why: 'Three attempts per lift, the way a meet runs them: an opener you could triple, a second you could double, and one real attempt at a number you have never done.',
  slots: [
    { key: 'test_squat',    slotType: 'squat',    lift: 'squat',    role: 'main', sets: 3, fixedReps: 1, inc: 'lower' },
    { key: 'test_bench',    slotType: 'bench',    lift: 'bench',    role: 'main', sets: 3, fixedReps: 1, inc: 'other' },
    { key: 'test_deadlift', slotType: 'deadlift', lift: 'deadlift', role: 'main', sets: 3, fixedReps: 1, inc: 'lower' },
  ],
};

/**
 * Practice singles: a heavy single or a primer taken outside the program, that
 * is not a test.
 *
 * The book puts both before every max it asks for — opener practice a week out
 * ("work up to your proposed openers… singles at a 7.5–8.5 RPE", p. 141; "87.5–
 * 92.5% of your current 1RM", p. 248) and a primer a day or two out ("a 4–5 RPE
 * single… and do nothing else", pp. 140-141) — and both are inside a peaking
 * block. A lifter testing off an ordinary deload has no such block to take them
 * in, and the only day the app had outside the program was the test day, which
 * writes whatever it is given into the maxes: a 147.5 practice single logged
 * there would have become the tested squat max.
 *
 * So this day measures nothing. Its slots belong to no program, so no estimate
 * reads them; it is submaximal work by definition (`isSubmaximalWork`), so no
 * record board counts them; and `completeSession` folds nothing back. The one
 * thing it keeps is a miss: a single that did not go up is evidence about that
 * weight whatever day it was taken on (`missedAttempts`).
 */
export const PRACTICE_DAY = {
  n: 0,
  role: 'practice',
  practice: true,
  label: 'Practice',
  title: 'Practice singles',
  slots: [
    { key: 'practice_squat',    slotType: 'squat',    lift: 'squat',    role: 'main', sets: 1, fixedReps: 1, inc: 'lower' },
    { key: 'practice_bench',    slotType: 'bench',    lift: 'bench',    role: 'main', sets: 1, fixedReps: 1, inc: 'other' },
    { key: 'practice_deadlift', slotType: 'deadlift', lift: 'deadlift', role: 'main', sets: 1, fixedReps: 1, inc: 'lower' },
  ],
};

/** The two kinds of practice single the book prescribes before a max. */
export const PRACTICE_KINDS = {
  opener: {
    label: 'Opener practice',
    rpeRange: [7.5, 8.5],
    short: 'A single at your test-day opener, RPE 7.5-8.5',
    why: 'Work up to the opener you will take on test day and stop there: one single that should feel like RPE 7.5-8.5. It keeps a heavy bar familiar without costing the test anything. The book does this about a week out (pp. 141, 248).',
    source: 'Helms — Muscle & Strength Pyramid: Training 2e, pp. 141, 248',
  },
  primer: {
    label: 'Primer',
    pct: 77.5,
    rpeMax: 5,
    short: 'One light single, RPE 5 at most',
    why: 'One light single at RPE 5 or under, a day or two before a test, and nothing else. It is there to wake the movement up, not to measure anything (pp. 140-141, 268).',
    source: 'Helms — Muscle & Strength Pyramid: Training 2e, pp. 140-141, 268',
  },
};

/** Attempt selection, pp. 245-246 — the same basis the peaking plan uses. */
export const ATTEMPTS = {
  opener: { reps: 3, rpe: 10, label: 'Opener',  note: 'A weight you could triple. Insurance, not a test.' },
  second: { reps: 2, rpe: 10, label: 'Second',  note: 'Your current double. Should move.' },
  third:  { pr: true,         label: 'Third',   note: 'The one you have not done. Next incremental PR.' },
};

/** Warm-up protocol, p. 224. */
export const WARMUP = {
  general: [
    'Up to 5 min easy cardio if you want it',
    '10 leg swings front-to-back (each leg)',
    '10 leg swings side-to-side (each leg)',
    '10 arm circles forward, 10 backward',
    '10 cross-body arm slaps',
    '10 walking lunges with a trunk rotation',
  ],
  lowRep: {
    label: 'Working sets of 1-5 reps',
    sets: [
      { reps: '5-10', pct: null, label: 'Empty bar (optional)' },
      { reps: 5, pct: 50 },
      { reps: 4, pct: 60 },
      { reps: 3, pct: 70 },
      { reps: 2, pct: 80 },
      { reps: 1, pct: 90 },
    ],
  },
  highRep: {
    label: 'Working sets of 6+ reps',
    sets: [
      { reps: 8, pct: 50 },
      { reps: 4, pct: 70 },
      { reps: 2, pct: 90 },
    ],
  },
};

/** Rest periods, p. 184 — the only place the book quantifies rest. */
export const REST_GUIDE = {
  compound: 150,   // >= 2.5 min
  isolation: 90,   // >= 1.5 min
  apsUpper: 120,
  apsIsolation: 60,
  principle: 'Rest until you feel ready to perform at your best on the next set. The clock is a floor, not a target.',
};
