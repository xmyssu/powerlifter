/* ==========================================================================
   app.js — shell, routing, and the glue between store and views
   ========================================================================== */

import * as store from './store.js';
import { $, icon, render, toast, esc, THEMES } from './ui.js';
import * as timer from './timer.js';
import * as sync from './sync.js';
import { reviewStalls, syncSuggestedLoads } from './program.js';

import onboarding from './views/onboarding.js';
import today from './views/today.js';
import session from './views/session.js';
import progress from './views/progress.js';
import coachview from './views/coachview.js';
import askview from './views/askview.js';
import reference from './views/reference.js';
import settings from './views/settings.js';
import rewind from './views/rewind.js';

const VIEWS = { onboarding, today, session, progress, ask: askview, coach: coachview, reference, settings, rewind };

const TABS = [
  { id: 'today',     label: 'Today',    ico: 'today' },
  { id: 'progress',  label: 'Progress', ico: 'progress' },
  { id: 'ask',       label: 'Ask',      ico: 'chat' },
  { id: 'coach',     label: 'Coach',    ico: 'coach' },
  { id: 'reference', label: 'Library',  ico: 'book' },
  { id: 'settings',  label: 'Settings', ico: 'settings' },
];

const APP_VERSION = '1.20.0';

/* ---- routing ---------------------------------------------------------- */

let current = null;
let params = {};
/** The page last drawn, route plus params, so a redraw can tell "same page" from "new page". */
let drawnPage = null;

function parseHash() {
  const h = (location.hash || '').replace(/^#\/?/, '');
  const [route, query] = h.split('?');
  const p = {};
  if (query) for (const [k, v] of new URLSearchParams(query)) p[k] = v;
  return { route: route || 'today', params: p };
}

export function go(route, p = {}) {
  const q = new URLSearchParams(p).toString();
  location.hash = `#/${route}${q ? `?${q}` : ''}`;
}

const ctx = {
  go,
  get state() { return store.getState(); },
  get params() { return params; },
  refresh: () => draw(),
  store,
  timer,
};

function resolveRoute() {
  const st = store.getState();
  const { route, params: p } = parseHash();
  params = p;

  // Onboarding gates everything until there is a program to run.
  if (!st.onboarded || !st.program) return 'onboarding';
  if (!VIEWS[route]) return 'today';
  return route;
}

function draw() {
  const st = store.getState();
  const name = resolveRoute();
  const view = VIEWS[name];
  current = name;

  applyTheme(themeFor(st));
  document.body.dataset.view = name;
  document.body.dataset.keepAwake = st.settings.keepAwake && name === 'session' ? 'on' : 'off';

  const root = $('#view');
  render(root, view.render(ctx));
  view.mount?.(root, ctx);

  drawTabs(name, st);
  // Only a new page starts at the top. Most redraws come from a tap on this
  // page (logging a set, a toggle), and render() has kept the reader where
  // they were; jumping to the top there threw them off what they just touched.
  const page = `${name}?${new URLSearchParams(params)}`;
  if (page !== drawnPage) window.scrollTo({ top: 0 });
  drawnPage = page;
}

function drawTabs(activeName, st) {
  const bar = $('#tabbar');
  const hidden = activeName === 'onboarding' || activeName === 'session' || activeName === 'rewind';
  bar.hidden = hidden;
  document.documentElement.style.setProperty('--tabbar-h', hidden ? '0px' : '60px');
  if (hidden) { bar.innerHTML = ''; return; }

  bar.innerHTML = TABS.map((t) => `
    <button class="tabbar__btn" data-tab="${t.id}" ${t.id === activeName ? 'aria-current="page"' : ''}>
      ${icon(t.ico)}<span>${t.label}</span>
    </button>`).join('');

  for (const btn of bar.querySelectorAll('[data-tab]')) {
    btn.onclick = () => go(btn.dataset.tab);
  }
}

function themeFor(st) {
  const pref = st.profile.theme;
  if (THEMES.some((t) => t.id === pref)) return pref;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

let appliedTheme = null;
/** Set the theme, and the colour the phone paints its own bars and form controls in to match. */
function applyTheme(id) {
  if (id === appliedTheme) return;
  appliedTheme = id;
  const root = document.documentElement;
  root.dataset.theme = id;
  root.style.colorScheme = THEMES.find((t) => t.id === id)?.light ? 'light' : 'dark';
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  if (bg) for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute('content', bg);
}

/* ---- lifecycle -------------------------------------------------------- */

// A move to another page is also the moment a downloaded update is taken up.
window.addEventListener('hashchange', () => { if (!applyUpdate()) draw(); });
store.subscribe(() => {
  // Views re-render themselves after their own mutations; this catches
  // changes made from anywhere else (imports, resets, other tabs).
  if (current) draw();
});

document.addEventListener('store:writefail', () => {
  toast('Could not save — your device storage may be full.', 'bad', 6000);
});

window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
  if (store.getState().profile.theme === 'auto') draw();
});

