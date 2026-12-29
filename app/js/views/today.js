/* ==========================================================================
   views/today.js — the home screen: what you are doing today, and why
   ========================================================================== */

import { html, raw, esc, icon, $, $$, toast, sheet, closeSheet, fmtDate, relDays, confirmSheet, fold, wireFolds } from '../ui.js';
import { fmtLoadBare, plateBreakdown, fmtRPE } from '../rpe.js';
import { resolveDay, startSession, templateOf, resolveAssessment, cyclePlan, loadingWeeks, resolveTestDay,
         attemptsFor, discardSession, exitPeak, loadOptsForSlot, resolvePeakPrompt, startPeakNow,
         peakStatus, daysUntil, warmupFor, pctCaption, PEAK_WEEKS, PEAK_MIN_DAYS,
         startPostMeet, finishPostMeet, switchProgram, lightWeekDone, practiceLoad } from '../program.js';
import { DELOAD_CHECKLIST, WARMUP, RPE_SCALE, INTERMEDIATE_PL, ADVANCED_ACCUMULATION, ADVANCED_INTENSIFICATION,
         PRACTICE_KINDS } from '../templates.js';
import { activeInsights, sessionBriefing, readinessVerdict, READINESS_QUESTIONS, PAIN_PROTOCOL,
         testReadiness, planTestBlock, testPromotion, restAdvice, TEST_PROMPT_QUIET_DAYS, fmtMax,
         testWeekStatus } from '../coach.js';
import { byId } from '../exercises.js';
import { todayISO } from '../store.js';
import { weighIns, weighInOn, bodyTrend, parseBodyweight, logWeighIn, addDaysISO } from '../body.js';
import * as sync from '../sync.js';
import { setProgressTab } from './progress.js';
import { rewindSeason, rewindHeadline, REWIND_MIN_SESSIONS } from '../rewind.js';
import { tonnageWords } from '../rewindcards.js';
import { idleMinutes, lastSetAt, whenWords, gapWords, IDLE_PROMPT_MINUTES } from '../sessiontime.js';
import { finishSession } from './session.js';

let readinessDraft = null;

