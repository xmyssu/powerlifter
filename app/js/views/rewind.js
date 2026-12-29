/* ==========================================================================
   views/rewind.js — the year in nine cards, and a way to send it to friends
   --------------------------------------------------------------------------
   Drawn from the full log on the phone (`rewindFor`). Friends open the same
   cards at rewind.html, which reads the copy the last sync published in
   data/stats.json — so "Share with friends" sends a link and pushes a sync,
   and a phone with no public dashboard set up can still share the year as
   text.
   ========================================================================== */

import { rewindFor, rewindYears } from '../rewind.js';
import { rewindHTML, mountRewind, rewindText } from '../rewindcards.js';
import * as sync from '../sync.js';

/** Where the story was left, so a redraw from a sync does not throw the reader back to the cover. */
let place = { year: null, idx: 0 };
let memo = { state: null, year: null, data: null };

function yearOf(ctx) {
  const years = rewindYears(ctx.state);
  const want = Number(ctx.params.y);
  return years.includes(want) ? want : years[0] ?? null;
}

function dataFor(ctx, year) {
  if (memo.state !== ctx.state || memo.year !== year) {
    memo = { state: ctx.state, year, data: year ? rewindFor(ctx.state, { year }) : null };
  }
  return memo.data;
}

/** The public page for a year, on this same site. */
export function rewindURL(year) {
  try {
    return new URL(`rewind.html#${year}`, String(location.href).split('#')[0]).href;
  } catch (e) {
    return null;
  }
}

function render(ctx) {
  const year = yearOf(ctx);
  const d = dataFor(ctx, year);
  if (!d) {
    return `<div class="rw rw--app"><div class="rw-slide rw-red"><div class="rw-in"><div class="rw-txt">
      <h2>Nothing to rewind yet</h2>
      <p class="rw-lead">Finish a few sessions and your year starts adding itself up here.</p>
      <p><button class="rw-btn" type="button" data-rw-close>Close</button></p>
    </div></div></div></div>`;
  }
  return rewindHTML(d, { mode: 'app', share: true });
}

function close(ctx) {
  ctx.go(ctx.params.from === 'today' ? 'today' : 'progress');
}

/** Say something under the buttons, as text. */
function say(el, msg) { if (el) el.textContent = msg; }

async function copy(text, el) {
  try {
    await navigator.clipboard.writeText(text);
    say(el, 'Copied. Paste it anywhere.');
    return true;
  } catch (e) {
    say(el, text);
    return false;
  }
}

async function share(ctx, d, el) {
  // A link is only worth sending if this phone publishes a page for it to open.
  const linked = sync.isConfigured();
  const url = linked ? rewindURL(d.year) : null;
  // Send the newest numbers up with it. Not awaited: the share sheet has to
  // open from the tap itself, and a friend opens the link minutes later anyway.
  if (linked) sync.flush({ force: true, reason: 'rewind' });
  const text = rewindText(d);
  const after = linked
    ? 'Sent. Your friends’ page updates a minute or two after each sync, and one has just started.'
    : 'Sharing as text: a link friends can open needs sync with the public dashboard, in Settings.';
  if (navigator.share) {
    try {
      await navigator.share({ title: `${d.year} Rewind`, text, ...(url ? { url } : {}) });
      say(el, after);
      return;
    } catch (e) {
      if (e?.name === 'AbortError') return;
    }
  }
  if (await copy(url ? `${text} ${url}` : text, el)) say(el, `${url ? 'Link copied.' : 'Copied.'} ${after}`);
}

function mount(root, ctx) {
  const year = yearOf(ctx);
  const d = dataFor(ctx, year);
  const el = root.querySelector('.rw');
  if (!d) {
    root.querySelector('[data-rw-close]')?.addEventListener('click', () => close(ctx));
    return;
  }
  if (place.year !== year) place = { year, idx: 0 };
  mountRewind(el, d, {
    start: place.idx,
    onIndex: (i) => { place.idx = i; },
    onClose: () => { place = { year: null, idx: 0 }; close(ctx); },
    onShare: (status) => share(ctx, d, status),
    onCopy: (status) => copy(rewindText(d), status),
  });
}

export default { id: 'rewind', render, mount };
