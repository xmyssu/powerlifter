/* ==========================================================================
   rewind.js — a year of training, summed up for the Rewind story
   --------------------------------------------------------------------------
   Pure: reads the state, returns plain data in the lifter's own unit. The app
   draws it from the full log (views/rewind.js), and the same object goes out
   in the public snapshot (sync.js `publicSnapshot`) so friends can open it at
   rewind.html. One calculation, so the page a friend sees and the one on the
   phone cannot disagree about a number.

   Everything here is read off logged sets. A test day's numbers are the bars
   that went up, not estimates; an estimate is only ever called one.
   ========================================================================== */

import { convertLoad } from './rpe.js';
import { strengthTrend, milestones } from './coach.js';
import { weighIns } from './body.js';
import { todayISO } from './store.js';

export const REWIND_LIFTS = ['squat', 'bench', 'deadlift'];

/** Test days and meet day both log their attempts under these slots. */
const TEST_KEYS = { test_squat: 'squat', test_bench: 'bench', test_deadlift: 'deadlift' };

/** Days that are written to be easy, or that measure rather than train: kept out of "average RPE". */
const NOT_TRAINING = new Set(['deload', 'test', 'practice', 'meetWeek', 'postMeet', 'painWeek']);

/** Past this, a session is a Finish tapped the next morning, not a workout (as `sync.js` reports it). */
const MAX_SESSION_MINUTES = 480;

/** Test sessions this close to the first of a group are one test week. */
const TEST_WEEK_SPAN_DAYS = 14;

/** Fewer sessions than this in a year is not a year worth a story. */
export const REWIND_MIN_SESSIONS = 8;

const DAY = 864e5;
const r1 = (n) => Math.round(n * 10) / 10;
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const dayNum = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY);
const isoOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);

/** Years that have at least one finished session, newest first. */
export function rewindYears(state, { min = 1 } = {}) {
  const count = new Map();
  for (const s of state.sessions || []) {
    if (s.status !== 'done' || typeof s.date !== 'string') continue;
    const y = Number(s.date.slice(0, 4));
    count.set(y, (count.get(y) || 0) + 1);
  }
  return [...count].filter(([, n]) => n >= min).map(([y]) => y).sort((a, b) => b - a);
}

/**
 * The year a Rewind is in season for: the one finishing, from December, or the
 * one just finished, through January. Null the rest of the year.
 */
export function rewindSeason(today = todayISO()) {
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  if (m === 12) return y;
  if (m === 1) return y - 1;
  return null;
}

/**
 * One year of the log as the Rewind tells it, or null with nothing logged.
 *
 * `publicView` is for the snapshot anyone with the link can read: it leaves
 * bodyweight out when the lifter has switched it off for the public dashboard,
 * the same switch, so the two pages never disagree about what is private.
 */
