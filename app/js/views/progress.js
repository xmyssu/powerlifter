/* ==========================================================================
   views/progress.js — are you actually getting stronger?
   --------------------------------------------------------------------------
   The book's position is that you do not need to test 1RMs to know: if the
   same reps at the same RPE need more weight, you got stronger. So the primary
   chart is estimated 1RM over time, built from every logged set, and the app is
   explicit that estimates from high-rep sets are not trustworthy.
   ========================================================================== */

import { html, raw, esc, icon, $, $$, sheet, closeSheet, fmtDate, sparkline, toast, confirmSheet, fold, wireFolds } from '../ui.js';
import { fmtLoadBare, fmtRPE, e1RM, pctOf1RM, convertLoad, parseNum, normalizeRPE, RPE_MIN, RPE_MAX } from '../rpe.js';
import { strengthTrend, trendSummary, fmtMax } from '../coach.js';
import { volumeAudit, templateOf, slotHistory, loadingWeeks, markSetMissed, liftRecord, isSubmaximalSlot } from '../program.js';
import { weighIns, weighInOn, bodyTrend, dotsIn, dotsBodyweight, parseBodyweight, logWeighIn, removeWeighIn, addDaysISO,
         WEIGHT_GOALS, GOAL_RATE_LIMIT, cleanGoal, goalVerdict, goalWords, parseRate,
         waistUnit, parseWaist, waistIns, logWaist, removeWaist, waistTrend } from '../body.js';
import { projectionFor, projectionCached } from '../projection.js';
import { todayISO } from '../store.js';
import { TEST_DAY } from '../templates.js';
import { byId } from '../exercises.js';
import * as sync from '../sync.js';
import { rewindYears, REWIND_MIN_SESSIONS } from '../rewind.js';
import { MUSCLE_GROUPS, MUSCLE_TARGET, muscleWeek, firstTrainingWeek, shiftWeek, thisWeek, targetBand } from '../muscles.js';
import { POSES, PHOTO_EVERY_DAYS, photoDays, daysSincePhotos, comparePair, listPhotos, savePhotos, deletePhoto, preparePhoto } from '../photos.js';

const LIFTS = [
  { key: 'squat', label: 'Squat' },
  { key: 'bench', label: 'Bench press' },
  { key: 'deadlift', label: 'Deadlift' },
];

let tab = 'strength';
/** Open Progress on a given tab next time it is drawn (Today's weigh-in row opens Body). */
export function setProgressTab(t) { tab = t; }
/** Which projection the card shows: every set at the card's RPE, or a point easier. */
let projMode = 'target';
/** How far back the bodyweight chart reaches: '4w', '3m' or 'all'. */
let bodyRange = '4w';
/** The month the calendar shows, as 'YYYY-MM'; null is this month. */
let calMonth = null;
/** The week the muscle card shows, as its Monday; null is this week. */
let muscleWeekStart = null;
let showAllWeights = false;

const round1 = (n) => Math.round(Number(n) * 10) / 10;
const f1 = (v) => (v == null ? '—' : round1(v).toFixed(1));
/** A change with its sign, a real minus, and "±" for no change at all. */
function signed(n, dp = 1) {
  const m = 10 ** dp;
  const t = (Math.round(Math.abs(n) * m) / m).toFixed(dp);
  if (Number(t) === 0) return `±${t}`;
  return `${n > 0 ? '+' : '−'}${t}`;
}

function view(ctx) {
  const st = ctx.state;
  const done = st.sessions.filter((s) => s.status === 'done');

  if (!done.length) {
    return html`
      <h1 style="margin-bottom:18px">Progress</h1>
      <div class="empty">
        ${raw(icon('trend'))}
        <p>Nothing logged yet. Finish a session and your estimated maxes start plotting themselves.</p>
      </div>
      ${raw(volumeCard(st))}`;
  }

  return html`
    <div class="rw-head">
      <h1 style="margin-bottom:14px">Progress</h1>
      ${raw(rewindYears(st, { min: REWIND_MIN_SESSIONS }).slice(0, 3).map((y) =>
        `<a class="rw-chip" href="#/rewind?y=${y}&amp;from=progress"><span class="rw-teaser__plates" aria-hidden="true"><i></i><i></i><i></i><i></i></span>${y} Rewind</a>`).join(''))}
    </div>
    <div class="seg seg--lg" style="margin-bottom:18px">
      <button class="seg__btn" data-tab="strength" aria-pressed="${tab === 'strength'}">Strength</button>
      <button class="seg__btn" data-tab="body" aria-pressed="${tab === 'body'}">Body</button>
      <button class="seg__btn" data-tab="history" aria-pressed="${tab === 'history'}">History</button>
      <button class="seg__btn" data-tab="volume" aria-pressed="${tab === 'volume'}">Volume</button>
    </div>
    ${raw(tab === 'strength' ? strengthTab(st) : tab === 'body' ? bodyTab(st) : tab === 'history' ? historyTab(st) : volumeTab(st))}`;
}

/* ---- strength -------------------------------------------------------- */

function strengthTab(st) {
  const units = st.profile.units;
  const latest = {};
  const cards = LIFTS.map(({ key, label }) => {
    const points = strengthTrend(st, key);
    const sum = trendSummary(points);
    const tested = st.maxes[key];
    latest[key] = points.length ? (sum ? sum.last.value : points[0].value) : null;

    if (!points.length) {
      return `<div class="card"><div class="row-between"><b>${esc(label)}</b>
        <span class="pill">no data yet</span></div></div>`;
    }

    return `<div class="card">
      <div class="row-between" style="margin-bottom:4px">
        <b>${esc(label)}</b>
        <span class="pill pill--accent mono">${fmtLoadBare(sum ? sum.last.value : points[0].value)} ${esc(units)}</span>
      </div>
      <div class="tiny dim" style="margin-bottom:12px">Estimated 1RM · latest</div>

      ${lineChart(points, units)}

      <div class="statgrid" style="margin-top:14px">
        ${sum ? `
          <div class="stat">
            <div class="stat__k">Change</div>
            <div class="stat__v ${sum.delta >= 0 ? 'stat__v--good' : 'stat__v--bad'}">${sum.delta >= 0 ? '+' : ''}${fmtLoadBare(sum.delta)}</div>
            <div class="stat__s">since you started</div>
          </div>
          <div class="stat">
            <div class="stat__k">Trend</div>
            <div class="stat__v ${sum.perWeek >= 0 ? 'stat__v--good' : 'stat__v--bad'}">${sum.perWeek >= 0 ? '+' : ''}${(Math.round(sum.perWeek * 10) / 10)}</div>
            <div class="stat__s">${esc(units)} / week</div>
          </div>
          <div class="stat">
            <div class="stat__k">Best</div>
            <div class="stat__v">${fmtLoadBare(sum.best.value)}</div>
            <div class="stat__s">${esc(fmtDate(sum.best.date))}</div>
          </div>` : ''}
        ${tested?.value ? `<div class="stat">
          <div class="stat__k">Entered</div>
          <div class="stat__v">${fmtLoadBare(tested.value)}</div>
          <div class="stat__s">${esc(fmtDate(tested.date))}</div>
        </div>` : ''}
      </div>

      ${points.some((p) => p.estimatedFromHighReps || p.submax || p.deload) ? `<p class="cite" style="margin-top:10px">${
        [points.some((p) => p.estimatedFromHighReps)
          ? 'Some points come from sets above six reps, and the book only trusts estimates from about a five-rep set or heavier.'
          : null,
         points.some((p) => p.submax)
          ? 'Some come from technique or primer work, which is prescribed at RPE 5 and so reads a max by extrapolating a long way — a half-point misjudgement there moves the estimate more than a hard triple ever would.'
          : null,
         points.some((p) => p.deload)
          ? 'Deload weeks are light by design and dip for that reason.'
          : null,
        ].filter(Boolean).map(esc).join(' ')
      } They are all plotted, and none of them count towards the change, trend or best above.</p>` : ''}

      <button class="btn btn--ghost btn--block" style="margin-top:12px" data-detail="${key}">All sets</button>
    </div>`;
  }).join('');

  // The projection runs the engine forward through two blocks, which is a
  // noticeable pause on a phone. Drawn from the cache when it is current;
  // otherwise the card is filled in just after the screen appears (`mount`).
  const proj = projectionCached(st);
  const projHTML = proj === undefined ? '<div data-projection></div>' : projectionCard(st, proj);

  return `<div class="stack-lg">
    ${dotsCard(st, latest)}
    ${cards}
    ${projHTML}
    <div class="banner">
      <b>You do not have to test.</b> If the same reps at the same RPE need more weight than last
      cycle, you got stronger — that is what these lines are. If you do want to test, every 6 to 12
      weeks is plenty, and a 3-5 rep max estimates your single as well as a true 1RM attempt does.
    </div>
  </div>`;
}

/** SVG line chart of e1RM over time. */
function lineChart(points, units) {
  const W = 320, H = 150, PL = 34, PR = 6, PT = 8, PB = 20;
  if (points.length < 2) {
    return `<div class="card card--flat card--pad-sm center small muted">One data point so far — a line needs two.</div>`;
  }
  const vals = points.map((p) => p.value);
  let min = Math.min(...vals), max = Math.max(...vals);
  const pad = (max - min) * 0.15 || 5;
  min = Math.floor((min - pad) / 5) * 5;
  max = Math.ceil((max + pad) / 5) * 5;
  const span = max - min || 1;

  const x = (i) => PL + (i / (points.length - 1)) * (W - PL - PR);
  const y = (v) => PT + (1 - (v - min) / span) * (H - PT - PB);

  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${(H - PB).toFixed(1)} L${x(0).toFixed(1)},${(H - PB).toFixed(1)} Z`;

  const ticks = [min, min + span / 2, max];
  const showDots = points.length <= 26;

  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Estimated one rep max over time">
    ${ticks.map((t) => `
      <line class="chart__grid" x1="${PL}" y1="${y(t).toFixed(1)}" x2="${W - PR}" y2="${y(t).toFixed(1)}"/>
      <text class="chart__lbl" x="0" y="${(y(t) + 3.5).toFixed(1)}">${Math.round(t)}</text>`).join('')}
    <path class="chart__area" d="${area}"/>
    <path class="chart__line" d="${line}"/>
    ${showDots ? points.map((p, i) => `<circle class="chart__dot" cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="2.6"/>`).join('') : ''}
    <text class="chart__lbl" x="${PL}" y="${H - 5}">${esc(fmtDate(points[0].date))}</text>
    <text class="chart__lbl" x="${W - PR}" y="${H - 5}" text-anchor="end">${esc(fmtDate(points[points.length - 1].date))}</text>
  </svg>`;
}

function openDetail(ctx, lift) {
  const st = ctx.state;
  const units = st.profile.units;
  const points = strengthTrend(st, lift);
  const label = LIFTS.find((l) => l.key === lift)?.label || lift;

  sheet({
    title: `${label} — every set`,
    body: `<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>Date</th><th>Where</th><th class="r">e1RM</th></tr></thead>
      <tbody>${[...points].reverse().map((p) => `<tr>
        <td>${esc(fmtDate(p.date))}</td>
        <td class="small muted">C${esc(p.cycle)} W${esc(p.week)} D${esc(p.day)}</td>
        <td class="r mono">${fmtLoadBare(p.value)}${p.estimatedFromHighReps ? ' <span class="dim">?</span>' : ''}</td>
      </tr>`).join('')}</tbody>
    </table></div>
    <p class="cite" style="margin-top:12px">A "?" marks an estimate taken from a set above six reps — treat it loosely.</p>`,
  });
}

/* ---- total and DOTS --------------------------------------------------- */

const SEX_WORD = { male: "men's", female: "women's" };

/** The three latest estimates summed, or null until every lift has one. */
function totalOf(m) {
  return LIFTS.every(({ key }) => m[key] > 0) ? LIFTS.reduce((n, { key }) => n + m[key], 0) : null;
}