function view(ctx) {
  const st = ctx.state;
  const program = st.program;
  const tpl = templateOf(program);
  const active = st.sessions.find((s) => s.id === st.activeSessionId && s.status === 'active');
  const insights = activeInsights(st);
  const units = st.profile.units;

  if (program.pendingPeak) {
    return html`${raw(header(st, tpl))}${raw(weighRow(st, true))}${raw(peakPrompt(st))}`;
  }

  if (program.pendingAssessment) {
    return html`${raw(header(st, tpl))}${raw(weighRow(st, true))}${raw(assessmentPrompt())}`;
  }

  const resolved = resolveDay(st, {});
  const brief = sessionBriefing(resolved, st);
  const todaysReadiness = st.readiness.find((r) => r.date === todayISO());
  const verdict = todaysReadiness ? readinessVerdict(todaysReadiness, st) : null;
  // The swap offer names a day of the program; during the light week there is no such day to swap to.
  if (verdict && program.cursor.phase === 'postMeet') verdict.offerSwap = false;

  // A milestone inside a plate's reach is the most actionable thing the app can
  // tell a lifter, so it does not belong under the fold beneath the warm-up
  // card. When one is in range *and* going after it is actually the right call
  // today, the card comes up to meet the eye and carries the button with it.
  // The rest of the time it stays below, saying the same things quietly: an app
  // that asks for a max every morning is an app whose asking means nothing.
  const promo = testPromotion(st);
  const ms = promo.rows;
  // A test week already under way is the answer to "go and test it": the
  // card asking for one would be asking for what is happening.
  const week = testWeekStatus(st);
  const anyInRange = promo.promote && !(week && !week.finished);

  return html`
    ${raw(header(st, tpl))}

    <div class="stack-lg">
      ${raw(weighRow(st))}

      ${raw(insights.filter((i) => i.kind !== 'assessment').map(insightCard).join(''))}

      ${raw(meetDayBanner(st))}

      ${raw(testWeekCard(st, week, active))}

      ${raw(active ? resumeCard(active, resolved) : '')}

      ${raw(restCard(st, resolved))}

      ${raw(active ? '' : rewindCard(st))}

      ${raw(!st.settings.readinessCheck ? '' : verdict ? readinessCard(verdict) : readinessPrompt())}

      ${raw(anyInRange ? milestoneCard(st, ms, promo) : '')}

      <div class="day-head">
        <div class="day-head__meta">
          <span class="pill pill--accent">${esc(phaseLabel(resolved))}</span>
          <span class="pill">Day ${resolved.day}</span>
          <span class="pill ${resolved.dayDef.role === 'strength' ? 'pill--bad' : resolved.dayDef.role === 'technique' ? 'pill--info' : 'pill--warn'}">${esc(resolved.dayDef.label)}</span>
        </div>
        <div class="day-head__title">${esc(resolved.title || resolved.dayDef.label)}</div>
        ${raw(resolved.why ? `<div class="day-head__why">${esc(resolved.why)}</div>` : '')}
      </div>

      ${raw(resolved.isIntro ? fold('day:intro', 'banner banner--good', '<b>Intro week: fewer sets, normal weights</b>', `The first week back after the meet runs two-thirds of the written sets. The weights are the block's real ones, so this is not a light week: the volume comes off, not the load. The full block starts next week.`) : '')}

      ${raw(brief.notes.filter((n) => n.kind === 'deload' || n.kind === 'painWeek' || n.kind === 'cycle').map((n) =>
        fold(`day:${n.kind}`, `banner ${n.kind === 'deload' ? 'banner--good' : n.kind === 'painWeek' ? 'banner--warn' : ''}`, `<b>${esc(n.title)}</b>`, esc(n.text))).join(''))}

      <div class="stack-sm">
        ${raw(resolved.slots.map((s, i) => slotRow(s, i, units, st)).join(''))}
      </div>

      <div class="startdock">
        <button class="btn ${resolved.peakKind === 'meet' ? 'btn--good' : 'btn--primary'} btn--lg btn--block" data-start>
          ${raw(icon(resolved.peakKind === 'meet' ? 'trophy' : 'play'))} ${esc(active ? 'Resume session' : resolved.peakKind === 'meet' ? 'Start the meet' : 'Start session')}
        </button>
      </div>

      ${raw(warmupCard(resolved, st))}

      <div class="row" style="gap:8px">
        <button class="btn btn--ghost grow" data-plan>${raw(icon('today'))} Cycle plan</button>
        <button class="btn btn--ghost grow" data-pain>${raw(icon('warn'))} Something hurts</button>
      </div>

      ${raw(anyInRange || promo.reason === 'meet' || (week && !week.finished) ? '' : `<button class="btn btn--ghost btn--block" data-test>${raw(icon('trophy'))} Test day — go for a single</button>`)}

      ${raw(active ? '' : `<button class="btn btn--ghost btn--block" data-practice>${raw(icon('target'))} Practice singles — not a test</button>`)}

      ${raw(anyInRange ? '' : milestoneCard(st, ms, promo))}

      ${raw(scheduleNote(resolved, st))}
    </div>`;
}

/**
 * The meet date used to be a countdown and nothing else — it never changed a
 * single prescription, so the day itself arrived as an ordinary Day 4. If today
 * is the day, say so and offer the thing the date was set for.
 */
function meetDayBanner(st) {
  const d = st.program.meetDate;
  if (!d) return '';
  // Inside a peaking block the meet is a scheduled day with its own card, its
  // own attempts and its own start button. Two things offering to start it is
  // one thing too many.
  if (st.program.peak) return '';
  const out = relDays(d);
  if (out > 1 || out < 0) return '';
  return `<div class="insight insight--good">
    <div class="insight__icon">${icon('trophy')}</div>
    <div class="grow">
      <div class="insight__t">${out === 0 ? 'This is the day' : 'Tomorrow is the day'}</div>
      <div class="insight__b">${out === 0
        ? 'You set this date to find out what you can do. Three attempts a lift, computed from everything you have logged since you started.'
        : 'Keep today easy or take it off. Tomorrow is what the date was for.'}</div>
      ${out === 0 ? `<button class="btn btn--good btn--block" style="margin-top:10px" data-test>${icon('trophy')} Start test day</button>` : ''}
    </div>
  </div>`;
}

/**
 * Whether today is too soon after the last session.
 *
 * Above the fold because it is one of the few things on this screen that can
 * change the answer to "am I training at all today", and the only one the app
 * can work out on its own from a calendar it was previously ignoring.
 */
function restCard(st, resolved) {
  const r = restAdvice(st, resolved);
  if (!r) return '';
  const cls = r.level === 'bad' ? 'bad' : 'warn';
  return fold('rest', `insight insight--${cls}`,
    `<span class="insight__icon">${icon(r.level === 'bad' ? 'warn' : 'rest')}</span><span class="insight__t">${esc(r.title)}</span>`,
    `<div class="insight__b">${esc(r.text)}</div>${r.cite ? `<div class="insight__cite">${esc(r.cite)}</div>` : ''}`);
}

/**
 * The year's Rewind, in December and January, until it is hidden for the year.
 * Off while a session is running: the bar comes first.
 */
function rewindCard(st) {
  const year = rewindSeason(todayISO());
  if (!year || st.settings.rewindHidden === year) return '';
  const h = rewindHeadline(st, year);
  if (h.sessions < REWIND_MIN_SESSIONS) return '';
  return `<div class="rw-teaser">
    <a class="rw-teaser__go" href="#/rewind?y=${year}&amp;from=today">
      <span class="rw-teaser__plates" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      <span class="rw-teaser__t">Your ${year} Rewind</span>
      <span class="rw-teaser__b">${h.sessions} sessions, ${esc(tonnageWords(h.tonnage, h.unit))}. Tap to play it, and share it with friends.</span>
    </a>
    <button class="rw-teaser__x" type="button" data-rewind-hide="${year}" aria-label="Hide the ${year} Rewind from Today">${icon('x')}</button>
  </div>`;
}

/** What kind of week this is, in the words the lifter is living in. */
function phaseLabel(resolved) {
  if (resolved.peakKind === 'meet') return 'Meet day';
  if (resolved.isPostMeet) return 'Post-meet week';
  if (resolved.isIntro) return `Cycle ${resolved.cycle} · Intro week`;
  if (resolved.peakWeek === PEAK_WEEKS || resolved.phase === 'meetWeek') return 'Meet week';
  if (resolved.isPeak) return `Peak · week ${resolved.peakWeek} of ${PEAK_WEEKS}`;
  if (resolved.isDeload) return 'Deload';
  if (resolved.isPainWeek) return 'High-rep week';
  return `Cycle ${resolved.cycle} · Week ${resolved.week}`;
}

/**
 * Milestones, on the home screen rather than buried in a stats tab.
 *
 * The point of putting it here is the "in range" line: a lifter whose estimate
 * has quietly crossed four plates should find that out on the day it happens,
 * not the next time they go looking at a chart.
 */
function milestoneCard(st, rows, promo) {
  const units = st.profile.units;
  const promote = !!promo?.promote;
  const ready = promo?.ready || [];
  const body = rows.filter((r) => r.est).map((r) => {
    const name = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' }[r.lift];
    return r.next.map((n, i) => `<div class="kv">
      <span class="kv__k">${i === 0 ? esc(name) : ''}</span>
      <span class="kv__v">${esc(n.label)}
        ${n.missed
          ? `<span class="pill pill--bad">missed ${n.missed.daysAgo}d ago</span>`
          : n.inRange
            ? '<span class="pill pill--good">in range</span>'
            : `<span class="dim" style="font-weight:400">${fmtMax(n.away)} ${esc(units)} away${n.weeksOff ? ` · ~${n.weeksOff} wk` : ''}</span>`}
      </span>
    </div>`).join('');
  }).join('');
  if (!body) return '';
  const names = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' };
  const listed = ready.map((n) => `${names[n.lift]} ${n.label}`).join(', ');

  const inner = `${body}
    <p class="cite" style="margin-top:10px">${promote
      ? esc(`${listed} — your estimate says ${ready.length === 1 ? 'it is' : 'they are'} there, and today is a good day to find out. A test day is the only way to know.`)
      : promo?.detail
        ? esc(promo.detail)
        : 'Distances are from your estimated max; the weeks assume your current rate holds.'}</p>
    ${promote ? `<button class="btn btn--primary btn--block" style="margin-top:12px" data-test>${icon('trophy')} Test day — go and get it</button>
    <button class="btn btn--bare btn--block" style="margin-top:6px" data-snooze>Not now — stop asking for ${TEST_PROMPT_QUIET_DAYS} days</button>` : ''}`;
  // Up top it is one line saying how many are in range, and opens to the rest.
  if (promote) {
    return fold('milestones', 'card card--accent',
      `<span class="eyebrow" style="color:var(--accent)">${ready.length} milestone${ready.length === 1 ? '' : 's'} in range</span>`, inner);
  }
  return `<div class="card">
    <div class="eyebrow" style="margin-bottom:8px">Milestones</div>
    ${inner}
  </div>`;
}

/* ---- test week -------------------------------------------------------- */

const LIFT_LABEL = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' };

/** "today", "tomorrow", "Sat 19 Dec" — or, once it has gone by, the date and nothing more. */
function whenLabel(iso) {
  const d = relDays(iso);
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  return fmtDate(iso, { weekday: true });
}

function testRow(d, units, next = null) {
  const name = LIFT_LABEL[d.lift];
  if (d.done) {
    const top = d.done.top;
    const result = top
      ? `${fmtLoadBare(top.load)} × ${top.reps}${d.done.max != null ? ` · max ${fmtMax(d.done.max)}` : ''}`
      : 'nothing made';
    return `<div class="kv"><span class="kv__k"><span style="color:var(--good)">✓</span> ${esc(name)}</span>
      <span class="kv__v mono">${esc(result)} <span class="dim" style="font-weight:400">${esc(units)}</span>${d.done.missed ? ` <span class="pill pill--warn">${d.done.missed} missed</span>` : ''}</span></div>`;
  }
  const isNext = next && next.lift === d.lift;
  const when = d.due || d.date;
  const moved = d.due && d.due > d.date;
  return `<div class="kv"><span class="kv__k ${isNext ? '' : 'dim'}">${isNext ? `<b>${esc(name)}</b>` : esc(name)}</span><span class="kv__v ${isNext ? '' : 'dim'}" style="font-weight:${isNext ? 600 : 400}">${esc(whenLabel(when))}${moved && relDays(d.date) >= 0 ? ` <span class="tiny dim" style="font-weight:400">(was ${esc(fmtDate(d.date))})</span>` : ''}</span></div>`;
}

/**
 * The test week on Today: what is done, what is next, and whether today is its
 * day. Without it a test week was three trips to a sheet that remembered none
 * of them, and the second trip offered the lift you had already tested first.
 */
function testWeekCard(st, week, active) {
  if (!week) return '';
  const units = st.profile.units;
  if (week.finished) {
    // The results stay up for the day of the last test and the day after it.
    const since = -relDays(week.lastDate);
    if (since > 1) return '';
    return `<div class="card card--accent">
      <div class="row-between" style="margin-bottom:8px"><span class="eyebrow" style="color:var(--accent)">Test week done</span>${icon('trophy')}</div>
      ${week.days.map((d) => testRow(d, units)).join('')}
      <p class="small muted" style="margin-top:10px">These are your maxes now. Every weight the program gives you from Day 1 on is built from them.</p>
    </div>`;
  }
  const next = week.next;
  const name = LIFT_LABEL[next.lift];
  const due = relDays(next.due || next.date) <= 0;
  const testing = active && active.phase === 'test';
  const action = testing ? '' : due
    ? `<button class="btn btn--primary btn--block" style="margin-top:12px" data-testnext="${next.lift}">${icon('trophy')} Start the ${esc(name.toLowerCase())} test</button>`
    : `<p class="small muted" style="margin-top:10px">Rest until then. ${next.lift === 'bench' ? 'One clear day after a test is enough before bench' : 'Squat and deadlift want two clear days between them'}, and a single taken tired measures the tiredness. If a test slips, the days after it move with it.</p>
       <button class="btn btn--bare btn--block" style="margin-top:4px" data-test>Test it today anyway</button>`;
  return `<div class="card card--accent">
    <div class="eyebrow" style="color:var(--accent);margin-bottom:8px">Test week · ${week.count} of ${week.days.length} done</div>
    ${week.days.map((d) => testRow(d, units, next)).join('')}
    ${action}
    <p class="tiny dim" style="margin-top:10px">Day 1 of the block waits below until the tests are done.</p>
    <button class="btn btn--bare btn--block" style="margin-top:2px;font-size:.85rem;font-weight:500;opacity:.7" data-testend>End the test week</button>
  </div>`;
}

/** Start a test session for one lift and open it. */
function startTest(ctx, lift, testWeek) {
  let id = null;
  ctx.store.update((s) => {
    if (testWeek !== undefined) {
      if (testWeek) s.program.testWeek = testWeek; else delete s.program.testWeek;
    }
    s.program.testLifts = [lift];
    const ses = startSession(s, { ...s.program.cursor, phase: 'test' });
    s.sessions.push(ses);
    s.activeSessionId = ses.id;
    id = ses.id;
  });
  if (id) ctx.go('session');
}

/* ---- test day --------------------------------------------------------- */

/**
 * Pick the lifts, see the attempts, start the session.
 *
 * Lift selection matters more than it looks: maxing squat and bench first costs
 * real kilos off a deadlift taken an hour later, so a lifter chasing one number
 * should be able to take a day for that number alone. Defaulting to all three
 * and letting them uncheck is the version that makes that easy to notice.
 */
function openTestDay(ctx) {
  const st = ctx.state;
  const units = st.profile.units;
  const week = testWeekStatus(st);
  const open = week && !week.finished ? week : null;
  const chosen = new Set(open ? open.days.filter((d) => !d.done).map((d) => d.lift) : ['squat', 'bench', 'deadlift']);
  // Carrying on with the open week, or starting a new plan: carrying on when
  // every lift picked is one the week still has to do.
  const continuing = () => !!open && chosen.size > 0
    && [...chosen].every((l) => open.days.some((d) => d.lift === l && !d.done));
  const nextOf = () => (continuing()
    ? open.days.find((d) => !d.done && chosen.has(d.lift)).lift
    : chosen.size > 1 ? planTestBlock(st, { lifts: [...chosen] }).order[0] : [...chosen][0]);
  const goLabel = () => (chosen.size ? `Start the ${LIFT_LABEL[nextOf()].toLowerCase()} test` : 'Pick a lift');

  const ready = testReadiness(st);
  const LIFT_NAMES = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' };

  const readinessBlock = () => {
    if (ready.score == null) return '';
    const cls = { prime: 'good', good: 'good', fair: 'warn', poor: 'bad' }[ready.level] || 'info';
    return `<div class="insight insight--${cls}">
      <div class="insight__icon">${icon(ready.level === 'poor' ? 'warn' : 'check')}</div>
      <div class="grow">
        <div class="insight__t">${esc(ready.headline)} <span class="pill pill--${cls === 'bad' ? 'warn' : cls}">${ready.score}/100</span></div>
        <div style="margin-top:8px">
          ${ready.factors.map((f) => `<div class="kv">
            <span class="kv__k">${f.verdict === 'bad' ? '⚠ ' : ''}${esc(f.label)}</span>
          </div><div class="tiny dim" style="margin:-4px 0 6px">${esc(f.detail)}</div>`).join('')}
        </div>
        ${ready.window ? `<div class="tiny" style="margin-top:6px"><b>${esc(ready.window.text)}</b></div>` : ''}
      </div>
    </div>`;
  };

  const planBlock = () => {
    if (continuing()) {
      return `<div class="card card--flat">
        <div class="eyebrow" style="margin-bottom:8px">Your test week, from ${esc(fmtDate(open.start))}</div>
        ${open.days.map((d) => testRow(d, units)).join('')}
      </div>`;
    }
    if (chosen.size < 2) return '';
    const plan = planTestBlock(st, { lifts: [...chosen] });
    return `<div class="card card--flat">
      <div class="eyebrow" style="margin-bottom:8px">Suggested order</div>
      ${plan.days.map((d) => d.kind === 'test'
        ? `<div class="kv"><span class="kv__k"><b>${esc(fmtDate(d.date))}</b></span>
             <span class="kv__v">${esc(LIFT_NAMES[d.lift])}${d.target ? ` <span class="dim" style="font-weight:400">· ${esc(d.target.label)}</span>` : ''}</span></div>`
        : `<div class="kv"><span class="kv__k dim">${esc(fmtDate(d.date))}</span><span class="kv__v dim" style="font-weight:400">rest</span></div>`).join('')}
      <p class="cite" style="margin-top:8px">Squat and deadlift draw on the same recovery, so they never sit next to each other; bench barely does. The lift closest to a milestone goes first, while you are freshest. Starting below runs the first one; Today keeps the rest of the week and starts each lift on its day.</p>
    </div>`;
  };

  const table = () => ['squat', 'bench', 'deadlift'].map((lift) => {
    // A test day happens in the lifter's own gym, so these have to be weights
    // their plates can make — not the platform's 2.5 kg ladder. And they are
    // the test day's attempts, whose third may reach for the working max (see
    // `attemptsFor`), so the picker shows the day that will actually run.
    const a = attemptsFor(st, lift, { platform: false, test: true });
    const name = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' }[lift];
    return `<label class="pick" style="cursor:pointer">
      <input type="checkbox" data-lift="${lift}" ${chosen.has(lift) ? 'checked' : ''} style="margin-right:10px">
      <div class="pick__body">
        <div class="pick__title">${esc(name)}</div>
        <div class="pick__sub mono">${a
          ? `${fmtLoadBare(a.opener)} · ${fmtLoadBare(a.second)} · ${fmtLoadBare(a.third)} ${esc(units)}`
          : 'no estimate yet — work up by feel'}</div>
      </div>
    </label>`;
  }).join('');

  sheet({
    title: 'Test day',
    body: `<div class="stack">
      ${readinessBlock()}
      <p class="muted small">Three attempts each: an opener you could triple, a second you could double, and one real attempt at a weight you have not done. This sits outside your program and does not move your cycle. What you lift becomes your max, and the program's weights are built from it from then on.</p>
      <div class="stack-sm">${table()}</div>
      <div data-plan-slot>${planBlock()}</div>
      <button class="btn btn--primary btn--lg btn--block" data-go>${icon('trophy')} <span data-golabel>${esc(goLabel())}</span></button>
    </div>`,
    onMount(root, close) {
      const redrawPlan = () => {
        const slot = $('[data-plan-slot]', root);
        if (slot) slot.innerHTML = planBlock();
      };
      $$('[data-lift]', root).forEach((cb) => cb.onchange = () => {
        if (cb.checked) chosen.add(cb.dataset.lift); else chosen.delete(cb.dataset.lift);
        const go = $('[data-go]', root);
        if (go) go.disabled = chosen.size === 0;
        const label = $('[data-golabel]', root);
        if (label) label.textContent = goLabel();
        redrawPlan();
      });
      $('[data-go]', root).onclick = () => {
        if (!chosen.size) return;
        // A week is a plan, not a session: start the lift whose day this is and
        // keep the plan, so Today can start each of the others on its day.
        // Loading all three into one session would be the exact thing the plan
        // tells them not to do.
        const lift = nextOf();
        let testWeek;                        // undefined: leave any open week as it is
        if (!continuing() && chosen.size > 1) {
          const plan = planTestBlock(st, { lifts: [...chosen] });
          testWeek = { start: todayISO(), days: plan.days.filter((d) => d.kind === 'test').map((d) => ({ lift: d.lift, date: d.date })) };
        }
        close();
        startTest(ctx, lift, testWeek);
      };
    },
  });
}

/* ---- practice singles ---------------------------------------------------- */

/**
 * A single or two outside the program that does not count as a test.
 *
 * The test day writes what it is given into the maxes, so it is the wrong place
 * for the singles the book puts before a max — opener practice a week out and a
 * primer a day or two out. This is that place. The kind and the lifts default
 * to what an open test week is about to need: a primer for the next lift when
 * its test is a day or two off, otherwise the opener practice for the lifts
 * still to test.
 */
function openPractice(ctx) {
  const st = ctx.state;
  const units = st.profile.units;
  const week = testWeekStatus(st);
  const open = week && !week.finished ? week : null;
  const nextIn = open?.next ? relDays(open.next.due || open.next.date) : null;
  let kind = nextIn != null && nextIn >= 1 && nextIn <= 2 ? 'primer' : 'opener';
  const chosen = new Set(open
    ? (kind === 'primer' ? [open.next.lift] : open.days.filter((d) => !d.done).map((d) => d.lift))
    : ['squat', 'bench', 'deadlift']);

  const kindRows = () => Object.entries(PRACTICE_KINDS).map(([k, spec]) => `<label class="pick" style="cursor:pointer">
      <input type="radio" name="practice-kind" data-kind="${k}" ${k === kind ? 'checked' : ''} style="margin-right:10px">
      <div class="pick__body">
        <div class="pick__title">${esc(spec.label)}</div>
        <div class="pick__sub">${esc(spec.short)}</div>
      </div>
    </label>`).join('');

  const liftRows = () => ['squat', 'bench', 'deadlift'].map((lift) => {
    const load = practiceLoad(st, lift, kind);
    return `<label class="pick" style="cursor:pointer">
      <input type="checkbox" data-lift="${lift}" ${chosen.has(lift) ? 'checked' : ''} style="margin-right:10px">
      <div class="pick__body">
        <div class="pick__title">${esc(LIFT_LABEL[lift])}</div>
        <div class="pick__sub mono">${load != null ? `${fmtLoadBare(load)} ${esc(units)} × 1` : 'no estimate yet — work up by feel'}</div>
      </div>
    </label>`;
  }).join('');

  sheet({
    title: 'Practice singles',
    body: `<div class="stack">
      <p class="muted small">A heavy single to keep a max weight familiar before a test, or a light one to wake a lift up. It does not count as a test: your maxes, estimates and records stay as they are, and your cycle and test week do not move.</p>
      <div class="stack-sm">${kindRows()}</div>
      <p class="tiny dim" data-why>${esc(PRACTICE_KINDS[kind].why)}</p>
      <div class="stack-sm" data-lifts>${liftRows()}</div>
      <p class="tiny dim">A single that does not go up is still remembered, so the app will not plan an attempt above it.</p>
      <button class="btn btn--primary btn--lg btn--block" data-go ${chosen.size ? '' : 'disabled'}>${icon('target')} Start practice</button>
    </div>`,
    onMount(root, close) {
      const wireLifts = () => $$('[data-lift]', root).forEach((cb) => cb.onchange = () => {
        if (cb.checked) chosen.add(cb.dataset.lift); else chosen.delete(cb.dataset.lift);
        const go = $('[data-go]', root);
        if (go) go.disabled = chosen.size === 0;
      });
      wireLifts();
      $$('[data-kind]', root).forEach((r) => r.onchange = () => {
        if (!r.checked) return;
        kind = r.dataset.kind;
        // The weights are the kind's: an opener and a primer are different bars.
        const lifts = $('[data-lifts]', root);
        if (lifts) lifts.innerHTML = liftRows();
        const why = $('[data-why]', root);
        if (why) why.textContent = PRACTICE_KINDS[kind].why;
        wireLifts();
      });
      $('[data-go]', root).onclick = () => {
        if (!chosen.size) return;
        // In the order the lifts are taken in on a meet day.
        const lifts = ['squat', 'bench', 'deadlift'].filter((l) => chosen.has(l));
        close();
        startPractice(ctx, lifts, kind);
      };
    },
  });
}

/** Start a practice session and open it. */
function startPractice(ctx, lifts, kind) {
  let id = null;
  ctx.store.update((s) => {
    s.program.practice = { lifts, kind };
    const ses = startSession(s, { ...s.program.cursor, phase: 'practice' });
    s.sessions.push(ses);
    s.activeSessionId = ses.id;
    id = ses.id;
  });
  if (id) ctx.go('session');
}

/* ---- header ----------------------------------------------------------- */

function header(st, tpl) {
  const done = st.sessions.filter((s) => s.status === 'done').length;
  const meet = st.program.meetDate ? relDays(st.program.meetDate) : null;
  return `<div class="row-between" style="margin-bottom:18px">
    <div>
      <div class="eyebrow">${esc(tpl.name)}</div>
      <div class="tiny dim" style="margin-top:2px">
        ${done} session${done === 1 ? '' : 's'} logged${meet != null && meet >= 0 ? ` · ${meet} days to the meet` : ''}
      </div>
    </div>
    ${st.profile.bodyweight ? `<span class="pill mono">${esc(String(Math.round(Number(st.profile.bodyweight) * 10) / 10))} ${esc(st.profile.units)}</span>` : ''}
  </div>`;
}

/* ---- morning weight ----------------------------------------------------- */

/**
 * One line for the morning weigh-in: a box until today's weight is in, then
 * the weight and what this week's average is doing, linking to the chart.
 * Settings can switch it off for someone who does not weigh themselves.
 */
function weighRow(st, spaced = false) {
  if (st.settings.weighIn === false) return '';
  const units = st.profile.units;
  const today = todayISO();
  const mine = weighInOn(st, today);
  const gap = spaced ? ' style="margin-bottom:18px"' : '';
  const f1 = (v) => (Math.round(Number(v) * 10) / 10).toFixed(1);
  if (mine) {
    const t = bodyTrend(st, { today });
    const d = t?.avg7 != null && t?.prevAvg7 != null ? t.avg7 - t.prevAvg7 : null;
    const sign = d == null ? '' : Math.abs(d) < 0.05 ? '±0.0' : `${d > 0 ? '+' : '−'}${f1(Math.abs(d))}`;
    const note = t?.avg7 != null && t.entries >= 3
      ? `7-day avg ${f1(t.avg7)}${d != null ? ` (${sign})` : ''}`
      : 'Trend after a few more mornings';
    return `<button class="weighdone" data-gobody${gap}>
      <span class="weighdone__k">Today</span>
      <b class="mono">${esc(f1(mine.value))} ${esc(units)}</b>
      <span class="weighdone__s">${esc(note)}</span>
      ${icon('chevron', 'dim')}
    </button>`;
  }
  const last = weighIns(st).filter((b) => b.date < today).pop();
  return `<form class="weighin" data-weighin${gap}>
    <label class="weighin__k" for="weighin">Morning weight</label>
    <input class="input input--num weighin__in" id="weighin" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
      placeholder="${last ? esc(f1(last.value)) : '—'}" data-focus-key="weighin" aria-label="Morning weight in ${esc(units)}">
    <span class="weighin__u">${esc(units)}</span>
    <button class="btn btn--primary weighin__btn" type="submit">Save</button>
  </form>`;
}

/* ---- cards ------------------------------------------------------------ */

function insightCard(i) {
  const kindClass = { graduate: 'good', stall: 'warn', deloadDue: 'warn', layoff: 'info', meet: 'accent', plateau: 'warn' }[i.kind] || 'accent';
  const ico = { graduate: 'trophy', stall: 'warn', deloadDue: 'rest', layoff: 'info', meet: 'bolt', plateau: 'trend' }[i.kind] || 'info';
  // A notice with nothing to decide folds to its title; one that carries a
  // decision (switch block, start the light week) stays open with its button.
  if (!i.action && !i.endLightWeek) {
    // A plateau is a nudge rather than a decision, so it folds like the rest,
    // with a way to put it away for a block while something is being tried.
    const snooze = i.kind === 'plateau' && i.lift
      ? `<button class="btn btn--ghost" style="margin-top:10px" data-plateau="${esc(i.lift)}">Hide for four weeks</button>` : '';
    return fold(`insight:${i.kind}:${i.title}`, `insight insight--${kindClass}`,
      `<span class="insight__icon">${icon(ico)}</span><span class="insight__t">${esc(i.title)}</span>`,
      `<div class="insight__b">${esc(i.text)}</div>${snooze}`);
  }
  return `<div class="insight insight--${kindClass}">
    <div class="insight__icon">${icon(ico)}</div>
    <div class="grow">
      <div class="insight__t">${esc(i.title)}</div>
      <div class="insight__b">${esc(i.text)}</div>
      ${i.action === 'graduate' ? `<button class="btn btn--good" style="margin-top:10px" data-graduate>Switch to the advanced program</button>` : ''}
      ${i.action === 'closePeak' ? `<button class="btn btn--ghost" style="margin-top:10px" data-closepeak>Close the block — I did not compete</button>` : ''}
      ${i.action === 'postMeetStart' ? `<button class="btn btn--primary" style="margin-top:10px" data-postmeet>Start the light week</button>` : ''}
      ${i.action === 'startAccumulation' ? `<button class="btn btn--primary" style="margin-top:10px" data-block="${esc(ADVANCED_ACCUMULATION.id)}">Start the accumulation block</button>` : ''}
      ${i.action === 'startIntensification' ? `<button class="btn btn--primary" style="margin-top:10px" data-block="${esc(ADVANCED_INTENSIFICATION.id)}">Start the intensification block</button>` : ''}
      ${i.endLightWeek ? `<button class="btn btn--ghost" style="margin-top:10px" data-endlight>End the light week here</button>` : ''}
      ${i.action === 'startPeak' ? `<button class="btn btn--primary" style="margin-top:10px" data-peak="start">Start the peaking block now</button>` : ''}
    </div>
  </div>`;
}

function resumeCard(active, resolved) {
  const logged = active.entries.reduce((n, e) => n + e.sets.filter((s) => s.done).length, 0);
  const total = active.entries.reduce((n, e) => n + e.sets.length, 0);
  const idle = idleMinutes(active);
  const last = lastSetAt(active);
  // Left open: nothing logged for long enough that the session is over and
  // Finish was forgotten. The card says when the last set was and finishes it
  // from here, timed to that set rather than to now (sessiontime.js).
  if (last && idle != null && idle >= IDLE_PROMPT_MINUTES) {
    return `<div class="card card--accent">
      <div class="eyebrow" style="color:var(--accent)">${esc(active.phase === 'test' ? 'Test day still open' : active.phase === 'practice' ? 'Practice singles still open' : 'Session still open')}</div>
      <div class="small" style="margin-top:4px">Your last set was logged ${esc(whenWords(last))}, ${esc(gapWords(idle))} ago, with ${logged} of ${total} sets logged. Done? Finish it here and it is timed to that set, not to now.</div>
      <div class="row" style="gap:8px;margin-top:12px">
        <button class="btn btn--primary grow" data-finishopen>${icon('check')} Finish session</button>
        <button class="btn btn--bare" data-discard style="color:var(--bad);flex:0 0 auto">Discard</button>
      </div>
    </div>`;
  }
  // The way out is offered here as well as inside the session, because the most
  // likely reason to want it is having opened a session to look at it — and
  // having to go back into the thing you did not want in order to leave it is a
  // silly shape for that to take.
  return `<div class="card card--accent">
    <div class="row-between">
      <div>
        <div class="eyebrow" style="color:var(--accent)">${esc(active.phase === 'test' ? 'Test day in progress' : active.phase === 'practice' ? 'Practice singles in progress' : 'Session in progress')}</div>
        <div class="small" style="margin-top:3px">${logged} of ${total} sets logged</div>
      </div>
      <button class="btn btn--bare" data-discard style="color:var(--bad);flex:0 0 auto">Discard</button>
    </div>
  </div>`;
}

function readinessPrompt() {
  return `<button class="card card--flat" data-readiness style="width:100%;text-align:left">
    <div class="row" style="gap:12px">
      <div class="insight__icon">${icon('coach')}</div>
      <div class="grow">
        <div class="insight__t">How are you today?</div>
        <div class="insight__b small">Five taps. If you are wrecked, the book says train the easiest session of the week instead — this is how the app knows to tell you that.</div>
      </div>
      ${icon('chevron', 'dim')}
    </div>
  </button>`;
}

function readinessCard(v) {
  const cls = v.level === 'poor' ? 'bad' : v.level === 'fair' ? 'warn' : 'good';
  return `<div class="insight insight--${cls}">
    <div class="insight__icon">${icon(v.level === 'good' ? 'check' : 'warn')}</div>
    <div class="grow">
      <div class="row-between">
        <div class="insight__t">${esc(v.headline)}</div>
        <span class="pill pill--${cls} mono">${v.score}</span>
      </div>
      <div class="insight__b">${esc(v.advice)}</div>
      ${v.cite ? `<div class="insight__cite">${esc(v.cite)}</div>` : ''}
      <div class="row" style="gap:8px;margin-top:10px">
        ${v.offerSwap ? `<button class="btn btn--ghost" data-swapday="${v.swapToDay}">Swap to Day ${v.swapToDay}</button>` : ''}
        <button class="btn btn--bare small" data-readiness>Change</button>
      </div>
    </div>
  </div>`;
}

function slotRow(s, i, units, st) {
  const ex = s.exercise;
  const target = s.timed
    ? esc(s.prescription || 'timed holds')
    : `<b>${s.sets} × ${s.reps}</b>` + (s.targetRPE != null ? ` @ RPE <b>${fmtRPE(s.targetRPE)}</b>` : s.rpeRange ? ` @ RPE <b>${s.rpeRange[0]}-${s.rpeRange[1]}</b>` : '');
  const load = s.plannedLoad;
  const pb = load ? plateBreakdown(load, loadOptsForSlot(st, s.slotKey)) : null;
  const range = s.loadRange;
  const showRange = !!range && !range.exact;

  return `<div class="ex">
    <div class="ex__head">
      <div class="ex__num">${i + 1}</div>
      <div class="grow">
        <div class="ex__name">${esc(ex?.short || s.slot.slotType)}</div>
        <div class="ex__role">${esc([s.role, pctCaption(s, st), s.peakThinned ? 'tapered' : null].filter(Boolean).join(' · '))}</div>
        <div class="ex__target">${raw(target)}</div>
      </div>
      <div style="text-align:right;flex:0 0 auto">
        ${load
          ? `<div class="mono" style="font-size:${showRange ? '1.05' : '1.25'}rem;font-weight:700;letter-spacing:-.02em;white-space:nowrap">${showRange ? `${fmtLoadBare(range.low)}–${fmtLoadBare(range.high)}` : fmtLoadBare(load)}</div>
             <div class="tiny dim">${esc(units)}${!showRange && pb && !pb.ok ? ' ≈' : ''}</div>`
          : s.suggestedLoad != null
            // Worked out from the lifter's own sets on a barbell variation
            // (`variationSuggestion`): a target, labelled as a suggestion.
            ? `<div class="mono" style="font-size:1.25rem;font-weight:700;letter-spacing:-.02em;white-space:nowrap">${fmtLoadBare(s.suggestedLoad)}</div>
               <div class="tiny dim">${esc(units)} · suggested</div>`
          : s.target
            // An accessory's weight to aim for (`accessoryTarget`): last time's,
            // or a step up when every set got its reps.
            ? `<div class="mono" style="font-size:1.25rem;font-weight:700;letter-spacing:-.02em;white-space:nowrap">${fmtLoadBare(s.target.load)}</div>
               <div class="tiny dim">${esc(units)} · ${s.target.outcome === 'add' ? 'up a step' : 'same again'}</div>`
          : s.lastLoad != null
            // No prescription here, only a memory: shown quieter than a target.
            ? `<div class="mono dim" style="font-size:1.05rem;font-weight:600;white-space:nowrap">${fmtLoadBare(s.lastLoad)}</div>
               <div class="tiny dim">last time</div>`
            : `<span class="pill pill--warn">by feel</span>`}
      </div>
    </div>
  </div>`;
}

/**
 * The general warm-up, plus the ramp to today's first loaded lift in weights.
 *
 * The percentage table is still there underneath, because it is the thing that
 * generalises — but the first lift's ramp is printed in kilos, because the
 * lifter is about to walk to a bar and the arithmetic is the part that does not
 * survive contact with a gym floor.
 */
function warmupCard(resolved, st) {
  const lowRep = resolved.slots.some((s) => s.reps != null && s.reps <= 5);
  const scheme = lowRep ? WARMUP.lowRep : WARMUP.highRep;
  const units = st.profile.units;
  // The first barbell lift of the day, prescribed or not: a squat variation
  // that opens the session needs a ramp as much as the bench after it does.
  const first = resolved.slots.find((s) => !s.timed && (s.plannedLoad > 0
    || (s.startLoad > 0 && (s.role === 'main' || s.role === 'variation'))));
  const workLoad = first ? (first.plannedLoad ?? first.startLoad) : null;
  const ramp = first ? warmupFor(workLoad, first.reps, loadOptsForSlot(st, first.slotKey)) : null;

  return `<details class="acc">
    <summary class="acc__head" style="list-style:none;cursor:pointer">
      ${icon('chevron')}<b>Warm-up</b><span class="tiny dim">${esc(ramp ? `to ${fmtLoadBare(workLoad)} ${units}` : scheme.label)}</span>
    </summary>
    <div class="acc__body">
      <p><b>General</b></p>
      <ul>${WARMUP.general.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>
      ${ramp ? `<p style="margin-top:12px"><b>Ramp to ${esc(first.exercise?.short || first.slot.slotType)}</b></p>
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>Set</th><th>Reps</th><th class="r">Load</th></tr></thead>
        <tbody>${ramp.sets.map((x, i) => `<tr>
          <td class="mono">${i + 1}</td><td class="mono">${esc(String(x.reps))}</td>
          <td class="r mono">${fmtLoadBare(x.load)}${x.pct == null ? ' <span class="dim" style="font-weight:400">bar</span>' : ''}</td>
        </tr>`).join('')}
        <tr><td class="mono">${ramp.sets.length + 1}</td><td class="mono">${esc(String(first.reps ?? '—'))}</td>
          <td class="r mono"><b>${fmtLoadBare(workLoad)}</b></td></tr></tbody>
      </table></div>
      <p class="cite" style="margin-top:10px">Every other lift today gets the same ramp against its own working weight — it is on each exercise card in the session. p. 224.</p>`
      : `<p style="margin-top:12px"><b>Ramp on your first heavy lift</b></p>
      <div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>Set</th><th>Reps</th><th class="r">Load</th></tr></thead>
        <tbody>${scheme.sets.map((s, i) => `<tr>
          <td class="mono">${i + 1}</td><td class="mono">${esc(String(s.reps))}</td>
          <td class="r mono">${s.pct ? `${s.pct}%` : esc(s.label || '—')}</td>
        </tr>`).join('')}</tbody>
      </table></div>
      <p class="cite" style="margin-top:10px">Percentages are of your working weight for that lift. p. 224.</p>`}
    </div>
  </details>`;
}

function scheduleNote(resolved, st) {
  if (!resolved.scheduleNote) return '';
  return `<p class="cite">${esc(resolved.scheduleNote)}</p>`;
}

/* ---- the peaking block, offered rather than imposed -------------------- */

/**
 * The one decision in the program the app will not make on the lifter's behalf.
 *
 * It used to switch on its own at the first week boundary inside four weeks.
 * That is the right default and the wrong thing to do silently: the block is a
 * month, it cannot be unwound without throwing away the wave, and it fires off
 * a date typed in weeks earlier — by which time the lifter may be ill, the meet
 * may have moved, or they may simply not want to start it on a week that went
 * badly. So it asks, and "not yet" is a real answer that costs nothing.
 */
function peakPrompt(st) {
  const out = daysUntil(st.program.meetDate);
  const declines = st.program.peakDeclines || 0;
  const latest = Math.max(0, out - PEAK_MIN_DAYS);
  return `<div class="stack-lg">
    <div>
      <div class="eyebrow">${out} days to your meet</div>
      <h1 style="margin-top:6px">Start the peaking block?</h1>
      <p class="muted" style="margin-top:8px;line-height:1.6">
        Four weeks with a date on the end of them. Your strength-day mains drop to triples, then
        doubles, then a single at your opener; everything else runs at two-thirds of its sets and
        then stops. The week of the meet is a taper, a primer, and the platform.
      </p>
    </div>

    <div class="card card--flat">
      <div class="kv"><span class="kv__k">Weeks</span><span class="kv__v">${PEAK_WEEKS}, ending on meet day</span></div>
      <div class="kv"><span class="kv__k">Strength days</span><span class="kv__v">3 → 2 → 1 reps</span></div>
      <div class="kv"><span class="kv__k">Everything else</span><span class="kv__v">⅔ sets, then deload</span></div>
      <div class="kv"><span class="kv__k">Your wave</span><span class="kv__v">kept — anchors and stalls carry</span></div>
    </div>

    <div class="stack-sm">
      <button class="btn btn--primary btn--lg btn--block" data-peak="start">Start the block</button>
      <button class="btn btn--ghost btn--block" data-peak="later">Not yet — carry on as I am</button>
    </div>

    <p class="cite">${esc(declines
      ? `You have said not yet ${declines === 1 ? 'once' : `${declines} times`} already. The block needs ${PEAK_MIN_DAYS} days to fit, so you have about ${latest} more before the answer stops being yours.`
      : 'Saying not yet runs another ordinary week and asks again at the end of it. Nothing is lost either way — the block compresses itself from the front if you start it late.')}</p>
  </div>`;
}

/* ---- deload assessment ------------------------------------------------ */

function assessmentPrompt() {
  return `<div class="stack-lg">
    <div>
      <div class="eyebrow">Cycle complete</div>
      <h1 style="margin-top:6px">Five questions.</h1>
      <p class="muted" style="margin-top:8px;line-height:1.6">
        Three loading weeks are done. These decide whether you go straight into the next, heavier
        cycle or take a deload week first. Answer honestly — the whole point is that you cannot
        judge fatigue by how strong you feel on the day.
      </p>
    </div>
    <button class="btn btn--primary btn--lg btn--block" data-assess>Run the checklist</button>
    <p class="cite">Post-block assessment, pp. 123 and 218.</p>
  </div>`;
}

function openAssessment(ctx) {
  const answers = {};
  const body = () => `
    <div class="stack">
      <div class="stack-sm">
        ${DELOAD_CHECKLIST.map((c) => `
          <button class="pick" data-q="${c.key}" aria-pressed="${!!answers[c.key]}">
            <span class="pick__mark">${icon('check')}</span>
            <div class="pick__body"><div class="pick__title" style="font-weight:550">${esc(c.q)}</div></div>
          </button>`).join('')}
      </div>
      <div class="cite">Tap the ones that are true. Two or more means deload.</div>
      <button class="btn btn--primary btn--lg btn--block" data-submit>Get the verdict</button>
    </div>`;

  sheet({
    title: 'Post-cycle checklist',
    body: body(),
    onMount(root, close) {
      const wire = () => {
        for (const b of $$('[data-q]', root)) {
          b.onclick = () => {
            answers[b.dataset.q] = !answers[b.dataset.q];
            b.setAttribute('aria-pressed', String(!!answers[b.dataset.q]));
          };
        }
        $('[data-submit]', root).onclick = () => {
          let result;
          ctx.store.update((s) => { result = resolveAssessment(s, answers); });
          close();
          showVerdict(result, ctx);
        };
      };
      wire();
    },
  });
}

function showVerdict(result, ctx) {
  const map = {
    deload: { title: 'Deload week', cls: 'good' },
    painWeek: { title: 'High-rep week', cls: 'warn' },
    proceed: { title: 'Straight into the next cycle', cls: 'accent' },
  };
  const m = map[result.action] || map.proceed;
  const extra = result.action === 'deload'
    ? 'Next week runs at the lowest reps and lightest load of the wave, two-thirds of the sets. It should feel easy.'
    : result.action === 'painWeek'
      ? 'Run a normal week for volume and RPE, but raise your reps to 12-20. That keeps the stimulus and drops the peak joint stress.'
      : 'Loads go up one increment and the reps go back to the top of the range.';

  sheet({
    title: m.title,
    body: `<div class="stack">
      <div class="banner banner--${m.cls === 'accent' ? '' : m.cls}">${result.reasons.map(esc).join('<br>')}</div>
      <p class="small muted">${esc(extra)}</p>
      <button class="btn btn--primary btn--lg btn--block" data-ok>Got it</button>
    </div>`,
    onMount(root, close) { $('[data-ok]', root).onclick = () => { close(); ctx.refresh(); }; },
  });
}

/* ---- readiness sheet -------------------------------------------------- */

function openReadiness(ctx) {
  const existing = ctx.state.readiness.find((r) => r.date === todayISO());
  readinessDraft = { ...(existing || {}) };

  const body = () => `
    <div class="stack">
      ${READINESS_QUESTIONS.map((q) => `
        <div class="field">
          <div class="row-between">
            <span class="field__label">${esc(q.label)}</span>
            <span class="tiny dim">${esc(q.lowLabel)} → ${esc(q.highLabel)}</span>
          </div>
          <div class="seg">
            ${[1, 2, 3, 4, 5].map((n) => `<button class="seg__btn" data-r="${q.key}" data-v="${n}" aria-pressed="${Number(readinessDraft[q.key]) === n}">${n}</button>`).join('')}
          </div>
        </div>`).join('')}
      <button class="btn btn--primary btn--lg btn--block" data-save>Save</button>
    </div>`;

  sheet({
    title: 'Readiness',
    body: body(),
    onMount(root, close) {
      const wire = () => {
        for (const b of $$('[data-r]', root)) {
          b.onclick = () => {
            readinessDraft[b.dataset.r] = Number(b.dataset.v);
            for (const sib of $$(`[data-r="${b.dataset.r}"]`, root)) {
              sib.setAttribute('aria-pressed', String(sib === b));
            }
          };
        }
        $('[data-save]', root).onclick = () => {
          ctx.store.update((s) => {
            const entry = { date: todayISO(), ...readinessDraft };
            const i = s.readiness.findIndex((r) => r.date === entry.date);
            if (i >= 0) s.readiness[i] = entry; else s.readiness.push(entry);
          });
          close();
          ctx.refresh();
        };
      };
      wire();
    },
  });
}

/* ---- pain sheet ------------------------------------------------------- */

function openPain() {
  const p = PAIN_PROTOCOL;
  sheet({
    title: p.title,
    body: `<div class="stack">
      <p class="small muted">${esc(p.intro)}</p>
      <div class="stack-sm">
        ${p.chain.map((c, i) => `<div class="insight insight--warn">
          <div class="insight__icon"><b style="font-size:.813rem">${i + 1}</b></div>
          <div><div class="insight__t">${esc(c.step)}</div><div class="insight__b">${esc(c.detail)}</div></div>
        </div>`).join('')}
      </div>
      <div class="banner banner--warn"><b>${esc(p.jointOnly.split('.')[0])}.</b> ${esc(p.jointOnly.split('.').slice(1).join('.').trim())}</div>
      <div class="card card--flat">
        <div class="insight__t" style="margin-bottom:4px">${esc(p.bfr.title)}</div>
        <div class="small muted">${esc(p.bfr.detail)}</div>
      </div>
      <div class="banner banner--bad">${esc(p.escalate)}</div>
      <p class="cite">${esc(p.cite)}</p>
    </div>`,
  });
}

/* ---- cycle plan sheet ------------------------------------------------- */

function openPlan(ctx) {
  const st = ctx.state;
  const plan = cyclePlan(st);
  const units = st.profile.units;

  sheet({
    title: plan.peaking ? 'Peaking block — the weeks ahead' : `${plan.template.name} — cycle plan`,
    body: `<div class="stack">
      ${plan.weeks.map((wk) => `
        <div>
          <div class="eyebrow" style="margin-bottom:8px">${esc(plan.peaking ? (wk.phase === 'meetWeek' ? 'Meet week' : `Peak week ${wk.week}`) : `Week ${wk.week}`)}</div>
          ${wk.note ? `<p class="cite" style="margin:-4px 0 8px">${esc(wk.note)}</p>` : ''}
          <div class="tbl-wrap"><table class="tbl">
            <thead><tr><th>Exercise</th><th class="r">Sets</th><th class="r">Reps</th><th class="r">RPE</th></tr></thead>
            <tbody>
              ${wk.days.map((d) => `
                <tr><td colspan="4" style="padding-top:12px"><span class="eyebrow">Day ${d.day} · ${esc(d.label)}</span></td></tr>
                ${d.peakKind === 'meet'
                  ? `<tr><td colspan="4" class="dim">Squat, bench, deadlift — three attempts each, off your attempt card.</td></tr>`
                  : d.slots.map((s) => `<tr>
                  <td>${esc(s.name)}</td>
                  <td class="r mono">${s.sets}</td>
                  <td class="r mono">${s.reps ?? '—'}</td>
                  <td class="r mono">${s.rpe != null ? fmtRPE(s.rpe) : s.rpeRange ? `${s.rpeRange[0]}-${s.rpeRange[1]}` : '—'}</td>
                </tr>`).join('')}`).join('')}
            </tbody>
          </table></div>
        </div>`).join('')}
      <p class="cite">Loads are not shown here because they are set by your first-set RPE each week, not fixed in advance.${plan.peaking ? ' Meet week is a taper: the numbers on those days are deliberately small and are not a measure of anything.' : ''}</p>
      ${plan.peaking ? `<button class="btn btn--bare btn--block" data-leavepeak style="color:var(--bad)">Leave the peaking block</button>` : ''}
    </div>`,
    onMount(root, close) {
      // A month is a long time to be locked into a decision made on a Sunday.
      // The prompt before the block starts is the main answer to that; this is
      // the answer for a lifter who is already inside one and should not be.
      $('[data-leavepeak]', root)?.addEventListener('click', async () => {
        const yes = await confirmSheet({
          title: 'Leave the peaking block?',
          message: 'Nothing is recorded as a meet and no maxes are written. Your strength-day anchors are converted back to the wave\'s rep ranges and an ordinary cycle starts from week 1 — so the block\'s remaining weeks are given up, not banked. If the meet is still on, you will be offered the block again at the end of next week.',
          confirmLabel: 'Leave it',
          danger: true,
        });
        if (!yes) return;
        ctx.store.update((s) => { exitPeak(s, { competed: false, meetStillOn: true }); });
        close();
        toast('Back on an ordinary cycle.');
        ctx.refresh();
      });
    },
  });
}

/* ---- mount ----------------------------------------------------------- */

function mount(root, ctx) {
  const st = ctx.state;
  wireFolds(root);

  const hideRewind = $('[data-rewind-hide]', root);
  if (hideRewind) hideRewind.onclick = () => {
    const year = Number(hideRewind.dataset.rewindHide);
    ctx.store.update((s) => { s.settings.rewindHidden = year; });
    toast(`Hidden. The ${year} Rewind stays under Progress.`);
  };

  const weigh = $('[data-weighin]', root);
  if (weigh) weigh.onsubmit = (ev) => {
    ev.preventDefault();
    const input = $('#weighin', weigh);
    const units = ctx.state.profile.units;
    const v = parseBodyweight(input.value, units);
    if (v == null) { toast(`That does not look like a bodyweight in ${units}.`, 'bad'); input.focus(); return; }
    input.blur();
    ctx.store.update((s) => { logWeighIn(s, todayISO(), v); });
    if (sync.isConfigured()) sync.requestWeighInPush();
    toast(`${v.toFixed(1)} ${units} logged.`, 'good');
    ctx.refresh();
  };
  $$('[data-gobody]', root).forEach((b) => b.onclick = () => { setProgressTab('body'); ctx.go('progress'); });

  $$('[data-plateau]', root).forEach((b) => b.onclick = () => {
    const lift = b.dataset.plateau;
    ctx.store.update((s) => {
      s.settings.plateauSnooze = { ...(s.settings.plateauSnooze || {}), [lift]: addDaysISO(todayISO(), 28) };
    });
    toast('Hidden for four weeks. It comes back if the lift still has not moved.');
    ctx.refresh();
  });

  $$('[data-start]', root).forEach((b) => b.onclick = () => {
    const active = st.sessions.find((s) => s.id === st.activeSessionId && s.status === 'active');
    if (!active) {
      let id;
      ctx.store.update((s) => {
        const ses = startSession(s, s.program.cursor);
        s.sessions.push(ses);
        s.activeSessionId = ses.id;
        id = ses.id;
      });
    }
    ctx.go('session');
  });

  $$('[data-peak]', root).forEach((b) => b.onclick = async () => {
    const start = b.dataset.peak === 'start';
    if (start && !ctx.state.program.pendingPeak) {
      // The button on the "you said not yet" card: no prompt is outstanding, so
      // this is a fresh decision rather than an answer to one.
      let res = null;
      ctx.store.update((s) => { res = startPeakNow(s); });
      if (!res) { toast('The meet is no longer far enough out for a block.', 'bad'); return; }
      toast('Peaking block started.', 'good');
      ctx.refresh();
      return;
    }
    if (!start) {
      const yes = await confirmSheet({
        title: 'Not yet?',
        message: 'You will train another ordinary week and be asked again at the end of it. The block compresses from the front if you start it late, so the loading weeks are what you give up — the opener rehearsal and the taper are not.',
        confirmLabel: 'Carry on as I am',
      });
      if (!yes) return;
    }
    let res = null;
    ctx.store.update((s) => { res = resolvePeakPrompt(s, { start }); });
    toast(res?.started ? 'Peaking block started.' : 'Carrying on — you will be asked again next week.', res?.started ? 'good' : '');
    ctx.refresh();
  });

  $$('[data-assess]', root).forEach((b) => b.onclick = () => openAssessment(ctx));
  $$('[data-readiness]', root).forEach((b) => b.onclick = () => openReadiness(ctx));
  $$('[data-pain]', root).forEach((b) => b.onclick = () => openPain());
  $$('[data-plan]', root).forEach((b) => b.onclick = () => openPlan(ctx));
  $$('[data-test]', root).forEach((b) => b.onclick = () => openTestDay(ctx));
  $$('[data-practice]', root).forEach((b) => b.onclick = () => openPractice(ctx));
  $$('[data-testnext]', root).forEach((b) => b.onclick = () => startTest(ctx, b.dataset.testnext));
  $$('[data-testend]', root).forEach((b) => b.onclick = async () => {
    const yes = await confirmSheet({
      title: 'End the test week?',
      message: 'The lifts you have tested keep their new maxes. The ones you have not are left where they were, and the program carries on from Day 1.',
      confirmLabel: 'End it',
    });
    if (!yes) return;
    ctx.store.update((s) => { delete s.program.testWeek; });
    ctx.refresh();
  });

  $$('[data-snooze]', root).forEach((b) => b.onclick = () => {
    const until = new Date();
    until.setDate(until.getDate() + TEST_PROMPT_QUIET_DAYS);
    ctx.store.update((s) => { s.settings.testPromptSnoozedUntil = todayISO(until); });
    toast(`Milestones stay on the board — the app will stop asking for ${TEST_PROMPT_QUIET_DAYS} days.`);
    ctx.refresh();
  });

  $$('[data-closepeak]', root).forEach((b) => b.onclick = async () => {
    const yes = await confirmSheet({
      title: 'Close the peaking block?',
      message: 'Nothing is recorded as a meet and no maxes are written. A normal cycle starts next, back at the top of your rep ranges — the block\'s heavier anchors are converted back down as the reps go back up, so week 1 lands where an ordinary cycle would have.',
      confirmLabel: 'Close it',
    });
    if (!yes) return;
    ctx.store.update((s) => { exitPeak(s, { competed: false }); });
    toast('Peaking block closed.');
    ctx.refresh();
  });
  $$('[data-finishopen]', root).forEach((b) => b.onclick = () => finishSession(ctx));
  $$('[data-discard]', root).forEach((b) => b.onclick = async () => {
    const active = ctx.state.sessions.find((x) => x.id === ctx.state.activeSessionId && x.status === 'active');
    if (!active) return;
    const logged = active.entries.reduce((n, e) => n + e.sets.filter((x) => x.done).length, 0);
    const yes = await confirmSheet({
      title: 'Discard this session?',
      message: logged
        ? `${logged} logged set${logged === 1 ? '' : 's'} will be deleted and nothing will be written to your history. Your cycle stays exactly where it is.`
        : 'Nothing has been logged, so nothing is lost. Your cycle stays exactly where it is.',
      confirmLabel: logged ? `Discard ${logged} set${logged === 1 ? '' : 's'}` : 'Discard',
      danger: true,
    });
    if (!yes) return;
    ctx.store.update((s) => { discardSession(s, active.id); });
    toast('Session discarded.');
    ctx.refresh();
  });

  $$('[data-postmeet]', root).forEach((b) => b.onclick = () => {
    ctx.store.update((s) => { startPostMeet(s); });
    toast('Light week started.', 'good');
    ctx.refresh();
  });

  $$('[data-endlight]', root).forEach((b) => b.onclick = async () => {
    const yes = await confirmSheet({
      title: 'End the light week?',
      message: 'The rest of the post-meet sessions are skipped and your current program picks up at its first day. Use this if you are staying on this program; to start a block, use the block button instead.',
      confirmLabel: 'End the light week',
    });
    if (!yes) return;
    ctx.store.update((s) => { finishPostMeet(s); });
    ctx.refresh();
  });

  $$('[data-block]', root).forEach((b) => b.onclick = async () => {
    const id = b.dataset.block;
    const accumulation = id === ADVANCED_ACCUMULATION.id;
    // The intro week only runs for a lifter who skipped the light week (see `finishPostMeet`).
    const am = ctx.state.program.afterMeet;
    const intro = am?.introPending && !lightWeekDone(am);
    const yes = await confirmSheet({
      title: accumulation ? 'Start the accumulation block?' : 'Start the intensification block?',
      message: accumulation
        ? `Six days a week, higher reps, more accessory work.${intro ? ' The first week runs two-thirds of the sets.' : ''} Your history, maxes and exercise choices are kept, and you can switch back in Settings.`
        : 'Fewer reps and heavier loads, with the accessories stripped back. Your history, maxes and exercise choices are kept, and you can switch back in Settings.',
      confirmLabel: accumulation ? 'Start accumulation' : 'Start intensification',
    });
    if (!yes) return;
    ctx.store.update((s) => { switchProgram(s, id); });
    toast(accumulation ? 'Accumulation block started.' : 'Intensification block started.', 'good');
    ctx.refresh();
  });

  $$('[data-swapday]', root).forEach((b) => b.onclick = () => {
    const day = Number(b.dataset.swapday);
    ctx.store.update((s) => { s.program.cursor.day = day; });
    toast(`Switched to Day ${day}.`);
    ctx.refresh();
  });

  $$('[data-graduate]', root).forEach((b) => b.onclick = async () => {
    const yes = await confirmSheet({
      title: 'Move to the advanced program?',
      message: 'This starts a fresh accumulation block — six days a week, an RPE to hit on every set instead of only the first. Your history and maxes are kept. You can switch back in Settings.',
      confirmLabel: 'Start accumulation block',
    });
    if (!yes) return;
    ctx.store.update((s) => {
      // The same switch as Settings makes, so the exercise choices and the meet
      // record come along rather than resetting to the book's defaults.
      const from = s.program.templateId;
      switchProgram(s, ADVANCED_ACCUMULATION.id);
      s.program.events.push({ date: todayISO(), kind: 'graduated', from });
      s.profile.trainingAge = 'advanced';
    });
    toast('Advanced accumulation block started.', 'good');
    ctx.refresh();
  });
}

export default { id: 'today', render: view, mount };