export function rewindFor(state, { year, today = todayISO(), publicView = false } = {}) {
  const unit = state.profile?.units || 'kg';
  const y = String(year);
  const done = (state.sessions || [])
    .filter((s) => s.status === 'done' && typeof s.date === 'string' && s.date.startsWith(y))
    .sort(byDate);
  if (!done.length) return null;
  const to = (v, ses) => convertLoad(v || 0, ses.units || unit, unit);

  /* ---- volume, effort, calendar ---- */
  let sets = 0, missed = 0, reps = 0, tonnage = 0;
  const rpes = [];
  const minutes = [];
  const calendar = {};
  const months = new Map();
  const weekdays = [0, 0, 0, 0, 0, 0, 0];
  const weeks = new Map();
  let biggest = null;
  const rank = { t: 0, d: 1, k: 2 };

  for (const ses of done) {
    let sTon = 0, sReps = 0;
    let measured = ses.phase === 'test' || ses.phase === 'practice';
    for (const e of ses.entries || []) {
      if (TEST_KEYS[e.slotKey] && (e.sets || []).some((x) => x.done)) measured = true;
      for (const x of e.sets || []) {
        if (!x.done) continue;
        if (x.failed) { missed += 1; continue; }
        sets += 1;
        reps += x.reps || 0;
        sReps += x.reps || 0;
        sTon += to(x.load, ses) * (x.reps || 0);
        if (x.rpe != null && !NOT_TRAINING.has(ses.phase)) rpes.push(x.rpe);
      }
    }
    tonnage += sTon;
    const kind = measured ? 'k' : ses.phase === 'deload' ? 'd' : 't';
    if (calendar[ses.date] == null || rank[kind] > rank[calendar[ses.date]]) calendar[ses.date] = kind;
    const mo = ses.date.slice(0, 7);
    months.set(mo, (months.get(mo) || 0) + sTon);
    const n = dayNum(ses.date);
    const wd = (new Date(n * DAY).getUTCDay() + 6) % 7;       // 0 = Monday
    weekdays[wd] += 1;
    const monday = isoOf(n - wd);
    weeks.set(monday, (weeks.get(monday) || 0) + 1);
    if (!biggest || sTon > biggest.tonnage) biggest = { date: ses.date, tonnage: Math.round(sTon), reps: sReps, phase: ses.phase };
    if (ses.startedAt && ses.endedAt) {
      const m = Math.round((new Date(ses.endedAt) - new Date(ses.startedAt)) / 60000);
      if (m > 0 && m <= MAX_SESSION_MINUTES) minutes.push(m);
    }
  }

  const from = done[0].date, last = done[done.length - 1].date;
  const spanDays = dayNum(last) - dayNum(from) + 1;
  minutes.sort((a, b) => a - b);
  const median = minutes.length
    ? (minutes.length % 2 ? minutes[(minutes.length - 1) / 2] : (minutes[minutes.length / 2 - 1] + minutes[minutes.length / 2]) / 2)
    : null;
  const topDay = weekdays.indexOf(Math.max(...weekdays));
  const busiest = [...weeks].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0];

  // Every month from the first to the last, so a month off shows as one.
  const monthRows = [];
  for (let [yy, mm] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))]; ;) {
    const key = `${yy}-${String(mm).padStart(2, '0')}`;
    monthRows.push({ month: key, tonnage: Math.round(months.get(key) || 0) });
    if (key === last.slice(0, 7)) break;
    mm += 1; if (mm > 12) { mm = 1; yy += 1; }
  }

  /* ---- test days: the bars that went up ---- */
  const tests = [];
  for (const ses of done) {
    const hits = (ses.entries || []).filter((e) => TEST_KEYS[e.slotKey] && (e.sets || []).some((x) => x.done && x.load > 0));
    if (!hits.length) continue;
    let g = tests[tests.length - 1];
    if (!g || dayNum(ses.date) - dayNum(g.from) > TEST_WEEK_SPAN_DAYS) {
      g = { from: ses.date, to: ses.date, meet: false, lifts: {} };
      tests.push(g);
    }
    g.to = ses.date;
    if (ses.phase === 'meetWeek') g.meet = true;
    for (const e of hits) {
      const lift = TEST_KEYS[e.slotKey];
      const cur = g.lifts[lift] || { top: null, date: null, missed: 0 };
      for (const x of e.sets) {
        if (!x.done || !(x.load > 0)) continue;
        if (x.failed || !(x.reps >= 1)) { cur.missed += 1; continue; }
        const load = r1(to(x.load, ses));
        if (cur.top == null || load > cur.top) { cur.top = load; cur.date = ses.date; }
      }
      g.lifts[lift] = cur;
    }
  }
  for (const g of tests) {
    const tops = REWIND_LIFTS.map((l) => g.lifts[l]?.top);
    g.total = tops.every((v) => v != null) ? r1(tops.reduce((a, b) => a + b, 0)) : null;
  }

  /* ---- each lift: its estimate across the year, and its best single ---- */
  const lifts = {};
  for (const lift of REWIND_LIFTS) {
    const points = strengthTrend(state, lift)
      .filter((p) => p.date.startsWith(y) && !p.deload && !p.submax && !p.estimatedFromHighReps)
      .map((p) => [p.date, r1(p.value)]);
    const tested = tests.filter((g) => g.lifts[lift]?.top != null).map((g) => ({ date: g.lifts[lift].date, top: g.lifts[lift].top }));
    let bestSingle = null;
    for (const t of tested) if (!bestSingle || t.top > bestSingle.top) bestSingle = { ...t };
    if (bestSingle) {
      // A record only against something: the heaviest single on any earlier test or meet day.
      const prior = priorBestSingle(state, lift, bestSingle.date, unit);
      bestSingle.pr = prior != null && bestSingle.top > prior;
      bestSingle.prior = prior;
    }
    if (!points.length) { lifts[lift] = { points: [], tested, bestSingle }; continue; }
    const first = points[0][1];
    const best = Math.max(...points.map((p) => p[1]));
    lifts[lift] = {
      points,
      first,
      last: points[points.length - 1][1],
      best,
      bestDates: points.filter((p) => p[1] === best).map((p) => p[0]),
      gain: r1(best - first),
      pct: first > 0 ? r1(((best - first) / first) * 100) : null,
      tested,
      bestSingle,
    };
  }
  // The lift that moved most, if one moved at all.
  const star = REWIND_LIFTS
    .filter((l) => lifts[l].points.length >= 3 && lifts[l].pct > 0)
    .sort((a, b) => lifts[b].pct - lifts[a].pct)[0] || null;

  /* ---- bodyweight ---- */
  let bodyweight = null;
  if (!(publicView && state.settings?.publicBodyweight === false)) {
    const log = weighIns(state).filter((b) => b.date.startsWith(y));
    if (log.length >= 2 && log[0].date !== log[log.length - 1].date) {
      const end = log[log.length - 1].date;
      const week = log.filter((b) => dayNum(end) - dayNum(b.date) < 7);
      const avg = r1(week.reduce((n, b) => n + b.value, 0) / week.length);
      bodyweight = {
        first: { date: log[0].date, value: r1(log[0].value) },
        latest: { date: end, value: avg, days: week.length },
        change: r1(avg - log[0].value),
      };
    }
  }

  /* ---- what is next: the milestone card's own targets ---- */
  const next = milestones(state, { perLift: 1, today })
    .filter((r) => r.est && r.next?.[0])
    .map((r) => ({ lift: r.lift, label: r.next[0].label, load: r.next[0].load, est: r.est, away: r1(r.next[0].load - r.est) }))
    .filter((n) => n.away > 0);

  const name = (state.profile?.name || '').trim().split(/\s+/)[0] || null;

  return {
    v: 1,
    year: Number(year),
    unit,
    name,
    from,
    to: last,
    spanDays,
    sessions: done.length,
    trainingDays: Object.keys(calendar).length,
    sets,
    missed,
    reps,
    tonnage: Math.round(tonnage),
    typicalMinutes: median == null ? null : Math.round(median),
    avgRPE: rpes.length ? r1(rpes.reduce((a, b) => a + b, 0) / rpes.length) : null,
    topWeekday: { day: topDay, n: weekdays[topDay] },
    busiestWeek: busiest ? { start: busiest[0], n: busiest[1] } : null,
    calendar,
    months: monthRows,
    biggest,
    tests,
    lifts,
    star,
    bodyweight,
    next,
  };
}

