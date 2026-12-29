/* ==========================================================================
   rewindpage.js — the public Rewind, for friends (rewind.html)
   --------------------------------------------------------------------------
   Reads the Rewind the training app published in data/stats.json and draws
   it with the same cards the app uses. The year comes from the link
   (rewind.html#2026); without one, the newest year published.
   ========================================================================== */

import { rewindHTML, mountRewind } from './rewindcards.js';

const app = document.getElementById('app');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function empty(title, text) {
  app.innerHTML = `<div class="rw rw--public"><div class="rw-empty"><div class="rw-txt">
    <h2>${esc(title)}</h2><p class="rw-lead">${esc(text)}</p></div></div></div>`;
}

let DATA = null;
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

function draw() {
  const all = DATA?.rewind && typeof DATA.rewind === 'object' ? DATA.rewind : {};
  const years = Object.keys(all).map(Number).filter((y) => y > 0).sort((a, b) => b - a);
  if (!years.length) return empty('No Rewind yet', 'It shows up here after the training app next syncs.');
  const want = Number(location.hash.replace('#', ''));
  const year = years.includes(want) ? want : years[0];
  const d = all[year];
  if (!d || d.v !== 1 || !Array.isArray(d.tests) || !d.lifts) return empty('No Rewind yet', 'It shows up here after the training app next syncs.');
  document.title = `${d.name ? `${d.name}’s ` : ''}${year} Rewind`;
  app.innerHTML = rewindHTML(d, { mode: 'public' });
  mountRewind(app.querySelector('.rw'), d);
}

try {
  const res = await fetch(`./data/stats.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  DATA = await res.json();
  draw();
  addEventListener('hashchange', draw);
} catch (err) {
  empty('Nothing to show yet', `The training log could not be read (${err.message}).`);
}
