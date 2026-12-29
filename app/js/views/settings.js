/* ==========================================================================
   views/settings.js — equipment, program, backup
   ========================================================================== */

import { html, raw, esc, icon, $, $$, sheet, toast, confirmSheet, fmtDate, restoreSheet, THEMES } from '../ui.js';
import { PLATE_PRESETS, fmtLoadBare, plateLabel, minIncrement, isLadder, e1RM, normalizeRPE, parseNum } from '../rpe.js';
import { templateOf, switchProgram, volumeAudit, convertUnits, workingMaxDetail, maxDraftFor, applyMaxUpdate,
         slotFor, tradeOptions } from '../program.js';
import { EMPHASIS, TEMPLATES, INTERMEDIATE_PL, INTERMEDIATE_PL_3DAY, CUT_4DAY, ADVANCED_ACCUMULATION, ADVANCED_INTENSIFICATION } from '../templates.js';
import { optionsForSlot, SLOT_INFO, byId } from '../exercises.js';
import { todayISO } from '../store.js';
import * as sync from '../sync.js';
import { clearPhotos } from '../photos.js';
import { APP_VERSION, canInstall, promptInstall } from '../app.js';

const LIFTS = [
  { key: 'squat', label: 'Squat' },
  { key: 'bench', label: 'Bench press' },
  { key: 'deadlift', label: 'Deadlift' },
];

/**
 * A max is an estimate, not something anyone loads, so it is shown to a tenth
 * rather than put through the plate formatter — which renders a 175.7 kg
 * deadlift as "175.70".
 */
const tenth = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : String(+Number(v).toFixed(1)));

/**
 * What kind of number a recorded max is, in the lifter's words. It matters: a
 * max the lifter has *done* caps what the app works from, and an estimate does
 * not, so a lifter whose tested 150 has been filed as an estimate needs to be
 * able to see that here.
 */
const SOURCE_LABEL = { tested: 'tested', entered: 'lifted', estimated: 'estimate' };

/**
 * One lift: the max on record, and what the engine is actually prescribing from.
 *
 * Shown side by side on purpose. They are usually the same and occasionally are
 * not, and the times they are not are exactly the times a lifter needs to see
 * it — the app holding a number down under a missed attempt is the right
 * behaviour, but only if it says so where the number lives.
 */
function maxRow(st, key, label, units) {
  const rec = st.maxes[key] || {};
  const wm = workingMaxDetail(st, key);
  const same = wm && Math.abs(wm.value - (rec.value ?? NaN)) < 0.05;
  const why = wm?.basis === 'miss' ? `held under the ${tenth(wm.cappedBy.load)} you missed`
    : wm?.basis === 'tested' ? 'held to your tested max'
    : 'from your recent sets';
  const kind = [rec.date ? fmtDate(rec.date) : null, SOURCE_LABEL[rec.source] || null].filter(Boolean).join(' · ');
  return `<div class="kv">
    <span class="kv__k">${esc(label)}
      <span class="tiny dim">${esc(kind)}</span></span>
    <span class="kv__v mono">${esc(tenth(rec.value))} ${esc(units)}
      ${wm && !same ? `<span class="tiny dim">working ${esc(tenth(wm.value))} — ${esc(why)}</span>` : ''}</span>
  </div>`;
}

