/* ==========================================================================
   muscles.js — hard sets per muscle, counted from what was logged
   --------------------------------------------------------------------------
   The book's volume advice is per muscle group: about 10-20 hard sets a week
   is the place to start (p. 81), and exercises overlap in what they train, so
   the overlap has to be counted (pp. 82-83). The Volume tab's other card counts
   what the program *writes* in three movement buckets. This one counts what was
   actually *done*, muscle by muscle, which is the number that matters for size.

   How a set is counted:

   - Every logged working set that went up. A missed attempt is not a set (the
     same rule as everywhere else in the app), and a set logged under RPE 5 is
     too easy to count: the book's ranges run from RPE 5 to 10 (p. 47). A set
     with no RPE logged counts; it was done as written.
   - A set counts once for each muscle the exercise trains most (its `muscles`
     in exercises.js) and half for each muscle that helps (its `secondary`).
     A bench set is one set of chest and front delts and half a set of triceps.
   - A helper that only holds the position does not count: the lower back in a
     squat or a row, the upper back and lats in a deadlift. They work hard, but
     without moving through a range, which is not what these numbers measure.
   - Each muscle group is credited once per set, at the best rate any of the
     exercise's muscles gives it: a row's lats and scapular retractors are both
     "back", and that is one set of back, not two.

   Weeks run Monday to Sunday, the same weeks the calendar's streak counts.
   ========================================================================== */

import { byId, nameOf } from './exercises.js';
import { todayISO } from './store.js';

/** The book's starting range for hard sets per muscle group per week (p. 81). */
export const MUSCLE_TARGET = [10, 20];

/** Logged RPE below this is not a hard set. The book's working ranges start at 5. */
export const HARD_SET_MIN_RPE = 5;

/**
 * The groups the card shows, in the order it shows them. `major` groups get a
 * bar against the 10-20 range; the rest are listed under it when they got any
 * work, without a target, because the program does not set out to train them.
 */
export const MUSCLE_GROUPS = [
  { id: 'chest',      label: 'Chest',      major: true },
  { id: 'back',       label: 'Back',       major: true },
  { id: 'frontDelts', label: 'Front delts', major: true },
  { id: 'sideDelts',  label: 'Side delts', major: true },
  { id: 'rearDelts',  label: 'Rear delts', major: true },
  { id: 'biceps',     label: 'Biceps',     major: true },
  { id: 'triceps',    label: 'Triceps',    major: true },
  { id: 'quads',      label: 'Quads',      major: true },
  { id: 'glutes',     label: 'Glutes',     major: true },
  { id: 'hams',       label: 'Hamstrings', major: true },
  { id: 'lowerBack',  label: 'Lower back', major: false },
  { id: 'traps',      label: 'Traps',      major: false },
  { id: 'calves',     label: 'Calves',     major: false },
  { id: 'abs',        label: 'Abs',        major: false },
  { id: 'forearms',   label: 'Forearms',   major: false },
  { id: 'adductors',  label: 'Adductors',  major: false },
];

/** The catalogue's muscle names, as the group each belongs to. */
const GROUP_OF = {
  'chest': 'chest',
  'chest (shoulder extension)': 'chest',
  'lats': 'back',
  'scapular retractors': 'back',
  'upper back': 'back',
  'scapular stabilizers': 'back',
  'traps': 'traps',
  'upper traps': 'traps',
  'anterior delts': 'frontDelts',
  'middle delts': 'sideDelts',
  'rear delts': 'rearDelts',
  'biceps': 'biceps',
  'triceps': 'triceps',
  'triceps (shoulder extension)': 'triceps',
  'forearm flexors (grip)': 'forearms',
  'quads': 'quads',
  'glutes': 'glutes',
  'hams': 'hams',
  'erectors': 'lowerBack',
  'adductors': 'adductors',
  'calves (soleus)': 'calves',
  'calves (gastrocnemius)': 'calves',
  'calves (gastrocnemius, slightly)': 'calves',
  'abdominals': 'abs',
};

/**
 * Secondary muscles that only brace. Listed as helpers in the catalogue (the
 * book's chart names them), but in every exercise that lists them as one they
 * hold a position rather than move a joint: the lower back in a squat, a row or
 * a lunge; the upper back, lats and retractors in a deadlift or a hinge; the
 * traps in a rack hold.
 */
const HOLDS_ONLY = new Set(['erectors', 'upper back', 'scapular retractors', 'lats', 'traps', 'scapular stabilizers']);

const creditCache = new Map();

/**
 * What one set of an exercise counts for, as { group: 1 | 0.5 }. Empty for an
 * exercise the catalogue does not know or whose muscles depend on the lift it
 * is attached to (the isometric hold).
 */
