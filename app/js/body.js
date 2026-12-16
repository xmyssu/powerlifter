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
