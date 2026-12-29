/* ==========================================================================
   body.js — the morning weigh-in, its trend, and DOTS
   --------------------------------------------------------------------------
   One weight a day, in the profile's unit, in `state.bodyweightLog` as
   { date, value }. A day's weight is replaced, never duplicated: weighing in
   twice is a correction. `profile.bodyweight` follows the newest entry, so
   everything that already reads it (the Today pill, the coach) stays current.

   A single morning reading moves a kilo either way on water and food alone, so
   the numbers that mean something are averages: this week's against last
   week's, and the slope across the last four weeks.

   A goal (`settings.weightGoal`) is a band for that slope, in % of bodyweight
   a week, which the lifter picks: gain, maintain or cut. The waist, logged
   weekly in `state.waistLog`, is the cheap check on what a change in weight is
   made of.
   ========================================================================== */

import { todayISO } from './store.js';
import { convertLoad } from './rpe.js';

/** What a typed weight may be, per unit. Outside this it is a typo, not a weight. */
export const BODYWEIGHT_LIMITS = { kg: [30, 300], lb: [66, 660] };

const DAY = 86400000;
const dayNum = (iso) => Math.round(new Date(`${iso}T12:00:00Z`).getTime() / DAY);

export function addDaysISO(iso, n) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** A typed weight as a number in range for `units`, or null. */
export function parseBodyweight(raw, units = 'kg') {
  const v = Number(String(raw ?? '').trim().replace(',', '.'));
  const [lo, hi] = BODYWEIGHT_LIMITS[units] || BODYWEIGHT_LIMITS.kg;
  if (!Number.isFinite(v) || v < lo || v > hi) return null;
  return Math.round(v * 10) / 10;
}