// A phone brings the app back from the background rather than opening it
// fresh, so a page drawn at the gym is still the page on screen hours later.
// With a session open, draw it again on the way back: Today and the session
// screen read the clock to ask about a session left open since its last set.
// Not over a sheet or a box being typed in, for the reason `safeToReload` gives.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !current || !store.getState().activeSessionId) return;
  if (safeToReload()) draw();
});

// keep another tab of the app in sync
window.addEventListener('storage', (e) => {
  if (e.key === 'plv2:state') { location.reload(); }
});

/* ---- install prompt (Android/desktop; iOS uses Share > Add to Home) --- */

// This has to be declared before the first draw(), not after it. The settings
// view calls canInstall() while rendering, so booting straight onto #/settings —
// a plain reload with that tab open — read `installEvent` inside its temporal
// dead zone, threw, and left the whole app blank.
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
});
export function canInstall() { return !!installEvent; }
export async function promptInstall() {
  if (!installEvent) return false;
  installEvent.prompt();
  const { outcome } = await installEvent.userChoice;
  installEvent = null;
  return outcome === 'accepted';
}

/* ---- boot ------------------------------------------------------------- */

store.update((s) => {
  s.meta.lastOpenedAt = new Date().toISOString();
  s.meta.appVersion = APP_VERSION;
  // Stall marks made under the old rules — an accessory "stalled" for being
  // lighter than a prescription it no longer has — are re-read under the
  // current ones before anything is drawn from them. Once per program.
  reviewStalls(s);
  // A session started on an older version, or before a swap, may hold a
  // variation weight its card no longer suggests. See `syncSuggestedLoads`.
  const active = s.sessions.find((x) => x.id === s.activeSessionId && x.status === 'active');
  if (active) syncSuggestedLoads(s, active);
}, { silent: true });

timer.setPrefs({
  beep: store.getState().settings.restBeep,
  vibrate: store.getState().settings.restVibrate,
});

store.requestPersistence();
sync.watch();

// The app decides where a page starts (`draw`: a new page at the top, a redraw
// where it was). Left on 'auto', the browser has its own say after the first
// draw: a refresh put the page back at its old scroll offset once loading
// finished, so a refresh begun a little way down the page — or mid-way through
// a pull-to-refresh — came back sitting below the top until it was scrolled.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

if (!location.hash) location.hash = '#/today';
draw();

/* ---- service worker --------------------------------------------------- */

// A new version installs in the background and takes over at once (sw.js:
// skipWaiting + claim), but this page is still running the code it opened
// with. Rather than asking for a reopen, the page reloads itself onto the new
// code at the first moment it costs nothing: straight away if it has not been
// touched since it was opened or brought back, otherwise on the next move to
// another page or the next time it goes to the background. Never while a box
// is being typed in or a sheet is open: a typed load is saved when the box is
// left, not before. Logged sets are saved the moment they are logged and the
// rest timer keeps its start time in storage, so a reload loses neither.
const UPDATED_FLAG = 'plv2:updated';
let updateReady = false;
let touched = false;
let reloading = false;
let registration = null;
let lastUpdateCheck = 0;

function safeToReload() {
  const a = document.activeElement;
  const typing = !!a && (a.matches('input, textarea, select') || a.isContentEditable);
  return !typing && !document.querySelector('.sheet');
}

/** Reload onto the downloaded version if there is one and now is safe. True if it did. */
function applyUpdate() {
  if (!updateReady || reloading || !safeToReload()) return false;
  reloading = true;
  try { sessionStorage.setItem(UPDATED_FLAG, '1'); } catch (e) { /* the note after is a bonus */ }
  location.reload();
  return true;
}

/** Ask for a newer sw.js. A phone keeps the app open in the background for days, and
 *  the browser only checks by itself when the app is launched from cold. */
function checkForUpdate() {
  if (!registration || Date.now() - lastUpdateCheck < 60_000) return;
  lastUpdateCheck = Date.now();
  registration.update().catch(() => { /* offline: next time */ });
}

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // The very first install also takes control (claim); only a worker replacing
  // one that was already running brings new code.
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }
    updateReady = true;
    if (!touched) applyUpdate();
  });

  addEventListener('pointerdown', () => { touched = true; }, { capture: true, passive: true });
  addEventListener('keydown', () => { touched = true; }, { capture: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { applyUpdate(); return; }
    touched = false;
    if (updateReady) applyUpdate();
    else checkForUpdate();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      registration = reg;
      lastUpdateCheck = Date.now();   // registering checks once by itself
    }).catch(() => { /* offline support is a bonus, not a requirement */ });
  });
}

// Say so once after a self-reload, so a changed screen is not a mystery.
try {
  if (sessionStorage.getItem(UPDATED_FLAG)) {
    sessionStorage.removeItem(UPDATED_FLAG);
    toast(`Updated to version ${APP_VERSION}.`, 'good', 3000);
  }
} catch (e) { /* no sessionStorage, no note */ }

export { APP_VERSION };