function dotsCard(st, latest) {
  const units = st.profile.units;
  const total = totalOf(latest);
  if (!total) return '';
  const bw = dotsBodyweight(st);
  const sex = st.profile.sex === 'male' || st.profile.sex === 'female' ? st.profile.sex : null;
  const score = bw && sex ? dotsIn(units, total, bw, sex) : null;
  const t = bodyTrend(st);
  const bwNote = !t ? 'from your profile'
    : t.avg7 != null && t.entries >= 2 ? '7-day average' : `weighed ${fmtDate(t.latest.date)}`;

  return `<div class="card">
    <div class="row-between" style="margin-bottom:4px">
      <b>Total and DOTS</b>
      ${score ? `<span class="pill pill--accent mono">DOTS ${score.toFixed(1)}</span>` : ''}
    </div>
    <div class="tiny dim" style="margin-bottom:12px">Your three latest estimates, scored against your bodyweight</div>
    <div class="statgrid" style="grid-template-columns:repeat(3, minmax(0, 1fr));gap:8px">
      <div class="stat"><div class="stat__k">Total</div><div class="stat__v">${fmtMax(total)}</div><div class="stat__s">${esc(units)}, estimated</div></div>
      <div class="stat"><div class="stat__k">Bodyweight</div><div class="stat__v">${bw ? f1(bw) : '—'}</div><div class="stat__s">${bw ? esc(bwNote) : 'not logged yet'}</div></div>
      <div class="stat"><div class="stat__k">DOTS</div><div class="stat__v">${score ? score.toFixed(1) : '—'}</div><div class="stat__s">${sex ? `${SEX_WORD[sex]} formula` : 'pick a formula'}</div></div>
    </div>
    ${!sex ? `<div class="small muted" style="margin-top:12px">DOTS has a men's and a women's formula. Which one is yours?</div>
    <div class="row" style="gap:8px;margin-top:8px">
      <button class="btn btn--ghost grow" data-sex="male">Men's</button>
      <button class="btn btn--ghost grow" data-sex="female">Women's</button>
    </div>` : ''}
    ${!bw ? `<button class="btn btn--ghost btn--block" style="margin-top:12px" data-tab="body">Log your weight</button>` : ''}
    <p class="cite" style="margin-top:10px">DOTS puts totals lifted at different bodyweights on one scale: the same total scores higher at a lighter bodyweight, so it rises when the total grows faster than you do.${sex ? ` <button class="linkish" data-sex="${sex === 'male' ? 'female' : 'male'}">Use the ${SEX_WORD[sex === 'male' ? 'female' : 'male']} formula</button>` : ''}</p>
  </div>`;
}

/* ---- if you hit every weight ------------------------------------------ */

const BLOCK_WORD = { accumulation: 'Accumulation', intensification: 'Intensification' };

function projectionCard(st, proj) {
  if (!proj || !proj.blocks.length) return '';
  const units = st.profile.units;
  const easier = projMode === 'easier' && proj.easier.length === proj.blocks.length;
  const blocks = easier ? proj.easier : proj.blocks;
  const now = proj.now;
  const bw = dotsBodyweight(st);
  const sex = st.profile.sex === 'male' || st.profile.sex === 'female' ? st.profile.sex : null;

  const SHORT = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' };
  const mx = (v) => (v == null ? '—' : fmtMax(v));
  const delta = (v, base) => (v != null && base > 0
    ? `<span class="tiny ${v - base >= 0.05 ? 'proj__up' : 'dim'}">${signed(v - base)}</span>` : '');
  const nowTotal = totalOf(now);
  const dotsOf = (t) => (t && bw && sex ? dotsIn(units, t, bw, sex) : null);
  const nowDots = dotsOf(nowTotal);
  const shortDate = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

  const nowLine = `<div class="small muted proj__now">Now: ${LIFTS.map(({ key }) => `${SHORT[key].toLowerCase()} <b class="mono">${mx(now[key])}</b>`).join(' · ')}${nowTotal ? ` · total <b class="mono">${mx(nowTotal)}</b>` : ''}${nowDots ? ` · DOTS <b class="mono">${nowDots.toFixed(1)}</b>` : ''}</div>`;

  const blockHTML = (b) => {
    const t = totalOf(b.e1rm);
    const d = dotsOf(t);
    return `<div class="proj__block">
      <div class="row-between" style="margin-bottom:8px">
        <b>End of ${esc((BLOCK_WORD[b.block] || b.name).toLowerCase())}</b>
        <span class="tiny dim">≈ ${esc(shortDate(b.endDate))}</span>
      </div>
      <div class="proj__grid">
        ${LIFTS.map(({ key }) => `<div class="proj__cell">
          <div class="stat__k">${SHORT[key]}</div>
          <div class="proj__v mono">${mx(b.e1rm[key])}</div>
          ${delta(b.e1rm[key], now[key])}
        </div>`).join('')}
      </div>
      ${t ? `<div class="small proj__sum">Total <b class="mono">${mx(t)}</b> ${delta(t, nowTotal)}${d != null ? ` · DOTS <b class="mono">${d.toFixed(1)}</b> ${delta(d, nowDots)}` : ''}</div>` : ''}
    </div>`;
  };

  const first = blocks[0];
  const intro = proj.switchFirst
    ? `This block's loading weeks are done, so this starts with the ${esc(BLOCK_WORD[first.block]?.toLowerCase() || 'next')} block, which comes next.`
    : '';
  const heavyLine = (b) => {
    const parts = LIFTS.map(({ key, label }) => {
      const h = b.heavy?.[key];
      return h ? `${label.toLowerCase()} ${h.sets}×${h.reps} at ${fmtLoadBare(h.load)} ${units}` : null;
    }).filter(Boolean);
    const rpe = LIFTS.map(({ key }) => b.heavy?.[key]?.rpe).find((x) => x != null);
    return parts.length ? `<li><b>${esc(BLOCK_WORD[b.block] || b.name)}</b> ends with ${esc(parts.join(', '))}${rpe != null ? `, logged at RPE ${esc(fmtRPE(rpe))}` : ''}.</li>` : '';
  };

  return `<div class="card" data-projcard>
    <div class="row-between" style="margin-bottom:4px">
      <b>If you hit every weight</b>
      <span class="pill">${esc(units)}</span>
    </div>
    <div class="tiny dim" style="margin-bottom:12px">Estimated 1RM at the end of each block, if every set lands as written</div>
    <div class="seg" style="margin-bottom:12px">
      <button class="seg__btn" data-projmode="target" aria-pressed="${!easier}">At the card's RPE</button>
      <button class="seg__btn" data-projmode="easier" aria-pressed="${easier}">A point easier</button>
    </div>
    ${nowLine}
    <div class="stack-sm" style="margin-top:10px">${blocks.map(blockHTML).join('')}</div>
    <p class="small muted" style="margin-top:10px">${easier
      ? 'The same weights, with every set logged a point easier than the card asks — what it looks like when you are getting stronger faster than the plan assumes.'
      : 'Every set at the weight, reps and RPE on the card. Landing the card exactly confirms the max your weights are built from, so this moves by what the plan adds from week to week. Sets that feel easier than the card are where the bigger jumps come from.'}${intro ? ` ${intro}` : ''}</p>
    ${fold('proj:how', 'proj__how', '<span class="small">Where these numbers come from</span>', `
      <ul class="small muted proj__list">${blocks.map(heavyLine).join('')}</ul>
      <p class="cite">The app's own engine runs your program forward: the weights it would put on your cards, every set done as written, the deload checklist answered with nothing wrong, and the blocks in the book's order. Each estimate is read the way the charts above read one, from the block's last week of strength-day work; technique and primer days do not count. "Now" is the latest estimate from the charts, and DOTS is worked out at this week's bodyweight throughout. Dates assume six sessions a week, one rest day and nothing missed.</p>`)}
  </div>`;
}

/* ---- body -------------------------------------------------------------- */

function bodyTab(st) {
  const units = st.profile.units;
  const today = todayISO();
  const all = weighIns(st);
  const t = bodyTrend(st, { today });
  const goal = cleanGoal(st.settings.weightGoal);
  const mine = all.find((b) => b.date === today);
  const last = [...all].reverse().find((b) => b.date < today);

  const form = `<form class="card weighform" data-weighform>
    <label class="field__label" for="bwin">${mine ? "Today's weight" : 'Morning weight'}</label>
    <div class="row" style="gap:8px;margin-top:8px;align-items:center">
      <input class="input input--num grow" id="bwin" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done"
        value="${mine ? esc(f1(mine.value)) : ''}" placeholder="${last ? esc(f1(last.value)) : '—'}" data-focus-key="bwin">
      <span class="small muted">${esc(units)}</span>
      <button class="btn btn--primary" type="submit">${mine ? 'Update' : 'Save'}</button>
    </div>
    <button class="linkish small" type="button" data-weighother style="margin-top:10px">Log a different day</button>
  </form>`;

  if (!all.length) {
    return `<div class="stack-lg">
      ${form}
      <div class="empty">${icon('trend')}<p>Weigh yourself in the morning, after the bathroom and before you eat or drink, and log it here. A week of mornings and the trend starts to mean something.</p></div>
      ${waistCard(st)}
      ${photosSlot(st)}
    </div>`;
  }

  const verdict = goal ? goalVerdict(t.pctPerWeek, goal) : null;
  const wk = t?.avg7 != null && t?.prevAvg7 != null ? t.avg7 - t.prevAvg7 : null;
  const stats = `<div class="statgrid">
      <div class="stat"><div class="stat__k">Latest</div><div class="stat__v">${f1(t.latest.value)}</div><div class="stat__s">${esc(t.latest.date === today ? 'today' : fmtDate(t.latest.date))}</div></div>
      <div class="stat"><div class="stat__k">7-day average</div><div class="stat__v">${t.avg7 != null ? f1(t.avg7) : '—'}</div><div class="stat__s">${wk != null ? `${esc(signed(wk))} on the week before` : 'needs a weigh-in this week'}</div></div>
      <div class="stat"><div class="stat__k">4-week trend</div><div class="stat__v${verdict === 'in' ? ' stat__v--good' : verdict ? ' stat__v--warn' : ''}">${t.perWeek != null ? esc(signed(t.perWeek, 2)) : '—'}</div><div class="stat__s">${t.perWeek != null ? `${esc(units)} a week · ${esc(signed(t.pctPerWeek, 2))}%${verdict ? ` · ${verdict === 'in' ? 'on target' : 'off target'}` : ''}` : 'needs more mornings'}</div></div>
    </div>`;

  const rows = [...all].reverse();
  const shown = showAllWeights ? rows : rows.slice(0, 21);
  const list = `<div class="card">
      <div class="eyebrow" style="margin-bottom:6px">Every weigh-in</div>
      ${shown.map((b) => {
        const i = all.findIndex((x) => x.date === b.date);
        const prev = i > 0 ? all[i - 1] : null;
        const d = prev ? b.value - prev.value : null;
        return `<button class="hist" data-weigh="${esc(b.date)}">
          <div class="hist__date">${esc(fmtDate(b.date))}</div>
          <div class="hist__body"><div class="hist__t mono">${f1(b.value)} ${esc(units)}</div></div>
          <span class="small mono ${d == null ? 'dim' : ''}" style="color:var(--text-2)">${d == null ? '' : esc(signed(d))}</span>
          ${icon('chevron', 'dim')}
        </button>`;
      }).join('')}
      ${rows.length > shown.length ? `<button class="btn btn--ghost btn--block" style="margin-top:10px" data-weighall>Show all ${rows.length}</button>` : ''}
    </div>`;

  const chart = weightChart(all, today, goal);
  return `<div class="stack-lg">
    ${form}
    <div class="card">
      <div class="row-between" style="margin-bottom:10px">
        <b>Bodyweight</b>
        <div class="seg" style="padding:3px">
          ${[['4w', '4 wk'], ['3m', '3 mo'], ['all', 'All']].map(([k, l]) => `<button class="seg__btn" style="min-height:30px;padding:0 10px;white-space:nowrap" data-bodyrange="${k}" aria-pressed="${bodyRange === k}">${l}</button>`).join('')}
        </div>
      </div>
      ${chart.svg}
      <div class="chart-legend" style="margin-top:8px"><span><i class="legend-dot"></i>Morning weight</span><span><i class="legend-line"></i>7-day average</span>${chart.band ? '<span><i class="legend-band legend-band--goal"></i>Target pace</span>' : ''}</div>
      <div style="margin-top:14px">${stats}</div>
      ${goalLine(st, t, goal)}
      <p class="cite" style="margin-top:10px">One morning can be a kilo off on water and food alone, so watch the average rather than the day. For building muscle, the 4-week trend in % of bodyweight a week is the number people usually steer by.${chart.band ? ' The shaded wedge is your target pace, started from your 7-day average four weeks before the goal was set, or where the chart starts if that is later: a 7-day line inside it is on pace.' : ''}</p>
    </div>
    ${waistCard(st)}
    ${photosSlot(st)}
    ${list}
  </div>`;
}