function view(ctx) {
  const st = ctx.state;
  const p = st.profile;
  const tpl = templateOf(st.program);
  const opts = { barWeight: p.barWeight, plates: p.plates, microplates: p.microplates };

  return html`
    <h1 style="margin-bottom:20px">Settings</h1>

    <div class="stack-lg">
      <div class="stack-sm">
        <div class="eyebrow">Program</div>
        <div class="card">
          <div class="kv"><span class="kv__k">Running</span><span class="kv__v">${esc(tpl.name)}</span></div>
          <div class="kv"><span class="kv__k">Emphasis</span><span class="kv__v">${esc(EMPHASIS[st.program.emphasis]?.label || '—')}</span></div>
          <div class="kv"><span class="kv__k">Started</span><span class="kv__v">${esc(fmtDate(st.program.startDate))}</span></div>
        </div>
        <button class="pick" data-act="exercises">
          <div class="pick__body"><div class="pick__title">Exercise choices</div>
            <div class="pick__sub">Change which lift fills each slot</div></div>
          ${raw(icon('chevron', 'dim'))}
        </button>
        <button class="pick" data-act="emphasis">
          <div class="pick__body"><div class="pick__title">Emphasis</div>
            <div class="pick__sub">Shift the strength days toward volume or intensity</div></div>
          ${raw(icon('chevron', 'dim'))}
        </button>
        <button class="pick" data-act="switch">
          <div class="pick__body"><div class="pick__title">Switch program</div>
            <div class="pick__sub">Intermediate, or the advanced accumulation and intensification blocks</div></div>
          ${raw(icon('chevron', 'dim'))}
        </button>
      </div>

      <div class="stack-sm">
        <div class="eyebrow">Your maxes</div>
        <div class="card">
          ${raw(LIFTS.map(({ key, label }) => maxRow(st, key, label, p.units)).join(''))}
        </div>
        <button class="btn btn--ghost btn--block" data-act="maxes">Update maxes</button>
        <p class="cite">Every load in the program is built from these. What the app is <em>working</em> from is on the
          right: it starts from your own recent sets, is held to what a tested max can have grown into since the day
          you tested it, and is held under anything you have loaded and missed in the last three weeks. Heavy days
          run off the working number. Easy days and meet attempts take whichever is lower, yours or the app's, so
          lowering a max here never makes them heavier. If a working number looks wrong, the max above it is the
          thing to correct.</p>
      </div>

      <div class="stack-sm">
        <div class="eyebrow">Equipment</div>
        <div class="card">
          <div class="field" style="margin-bottom:14px">
            <div class="field__label">Units</div>
            <div class="seg">
              <button class="seg__btn" data-units="kg" aria-pressed="${p.units === 'kg'}">kg</button>
              <button class="seg__btn" data-units="lb" aria-pressed="${p.units === 'lb'}">lb</button>
            </div>
            <div class="field__hint">Changing units converts your maxes and equipment but leaves logged sets as they were recorded.</div>
          </div>
          <div class="field" style="margin-bottom:14px">
            <label class="field__label" for="bar">Bar weight</label>
            <input class="input input--num" id="bar" type="text" inputmode="decimal" value="${p.barWeight}" data-bar data-focus-key="bar">
          </div>
          <div class="field">
            <div class="field__label">Plate pairs</div>
            <div class="row wrap" style="gap:8px;margin-top:4px">
              ${raw(allPlates(p.units).map((pl) => `<button class="pill pill--lg" data-plate="${pl}"
                style="min-height:44px;padding:0 14px;${p.plates.includes(pl) ? 'background:var(--accent-wash);color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)' : ''}">${pl}</button>`).join(''))}
            </div>
            <div class="field__hint" style="margin-top:8px">
              Smallest jump: <b class="mono">${minIncrement(p.plates, { microplates: p.microplates })} ${esc(p.units)}</b>.
              ${esc(p.units === 'kg' ? '142.5' : '315')} would be ${esc(plateLabel(p.units === 'kg' ? 142.5 : 315, opts))} per side.
            </div>
          </div>
        </div>
        <button class="pick" data-act="loading">
          <div class="pick__body"><div class="pick__title">Weight steps per exercise</div>
            <div class="pick__sub">${esc(loadingSummary(st))}</div></div>
          ${raw(icon('chevron', 'dim'))}
        </button>
        <p class="cite">A pulldown stack that goes 72 then 80 cannot be asked for 74.5. Tell the app what each machine actually steps in and it will stop printing weights you cannot load — and stop reading the weight you did load as coming up short.</p>
      </div>

      <div class="stack-sm">
        <div class="eyebrow">In the gym</div>
        <div class="card">
          ${raw(toggle('restTimerAuto', 'Start the rest timer automatically', 'Begins counting the moment you log a set.', st))}
          ${raw(toggle('restBeep', 'Chime when rest is up', '', st))}
          ${raw(toggle('restVibrate', 'Vibrate when rest is up', iOSDevice() ? 'iPhones do not let a web app buzz on a timer — use the chime.' : '', st))}
          ${raw(toggle('keepAwake', 'Keep the screen on during a session', iOSDevice() ? 'On iPhone this needs iOS 18.4 or newer, added to your home screen.' : '', st))}
          ${raw(toggle('readinessCheck', 'Ask how I feel each day', 'A five-question check-in at the top of Today. On a rough day it suggests an easier session or a swap.', st))}
          ${raw(toggle('weighIn', 'Ask for my morning weight', 'A one-line box at the top of Today until today\'s weight is in. It goes to the Body chart, and to your weight channel if sync is set up.', st))}
          ${raw(toggle('confirmPeak', 'Ask before the peaking block starts', 'Four weeks out the app offers the block instead of switching to it. Turn this off and it takes over on its own at the next week boundary.', st))}
        </div>
      </div>

      <div class="stack-sm">
        <div class="eyebrow">Theme</div>
        <div class="swatches">
          ${raw(themeTiles(p.theme))}
        </div>
      </div>

      <div class="stack-sm">
        <div class="eyebrow">Your data</div>
        <div class="banner">
          ${raw(st.sync.enabled
            ? `Your history lives on this device and in your own sheet. The file export below is still
               the one copy that needs nothing else to be readable — worth taking now and then.`
            : `Everything lives on this device only. There is no account and no server, which means
               nobody else can see it — and also that nothing recovers it if you clear your browser data.
               Export a backup now and then, or set up cloud sync below.`)}
        </div>
        <button class="btn btn--ghost btn--block" data-act="export">${raw(icon('download'))} Export backup</button>
        <button class="btn btn--ghost btn--block" data-act="import">${raw(icon('upload'))} Restore from backup</button>
        ${raw(typeof st.settings.lastBackupAt === 'string' ? `<p class="cite">Last export ${esc(fmtDate(st.settings.lastBackupAt.slice(0, 10)))}.</p>` : '')}
        <p class="cite">Progress photos are not in a backup or the sync: they stay on this phone. To keep one, open it on the Body tab and save a copy.</p>
      </div>

      <div class="stack-sm">
        <div class="eyebrow">Cloud sync</div>
        <div class="card" data-syncpanel>${raw(syncCard(st))}</div>
        ${raw(st.sync.enabled ? `<div class="card">${toggle('publicBodyweight', 'Show my bodyweight on the public dashboard', 'The dashboard is a page anyone with the link can open. Off, your weigh-ins go to your sheet and your weight channel only.', st)}</div>
        <div class="card"><div class="field">
          <label class="field__label" for="pubname">Name on public pages</label>
          <input class="input" id="pubname" type="text" autocomplete="given-name" maxlength="40" placeholder="Leave empty to stay anonymous" value="${esc(st.profile.name || '')}" data-pubname data-focus-key="pubname">
          <div class="field__hint">The dashboard and the Rewind you share with friends show the first word of it, as in “Daniel’s 2026 Rewind”. Empty, they show no name.</div>
        </div></div>` : '')}
      </div>

      <div class="stack-sm">
        <div class="eyebrow">Install</div>
        ${raw(installCard())}
      </div>

      <div class="stack-sm">
        <div class="eyebrow">Danger</div>
        <button class="btn btn--danger btn--block" data-act="reset">Erase everything and start over</button>
      </div>

      <p class="cite" style="text-align:center;padding-top:8px">
        Powerlifter ${esc(APP_VERSION)} · methods from Eric Helms, Andy Morgan and Andrea Valdez,
        <em>The Muscle &amp; Strength Pyramid: Training</em>, 2nd edition. Buy the book.
      </p>
    </div>`;
}

const allPlates = (units) => (units === 'kg' ? [25, 20, 15, 10, 5, 2.5, 1.25, 0.5] : [45, 35, 25, 10, 5, 2.5, 1.25]);

/** One tile per theme, each drawn in its own colours (app.css [data-swatch]). */
function themeTiles(current) {
  const mini = () => `<span class="swatch__card"><span class="swatch__dot"></span><span class="swatch__lines"><i></i><i></i></span></span><span class="swatch__bar"></span>`;
  const auto = `<button class="swatch swatch--split" data-theme="auto" aria-pressed="${!THEMES.some((t) => t.id === current)}">
      <span class="swatch__half" data-swatch="dark">${mini()}</span>
      <span class="swatch__half" data-swatch="light">${mini()}</span>
      <span class="swatch__name">Match phone</span>
    </button>`;
  return auto + THEMES.map((t) => `<button class="swatch" data-theme="${esc(t.id)}" data-swatch="${esc(t.id)}" aria-pressed="${t.id === current}">
      ${mini()}
      <span class="swatch__name">${esc(t.name)}</span>
    </button>`).join('');
}

