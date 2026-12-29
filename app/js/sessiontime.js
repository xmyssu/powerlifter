/* ==========================================================================
   sessiontime.js — how long a session took, when Finish came late
   --------------------------------------------------------------------------
   A session runs from Start to Finish, and Finish is the tap people forget:
   the phone goes in the bag after the last set and the session stays open
   until the app is next opened, an hour later or the next morning. Every set
   carries the moment it was logged, so the real end is never in doubt: it is
   the last set. A Finish that comes soon after it stands (racking the bar, a
   cool-down, typing a note). One that comes more than FINISH_GAP_MINUTES
   later is the forgotten tap, and the session is timed to its last set.

   Pure: no store, no DOM. The engine closes a session with it
   (program.js `completeSession`), and everything that reports a duration
   reads it through `sessionMinutes`, which trims a session closed before this
   existed in the same way, so an old forgotten Finish stops reading as a
   four-hour workout too.
   ========================================================================== */

/** More than this many minutes between the last set and Finish, and Finish was forgotten. */
export const FINISH_GAP_MINUTES = 20;

/**
 * The longest duration reported as a session.
 *
 * With the trim above this is only reached by a session with no set times in
 * it, which is an old one or one with nothing logged. Past it, report nothing
 * rather than something false: a 600-minute "session" lands in the public
 * dashboard as fact and wrecks the axis of anything plotting duration.
 */
export const MAX_SESSION_MINUTES = 480;

/**
 * Idle this long and an open session is asked about.
 *
 * A long rest between sets is five minutes and a long break is twenty, so an
 * hour and a half with nothing logged is a session that is over. It is
 * measured from Start when nothing is logged yet, so a session opened at home
 * before the drive to the gym is not asked about on arrival.
 */
export const IDLE_PROMPT_MINUTES = 90;

const msOf = (v) => {
  if (v == null || v === '') return null;
  const t = typeof v === 'number' ? v : v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? t : null;
};

/** The newest time a set was logged, in ms, ignoring anything after `notAfter`. */
function lastSetMs(ses, notAfter = Infinity) {
  let last = null;
  for (const e of ses?.entries || []) {
    for (const s of e?.sets || []) {
      if (!s?.done) continue;
      const t = msOf(s.ts);
      if (t == null || t > notAfter) continue;
      if (last == null || t > last) last = t;
    }
  }
  return last;
}

/** When the last set was logged, as an ISO time, or null if no set has a time. */
export function lastSetAt(ses, { notAfter = null } = {}) {
  const t = lastSetMs(ses, msOf(notAfter) ?? Infinity);
  return t == null ? null : new Date(t).toISOString();
}

/**
 * When the session ended, given the moment Finish was tapped: the tap, or the
 * last set when the tap came more than FINISH_GAP_MINUTES after it.
 *
 * A set time after the tap is a correction made later (a set marked missed from
 * the history), not part of the session, so it cannot be the last set. A last
 * set before Start means a clock that moved, and then the tap is trusted.
 */
export function sessionEnd(ses, finishedAt = ses?.endedAt) {
  const end = msOf(finishedAt);
  if (end == null) return null;
  const tapped = typeof finishedAt === 'string' ? finishedAt : new Date(end).toISOString();
  const last = lastSetMs(ses, end);
  if (last == null) return tapped;
  const start = msOf(ses?.startedAt);
  if (start != null && last < start) return tapped;
  return end - last > FINISH_GAP_MINUTES * 60000 ? new Date(last).toISOString() : tapped;
}

/** Minutes from Start to the session's end as `sessionEnd` reads it; null if unknown or past belief. */
export function sessionMinutes(ses) {
  const start = msOf(ses?.startedAt);
  const end = msOf(sessionEnd(ses));
  if (start == null || end == null) return null;
  const mins = Math.round((end - start) / 60000);
  if (!(mins >= 0) || mins > MAX_SESSION_MINUTES) return null;
  return mins;
}

/** Whole minutes since anything happened in an open session: its last set, or its Start if none. */
export function idleMinutes(ses, now = Date.now()) {
  const last = Math.max(lastSetMs(ses) ?? -Infinity, msOf(ses?.startedAt) ?? -Infinity);
  const n = msOf(now);
  if (!Number.isFinite(last) || n == null) return null;
  return Math.max(0, Math.floor((n - last) / 60000));
}

/** "45 min", "2 h 5 min", "3 days". */
export function gapWords(mins) {
  const m = Math.max(0, Math.round(mins));
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) {
    const h = Math.floor(m / 60), r = m % 60;
    return r ? `${h} h ${r} min` : `${h} h`;
  }
  return `${Math.round(m / 1440)} days`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const localDay = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;

/**
 * A moment as the phone's clock shows it, said from `now`: "at 19:42",
 * "yesterday at 19:42", "on 26 Dec at 19:42".
 */
export function whenWords(iso, now = Date.now()) {
  const t = msOf(iso), n = msOf(now);
  if (t == null || n == null) return '';
  const d = new Date(t), today = new Date(n);
  const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const back = localDay(today) - localDay(d);
  if (back <= 0) return `at ${clock}`;
  if (back === 1) return `yesterday at ${clock}`;
  return `on ${d.getDate()} ${MONTHS[d.getMonth()]} at ${clock}`;
}
