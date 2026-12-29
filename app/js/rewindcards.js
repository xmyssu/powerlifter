/* ==========================================================================
   rewindcards.js — draws a Rewind (the object `rewind.js` builds)
   --------------------------------------------------------------------------
   Shared by the app's Rewind screen and the public rewind.html, so a friend
   and the lifter see the same cards. Imports nothing: the public page loads
   this file and the data, and none of the app.

   Nine cards at most, each in a competition plate's colour, swiped sideways
   as a native scroller. A card with nothing to say is left out rather than
   shown empty: no test day, no test card.
   ========================================================================== */

const LIFT = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' };
const SHORT = { squat: 'S', bench: 'B', deadlift: 'D' };
const LIFTS = ['squat', 'bench', 'deadlift'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAY = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DAY = 864e5;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r1 = (n) => Math.round(n * 10) / 10;
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });
const dayNum = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY);
const isoOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);

export const monthName = (iso) => MONTHS[Number(iso.slice(5, 7)) - 1] || '';
export const weekdayName = (i) => WEEKDAY[i] || '';
/** "5 Aug" */
export const fmtDay = (iso) => `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]}`;
const onDay = (iso) => (iso.slice(5) === '12-25' ? 'on Christmas Day' : `on ${fmtDay(iso)}`);

/** "290 tonnes" in kilos; pounds stay pounds, in thousands. */
export function tonnageWords(t, unit) {
  return unit === 'lb' ? `${num(Math.round(t / 1000))}k lb` : `${num(Math.round(t / 1000))} tonnes`;
}

const totalsOf = (d) => d.tests.filter((g) => g.total != null);
const listOf = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] || '');

/** The year in one line, to paste anywhere. */
export function rewindText(d, { url = null } = {}) {
  if (!d) return '';
  const u = d.unit;
  const parts = [`${d.sessions} sessions`, `${tonnageWords(d.tonnage, u)} moved`];
  const totals = totalsOf(d);
  const last = totals[totals.length - 1];
  if (last) {
    parts.push(`a ${num(last.total)} ${u} total (${LIFTS.map((l) => num(last.lifts[l].top)).join(' / ')})`);
    const gain = totals.length > 1 ? r1(last.total - totals[0].total) : 0;
    if (gain > 0) parts.push(`up ${num(gain)} ${u} since ${monthName(totals[0].from)}`);
  }
  for (const l of LIFTS) {
    const b = d.lifts[l]?.bestSingle;
    if (b?.pr) parts.push(`a ${num(b.top)} ${u} ${l === 'bench' ? 'bench' : l} PR`);
  }
  if (d.bodyweight?.change) parts.push(`${d.bodyweight.change > 0 ? '+' : ''}${num(d.bodyweight.change)} ${u} bodyweight`);
  return `My ${d.year} on the bar: ${listOf(parts)}.${url ? ` ${url}` : ''}`;
}

/* ---- the cards -------------------------------------------------------- */

function card(cls, label, body) {
  return `<section class="rw-slide rw-${cls}" aria-label="${esc(label)}"><div class="rw-in">${body}</div></section>`;
}

function cover(d, mode) {
  const who = mode === 'app' ? 'Your ' : d.name ? `${esc(d.name)}’s ` : '';
  const n = d.tests.length;
  const bits = [`${d.spanDays} days`, `${d.sessions} sessions`];
  if (n) bits.push(`${n} max test${n === 1 ? '' : 's'}`);
  return card('red rw-cover', 'Cover', `
    <div class="rw-txt">
      <p class="rw-when">${fmtDay(d.from)} – ${fmtDay(d.to)}, ${d.year}</p>
      <h1>${who}${d.year} Rewind</h1>
      <p class="rw-lead">${esc(listOf(bits))}. A year on the bar, card by card.</p>
      <p class="rw-hint">Swipe, tap the right side, or use the arrow keys</p>
    </div>
    ${barbell()}`);
}