function toggle(key, label, hint, st) {
  const on = !!st.settings[key];
  return `<div class="kv" style="align-items:center">
    <span class="kv__k grow">${esc(label)}${hint ? `<div class="tiny dim" style="margin-top:2px">${esc(hint)}</div>` : ''}</span>
    <button class="seg" data-toggle="${key}" style="padding:3px;flex:0 0 auto" aria-pressed="${on}">
      <span class="seg__btn" style="min-height:30px;padding:0 12px;${on ? '' : 'background:var(--surface-3);color:var(--text)'}">Off</span>
      <span class="seg__btn" style="min-height:30px;padding:0 12px;${on ? 'background:var(--accent);color:var(--on-accent)' : ''}">On</span>
    </button>
  </div>`;
}

/**
 * iPhone or iPad, including iPadOS reporting itself as a Mac.
 *
 * Used to caveat the two gym toggles that behave differently there: iOS has no
 * Vibration API a timer can reach, and the wake lock needs iOS 18.4 and an
 * installed app. Both are feature-detected before use, so this only decides
 * whether to explain the difference, never whether to try.
 */
function iOSDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function installCard() {
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (isStandalone) {
    return `<div class="insight insight--good"><div class="insight__icon">${icon('check')}</div>
      <div><div class="insight__t">Installed</div><div class="insight__b">Running as an app. It works with no connection.</div></div></div>`;
  }
  return `<div class="card">
    ${iOSDevice()
      ? `<div class="small">Tap the <b>Share</b> button in Safari, then <b>Add to Home Screen</b>. It then opens
         full-screen like any other app and works offline.</div>`
      : `<div class="small">Install it to your home screen or desktop so it opens full-screen and works offline.</div>
         ${canInstall() ? `<button class="btn btn--primary btn--block" style="margin-top:12px" data-act="install">Install</button>`
           : `<div class="cite" style="margin-top:8px">Use your browser's install or "Add to Home screen" option.</div>`}`}
  </div>`;
}

/* ---- loading grids ---------------------------------------------------- */

/** Every exercise the current program actually uses, in day order, deduplicated. */
function programExercises(st) {
  const tpl = templateOf(st.program);
  const seen = new Set();
  const out = [];
  for (const d of tpl.days) {
    for (const slot of d.slots) {
      const id = st.program.choices[slot.key];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, ex: byId(id), slotType: slot.slotType, day: d.n });
    }
  }
  return out;
}

function loadingSummary(st) {
  const n = programExercises(st).filter((r) => isLadder(st.profile.loading?.[r.id])).length;
  if (!n) return 'Everything is treated as a barbell — set the machines and dumbbells here';
  return `${n} exercise${n === 1 ? '' : 's'} set to their own steps`;
}

const GRID_MODES = [
  { id: 'barbell', label: 'Barbell', hint: 'Bar plus pairs of plates, from your plate set above.' },
  { id: 'stack', label: 'Weight stack', hint: 'A selectorised machine — cable, pulldown, leg curl.' },
  { id: 'fixed', label: 'Fixed weights', hint: 'Dumbbells or fixed barbells off a rack.' },
];

/**
 * Tell the app what each exercise is actually loaded in.
 *
 * Deliberately per exercise rather than per slot: the stack belongs to the
 * machine, so swapping the lat pulldown into a different slot should carry its
 * steps with it, and choosing a different exercise should not inherit them.
 */
function openLoading(ctx) {
  const st = ctx.state;
  const units = st.profile.units;
  const rows = programExercises(st);

  const row = (r) => {
    const g = st.profile.loading?.[r.id];
    const set = isLadder(g);
    const ex = r.ex;
    const machine = ex && ex.freeWeight === false;
    return `<button class="pick" data-grid="${esc(r.id)}">
      <div class="pick__body">
        <div class="pick__title">${esc(ex?.short || r.id)}</div>
        <div class="pick__sub">${set
          ? `${esc(GRID_MODES.find((m) => m.id === g.mode)?.label || g.mode)} · from ${fmtLoadBare(g.start)} in steps of ${fmtLoadBare(g.step)} ${esc(units)}`
          : machine
            ? 'Barbell — but this is a machine, so its steps are probably not yours'
            : 'Barbell'}</div>
      </div>
      ${icon('chevron', 'dim')}
    </button>`;
  };

  sheet({
    title: 'Weight steps',
    body: `<div class="stack">
      <p class="small muted">Which weights each exercise can actually be loaded to. Anything left as a barbell rounds onto your bar and plates; a stack or a dumbbell rack rounds onto its own ladder instead.</p>
      <div class="stack-sm">${rows.map(row).join('')}</div>
      <p class="cite">This changes the weights the app prints, the size of the + and − buttons in a session, and what counts as lifting less than you were asked for. It does not touch anything already logged.</p>
    </div>`,
    onMount(root) {
      for (const b of $$('[data-grid]', root)) b.onclick = () => openGridEditor(ctx, b.dataset.grid);
    },
  });
}