export function muscleCredit(exerciseId) {
  if (creditCache.has(exerciseId)) return creditCache.get(exerciseId);
  const ex = byId(exerciseId);
  const out = {};
  const give = (name, rate) => {
    const g = GROUP_OF[name];
    if (g && !(out[g] >= rate)) out[g] = rate;
  };
  for (const m of ex?.muscles || []) give(m, 1);
  for (const m of ex?.secondary || []) if (!HOLDS_ONLY.has(m)) give(m, 0.5);
  creditCache.set(exerciseId, out);
  return out;
}

/** Whether a logged set counts as a hard set. */
export function isHardSet(set) {
  if (!set || !set.done || set.failed) return false;
  if (!(Number(set.reps) > 0)) return false;
  return set.rpe == null || Number(set.rpe) >= HARD_SET_MIN_RPE;
}

/* ---- weeks --------------------------------------------------------------- */

const DAY = 86400000;
const dayNum = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY);
const isoOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);

/** The Monday of the week `iso` falls in. */
export function weekStartOf(iso) {
  const n = dayNum(iso);
  const wd = (new Date(n * DAY).getUTCDay() + 6) % 7;   // 0 = Monday
  return isoOf(n - wd);
}

export function shiftWeek(weekStart, by) {
  return isoOf(dayNum(weekStart) + 7 * by);
}

/** The first week with a finished session in it, or null. */
export function firstTrainingWeek(state) {
  let first = null;
  for (const s of state.sessions || []) {
    if (s.status === 'done' && typeof s.date === 'string' && (!first || s.date < first)) first = s.date;
  }
  return first ? weekStartOf(first) : null;
}

/* ---- the count ------------------------------------------------------------ */

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Hard sets per muscle group for the week starting `weekStart` (a Monday).
 *
 * Returns { start, end, sessions, hardSets, groups, unknown } where `groups`
 * has an entry for every group in MUSCLE_GROUPS:
 *   sets  the week's credited sets (halves included), to a tenth
 *   days  how many days the group got any credit
 *   by    [{ exerciseId, name, sets, rate, credit }] heaviest contributor first:
 *         `sets` hard sets of that exercise, worth `rate` each, `credit` in all
 * `unknown` counts hard sets of exercises with no muscle data, so the card can
 * say they were left out rather than silently dropping them.
 */
export function muscleWeek(state, weekStart) {
  const start = weekStartOf(weekStart);
  const end = shiftWeek(start, 1);   // exclusive
  const groups = {};
  for (const g of MUSCLE_GROUPS) groups[g.id] = { sets: 0, days: new Set(), by: new Map() };
  let sessions = 0, hardSets = 0, unknown = 0;

  for (const ses of state.sessions || []) {
    if (ses.status !== 'done' || typeof ses.date !== 'string') continue;
    if (ses.date < start || ses.date >= end) continue;
    let counted = false;
    for (const e of ses.entries || []) {
      const n = (e.sets || []).filter(isHardSet).length;
      if (!n) continue;
      counted = true;
      hardSets += n;
      const credit = muscleCredit(e.exerciseId);
      const ids = Object.keys(credit);
      if (!ids.length) { unknown += n; continue; }
      for (const g of ids) {
        const row = groups[g];
        if (!row) continue;
        row.sets += n * credit[g];
        row.days.add(ses.date);
        const prev = row.by.get(e.exerciseId) || { exerciseId: e.exerciseId, name: nameOf(e.exerciseId) || e.exerciseId, sets: 0, rate: credit[g], credit: 0 };
        prev.sets += n;
        prev.credit += n * credit[g];
        row.by.set(e.exerciseId, prev);
      }
    }
    if (counted) sessions += 1;
  }

  const out = {};
  for (const [id, row] of Object.entries(groups)) {
    out[id] = {
      sets: round1(row.sets),
      days: row.days.size,
      by: [...row.by.values()]
        .map((b) => ({ ...b, credit: round1(b.credit) }))
        .sort((a, b) => b.credit - a.credit || (a.name < b.name ? -1 : 1)),
    };
  }
  return { start, end: shiftWeek(start, 1), sessions, hardSets, groups: out, unknown };
}

/** Where a count sits against the range: 'under', 'in' or 'over'. */
export function targetBand(sets, [lo, hi] = MUSCLE_TARGET) {
  if (sets < lo - 1e-9) return 'under';
  if (sets > hi + 1e-9) return 'over';
  return 'in';
}

/** This week's Monday. */
export function thisWeek(today = todayISO()) {
  return weekStartOf(today);
}