function barbell() {
  const plates = [[34, 220, '#c8102e', '#e5455e'], [28, 220, '#0057b8', '#3a86e0'], [24, 220, '#f6c700', '#ffe25c'], [20, 220, '#00843d', '#2fb36a'], [16, 120, '#f2f2f2', '#ffffff']];
  let out = '';
  const side = (x0, dir) => {
    out += `<rect x="${dir > 0 ? x0 - 6 : x0 - 4}" y="132" width="10" height="36" rx="3" fill="#2b2b2e"/>`;
    let x = x0 + (dir > 0 ? 6 : -6);
    for (const [w, h, c, hi] of plates) {
      const left = dir > 0 ? x : x - w;
      const y = 150 - h / 2;
      out += `<rect x="${left}" y="${y}" width="${w}" height="${h}" rx="6" fill="${c}"/>`
        + `<rect x="${left}" y="${y}" width="${Math.max(4, w * 0.22)}" height="${h}" rx="4" fill="${hi}" opacity=".8"/>`
        + `<rect x="${left + w * 0.72}" y="${y}" width="${w * 0.28}" height="${h}" rx="4" fill="#000" opacity=".16"/>`;
      x += dir * (w + 3);
    }
    out += `<rect x="${dir > 0 ? x : x - 46}" y="138" width="46" height="24" rx="5" fill="#d9dadd"/>`;
  };
  side(256, -1);
  side(544, 1);
  return `<svg class="rw-bar" viewBox="20 30 760 262" role="img" aria-label="A barbell loaded with red, blue, yellow, green and white competition plates">
    <ellipse cx="400" cy="278" rx="360" ry="14" fill="rgba(0,0,0,.22)"/>
    <rect x="150" y="142" width="500" height="16" rx="4" fill="#c4c6ca"/>${out}</svg>`;
}

function sessions(d) {
  const weeks = d.spanDays / 7;
  const perWeek = weeks >= 1 ? r1(d.sessions / weeks) : null;
  const stats = [
    [num(d.sets), d.missed ? `sets, ${d.missed} missed` : 'sets'],
    [num(d.reps), 'reps'],
  ];
  if (d.typicalMinutes) stats.push([`${d.typicalMinutes} min`, 'typical session']);
  if (d.avgRPE) stats.push([`RPE ${d.avgRPE}`, 'average on training days']);
  const facts = [];
  if (d.busiestWeek && d.busiestWeek.n > 1) facts.push(`Busiest week: ${d.busiestWeek.n} sessions, from ${fmtDay(d.busiestWeek.start)}.`);
  if (d.topWeekday?.n > 1) facts.push(`${weekdayName(d.topWeekday.day)} was the day, with ${d.topWeekday.n} sessions.`);
  return card('blue', 'Sessions', `
    <div class="rw-two">
      <div class="rw-txt">
        <span class="rw-big"><span data-count="${d.sessions}">${d.sessions}</span><small>sessions</small></span>
        <p class="rw-lead">On ${d.trainingDays} different days${perWeek ? `, about ${perWeek} a week` : ''}.</p>
        <div class="rw-stats">${stats.map(([v, k]) => `<div class="rw-stat"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}</div>
      </div>
      <div class="rw-txt">
        ${calendar(d)}
        <div class="rw-key"><span><i class="t"></i>trained</span><span><i class="d"></i>deload</span><span><i class="k"></i>test or practice</span><span><i></i>rest</span></div>
        ${facts.length ? `<ul class="rw-facts">${facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
      </div>
    </div>`);
}

function calendar(d) {
  const first = dayNum(d.from), last = dayNum(d.to);
  const start = first - ((new Date(first * DAY).getUTCDay() + 6) % 7);
  const cols = Math.ceil((last - start + 1) / 7);
  let dots = '', months = '';
  for (let c = 0; c < cols; c++) {
    let label = '';
    for (let r = 0; r < 7; r++) {
      const n = start + c * 7 + r;
      const iso = isoOf(n);
      if ((iso.slice(8) === '01' && n <= last) || (c === 0 && r === 0)) label = MON[Number(iso.slice(5, 7)) - 1];
      const cls = n < first || n > last ? 'x' : (d.calendar[iso] || '');
      dots += `<i class="${cls}" title="${fmtDay(iso)}"></i>`;
    }
    months += `<span>${label}</span>`;
  }
  return `<div class="rw-cal" style="--cols:${cols}" role="img" aria-label="Training calendar: each dot is a day, filled when trained">
    <div class="rw-months">${months}</div><div class="rw-dots">${dots}</div></div>`;
}