function openGridEditor(ctx, exerciseId) {
  const st = ctx.state;
  const units = st.profile.units;
  const ex = byId(exerciseId);
  const cur = st.profile.loading?.[exerciseId];
  const draft = {
    mode: isLadder(cur) ? cur.mode : 'barbell',
    start: isLadder(cur) ? cur.start : (units === 'kg' ? 5 : 10),
    step: isLadder(cur) ? cur.step : (units === 'kg' ? 5 : 10),
  };

  const preview = () => {
    if (draft.mode === 'barbell') {
      return `Rounds onto your bar and plates — smallest jump ${fmtLoadBare(minIncrement(st.profile.plates, { microplates: st.profile.microplates }))} ${units}.`;
    }
    const start = Number(draft.start) || 0;
    const step = Number(draft.step) || 0;
    if (step <= 0) return 'Put a step size in.';
    const ladder = [0, 1, 2, 3, 4].map((i) => fmtLoadBare(start + i * step));
    return `${ladder.join(', ')}, … ${units}`;
  };

  sheet({
    title: ex?.short || exerciseId,
    body: `<div class="stack">
      <div class="field">
        <div class="field__label">How is it loaded?</div>
        <div class="seg">${GRID_MODES.map((m) => `<button class="seg__btn" data-mode="${m.id}" aria-pressed="${draft.mode === m.id}">${esc(m.label)}</button>`).join('')}</div>
        <div class="field__hint" data-modehint>${esc(GRID_MODES.find((m) => m.id === draft.mode)?.hint || '')}</div>
      </div>

      <div data-ladder ${draft.mode === 'barbell' ? 'hidden' : ''}>
        <div class="row" style="gap:10px">
          <div class="field grow">
            <label class="field__label" for="gstart">Lightest weight</label>
            <input class="input input--num" id="gstart" type="text" inputmode="decimal" value="${esc(draft.start)}" data-g="start">
          </div>
          <div class="field grow">
            <label class="field__label" for="gstep">Jump between weights</label>
            <input class="input input--num" id="gstep" type="text" inputmode="decimal" value="${esc(draft.step)}" data-g="step">
          </div>
        </div>
        <div class="field__hint">Read them off the machine. If the plates are marked 8, 16, 24 the lightest is 8 and the jump is 8; if it goes 72 then 80, the jump is 8 whatever the bottom says.</div>
      </div>

      <div class="card card--flat">
        <div class="eyebrow" style="margin-bottom:6px">What you will be asked for</div>
        <div class="mono small" data-preview>${esc(preview())}</div>
      </div>

      <button class="btn btn--primary btn--block" data-save>Save</button>
      ${isLadder(cur) ? '<button class="btn btn--bare btn--block" data-clear>Back to a barbell</button>' : ''}
    </div>`,
    onMount(root, close) {
      const repaint = () => {
        const pv = $('[data-preview]', root);
        if (pv) pv.textContent = preview();
        const box = $('[data-ladder]', root);
        if (box) box.hidden = draft.mode === 'barbell';
        const hint = $('[data-modehint]', root);
        if (hint) hint.textContent = GRID_MODES.find((m) => m.id === draft.mode)?.hint || '';
      };
      for (const b of $$('[data-mode]', root)) {
        b.onclick = () => {
          draft.mode = b.dataset.mode;
          for (const sib of $$('[data-mode]', root)) sib.setAttribute('aria-pressed', String(sib === b));
          repaint();
        };
      }
      for (const el of $$('[data-g]', root)) {
        el.oninput = () => { draft[el.dataset.g] = parseNum(el.value); repaint(); };
      }
      $('[data-clear]', root)?.addEventListener('click', () => {
        ctx.store.update((s) => { delete s.profile.loading[exerciseId]; });
        close();
        toast('Back to bar and plates.');
        ctx.refresh();
      });
      $('[data-save]', root).onclick = () => {
        const step = Number(draft.step);
        if (draft.mode !== 'barbell' && !(step > 0)) { toast('The jump has to be more than zero.', 'bad'); return; }
        ctx.store.update((s) => {
          if (!s.profile.loading) s.profile.loading = {};
          if (draft.mode === 'barbell') delete s.profile.loading[exerciseId];
          else s.profile.loading[exerciseId] = { mode: draft.mode, start: Number(draft.start) || 0, step };
        });
        close();
        toast('Saved.');
        ctx.refresh();
      };
    },
  });
}

/* ---- sheets ----------------------------------------------------------- */

function openExercises(ctx) {
  const st = ctx.state;
  const tpl = templateOf(st.program);
  const rows = [];
  for (const d of tpl.days) for (const slot of d.slots) rows.push({ slot, day: d });

  sheet({
    title: 'Exercise choices',
    body: `<div class="stack">
      ${tpl.days.map((d) => `<div class="stack-sm">
        <div class="eyebrow">Day ${d.n} · ${esc(d.label)}</div>
        ${d.slots.map((slot) => {
          const ex = byId(st.program.choices[slot.key]);
          const many = optionsForSlot(slot.slotType).length + tradeOptions(tpl, slot).length > 1;
          const label = SLOT_INFO[slot.slotType]?.label || slot.slotType;
          const traded = slotFor(tpl, slot, st.program.choices[slot.key]).tradedFrom;
          return `<button class="pick" ${many ? `data-slot="${esc(slot.key)}"` : 'disabled style="opacity:.55"'}>
            <div class="pick__body">
              <div class="pick__title">${esc(ex?.short || slot.slotType)}</div>
              <div class="pick__sub">${esc(traded ? `Instead of ${label.toLowerCase()}` : label)}</div>
            </div>
            ${many ? icon('chevron', 'dim') : ''}
          </button>`;
        }).join('')}
      </div>`).join('')}
      <p class="cite">Changing a lift resets its load anchor — the app re-learns it from your next session on it. Far from a meet the book encourages rotating your main-lift variation cycle to cycle; close to one, converge on the competition lifts.</p>
    </div>`,
    onMount(root) {
      for (const b of $$('[data-slot]', root)) {
        b.onclick = () => openSlotPicker(ctx, b.dataset.slot);
      }
    },
  });
}

function openSlotPicker(ctx, slotKey) {
  const st = ctx.state;
  const tpl = templateOf(st.program);
  let slotDef = null;
  for (const d of tpl.days) { const f = d.slots.find((x) => x.key === slotKey); if (f) slotDef = f; }
  if (!slotDef) return;
  const info = SLOT_INFO[slotDef.slotType] || {};
  const opts = optionsForSlot(slotDef.slotType, { preferFreeWeight: slotDef.slotType === 'horizontalPull' });
  const trades = tradeOptions(tpl, slotDef);
  const cur = st.program.choices[slotKey];
  const pickButton = (e, sub) => `<button class="pick" data-pick="${esc(e.id)}" aria-pressed="${e.id === cur}">
    <span class="pick__mark">${icon('check')}</span>
    <div class="pick__body"><div class="pick__title">${esc(e.short)}</div>
    ${sub ? `<div class="pick__sub">${esc(sub)}</div>` : ''}</div>
  </button>`;

  sheet({
    title: info.label || slotDef.slotType,
    body: `<div class="stack">
      <p class="small muted">${esc(info.rule || '')}</p>
      <div class="stack-sm">
        ${opts.map((e) => pickButton(e, e.notes && (e.notes.length > 150 ? e.notes.slice(0, 150) + '…' : e.notes))).join('')}
      </div>
      ${trades.length ? `<div class="stack-sm">
        <div class="eyebrow">Or do something else instead</div>
        ${trades.map((t) => pickButton(t.exercise,
          `${SLOT_INFO[t.slotType]?.label || t.slotType}, on the same sets, reps and RPE as your Day ${t.day} slot.`)).join('')}
      </div>` : ''}
    </div>`,
    onMount(root, close) {
      for (const b of $$('[data-pick]', root)) {
        b.onclick = () => {
          const id = b.dataset.pick;
          ctx.store.update((s) => {
            if (s.program.choices[slotKey] !== id) {
              s.program.choices[slotKey] = id;
              s.program.slots[slotKey].week1Load = null;   // re-anchor from the next session
            }
          });
          close();
          toast('Changed.');
        };
      }
    },
  });
}

