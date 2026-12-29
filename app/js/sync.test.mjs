/* ==========================================================================
   sync.test.mjs — what the cloud sync layer actually puts on the wire.
   Run: node js/sync.test.mjs
   No framework; exits non-zero on failure.

   The point of these is the payload contract. The Apps Script on the other end
   keys rows off `key`, charts off the `*Kg` columns and dedupes Discord posts
   off `sessionId`, so a silent change to any of those breaks a sheet that is
   already full of history. Also pinned here: the token never leaves the device,
   and a failed push keeps its sessions queued instead of dropping them.
   ========================================================================== */

// --- browser shims ------------------------------------------------------
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
};
globalThis.document = { dispatchEvent() {}, addEventListener() {}, visibilityState: 'visible' };
globalThis.window = { addEventListener() {} };
// The Discord card links to the dashboard, derived from the page URL rather than
// configured, so the module needs a location to derive it from.
Object.defineProperty(globalThis, 'location', {
  value: { href: 'https://xmyssu.github.io/powerlifter/#/today', origin: 'https://xmyssu.github.io' },
  writable: true, configurable: true,
});
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; Object.assign(this, o); } };
// node defines navigator as getter-only, so replace the property outright.
Object.defineProperty(globalThis, 'navigator', {
  value: { onLine: true, storage: {} }, writable: true, configurable: true,
});

// --- a fetch we can inspect ---------------------------------------------
let sent = null;
let reply = { ok: true, sets: 8, sessions: 2, discord: 1, sheetUrl: 'https://sheet/FAKE' };
let httpBody = null;    // set to a string to answer with something other than JSON
globalThis.fetch = async (url, opts) => {
  sent = { url, opts, body: JSON.parse(opts.body) };
  return { ok: true, status: 200, text: async () => httpBody ?? JSON.stringify(reply) };
};

const store = await import('./store.js');
const sync = await import('./sync.js');

let pass = 0, fail = 0;
const problems = [];
function ok(cond, label, extra) {
  if (cond) { pass++; } else { fail++; problems.push(label + (extra ? `  [${extra}]` : '')); }
}
const eq = (a, b, label) => ok(a === b, label, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
const near = (a, b, label, tol = 0.01) => ok(Math.abs(a - b) <= tol, label, `got ${a}, want ~${b}`);
const hr = (s) => console.log(`\n\x1b[1m${s}\x1b[0m`);

const SQUAT = 'back-squat-low-bar';
const BENCH = 'bench-press';

/** A completed session: three squat sets, one bench set logged without an RPE. */
/**
 * Set times through a session as a lifter logs them: the squat sets a few
 * minutes apart after the warm-ups, the bench set near the end, then Finish ten
 * minutes later. Within the gap `sessiontime.js` allows, so Finish stands.
 */
const SET_MINUTES = [[15, 20, 25], [55]];
function stamp(ses) {
  const t0 = new Date(ses.startedAt).getTime();
  ses.entries.forEach((e, i) => e.sets.forEach((x, j) => {
    x.ts = x.done && SET_MINUTES[i]?.[j] != null ? new Date(t0 + SET_MINUTES[i][j] * 60e3).toISOString() : null;
  }));
  return ses;
}

function session(id, date, load, units = 'kg') {
  const startedAt = `${date}T17:00:00.000Z`;
  return stamp({
    id, date, startedAt,
    endedAt: new Date(new Date(startedAt).getTime() + 65 * 60e3).toISOString(),
    status: 'done', templateId: 'intermediatePL', units,
    cycle: 1, week: 2, day: 1, phase: 'load',
    entries: [
      {
        slotKey: 'd3_squat', exerciseId: SQUAT, targetSets: 3, targetReps: 5,
        targetRPE: 8, rpeRange: null, plannedLoad: load, pct: null, note: 'brace harder',
        sets: [
          { load, reps: 5, rpe: 8, done: true, ts: startedAt },
          { load, reps: 5, rpe: 8.5, done: true, ts: startedAt },
          { load, reps: 4, rpe: 9.5, done: true, ts: startedAt },
        ],
      },
      {
        slotKey: 'd3_bench', exerciseId: BENCH, targetSets: 2, targetReps: 6,
        targetRPE: 7.5, rpeRange: null, plannedLoad: 90, pct: null, note: '',
        sets: [
          { load: 90, reps: 6, rpe: null, done: true, ts: startedAt },
          { load: 90, reps: null, rpe: null, done: false, ts: null },   // never happened
        ],
      },
    ],
    sessionRPE: 4, notes: 'Slept badly, still moved fine.', readiness: null,
  });
}

/** The same session, but every prescribed set logged at the prescribed reps. */
function cleanSession(id, date, load, units = 'kg') {
  const ses = session(id, date, load, units);
  ses.entries[0].sets = ses.entries[0].sets.map((x) => ({ ...x, reps: 5 }));
  ses.entries[1].sets = ses.entries[1].sets.map((x) => ({ ...x, reps: 6, rpe: 7.5, done: true }));
  return ses;
}

/**
 * A technique-day squat: three triples called RPE 5, as they were logged on the
 * day this was written for. Prescribed to be easy, and read off the least
 * accurate RPE call there is.
 */
function techSession(id, date, load) {
  const ses = session(id, date, load);
  ses.day = 2;
  ses.entries = [{
    slotKey: 'd2_squat', exerciseId: SQUAT, targetSets: 3, targetReps: 3, targetRPE: 5, rpeRange: null,
    plannedLoad: load, pct: null, note: '',
    sets: [0, 1, 2].map(() => ({ load, reps: 3, rpe: 5, done: true, ts: ses.startedAt })),
  }];
  return ses;
}

/** A local date `n` days before today. */
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return isoLocal(d); };

/**
 * A session on day `day` of a program week, finished `daysAgo` days ago to the
 * hour — so whether a week is fresh does not depend on the time of day the
 * suite happens to run at.
 */
function trainingDay(id, daysAgo, { day, week = 1, cycle = 1, phase = 'load', templateId = 'intermediate-pl', load = 140 } = {}) {
  const ses = session(id, ago(daysAgo), load);
  const end = new Date(Date.now() - daysAgo * 864e5 - 60e3);
  ses.endedAt = end.toISOString();
  ses.startedAt = new Date(end.getTime() - 65 * 60e3).toISOString();
  stamp(ses);
  return Object.assign(ses, { day, week, cycle, phase, templateId });
}

function seed(sessions) {
  const base = store.defaultState();
  store.replaceState({
    ...base,
    onboarded: true,
    profile: { ...base.profile, name: 'Daniel Orlov', units: 'kg', bodyweight: 84 },
    program: { templateId: 'intermediatePL', slots: {}, choices: {}, cursor: { cycle: 1, week: 2, day: 1, phase: 'load' } },
    maxes: {
      squat: { value: 170, date: '2026-08-01', source: 'estimate', reps: 5 },
      bench: { value: 115, date: '2026-08-01', source: 'estimate', reps: 5 },
      deadlift: { value: null, date: null, source: null, reps: null },
    },
    readiness: [{ date: '2026-08-15', sleep: 2, stress: 3, soreness: 3, motivation: 4, score: 3 }],
    bodyweightLog: [{ date: '2026-08-10', value: 84.2 }],
    coachNotes: [{ id: 'note_1', text: 'Left knee twinges below parallel', date: '2026-08-15', by: 'you' }],
    sessions,
  });
  sync.configure({ endpoint: 'https://script.google.com/macros/s/AKfycb/exec', token: 'tok', enabled: true });
}

/* ======================================================================
   1. The rows
   ====================================================================== */
