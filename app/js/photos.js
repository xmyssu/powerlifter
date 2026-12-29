/* ==========================================================================
   photos.js — progress photos, kept on this phone and nowhere else
   --------------------------------------------------------------------------
   A photo is the one record in the app that is worth nothing to anyone but
   the lifter and a great deal to everyone else, so it never leaves the device:
   not in the sync, not in a backup file, not in the public snapshot. That is
   also why it is not in the state in localStorage at all. It lives in
   IndexedDB (database `plv2-photos`), which holds pictures without the size
   limit and the text encoding localStorage would put on them, and which
   "Erase everything" clears with the rest (views/settings.js).

   Each photo is shrunk once, on the way in, to 1600 px on its long side as a
   JPEG, plus a small thumbnail for the grid. Redrawing it through a canvas
   also drops everything a camera writes into the file besides the picture,
   the location among it, so a copy saved back out carries none of that.

   One photo per pose per day: front, side and back. A second front photo on
   the same day replaces the first, which is what retaking one means.

   The helpers at the top are pure and run under node; everything that touches
   IndexedDB, a canvas or an image is browser-only and says so.
   ========================================================================== */

export const POSES = [
  { id: 'front', label: 'Front' },
  { id: 'side', label: 'Side' },
  { id: 'back', label: 'Back' },
];

/** How often photos are worth taking: about once a month shows a change a week cannot. */
export const PHOTO_EVERY_DAYS = 28;

/** Long side of the stored photo, and of its thumbnail, in pixels. */
const FULL_PX = 1600;
const THUMB_PX = 360;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dayNum = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);

/** The key a photo is stored under: one per pose per day. */
export const photoId = (date, pose) => `ph_${date}_${pose}`;

/**
 * Photos grouped by day, newest day first, each day with its poses in order:
 * [{ date, poses: { front, side, back }, count }].
 */
export function photoDays(photos) {
  const days = new Map();
  for (const p of photos || []) {
    if (!p || !ISO.test(p.date) || !POSES.some((x) => x.id === p.pose)) continue;
    if (!days.has(p.date)) days.set(p.date, { date: p.date, poses: {}, count: 0 });
    const d = days.get(p.date);
    if (!d.poses[p.pose]) d.count++;
    d.poses[p.pose] = p;
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
}

/** Whole days since the newest photo, or null with none. */
export function daysSincePhotos(photos, today) {
  const days = photoDays(photos);
  if (!days.length || !ISO.test(today || '')) return null;
  return dayNum(today) - dayNum(days[0].date);
}

/** The two days to compare for a pose by default: its first and its latest. Null under two. */
export function comparePair(photos, pose) {
  const days = photoDays(photos).filter((d) => d.poses[pose]);
  if (days.length < 2) return null;
  return { from: days[days.length - 1].date, to: days[0].date };
}

/* ---- storage (browser only) ------------------------------------------- */

const DB = 'plv2-photos';
const STORE = 'photos';
let opening = null;

function open() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('This browser cannot store photos.')); return; }
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' }).createIndex('date', 'date');
    };
    req.onsuccess = () => {
      const db = req.result;
      // Another tab upgrading the database asks this one to let go.
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error || new Error('The photo store would not open.'));
    req.onblocked = () => reject(new Error('The photo store is busy in another tab.'));
  });
  opening.catch(() => { opening = null; });
  return opening;
}

/** Run one transaction; resolves with what `work` returns once it has committed. */
async function run(mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    let out;
    const fail = (e) => reject(e?.name === 'QuotaExceededError'
      ? new Error('There is no room left on this phone for more photos.')
      : e || new Error('The photo store refused that.'));
    t.oncomplete = () => resolve(out);
    t.onerror = (ev) => fail(ev.target?.error || t.error);
    t.onabort = () => fail(t.error);
    out = work(t.objectStore(STORE));
  });
}

/** Every photo, oldest day first. The pictures come back as Blobs, which stay on disk until one is drawn. */
export async function listPhotos() {
  let req;
  await run('readonly', (os) => { req = os.getAll(); });
  return (req.result || []).filter((p) => p && ISO.test(p.date)).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Store photos (records from `preparePhoto` plus date and pose), replacing any of the same day and pose. */
export async function savePhotos(records) {
  const now = new Date().toISOString();
  await run('readwrite', (os) => {
    for (const r of records) os.put({ ...r, id: photoId(r.date, r.pose), createdAt: r.createdAt || now });
  });
  return records.length;
}

export async function deletePhoto(id) {
  await run('readwrite', (os) => { os.delete(id); });
}

/** Every photo gone, for "Erase everything". Never throws: with no store there is nothing to erase. */
export async function clearPhotos() {
  try { await run('readwrite', (os) => { os.clear(); }); } catch (e) { /* nothing stored */ }
}

/* ---- pictures (browser only) ------------------------------------------ */

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That file could not be opened as a picture.'));
    img.src = url;
  });
}

function toJpeg(img, maxPx, quality) {
  const w0 = img.naturalWidth, h0 = img.naturalHeight;
  const scale = Math.min(1, maxPx / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, w, h);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    // Safari on a phone is slow to hand canvas memory back, and three
    // pictures in a row can run it out; an emptied canvas gives it back now.
    canvas.width = canvas.height = 0;
    if (blob) resolve({ blob, w, h }); else reject(new Error('That picture could not be shrunk.'));
  }, 'image/jpeg', quality));
}

/**
 * A picked file as a photo to store: the picture at 1600 px and a thumbnail,
 * both JPEG, both redrawn so nothing but the picture survives. The browser
 * turns the picture upright from its camera tag as it draws it.
 */
export async function preparePhoto(file) {
  if (!file || !/^image\//.test(file.type || 'image/')) throw new Error('That is not a picture.');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const full = await toJpeg(img, FULL_PX, 0.85);
    const thumb = await toJpeg(img, THUMB_PX, 0.8);
    return { blob: full.blob, thumb: thumb.blob, w: full.w, h: full.h, type: 'image/jpeg' };
  } finally {
    URL.revokeObjectURL(url);
  }
}