function openEmphasis(ctx) {
  const cur = ctx.state.program.emphasis;
  sheet({
    title: 'Emphasis',
    body: `<div class="stack-sm">
      ${Object.entries(EMPHASIS).map(([id, e]) => `<button class="pick" data-e="${id}" aria-pressed="${cur === id}">
        <span class="pick__mark">${icon('check')}</span>
        <div class="pick__body"><div class="pick__title">${esc(e.label)}</div><div class="pick__sub">${esc(e.note)}</div></div>
      </button>`).join('')}
      <p class="cite">Applies to the Day 3 and Day 4 strength slots. Takes effect from your next session.</p>
    </div>`,
    onMount(root, close) {
      for (const b of $$('[data-e]', root)) {
        b.onclick = () => {
          ctx.store.update((s) => { s.program.emphasis = b.dataset.e; });
          close(); toast('Emphasis updated.');
        };
      }
    },
  });
}

function openSwitch(ctx) {
  const st = ctx.state;
  const cur = st.program.templateId;
  const choices = [INTERMEDIATE_PL, INTERMEDIATE_PL_3DAY, CUT_4DAY, ADVANCED_ACCUMULATION, ADVANCED_INTENSIFICATION];

  sheet({
    title: 'Switch program',
    body: `<div class="stack">
      <div class="banner banner--warn">Starting a different program resets your cycle position and load
      anchors. Your logged history and maxes are kept, and load suggestions rebuild from them.</div>
      <div class="stack-sm">
        ${choices.map((t) => `<button class="pick" data-t="${esc(t.id)}" aria-pressed="${cur === t.id}">
          <span class="pick__mark">${icon('check')}</span>
          <div class="pick__body">
            <div class="pick__title">${esc(t.name)}${t.adapted ? ` <span class="pill pill--info">adapted</span>` : ''}</div>
            <div class="pick__sub">${esc(t.daysPerWeek)} days/week · ${esc(t.cycleWeeks)}-week cycle${t.character ? ` · ${esc(t.character.slice(0, 110))}…` : ''}</div>
          </div>
        </button>`).join('')}
      </div>
      <p class="cite">The four-day program is the one the book prints, and the one to use if you can train four times a week. The three-day is an adaptation, not a printed template: it keeps every working set and the same weekly volume, but two of its days run to five exercises and the technique work loses its own dedicated day.</p>
      <p class="cite">The advanced blocks are meant to be sequenced: accumulation, then intensification, then a deload and either testing or a meet. Do not jump into intensification cold.</p>
    </div>`,
    onMount(root, close) {
      for (const b of $$('[data-t]', root)) {
        b.onclick = async () => {
          const id = b.dataset.t;
          if (id === cur) { close(); return; }
          // Switching mid-peak throws the block away, and the block is the only
          // thing standing between the lifter and an untapered meet. Worth one
          // extra sentence.
          const inPeak = !!ctx.state.program.peak;
          const yes = await confirmSheet({
            title: `Switch to ${TEMPLATES[id].name}?`,
            message: inPeak
              ? 'You are in the middle of a peaking block for a meet. Switching drops out of it and starts a fresh cycle 1 on the new program. If the meet is still four weeks out or less, a new block will start itself at the end of your first week — but the weeks you have already peaked through do not carry over.'
              : 'Your cycle position resets to cycle 1, week 1, day 1. History is kept.',
            confirmLabel: inPeak ? 'Abandon the peak and switch' : 'Switch',
            danger: inPeak,
          });
          if (!yes) return;
          ctx.store.update((s) => { switchProgram(s, id); });
          close();
          toast(`${TEMPLATES[id].name} started.`, 'good');
        };
      }
    },
  });
}

/**
 * Update maxes: the lifter's own numbers, which easy days and meet attempts are
 * built from.
 *
 * This sheet used to rewrite all three lifts on Save — each stamped `estimated`
 * and dated today, touched or not — and it prefilled a record with no set
 * behind it as "value × 3 @ RPE 9". Opening it to lower one deadlift therefore
 * also demoted a squat tested three days earlier to a guess, which lifted the
 * ceiling off it; and opening it and pressing Save without typing a thing
 * raised a 150 squat to 168. The rules for both now live in program.js
 * (`maxDraftFor`, `applyMaxUpdate`), where they are tested. The sheet's one job
 * is to tell them which lifts the lifter actually changed: any keystroke or
 * pick in a lift's boxes marks it touched, and only touched lifts are saved.
 *
 * Each lift says, before Save, what Save will do with it — including the one
 * distinction that changes what the app prescribes: a single at RPE 10 is saved
 * as a weight you have done, which caps the working max, and anything else as
 * an estimate, which does not. It says so by asking `applyMaxUpdate` itself, on
 * a copy of the maxes, so the line cannot drift from what the save does.
 */