hr('1. Set and session rows');
{
  seed([session('ses_old', '2026-08-10', 140), session('ses_new', '2026-08-15', 147.5)]);
  eq(sync.enqueueAll(), 2, 'enabling sync queues the whole back catalogue');

  const res = await sync.flush({ force: true });
  ok(res.ok, 'the push succeeds');
  const b = sent.body;

  eq(b.kind, 'push', 'it is a push');
  eq(b.v, sync.PROTOCOL, 'it declares the protocol version');
  eq(sent.opts.headers['Content-Type'], 'text/plain;charset=utf-8',
     'sent as text/plain so no CORS preflight is triggered');

  eq(b.sets.length, 8, 'only logged sets are sent (the unlogged bench set is dropped)');
  eq(new Set(b.sets.map((s) => s.key)).size, 8, 'every set row has a distinct key');
  ok(b.sets.every((s) => /^ses_[a-z]+:d3_(squat|bench):\d$/.test(s.key)),
     'keys are session:slot:index, so a resync updates rather than duplicates');
  ok(b.sets.every((s) => s.exercise && s.exercise !== s.exerciseId),
     'exercise ids are resolved to readable names');
  eq(b.sets[0].exercise, 'Low-Bar Back Squat', 'and resolved via the real library');

  const scored = b.sets.filter((s) => s.rpe !== null);
  const unscored = b.sets.filter((s) => s.rpe === null);
  eq(unscored.length, 2, 'the two RPE-less sets are still sent');
  ok(unscored.every((s) => s.e1rmKg === null),
     'but carry no estimated max — a guessed one would skew every trend line');
  ok(scored.every((s) => s.e1rmKg > 0), 'scored sets do carry one');

  const row = b.sessions.find((s) => s.key === 'ses_new');
  eq(b.sessions.length, 2, 'one summary row per session');
  eq(row.sets, 4, 'the summary counts logged sets');
  eq(row.reps, 20, 'and reps');
  eq(row.tonnage, 147.5 * 14 + 90 * 6, 'tonnage is load times reps');
  eq(row.minutes, 65, 'duration comes from the timestamps');
  eq(row.bodyweight, 84.2, 'the most recent weigh-in on or before the session is joined on');
  eq(row.readiness, 3, 'the readiness score for that date is joined on');
  eq(b.sessions.find((s) => s.key === 'ses_old').readiness, null,
     'and left null on a day with no readiness check-in');
  ok(/W2 · Day 1/.test(row.label), 'the label names the week and day', row.label);
  eq(b.maxes.length, 2, 'only maxes that have a value are sent');
}

/* ======================================================================
   2. Units — the whole point of the second column
   ====================================================================== */
hr('2. Pounds normalise onto the kilo axis');
{
  seed([session('ses_lb', '2026-08-16', 315, 'lb')]);
  sync.enqueueAll();
  await sync.flush({ force: true });

  const set = sent.body.sets[0];
  eq(set.unit, 'lb', 'the unit it was logged in is recorded');
  eq(set.load, 315, 'the native number is preserved exactly');
  near(set.loadKg, 142.882, 'and a kg column is derived for charting');

  const row = sent.body.sessions[0];
  eq(row.tonnage, 315 * 14 + 90 * 6, 'session tonnage stays native');
  near(row.tonnageKg, (315 * 14 + 90 * 6) * 0.45359237, 'with a kg column beside it', 1);
  eq(sent.body.discord[0].unit, 'lb', 'Discord reports the unit actually lifted');
}

/* ======================================================================
   3. Personal records are as-of the session, not as-of now
   ====================================================================== */
hr('3. PR detection');
{
  seed([session('ses_old', '2026-08-10', 140), session('ses_new', '2026-08-15', 147.5)]);
  sync.enqueueAll();
  await sync.flush({ force: true });

  const older = sent.body.discord.find((d) => d.sessionId === 'ses_old');
  const newer = sent.body.discord.find((d) => d.sessionId === 'ses_new');
  eq(older.prs.length, 0, 'the first session of a lift claims no record');
  eq(newer.prs.length, 1, 'the heavier later session does');
  ok(newer.prs[0].gain > 0, 'and the gain is positive');
  eq(newer.prs[0].exercise, 'Low-Bar Back Squat', 'named by exercise');

  // Flushing a backlog must not credit an old session with a record it never had.
  seed([session('ses_old', '2026-08-10', 140), session('ses_new', '2026-08-15', 147.5)]);
  store.update((s) => { s.sync.queue = ['ses_old']; });
  await sync.flush({ force: true });
  eq(sent.body.discord[0].sessionId, 'ses_old', 'pushing only the older session');
  eq(sent.body.discord[0].prs.length, 0,
     'it still claims no record, even though a heavier session already exists locally');
}

/* ======================================================================
   4. What Discord gets
   ====================================================================== */
hr('4. The Discord card');
{
  seed([session('ses_new', '2026-08-15', 147.5)]);
  sync.enqueueAll();
  await sync.flush({ force: true });

  const card = sent.body.discord[0];
  eq(card.sessionId, 'ses_new', 'carries the session id the script dedupes on');
  eq(card.lines.length, 2, 'one line per exercise that was actually worked');
  eq(card.lines[0].detail, '147.5×5@8, 147.5×5@8.5, 147.5×4@9.5', 'sets read as load×reps@rpe');
  eq(card.lines[0].note, 'brace harder', 'exercise notes come along');
  eq(card.lines[1].detail, '90×6', 'a set with no RPE simply omits it');
  eq(card.sessionRPE, 4, 'how the session felt is included');
  ok(/Slept badly/.test(card.notes), 'as are the session notes');
}

/* ======================================================================
   5. The token stays on the device
   ====================================================================== */
hr('5. Secrets');
{
  seed([session('ses_new', '2026-08-15', 147.5)]);
  sync.enqueueAll();
  await sync.flush({ force: true });

  const snap = JSON.parse(sent.body.snapshot);
  eq(snap.sync.token, '', 'the snapshot uploaded to Drive carries no token');
  eq(snap.sync.endpoint, '', 'nor the endpoint, the other half of the credential');
  eq(snap.sync.enabled, false, 'and does not claim sync is on');
  eq(snap.sessions.length, 1, 'and it is a real full-state backup');

  eq(JSON.parse(store.exportJSON()).sync.token, '', 'a downloaded backup file carries no token either');
  eq(JSON.parse(store.exportJSON()).sync.endpoint, '', 'nor an endpoint');
  eq(store.getState().sync.token, 'tok', 'while the device itself keeps it');
}

/* ======================================================================
   6. Failure must never lose a session
   ====================================================================== */
hr('6. Offline, backoff and misdeploys');
{
  seed([session('ses_new', '2026-08-15', 147.5)]);
  sync.enqueueAll();

  navigator.onLine = false;
  const off = await sync.flush({ force: true });
  eq(off.skipped, 'offline', 'an offline flush reports why it did nothing');
  eq(sync.pendingCount(), 1, 'and keeps the session queued');
  navigator.onLine = true;

  // The classic misdeploy: access set to anything but "Anyone", so Google
  // answers with a sign-in page instead of JSON.
  httpBody = '<html><body>Sign in</body></html>';
  const bad = await sync.flush({ force: true });
  ok(!bad.ok, 'a login page is treated as a failure');
  ok(/Redeploy/.test(bad.error), 'with an error that says how to fix it', bad.error);
  eq(sync.pendingCount(), 1, 'the session is still queued');
  ok(!!store.getState().sync.nextAttemptAt, 'and a backoff window is armed');

  const skipped = await sync.flush();
  eq(skipped.skipped, 'backoff', 'an unforced retry inside that window is skipped');

  // A rejection from the script itself.
  httpBody = JSON.stringify({ ok: false, error: 'Bad token.' });
  const rejected = await sync.flush({ force: true });
  ok(!rejected.ok && /Bad token/.test(rejected.error), 'the script\'s own error is surfaced verbatim');
  eq(sync.pendingCount(), 1, 'still queued');

  // Recovery.
  httpBody = null;
  const good = await sync.flush({ force: true });
  ok(good.ok, 'and it goes up once the endpoint works');
  eq(sync.pendingCount(), 0, 'clearing the queue only on success');
  eq(store.getState().sync.failures, 0, 'and resetting the failure count');
  ok(!store.getState().sync.lastError, 'and the error message');
}

/* ======================================================================
   7. Nothing is pushed without being configured
   ====================================================================== */
hr('7. Guards');
{
  seed([session('ses_new', '2026-08-15', 147.5)]);
  sync.configure({ enabled: false });
  sync.enqueue('ses_new');
  sent = null;
  const res = await sync.flush({ force: true });
  eq(res.skipped, 'not-configured', 'sync off means no request at all');
  eq(sent, null, 'literally nothing was sent');

  sync.configure({ endpoint: '', token: '', enabled: true });
  eq((await sync.flush({ force: true })).skipped, 'not-configured', 'nor with a blank endpoint');

  seed([session('ses_new', '2026-08-15', 147.5)]);
  eq((await sync.flush()).skipped, 'nothing-queued', 'an empty queue is a no-op, not a request');
}

/* ======================================================================
   8. Restore
   ====================================================================== */