/** The heaviest single made on any test or meet day before `date`, in `unit`. */
function priorBestSingle(state, lift, date, unit) {
  let best = null;
  for (const ses of state.sessions || []) {
    if (ses.status !== 'done' || !(ses.date < date)) continue;
    for (const e of ses.entries || []) {
      if (TEST_KEYS[e.slotKey] !== lift) continue;
      for (const x of e.sets || []) {
        if (!x.done || x.failed || !(x.reps >= 1) || !(x.load > 0)) continue;
        const v = r1(convertLoad(x.load, ses.units || unit, unit));
        if (best == null || v > best) best = v;
      }
    }
  }
  return best;
}

/** Just the two numbers the Today card needs, without the whole calculation. */
export function rewindHeadline(state, year) {
  const unit = state.profile?.units || 'kg';
  const y = String(year);
  let sessions = 0, tonnage = 0;
  for (const s of state.sessions || []) {
    if (s.status !== 'done' || typeof s.date !== 'string' || !s.date.startsWith(y)) continue;
    sessions += 1;
    for (const e of s.entries || []) for (const x of e.sets || []) {
      if (x.done && !x.failed) tonnage += convertLoad(x.load || 0, s.units || unit, unit) * (x.reps || 0);
    }
  }
  return { year: Number(year), sessions, tonnage: Math.round(tonnage), unit };
}