function openMaxes(ctx) {
  const st = ctx.state;
  const units = st.profile.units;
  const draft = {};
  for (const { key } of LIFTS) draft[key] = maxDraftFor(st.maxes[key]);

  // The same reading of the boxes `applyMaxUpdate` makes — a missing RPE is a
  // 10 — except that a rep count has to be a whole number here rather than
  // being rounded, because this is the lifter's chance to see it is wrong.
  const est = (d) => {
    const load = parseNum(d.load);
    const reps = parseNum(d.reps);
    const rpe = parseNum(d.rpe);
    if (!(load > 0) || !Number.isInteger(reps) || reps < 1) return null;
    const v = e1RM(load, reps, rpe == null ? 10 : normalizeRPE(rpe));
    return v ? Math.round(v * 10) / 10 : null;
  };

  const preview = (key) => {
    const copy = { maxes: JSON.parse(JSON.stringify(ctx.state.maxes || {})) };
    return applyMaxUpdate(copy, { [key]: draft[key] }, { today: todayISO() })[0] || null;
  };

  // An estimate whose prefill is already a single at RPE 10 — a tested 150
  // filed as a guess by the old sheet — can only become "a weight you have
  // done" by being saved as one, and retyping a digit so the sheet notices is
  // not something anyone would guess. So it gets a button that says it.
  const singleOnFile = (key) => {
    const rec = ctx.state.maxes[key];
    const d = draft[key];
    return !d.touched && rec?.source === 'estimated' && Number(rec.value) > 0
      && Number(d.reps) === 1 && Number(d.rpe) === 10;
  };

  const status = (key) => {
    const d = draft[key];
    const rec = ctx.state.maxes[key];
    if (!d.touched) {
      if (!(Number(rec?.value) > 0)) return 'Nothing on file yet.';
      const what = { tested: 'tested', entered: 'a weight you have done', estimated: 'an estimate' }[rec.source];
      const bits = [tenth(rec.value), what, rec.date ? fmtDate(rec.date) : null].filter(Boolean).join(', ');
      if (singleOnFile(key)) return `On file: ${bits}. That is a single at RPE 10 — if you did lift it, tap "I lifted this" to save it as a weight you have done.`;
      return `On file: ${bits}. Kept exactly as it is unless you change it.`;
    }
    if (est(d) == null) return 'Needs a weight above zero and a whole number of reps.';
    const p = preview(key);
    if (!p) return 'The same set as the max on file, which is kept as it is.';
    return p.source === 'entered'
      ? `Saves as ${tenth(p.value)}, a weight you have done: it caps what the app works from.`
      : `Saves as ${tenth(p.value)}, an estimate from this set.`;
  };

  sheet({
    title: 'Update maxes',
    body: `<div class="stack">
      <p class="small muted">Easy days and meet attempts are built from these numbers — for six weeks after
      you record them, the app will never prescribe them from anything higher.</p>
      <p class="small muted">Enter your best recent set of each. A 3-5 rep max is the book's preferred
      test — safer than a single and just as good an estimate. Only the lifts you change are saved; a single
      at RPE 10 is saved as a weight you have done.</p>
      ${LIFTS.map(({ key, label }) => `
        <div class="card card--flat">
          <div class="row-between" style="margin-bottom:10px">
            <b class="small">${esc(label)}</b>
            <span class="pill mono" data-est="${key}">${esc(tenth(est(draft[key])))} ${esc(units)}</span>
          </div>
          <div class="row" style="gap:8px">
            <input class="input input--num grow" type="text" inputmode="decimal" value="${esc(draft[key].load)}" placeholder="weight"
              aria-label="${esc(label)} weight in ${esc(units)}" data-m="${key}" data-f="load">
            <input class="input input--num" style="flex:0 0 56px" type="text" inputmode="numeric" value="${esc(draft[key].reps)}"
              aria-label="${esc(label)} reps" data-m="${key}" data-f="reps">
            <select class="select" style="flex:0 0 108px;padding-right:26px" aria-label="${esc(label)} RPE" data-m="${key}" data-f="rpe">
              ${[10, 9.5, 9, 8.5, 8, 7.5, 7].map((r) => `<option value="${r}" ${Number(draft[key].rpe) === r ? 'selected' : ''}>RPE ${r}</option>`).join('')}
            </select>
          </div>
          <div class="tiny dim" style="margin-top:8px" data-status="${key}">${esc(status(key))}</div>
          ${singleOnFile(key) ? `<button class="btn btn--ghost btn--block" style="margin-top:8px" data-lifted="${key}">I lifted this</button>` : ''}
        </div>`).join('')}
      <div data-err></div>
      <button class="btn btn--primary btn--block" data-save>Save</button>
    </div>`,
    onMount(root, close) {
      const errEl = $('[data-err]', root);
      const repaint = (key) => {
        const pill = $(`[data-est="${key}"]`, root);
        if (pill) pill.textContent = `${tenth(est(draft[key]))} ${units}`;
        const line = $(`[data-status="${key}"]`, root);
        if (line) line.textContent = status(key);
      };
      for (const el of $$('[data-m]', root)) {
        const h = () => {
          const d = draft[el.dataset.m];
          d[el.dataset.f] = el.value;
          d.touched = true;
          errEl.innerHTML = '';
          repaint(el.dataset.m);
        };
        if (el.tagName === 'SELECT') el.onchange = h; else el.oninput = h;
      }
      for (const b of $$('[data-lifted]', root)) {
        b.onclick = () => {
          draft[b.dataset.lifted].touched = true;
          b.remove();
          repaint(b.dataset.lifted);
        };
      }
      $('[data-save]', root).onclick = () => {
        const problems = LIFTS
          .filter(({ key }) => draft[key].touched && est(draft[key]) == null)
          .map(({ label }) => `${label}: enter a weight above zero and a whole number of reps, or close without saving.`);
        if (problems.length) {
          errEl.innerHTML = `<div class="insight insight--bad"><div>${problems.map(esc).join('<br>')}</div></div>`;
          return;
        }
        if (!LIFTS.some(({ key }) => draft[key].touched)) { close(); toast('Nothing changed.'); return; }

        let changed = [];
        ctx.store.update((s) => { changed = applyMaxUpdate(s, draft, { today: todayISO() }); });
        close();
        if (!changed.length) { toast('Nothing changed.'); return; }
        const said = changed.map((c) => `${LIFTS.find((l) => l.key === c.lift)?.label || c.lift} ${tenth(c.value)}`);
        toast(`${said.join(', ')} saved.`, 'good');
      };
    },
  });
}

/* ---- cloud sync -------------------------------------------------------- */

/**
 * Rendered on its own so the status line can repaint on every sync event
 * without redrawing the whole settings screen (and stealing input focus).
 */
