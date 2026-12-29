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
import { weighIns, weighInOn, bodyTrend, dotsIn, dotsBodyweight, parseBodyweight, logWeighIn, removeWeighIn, addDaysISO } from '../body.js';
import { projectionFor, projectionCached } from '../projection.js';
import { todayISO } from '../store.js';
import { TEST_DAY } from '../templates.js';
import { byId } from '../exercises.js';
import * as sync from '../sync.js';
import { rewindYears, REWIND_MIN_SESSIONS } from '../rewind.js';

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
    </div>`;
  }

  const wk = t?.avg7 != null && t?.prevAvg7 != null ? t.avg7 - t.prevAvg7 : null;
  const stats = `<div class="statgrid">
      <div class="stat"><div class="stat__k">Latest</div><div class="stat__v">${f1(t.latest.value)}</div><div class="stat__s">${esc(t.latest.date === today ? 'today' : fmtDate(t.latest.date))}</div></div>
      <div class="stat"><div class="stat__k">7-day average</div><div class="stat__v">${t.avg7 != null ? f1(t.avg7) : '—'}</div><div class="stat__s">${wk != null ? `${esc(signed(wk))} on the week before` : 'needs a weigh-in this week'}</div></div>
      <div class="stat"><div class="stat__k">4-week trend</div><div class="stat__v">${t.perWeek != null ? esc(signed(t.perWeek, 2)) : '—'}</div><div class="stat__s">${t.perWeek != null ? `${esc(units)} a week · ${esc(signed(t.pctPerWeek, 2))}%` : 'needs more mornings'}</div></div>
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

  return `<div class="stack-lg">
    ${form}
    <div class="card">
      <div class="row-between" style="margin-bottom:10px">
        <b>Bodyweight</b>
        <div class="seg" style="padding:3px">
          ${[['4w', '4 wk'], ['3m', '3 mo'], ['all', 'All']].map(([k, l]) => `<button class="seg__btn" style="min-height:30px;padding:0 10px;white-space:nowrap" data-bodyrange="${k}" aria-pressed="${bodyRange === k}">${l}</button>`).join('')}
        </div>
      </div>
      ${weightChart(all, today)}
      <div class="chart-legend" style="margin-top:8px"><span><i class="legend-dot"></i>Morning weight</span><span><i class="legend-line"></i>7-day average</span></div>
      <div style="margin-top:14px">${stats}</div>
      <p class="cite" style="margin-top:10px">One morning can be a kilo off on water and food alone, so watch the average rather than the day. For building muscle, the 4-week trend in % of bodyweight a week is the number people usually steer by.</p>
    </div>
    ${list}
  </div>`;
}

/** Mean of the weigh-ins in the seven days ending on `iso`. */
function avg7At(all, iso) {
  const from = addDaysISO(iso, -6);
  const xs = all.filter((b) => b.date >= from && b.date <= iso).map((b) => b.value);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function weightChart(all, today) {
  const W = 320, H = 150, PL = 34, PR = 6, PT = 8, PB = 20;
  const start = bodyRange === '4w' ? addDaysISO(today, -27) : bodyRange === '3m' ? addDaysISO(today, -90) : all[0].date;
  const pts = all.filter((b) => b.date >= start && b.date <= today);
  if (pts.length < 2) {
    return `<div class="card card--flat card--pad-sm center small muted">${pts.length ? 'One weigh-in in this range — a line needs two.' : 'No weigh-ins in this range.'}</div>`;
  }
  const dayNum = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
  const x0 = dayNum(bodyRange === 'all' ? pts[0].date : start);
  const x1 = Math.max(dayNum(today), x0 + 1);
  const avg = pts.map((b) => ({ date: b.date, value: avg7At(all, b.date) }));
  const vals = [...pts.map((b) => b.value), ...avg.map((a) => a.value)];
  let min = Math.min(...vals), max = Math.max(...vals);
  const pad = (max - min) * 0.15 || 1;
  min = Math.floor(min - pad);
  max = Math.ceil(max + pad);
  const span = max - min || 1;
  const x = (iso) => PL + ((dayNum(iso) - x0) / (x1 - x0)) * (W - PL - PR);
  const y = (v) => PT + (1 - (v - min) / span) * (H - PT - PB);
  const line = avg.map((a, i) => `${i ? 'L' : 'M'}${x(a.date).toFixed(1)},${y(a.value).toFixed(1)}`).join(' ');
  const ticks = [min, min + span / 2, max];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Bodyweight over time">
    ${ticks.map((v) => `
      <line class="chart__grid" x1="${PL}" y1="${y(v).toFixed(1)}" x2="${W - PR}" y2="${y(v).toFixed(1)}"/>
      <text class="chart__lbl" x="0" y="${(y(v) + 3.5).toFixed(1)}">${round1(v)}</text>`).join('')}
    ${pts.map((b) => `<circle class="chart__dot chart__dot--soft" cx="${x(b.date).toFixed(1)}" cy="${y(b.value).toFixed(1)}" r="2.4"/>`).join('')}
    <path class="chart__line" d="${line}"/>
    <text class="chart__lbl" x="${PL}" y="${H - 5}">${esc(fmtDate(bodyRange === 'all' ? pts[0].date : start))}</text>
    <text class="chart__lbl" x="${W - PR}" y="${H - 5}" text-anchor="end">${esc(fmtDate(today))}</text>
  </svg>`;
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
    ${volumeCard(st)}
    ${completionCard(st)}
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

  $$('[data-calnav]', root).forEach((b) => b.onclick = () => {
    const [y, m] = (calMonth || todayISO().slice(0, 7)).split('-').map(Number);
    const d = new Date(y, m - 1 + Number(b.dataset.calnav), 1);
    calMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    ctx.refresh();
  });
  $$('[data-calday]', root).forEach((b) => b.onclick = () => openDay(ctx, b.dataset.calday));
}

export default { id: 'progress', render: view, mount };