/** A rate in % a week with its sign: "+0.25", "−1", "0". */
function fmtPct(v) {
  const s = Math.abs(v).toFixed(2).replace(/\.?0+$/, '');
  return v > 0 ? `+${s}` : v < 0 ? `−${s}` : '0';
}

/** A goal as words: "gain 0.25–0.5% a week", "lose 0.5–1% a week", "hold within ±0.15% a week". */
function goalRangeWords(goal) {
  const a = (v) => Math.abs(v).toFixed(2).replace(/\.?0+$/, '');
  if (goal.lo >= 0) return `gain ${a(goal.lo)}–${a(goal.hi)}% a week`;
  if (goal.hi <= 0) return `lose ${a(goal.hi)}–${a(goal.lo)}% a week`;
  return `hold within ${fmtPct(goal.lo)} to ${fmtPct(goal.hi)}% a week`;
}

/** The goal under the stats, and where the trend sits against it; or the way to set one. */
function goalLine(st, t, goal) {
  if (!goal) {
    return `<button class="linkish small" type="button" data-goal style="margin-top:12px">Set a goal for the trend: gain, maintain or cut</button>`;
  }
  const units = st.profile.units;
  const base = t?.avg7 ?? t?.latest?.value ?? null;
  const kg = (pct) => fmtPct(Math.round(base * pct) / 100);
  // The gentler end first, as the goal's own words put it.
  const [p1, p2] = goal.hi <= 0 ? [goal.hi, goal.lo] : [goal.lo, goal.hi];
  const words = t?.pctPerWeek != null ? goalWords(t.pctPerWeek, goal) : null;
  return `<div class="row-between" style="margin-top:12px;align-items:flex-start">
    <div class="small grow">
      <b>Goal:</b> ${esc(goalRangeWords(goal))}${base ? ` <span class="muted">(${esc(kg(p1))} to ${esc(kg(p2))} ${esc(units)} a week)</span>` : ''}
      <div class="muted" style="margin-top:3px">${words
        ? `Your 4-week trend is ${esc(fmtPct(t.pctPerWeek))}% a week: ${esc(words)}.`
        : 'A few more mornings and the trend can be read against it.'}</div>
    </div>
    <button class="btn btn--ghost" style="flex:0 0 auto;min-height:36px;padding:0 12px" data-goal>Change</button>
  </div>`;
}

/** Mean of the weigh-ins in the seven days ending on `iso`. */
function avg7At(all, iso) {
  const from = addDaysISO(iso, -6);
  const xs = all.filter((b) => b.date >= from && b.date <= iso).map((b) => b.value);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

const dayNumISO = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);

/**
 * The target pace as a wedge: from the 7-day average where it starts, out to
 * today at the goal's two rates. It starts four weeks before the goal was set,
 * because the four-week trend is what the goal is read against, or where the
 * chart starts if that is later. Under a week long it would be a sliver, and the
 * line under the chart says the same thing better, so it is left out.
 */
function goalBand(all, goal, { from, today }) {
  let anchor = goal.since ? addDaysISO(goal.since, -27) : from;
  if (anchor < from) anchor = from;
  let v0 = avg7At(all, anchor);
  if (v0 == null) {
    const next = all.find((b) => b.date >= anchor && b.date <= today);
    if (!next) return null;
    anchor = next.date;
    v0 = avg7At(all, anchor);
  }
  const weeks = (dayNumISO(today) - dayNumISO(anchor)) / 7;
  if (!(v0 > 0) || weeks < 1) return null;
  return { from: anchor, v0, lo: v0 * (1 + (goal.lo / 100) * weeks), hi: v0 * (1 + (goal.hi / 100) * weeks) };
}

function weightChart(all, today, goal = null) {
  const W = 320, H = 150, PL = 34, PR = 6, PT = 8, PB = 20;
  const start = bodyRange === '4w' ? addDaysISO(today, -27) : bodyRange === '3m' ? addDaysISO(today, -90) : all[0].date;
  const pts = all.filter((b) => b.date >= start && b.date <= today);
  if (pts.length < 2) {
    return { svg: `<div class="card card--flat card--pad-sm center small muted">${pts.length ? 'One weigh-in in this range — a line needs two.' : 'No weigh-ins in this range.'}</div>`, band: null };
  }
  const from = bodyRange === 'all' ? pts[0].date : start;
  const x0 = dayNumISO(from);
  const x1 = Math.max(dayNumISO(today), x0 + 1);
  const avg = pts.map((b) => ({ date: b.date, value: avg7At(all, b.date) }));
  const vals = [...pts.map((b) => b.value), ...avg.map((a) => a.value)];
  let min = Math.min(...vals), max = Math.max(...vals);
  const band = goal ? goalBand(all, goal, { from, today }) : null;
  if (band) {
    // The wedge widens the axis to show where it ends, but never by more than
    // the data's own spread either way: a long cut drawn in full would leave
    // the weights themselves as a flat line along the top. It is clipped there.
    const spread = Math.max(1, max - min);
    for (const v of [band.lo, band.hi]) {
      const c = Math.min(max + spread, Math.max(min - spread, v));
      min = Math.min(min, c);
      max = Math.max(max, c);
    }
  }
  const pad = (max - min) * 0.15 || 1;
  min = Math.floor(min - pad);
  max = Math.ceil(max + pad);
  const span = max - min || 1;
  const x = (iso) => PL + ((dayNumISO(iso) - x0) / (x1 - x0)) * (W - PL - PR);
  const y = (v) => PT + (1 - (v - min) / span) * (H - PT - PB);
  const line = avg.map((a, i) => `${i ? 'L' : 'M'}${x(a.date).toFixed(1)},${y(a.value).toFixed(1)}`).join(' ');
  const ticks = [min, min + span / 2, max];
  const wedge = band ? `<clipPath id="bwclip"><rect x="${PL}" y="${PT}" width="${W - PL - PR}" height="${H - PT - PB}"/></clipPath>
    <polygon class="chart__band" clip-path="url(#bwclip)" points="${x(band.from).toFixed(1)},${y(band.v0).toFixed(1)} ${x(today).toFixed(1)},${y(band.hi).toFixed(1)} ${x(today).toFixed(1)},${y(band.lo).toFixed(1)}"/>` : '';
  return {
    band,
    svg: `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Bodyweight over time${band ? ', with the target pace' : ''}">
    ${ticks.map((v) => `
      <line class="chart__grid" x1="${PL}" y1="${y(v).toFixed(1)}" x2="${W - PR}" y2="${y(v).toFixed(1)}"/>
      <text class="chart__lbl" x="0" y="${(y(v) + 3.5).toFixed(1)}">${round1(v)}</text>`).join('')}
    ${wedge}
    ${pts.map((b) => `<circle class="chart__dot chart__dot--soft" cx="${x(b.date).toFixed(1)}" cy="${y(b.value).toFixed(1)}" r="2.4"/>`).join('')}
    <path class="chart__line" d="${line}"/>
    <text class="chart__lbl" x="${PL}" y="${H - 5}">${esc(fmtDate(from))}</text>
    <text class="chart__lbl" x="${W - PR}" y="${H - 5}" text-anchor="end">${esc(fmtDate(today))}</text>
  </svg>`,
  };
}

/** Set, change or clear the goal for the trend. */
function openGoal(ctx) {
  const st = ctx.state;
  const units = st.profile.units;
  const today = todayISO();
  const cur = cleanGoal(st.settings.weightGoal);
  const t = bodyTrend(st, { today });
  const base = t ? (t.avg7 ?? t.latest.value) : (Number(st.profile.bodyweight) > 0 ? Number(st.profile.bodyweight) : null);
  let phase = cur?.phase || (templateOf(st.program).goal === 'cut' ? 'cut' : 'gain');
  const mag = (v) => String(Math.abs(v).toFixed(2)).replace(/\.?0+$/, '');
  // Boxes take sizes, not signs: the phone's decimal pad has no minus key, and
  // "lose 0.5 to 1" says what "-1 to -0.5" makes you work out.
  const boxesFor = (p) => {
    const g = cur && cur.phase === p ? cur : WEIGHT_GOALS[p];
    if (p === 'maintain') return [mag(g.hi), ''];
    return p === 'cut' ? [mag(g.hi), mag(g.lo)] : [mag(g.lo), mag(g.hi)];
  };
  sheet({
    title: 'Bodyweight goal',
    body: `<div class="stack">
      <div class="seg">
        ${['gain', 'maintain', 'cut'].map((p) => `<button class="seg__btn" data-gphase="${p}" aria-pressed="${p === phase}">${esc(WEIGHT_GOALS[p].label)}</button>`).join('')}
      </div>
      <div class="row" style="gap:8px;align-items:center" data-gboxes></div>
      <p class="small muted" data-ghint></p>
      <p class="cite" data-gcite></p>
      <button class="btn btn--primary btn--block" data-gsave>Save goal</button>
      ${cur ? '<button class="btn btn--ghost btn--block" data-gclear>Remove the goal</button>' : ''}
    </div>`,
    onMount(root, close) {
      const boxes = $('[data-gboxes]', root);
      const read = () => [...boxes.querySelectorAll('input')].map((i) => parseRate(i.value));
      /** The goal the boxes say, as signed rates, or null with a reason. */
      const goalOf = () => {
        const [a, b] = read();
        if (phase === 'maintain') {
          if (!(a > 0)) return { error: 'Type how far either way still counts as holding, like 0.15.' };
          return { phase, lo: -a, hi: a };
        }
        if (!(a > 0) || !(b > 0)) return { error: `Type two rates between 0 and ${GOAL_RATE_LIMIT}, like ${phase === 'cut' ? '0.5 and 1' : '0.25 and 0.5'}.` };
        const lo = Math.min(a, b), hi = Math.max(a, b);
        return phase === 'cut' ? { phase, lo: -hi, hi: -lo } : { phase, lo, hi };
      };
      const hint = () => {
        const g = goalOf();
        const el = $('[data-ghint]', root);
        if (g.error || !base) { el.textContent = g.error || ''; return; }
        const kgw = (p) => Math.round(base * p) / 100;
        // In the order the boxes read: the gentler end first, gaining or losing.
        const [p1, p2] = phase === 'cut' ? [g.hi, g.lo] : [g.lo, g.hi];
        const month = (p) => fmtPct(Math.round(kgw(p) * 4.35 * 10) / 10);
        el.textContent = phase === 'maintain'
          ? `At ${f1(base)} ${units}: within ${fmtPct(kgw(g.hi)).replace('+', '±')} ${units} a week.`
          : `At ${f1(base)} ${units}: ${fmtPct(kgw(p1))} to ${fmtPct(kgw(p2))} ${units} a week, about ${month(p1)} to ${month(p2)} ${units} a month.`;
      };
      const draw = () => {
        const [a, b] = boxesFor(phase);
        const box = (id, v, label) => `<div class="field grow" style="gap:4px"><label class="field__label" for="${id}">${label}</label>
          <input class="input input--num" id="${id}" type="text" inputmode="decimal" autocomplete="off" value="${esc(v)}"></div>`;
        boxes.innerHTML = phase === 'maintain'
          ? `${box('gm', a, 'Within ± (% a week)')}`
          : `${box('ga', a, `${phase === 'cut' ? 'Lose' : 'Gain'} from (% a week)`)}${box('gb', b, 'to (% a week)')}`;
        $('[data-gcite]', root).textContent = WEIGHT_GOALS[phase].cite;
        boxes.querySelectorAll('input').forEach((i) => i.oninput = hint);
        $$('[data-gphase]', root).forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.gphase === phase)));
        hint();
      };
      $$('[data-gphase]', root).forEach((b) => b.onclick = () => { phase = b.dataset.gphase; draw(); });
      $('[data-gsave]', root).onclick = () => {
        const g = goalOf();
        if (g.error) { toast(g.error, 'bad'); return; }
        // Moving the rates keeps the date the goal was set; a new kind of goal starts today.
        const since = cur && cur.phase === g.phase && cur.since ? cur.since : today;
        ctx.store.update((s) => { s.settings.weightGoal = cleanGoal({ ...g, since }); });
        toast(`Goal set: ${goalRangeWords(cleanGoal({ ...g, since }))}.`, 'good');
        close();
        ctx.refresh();
      };
      const clear = $('[data-gclear]', root);
      if (clear) clear.onclick = () => {
        ctx.store.update((s) => { s.settings.weightGoal = null; });
        toast('Goal removed.');
        close();
        ctx.refresh();
      };
      draw();
    },
  });
}