function syncCard(st) {
  const c = st.sync;
  const pending = c.queue.length;

  if (!c.enabled) {
    return `<div class="stack-sm">
      <p class="small muted">Push every finished session to your own Google Sheet — a table you can
      chart, plus a full backup that restores this app onto a new phone. Optionally posts each
      session to a Discord channel.</p>
      <button class="btn btn--primary btn--block" data-act="syncsetup">Set up cloud sync</button>
      <p class="cite">You will need the web app URL and token from the sheet's script. Setup notes are
      in <span class="mono">server/appsscript/README.md</span>.</p>
    </div>`;
  }

  const status = c.syncing ? { tone: null, text: 'Syncing…' }
    : pending && c.lastError ? { tone: 'bad', text: `${pending} waiting — ${c.lastError}` }
    : pending ? { tone: 'warn', text: `${pending} session${pending === 1 ? '' : 's'} waiting to upload` }
    : c.lastError ? { tone: 'bad', text: c.lastError }
    : c.lastSyncAt ? { tone: 'good', text: `Synced ${relTime(c.lastSyncAt)}` }
    : { tone: 'warn', text: 'Never synced yet' };

  return `<div class="stack-sm">
    <div class="kv">
      <span class="kv__k grow">Status</span>
      <span class="kv__v" style="${status.tone ? `color:var(--${status.tone});` : ''}text-align:right;max-width:60%">${esc(status.text)}</span>
    </div>
    ${/^https:\/\//.test(c.lastResult?.sheetUrl || '') ? `<a class="btn btn--ghost btn--block" href="${esc(c.lastResult.sheetUrl)}" target="_blank" rel="noopener">${icon('progress')} Open the sheet</a>` : ''}
    <a class="btn btn--ghost btn--block" href="dash.html" target="_blank" rel="noopener">${icon('trend')} Open the public dashboard</a>
    <button class="btn btn--ghost btn--block" data-act="syncnow" ${c.syncing ? 'disabled' : ''}>${icon('upload')} ${pending ? `Sync ${pending} now` : 'Re-sync everything'}</button>
    <button class="btn btn--ghost btn--block" data-act="synctest">${icon('check')} Test the connection</button>
    <button class="btn btn--ghost btn--block" data-act="syncrestore">${icon('download')} Restore from the sheet</button>
    <button class="btn btn--ghost btn--block" data-act="syncsetup">Change URL or token</button>
    <p class="cite">Sessions upload when you finish one, and any that were queued go up next time you
    open the app with signal. Logging never waits for the network.</p>
  </div>`;
}

function relTime(iso) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return fmtDate(iso.slice(0, 10));
}

/** What a connection test found, as [tone, sentence]. */
function testMessage(res) {
  if (!res.ok) return ['warn', res.error];
  if (res.stale) {
    // The commonest confusing state: the app was updated, the script in the
    // Apps Script editor was not, so newer features quietly do nothing.
    return ['warn', `Connected, but the sheet is running an older version of the script `
      + `(v${res.scriptVersion}; this app expects v${sync.EXPECTED_SCRIPT_VERSION}). `
      + `Re-paste Code.gs in the Apps Script editor and redeploy as a new version, or newer features `
      + `will silently do nothing.`];
  }
  return ['good', `Connected (script v${res.scriptVersion}). Discord ${res.discord ? 'is set up' : 'is not set up yet'}; `
    + `weight channel ${res.weightDiscord ? 'is set up' : 'is not set up yet (add DISCORD_WEIGHT_WEBHOOK_URL to the script)'}; `
    + `public dashboard ${res.publish ? 'is set up' : 'is not set up yet'}; `
    + `coach ${res.coach ? 'is set up' : 'is not set up yet (add ANTHROPIC_API_KEY to the script)'}; `
    + `book library ${res.library?.length ? `has ${res.library.length} ${res.library.length === 1 ? 'book' : 'books'}` : 'is empty'}.`];
}

function openSyncSetup(ctx) {
  const c = ctx.state.sync;
  sheet({
    title: 'Cloud sync',
    body: `<div class="stack">
      <p class="small muted">Both of these come from the Apps Script you deployed on your sheet.
      Setup notes live in <span class="mono">server/appsscript/README.md</span>.</p>
      <div class="field">
        <div class="field__label">Web app URL</div>
        <input class="input mono" data-endpoint type="url" inputmode="url" autocapitalize="off"
          spellcheck="false" placeholder="https://script.google.com/macros/s/…/exec"
          value="${esc(c.endpoint || '')}">
        <div class="field__hint">Must end in <span class="mono">/exec</span>.</div>
      </div>
      <div class="field">
        <div class="field__label">Token</div>
        <input class="input mono" data-token type="text" autocapitalize="off" spellcheck="false"
          placeholder="the SYNC_TOKEN script property" value="${esc(c.token || '')}">
        <div class="field__hint">Stays on this device. Backups carry neither the URL nor the token, and restoring one never changes them.</div>
      </div>
      <div data-result></div>
      <button class="btn btn--ghost btn--block" data-test>Test the connection</button>
      <button class="btn btn--primary btn--block" data-save>${c.enabled ? 'Save' : 'Turn on sync'}</button>
      ${c.enabled ? '<button class="btn btn--danger btn--block" data-off>Turn sync off</button>' : ''}
    </div>`,
    onMount(root, close) {
      const endpointEl = $('[data-endpoint]', root);
      const tokenEl = $('[data-token]', root);
      const resultEl = $('[data-result]', root);
      const show = (kind, text) => {
        resultEl.innerHTML = `<div class="insight insight--${kind}"><div>${esc(text)}</div></div>`;
      };
      const read = () => ({ endpoint: endpointEl.value, token: tokenEl.value });

      $('[data-test]', root).onclick = async (ev) => {
        const btn = ev.currentTarget;
        sync.configure(read());
        btn.disabled = true; btn.textContent = 'Testing…';
        const res = await sync.test();
        btn.disabled = false; btn.textContent = 'Test the connection';
        const [kind, text] = testMessage(res);
        show(kind, text);
      };

      $('[data-save]', root).onclick = () => {
        const { endpoint, token } = read();
        if (!sync.isValidEndpoint(endpoint)) {
          show('warn', 'That does not look like an Apps Script web app URL ending in /exec.');
          return;
        }
        if (!token.trim()) { show('warn', 'The token cannot be empty.'); return; }
        const first = !ctx.state.sync.enabled;
        sync.configure({ endpoint, token, enabled: true });
        const n = first ? sync.enqueueAll() : ctx.state.sync.queue.length;
        close();
        ctx.refresh();
        toast(first && n ? `Sync on — uploading ${n} session${n === 1 ? '' : 's'}.` : 'Sync settings saved.', 'good');
        sync.flush({ force: true, reason: 'configured' });
      };

      $('[data-off]', root)?.addEventListener('click', () => {
        sync.configure({ enabled: false });
        close();
        ctx.refresh();
        toast('Sync off. Nothing new will be uploaded.');
      });
    },
  });
}