function tonnage(d) {
  const kg = d.unit === 'lb' ? d.tonnage * 0.45359237 : d.tonnage;
  const cars = Math.round(kg / 1500 / 10) * 10;
  const top = Math.max(...d.months.map((m) => m.tonnage), 1);
  const big = Math.round(d.tonnage / 1000);
  const unitBig = d.unit === 'lb' ? 'k lb' : 'tonnes';
  const facts = [];
  if (d.biggest) {
    facts.push(`Biggest session: ${num(r1(d.biggest.tonnage / 1000))} ${d.unit === 'lb' ? 'k lb' : 't'} ${onDay(d.biggest.date)}, ${d.biggest.reps} reps${d.biggest.phase === 'postMeet' ? ', in the high-rep week after the meet' : ''}.`);
  }
  return card('yellow', 'Tonnage', `
    <div class="rw-two">
      <div class="rw-txt">
        <span class="rw-big"><span data-count="${big}">${num(big)}</span><small>${unitBig}</small></span>
        <p class="rw-lead">${num(d.tonnage)} ${d.unit} moved, every set and every rep added up.${cars >= 10 ? ` That’s about ${num(cars)} family cars, at 1.5 t each.` : ''}</p>
        ${facts.length ? `<ul class="rw-facts">${facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
      </div>
      <div class="rw-rows" aria-label="Tonnage by month">${d.months.map((m) => `<div class="rw-row">
        <span class="rw-lab">${MON[Number(m.month.slice(5, 7)) - 1]}</span>
        <div class="rw-track"><div class="rw-fill" style="width:${(m.tonnage / top) * 100}%"></div></div>
        <span class="rw-val">${num(r1(m.tonnage / 1000))}${d.unit === 'lb' ? 'k' : ' t'}</span></div>`).join('')}</div>
    </div>`);
}

function tests(d) {
  if (!d.tests.length) return '';
  const u = d.unit;
  const totals = totalsOf(d);
  const n = d.tests.length;
  const gain = totals.length > 1 ? r1(totals[totals.length - 1].total - totals[0].total) : null;
  const title = gain != null
    ? `${n} max tests, ${gain > 0 ? '+' : ''}${num(gain)} ${u} on the total`
    : n === 1 ? 'Test day' : `${n} max tests`;
  const lead = totals.length
    ? `${listOf(totals.map((g) => `${monthName(g.from)} ${num(g.total)}`))}.`
    : 'Each number is the heaviest single that went up.';
  const max = Math.max(...d.tests.map((g) => LIFTS.reduce((s, l) => s + (g.lifts[l]?.top || 0), 0)), 1);
  const rows = d.tests.map((g) => {
    const sum = LIFTS.reduce((s, l) => s + (g.lifts[l]?.top || 0), 0);
    const segs = LIFTS.filter((l) => g.lifts[l]?.top != null)
      .map((l) => `<div class="rw-seg rw-${l}" style="flex:${g.lifts[l].top}">${SHORT[l]} ${num(g.lifts[l].top)}</div>`).join('');
    return `<div class="rw-trow">
      <div class="rw-top"><span class="rw-lab">${MON[Number(g.from.slice(5, 7)) - 1]}${g.meet ? ' · meet' : ''}</span><b>${g.total != null ? `${num(g.total)} ${u}` : 'partial'}</b></div>
      <div class="rw-stack" style="width:${(sum / max) * 100}%">${segs}</div></div>`;
  }).join('');
  return card('white', 'Test days', `
    <div class="rw-two">
      <div class="rw-txt">
        <h2>${esc(title)}</h2>
        <p class="rw-lead">${esc(lead)}</p>
        <p class="rw-small">S is squat, B is bench, D is deadlift. Each number is the heaviest single that went up that week.</p>
      </div>
      <div class="rw-rows">${rows}</div>
    </div>`);
}

function testedLine(l) {
  if (!l.tested.length) return '';
  return `Tested ${listOf(l.tested.map((t) => `${num(t.top)} in ${monthName(t.date)}`))}.`;
}

function star(d) {
  if (!d.star) return '';
  const l = d.lifts[d.star];
  const u = d.unit;
  const b = l.bestSingle;
  let lead = `Estimated max ${num(l.first)} ${u} in ${monthName(l.points[0][0])}, ${num(l.best)} ${u} by ${monthName(l.bestDates[l.bestDates.length - 1])}: up ${num(l.pct)}%.`;
  if (b?.pr) lead += ` And a ${num(b.top)} ${u} PR ${onDay(b.date)}.`;
  return card('green', `${LIFT[d.star]}`, `
    <div class="rw-two">
      <div class="rw-txt">
        <h2>${LIFT[d.star]} was the lift of the year</h2>
        <span class="rw-big">+${num(l.gain)}<small>${u}</small></span>
        <p class="rw-lead">${esc(lead)}</p>
        ${l.tested.length ? `<p class="rw-soft">${esc(testedLine(l))}</p>` : ''}
      </div>
      <svg class="rw-chart" data-lift="${d.star}" role="img" aria-label="${LIFT[d.star]} estimated max through the year, from ${num(l.first)} to a best of ${num(l.best)} ${u}"></svg>
    </div>`);
}

function others(d) {
  const rest = LIFTS.filter((l) => l !== d.star && d.lifts[l]?.points.length);
  if (!rest.length) return '';
  const u = d.unit;
  return card('red', 'The other lifts', `
    <div class="rw-txt"><h2>${esc(listOf(rest.map((l, i) => (i ? LIFT[l].toLowerCase() : LIFT[l]))))}</h2></div>
    <div class="rw-pair">${rest.map((lift) => {
      const l = d.lifts[lift];
      const bits = [testedLine(l), `Best estimate ${num(l.best)} ${u} on ${listOf(l.bestDates.map(fmtDay))}.`].filter(Boolean);
      return `<div class="rw-lift"><h3>${LIFT[lift]}</h3><p class="rw-soft">${esc(bits.join(' '))}</p>
        <svg class="rw-chart rw-spark" data-lift="${lift}" role="img" aria-label="${LIFT[lift]} estimated max through the year, between ${num(Math.min(...l.points.map((p) => p[1])))} and ${num(l.best)} ${u}"></svg></div>`;
    }).join('')}</div>`);
}

function body(d) {
  const b = d.bodyweight;
  if (!b) return '';
  const u = d.unit;
  const totals = totalsOf(d);
  const last = totals[totals.length - 1];
  const stats = [
    [num(b.first.value), `${u}, ${fmtDay(b.first.date)}`],
    [num(b.latest.value), `${u}, average of the last ${b.latest.days} weigh-in${b.latest.days === 1 ? '' : 's'} to ${fmtDay(b.latest.date)}`],
  ];
  if (last && b.latest.value > 0) stats.push([`${(last.total / b.latest.value).toFixed(2)}×`, `bodyweight is the ${num(last.total)} ${u} total`]);
  return card('blue', 'Bodyweight', `
    <div class="rw-two">
      <div class="rw-txt">
        <h2>Bodyweight</h2>
        <span class="rw-big">${b.change > 0 ? '+' : ''}${num(b.change)}<small>${u}</small></span>
      </div>
      <div class="rw-stats">${stats.map(([v, k]) => `<div class="rw-stat"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}</div>
    </div>`);
}

function next(d) {
  if (!d.next.length) return '';
  const u = d.unit;
  const closest = d.next.slice().sort((a, b) => a.away - b.away)[0];
  return card('yellow', 'Next up', `
    <div class="rw-two">
      <div class="rw-txt">
        <h2>Next up in ${d.year + 1}</h2>
        <p class="rw-lead">The next round number on each lift, measured from the current estimates. ${LIFT[closest.lift]} is closest.</p>
      </div>
      <div class="rw-rows">${d.next.map((n) => `<div class="rw-goal">
        <div class="rw-top"><b>${LIFT[n.lift]}</b><span>${esc(n.label)} · ${num(n.away)} ${u} to go</span></div>
        <div class="rw-meter" role="img" aria-label="${LIFT[n.lift]}: estimate ${num(n.est)} of ${num(n.load)} ${u}"><div class="rw-fill" style="width:${Math.min(100, (n.est / n.load) * 100)}%"></div></div>
        <span class="rw-small">Estimate now ${num(n.est)} ${u}</span></div>`).join('')}</div>
    </div>`);
}

function summary(d, { share }) {
  const u = d.unit;
  const totals = totalsOf(d);
  const last = totals[totals.length - 1];
  const tiles = [[String(d.sessions), 'sessions'], [tonnageWords(d.tonnage, u).replace(' tonnes', ' t'), 'moved']];
  if (last) tiles.push([`${num(last.total)} ${u}`, `total, ${LIFTS.map((l) => num(last.lifts[l].top)).join(' / ')}`]);
  const pr = LIFTS.map((l) => [l, d.lifts[l]?.bestSingle]).filter(([, b]) => b?.pr)
    .sort((a, b) => (a[1].date < b[1].date ? 1 : a[1].date > b[1].date ? -1 : 0))[0];
  if (pr) tiles.push([num(pr[1].top), `${LIFT[pr[0]].toLowerCase()} PR, ${pr[1].date.slice(5) === '12-25' ? 'Christmas Day' : fmtDay(pr[1].date)}`]);
  if (totals.length > 1) {
    const gain = r1(last.total - totals[0].total);
    if (gain > 0) tiles.push([`+${num(gain)}`, `${u} on the total since ${monthName(totals[0].from)}`]);
  }
  if (d.bodyweight?.change) tiles.push([`${d.bodyweight.change > 0 ? '+' : ''}${num(d.bodyweight.change)} ${u}`, 'bodyweight']);
  return card('white', 'The year in one card', `
    <div class="rw-card">
      <div class="rw-plates" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <div class="rw-cardbody">
        <h2>${d.year} on the bar</h2>
        <div class="rw-grid">${tiles.slice(0, 6).map(([v, k]) => `<div><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}</div>
        ${share ? `<div class="rw-actions">
          <button class="rw-btn" type="button" data-rw-share>Share with friends</button>
          <button class="rw-btn rw-btn--ghost" type="button" data-rw-copy>Copy as text</button>
        </div>
        <p class="rw-small" data-rw-status aria-live="polite"></p>` : ''}
      </div>
    </div>`);
}

/**
 * The object as this file trusts it. The public page reads it from a file on
 * the web, so every number is made a number, every date a date, and the few
 * words in it (a unit, a lift, a calendar mark) one of the words expected —
 * the same caution dash.js takes, so nothing in the file can become markup.
 */
const N = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const D = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '1970-01-01');
const orNull = (v) => (v == null ? null : N(v));
export function cleanRewind(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const isLift = (l) => LIFTS.includes(l);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const calendar = {};
  for (const [k, v] of Object.entries(d.calendar || {})) if (/^\d{4}-\d{2}-\d{2}$/.test(k) && /^[tdk]$/.test(v)) calendar[k] = v;
  const lifts = {};
  for (const l of LIFTS) {
    const x = d.lifts?.[l] || {};
    const b = x.bestSingle;
    lifts[l] = {
      points: arr(x.points).map((p) => [D(p?.[0]), N(p?.[1])]),
      first: N(x.first), last: N(x.last), best: N(x.best), gain: N(x.gain), pct: N(x.pct),
      bestDates: arr(x.bestDates).map(D),
      tested: arr(x.tested).map((t) => ({ date: D(t?.date), top: N(t?.top) })),
      bestSingle: b ? { top: N(b.top), date: D(b.date), pr: b.pr === true } : null,
    };
  }
  const tests = arr(d.tests).map((g) => {
    const ls = {};
    for (const l of LIFTS) {
      const x = g?.lifts?.[l];
      if (x) ls[l] = { top: orNull(x.top), date: D(x.date), missed: N(x.missed) };
    }
    return { from: D(g?.from), to: D(g?.to), meet: g?.meet === true, lifts: ls, total: orNull(g?.total) };
  });
  const bw = d.bodyweight;
  return {
    year: N(d.year),
    unit: d.unit === 'lb' ? 'lb' : 'kg',
    name: typeof d.name === 'string' && d.name.trim() ? d.name.trim().slice(0, 40) : null,
    from: D(d.from), to: D(d.to), spanDays: N(d.spanDays),
    sessions: N(d.sessions), trainingDays: N(d.trainingDays), sets: N(d.sets), missed: N(d.missed), reps: N(d.reps), tonnage: N(d.tonnage),
    typicalMinutes: orNull(d.typicalMinutes), avgRPE: orNull(d.avgRPE),
    topWeekday: d.topWeekday ? { day: N(d.topWeekday.day), n: N(d.topWeekday.n) } : null,
    busiestWeek: d.busiestWeek ? { start: D(d.busiestWeek.start), n: N(d.busiestWeek.n) } : null,
    calendar,
    months: arr(d.months).map((m) => ({ month: /^\d{4}-\d{2}$/.test(m?.month) ? m.month : '1970-01', tonnage: N(m?.tonnage) })),
    biggest: d.biggest ? { date: D(d.biggest.date), tonnage: N(d.biggest.tonnage), reps: N(d.biggest.reps), phase: String(d.biggest.phase || '') } : null,
    tests,
    lifts,
    star: isLift(d.star) ? d.star : null,
    bodyweight: bw ? {
      first: { date: D(bw.first?.date), value: N(bw.first?.value) },
      latest: { date: D(bw.latest?.date), value: N(bw.latest?.value), days: N(bw.latest?.days) },
      change: N(bw.change),
    } : null,
    next: arr(d.next).filter((n) => isLift(n?.lift)).map((n) => ({ lift: n.lift, label: String(n.label || ''), load: N(n.load), est: N(n.est), away: N(n.away) })),
  };
}

/**
 * The whole story as markup. `mode` is 'app' (the lifter, with a close button
 * and sharing) or 'public' (a friend's view).
 */
export function rewindHTML(raw, { mode = 'public', share = false } = {}) {
  const d = cleanRewind(raw);
  const slides = [cover(d, mode), sessions(d), tonnage(d), tests(d), star(d), others(d), body(d), next(d), summary(d, { share })]
    .filter(Boolean).join('');
  return `<div class="rw rw--${mode}">
    <div class="rw-pips" data-rw-pips></div>
    ${mode === 'app' ? `<button class="rw-close" type="button" data-rw-close aria-label="Close the Rewind"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button>` : ''}
    <main class="rw-deck" data-rw-deck tabindex="0" aria-roledescription="story">${slides}</main>
    <nav class="rw-nav">
      <button type="button" data-rw-prev aria-label="Previous card"><svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M12.5 4 6.5 10l6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <span data-rw-count></span>
      <button type="button" data-rw-next aria-label="Next card"><svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M7.5 4l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    </nav>
  </div>`;
}

/* ---- behaviour ---------------------------------------------------------- */

let live = null;

/**
 * Wire a drawn Rewind: the deck, its pips and keys, the charts, the count-up.
 * Only one is ever on screen, so mounting a new one tears the old one down —
 * the app redraws its view on every store change.
 */
export function mountRewind(root, raw, { start = 0, onIndex = null, onClose = null, onShare = null, onCopy = null } = {}) {
  if (live) live.destroy();
  if (!root) return null;
  const d = cleanRewind(raw);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const deck = root.querySelector('[data-rw-deck]');
  const slides = [...deck.querySelectorAll('.rw-slide')];
  const pips = root.querySelector('[data-rw-pips]');
  const count = root.querySelector('[data-rw-count]');
  const prev = root.querySelector('[data-rw-prev]');
  const nextBtn = root.querySelector('[data-rw-next]');
  pips.innerHTML = slides.map((s, i) => `<button type="button" aria-label="Card ${i + 1}: ${esc(s.getAttribute('aria-label'))}"><i></i></button>`).join('');
  const pipBtns = [...pips.children];
  const observers = [];
  const counted = new Set();
  let idx = -1;

  const tone = (s) => (s.classList.contains('rw-yellow') ? 'dark' : s.classList.contains('rw-white') ? 'paper' : 'light');
  const setIdx = (i) => {
    if (i === idx || i < 0 || i >= slides.length) return;
    idx = i;
    slides.forEach((s, j) => s.classList.toggle('rw-on', j === i));
    pipBtns.forEach((b, j) => { b.classList.toggle('rw-done', j <= i); b.setAttribute('aria-current', j === i ? 'step' : 'false'); });
    root.dataset.tone = tone(slides[i]);
    count.textContent = `${i + 1} / ${slides.length}`;
    prev.disabled = i === 0;
    nextBtn.disabled = i === slides.length - 1;
    countUp(slides[i]);
    onIndex?.(i);
  };
  // Moves the deck and says so at once. Scroll events only report a swipe;
  // a button, key or redraw must not wait on them, or a resize in between
  // snaps the deck back to the card it last heard about.
  let target = null;
  const go = (i, smooth = true) => {
    i = Math.max(0, Math.min(slides.length - 1, i));
    target = smooth && !reduce ? i : null;
    deck.scrollTo({ left: i * deck.clientWidth, behavior: smooth && !reduce ? 'smooth' : 'auto' });
    setIdx(i);
  };
  const countUp = (slide) => {
    if (reduce || counted.has(slide)) return;
    counted.add(slide);
    slide.querySelectorAll('[data-count]').forEach((el) => {
      const v = Number(el.dataset.count), t0 = performance.now();
      const step = (t) => {
        const k = Math.min(1, (t - t0) / 900);
        el.textContent = Math.round(v * (1 - (1 - k) ** 3)).toLocaleString('en-US');
        if (k < 1 && el.isConnected) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  };

  const onScroll = () => {
    const at = Math.round(deck.scrollLeft / Math.max(1, deck.clientWidth));
    // On the way to a card that was asked for, the cards passed are not stops.
    if (target != null) { if (at === target) target = null; return; }
    setIdx(at);
  };
  const onKey = (e) => {
    if (!root.isConnected) return handle.destroy();
    if (e.target.closest?.('input, textarea, select')) return;
    const map = { ArrowRight: idx + 1, PageDown: idx + 1, ArrowLeft: idx - 1, PageUp: idx - 1, Home: 0, End: slides.length - 1 };
    if (e.key in map) { e.preventDefault(); go(map[e.key]); }
    else if (e.key === 'Escape' && onClose) onClose();
  };
  deck.addEventListener('scroll', onScroll, { passive: true });
  // A finger on the deck takes over from any card that was asked for.
  const release = () => { target = null; };
  const settle = () => { target = null; onScroll(); };
  for (const ev of ['pointerdown', 'touchstart', 'wheel']) deck.addEventListener(ev, release, { passive: true });
  deck.addEventListener('scrollend', settle);
  addEventListener('keydown', onKey);
  prev.onclick = () => go(idx - 1);
  nextBtn.onclick = () => go(idx + 1);
  pipBtns.forEach((b, i) => { b.onclick = () => go(i); });
  deck.addEventListener('click', (e) => {
    if (e.target.closest('button, a, .rw-chart, .rw-card') || String(getSelection?.() || '')) return;
    const r = deck.getBoundingClientRect();
    if (e.clientX > r.left + r.width * 0.7) go(idx + 1);
    else if (e.clientX < r.left + r.width * 0.3) go(idx - 1);
  });
  const closeBtn = root.querySelector('[data-rw-close]');
  if (closeBtn && onClose) closeBtn.onclick = () => onClose();
  const shareBtn = root.querySelector('[data-rw-share]');
  if (shareBtn && onShare) shareBtn.onclick = () => onShare(root.querySelector('[data-rw-status]'));
  const copyBtn = root.querySelector('[data-rw-copy]');
  if (copyBtn && onCopy) copyBtn.onclick = () => onCopy(root.querySelector('[data-rw-status]'));

  for (const svg of root.querySelectorAll('.rw-chart')) {
    const l = d.lifts[svg.dataset.lift];
    if (!l?.points.length) continue;
    const notes = [];
    const b = l.bestSingle;
    if (svg.dataset.lift === d.star && b?.pr && l.points.some((p) => p[0] === b.date)) notes.push({ at: b.date, text: b.date.slice(5) === '12-25' ? 'Christmas PR' : 'PR' });
    observers.push(lineChart(svg, l.points, { year: d.year, notes, unit: d.unit }));
  }
  // Keep the card in place when the window changes size, and come back to it after a redraw.
  const keep = new ResizeObserver(() => go(Math.max(0, idx), false));
  keep.observe(deck);
  observers.push(keep);
  // Always say where to start: a browser restoring a scroll position would
  // otherwise open a friend's link on whatever card the last visit ended.
  go(start, false);

  const handle = {
    go,
    destroy() {
      removeEventListener('keydown', onKey);
      deck.removeEventListener('scroll', onScroll);
      for (const ev of ['pointerdown', 'touchstart', 'wheel']) deck.removeEventListener(ev, release);
      deck.removeEventListener('scrollend', settle);
      observers.forEach((o) => o.disconnect());
      if (live === handle) live = null;
    },
  };
  live = handle;
  return handle;
}

/** One series, drawn at the SVG's own width, with a hover read-out. */
function lineChart(svg, data, { year, notes = [], unit = 'kg' }) {
  const X0 = Date.UTC(year, 0, 1);
  const lo0 = dayNum(data[0][0]) * DAY, hi0 = dayNum(data[data.length - 1][0]) * DAY;
  // The year's own months that hold data, with a little room either side.
  const x0 = Math.max(X0, Date.UTC(year, new Date(lo0).getUTCMonth(), 1));
  const x1 = Math.min(Date.UTC(year, 11, 31), Date.UTC(year, new Date(hi0).getUTCMonth() + 1, 0));
  let pick = null;
  const draw = () => {
    const W = svg.clientWidth, H = svg.clientHeight;
    if (!W || !H) return;
    const m = { l: 46, r: 56, t: 26, b: 26 };
    const vals = data.map((p) => p[1]);
    const pad = Math.max(2, (Math.max(...vals) - Math.min(...vals)) * 0.15);
    const lo = Math.min(...vals) - pad, hi = Math.max(...vals) + pad;
    const span = Math.max(DAY, x1 - x0);
    const x = (iso) => m.l + ((dayNum(iso) * DAY - x0) / span) * (W - m.l - m.r);
    const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);
    let s = '';
    for (let mo = new Date(x0).getUTCMonth(); mo <= new Date(x1).getUTCMonth(); mo++) {
      const xx = m.l + ((Date.UTC(year, mo, 1) - x0) / span) * (W - m.l - m.r);
      if (xx < m.l - 1) continue;
      s += `<line x1="${xx}" x2="${xx}" y1="${m.t - 6}" y2="${H - m.b}" stroke="var(--rw-line)"/><text x="${xx + 4}" y="${H - 6}">${MON[mo]}</text>`;
    }
    s += `<polyline points="${data.map(([dd, v]) => `${x(dd).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="var(--rw-fg)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    for (const [dd, v] of data) s += `<circle cx="${x(dd)}" cy="${y(v)}" r="3" fill="var(--rw-fg)"/>`;
    const f = data[0], l = data[data.length - 1];
    s += `<text class="rw-v" x="${x(f[0]) - 8}" y="${y(f[1]) + 5}" text-anchor="end">${num(f[1])}</text>`;
    s += `<text class="rw-v" x="${x(l[0]) + 8}" y="${y(l[1]) + 5}">${num(l[1])}</text>`;
    for (const n of notes) {
      const p = data.find((q) => q[0] === n.at);
      if (!p) continue;
      s += `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="6" fill="none" stroke="var(--rw-fg)" stroke-width="2"/><text class="rw-v" x="${x(p[0])}" y="${y(p[1]) - 14}" text-anchor="end">${esc(n.text)}</text>`;
    }
    s += `<g class="rw-hov" visibility="hidden"><line class="rw-hl" y1="${m.t - 6}" y2="${H - m.b}" stroke="var(--rw-fg)" stroke-dasharray="3 4"/><circle class="rw-hc" r="6" fill="var(--rw-fg)"/><text class="rw-v rw-ht" text-anchor="middle"></text></g>`;
    svg.innerHTML = s;
    pick = (cx) => {
      let best = data[0], bd = Infinity;
      for (const p of data) { const dd = Math.abs(x(p[0]) - cx); if (dd < bd) { bd = dd; best = p; } }
      return { p: best, x: x(best[0]), y: y(best[1]), W };
    };
  };
  const show = (e) => {
    if (!pick) return;
    const r = svg.getBoundingClientRect();
    const { p, x, y, W } = pick(e.clientX - r.left);
    const g = svg.querySelector('.rw-hov');
    if (!g) return;
    g.setAttribute('visibility', 'visible');
    const hl = g.querySelector('.rw-hl'); hl.setAttribute('x1', x); hl.setAttribute('x2', x);
    const c = g.querySelector('.rw-hc'); c.setAttribute('cx', x); c.setAttribute('cy', y);
    const t = g.querySelector('.rw-ht');
    t.textContent = `${fmtDay(p[0])}: ${num(p[1])} ${unit}`;
    t.setAttribute('x', Math.min(Math.max(x, 70), W - 70));
    t.setAttribute('y', Math.max(14, y - 16));
  };
  svg.addEventListener('pointermove', show);
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', () => svg.querySelector('.rw-hov')?.setAttribute('visibility', 'hidden'));
  const ro = new ResizeObserver(draw);
  ro.observe(svg);
  return ro;
}