hr('8. Restore from the sheet');
{
  seed([session('ses_new', '2026-08-15', 147.5)]);
  const backup = store.exportJSON();

  reply = { ok: true, snapshot: backup, savedAt: '2026-08-16T09:00:00.000Z', sessions: 1 };
  const got = await sync.pullLatest();
  ok(got.ok, 'the snapshot comes back');
  eq(got.sessions, 1, 'with a session count to confirm before overwriting anything');
  eq(sent.body.kind, 'pull', 'via a pull request');

  store.resetAll();
  eq(store.getState().sessions.length, 0, 'local state wiped, as if on a new phone');
  const imported = store.importJSON(got.text);
  ok(imported.ok, 'and the snapshot imports');
  eq(store.getState().sessions.length, 1, 'restoring the history');
  eq(store.getState().maxes.squat.value, 170, 'and the maxes');
  eq(store.getState().sync.queue.length, 0, 'with an empty queue');
  eq(store.getState().sync.syncing, false, 'and no stale in-flight flag');

  // A restore never sets credentials: a wiped phone types the URL and token in.
  eq(store.getState().sync.endpoint, '', 'the restored state has no endpoint from the file');
  eq(store.getState().sync.token, '', 'nor a token');

  sync.configure({ endpoint: 'https://script.google.com/macros/s/AKfycb/exec', token: 'tok', enabled: true });
  reply = { ok: true, snapshot: null };
  const empty = await sync.pullLatest();
  ok(!empty.ok && /no snapshot/.test(empty.error), 'a sheet with nothing in it says so plainly', empty.error);
  reply = { ok: true, sheetUrl: 'https://sheet/FAKE' };
}

hr('8b. A hostile backup cannot redirect sync');
{
  seed([session('ses_new', '2026-08-15', 147.5)]);
  sync.configure({ endpoint: 'https://script.google.com/macros/s/AKfycb/exec', token: 'tok', enabled: true });
  const evil = JSON.parse(store.exportJSON());
  evil.sync = { enabled: true, endpoint: 'https://script.google.com/macros/s/ATTACKER/exec', token: 'theirs', queue: ['ses_new'] };

  const res = store.importJSON(JSON.stringify(evil));
  ok(res.ok, 'the file itself still imports');
  eq(store.getState().sync.endpoint, 'https://script.google.com/macros/s/AKfycb/exec', 'but the phone keeps its own endpoint');
  eq(store.getState().sync.token, 'tok', 'and its own token');
  eq(store.getState().sync.enabled, true, 'and its own on/off');
  eq(store.getState().sync.queue.length, 0, 'and takes no queue from the file');

  // On a phone with sync off, a file cannot switch it on either.
  sync.configure({ endpoint: '', token: '', enabled: false });
  store.importJSON(JSON.stringify(evil));
  eq(store.getState().sync.enabled, false, 'a file cannot turn sync on');
  eq(store.getState().sync.endpoint, '', 'or plant an endpoint for the next setup to send a token to');

  // Shape checks: a file that would crash a view is refused before anything changes.
  const before = store.getState().sessions.length;
  for (const [label, patch] of [
    ['sessions as an object', { sessions: { a: 1 } }],
    ['a session without an id', { sessions: [{ entries: [] }] }],
    ['a session that is a string', { sessions: ['<img src=x onerror=alert(1)>'] }],
    ['profile as an array', { profile: [] }],
  ]) {
    const r = store.importJSON(JSON.stringify({ ...evil, ...patch }));
    ok(!r.ok, `refuses ${label}`);
  }
  eq(store.getState().sessions.length, before, 'and a refused file changes nothing');

  // Requests only ever go to an Apps Script URL, however the state got there.
  ok(!sync.isValidEndpoint('https://evil.example/exec'), 'a foreign host is not an endpoint');
  ok(!sync.isValidEndpoint('https://script.google.com.evil.example/macros/s/x/exec'), 'nor a lookalike host');
  ok(!sync.isValidEndpoint('http://script.google.com/macros/s/x/exec'), 'nor plain http');
  ok(sync.isValidEndpoint('https://script.google.com/a/macros/example.com/s/AKfy-c_b/exec'), 'a Workspace URL is fine');
  store.update((s) => { s.sync = { ...s.sync, enabled: true, endpoint: 'https://evil.example/exec', token: 'tok' }; });
  sync.enqueueAll();
  sent = null;
  eq((await sync.flush({ force: true })).skipped, 'not-configured', 'a bad endpoint in state counts as not configured');
  eq(sent, null, 'and nothing is sent to it');
  sync.configure({ endpoint: 'https://script.google.com/macros/s/AKfycb/exec', token: 'tok', enabled: true });
}

/* ======================================================================
   9. Backfill must not flood Discord
   ====================================================================== */