/* ---- waist --------------------------------------------------------------- */

let showAllWaist = false;

/** "4 weeks", "10 days". */
const spanWords = (days) => (days >= 14 ? `${Math.round(days / 7)} weeks` : `${days} days`);

function waistCard(st) {
  const units = st.profile.units;
  const wu = waistUnit(units);
  const all = waistIns(st);
  const head = `<div class="row-between" style="margin-bottom:${all.length ? 10 : 6}px">
      <b>Waist</b>
      <button class="btn btn--ghost" style="min-height:36px;padding:0 12px" data-waist>${icon('plus')} Log waist</button>
    </div>`;
  const how = 'Once a week, with the tape level around your navel, standing relaxed after a normal breath out, on a weigh-in morning.';
  if (!all.length) {
    return `<div class="card">${head}
      <p class="small muted">${how} Next to the weight it shows what a gain is made of: a weight that climbs while the waist holds is mostly not fat.</p>
    </div>`;
  }
  const w = waistTrend(st);
  const rows = [...all].reverse();
  const shown = showAllWaist ? rows : rows.slice(0, 5);
  return `<div class="card">${head}
    <div class="statgrid">
      <div class="stat"><div class="stat__k">Latest</div><div class="stat__v">${f1(w.latest.value)}<small style="font-size:.75rem"> ${esc(wu)}</small></div><div class="stat__s">${esc(fmtDate(w.latest.date))}</div></div>
      <div class="stat"><div class="stat__k">Change</div><div class="stat__v">${w.change != null ? esc(signed(w.change)) : '—'}</div><div class="stat__s">${w.change != null ? `${esc(wu)} over ${esc(spanWords(w.days))}` : 'needs a week more'}</div></div>
      <div class="stat"><div class="stat__k">Weight then</div><div class="stat__v">${w.weightChange != null ? esc(signed(w.weightChange)) : '—'}</div><div class="stat__s">${w.weightChange != null ? `${esc(units)} over the same days` : w.change != null ? 'needs weigh-ins both weeks' : 'same days as the change'}</div></div>
    </div>
    ${all.length >= 3 ? `<div class="waistspark" style="margin-top:12px">${sparkline(all.map((x) => x.value), { w: 320, h: 40 })}</div>` : ''}
    <div style="margin-top:8px">
      ${shown.map((x) => `<button class="hist" data-waistedit="${esc(x.date)}">
        <div class="hist__date">${esc(fmtDate(x.date))}</div>
        <div class="hist__body"><div class="hist__t mono">${f1(x.value)} ${esc(wu)}</div></div>
        ${icon('chevron', 'dim')}
      </button>`).join('')}
      ${rows.length > shown.length ? `<button class="btn btn--ghost btn--block" style="margin-top:10px" data-waistall>Show all ${rows.length}</button>` : ''}
    </div>
    <p class="cite" style="margin-top:10px">${how} The weight beside the change is the 7-day average at each end. A weight that climbs while the waist holds is mostly not fat; both climbing together is the sign to slow the gain.</p>
  </div>`;
}

/** Add, change or remove one day's waist. */
function openWaist(ctx, date) {
  const st = ctx.state;
  const wu = waistUnit(st.profile.units);
  const today = todayISO();
  const cur = date ? waistIns(st).find((w) => w.date === date) : null;
  sheet({
    title: cur ? `Waist — ${fmtDate(date)}` : 'Log your waist',
    body: `<div class="stack">
      <div class="field"><label class="field__label" for="wsdate">Date</label>
        <input class="input" id="wsdate" type="date" max="${today}" value="${esc(date || today)}" data-wsdate></div>
      <div class="field"><label class="field__label" for="wsval">Waist (${esc(wu)})</label>
        <input class="input input--num" id="wsval" type="text" inputmode="decimal" autocomplete="off" value="${cur ? esc(f1(cur.value)) : ''}" data-wsval></div>
      <button class="btn btn--primary btn--block" data-wssave>Save</button>
      ${cur ? '<button class="btn btn--ghost btn--block" data-wsdel>Delete this one</button>' : ''}
    </div>`,
    onMount(root, close) {
      $('[data-wssave]', root).onclick = () => {
        const d = $('[data-wsdate]', root).value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > today) { toast('Pick a date up to today.', 'bad'); return; }
        const v = parseWaist($('[data-wsval]', root).value, st.profile.units);
        if (v == null) { toast(`That does not look like a waist in ${wu}.`, 'bad'); return; }
        ctx.store.update((s) => {
          if (cur && date !== d) removeWaist(s, date);
          logWaist(s, d, v);
        });
        toast(`Waist ${f1(v)} ${wu} logged${d === today ? '' : ` for ${fmtDate(d)}`}.`, 'good');
        close();
        ctx.refresh();
      };
      const del = $('[data-wsdel]', root);
      if (del) del.onclick = () => {
        ctx.store.update((s) => { removeWaist(s, date); });
        toast(`Waist for ${fmtDate(date)} deleted.`);
        close();
        ctx.refresh();
      };
    },
  });
}

/* ---- progress photos ------------------------------------------------------ */

/**
 * The photos as last read from the phone's photo store (photos.js), with a
 * thumbnail URL for each; null until the first read. The store is read
 * asynchronously and the tab is drawn synchronously, so the tab draws from
 * this and asks for a redraw once the first read lands. Read again after
 * every change, and the old thumbnail URLs are let go then.
 */
let photoCache = null;
let photoReading = null;
let showAllPhotos = false;
/** Picture URLs handed to an open sheet (viewer, comparison, picked previews); let go when the next one opens. */
let fullUrls = [];

function releaseFull() {
  fullUrls.forEach((u) => URL.revokeObjectURL(u));
  fullUrls = [];
}
function fullUrl(photo) {
  const u = URL.createObjectURL(photo.blob);
  fullUrls.push(u);
  return u;
}

function readPhotos() {
  if (photoReading) return photoReading;
  photoReading = listPhotos().then((list) => {
    const old = photoCache;
    photoCache = { list, thumbs: new Map(list.map((p) => [p.id, URL.createObjectURL(p.thumb || p.blob)])), error: null };
    old?.thumbs.forEach((u) => URL.revokeObjectURL(u));
    return photoCache;
  }).catch((e) => {
    photoCache = { list: [], thumbs: new Map(), error: e?.message || 'The photo store could not be read.' };
    return photoCache;
  }).finally(() => { photoReading = null; });
  return photoReading;
}

/** The 7-day average weight at a day, or the nearest weigh-in within three days of it. */
function weightNear(st, iso) {
  const all = weighIns(st);
  const avg = avg7At(all, iso);
  // Rounded as `bodyTrend` rounds its average, so the same day reads the same here as on the card above.
  if (avg != null) return Math.round(avg * 100) / 100;
  let best = null;
  for (const b of all) {
    const d = Math.abs(dayNumISO(b.date) - dayNumISO(iso));
    if (d <= 3 && (!best || d < best.d)) best = { d, v: b.value };
  }
  return best ? best.v : null;
}

/** The waist taped nearest a day, within a week of it. */
function waistNear(st, iso) {
  let best = null;
  for (const w of waistIns(st)) {
    const d = Math.abs(dayNumISO(w.date) - dayNumISO(iso));
    if (d <= 7 && (!best || d < best.d)) best = { d, v: w.value };
  }
  return best ? best.v : null;
}

/** "100.4 kg · 92.7 cm" for a day, from what was logged around it. */
function dayStats(st, iso) {
  const w = weightNear(st, iso), t = waistNear(st, iso);
  return [w != null ? `${f1(w)} ${st.profile.units}` : null, t != null ? `${f1(t)} ${waistUnit(st.profile.units)}` : null]
    .filter(Boolean).join(' · ');
}

const PHOTO_PRIVATE = 'Kept on this phone only: never synced, never in a backup, never on the dashboard. To keep one anywhere else, open it and save a copy.';

/** Where the progress photos card goes: drawn from the cache, or a placeholder until the first read. */
function photosSlot(st) {
  return `<div data-photos>${photoCache ? photosCard(st, photoCache)
    : '<div class="card"><b>Progress photos</b><p class="small muted" style="margin-top:6px">Opening your photos…</p></div>'}</div>`;
}

function photosCard(st, cache) {
  const days = photoDays(cache.list);
  const head = `<div class="row-between" style="margin-bottom:${days.length ? 12 : 6}px">
      <b>Progress photos</b>
      <button class="btn btn--ghost" style="min-height:36px;padding:0 12px" data-photoadd ${cache.error ? 'disabled' : ''}>${icon('plus')} Add photos</button>
    </div>`;
  if (cache.error) return `<div class="card">${head}<p class="small muted">${esc(cache.error)}</p></div>`;
  if (!days.length) {
    return `<div class="card">${head}
      <p class="small muted">Front, side and back, about once a month, in the same spot, light and time of day. The scale and the tape say how much changed; photos show where.</p>
      <p class="cite" style="margin-top:8px">${PHOTO_PRIVATE}</p>
    </div>`;
  }
  const since = daysSincePhotos(cache.list, todayISO());
  const shown = showAllPhotos ? days : days.slice(0, 3);
  return `<div class="card">${head}
    ${since != null && since >= PHOTO_EVERY_DAYS ? `<div class="banner" style="margin-bottom:12px">${since} days since the last ones: a good day for a new set.</div>` : ''}
    ${shown.map((d) => `<div class="photoday">
      <div class="row-between small" style="margin-bottom:6px"><span>${esc(fmtDate(d.date))}</span><span class="muted mono">${esc(dayStats(st, d.date))}</span></div>
      <div class="photogrid">${POSES.map((p) => {
        const ph = d.poses[p.id];
        return ph
          ? `<button class="photothumb" data-photo="${esc(ph.id)}" aria-label="${esc(`${p.label}, ${fmtDate(d.date)}`)}"><img src="${esc(cache.thumbs.get(ph.id) || '')}" alt=""></button>`
          : `<div class="photothumb photothumb--empty"><span class="tiny dim">${esc(p.label)}</span></div>`;
      }).join('')}</div>
    </div>`).join('')}
    ${days.length > shown.length ? `<button class="btn btn--ghost btn--block" style="margin-top:12px" data-photoall>Show all ${days.length} days</button>` : ''}
    ${POSES.some((p) => comparePair(cache.list, p.id)) ? `<button class="btn btn--ghost btn--block" style="margin-top:10px" data-photocompare>Compare two days</button>` : ''}
    <p class="cite" style="margin-top:10px">${PHOTO_PRIVATE}</p>
  </div>`;
}