async function doSyncNow(ctx) {
  if (!sync.pendingCount()) sync.enqueueAll();
  toast('Syncing…');
  const res = await sync.flush({ force: true, reason: 'manual' });
  if (res.ok) toast(`Synced ${res.pushed ?? 0} session${res.pushed === 1 ? '' : 's'}.`, 'good');
  else if (res.skipped === 'offline') toast('No connection — it will go up automatically.', 'warn', 4000);
  else toast(res.error || 'Sync failed.', 'bad', 5000);
}

async function doSyncRestore(ctx) {
  toast('Fetching the latest snapshot…');
  const got = await sync.pullLatest();
  if (!got.ok) { toast(got.error, 'bad', 5000); return; }

  const yes = await confirmSheet({
    title: 'Restore from the sheet?',
    message: `The snapshot holds ${got.sessions ?? '?'} session${got.sessions === 1 ? '' : 's'}`
      + `${got.savedAt ? `, saved ${relTime(got.savedAt)}` : ''}. This replaces everything currently `
      + 'in the app — program, history and settings.',
    confirmLabel: 'Restore', danger: true,
  });
  if (!yes) return;

  // importJSON keeps this phone's own URL and token, so sync carries on as it was.
  const res = ctx.store.importJSON(got.text);
  if (!res.ok) { toast(res.error, 'bad', 5000); return; }
  toast(`Restored ${res.summary.sessions} session${res.summary.sessions === 1 ? '' : 's'}.`, 'good');
  ctx.go('today');
}

/* ---- backup ----------------------------------------------------------- */

function doExport(ctx) {
  const text = ctx.store.exportJSON();
  const name = ctx.store.exportFilename();
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  ctx.store.update((s) => { s.settings.lastBackupAt = new Date().toISOString(); }, { silent: true });
  toast('Backup saved.', 'good');
}

function doImport(ctx) {
  restoreSheet({
    store: ctx.store,
    warning: 'This replaces everything currently in the app — your program, history and settings. '
      + 'Export what you have first if you are not sure.',
    onRestored: () => ctx.go('today'),
  });
}

/* ---- mount ----------------------------------------------------------- */

let unsubSync = null;

function mount(root, ctx) {
  const st = ctx.state;

  $$('[data-units]', root).forEach((b) => b.onclick = async () => {
    const to = b.dataset.units;
    if (to === st.profile.units) return;
    const yes = await confirmSheet({
      title: `Switch to ${to === 'kg' ? 'kilograms' : 'pounds'}?`,
      message: 'Your maxes, bar and plates convert. Sets you already logged keep the numbers they were recorded with, so old and new entries will be in different units.',
      confirmLabel: 'Switch',
    });
    if (!yes) return;
    ctx.store.update((s) => { convertUnits(s, to); });
    toast('Units switched.');
  });

  const pubname = $('[data-pubname]', root);
  if (pubname) pubname.onchange = () => {
    const name = pubname.value.trim().slice(0, 40);
    if (name === (ctx.state.profile.name || '')) return;
    ctx.store.update((s) => { s.profile.name = name; });
    if (sync.isConfigured()) sync.flush({ force: true, reason: 'settings' });
    toast(name ? `Public pages will say ${name.split(/\s+/)[0]}.` : 'Public pages will show no name.');
  };

  const bar = $('[data-bar]', root);
  if (bar) bar.onchange = () => ctx.store.update((s) => { s.profile.barWeight = parseNum(bar.value) || s.profile.barWeight; });

  $$('[data-plate]', root).forEach((b) => b.onclick = () => {
    const pl = Number(b.dataset.plate);
    ctx.store.update((s) => {
      const has = s.profile.plates.includes(pl);
      s.profile.plates = (has ? s.profile.plates.filter((x) => x !== pl) : [...s.profile.plates, pl]).sort((a, c) => c - a);
    });
  });

  $$('[data-toggle]', root).forEach((b) => b.onclick = () => {
    const k = b.dataset.toggle;
    ctx.store.update((s) => { s.settings[k] = !s.settings[k]; });
    ctx.timer.setPrefs({ beep: ctx.state.settings.restBeep, vibrate: ctx.state.settings.restVibrate });
    // The dashboard only changes when a push publishes it, so push now rather
    // than leave the old answer up until the next session.
    if (k === 'publicBodyweight' && sync.isConfigured()) sync.flush({ force: true, reason: 'settings' });
  });

  $$('[data-theme]', root).forEach((b) => b.onclick = () => {
    ctx.store.update((s) => { s.profile.theme = b.dataset.theme; });
  });

  const acts = {
    exercises: () => openExercises(ctx),
    loading: () => openLoading(ctx),
    emphasis: () => openEmphasis(ctx),
    switch: () => openSwitch(ctx),
    maxes: () => openMaxes(ctx),
    export: () => doExport(ctx),
    import: () => doImport(ctx),
    syncsetup: () => openSyncSetup(ctx),
    syncnow: () => doSyncNow(ctx),
    syncrestore: () => doSyncRestore(ctx),
    synctest: async () => {
      toast('Testing the connection…');
      const [kind, text] = testMessage(await sync.test());
      toast(text, kind === 'good' ? 'good' : 'bad', 8000);
    },
    install: async () => { await promptInstall(); ctx.refresh(); },
    reset: async () => {
      const yes = await confirmSheet({
        title: 'Erase everything?',
        message: 'Your program, every logged session, your maxes, your settings and your progress photos. This cannot be undone and there is no copy anywhere else.',
        confirmLabel: 'Erase it all', danger: true,
      });
      if (!yes) return;
      const sure = await confirmSheet({
        title: 'Really?',
        message: 'Last chance. Export a backup instead if there is any doubt.',
        confirmLabel: 'Yes, erase', danger: true,
      });
      if (!sure) return;
      // The progress photos live in their own store (photos.js), so they go too.
      await clearPhotos();
      ctx.store.resetAll();
      location.hash = '#/today';
      location.reload();
    },
  };
  const bindActs = (scope) => $$('[data-act]', scope).forEach((b) => b.onclick = () => acts[b.dataset.act]?.());
  bindActs(root);

  // The sync panel repaints on its own so a status change mid-upload does not
  // redraw the whole screen — which would drop focus out of any open input.
  unsubSync?.();
  const panel = $('[data-syncpanel]', root);
  if (panel) {
    unsubSync = sync.subscribe(() => {
      if (!panel.isConnected) { unsubSync?.(); unsubSync = null; return; }
      panel.innerHTML = syncCard(ctx.state);
      bindActs(panel);
    });
  }
}

export default { id: 'settings', render: view, mount };