hr('9. Backfill suppression');
{
  seed([session('ses_new', '2026-08-15', 147.5)]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  ok(!!sent.body.discord[0].endedAt,
     'the card carries endedAt, which is what the script judges freshness on');

  // The suppression itself lives in the Apps Script. Pull the function out of
  // the real file and exercise it, rather than trusting a comment: switching
  // sync on pushes the whole back catalogue at once, and without this every
  // historical session would be announced as if it had just happened.
  const { readFileSync } = await import('node:fs');
  const gs = readFileSync(new URL('../../server/appsscript/Code.gs', import.meta.url), 'utf8');
  const src = gs.match(/var FRESH_HOURS[\s\S]*?function isFresh_\(card\) \{[\s\S]*?\n\}/);
  ok(!!src, 'found isFresh_ in Code.gs');
  const isFresh = new Function(`${src[0]}; return isFresh_;`)();

  const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  ok(isFresh({ endedAt: hoursAgo(1) }), 'a session finished an hour ago is news');
  ok(isFresh({ endedAt: hoursAgo(23) }), 'and one from yesterday evening still is');
  ok(!isFresh({ endedAt: hoursAgo(25) }), 'but one from two days ago is not');
  ok(!isFresh({ endedAt: hoursAgo(24 * 90) }), 'nor is a session from three months of history');
  ok(!isFresh({ endedAt: null, date: null }), 'a card with no timestamp is treated as backfill');
  ok(!isFresh({ endedAt: 'not a date' }), 'so is an unparseable one');
  ok(isFresh({ endedAt: null, date: new Date().toISOString().slice(0, 10) }),
     'falling back to the date when endedAt is missing');
}


/* ======================================================================
   10. The public projection — an allowlist, not a redaction
   ====================================================================== */
hr('10. What the public dashboard is allowed to see');
{
  seed([session('ses_old', '2026-08-10', 140), session('ses_new', '2026-08-15', 147.5)]);
  sync.enqueueAll();
  await sync.flush({ force: true });

  const pub = sent.body.public;
  const wire = JSON.stringify(pub);
  ok(!!pub, 'a public projection rides along with every push');

  // --- the things that must never get out -------------------------------
  // Canaries planted in the fixture: a session note, an exercise note, a
  // readiness score and a full surname. If any of these appear the allowlist
  // has sprung a leak, and it will have sprung it into a public URL.
  ok(!/Slept badly/.test(wire), 'session notes never reach the public file');
  ok(!/brace harder/.test(wire), 'nor do per-exercise notes');
  ok(!/"notes"/.test(wire), 'there is no notes field at all');
  ok(!/"readiness"/.test(wire), 'readiness check-ins are absent entirely');
  ok(!/"sleep"|"stress"|"soreness"|"motivation"/.test(wire), 'and so is every readiness component');
  ok(!/"sessionRPE"/.test(wire), 'the session difficulty rating stays private');
  ok(!/Orlov/.test(wire), 'the surname never leaves the device');
  ok(!/"token"|supersecret|\/exec/.test(wire), 'no credentials or endpoints');
  ok(!/"queue"|"lastError"|"endpoint"/.test(wire), 'and none of the sync plumbing');
  ok(!/knee twinges|coachNotes/i.test(wire), 'nor the notes he keeps for the coach');
  eq(pub.athlete.firstName, 'Daniel', 'just a first name');

  // --- the things that must be there ------------------------------------
  eq(pub.unit, 'kg', 'everything is stated in kilos');
  eq(pub.totals.sessions, 2, 'the totals count sessions');
  eq(pub.totals.sets, 8, 'and logged sets only');
  ok(pub.totals.tonnage > 0, 'and total tonnage');
  eq(pub.totals.firstDate, '2026-08-10', 'with the date the log starts');
  eq(pub.totals.missed, 0, 'and no misses when there were none');

  eq(pub.lifts.length, 3, 'all three competition lifts get a block');
  const squat = pub.lifts.find((l) => l.lift === 'squat');
  ok(squat.e1rm > 0, 'squat has a headline estimated max', squat.e1rm);
  eq(squat.trend.length, 2, 'with one trend point per session');
  ok(squat.trend.every((p) => typeof p.value === 'number' && 'deload' in p && 'soft' in p),
     'and each point says whether it is trustworthy');
  eq(squat.tested, 170, 'the recorded max comes along for reference');
  eq(squat.maxSource, 'estimate', 'with where it came from — this one is not a tested max, and the page must not say it is');
  eq(pub.lifts.find((l) => l.lift === 'deadlift').maxSource, null, 'and a lift with no max on file has no source either');

  ok(pub.prs.length > 0, 'there is a PR table');
  ok(pub.prs.every((p, i, a) => i === 0 || a[i - 1].e1rm >= p.e1rm), 'sorted strongest first');
  ok(pub.prs.every((p) => p.exercise && p.date && p.reps && p.load > 0), 'each row is complete');
  ok(pub.prs.some((p) => p.exercise === 'Low-Bar Back Squat'), 'named by exercise, not id');

  eq(pub.lastSession.date, '2026-08-15', 'the last session is the most recent one');
  eq(pub.lastSession.lifts.length, 2, 'with a line per exercise worked');
  ok(/147\.5×5@8/.test(pub.lastSession.lifts[0].detail), 'showing loads, reps and RPE');
  eq(pub.sessions.length, 2, 'and every session gets a summary row');
  ok(pub.sessions[0].date < pub.sessions[1].date, 'in chronological order');
  ok(pub.sessions[1].avgRPE > 0 && pub.sessions[1].avgTargetRPE > 0,
     'each carrying actual and prescribed RPE, so calibration is chartable');

  eq(pub.bodyweight.length, 1, 'bodyweight is included, as chosen');
  eq(pub.bodyweight[0].kg, 84.2, 'in kilos');
}

{
  const missedOne = session('ses_miss', '2026-08-17', 150);
  missedOne.entries[0].sets.push({ load: 180, reps: 0, rpe: null, done: true, failed: true, ts: missedOne.startedAt });
  seed([session('ses_old', '2026-08-10', 140), missedOne]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  const t = sent.body.public.totals;
  eq(t.sets, 8, 'a missed attempt is not counted as a set in the public totals');
  eq(t.missed, 1, 'it is counted as a miss instead');
  ok(!/knee twinges/i.test(JSON.stringify(sent.body.public)), 'notes stay out of the public file');
  ok(/knee twinges/i.test(JSON.stringify(sent.body)), 'but go in the private Drive snapshot, so they back up');
}

{
  // The waist and the bodyweight goal are the lifter's own: the private Drive
  // backup carries them, nothing anyone else can open does.
  seed([session('ses_old', '2026-08-10', 140), session('ses_new', '2026-08-15', 147.5)]);
  store.update((s) => {
    s.waistLog = [{ date: '2026-08-10', value: 91.7 }, { date: '2026-08-15', value: 91.3 }];
    s.settings.weightGoal = { phase: 'gain', lo: 0.25, hi: 0.5, since: '2026-08-01' };
  });
  sync.enqueueAll();
  await sync.flush({ force: true });
  const pubWire = JSON.stringify(sent.body.public);
  ok(!/waist|91\.7|91\.3/i.test(pubWire), 'the waist never reaches the public file');
  ok(!/weightGoal|"phase":"gain"/.test(pubWire), 'nor the bodyweight goal');
  const elsewhere = JSON.stringify({ discord: sent.body.discord, sessions: sent.body.sessions, sets: sent.body.sets, weekly: sent.body.weekly });
  ok(!/waist|91\.7|weightGoal/i.test(elsewhere), 'nor the Discord cards or the sheet rows');
  const snap = JSON.parse(sent.body.snapshot);
  ok(snap.waistLog?.length === 2 && snap.settings?.weightGoal?.phase === 'gain', 'but the private Drive backup keeps both, so a restore brings them back');
  ok(!/photo/i.test(JSON.stringify(sent.body)), 'and nothing about progress photos goes anywhere: they are not in the state at all');
}

/* ======================================================================
   11. Pounds must not leak into a kilo file
   ====================================================================== */
hr('11. The public file is kilos, whatever you lifted in');
{
  seed([session('ses_lb', '2026-08-16', 315, 'lb')]);
  store.update((s) => { s.profile.units = 'lb'; });
  sync.enqueueAll();
  await sync.flush({ force: true });

  const pub = sent.body.public;
  eq(pub.unit, 'kg', 'still declares kilos');
  eq(pub.displayUnit, 'lb', 'while recording what the lifter thinks in');
  const squat = pub.lifts.find((l) => l.lift === 'squat');
  ok(squat.e1rm > 150 && squat.e1rm < 200,
     'a 315lb triple reads as a ~175kg estimate, not a 385 one', squat.e1rm);
  const top = pub.lastSession.lifts[0].topKg;
  eq(top, 142.9, 'top set converted to kilos, rounded for display');
  near(pub.bodyweight[0].kg, 38.2, 'bodyweight converted too', 0.2);
  ok(pub.prs.every((p) => p.load < 200), 'PR loads are kilos, not raw pounds');
}


/* ======================================================================
   12. A forgotten Finish tap must not become a 10-hour workout
   ====================================================================== */
hr('12. Session duration sanity');
{
  const late = session('ses_late', '2026-08-15', 140);
  // Started in the evening, finished the following afternoon — the lifter went
  // home and tapped Finish the next day. Real, and common enough to matter.
  // The sets say when it really ended, so it is timed to the last of them.
  late.endedAt = '2026-08-16T14:00:00.000Z';
  seed([late]);
  sync.enqueueAll();
  await sync.flush({ force: true });

  eq(sent.body.sessions[0].minutes, 55, 'a Finish tapped the next day is timed to the last set instead');
  eq(sent.body.public.sessions[0].minutes, 55, 'and the public dashboard says the same');
  eq(sent.body.discord[0].minutes, 55, 'as does Discord');
  ok(sent.body.sessions[0].sets > 0, 'while everything else about the session is kept');

  // A session from before set times were kept has nothing to time it to.
  const old = session('ses_old', '2026-08-15', 140);
  old.endedAt = '2026-08-16T14:00:00.000Z';
  for (const e of old.entries) for (const x of e.sets) x.ts = null;
  seed([old]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  eq(sent.body.sessions[0].minutes, null, 'with no set times, an implausible duration is reported as unknown, not as fact');
  eq(sent.body.public.sessions[0].minutes, null, 'and the public dashboard never sees it either');
  eq(sent.body.discord[0].minutes, null, 'nor does Discord');

  // A correction made days later (a set marked missed from the history) is
  // not the session's last set.
  const fixed = session('ses_fixed', '2026-08-15', 140);
  fixed.entries[0].sets[2].ts = '2026-08-19T09:00:00.000Z';
  seed([fixed]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  eq(sent.body.sessions[0].minutes, 65, 'a set time after Finish does not move the end');

  // The boundary either side, so the clamp is not silently swallowing real ones.
  const long = session('ses_long', '2026-08-15', 140);
  long.endedAt = new Date(new Date(long.startedAt).getTime() + 470 * 60e3).toISOString();
  long.entries[1].sets[0].ts = new Date(new Date(long.startedAt).getTime() + 465 * 60e3).toISOString();
  seed([long]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  eq(sent.body.sessions[0].minutes, 470, 'a genuinely long session is still reported');

  const backwards = session('ses_back', '2026-08-15', 140);
  backwards.endedAt = '2026-08-14T10:00:00.000Z';
  seed([backwards]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  eq(sent.body.sessions[0].minutes, null, 'and a negative one is dropped rather than shown');
}


/* ======================================================================
   13. Version skew between the app and the Apps Script
   ====================================================================== */
hr('13. Stale-script detection');
{
  seed([session('ses_new', '2026-08-15', 147.5)]);

  reply = { ok: true, sheetUrl: 'https://sheet/FAKE', discordConfigured: true, publishConfigured: true, scriptVersion: sync.EXPECTED_SCRIPT_VERSION };
  let res = await sync.test();
  ok(res.ok && !res.stale, 'a current script is not flagged');
  ok(res.publish, 'and reports that publishing is configured');

  reply = { ok: true, sheetUrl: 'https://sheet/FAKE', scriptVersion: sync.EXPECTED_SCRIPT_VERSION - 1 };
  res = await sync.test();
  ok(res.stale, 'an older script IS flagged, so a stale paste is diagnosable');

  // The first release did not report a version at all; absence means ancient.
  reply = { ok: true, sheetUrl: 'https://sheet/FAKE' };
  res = await sync.test();
  eq(res.scriptVersion, 1, 'a script that reports no version is treated as v1');
  ok(res.stale, 'and therefore as stale');

  reply = { ok: true, sets: 8, sessions: 2, discord: 1, sheetUrl: 'https://sheet/FAKE' };
}

/* ---- the Code.gs in this repo must match what the app expects ---------- */
{
  const { readFileSync } = await import('node:fs');
  const gs = readFileSync(new URL('../../server/appsscript/Code.gs', import.meta.url), 'utf8');
  const m = gs.match(/var SCRIPT_VERSION = (\d+);/);
  ok(!!m, 'Code.gs declares a SCRIPT_VERSION');
  eq(+m[1], sync.EXPECTED_SCRIPT_VERSION,
     'and it matches the app — bump both together, or the app will call a fresh paste stale');
  ok(/function publishPublic_/.test(gs), 'Code.gs still contains the publishing step');
  ok(/function diagnosePublish/.test(gs), 'and the diagnostic the setup notes point at');
}


/* ======================================================================
   14. The Discord card: marks, sparklines, stalls, corrections
   ====================================================================== */
hr('14. Discord card');
{
  seed([session('ses_a', '2026-08-03', 140), session('ses_b', '2026-08-10', 145), session('ses_c', '2026-08-15', 147.5)]);
  sync.enqueueAll();
  await sync.flush({ force: true });

  const card = sent.body.discord.find((d) => d.sessionId === 'ses_c');
  ok(!!card.url && /dash\.html$/.test(card.url), 'the card links to the dashboard', card.url);
  // Three squat sets prescribed at 8 and one logged bench set at 7.5:
  // (8·3 + 7.5·1) / 4 = 7.875. Weighted by set, not by exercise.
  eq(card.avgTargetRPE, 7.875, 'it carries the prescribed RPE beside the actual one');

  // Coloured squares tie the message to the dashboard's series colours.
  const squat = card.lines.find((l) => /Squat/.test(l.exercise));
  eq(squat.mark, '🟧', 'the squat line is marked with the dashboard orange');
  eq(card.lines.find((l) => /Bench/.test(l.exercise)).mark, '🟦', 'bench with the blue');
  ok(card.lines.every((l) => 'mark' in l), 'every line has a mark field, blank for accessories');

  const spark = card.sparks.find((s) => s.lift === 'squat');
  ok(!!spark, 'a sparkline is built for the squat');
  eq(spark.spark.length, 3, 'one block per session in the window');
  ok(/^[▁▂▃▄▅▆▇█]+$/.test(spark.spark), 'made of block characters only', spark.spark);
  eq(spark.spark[0], '▁', 'the oldest of a rising series is the lowest block');
  eq(spark.spark[spark.spark.length - 1], '█', 'and the newest is the highest');
  ok(spark.change > 0, 'the change over the window is positive', spark.change);
  eq(spark.mark, '🟧', 'and it is marked to match');

  eq(card.correctedAt, null, 'an untouched session reports no correction');

  // The standing fixture deliberately drops a rep on the last squat set and
  // leaves a bench set unlogged, so it SHOULD read as short of the prescription.
  ok(card.stalled.length > 0, 'the fixture, which drops a rep, reads as short');

  seed([cleanSession('ses_ok', '2026-08-15', 147.5)]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  eq(sent.body.discord[0].stalled.length, 0, 'a session that meets its prescription is not flagged');
}

/* ---- a session that fell short is flagged, unless it was technique work --- */
{
  const short = session('ses_short', '2026-08-15', 147.5);
  // Prescribed 5 reps, only got 3 on the last set: the book's definition of
  // coming up short.
  short.entries[0].sets[2].reps = 3;
  seed([short]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  const card = sent.body.discord[0];
  ok(card.stalled.length > 0, 'falling short of the prescription is flagged', JSON.stringify(card.stalled));
  ok(/Squat/.test(card.stalled[0]), 'naming the lift', card.stalled[0]);

  // The same shortfall on a deload must not be flagged — deloads are light by design.
  const dl = session('ses_dl', '2026-08-15', 100);
  dl.phase = 'deload';
  dl.entries[0].sets[2].reps = 3;
  seed([dl]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  eq(sent.body.discord[0].stalled.length, 0, 'coming up short on a deload is not a stall');
  ok(sent.body.discord[0].deload, 'and the card says it was a deload');
}

/* ---- a corrected session tells the script to rewrite its message -------- */
{
  seed([session('ses_fix', '2026-08-15', 147.5)]);
  store.update((s) => {
    s.sessions[0].corrections = [{ at: '2026-08-16T09:00:00.000Z', slotKey: 'd3_squat', setIndex: 0, field: 'load', from: 1475, to: 147.5 }];
    s.sync.queue = ['ses_fix'];
  });
  await sync.flush({ force: true });
  eq(sent.body.discord[0].correctedAt, '2026-08-16T09:00:00.000Z',
     'the card carries when it was corrected, so the posted message can be re-rendered');
}

/* ======================================================================
   15. The weekly rollup
   ====================================================================== */
hr('15. Weekly rollup');
const ADV_ACC = 'advanced-pl-accumulation';
const rollupOf = async (sessions) => {
  seed(sessions);
  sync.enqueueAll();
  await sync.flush({ force: true });
  return sent.body.weekly;
};
{
  // Two weeks of the four-day program. The second closed yesterday, on its day 4.
  const w = await rollupOf([
    trainingDay('w1d1', 13, { day: 1 }), trainingDay('w1d2', 12, { day: 2 }),
    trainingDay('w1d3', 10, { day: 3 }), trainingDay('w1d4', 8, { day: 4 }),
    trainingDay('w2d1', 6, { day: 1, week: 2, load: 142.5 }), trainingDay('w2d2', 5, { day: 2, week: 2, load: 142.5 }),
    trainingDay('w2d3', 3, { day: 3, week: 2, load: 145 }), trainingDay('w2d4', 1, { day: 4, week: 2, load: 145 }),
  ]);
  ok(!!w, 'a rollup is included once the week\'s last day is logged');
  eq(w.weekKey, `${ago(6)} · Cycle 1 week 2`, 'keyed on the week\'s first day and its name, which reads after "Week of"');
  eq(w.weekEnd, ago(1), 'ending on its last session');
  eq(w.label, `${ago(6)} → ${ago(1)}`, 'and the footer gives the dates the week actually spanned');
  eq(w.sessions, 4, 'counting that week\'s sessions only');
  eq(w.planned, 4, 'against the four the program prescribes');
  ok(w.tonnage > 0, 'with the week\'s tonnage in kg');
  ok(w.prevTonnage > 0, 'and the previous week\'s, so the delta is computable');
  ok(w.tonnage > w.prevTonnage, 'which is the training week before, not a calendar week', `${w.tonnage} vs ${w.prevTonnage}`);
  // One bar per training week on record, up to six — never a week from before
  // the log existed, rendered as the lowest block and read as a very light week.
  eq(w.volumeSpark.length, w.volumeWeeks, 'the spark has one block per week reported');
  eq(w.volumeWeeks, 2, 'and only the two weeks this fixture trained');
  ok(w.avgRPE > 0 && w.avgTargetRPE > 0, 'actual and prescribed RPE for the week');
  // Only lifts with a trend appear; the fixture never deadlifts.
  eq(w.maxes.length, 2, 'where each competition lift with history stands');
  ok(!w.maxes.some((m) => m.lift === 'deadlift'), 'a lift never trained is omitted rather than shown as zero');
  ok(w.maxes.every((m) => m.value > 0 && m.mark), 'each with a value and a mark');
  ok(!!w.url, 'linking to the dashboard');
  ok(!w.deloadWeek, 'not flagged as a deload');
}

/* ---- the program's week, not the calendar's ---- */
{
  // Six days of accumulation over nine calendar days, with two extra rest days,
  // finished today. It is posted now, whatever day of the week today is — not
  // on the first sync after some Monday.
  const six = [8, 7, 5, 4, 2, 0].map((daysAgo, i) => trainingDay(`acc${i + 1}`, daysAgo, { day: i + 1, templateId: ADV_ACC }));
  let w = await rollupOf(six);
  ok(!!w, 'the sixth training day closes the week');
  eq(w.sessions, 6, 'with all six sessions in it');
  eq(w.planned, 6, 'against the six the block prescribes');
  eq(w.weekKey, `${ago(8)} · Accumulation week 1`, 'named for the block');
  eq(w.label, `${ago(8)} → ${ago(0)}`, 'and spanning nine days without complaint');

  w = await rollupOf(six.slice(0, 5));
  eq(w, null, 'five days of six is not a finished week, so nothing is posted');
}

/* ---- a week cut short closes on the first session after it ---- */
{
  // Three light sessions, then the accumulation block started today.
  const light = [6, 4, 2].map((daysAgo, i) => trainingDay(`pm${i + 1}`, daysAgo, { day: i + 1, phase: 'postMeet', cycle: 4 }));
  const w = await rollupOf([...light, trainingDay('acc1', 0, { day: 1, templateId: ADV_ACC })]);
  ok(!!w, 'switching program closes the week that was running');
  eq(w.weekKey, `${ago(6)} · Post-meet week`, 'and it is the light week that is summarised');
  eq(w.sessions, 3, 'three sessions');
  eq(w.planned, 4, 'of the light week\'s four');
}

/* ---- old news is not posted ---- */
{
  const w = await rollupOf([
    trainingDay('o1', 9, { day: 1 }), trainingDay('o2', 8, { day: 2 }), trainingDay('o3', 6, { day: 3 }), trainingDay('o4', 4, { day: 4 }),
    trainingDay('o5', 2, { day: 1, week: 2 }),
  ]);
  eq(w, null, 'a week that closed four days ago is not posted by a later sync');
}

/* ---- a test day counts as training, not as a session of the plan ---- */
{
  const test = trainingDay('tst', 3, { day: 0, phase: 'test' });
  test.entries = [{ slotKey: 'test_squat', exerciseId: SQUAT, targetSets: 3, targetReps: 1, sets: [
    { load: 140, reps: 1, rpe: 7, done: true }, { load: 150, reps: 1, rpe: 8, done: true }, { load: 160, reps: 1, rpe: 9.5, done: true }] }];
  const w = await rollupOf([trainingDay('t1', 5, { day: 1 }), trainingDay('t2', 4, { day: 2 }), test,
                            trainingDay('t3', 2, { day: 3 }), trainingDay('t4', 0, { day: 4 })]);
  eq(w.sessions, 4, 'the four program days are the sessions');
  ok(w.sets > 4 * 4, 'while the test day\'s singles are in the volume', `${w.sets}`);
}

/* ---- so does a practice session, and it says what it was ---- */
{
  const practice = trainingDay('prc', 3, { day: 0, phase: 'practice' });
  practice.practiceKind = 'opener';
  practice.entries = [{ slotKey: 'practice_squat', exerciseId: SQUAT, targetSets: 1, targetReps: 1, sets: [
    { load: 147.5, reps: 1, rpe: 8, done: true }] }];
  const w = await rollupOf([trainingDay('p1', 5, { day: 1 }), trainingDay('p2', 4, { day: 2 }), practice,
                            trainingDay('p3', 2, { day: 3 }), trainingDay('p4', 0, { day: 4 })]);
  ok(!!w, 'practice singles in the middle of a week do not split it');
  eq(w.sessions, 4, 'and are not one of its program days');
  const row = sent.body.sessions.find((s) => s.key === 'prc');
  eq(row?.label, 'Practice · Opener singles', 'the session is named for what it was', row?.label);
  eq(sent.body.sessions.find((s) => s.key === 'p1')?.label.includes('Day 1'), true, 'program days keep their names');
}

/* ---- a deload week says so once ---- */
{
  const w = await rollupOf([1, 2, 3, 4].map((d, i) => trainingDay(`dl${d}`, [6, 4, 2, 1][i], { day: d, week: 4, phase: 'deload' })));
  ok(w.deloadWeek, 'a deload week is flagged');
  ok(!/deload/i.test(w.weekKey), 'and the key leaves the word to the script, which adds it to the title', w.weekKey);
}

/* ---- the rollup must not leak private fields either -------------------- */
{
  const w = await rollupOf([1, 2, 3, 4].map((d, i) => trainingDay(`p${d}`, [5, 4, 2, 0][i], { day: d })));
  ok(!!w, 'a fresh week to inspect');
  const wire = JSON.stringify(w);
  ok(!/Slept badly/.test(wire), 'no session notes in the rollup');
  ok(!/"readiness"/.test(wire), 'no readiness data');
}

/* ======================================================================
   16. Technique work is plotted, never the headline
   ----------------------------------------------------------------------
   The public squat read 165.4 against a tested 150: a 130 kg technique
   triple called RPE 5, estimated off that call. The app's own Progress tab
   already left such points out of its stats; the dashboard, the Discord
   sparkline and the weekly rollup did not.
   ====================================================================== */
hr('16. Technique days on the dashboard');
{
  // Local dates, relative to now: `change28` is measured back from today.
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const ago = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };

  seed([session('hard_old', ago(40), 140), session('hard_new', ago(10), 142.5), techSession('tech', ago(3), 150)]);
  sync.enqueueAll();
  await sync.flush({ force: true });

  const squat = sent.body.public.lifts.find((l) => l.lift === 'squat');
  const tech = squat.trend.find((p) => p.date === ago(3));
  ok(!!tech, 'the technique day is still in the trend, so the chart can draw it');
  eq(tech.submax, true, 'flagged as work written to be easy');
  ok(squat.trend.every((p) => typeof p.submax === 'boolean'), 'every point carries the flag');
  eq(squat.trend.filter((p) => p.submax).length, 1, 'and only the technique day has it set');

  const hard = squat.trend.filter((p) => !p.submax && !p.deload && !p.soft);
  eq(hard.length, 2, 'the two strength days are the hard points');
  ok(tech.value > Math.max(...hard.map((p) => p.value)),
     'the RPE-5 call reads a bigger squat than either strength day', `${tech.value}`);
  ok(squat.e1rm < tech.value, 'but it is not the headline', `${squat.e1rm}`);
  eq(squat.e1rm, Math.max(...hard.map((p) => p.value)), 'the headline is the best hard estimate');
  eq(squat.e1rmDate, hard.find((p) => p.value === squat.e1rm).date, 'dated from the day it came from');
  near(squat.change28, hard[1].value - hard[0].value, 'and the 28-day change runs between strength days only');

  const spark = sent.body.discord.find((d) => d.sessionId === 'tech').sparks.find((x) => x.lift === 'squat');
  eq(spark.sessions, 2, 'the Discord sparkline under the technique session is drawn from the strength days');
  eq(spark.current, hard[hard.length - 1].value, 'and says the lift stands where the last of them put it');

  // The weekly rollup's "where each lift stands", for a finished week holding
  // both kinds of day.
  const wkTech = techSession('wk_tech', ago(3), 150);
  Object.assign(wkTech, { templateId: 'intermediate-pl', cycle: 1, week: 1, day: 2,
                          endedAt: new Date(Date.now() - 3 * 864e5).toISOString() });
  seed([trainingDay('wk_vol', 4, { day: 1, load: 100 }), wkTech, trainingDay('wk_hard', 2, { day: 3 }), trainingDay('wk_end', 1, { day: 4, load: 100 })]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  const pubSquat = sent.body.public.lifts.find((l) => l.lift === 'squat');
  const weekSquat = sent.body.weekly.maxes.find((m) => m.lift === 'squat');
  ok(pubSquat.trend.some((p) => p.submax && p.value > weekSquat.value), 'the week holds a technique point above the strength day');
  eq(weekSquat.value, pubSquat.e1rm, 'and the rollup reports the strength day, the same figure as the dashboard headline');

  // The label under the headline: "Tested max" only for a max that was tested.
  store.update((s) => { s.maxes.squat = { value: 150, date: ago(5), source: 'tested', reps: 1 }; });
  sync.enqueueAll();
  await sync.flush({ force: true });
  const tested = sent.body.public.lifts.find((l) => l.lift === 'squat');
  eq(`${tested.tested} ${tested.maxSource}`, '150 tested', 'a max from a test day goes out as tested');
  store.update((s) => { s.maxes.squat = { value: 150, date: ago(5), source: 'estimated', reps: 1, fromLoad: 150, fromRPE: 10 }; });
  sync.enqueueAll();
  await sync.flush({ force: true });
  eq(sent.body.public.lifts.find((l) => l.lift === 'squat').maxSource, 'estimated',
     'and one typed into Settings as an estimate goes out as that');
}

/* ======================================================================
   17. The offline cache knows about every module
   ----------------------------------------------------------------------
   sw.js is cache-first. A module missing from ASSETS is fetched on first
   use and works — until the lifter is offline in a basement gym, where the
   import fails and the view that needs it does not open. meet.js was missing
   for exactly that long.
   ====================================================================== */
hr('17. Service worker assets');
{
  const { readFileSync, readdirSync } = await import('node:fs');
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const listed = new Set([...sw.matchAll(/'\.\/(js\/[^']+\.js)'/g)].map((m) => m[1]));
  const modules = [
    ...readdirSync(new URL('./', import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`),
    ...readdirSync(new URL('./views/', import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => `js/views/${f}`),
  ];
  ok(modules.length > 10, 'the app\'s modules are found on disk', `${modules.length}`);
  for (const m of modules) ok(listed.has(m), `sw.js caches ${m}`, 'add it to ASSETS and bump VERSION');
  ok(/const VERSION = 'v\d+';/.test(sw), 'and declares a VERSION, which is what makes an update install');
}

/* ======================================================================
   done
   ====================================================================== */
/* ======================================================================
   18. The script writes the sheet in one go
   ====================================================================== */
hr('18. Upsert against a fake sheet');
{
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const gs = readFileSync(new URL('../../server/appsscript/Code.gs', import.meta.url), 'utf8');

  // Just enough of SpreadsheetApp: a grid of values, a grid of formulas, and a call count.
  function fakeSheet(rows) {
    const vals = rows.map((r) => [...r]);
    const fx = rows.map((r) => r.map(() => ''));
    const calls = { get: 0, set: 0 };
    const width = () => Math.max(0, ...vals.map((r) => r.length));
    const sh = {
      calls, vals, fx,
      getLastRow: () => vals.length,
      getLastColumn: () => width(),
      setFrozenRows() {},
      appendRow(r) { vals.push([...r]); fx.push(r.map(() => '')); },
      getRange(row, col, nr = 1, nc = 1) {
        const cell = (i, j) => { while (vals.length < row + i) { vals.push([]); fx.push([]); } return [row - 1 + i, col - 1 + j]; };
        return {
          getValues() { calls.get++; return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const [a, b] = cell(i, j); return vals[a][b] ?? ''; })); },
          getFormulas() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const [a, b] = cell(i, j); return fx[a][b] || ''; })); },
          getValue() { calls.get++; const [a, b] = cell(0, 0); return vals[a][b] ?? ''; },
          setValues(v) {
            calls.set++;
            v.forEach((r, i) => r.forEach((x, j) => { const [a, b] = cell(i, j); vals[a][b] = x; fx[a][b] = typeof x === 'string' && x.startsWith('=') ? x : ''; }));
          },
        };
      },
    };
    return sh;
  }
  const sheets = {};
  const ctx = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => sheets[n] || null, insertSheet: (n) => (sheets[n] = fakeSheet([])) }) },
  });
  vm.runInContext(gs, ctx);
  const cols = vm.runInContext('SCHEMA.sessions.cols', ctx);
  const ci = (c) => cols.indexOf(c);

  const row = (key, label, extra = {}) => ({ key, date: '2026-10-01', label, tonnage: 1000, ...extra });
  eq(ctx.upsert_('sessions', [row('a', 'A'), row('b', 'B'), row('c', 'C')]), 3, 'a first push writes every row');
  const sh = sheets.sessions;
  eq(sh.vals.length, 4, 'under one header row');

  // The script's own Discord bookkeeping, and a formula he typed into a row the push does not touch.
  sh.vals[1][ci('discordMessageId')] = 'msg-a';
  sh.fx[2][ci('notes')] = '=1+1';
  sh.vals[2][ci('notes')] = 2;

  const before = { ...sh.calls };
  const many = Array.from({ length: 300 }, (_, i) => row(`n${i}`, `N${i}`));
  ctx.upsert_('sessions', [row('a', 'A2'), row('c', 'C2'), ...many, row('n5', 'N5-late')]);
  eq(sh.calls.set - before.set, 2, 'a 303-row push is two writes, not one per row');
  ok(sh.calls.get - before.get <= 3, 'and a couple of reads');
  eq(sh.vals[1][ci('label')], 'A2', 'an existing row is updated in place');
  eq(sh.vals[1][ci('discordMessageId')], 'msg-a', 'without wiping the Discord message id');
  eq(sh.vals[3][ci('label')], 'C2', 'a later row too');
  eq(sh.fx[2][ci('notes')], '=1+1', 'a formula in an untouched row in between stays a formula');
  eq(sh.vals[2][ci('label')], 'B', 'and its values stay');
  eq(sh.vals.length, 4 + 300, 'new rows are appended once each');
  eq(sh.vals.filter((r) => r[0] === 'n5').length, 1, 'a key sent twice in one push lands once');
  eq(sh.vals.find((r) => r[0] === 'n5')[ci('label')], 'N5-late', 'with the later version');

  const again = { ...sh.calls };
  ctx.upsert_('sessions', [row('a', 'A3')]);
  eq(sh.vals.length, 304, 'a resend never duplicates');
  eq(sh.calls.set - again.set, 1, 'one changed row is one write');
}

/* ======================================================================
   19. The morning weigh-in, from the app
   ====================================================================== */
hr('19. Weigh-ins on the wire');
{
  seed([]);
  store.update((s) => {
    s.bodyweightLog = [
      { date: ago(9), value: 94.0 }, { date: ago(3), value: 93.8 }, { date: ago(2), value: 93.6 },
      { date: ago(1), value: 93.5 }, { date: ago(0), value: 93.4 },
    ];
  });
  const cards = sync.weighInCards(store.getState(), { today: ago(0) });
  eq(cards.map((c) => c.date).join(), `${ago(1)},${ago(0)}`, 'only today\'s and yesterday\'s weigh-ins are offered to the channel');
  eq(cards[1].kg, 93.4, 'in kilos');
  near(cards[1].avg7, (93.8 + 93.6 + 93.5 + 93.4) / 4, 'with the week\'s average as of that morning', 0.006);
  near(cards[0].avg7, (93.8 + 93.6 + 93.5) / 3, 'yesterday\'s card is yesterday\'s average, not today\'s', 0.006);
  ok(cards.every((c) => c.unit === 'kg' && 'perWeek' in c && 'prevAvg7' in c), 'carrying the trend fields the script prints');

  sent = null;
  eq(store.getState().sync.queue.length, 0, 'no session is waiting');
  const res = await sync.requestWeighInPush();
  ok(res.ok && sent, 'a weigh-in pushes on its own, with nothing in the queue');
  eq(sent.body.weighIns.length, 2, 'carrying the recent weigh-ins');
  eq(sent.body.bodyweight.length, 5, 'and the whole log for the sheet');
  eq(store.getState().sync.pendingWeigh, false, 'the flag clears once the push lands');
  sent = null;
  const quiet = await sync.flush({});
  ok(quiet.skipped === 'nothing-queued' && !sent, 'and with it cleared, an ordinary flush has nothing to send');

  httpBody = '<html><body>Sign in</body></html>';
  const bad = await sync.requestWeighInPush();
  ok(!bad.ok, 'a push that fails');
  ok(!!store.getState().sync.pendingWeigh, 'leaves the weigh-in waiting for the next one');
  httpBody = null;
  store.update((s) => { s.sync.nextAttemptAt = null; s.sync.failures = 0; });
  const retry = await sync.flush({});
  ok(retry.ok && sent?.body.weighIns.length === 2, 'which sends it');
  eq(store.getState().sync.pendingWeigh, false, 'and clears it');

  store.update((s) => { s.settings.publicBodyweight = false; });
  await sync.flush({ force: true });
  eq(sent.body.public.bodyweight.length, 0, 'switched off, the public page gets no bodyweight');
  eq(sent.body.bodyweight.length, 5, 'while the private sheet still gets all of it');
  store.update((s) => { s.settings.publicBodyweight = true; });
  await sync.flush({ force: true });
  eq(sent.body.public.bodyweight.length, 5, 'and back on, it does');
}

/* ======================================================================
   19b. The Rewind, for friends
   ====================================================================== */
hr('19b. The public Rewind');
{
  seed([session('ses_old', '2026-08-10', 140), session('ses_new', '2026-08-15', 147.5)]);
  sync.enqueueAll();
  await sync.flush({ force: true });
  const few = sent.body.public.rewind;
  ok(few && typeof few === 'object' && !Array.isArray(few), 'the public file has a rewind block');
  eq(Object.keys(few).length, 0, 'two sessions are not yet a year worth a story');

  const many = Array.from({ length: 10 }, (_, i) => session(`ses_${i}`, `2026-09-${String(i * 2 + 1).padStart(2, '0')}`, 140 + i * 2.5));
  seed([session('ses_last_year', '2025-10-01', 130), ...many]);
  store.update((s) => { s.bodyweightLog = [{ date: '2026-09-01', value: 84 }, { date: '2026-09-19', value: 85.1 }]; });
  sync.enqueueAll();
  await sync.flush({ force: true });
  const rw = sent.body.public.rewind;
  eq(Object.keys(rw).join(','), '2026', 'ten sessions in 2026 make a Rewind, one in 2025 does not');
  eq(rw[2026].year, 2026, 'keyed by its year');
  eq(rw[2026].sessions, 10, 'counting that year’s sessions');
  eq(rw[2026].name, 'Daniel', 'with a first name only');
  eq(rw[2026].bodyweight.change, 1.1, 'and bodyweight, while it is public');
  const wire = JSON.stringify(rw);
  ok(!/Orlov|brace harder|Slept badly|"notes"|sessionRPE|readiness|"token"/.test(wire), 'and nothing private');

  store.update((s) => { s.settings.publicBodyweight = false; });
  await sync.flush({ force: true });
  eq(sent.body.public.rewind[2026].bodyweight, null, 'with bodyweight switched off for the public page, the Rewind has none either');
  store.update((s) => { s.settings.publicBodyweight = true; });
}

/* ======================================================================
   20. The weight channel, in the script
   ====================================================================== */
hr('20. Weigh-ins posted to their own channel');
{
  const { readFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const vm = await import('node:vm');
  const gs = readFileSync(new URL('../../server/appsscript/Code.gs', import.meta.url), 'utf8');

  // A sheet that can hold a Date in a cell, as Sheets does with "2026-12-15".
  function fakeSheet(rows) {
    const vals = rows.map((r) => [...r]);
    const width = () => Math.max(0, ...vals.map((r) => r.length));
    return {
      vals,
      getLastRow: () => vals.length,
      getLastColumn: () => width(),
      setFrozenRows() {},
      appendRow(r) { vals.push([...r]); },
      getRange(row, col, nr = 1, nc = 1) {
        const at = (i, j) => { while (vals.length < row + i) vals.push([]); return [row - 1 + i, col - 1 + j]; };
        return {
          getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const [a, b] = at(i, j); return vals[a][b] ?? ''; })); },
          getFormulas() { return Array.from({ length: nr }, () => Array.from({ length: nc }, () => '')); },
          setValues(v) { v.forEach((r, i) => r.forEach((x, j) => { const [a, b] = at(i, j); vals[a][b] = x; })); },
          setValue(x) { const [a, b] = at(0, 0); vals[a][b] = x; },
        };
      },
    };
  }
  const sheets = {};
  const props = { DISCORD_WEIGHT_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc' };
  const calls = [];
  let nextId = 100;
  const ctx = vm.createContext({
    SpreadsheetApp: { getActiveSpreadsheet: () => ({
      getSheetByName: (n) => sheets[n] || null,
      insertSheet: (n) => (sheets[n] = fakeSheet([])),
      getSpreadsheetTimeZone: () => 'UTC',
    }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null }) },
    Utilities: {
      formatDate: (d, tz, f) => d.toISOString().slice(0, 10),
      computeDigest: (alg, text) => Array.from(createHash('md5').update(text, 'utf8').digest()),
      DigestAlgorithm: { MD5: 'md5' }, Charset: { UTF_8: 'utf8' },
    },
    UrlFetchApp: { fetch: (url, opts) => {
      calls.push({ url, method: opts.method, body: JSON.parse(opts.payload) });
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ id: String(nextId++) }) };
    } },
  });
  vm.runInContext(gs, ctx);
  const cols = vm.runInContext('SCHEMA.bodyweight.cols', ctx);
  ok(['discordPostedAt', 'discordMessageId', 'discordHash'].every((c) => cols.includes(c)), 'the bodyweight tab keeps the channel\'s bookkeeping');

  const isoDay = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  const card = (date, value, extra = {}) => ({ date, value, unit: 'kg', kg: value, avg7: 93.6, prevAvg7: 94.0, perWeek: -0.3, entries: 9, spark: '▇▆▅▄', ...extra });

  ctx.upsert_('bodyweight', [{ date: isoDay(30), value: 95 }, { date: isoDay(1), value: 93.5 }, { date: isoDay(0), value: 93.4 }]);
  eq(ctx.postWeighIns_([card(isoDay(1), 93.5), card(isoDay(0), 93.4)]), 2, 'today\'s and yesterday\'s weights are posted');
  eq(calls.length, 2, 'one message each');
  ok(calls.every((c) => c.url === 'https://discord.com/api/webhooks/1/abc?wait=true'), 'to the weight channel\'s webhook, asking for the message back');
  ok(/93\.4 kg/.test(calls[1].body.embeds[0].title), 'the weight is the title');
  ok(/7-day average \*\*93\.6 kg\*\*/.test(calls[1].body.embeds[0].description), 'with the week\'s average under it');
  ok(/−0\.4 on the week before/.test(calls[1].body.embeds[0].description), 'and its change on the week before');
  ok(/−0\.30 kg a week/.test(calls[1].body.embeds[0].description), 'and the four-week trend');
  ok(calls.every((c) => c.body.allowed_mentions && c.body.allowed_mentions.parse.length === 0), 'and it can never ping anyone');

  const sh = sheets.bodyweight;
  const ci = (c) => sh.vals[0].indexOf(c);
  const rowFor = (d) => sh.vals.find((r) => r[ci('date')] === d);
  ok(rowFor(isoDay(0))[ci('discordMessageId')] === '101', 'the message id is kept with the day');

  calls.length = 0;
  ctx.upsert_('bodyweight', [{ date: isoDay(1), value: 93.5 }, { date: isoDay(0), value: 93.4 }]);
  eq(rowFor(isoDay(0))[ci('discordMessageId')], '101', 'a resend of the rows does not wipe it');
  eq(ctx.postWeighIns_([card(isoDay(1), 93.5), card(isoDay(0), 93.4)]), 0, 'the same weights again post nothing');
  eq(calls.length, 0, 'not a single request');

  ctx.upsert_('bodyweight', [{ date: isoDay(0), value: 93.2 }]);
  eq(ctx.postWeighIns_([card(isoDay(0), 93.2)]), 1, 'a corrected weight');
  eq(calls.length, 1, 'is one request');
  eq(calls[0].method, 'patch', 'that edits the message already there');
  ok(/\/messages\/101$/.test(calls[0].url), 'that one, by its id');

  calls.length = 0;
  eq(ctx.postWeighIns_([card(isoDay(30), 95)]), 0, 'a month-old weigh-in is never posted');
  eq(rowFor(isoDay(30))[ci('discordPostedAt')], 'backfill', 'and is marked so it is never considered again');
  eq(ctx.postWeighIns_([card(isoDay(5), 94)]), 0, 'a date with no row is skipped rather than posted unstamped');
  eq(calls.length, 0, 'so neither reached Discord');

  // Sheets hands "2026-12-15" back as a Date; the row must still be found.
  const dateKey = isoDay(2);
  sh.vals.push([new Date(`${dateKey}T00:00:00Z`), 93.6, 'kg']);
  const n = sh.vals.length;
  ctx.upsert_('bodyweight', [{ date: dateKey, value: 93.7 }]);
  eq(sh.vals.length, n, 'a day stored as a date is updated in place, not appended again');
  eq(sh.vals[n - 1][ci('value')], 93.7, 'with the new weight');

  delete props.DISCORD_WEIGHT_WEBHOOK_URL;
  eq(ctx.postWeighIns_([card(isoDay(0), 93.0)]), 0, 'without the property nothing is posted');
  eq(calls.length, 0, 'at all');
}


console.log(`\n\x1b[1m${fail ? '\x1b[31mFAILED' : '\x1b[32mPASSED'}\x1b[0m  ${pass} passed, ${fail} failed`);
if (problems.length) {
  console.log('\nFailures:');
  for (const p of problems) console.log('  ✗ ' + p);
}
process.exit(fail ? 1 : 0);