/** The log oldest first, one entry per date, values as numbers. */
export function weighIns(state) {
  const byDate = new Map();
  for (const b of state.bodyweightLog || []) {
    if (!b || typeof b.date !== 'string' || !(Number(b.value) > 0)) continue;
    byDate.set(b.date, { date: b.date, value: Number(b.value) });
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export function weighInOn(state, date) {
  return weighIns(state).find((b) => b.date === date) || null;
}

/** Record `value` for `date` on a draft state, replacing that day's entry. */
export function logWeighIn(s, date, value) {
  s.bodyweightLog = (s.bodyweightLog || []).filter((b) => b.date !== date);
  s.bodyweightLog.push({ date, value });
  s.bodyweightLog.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  s.profile.bodyweight = s.bodyweightLog[s.bodyweightLog.length - 1].value;
}

/** Remove a day's entry on a draft state. The profile keeps the newest that is left. */
export function removeWeighIn(s, date) {
  s.bodyweightLog = (s.bodyweightLog || []).filter((b) => b.date !== date);
  const last = s.bodyweightLog[s.bodyweightLog.length - 1];
  if (last) s.profile.bodyweight = last.value;
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const r2 = (n) => (n == null ? null : Math.round(n * 100) / 100);

/**
 * Where the weight is and which way it is going, as of `today`.
 *
 *   latest   the newest entry on or before today
 *   avg7     mean of the entries in the seven days ending today
 *   prevAvg7 the same for the seven days before those
 *   perWeek  least-squares slope over the last 28 days, per week; needs three
 *            entries at least a week apart end to end
 *   pctPerWeek  perWeek as a percentage of avg7 (or of latest)
 */
export function bodyTrend(state, { today = todayISO() } = {}) {
  const all = weighIns(state).filter((b) => b.date <= today);
  if (!all.length) return null;
  const t = dayNum(today);
  const within = (lo, hi) => all.filter((b) => { const d = t - dayNum(b.date); return d >= lo && d <= hi; });

  const avg7 = mean(within(0, 6).map((b) => b.value));
  const prevAvg7 = mean(within(7, 13).map((b) => b.value));

  let perWeek = null;
  const win = within(0, 27);
  if (win.length >= 3 && dayNum(win[win.length - 1].date) - dayNum(win[0].date) >= 7) {
    const xs = win.map((b) => dayNum(b.date));
    const ys = win.map((b) => b.value);
    const mx = mean(xs), my = mean(ys);
    let num = 0, den = 0;
    for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
    perWeek = den ? (num / den) * 7 : null;
  }
  const base = avg7 ?? all[all.length - 1].value;
  return {
    latest: all[all.length - 1],
    avg7: r2(avg7),
    prevAvg7: r2(prevAvg7),
    perWeek: r2(perWeek),
    pctPerWeek: perWeek == null ? null : r2((perWeek / base) * 100),
    entries: all.length,
  };
}

/* ---- a goal for the trend ------------------------------------------------ */

/**
 * The rates each kind of goal starts at, in % of bodyweight a week. They are
 * only where the boxes start: the lifter sets the goal, and nothing is set
 * until they do.
 *
 *   gain      +0.25 to +0.5% a week, the off-season rate recommended to natural
 *             bodybuilders (Iraki, Fitschen, Espinar and Helms, 2019)
 *   maintain  within ±0.15% a week, about what the four-week slope moves by on
 *             a steady weight from day-to-day noise alone
 *   cut       -0.5 to -1% a week, the rate that keeps the most muscle on most
 *             people (Helms, Aragon and Fitschen, 2014)
 */
export const WEIGHT_GOALS = {
  gain:     { label: 'Gain',     lo: 0.25,  hi: 0.5,
    cite: 'A lean gain is usually +0.25 to +0.5% of bodyweight a week (Iraki, Helms and others, 2019). The further you are into training, the slower the end of that range you will want.' },
  maintain: { label: 'Maintain', lo: -0.15, hi: 0.15,
    cite: 'Within about ±0.15% a week is holding steady. Over four weeks that is about how much the trend moves from day-to-day water and food alone.' },
  cut:      { label: 'Cut',      lo: -1,    hi: -0.5,
    cite: 'Losing 0.5 to 1% of bodyweight a week keeps the most muscle on most people (Helms, Aragon and Fitschen, 2014). The leaner you get, the slower end suits better.' },
};

/** How far either way a goal's rate may be set, in % a week. Past this it is a typo. */
export const GOAL_RATE_LIMIT = 2;

/** A typed rate in % a week, or null. Accepts a comma for the decimal point and a real minus sign. */
export function parseRate(raw) {
  const v = Number(String(raw ?? '').trim().replace(',', '.').replace('−', '-').replace('+', ''));
  if (!Number.isFinite(v) || Math.abs(v) > GOAL_RATE_LIMIT) return null;
  return Math.round(v * 100) / 100;
}

/**
 * A goal as it may be stored, or null: a known kind, two rates in range with
 * the lower one first, and the date it was set.
 */
export function cleanGoal(goal) {
  if (!goal || typeof goal !== 'object' || !WEIGHT_GOALS[goal.phase]) return null;
  let lo = Number(goal.lo), hi = Number(goal.hi);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  if (Math.abs(lo) > GOAL_RATE_LIMIT || Math.abs(hi) > GOAL_RATE_LIMIT) return null;
  if (lo > hi) [lo, hi] = [hi, lo];
  const since = typeof goal.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(goal.since) ? goal.since : null;
  return { phase: goal.phase, lo, hi, since };
}

/**
 * Where a four-week trend sits against a goal: 'in', 'below' or 'above' the
 * band, or null when there is no trend or no goal to judge it by.
 */
export function goalVerdict(pctPerWeek, goal) {
  const g = cleanGoal(goal);
  if (!g || pctPerWeek == null || !Number.isFinite(pctPerWeek)) return null;
  if (pctPerWeek < g.lo - 1e-9) return 'below';
  if (pctPerWeek > g.hi + 1e-9) return 'above';
  return 'in';
}

/** The verdict in words, as the end of "Your 4-week trend is +0.3% a week: …". */
export function goalWords(pctPerWeek, goal) {
  const g = cleanGoal(goal);
  const v = goalVerdict(pctPerWeek, g);
  if (!v) return null;
  if (v === 'in') return 'on target';
  const up = pctPerWeek > 0, down = pctPerWeek < 0;
  if (g.lo >= 0) {          // a gain
    if (v === 'above') return 'gaining faster than your target';
    return up ? 'gaining slower than your target' : down ? 'losing, while your target is to gain' : 'holding, while your target is to gain';
  }
  if (g.hi <= 0) {          // a cut
    if (v === 'below') return 'losing faster than your target';
    return down ? 'losing slower than your target' : up ? 'gaining, while your target is to lose' : 'holding, while your target is to lose';
  }
  return v === 'above' ? 'drifting up, past holding steady' : 'drifting down, past holding steady';
}

/* ---- waist ------------------------------------------------------------- */

/**
 * The waist, measured weekly, as the check on what a change in weight is made
 * of. In centimetres on a kilo profile and inches on a pound one, stored in
 * `state.waistLog` as { date, value } with no unit of its own, like the weight.
 */
export const WAIST_UNITS = { kg: 'cm', lb: 'in' };
export const WAIST_LIMITS = { kg: [40, 250], lb: [16, 100] };
export const CM_PER_INCH = 2.54;

export const waistUnit = (units) => WAIST_UNITS[units] || 'cm';

/** A typed waist as a number in range for the profile's unit, or null. */
export function parseWaist(raw, units = 'kg') {
  const v = Number(String(raw ?? '').trim().replace(',', '.'));
  const [lo, hi] = WAIST_LIMITS[units] || WAIST_LIMITS.kg;
  if (!Number.isFinite(v) || v < lo || v > hi) return null;
  return Math.round(v * 10) / 10;
}

/** The waist log oldest first, one entry per date. */
export function waistIns(state) {
  const byDate = new Map();
  for (const w of state.waistLog || []) {
    if (!w || typeof w.date !== 'string' || !(Number(w.value) > 0)) continue;
    byDate.set(w.date, { date: w.date, value: Number(w.value) });
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Record a waist for a date on a draft state, replacing that day's entry. */
export function logWaist(s, date, value) {
  s.waistLog = (s.waistLog || []).filter((w) => w.date !== date);
  s.waistLog.push({ date, value });
  s.waistLog.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export function removeWaist(s, date) {
  s.waistLog = (s.waistLog || []).filter((w) => w.date !== date);
}

/** How many days back the waist change is read across: about a month. */
export const WAIST_SPAN_DAYS = 28;

/**
 * The newest waist against one from about a month before it, and the weight
 * across the same days.
 *
 * The comparison entry is the newest one at least 25 days older than the
 * latest, so a weekly habit compares four weeks even when one tape is a day or
 * two early; with less history it is the oldest entry at least a week older.
 * Weight is the 7-day average at each of the two dates, so a single salty
 * morning does not decide it.
 */
export function waistTrend(state, { today = todayISO() } = {}) {
  const all = waistIns(state).filter((w) => w.date <= today);
  if (!all.length) return null;
  const latest = all[all.length - 1];
  const t = dayNum(latest.date);
  const older = all.filter((w) => t - dayNum(w.date) >= WAIST_SPAN_DAYS - 3);
  const prev = older.length ? older[older.length - 1]
    : all.find((w) => t - dayNum(w.date) >= 7) || null;   // oldest first, so this is the oldest a week back
  const out = { latest, prev, change: null, days: null, weightChange: null, entries: all.length };
  if (!prev) return out;
  out.change = r2(latest.value - prev.value);
  out.days = t - dayNum(prev.date);
  const bw = weighIns(state);
  const avgAt = (iso) => {
    const lo = dayNum(iso) - 6, hi = dayNum(iso);
    const xs = bw.filter((b) => { const d = dayNum(b.date); return d >= lo && d <= hi; }).map((b) => b.value);
    return mean(xs);
  };
  const a = avgAt(prev.date), b = avgAt(latest.date);
  if (a != null && b != null) out.weightChange = r2(b - a);
  return out;
}

/** The bodyweight DOTS should use, in the profile's unit: this week's average, else the newest entry. */
export function dotsBodyweight(state, { today = todayISO() } = {}) {
  const t = bodyTrend(state, { today });
  if (t) return t.avg7 ?? t.latest.value;
  return Number(state.profile?.bodyweight) > 0 ? Number(state.profile.bodyweight) : null;
}

/* ---- DOTS -------------------------------------------------------------- */

/**
 * DOTS coefficients, as published with the formula and as OpenPowerlifting
 * computes them: 500 / (a·bw⁴ + b·bw³ + c·bw² + d·bw + e), with bodyweight in
 * kilograms clamped to the range the curve was fitted on.
 */
const DOTS = {
  male:   { a: -0.000001093,  b: 0.0007391293, c: -0.1918759221, d: 24.0900756, e: -307.75076, lo: 40, hi: 210 },
  female: { a: -0.0000010706, b: 0.0005158568, c: -0.1126655495, d: 13.6175032, e: -57.96288,  lo: 40, hi: 150 },
};

/** DOTS for a total and a bodyweight, both in kg; null without a sex the formula has. */
export function dots(totalKg, bodyweightKg, sex) {
  const k = DOTS[sex];
  if (!k || !(totalKg > 0) || !(bodyweightKg > 0)) return null;
  const x = Math.min(k.hi, Math.max(k.lo, bodyweightKg));
  const den = k.a * x ** 4 + k.b * x ** 3 + k.c * x ** 2 + k.d * x + k.e;
  return den > 0 ? Math.round(((totalKg * 500) / den) * 100) / 100 : null;
}

/** DOTS from numbers in the profile's unit. */
export function dotsIn(units, total, bodyweight, sex) {
  return dots(convertLoad(total, units, 'kg'), convertLoad(bodyweight, units, 'kg'), sex);
}