/** Pick up to three photos for a day, one per pose, and store them. */
function openPhotoAdd(ctx) {
  const today = todayISO();
  const picked = {};
  releaseFull();
  sheet({
    title: 'Add progress photos',
    body: `<div class="stack">
      <div class="field"><label class="field__label" for="phdate">Date</label>
        <input class="input" id="phdate" type="date" max="${today}" value="${today}" data-phdate></div>
      <div class="photogrid">
        ${POSES.map((p) => `<label class="photothumb photothumb--pick" data-phtile="${p.id}">
          <span class="photothumb__label" data-phlabel="${p.id}">${icon('plus')}<span>${esc(p.label)}</span></span>
          <input type="file" accept="image/*" data-phfile="${p.id}" aria-label="${esc(`${p.label} photo`)}">
        </label>`).join('')}
      </div>
      <p class="small muted">Any of the three, from the camera or your library. A photo already there for that day and pose is replaced.</p>
      <button class="btn btn--primary btn--block" data-phsave disabled>Save photos</button>
    </div>`,
    onMount(root, close) {
      const save = $('[data-phsave]', root);
      $$('[data-phfile]', root).forEach((input) => input.onchange = () => {
        const pose = input.dataset.phfile;
        const file = input.files?.[0];
        if (!file) return;
        if (picked[pose]) URL.revokeObjectURL(picked[pose].url);
        picked[pose] = { file, url: fullUrl({ blob: file }) };
        const label = $(`[data-phlabel="${pose}"]`, root);
        label.innerHTML = `<img src="${esc(picked[pose].url)}" alt="">`;
        label.classList.add('photothumb__label--img');
        save.disabled = false;
      });
      save.onclick = async () => {
        const date = $('[data-phdate]', root).value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today) { toast('Pick a date up to today.', 'bad'); return; }
        const poses = Object.keys(picked);
        if (!poses.length) return;
        save.disabled = true;
        save.textContent = 'Saving…';
        try {
          const records = [];
          for (const pose of poses) records.push({ ...(await preparePhoto(picked[pose].file)), date, pose });
          await savePhotos(records);
          releaseFull();
          close();
          toast(`${records.length} photo${records.length === 1 ? '' : 's'} saved on this phone.`, 'good');
          await readPhotos();
          ctx.refresh();
        } catch (e) {
          toast(e?.message || 'Those photos could not be saved.', 'bad', 5000);
          save.disabled = false;
          save.textContent = 'Save photos';
        }
      };
    },
  });
}

/** One photo, full size, with what was logged around it. */
function openPhoto(ctx, id) {
  const st = ctx.state;
  const ph = photoCache?.list.find((x) => x.id === id);
  if (!ph) return;
  releaseFull();
  const pose = POSES.find((p) => p.id === ph.pose)?.label || ph.pose;
  const stats = dayStats(st, ph.date);
  sheet({
    title: `${pose} · ${fmtDate(ph.date)}`,
    body: `<div class="stack">
      <img class="photofull" src="${esc(fullUrl(ph))}" alt="${esc(`${pose}, ${fmtDate(ph.date)}`)}">
      ${stats ? `<div class="small muted center mono">${esc(stats)}</div>` : ''}
      <div class="row" style="gap:8px">
        ${comparePair(photoCache.list, ph.pose) ? '<button class="btn btn--ghost grow" data-phcmp>Compare</button>' : ''}
        <button class="btn btn--ghost grow" data-phcopy>${icon('download')} Save a copy</button>
      </div>
      <button class="btn btn--bare btn--block" data-phdel style="color:var(--bad)">Delete this photo</button>
    </div>`,
    onMount(root) {
      const cmp = $('[data-phcmp]', root);
      if (cmp) cmp.onclick = () => openCompare(ctx, { pose: ph.pose, to: ph.date });
      $('[data-phcopy]', root).onclick = () => savePhotoCopy(ph);
      $('[data-phdel]', root).onclick = async () => {
        const yes = await confirmSheet({
          title: 'Delete this photo?',
          message: `The ${pose.toLowerCase()} photo from ${fmtDate(ph.date)}. It is only on this phone, so it cannot be brought back.`,
          confirmLabel: 'Delete', danger: true,
        });
        // Cancel goes back to the photo, which the question had replaced.
        if (!yes) { openPhoto(ctx, ph.id); return; }
        try {
          await deletePhoto(ph.id);
          releaseFull();
          toast('Photo deleted.');
          await readPhotos();
          ctx.refresh();
        } catch (e) {
          toast(e?.message || 'That photo could not be deleted.', 'bad');
        }
      };
    },
  });
}

/** A copy out of the app: the share sheet where there is one (Save Image on a phone), a download where not. */
async function savePhotoCopy(ph) {
  const name = `progress-${ph.date}-${ph.pose}.jpg`;
  const file = new File([ph.blob], name, { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e?.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/** Two days of one pose side by side, with what changed between them. */
function openCompare(ctx, { pose = null, from = null, to = null } = {}) {
  const st = ctx.state;
  const list = photoCache?.list || [];
  pose = pose && comparePair(list, pose) ? pose : POSES.find((p) => comparePair(list, p.id))?.id;
  if (!pose) return;
  const days = photoDays(list).filter((d) => d.poses[pose]);
  const pair = comparePair(list, pose);
  const has = (d) => days.some((x) => x.date === d);
  from = has(from) ? from : pair.from;
  to = has(to) ? to : pair.to;
  if (from === to) from = days.find((d) => d.date !== to)?.date || from;
  if (from > to) [from, to] = [to, from];
  releaseFull();

  const units = st.profile.units;
  const w0 = weightNear(st, from), w1 = weightNear(st, to);
  const t0 = waistNear(st, from), t1 = waistNear(st, to);
  const gap = dayNumISO(to) - dayNumISO(from);
  const diff = [
    `${gap} days apart`,
    w0 != null && w1 != null ? `${signed(w1 - w0)} ${units}` : null,
    t0 != null && t1 != null ? `${signed(t1 - t0)} ${waistUnit(units)} waist` : null,
  ].filter(Boolean).join(' · ');
  const side = (d, i) => `<div class="photocmp__side">
      <select class="select" data-cmpdate="${i}" aria-label="${i ? 'Later day' : 'Earlier day'}">
        ${days.map((x) => `<option value="${esc(x.date)}" ${x.date === d ? 'selected' : ''}>${esc(fmtDate(x.date))}</option>`).join('')}
      </select>
      <img class="photocmp__img" src="${esc(fullUrl(days.find((x) => x.date === d).poses[pose]))}" alt="${esc(fmtDate(d))}">
      <div class="tiny muted center mono">${esc(dayStats(st, d) || '—')}</div>
    </div>`;
  sheet({
    title: 'Compare',
    body: `<div class="stack">
      <div class="seg">${POSES.map((p) => `<button class="seg__btn" data-cmppose="${p.id}" aria-pressed="${p.id === pose}" ${comparePair(list, p.id) ? '' : 'disabled'}>${esc(p.label)}</button>`).join('')}</div>
      <div class="photocmp">${side(from, 0)}${side(to, 1)}</div>
      <div class="small center">${esc(diff)}</div>
    </div>`,
    onMount(root) {
      $$('[data-cmppose]', root).forEach((b) => b.onclick = () => openCompare(ctx, { pose: b.dataset.cmppose }));
      const pick = () => openCompare(ctx, { pose, from: $('[data-cmpdate="0"]', root).value, to: $('[data-cmpdate="1"]', root).value });
      $$('[data-cmpdate]', root).forEach((sel) => sel.onchange = pick);
    },
  });
}

/** Save a weight for a date; tell the weight channel if sync is on. */
function saveWeigh(ctx, date, raw, { replace = null } = {}) {
  const units = ctx.state.profile.units;
  const v = parseBodyweight(raw, units);
  if (v == null) {
    toast(`That does not look like a bodyweight in ${units}.`, 'bad');
    return false;
  }
  ctx.store.update((s) => {
    if (replace && replace !== date) removeWeighIn(s, replace);
    logWeighIn(s, date, v);
  });
  if (sync.isConfigured()) sync.requestWeighInPush();
  toast(`${f1(v)} ${units} logged${date === todayISO() ? '' : ` for ${fmtDate(date)}`}.`, 'good');
  return true;
}

/** Add, change or remove one day's weigh-in. */
function openWeighIn(ctx, date) {
  const st = ctx.state;
  const units = st.profile.units;
  const today = todayISO();
  const cur = date ? weighInOn(st, date) : null;
  sheet({
    title: cur ? `Weigh-in — ${fmtDate(date)}` : 'Log a weigh-in',
    body: `<div class="stack">
      <div class="field"><label class="field__label" for="wdate">Date</label>
        <input class="input" id="wdate" type="date" max="${today}" value="${esc(date || today)}" data-wdate></div>
      <div class="field"><label class="field__label" for="wval">Weight (${esc(units)})</label>
        <input class="input input--num" id="wval" type="text" inputmode="decimal" autocomplete="off" value="${cur ? esc(f1(cur.value)) : ''}" data-wval></div>
      <button class="btn btn--primary btn--block" data-wsave>Save</button>
      ${cur ? '<button class="btn btn--ghost btn--block" data-wdel>Delete this weigh-in</button>' : ''}
    </div>`,
    onMount(root, close) {
      $('[data-wsave]', root).onclick = () => {
        const d = $('[data-wdate]', root).value;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > today) { toast('Pick a date up to today.', 'bad'); return; }
        if (saveWeigh(ctx, d, $('[data-wval]', root).value, { replace: cur ? date : null })) { close(); ctx.refresh(); }
      };
      const del = $('[data-wdel]', root);
      if (del) del.onclick = () => {
        ctx.store.update((s) => { removeWeighIn(s, date); });
        toast(`Weigh-in for ${fmtDate(date)} deleted.`);
        close();
        ctx.refresh();
      };
    },
  });
}

/* ---- calendar ---------------------------------------------------------- */

/**
 * The sets on a session that beat the record for their exact scheme.
 *
 * The app's one definition of a record (`liftRecord`, `schemeOf`): the same sets
 * of the same reps, on the same day of the program for a main lift, at a heavier
 * weight than every set ever reached before. Only on days written to be pushed:
 * a technique day, a deload or a test is not chasing anything.
 */
function sessionPRs(st, ses) {
  if (['deload', 'test', 'practice', 'meetWeek', 'postMeet', 'painWeek'].includes(ses.phase)) return [];
  const out = [];
  for (const e of ses.entries || []) {
    if (!(e.sets || []).some((x) => x.done && !x.failed && x.load > 0)) continue;
    if (isSubmaximalSlot(st, e.slotKey)) continue;
    const rec = liftRecord(st, e.slotKey, { exerciseId: e.exerciseId });
    const mine = rec?.rows.find((r) => r.sessionId === ses.id);
    const sc = mine?.scheme;
    if (!sc) continue;
    const before = rec.rows.filter((r) => r.sessionId !== ses.id && r.date < ses.date
      && r.scheme && r.scheme.sets === sc.sets && r.scheme.reps === sc.reps);
    if (!before.length) continue;
    const prev = Math.max(...before.map((r) => r.scheme.load));
    if (sc.load > prev + 1e-9) out.push({ exerciseId: e.exerciseId, scheme: sc, prev });
  }
  return out;
}

/** The Monday of the week `iso` falls in. */
function mondayOf(iso) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return todayISO(d);
}

/** Weeks in a row with at least one session, counting back from this one (or last, if this one is still empty). */
function weekStreak(done, today) {
  const weeks = new Set(done.map((s) => mondayOf(s.date)));
  let w = mondayOf(today);
  if (!weeks.has(w)) w = addDaysISO(w, -7);
  let n = 0;
  while (weeks.has(w)) { n++; w = addDaysISO(w, -7); }
  return n;
}

function calendarCard(st) {
  const today = todayISO();
  const done = st.sessions.filter((s) => s.status === 'done' && typeof s.date === 'string');
  const month = calMonth || today.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const daysIn = new Date(y, m, 0).getDate();
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7;
  const inMonth = done.filter((s) => s.date.startsWith(month));
  const byDay = new Map();
  for (const s of inMonth) byDay.set(s.date, [...(byDay.get(s.date) || []), s]);
  const prDays = new Set(inMonth.filter((s) => sessionPRs(st, s).length).map((s) => s.date));
  const earliest = done.reduce((a, s) => (!a || s.date < a ? s.date : a), null);
  const canBack = earliest && earliest.slice(0, 7) < month;
  const canFwd = month < today.slice(0, 7);
  const title = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<span></span>');
  for (let d = 1; d <= daysIn; d++) {
    const iso = `${month}-${String(d).padStart(2, '0')}`;
    const ses = byDay.get(iso) || [];
    const kind = !ses.length ? '' : ses.some((s) => s.phase === 'test' || s.phase === 'meetWeek') ? 'is-test'
      : ses.every((s) => s.phase === 'deload' || s.phase === 'postMeet') ? 'is-deload' : 'is-train';
    const cls = ['cal__d', kind, prDays.has(iso) ? 'is-pr' : '', iso === today ? 'is-today' : ''].filter(Boolean).join(' ');
    cells.push(ses.length
      ? `<button class="${cls}" data-calday="${iso}" aria-label="${esc(fmtDate(iso))}: ${ses.length} session${ses.length === 1 ? '' : 's'}${prDays.has(iso) ? ', a record' : ''}">${d}</button>`
      : `<span class="${cls}">${d}</span>`);
  }
  const streak = weekStreak(done, today);

  return `<div class="card cal">
    <div class="cal__nav">
      <button class="iconbtn" data-calnav="-1" aria-label="Previous month" ${canBack ? '' : 'disabled'}>${icon('back')}</button>
      <b>${esc(title)}</b>
      <button class="iconbtn" data-calnav="1" aria-label="Next month" ${canFwd ? '' : 'disabled'}>${icon('chevron')}</button>
    </div>
    <div class="cal__grid">
      ${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((w) => `<span class="cal__wd">${w}</span>`).join('')}
      ${cells.join('')}
    </div>
    <div class="cal__legend">
      <span><i class="cal__key is-train"></i>Training</span>
      <span><i class="cal__key is-deload"></i>Deload or light</span>
      <span><i class="cal__key is-test"></i>Test or meet</span>
      <span><b class="cal__star">★</b>Record</span>
    </div>
    <div class="statgrid" style="margin-top:12px;grid-template-columns:repeat(3, minmax(0, 1fr));gap:8px">
      <div class="stat"><div class="stat__k">Sessions</div><div class="stat__v">${inMonth.length}</div><div class="stat__s">this month</div></div>
      <div class="stat"><div class="stat__k">Records</div><div class="stat__v">${prDays.size}</div><div class="stat__s">day${prDays.size === 1 ? '' : 's'}</div></div>
      <div class="stat"><div class="stat__k">Streak</div><div class="stat__v">${streak}</div><div class="stat__s">week${streak === 1 ? '' : 's'} running</div></div>
    </div>
  </div>`;
}

/** A day with more than one session asks which; one session opens straight away. */
function openDay(ctx, iso) {
  const list = ctx.state.sessions.filter((s) => s.status === 'done' && s.date === iso);
  if (list.length === 1) { openSession(ctx, list[0].id); return; }
  if (!list.length) return;
  sheet({
    title: fmtDate(iso),
    body: `<div class="stack-sm">${list.map((s) => `<button class="hist" data-pick="${esc(s.id)}">
      <div class="hist__body"><div class="hist__t">${s.phase === 'test' ? 'Test day' : s.phase === 'practice' ? 'Practice singles' : `Day ${esc(s.day)}${s.phase === 'deload' ? ' · Deload' : ''}`}</div></div>${icon('chevron', 'dim')}
    </button>`).join('')}</div>`,
    onMount(root) {
      $$('[data-pick]', root).forEach((b) => b.onclick = () => openSession(ctx, b.dataset.pick));
    },
  });
}

/* ---- history --------------------------------------------------------- */

function historyTab(st) {
  const done = [...st.sessions.filter((s) => s.status === 'done')].reverse();
  const units = st.profile.units;

  return `<div class="stack">
    ${calendarCard(st)}
    ${done.map((s) => {
      const sets = s.entries.flatMap((e) => e.sets.filter((x) => x.done));
      // Tonnage is stated in the unit at the end of the row, so a session logged
      // in the other one has to be converted before it is summed.
      const tonnage = sets.reduce((n, x) => n + convertLoad(x.load, s.units || units, units) * x.reps, 0);
      // The day as the program it was logged in named it, not as today's names
      // it: day 2 of the four-day was a technique day, whatever day 2 is now.
      const day = s.phase === 'postMeet' ? null : templateOf({ templateId: s.templateId || st.program?.templateId }).days.find((d) => d.n === s.day);
      return `<button class="hist" data-session="${esc(s.id)}">
        <div class="hist__date">${esc(fmtDate(s.date))}</div>
        <div class="hist__body">
          <div class="hist__t">${s.phase === 'test' ? 'Test day' : s.phase === 'practice' ? `Practice singles${s.practiceKind === 'primer' ? ' · Primer' : ''}` : `${esc(s.phase === 'deload' ? 'Deload' : s.phase === 'painWeek' ? 'High-rep week' : s.phase === 'meetWeek' ? 'Meet week' : s.phase === 'postMeet' ? 'Post-meet week' : `Cycle ${s.cycle} · Week ${s.week}`)} · Day ${esc(s.day)}${day ? ` · ${esc(day.label)}` : ''}`}</div>
          <div class="hist__s">${sets.length} sets · ${Math.round(tonnage).toLocaleString()} ${esc(units)}${s.corrections?.length ? ' · corrected' : ''}</div>
        </div>
        ${icon('chevron', 'dim')}
      </button>`;
    }).join('')}
  </div>`;
}

function openSession(ctx, id) {
  const st = ctx.state;
  const ses = st.sessions.find((s) => s.id === id);
  if (!ses) return;
  // This sheet is the record of one session, so it shows the numbers exactly as
  // they were written and labels them with the unit they were written in. Only
  // aggregates and charts, which have to share an axis, get converted.
  const units = ses.units || st.profile.units;
  const foreign = units !== st.profile.units;

  sheet({
    title: `${fmtDate(ses.date)} — ${ses.phase === 'test' ? 'Test day' : ses.phase === 'practice' ? 'Practice singles' : `Day ${ses.day}`}`,
    body: `<div class="stack">
      ${foreign ? `<div class="banner">Logged in ${esc(units)}, before you switched to ${esc(st.profile.units)}. Shown as recorded.</div>` : ''}
      ${ses.entries.map((e) => `
        <div>
          <div class="row-between" style="margin-bottom:6px">
            <b class="small">${esc(byId(e.exerciseId)?.short || e.slotKey)}</b>
            <span class="tiny dim">target ${esc(e.targetSets)}×${esc(e.targetReps ?? '—')}${e.targetRPE != null ? ` @ ${fmtRPE(e.targetRPE)}` : ''}</span>
          </div>
          <div class="tbl-wrap"><table class="tbl">
            <tbody>${e.sets.filter((s) => s.done).map((s, i) => `<tr>
              <td class="dim" style="width:24px">${i + 1}</td>
              <td class="mono">${fmtLoadBare(s.load)} ${esc(units)}</td>
              <td class="mono">${s.failed ? '<span style="color:var(--bad)">missed</span>' : `${esc(s.reps)} reps`}</td>
              <td class="r mono">${s.rpe != null ? `RPE ${fmtRPE(s.rpe)}` : '—'}</td>
            </tr>`).join('')}</tbody>
          </table></div>
          ${e.note ? `<p class="cite" style="margin-top:6px">${esc(e.note)}</p>` : ''}
        </div>`).join('')}
      ${ses.notes ? `<div class="card card--flat"><div class="eyebrow" style="margin-bottom:4px">Notes</div><div class="small">${esc(ses.notes)}</div></div>` : ''}
      ${ses.corrections?.length ? `<div class="insight insight--warn">
        <div class="insight__icon">${icon('warn')}</div>
        <div><div class="insight__t">${ses.corrections.length} ${ses.corrections.length === 1 ? 'entry has' : 'entries have'} been corrected</div>
        <div class="insight__b">${ses.corrections.slice(-6).map((c) =>
          `${esc(byId(ses.entries.find((e) => e.slotKey === c.slotKey)?.exerciseId)?.short || c.slotKey)} set ${esc(Number(c.setIndex) + 1)}: `
          + esc(correctionWords(c))).join('<br>')}</div></div>
      </div>` : ''}
      <button class="btn btn--ghost btn--block" data-correct="${esc(ses.id)}">Correct an entry, or mark a set missed</button>
    </div>`,
    onMount(root, close) {
      const btn = $('[data-correct]', root);
      if (btn) btn.onclick = () => { close(); openCorrect(ctx, ses.id); };
    },
  });
}

/* ---- correcting a logged entry ---------------------------------------- */

/**
 * One correction, as a line a person reads. A load, rep or RPE edit is
 * "from → to"; a set marked missed says what it had been logged as, because
 * that is the part of the record the correction replaced.
 */
function correctionWords(c) {
  if (c.field === 'missed') {
    if (!c.to) return 'no longer marked missed';
    const w = c.was;
    const was = w && w.reps > 0
      ? ` (logged as ${w.reps} ${w.reps === 1 ? 'rep' : 'reps'}${w.rpe != null ? ` @ RPE ${fmtRPE(w.rpe)}` : ''})`
      : '';
    return `marked missed${was}`;
  }
  return `${c.field === 'load' ? 'weight' : c.field} ${String(c.from ?? '—')} → ${String(c.to ?? '—')}`;
}

/**
 * Editing history is deliberately awkward.
 *
 * The log is evidence: it is what every load suggestion from here on is derived
 * from, and a lifter who can casually round yesterday's numbers up is keeping a
 * diary, not a training record. But typos are real — a rep count typed into the
 * weight field survives forever and quietly bends every chart — and refusing to
 * fix them is its own kind of dishonesty.
 *
 * So: reachable only from inside a session's own detail sheet, behind a
 * confirmation that says what it does not fix, and every change is recorded on
 * the session and shown afterwards. Nothing is edited invisibly.
 *
 * One kind of mistake is not a typo, and this sheet could not fix it: a lift
 * that did not go up, logged as one that did. The session screen has had a
 * "missed" button only since mid-September, so a 180 kg deadlift missed on a
 * test day before then sits in the log as a completed 180 × 1 @ RPE 10 — and
 * reps could only be edited to numbers above zero. That one set was holding up
 * a working max, an opener at the lifter's best-ever pull, and a goal line
 * calling 180 "already yours". So every set can be marked missed here. The
 * mutation is `markSetMissed` (program.js), which writes exactly the set the
 * session's own button writes and appends a correction in the same shape as
 * the edits below, so it shows on the session and syncs like them. Un-marking
 * asks for the reps that were actually done; a set is never turned back into a
 * made lift on a guess.
 */
async function openCorrect(ctx, id) {
  const st = ctx.state;
  const ses = st.sessions.find((s) => s.id === id);
  if (!ses) return;

  const yes = await confirmSheet({
    title: 'Correct a mistake?',
    message: 'This is for fixing a genuine slip — a rep count typed into the weight box, '
      + 'a load off by a decimal place, a missed lift logged as made. It is not for improving what happened.\n\n'
      + 'Two things it will not do: it will not undo progression the app has already '
      + 'worked out from these numbers, and it will not un-send anything already posted. '
      + 'Every change is recorded on the session.',
    confirmLabel: 'Let me correct it',
  });
  if (!yes) return;

  const units = ses.units || st.profile.units;
  const labelOf = (entry, i) => `${byId(entry.exerciseId)?.short || entry.slotKey} set ${i + 1}`;

  // What a set logged as missed had been before it was marked, if this sheet
  // marked it: un-marking offers those numbers back rather than a blank box.
  const wasFor = (slotKey, i) => [...(ses.corrections || [])].reverse()
    .find((c) => c.slotKey === slotKey && c.setIndex === i && c.field === 'missed' && c.to === true)?.was || null;

  sheet({
    title: `Correct — ${fmtDate(ses.date)}`,
    body: `<div class="stack">
      <div class="banner">Change only what was mis-typed, or mark a set the bar did not go up on. Leave everything else alone.</div>
      ${ses.entries.map((e) => {
        const done = e.sets.map((s, i) => ({ s, i })).filter((x) => x.s.done);
        if (!done.length) return '';
        return `<div>
          <div class="row-between" style="margin-bottom:6px">
            <b class="small">${esc(byId(e.exerciseId)?.short || e.slotKey)}</b>
            <span class="tiny dim">target ${esc(e.targetSets)}×${esc(e.targetReps ?? '—')}${e.targetRPE != null ? ` @ ${fmtRPE(e.targetRPE)}` : ''}</span>
          </div>
          <div class="stack-sm">
            <div class="row" style="gap:8px;align-items:center">
              <span style="width:18px;flex:0 0 auto"></span>
              <span class="tiny dim" style="flex:1 1 0">${esc(units)}</span>
              <span class="tiny dim" style="flex:1 1 0">reps</span>
              <span class="tiny dim" style="flex:1 1 0">RPE</span>
            </div>
            ${done.map(({ s, i }) => `<div class="row" style="gap:8px;align-items:center">
              <span class="dim mono tiny" style="width:18px;flex:0 0 auto">${i + 1}</span>
              <input class="input input--num" style="flex:1 1 0" inputmode="decimal" value="${esc(s.load ?? '')}"
                aria-label="Set ${i + 1} weight in ${esc(units)}"
                data-edit="load" data-slot="${esc(e.slotKey)}" data-i="${i}"
                data-focus-key="l${esc(e.slotKey)}${i}">
              <input class="input input--num" style="flex:1 1 0" inputmode="numeric" value="${s.failed ? '' : esc(s.reps ?? '')}"
                ${s.failed ? 'disabled placeholder="missed"' : ''}
                aria-label="Set ${i + 1} reps"
                data-edit="reps" data-slot="${esc(e.slotKey)}" data-i="${i}"
                data-focus-key="r${esc(e.slotKey)}${i}">
              <input class="input input--num" style="flex:1 1 0" inputmode="decimal" value="${s.failed ? '' : esc(s.rpe ?? '')}"
                ${s.failed ? 'disabled placeholder="—"' : ''}
                aria-label="Set ${i + 1} RPE"
                data-edit="rpe" data-slot="${esc(e.slotKey)}" data-i="${i}"
                data-focus-key="p${esc(e.slotKey)}${i}">
            </div>`).join('')}
            <div class="row wrap" style="gap:6px">
              <span class="tiny dim">Missed — the bar did not go up:</span>
              ${done.map(({ s, i }) => `<button type="button" class="pill pill--lg${s.failed ? ' pill--bad' : ''}"
                style="min-height:40px;padding:0 14px" aria-pressed="${!!s.failed}" aria-label="Set ${i + 1} missed"
                data-miss data-slot="${esc(e.slotKey)}" data-i="${i}">${i + 1}</button>`).join('')}
            </div>
          </div>
        </div>`;
      }).join('')}
      <div data-err></div>
      <button class="btn btn--primary btn--block" data-save>Save corrections</button>
    </div>`,
    onMount(root, close) {
      const errEl = $('[data-err]', root);

      // One record per set on the sheet: whether it was logged missed, whether
      // it is marked missed now, and its three boxes.
      const rows = new Map();
      const rowOf = (slot, i) => {
        const key = `${slot}:${i}`;
        if (!rows.has(key)) {
          const entry = ses.entries.find((e) => e.slotKey === slot);
          const set = entry?.sets[+i];
          rows.set(key, { slot, i: +i, entry, set, orig: !!set?.failed, missed: !!set?.failed, els: {} });
        }
        return rows.get(key);
      };
      for (const el of $$('[data-edit]', root)) rowOf(el.dataset.slot, el.dataset.i).els[el.dataset.edit] = el;

      // Reps and RPE mean nothing on a set marked missed — `markSetMissed`
      // writes 0 and none — so their boxes are shut while it is. Un-marking a
      // set that was logged missed opens them empty (or with what the set held
      // before this sheet marked it) for the lifter to say what they did.
      const paintRow = (row) => {
        const { reps, rpe } = row.els;
        if (!reps || !rpe) return;
        if (row.missed) {
          for (const el of [reps, rpe]) { el.disabled = true; el.value = ''; }
          reps.placeholder = 'missed'; rpe.placeholder = '—';
          return;
        }
        reps.disabled = false; rpe.disabled = false;
        if (row.orig) {
          const was = wasFor(row.slot, row.i);
          reps.value = was?.reps > 0 ? String(was.reps) : '';
          rpe.value = was?.rpe != null ? String(was.rpe) : '';
          reps.placeholder = 'reps'; rpe.placeholder = 'RPE';
          reps.focus();
        } else {
          reps.value = String(row.set?.reps ?? ''); rpe.value = String(row.set?.rpe ?? '');
          reps.placeholder = ''; rpe.placeholder = '';
        }
      };

      for (const b of $$('[data-miss]', root)) {
        b.onclick = () => {
          const row = rowOf(b.dataset.slot, b.dataset.i);
          row.missed = !row.missed;
          b.setAttribute('aria-pressed', String(row.missed));
          b.classList.toggle('pill--bad', row.missed);
          errEl.innerHTML = '';
          paintRow(row);
        };
      }

      $('[data-save]', root).onclick = () => {
        const changes = [];
        const misses = [];
        const problems = [];

        for (const el of $$('[data-edit]', root)) {
          const { edit, slot, i } = el.dataset;
          const row = rowOf(slot, i);
          const { entry, set } = row;
          if (!set) continue;
          // A set being marked or un-marked missed has its reps and RPE written
          // by `markSetMissed`, below; a set staying missed has none to edit.
          if (edit !== 'load' && (row.missed || row.missed !== row.orig)) continue;

          const raw = el.value.trim();
          const stored = set[edit] ?? null;

          // Only look at fields that were actually touched. Validating every box
          // meant one pre-existing out-of-range value blocked the whole save —
          // and those exist: technique days are prescribed at RPE 5, below the
          // picker's own floor. Correcting a weight must not require first
          // arguing with a number you never typed.
          if (raw === (stored == null ? '' : String(stored))) continue;

          let next = raw === '' ? null : parseNum(raw);
          const label = labelOf(entry, +i);

          if (edit === 'rpe') {
            // Range-check before normalising, not after: normalizeRPE clamps, so
            // a fat-fingered 88 would silently land as a legitimate-looking 10.
            // In a dialog whose entire job is fixing typos, that is the one
            // behaviour we cannot have.
            if (next != null) {
              if (next < RPE_MIN || next > RPE_MAX) {
                problems.push(`${label}: RPE must be between ${RPE_MIN} and ${RPE_MAX}.`);
                continue;
              }
              next = normalizeRPE(next);
            }
          } else if (next == null || !(next > 0)) {
            problems.push(`${label}: ${edit === 'load' ? 'weight' : 'reps'} must be a number above zero.`);
            continue;
          } else if (edit === 'reps' && !Number.isInteger(next)) {
            problems.push(`${label}: reps must be a whole number.`);
            continue;
          }

          if (stored !== next) changes.push({ slotKey: slot, i: +i, field: edit, from: stored, to: next, label });
        }

        for (const row of rows.values()) {
          if (!row.set || row.missed === row.orig) continue;
          const label = labelOf(row.entry, row.i);
          if (row.missed) { misses.push({ slotKey: row.slot, i: row.i, missed: true, label }); continue; }
          const reps = parseNum(row.els.reps?.value);
          const rpeRaw = (row.els.rpe?.value || '').trim();
          const rpe = rpeRaw === '' ? null : parseNum(rpeRaw);
          if (!(reps > 0) || !Number.isInteger(reps)) {
            problems.push(`${label}: no longer missed, so it needs the reps you did — a whole number above zero.`);
            continue;
          }
          if (rpeRaw !== '' && (rpe == null || rpe < RPE_MIN || rpe > RPE_MAX)) {
            problems.push(`${label}: RPE must be between ${RPE_MIN} and ${RPE_MAX}.`);
            continue;
          }
          misses.push({ slotKey: row.slot, i: row.i, missed: false, reps, rpe, label });
        }

        if (problems.length) {
          errEl.innerHTML = `<div class="insight insight--bad"><div>${problems.map(esc).join('<br>')}</div></div>`;
          return;
        }
        if (!changes.length && !misses.length) { close(); toast('Nothing changed.'); return; }

        const at = new Date().toISOString();
        let applied = 0;
        ctx.store.update((s) => {
          const target = s.sessions.find((x) => x.id === id);
          if (!target) return;
          for (const c of changes) {
            const entry = target.entries.find((e) => e.slotKey === c.slotKey);
            if (entry?.sets[c.i]) entry.sets[c.i][c.field] = c.to;
          }
          // The audit trail rides with the session, so it is in every backup and
          // every snapshot — a correction can always be traced back.
          target.corrections = [
            ...(target.corrections || []),
            ...changes.map((c) => ({ at, slotKey: c.slotKey, setIndex: c.i, field: c.field, from: c.from, to: c.to })),
          ];
          applied = changes.length;
          // After the edits, so a weight corrected in the same save is the
          // weight the miss is recorded at.
          for (const m of misses) {
            const rec = m.missed
              ? markSetMissed(target, m.slotKey, m.i, { at })
              : markSetMissed(target, m.slotKey, m.i, { at, missed: false, reps: m.reps, rpe: m.rpe });
            if (rec) applied += 1;
          }
        });

        // The sheet, the dashboard and the estimates all key off this session, so
        // push it again — upsert by key means the old rows are overwritten.
        sync.enqueue(id);
        sync.flush({ reason: 'correction' });

        close();
        const said = `${applied} ${applied === 1 ? 'entry' : 'entries'} corrected.`;
        // A test day writes its best single into the lifter's maxes when it is
        // finished, and — as the confirmation says — a correction does not
        // re-run that. If the set just marked missed is the one the max on file
        // came from, the max is now a lift that did not happen; say where to
        // fix it rather than leave the lifter to find out from their attempts.
        const after = ctx.state;
        const stale = misses.filter((m) => m.missed).map((m) => {
          const lift = TEST_DAY.slots.find((t) => t.key === m.slotKey)?.lift;
          const set = after.sessions.find((x) => x.id === id)?.entries.find((e) => e.slotKey === m.slotKey)?.sets[m.i];
          const rec = lift ? after.maxes?.[lift] : null;
          return rec && set && rec.source === 'tested' && rec.date === ses.date && Math.abs(Number(rec.fromLoad) - Number(set.load)) < 1e-9
            ? { lift, value: rec.value } : null;
        }).filter(Boolean);
        if (stale.length) {
          // A max is an estimate, shown to a tenth — not put through the plate formatter.
          const which = stale.length === 1
            ? `Your ${stale[0].lift} max on file, ${String(+Number(stale[0].value).toFixed(1))}, still comes from that set`
            : `Your ${stale.map((x) => x.lift).join(' and ')} maxes on file still come from those sets`;
          toast(`${said} ${which} — change it in Settings › Update maxes.`, 'bad', 7000);
        } else {
          toast(said, 'good');
        }
      };
    },
  });
}
/* ---- volume ---------------------------------------------------------- */

function volumeTab(st) {
  return `<div class="stack-lg">
    ${muscleCard(st)}
    ${volumeCard(st)}
    ${completionCard(st)}
  </div>`;
}

/** A set count to a tenth, without a trailing ".0". */
const fmtSets = (v) => (Math.round(v * 10) / 10).toFixed(Math.round(v * 10) % 10 ? 1 : 0);

/**
 * Hard sets per muscle, as logged, for one week (muscles.js).
 *
 * Each bar is this week's count against the book's 10-20 range, with a tick
 * where last week ended, so a week in progress reads against the one before it
 * rather than against a target it has not had the days to reach. One scale for
 * every bar, so a short bar is a small number and not just a short range.
 */
function muscleCard(st) {
  const first = firstTrainingWeek(st);
  if (!first) return '';
  const current = thisWeek();
  const start = muscleWeekStart && muscleWeekStart >= first && muscleWeekStart <= current ? muscleWeekStart : current;
  const live = start === current;
  const wk = muscleWeek(st, start);
  const prev = muscleWeek(st, shiftWeek(start, -1));
  const [lo, hi] = MUSCLE_TARGET;
  const major = MUSCLE_GROUPS.filter((g) => g.major);
  const minor = MUSCLE_GROUPS.filter((g) => !g.major && wk.groups[g.id].sets > 0);
  const scale = Math.max(hi + 4, ...major.flatMap((g) => [wk.groups[g.id].sets, prev.groups[g.id].sets]).map((v) => v + 1));
  const pct = (v) => `${Math.min(100, (v / scale) * 100).toFixed(1)}%`;
  const title = live ? 'This week so far' : `${fmtDate(start)} – ${fmtDate(addDaysISO(start, 6))}`;

  const rows = major.map((g) => {
    const row = wk.groups[g.id];
    const before = prev.groups[g.id].sets;
    const band = targetBand(row.sets);
    // A week still running is short of the range by design until Sunday.
    const flag = band === 'over' ? `over ${hi}` : band === 'under' && !live ? `under ${lo}` : '';
    const parts = row.by.map((b) => `${esc(b.name)} <span class="mono">${b.sets}</span>${b.rate < 1 ? ' <span class="dim">× ½</span>' : ''}`);
    return `<details class="mrow">
      <summary class="mrow__head">
        <span class="row-between">
          <span class="small">${esc(g.label)}</span>
          <span class="small"><b class="mono">${fmtSets(row.sets)}</b> <span class="dim">set${row.sets === 1 ? '' : 's'}${flag ? ` · ${flag}` : ''}</span></span>
        </span>
        <span class="vbar__track">
          <span class="vbar__zone" style="left:${pct(lo)};width:${((hi - lo) / scale * 100).toFixed(1)}%"></span>
          <span class="vbar__fill ${band === 'in' ? 'vbar__fill--good' : ''}" style="width:${pct(row.sets)}"></span>
          ${before > 0 ? `<span class="vbar__tick" style="left:${pct(before)}"></span>` : ''}
        </span>
      </summary>
      <div class="mrow__body tiny">
        ${row.by.length ? `${parts.join(' · ')}` : 'No hard sets for this one.'}
        <div class="dim" style="margin-top:4px">${row.days ? `On ${row.days} day${row.days === 1 ? '' : 's'}. ` : ''}The week before: ${fmtSets(before)}.</div>
      </div>
    </details>`;
  }).join('');

  return `<div class="card">
    <div class="eyebrow" style="margin-bottom:10px">Hard sets per muscle, as logged</div>
    <div class="cal__nav" style="margin-bottom:6px">
      <button class="iconbtn" data-mweek="-1" aria-label="Week before" ${start > first ? '' : 'disabled'}>${icon('back')}</button>
      <b>${esc(title)}</b>
      <button class="iconbtn" data-mweek="1" aria-label="Week after" ${live ? 'disabled' : ''}>${icon('chevron')}</button>
    </div>
    <div class="tiny dim center" style="margin-bottom:12px">${wk.sessions
      ? `${wk.sessions} session${wk.sessions === 1 ? '' : 's'} · ${wk.hardSets} hard set${wk.hardSets === 1 ? '' : 's'}`
      : live ? 'Nothing logged yet this week.' : 'Nothing logged that week.'}</div>
    <div class="stack-sm">${rows}</div>
    ${minor.length ? `<p class="small muted" style="margin-top:12px">Also worked: ${minor.map((g) => `${esc(g.label)} <span class="mono">${fmtSets(wk.groups[g.id].sets)}</span>`).join(' · ')}</p>` : ''}
    ${wk.unknown ? `<p class="small muted" style="margin-top:6px">${wk.unknown} set${wk.unknown === 1 ? '' : 's'} of work with no muscle data ${wk.unknown === 1 ? 'is' : 'are'} not counted.</p>` : ''}
    <div class="chart-legend" style="margin-top:12px"><span><i class="legend-band"></i>${lo}–${hi} sets</span><span><i class="legend-tick"></i>Week before</span></div>
    <p class="cite" style="margin-top:10px">Counted from the sets you logged. A set counts once for the muscles an exercise trains most and half for the ones that help: a bench set is one set of chest and front delts and half a set of triceps. Muscles that only hold you in place, like your lower back in a squat or your upper back in a deadlift, are not counted, and nor are sets under RPE 5 or missed attempts. The shaded band is the book's starting range of 10–20 hard sets a week for each muscle (p. 81): a place to start and adjust from, not a limit. Tap a muscle to see where its sets came from.</p>
  </div>`;
}

function volumeCard(st) {
  if (!st.program) return '';
  const a = volumeAudit(st);
  const [lo, hi] = a.target.sets;
  return `<div class="card">
    <div class="eyebrow" style="margin-bottom:12px">Weekly sets, as programmed</div>
    <div class="stack-sm">
      ${Object.entries(a.cats).map(([k, v]) => {
        const max = Math.max(hi + 5, v + 2);
        const inRange = v >= lo && v <= hi;
        return `<div class="vbar">
          <div class="row-between">
            <span class="small muted">${esc(k)}</span>
            <span class="small mono">${v} sets ${inRange ? '' : `<span class="dim">(target ${lo}–${hi})</span>`}</span>
          </div>
          <div class="vbar__track">
            <div class="vbar__zone" style="left:${(lo / max) * 100}%;width:${((hi - lo) / max) * 100}%"></div>
            <div class="vbar__fill ${inRange ? 'vbar__fill--good' : ''}" style="width:${Math.min(100, (v / max) * 100)}%"></div>
          </div>
        </div>`;
      }).join('')}
    </div>
    <div class="statgrid" style="margin-top:14px">
      <div class="stat"><div class="stat__k">Total</div><div class="stat__v">${a.total}</div><div class="stat__s">sets / week</div></div>
      <div class="stat"><div class="stat__k">Main lifts</div><div class="stat__v">${Math.round((a.main / a.total) * 100)}<small style="font-size:.75rem">%</small></div><div class="stat__s">${a.main} sets</div></div>
      <div class="stat"><div class="stat__k">Accessory</div><div class="stat__v">${Math.round((a.accessory / a.total) * 100)}<small style="font-size:.75rem">%</small></div><div class="stat__s">${a.accessory} sets</div></div>
    </div>
    <p class="cite" style="margin-top:12px">${esc(a.target.note)} The shaded band on each bar is that target.</p>
  </div>`;
}

function completionCard(st) {
  const done = st.sessions.filter((s) => s.status === 'done');
  if (!done.length) return '';

  // adherence: sets logged vs sets prescribed, by cycle
  //
  // A deload is lighter by design, so averaging its RPE in with the cycle it
  // belongs to drags that cycle down and can invert the comparison this table
  // exists to make — a cycle followed by a deload looks easier than one that is
  // not, whatever the lifter actually felt. Deloads get their own row.
  const rows = new Map();
  for (const s of done) {
    const deload = s.phase === 'deload';
    const key = `${s.cycle}:${deload ? 1 : 0}`;
    const c = rows.get(key) || { cycle: s.cycle, deload, logged: 0, sessions: 0, rpeSum: 0, rpeN: 0 };
    c.sessions += 1;
    for (const e of s.entries) {
      for (const x of e.sets) {
        if (!x.done) continue;
        c.logged += 1;
        if (x.rpe != null) { c.rpeSum += x.rpe; c.rpeN += 1; }
      }
    }
    rows.set(key, c);
  }
  const ordered = [...rows.values()].sort((a, b) => a.cycle - b.cycle || a.deload - b.deload);

  return `<div class="card">
    <div class="eyebrow" style="margin-bottom:12px">By cycle</div>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>Cycle</th><th class="r">Sessions</th><th class="r">Sets</th><th class="r">Avg RPE</th></tr></thead>
      <tbody>${ordered.map((v) => `<tr>
        <td class="mono">${esc(v.cycle)}${v.deload ? ' <span class="dim">deload</span>' : ''}</td>
        <td class="r mono">${v.sessions}</td>
        <td class="r mono">${v.logged}</td>
        <td class="r mono">${v.rpeN ? (v.rpeSum / v.rpeN).toFixed(1) : '—'}</td>
      </tr>`).join('')}</tbody>
    </table></div>
    <p class="cite" style="margin-top:10px">Average RPE creeping up from one cycle's loading weeks to the next, at the same prescribed loads, is an early fatigue signal — it usually shows here before it shows in the checklist. Deload weeks sit on their own row because they are lighter by design.</p>
  </div>`;
}

/* ---- mount ----------------------------------------------------------- */

function mount(root, ctx) {
  wireFolds(root);
  $$('[data-tab]', root).forEach((b) => b.onclick = () => { tab = b.dataset.tab; ctx.refresh(); });
  $$('[data-detail]', root).forEach((b) => b.onclick = () => openDetail(ctx, b.dataset.detail));
  $$('[data-session]', root).forEach((b) => b.onclick = () => openSession(ctx, b.dataset.session));

  $$('[data-sex]', root).forEach((b) => b.onclick = () => {
    ctx.store.update((s) => { s.profile.sex = b.dataset.sex; });
    ctx.refresh();
  });

  const wireProjection = (el) => {
    $$('[data-projmode]', el).forEach((b) => b.onclick = () => { projMode = b.dataset.projmode; ctx.refresh(); });
    wireFolds(el);
  };
  const slot = $('[data-projection]', root);
  if (slot) {
    // After the screen has painted: the simulation is the slow part of this tab.
    setTimeout(() => {
      if (!slot.isConnected) return;
      const html = projectionCard(ctx.state, projectionFor(ctx.state));
      if (!html) { slot.remove(); return; }
      const wrap = document.createElement('div');
      wrap.innerHTML = html;
      const card = wrap.firstElementChild;
      slot.replaceWith(card);
      wireProjection(card);
    }, 30);
  } else {
    const card = $('[data-projcard]', root);
    if (card) wireProjection(card);
  }

  const form = $('[data-weighform]', root);
  if (form) form.onsubmit = (ev) => {
    ev.preventDefault();
    const input = $('#bwin', form);
    if (saveWeigh(ctx, todayISO(), input.value)) { input.blur(); ctx.refresh(); }
  };
  $$('[data-weighother]', root).forEach((b) => b.onclick = () => openWeighIn(ctx, null));
  $$('[data-weigh]', root).forEach((b) => b.onclick = () => openWeighIn(ctx, b.dataset.weigh));
  $$('[data-weighall]', root).forEach((b) => b.onclick = () => { showAllWeights = true; ctx.refresh(); });
  $$('[data-bodyrange]', root).forEach((b) => b.onclick = () => { bodyRange = b.dataset.bodyrange; ctx.refresh(); });
  $$('[data-goal]', root).forEach((b) => b.onclick = () => openGoal(ctx));
  $$('[data-waist]', root).forEach((b) => b.onclick = () => openWaist(ctx, null));
  $$('[data-waistedit]', root).forEach((b) => b.onclick = () => openWaist(ctx, b.dataset.waistedit));
  $$('[data-waistall]', root).forEach((b) => b.onclick = () => { showAllWaist = true; ctx.refresh(); });
  // The photo store is read once, after the Body tab first draws; the card redraws when it lands.
  if ($('[data-photos]', root) && !photoCache) readPhotos().then(() => ctx.refresh());
  $$('[data-photoadd]', root).forEach((b) => b.onclick = () => openPhotoAdd(ctx));
  $$('[data-photo]', root).forEach((b) => b.onclick = () => openPhoto(ctx, b.dataset.photo));
  $$('[data-photoall]', root).forEach((b) => b.onclick = () => { showAllPhotos = true; ctx.refresh(); });
  $$('[data-photocompare]', root).forEach((b) => b.onclick = () => openCompare(ctx));

  $$('[data-calnav]', root).forEach((b) => b.onclick = () => {
    const [y, m] = (calMonth || todayISO().slice(0, 7)).split('-').map(Number);
    const d = new Date(y, m - 1 + Number(b.dataset.calnav), 1);
    calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    ctx.refresh();
  });
  $$('[data-calday]', root).forEach((b) => b.onclick = () => openDay(ctx, b.dataset.calday));

  $$('[data-mweek]', root).forEach((b) => b.onclick = () => {
    const from = muscleWeekStart || thisWeek();
    const next = shiftWeek(from, Number(b.dataset.mweek));
    muscleWeekStart = next >= thisWeek() ? null : next;
    ctx.refresh();
  });
}

export default { id: 'progress', render: view, mount };
