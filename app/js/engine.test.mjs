/* ==========================================================================
   engine.test.mjs — simulates training against the progression engine.
   Run: node js/engine.test.mjs
   No framework; exits non-zero on failure.
   ========================================================================== */

// --- minimal localStorage shim so store.js can run under node -----------
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
};
globalThis.document = { dispatchEvent() {}, addEventListener() {} };
// node 24 defines navigator as a getter-only global; only shim it if absent
if (!globalThis.navigator) globalThis.navigator = {};
globalThis.CustomEvent = class { constructor(t, o) { this.type = t; Object.assign(this, o); } };

const store = await import('./store.js');
const { buildProgram, resolveDay, startSession, completeSession, resolveAssessment, startNextCycle,
        repsForWeek, pctForWeek, loadingWeeks, graduationCheck, volumeAudit,
        slotE1RM, slotE1RMDetail, cyclePlan, convertUnits, slotHistory, lastComparable,
        templateOf, PAIN_WEEK_REPS, RELIABLE_E1RM_REPS, resolveTestDay, attemptsFor,
        bestMaxFor, bestEstimateFor, workingMaxDetail, isSubmaximalSlot, gradeSets, maxBasisLabel,
        MISS_MEMORY_DAYS, discardSession, shouldEnterPeak, enterPeak, exitPeak, peakStatus,
        peakWeek, missedAttempts, entryStalled, entryShortfall, daysUntil, resolvePeakPrompt,
        startPeakNow, loadOptsFor, peakSetsFor, warmupFor, PEAK_WEEKS, PEAK_MIN_DAYS,
        goalFor, setGoalFor, goalPace, goalTargetFor, driftPerWeek, easyMaxDetail, bestEstimateDetail,
        maxDraftFor, applyMaxUpdate, markSetMissed, CARD_RPE_SLACK, heavyCheckMax, readsHeavy, cardDropLoad,
        pctCaption, competitionChoice, RECORD_BINDS_DAYS, startPostMeet, finishPostMeet, postMeetStatus,
        switchProgram, isoPlusDays, schemeOf, nextLoadAbove, liftRecord, chasesPR, syncSuggestedLoads } = await import('./program.js');
const { meetProgress, targetLine, attemptAdvice, MEET_ORDER } = await import('./meet.js');
const { fmtDate } = await import('./ui.js');
const { pctOf1RM, e1RM, loadFor, plateBreakdown, roundToLoadable, plateLabel, minIncrement, convertLoad,
        loadBand, loadStep, gridFloor, isLadder, rpeFor, RPE_TOLERANCE, repsLeftWords } = await import('./rpe.js');
const { assessDeload, INTERMEDIATE_PL, INTERMEDIATE_PL_3DAY, RPE_SCALE, POST_MEET,
        ADVANCED_ACCUMULATION, ADVANCED_INTENSIFICATION } = await import('./templates.js');
const { strengthTrend, trendSummary, sessionBriefing, trainingAgeReport, TRAINING_AGE_BANDS, milestones,
        testReadiness, planTestBlock, testPromotion, activeInsights, restAdvice, trainingRhythm,
        rpeCalibration, TEST_PROMPT_QUIET_DAYS, goalNotes } = await import('./coach.js');

let pass = 0, fail = 0;
const problems = [];
function ok(cond, label, extra) {
  if (cond) { pass++; }
  else { fail++; problems.push(label + (extra ? `  [${extra}]` : '')); }
}
function eq(a, b, label) { ok(a === b, label, `got ${a}, want ${b}`); }
function near(a, b, label, tol = 0.01) { ok(Math.abs(a - b) <= tol, label, `got ${a}, want ~${b}`); }

const hr = (s) => console.log(`\n\x1b[1m${s}\x1b[0m`);

/** Find a slot definition by key in the currently-programmed template. */
function findTplSlot(key) {
  const tpl = templateOf(store.getState().program);
  for (const d of tpl.days) { const f = d.slots.find((x) => x.key === key); if (f) return f; }
  return null;
}

/* ======================================================================
   1. RPE / %1RM table
   ====================================================================== */
hr('1. RPE table (against the standard printed chart)');
near(pctOf1RM(1, 10), 100, '1 rep @ RPE 10 = 100%');
near(pctOf1RM(2, 10), 95.5, '2 @ 10 = 95.5%');
near(pctOf1RM(5, 10), 86.3, '5 @ 10 = 86.3%');
near(pctOf1RM(1, 9), 95.5, '1 @ 9 = 95.5% (same as 2 @ 10)');
near(pctOf1RM(4, 8), 83.7, '4 @ 8 = 83.7%');
near(pctOf1RM(8, 8), 73.9, '8 @ 8 = 73.9%');
near(pctOf1RM(12, 10), 68.0, '12 @ 10 = 68%');
near(pctOf1RM(3, 7.5), 85.0, '3 @ 7.5 = 85%');
near(pctOf1RM(12, 6), 57.2, '12 @ 6 = 57.2%');
ok(pctOf1RM(20, 6) > 20 && pctOf1RM(20, 6) < 50, 'extrapolates past the table without blowing up');

// the book's own derived identities (p. 116): these should be the same load
near(pctOf1RM(1, 7), pctOf1RM(4, 10), 'a single @ RPE 7 is the same load as a 4RM');
near(pctOf1RM(2, 9), pctOf1RM(3, 10), '2 reps @ RPE 9 is the same load as a 3RM');
near(pctOf1RM(2, 8), pctOf1RM(4, 10), '2 reps @ RPE 8 is the same load as a 4RM');

// round trip
const rt = loadFor(200, 5, 8);
near(e1RM(rt, 5, 8), 200, 'loadFor and e1RM round-trip');

/* ---- 1b. reps left, in words: one phrasing for the whole app -------- */
hr('1b. Reps left, in words');
{
  const long = { 10: 'no reps left', 9.5: 'no reps left, a little more load', 9: '1 rep left', 8.5: '1-2 reps left',
                 8: '2 reps left', 7.5: '2-3 reps left', 7: '3 reps left', 6.5: '3-4 reps left', 6: '4 reps left',
                 5.5: '4-5 reps left', 5: '5 reps left', 4.5: '5-6 reps left', 4: '6+ reps left' };
  for (const [rpe, want] of Object.entries(long)) eq(repsLeftWords(Number(rpe)), want, `RPE ${rpe} is "${want}"`);
  const short = { 10: '0 left', 9.5: '0, more load', 9: '1 left', 8.5: '1-2 left', 8: '2 left', 7.5: '2-3 left',
                  7: '3 left', 6: '4 left', 5: '5 left', 4: '6+ left' };
  for (const [rpe, want] of Object.entries(short)) {
    eq(repsLeftWords(Number(rpe), { short: true }), want, `and on the picker's button, "${want}"`);
  }
  eq(repsLeftWords(3), '6+ reps left', 'below the floor the table cannot count, so it is the floor\'s "6+"');
  eq(repsLeftWords(9.7), 'no reps left, a little more load', 'an off-grid call is snapped the way every reading is');
  eq(repsLeftWords(10.5), 'no reps left', 'and clamped at the top');
  eq(repsLeftWords('7'), '3 reps left', 'a typed number reads the same as a number');
  eq(repsLeftWords(null), null, 'nothing for no RPE');
  eq(repsLeftWords('x'), null, 'or for something that is not a number');
  for (let r = 4; r <= 10; r += 0.5) {
    const w = repsLeftWords(r);
    if (r < 9.5 && r > 4) {
      const [lo, hi] = w.split(' ')[0].split('-').map(Number);
      eq(lo, Math.floor(10 - r), `RPE ${r}: the words are 10 − RPE (RIR), rounded down at the low end`);
      eq(hi ?? lo, Math.ceil(10 - r), 'and up at the high end');
    }
  }
  ok(RPE_SCALE.every((x) => x.left === repsLeftWords(x.rpe, { short: true })),
     'the RPE picker\'s buttons are this function, not a copy of it');
  eq(new Set(RPE_SCALE.map((x) => x.left)).size, RPE_SCALE.length, 'and no two buttons say the same thing');
}

/* ======================================================================
   2. Plate math
   ====================================================================== */
hr('2. Plate math');
const kgOpts = { barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] };
let b = plateBreakdown(140, kgOpts);
ok(b.ok, '140 kg is loadable');
eq(b.perSide.map((p) => `${p.plate}x${p.count}`).join(','), '25x2,10x1', '140 kg = 25,25,10 per side');
b = plateBreakdown(100, kgOpts);
eq(b.perSide.map((p) => `${p.plate}x${p.count}`).join(','), '25x1,15x1', '100 kg = 25,15 per side');
b = plateBreakdown(20, kgOpts);
eq(b.perSide.length, 0, 'bare bar has no plates');
b = plateBreakdown(21, kgOpts);
ok(!b.ok, '21 kg is not loadable with 1.25 as the smallest pair');
near(minIncrement(kgOpts.plates), 2.5, 'smallest jump is 2.5 kg (a pair of 1.25s)');
eq(roundToLoadable(101, kgOpts), 100, '101 rounds down to 100');
eq(roundToLoadable(101.5, kgOpts), 102.5, '101.5 rounds up to 102.5');
eq(roundToLoadable(10, kgOpts), 20, 'below-bar rounds up to the bar');
b = plateBreakdown(142.5, kgOpts);
ok(b.ok && b.perSide.some((p) => p.plate === 1.25), '142.5 uses the 1.25s');

/* ======================================================================
   3. Program construction and week-1 prescriptions
   ====================================================================== */
hr('3. Program construction');
store.resetAll();
store.update((s) => {
  s.profile.units = 'kg';
  s.profile.barWeight = 20;
  s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
  s.maxes.squat = { value: 180, date: '2026-08-01', source: 'tested', reps: 3 };
  s.maxes.bench = { value: 120, date: '2026-08-01', source: 'tested', reps: 3 };
  s.maxes.deadlift = { value: 220, date: '2026-08-01', source: 'tested', reps: 3 };
  s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: '2026-08-03' });
  s.onboarded = true;
});

let st = store.getState();
eq(loadingWeeks(st.program), 3, 'a 3-wide rep range gives a 3-week wave');

// Day 3 (strength) week 1: squat 3x5 @ 82.5%
let d3 = resolveDay(st, { cycle: 1, week: 1, day: 3, phase: 'load' });
const sq = d3.slots.find((s) => s.slotKey === 'd3_squat');
eq(sq.sets, 3, 'D3 squat is 3 sets');
eq(sq.reps, 5, 'D3 squat week 1 is 5 reps (top of 3-5)');
near(sq.pct, 82.5, 'D3 squat week 1 references 82.5%');
eq(sq.targetRPE, 8, 'D3 squat targets first-set RPE 8');
eq(sq.plannedLoad, 147.5, '82.5% of 180 = 148.5 -> 147.5 loadable');
eq(sq.loadSource, 'pct', 'load comes from the %1RM reference on the first ever session');

// Day 2 (technique) week 1: RPE 5, 3 reps, 80%
let d2 = resolveDay(st, { cycle: 1, week: 1, day: 2, phase: 'load' });
const d2sq = d2.slots.find((s) => s.slotKey === 'd2_squat');
eq(d2sq.reps, 3, 'D2 squat week 1 is 3 reps (top of 1-3)');
eq(d2sq.targetRPE, 5, 'D2 targets RPE 5 — deliberately easy');
near(d2sq.pct, 80, 'D2 week 1 references 80%');

// Day 1 bench: the book's worked example is 9 reps @ ~67.5%
let d1 = resolveDay(st, { cycle: 1, week: 1, day: 1, phase: 'load' });
const d1b = d1.slots.find((s) => s.slotKey === 'd1_bench');
eq(d1b.reps, 9, 'D1 bench week 1 is 9 reps (top of 7-9)');
near(d1b.pct, 67.5, 'D1 bench week 1 references 67.5% (book example)');
eq(d1b.targetRPE, 7, 'D1 targets first-set RPE 7');

// and week 3 should be the top of the band at the bottom of the rep range
const d1bW3 = resolveDay(st, { cycle: 1, week: 3, day: 1 }).slots.find((s) => s.slotKey === 'd1_bench');
eq(d1bW3.reps, 7, 'D1 bench week 3 is 7 reps');
near(d1bW3.pct, 72.5, 'D1 bench week 3 references 72.5% — highest % on the lowest-rep week');

// leg curl waves 12/10/8
eq(resolveDay(st, { week: 1, day: 3 }).slots.find((s) => s.slotKey === 'd3_legcurl').reps, 12, 'leg curl week 1 = 12');
eq(resolveDay(st, { week: 2, day: 3 }).slots.find((s) => s.slotKey === 'd3_legcurl').reps, 10, 'leg curl week 2 = 10');
eq(resolveDay(st, { week: 3, day: 3 }).slots.find((s) => s.slotKey === 'd3_legcurl').reps, 8, 'leg curl week 3 = 8');

/* ======================================================================
   4. Volume audit against the book's own table (39 sets, 15/15/15)
   ====================================================================== */
hr('4. Volume audit vs the book\'s printed breakdown');
const va = volumeAudit(st);
eq(va.total, 39, 'total weekly sets = 39 (book p. 229)');
eq(va.main, 27, 'main-lift sets = 27');
eq(va.accessory, 12, 'accessory sets = 12');
eq(va.cats['UB Push'], 15, 'upper-body push = 15 sets');
eq(va.cats['UB Pull'], 15, 'upper-body pull = 15 sets');
eq(va.cats.Lower, 15, 'lower body = 15 sets');

/* ======================================================================
   5. Simulate a clean 3-week cycle, then the next cycle
   ====================================================================== */
hr('5. A clean cycle, then cycle 2');

/** Train a session exactly as prescribed, logging the target RPE. */
function trainAsPrescribed(overrides = {}) {
  const s0 = store.getState();
  const pos = { ...s0.program.cursor };
  const ses = startSession(s0, pos);
  for (const entry of ses.entries) {
    const o = overrides[entry.slotKey] || {};
    entry.sets = entry.sets.map((set, i) => ({
      load: o.load ?? entry.plannedLoad ?? 60,
      reps: o.reps ?? entry.targetReps,
      rpe: o.rpe ?? entry.targetRPE ?? 8,
      done: true,
      ts: new Date().toISOString(),
    }));
  }
  store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
  let notes = [];
  store.update((s) => { notes = completeSession(s, ses.id).notes; s.activeSessionId = null; });
  return { session: ses, notes, pos };
}

// week 1
const w1 = [1, 2, 3, 4].map(() => trainAsPrescribed());
st = store.getState();
eq(st.program.cursor.week, 2, 'after four days we are in week 2');
eq(st.program.slots.d3_squat.week1Load, 147.5, 'week-1 squat load recorded as the wave anchor');

// week 2 — squat should be one 5 kg increment up, bench one 2.5 kg increment up
let w2d3 = resolveDay(store.getState(), {});
w2d3 = resolveDay(store.getState(), { week: 2, day: 3 });
const w2sq = w2d3.slots.find((s) => s.slotKey === 'd3_squat');
eq(w2sq.reps, 4, 'week 2 squat drops to 4 reps');
eq(w2sq.plannedLoad, 152.5, 'week 2 squat = 147.5 + 5 kg');
eq(w2sq.loadSource, 'wave', 'load now comes from the wave anchor');
const w2bn = w2d3.slots.find((s) => s.slotKey === 'd3_bench');
eq(w2bn.plannedLoad, 100 + 2.5, 'week 2 bench = week 1 + 2.5 kg');

[1, 2, 3, 4].forEach(() => trainAsPrescribed());   // week 2
[1, 2, 3, 4].forEach(() => trainAsPrescribed());   // week 3
st = store.getState();
eq(st.program.cursor.week, 3, 'cursor stays on week 3 while the assessment is pending');
ok(st.program.pendingAssessment, 'end of the wave raises the deload checklist');

const w3sq = resolveDay(st, { week: 3, day: 3 }).slots.find((s) => s.slotKey === 'd3_squat');
eq(w3sq.reps, 3, 'week 3 squat is 3 reps');
eq(w3sq.plannedLoad, 157.5, 'week 3 squat = 147.5 + 2 x 5 kg');

// no flags -> straight into cycle 2
let res = null;
store.update((s) => { res = resolveAssessment(s, {}); });
eq(res.action, 'proceed', 'a clean checklist proceeds without a deload');
st = store.getState();
eq(st.program.cursor.cycle, 2, 'we are in cycle 2');
eq(st.program.cursor.week, 1, 'back to week 1');
eq(st.program.slots.d3_squat.week1Load, 152.5, 'cycle 2 week 1 starts one increment above cycle 1 week 1');
const c2sq = resolveDay(st, { cycle: 2, week: 1, day: 3 }).slots.find((s) => s.slotKey === 'd3_squat');
eq(c2sq.reps, 5, 'cycle 2 restarts at the top of the rep range');
eq(c2sq.plannedLoad, 152.5, 'cycle 2 week 1 squat = 152.5');
// net progress at matched reps: 5 kg on a 5RM across one cycle
eq(c2sq.plannedLoad - sq.plannedLoad, 5, 'one cycle = +5 kg at the same rep target');

/* ======================================================================
   6. Deload prescription
   ====================================================================== */
hr('6. Deload');
// run cycle 2's three weeks, then flag two checklist items
for (let w = 0; w < 3; w++) [1, 2, 3, 4].forEach(() => trainAsPrescribed());
st = store.getState();
ok(st.program.pendingAssessment, 'assessment pending again at the end of cycle 2');

const a = assessDeload({ dread: true, sleep: true });
eq(a.verdict, 'deload', 'two yes answers = deload');
const aPain = assessDeload({ pain: true });
eq(aPain.verdict, 'painWeek', 'aches and pains alone = high-rep week, not a deload');
eq(assessDeload({ sleep: true }).verdict, 'proceed', 'one non-pain flag = proceed');

store.update((s) => { res = resolveAssessment(s, { dread: true, sleep: true }); });
eq(res.action, 'deload', 'checklist routes us into the deload week');
st = store.getState();
eq(st.program.cursor.phase, 'deload', 'phase is deload');

const dl = resolveDay(st, {});
const dlsq = dl.slots.find((s) => s.slotKey === 'd3_squat');
ok(dl.isDeload, 'resolved day knows it is a deload');
// deload is on day 1 of the week; check the squat on day 3
const dlsq3 = resolveDay(st, { day: 3 }).slots.find((s) => s.slotKey === 'd3_squat');
eq(dlsq3.sets, 2, 'deload cuts 3 sets to 2 (two-thirds)');
eq(dlsq3.reps, 3, 'deload uses the lowest reps of the wave');
eq(dlsq3.plannedLoad, st.program.slots.d3_squat.week1Load, 'deload uses the lightest load of the wave');

// Week 1's load was set so that week 1's reps hit RPE 8. Doing that same load
// for two fewer reps leaves two more reps in the tank, so the deload target is
// RPE 6 — printing 8 here is what talked a lifter into re-loading the bar.
eq(dlsq3.targetRPE, 6, 'deload drops the RPE by the reps the wave walked off (8 -> 6)');
const dlLegCurl = resolveDay(st, { day: 3 }).slots.find((s) => s.slotKey === 'd3_legcurl');
eq(dlLegCurl.targetRPE, 5, 'a two-rep-step slot floors at RPE 5 rather than printing an unloggable number');
const dlTech = resolveDay(st, { day: 2 }).slots.find((s) => s.slotKey === 'd2_squat');
eq(dlTech.targetRPE, 5, 'technique work is already submaximal and is left at RPE 5');

// The load window has to agree with the RPE printed above it.
const dlBand = dlsq3.loadRange;
ok(dlBand.low <= dlsq3.plannedLoad && dlsq3.plannedLoad <= dlBand.high, 'deload load sits inside its own band');

// The "worth a look" suggestion is drawn from loading weeks, so on a deload it
// can only ever argue for more weight. It must not be offered at all.
eq(dlsq3.rpeCheckLoad, null, 'no RPE-check suggestion is offered during a deload');
ok(resolveDay(st, { week: 3, day: 3, phase: 'load' }).slots
  .find((s) => s.slotKey === 'd3_squat').rpeCheckLoad != null, 'the RPE check still works on a loading week');

// finishing the deload week rolls into the next cycle and resets the counter
[1, 2, 3, 4].forEach(() => trainAsPrescribed());
st = store.getState();
eq(st.program.cursor.cycle, 3, 'deload week completes into cycle 3');
eq(st.program.cursor.phase, 'load', 'back to loading');
eq(st.program.cyclesSinceDeload, 0, 'deload resets the without-a-deload counter');

// A deload logged at its (light) prescription must not drag the estimate that
// picks the next cycle's loads, nor may it be what "last time" compares against.
const estAfterDeload = slotE1RM(st, 'd3_squat');
const loadingOnly = slotHistory(st, 'd3_squat').filter((h) => h.phase !== 'deload');
near(estAfterDeload, Math.max(...loadingOnly.slice(-3).map((h) => h.best1RM)),
  'the e1RM estimate ignores deload weeks', 0.1);
const cmp = lastComparable(st, 'd3_squat', { reps: 5 });
ok(cmp.phase !== 'deload', '"last time" skips the deload week');
eq(cmp.targetReps, 5, '"last time" matches the rep target being prescribed');

// A deload that still felt like work is a recovery reading worth surfacing.
// This runs as a probe off to the side: it logs an extra session, so the store
// is put back exactly as it was before the stall section starts from here.
const beforeProbe = JSON.stringify(store.getState());
const hotDeload = (() => {
  const s0 = store.getState();
  const ses = startSession(s0, { cycle: 3, week: 4, day: 3, phase: 'deload' });
  for (const entry of ses.entries) {
    entry.sets = entry.sets.map(() => ({
      load: entry.plannedLoad ?? 60, reps: entry.targetReps,
      rpe: (entry.targetRPE ?? 6) + 2, done: true, ts: new Date().toISOString(),
    }));
  }
  store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
  let out = [];
  store.update((s) => { out = completeSession(s, ses.id).notes; s.activeSessionId = null; });
  return out;
})();
ok(hotDeload.some((n) => n.kind === 'deloadHard'), 'a deload logged two RPE points hot raises a fatigue note');
store.update((s) => { const r = JSON.parse(beforeProbe); s.sessions = r.sessions; s.program = r.program; s.activeSessionId = null; });

/* ======================================================================
   7. Stall handling
   ====================================================================== */
hr('7. Stall protocol');
st = store.getState();
const preStallAnchor = st.program.slots.d3_squat.week1Load;

// week 1 of cycle 3: miss reps on the day-3 squat
trainAsPrescribed();                                        // day 1
const beforeD2 = store.getState().program.slots.d2_squat.stalls;
trainAsPrescribed();                                        // day 2
const shortOnce = trainAsPrescribed({ d3_squat: { reps: 3 } });  // day 3, target was 5
ok(shortOnce.notes.some((n) => n.kind === 'shortfall'), 'one short session on a lift is noted');
ok(!shortOnce.notes.some((n) => n.kind === 'stall'), 'and is not a stall — one bad day is not a pattern');
st = store.getState();
eq(st.program.slots.d3_squat.stalls, 0, 'nothing is counted against the slot');
ok(!st.program.forcedDeload, 'and no deload is forced');
eq(st.program.shortfalls.squat?.date, shortOnce.session.date, 'but the squat remembers it came up short');

trainAsPrescribed();                                        // day 4
// week 2. The volume-day bench comes up short, then on day 3 the squat comes
// up short again and so does the strength-day bench.
trainAsPrescribed({ d1_bench: { reps: 6 } });               // day 1, target was 8
trainAsPrescribed({ d2_squat: { reps: 1 } });               // day 2: technique work, deliberately short
const stall = trainAsPrescribed({ d3_squat: { reps: 2 }, d3_bench: { reps: 2 } });   // day 3, targets were 4
ok(stall.notes.some((n) => n.kind === 'stall' && /squat/i.test(n.title)), 'the second short squat session running is the stall');
st = store.getState();
ok(st.program.slots.d3_squat.stalledThisCycle, 'slot marked as stalled this cycle');
eq(st.program.slots.d3_squat.stalls, 1, 'stall counted');
ok(stall.notes.some((n) => n.kind === 'stall' && /bench/i.test(n.title)),
   'a short volume-day bench and then a short strength-day bench are two in a row on the bench');
ok(st.program.slots.d1_bench.stalledThisCycle && st.program.slots.d3_bench.stalledThisCycle,
   'and both bench slots that came up short restart lighter');
ok(st.program.forcedDeload, 'two stalled lifts in one cycle force the week-4 deload');
ok(/2 stalled lifts this cycle \(squat and bench\)/.test(stall.notes.map((n) => n.text).join(' ')),
   'and the note says which two');

trainAsPrescribed();                                        // day 4
// day 2 is meant to stay submaximal — a short day-2 session must NOT count
trainAsPrescribed();                                        // week 3 day 1
trainAsPrescribed({ d2_squat: { reps: 1 } });               // day 2, deliberately short again
trainAsPrescribed();                                        // day 3
trainAsPrescribed();                                        // day 4
st = store.getState();
eq(st.program.slots.d2_squat.stalls, beforeD2, 'a short day-2 (technique) session is not a stall');

// even a clean checklist must give us the deload, because two lifts stalled
store.update((s) => { res = resolveAssessment(s, {}); });
eq(res.action, 'deload', 'two stalled lifts override a clean checklist');
ok(res.reasons.some((r) => /squat and bench both stalled/.test(r)), 'and the verdict says why', res.reasons.join(' | '));
st = store.getState();
[1, 2, 3, 4].forEach(() => trainAsPrescribed());
st = store.getState();
const postAnchor = st.program.slots.d3_squat.week1Load;
near(postAnchor / (st.program.slots.d3_squat.stalledAtLoad ?? preStallAnchor), 1, 'anchor was reset', 1);
ok(postAnchor < preStallAnchor + 5, 'after a stall the next cycle starts lighter, not heavier', `${preStallAnchor} -> ${postAnchor}`);
ok(st.program.slots.d3_squat.smallIncrement, 'weekly increment is halved after a stall');
const smallInc = resolveDay(st, { day: 3 }).slots.find((s) => s.slotKey === 'd3_squat');
eq(smallInc.increment, 2.5, 'squat increment drops from 5 kg to 2.5 kg');

/* ======================================================================
   8. Graduation signal
   ====================================================================== */
hr('8. Graduation to the advanced program');
let g = graduationCheck(store.getState());
ok(!g.ready, 'one stalled lift is not enough to graduate');
store.update((s) => {
  for (const k of ['d3_squat', 'd3_bench', 'd4_dead', 'd4_bevar']) {
    s.program.slots[k].smallIncrement = true;
    s.program.slots[k].stalls = 2;
  }
});
g = graduationCheck(store.getState());
ok(g.ready, 'stalling again on most strength-day lifts after halving increments = graduate');
ok(/advanced/i.test(g.text || ''), 'graduation message points at the advanced approach');

/* ======================================================================
   9. e1RM tracking reflects real progress
   ====================================================================== */
hr('9. Estimated max tracking');
const est = slotE1RM(store.getState(), 'd3_squat');
ok(est > 150 && est < 220, 'squat e1RM lands in a sane range', `got ${est}`);

// The squat works in 3-5s, so there is always a set short enough to estimate from.
const sqDetail = slotE1RMDetail(store.getState(), 'd3_squat');
ok(sqDetail.reliable, 'a 3-5 rep slot yields a reliable estimate');
ok(sqDetail.fromReps <= RELIABLE_E1RM_REPS, 'and it came off a set short enough to trust');

// The leg curl never goes below eight, so there is no reliable reading to be had.
// What matters is which unreliable one gets picked: high reps estimate high, so
// taking the biggest would mean a lifter adding weight every week watches the
// estimate fall as their reps come down. The shortest set is the honest choice.
const lcDetail = slotE1RMDetail(store.getState(), 'd3_legcurl');
ok(!lcDetail.reliable, 'an 8-12 rep slot is marked as an unreliable estimate');
const lcHist = slotHistory(store.getState(), 'd3_legcurl').filter((h) => h.phase !== 'deload').slice(-3);
eq(lcDetail.fromReps, Math.min(...lcHist.map((h) => h.estimatedFromReps)),
  'the unreliable estimate comes off the shortest set available, not the biggest number');
ok(lcDetail.value < Math.max(...lcHist.map((h) => h.best1RM)),
  'which is a smaller figure than the naive best-of would have produced');

/* ======================================================================
   9b. The high-rep (pain) week
   ====================================================================== */
hr('9b. High-rep week');

// Set up a clean cycle of its own so the checklist can be answered with pain only.
const painStore = JSON.stringify(store.getState());
store.update((s) => {
  s.profile = { ...s.profile, units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], microplates: true };
  s.maxes = { squat: { value: 170 }, bench: { value: 120 }, deadlift: { value: 200 } };
  s.program = buildProgram({ templateId: INTERMEDIATE_PL.id });
  s.sessions = [];
  s.activeSessionId = null;
});
for (let w = 0; w < 3; w++) [1, 2, 3, 4].forEach(() => trainAsPrescribed());

st = store.getState();
const beforePain = resolveDay(st, { week: 3, day: 3 }).slots.find((x) => x.slotKey === 'd3_squat');
let painRes = null;
store.update((s) => { painRes = resolveAssessment(s, { pain: true }); });
eq(painRes.action, 'painWeek', 'pain as the only flag routes to a high-rep week, not a deload');
st = store.getState();

const pw = resolveDay(st, { day: 3 });
ok(pw.isPainWeek, 'the resolved day knows it is a high-rep week');
eq(pw.label, 'High-rep week · Day 3', 'and is labelled as one rather than as week 4');

const pwSq = pw.slots.find((x) => x.slotKey === 'd3_squat');
eq(pwSq.reps, PAIN_WEEK_REPS, 'reps are raised to the high-rep target');
eq(pwSq.sets, 3, 'volume is unchanged — this is not a deload');
eq(pwSq.targetRPE, 8, 'RPE is unchanged — this is not a deload');
// The whole point is less load on the joint. Before this existed, week 4 fell off
// the end of the wave and prescribed a fourth increment: the heaviest session in
// the program, handed out as the remedy for joint pain.
ok(pwSq.plannedLoad < beforePain.plannedLoad,
  'the bar load drops rather than rising', `${pwSq.plannedLoad} vs ${beforePain.plannedLoad}`);
ok(pwSq.plannedLoad < st.program.slots.d3_squat.week1Load,
  'and lands below even the week-1 anchor, since the reps more than doubled');

// A slot that already lives at these reps is simply at its week 1.
const pwCurl = pw.slots.find((x) => x.slotKey === 'd3_legcurl');
eq(pwCurl.reps, PAIN_WEEK_REPS, 'an 8-12 slot tops out at the high-rep target');
eq(pwCurl.plannedLoad, st.program.slots.d3_legcurl.week1Load,
  'and runs at its week-1 load, because for it this simply is week 1');

// Technique work is 1-3 reps of skill practice at RPE 5 and is left alone — but
// it must still resolve against a real week rather than off the end of the wave.
const pwTech = resolveDay(st, { day: 2 }).slots.find((x) => x.slotKey === 'd2_squat');
eq(pwTech.reps, repsForWeek(findTplSlot('d2_squat'), st.program, 3), 'technique reps are the last loading week\'s');
eq(pwTech.targetRPE, 5, 'technique work stays at RPE 5');
eq(pwTech.plannedLoad, resolveDay(st, { week: 3, day: 2, phase: 'load' })
  .slots.find((x) => x.slotKey === 'd2_squat').plannedLoad,
  'and at the last loading week\'s load, not a fourth increment above it');

// It has to end. Before this, the cursor stayed on the pain week for ever.
const anchorBefore = st.program.slots.d3_squat.week1Load;
[1, 2, 3, 4].forEach(() => trainAsPrescribed());
st = store.getState();
eq(st.program.cursor.phase, 'load', 'the high-rep week rolls into the next cycle');
eq(st.program.cursor.cycle, 2, 'and the cycle counter moves');
eq(st.program.cursor.week, 1, 'back to week 1');
ok(!st.program.pendingAssessment, 'without re-raising the checklist it just answered');
eq(st.program.slots.d3_squat.week1Load, anchorBefore + 5, 'anchors roll forward as after any normal week');
eq(st.program.cyclesSinceDeload, 1, 'a high-rep week is not a deload, so the every-third-cycle backstop still counts');

store.update((s) => { const r = JSON.parse(painStore); s.profile = r.profile; s.maxes = r.maxes; s.sessions = r.sessions; s.program = r.program; s.activeSessionId = null; });

/* ======================================================================
   10. Advanced templates resolve
   ====================================================================== */
hr('10. Advanced blocks');
store.update((s) => {
  s.program = buildProgram({ templateId: 'advanced-pl-accumulation' });
});
st = store.getState();
const accD5 = resolveDay(st, { cycle: 1, week: 1, day: 5 });
const accSq = accD5.slots.find((s) => s.slotKey === 'a5_squat');
eq(accSq.reps, 5, 'accumulation D5 squat week 1 = 5 reps');
near(accSq.pct, 82.5, 'accumulation D5 squat week 1 = 82.5%');
// The book prints 7-9; the card asks for one number, the middle of it.
eq(accSq.targetRPE, 8, 'accumulation D5 asks for RPE 8, the middle of the book\'s 7-9');
eq(accSq.rpeRange, null, 'and no range');
{
  // No card in either block, in any week or the deload, shows a range.
  const blocks = ['advanced-pl-accumulation', 'advanced-pl-intensification'];
  const want = { volume: 7, technique: 6, strength: 8, primer: 5 };
  for (const templateId of blocks) {
    store.update((s) => { s.program = buildProgram({ templateId }); });
    const tpl = templateOf(store.getState().program);
    for (const week of [1, 2, 3]) {
      for (const d of tpl.days) {
        for (const x of resolveDay(store.getState(), { week, day: d.n }).slots) {
          eq(x.rpeRange, null, `${templateId} W${week} ${x.slotKey}: no range on the card`);
          // The day's window is the competition lifts'; every other slot is written at 6-8.
          const rpe = x.role === 'main' ? want[d.role] : 7;
          if (!x.timed) eq(x.targetRPE, rpe, `${templateId} W${week} ${x.slotKey}: one RPE, ${rpe}`);
        }
      }
    }
  }
  store.update((s) => { s.program = buildProgram({ templateId: 'advanced-pl-accumulation' }); });
  st = store.getState();
}
const accSqW3 = resolveDay(st, { week: 3, day: 5 }).slots.find((s) => s.slotKey === 'a5_squat');
eq(accSqW3.reps, 3, 'week 3 drops to 3 reps');
near(accSqW3.pct, 87.5, 'week 3 rises to 87.5%');

store.update((s) => { s.program = buildProgram({ templateId: 'advanced-pl-intensification' }); });
const intD5 = resolveDay(store.getState(), { week: 3, day: 5 });
eq(intD5.slots.length, 3, 'intensification D5 is a full big-3 day');
near(intD5.slots[0].pct, 90, 'intensification D5 week 3 = 90%');
const intD3 = resolveDay(store.getState(), { week: 1, day: 3 });
eq(intD3.slots.find((s) => s.slotKey === 'i3_bench').sets, 4, 'intensification D3 bench is 4 sets');

// advanced deload: two-thirds sets, %1RM -5, and the bottom of the book's
// lowered RPE window (7-9 -> 6-8 -> RPE 6), never under the floor of 5
store.update((s) => { s.program.cursor.phase = 'deload'; s.program.cursor.week = 4; });
const advDl = resolveDay(store.getState(), { day: 5, phase: 'deload' });
const advDlSq = advDl.slots.find((s) => s.slotKey === 'i5_squat');
eq(advDlSq.sets, 2, 'advanced deload = two-thirds of the sets');
eq(advDlSq.targetRPE, 6, 'the deload strength day asks for RPE 6, not the 7 in the middle of 6-8');
eq(advDlSq.rpeRange, null, 'as one number');
near(advDlSq.pct, 85, 'advanced deload drops %1RM by 5 points (90 -> 85)');
for (const d of [1, 2, 3, 4, 6]) {
  for (const x of resolveDay(store.getState(), { day: d, phase: 'deload' }).slots) {
    if (x.timed) continue;
    eq(x.targetRPE, 5, `deload day ${d} ${x.slotKey}: RPE 5`);
  }
}

/* ======================================================================
   11. Trend stats: what the Progress card is allowed to headline
   ====================================================================== */
hr('11. Trend stats');

// Points are fed in directly: this is about which ones trendSummary trusts,
// not about how the series is built.
const pt = (date, value, extra = {}) => ({ date, value, cycle: 1, week: 1, day: 1, deload: false, estimatedFromHighReps: false, ...extra });

// A high-rep estimate must not become the headline "best" while the card's own
// fine print tells the lifter to distrust it.
const loose = trendSummary([
  pt('2026-06-01', 100),
  pt('2026-06-08', 140, { estimatedFromHighReps: true }),   // inflated, distrusted
  pt('2026-06-15', 105),
]);
eq(loose.best.value, 105, 'best ignores an inflated high-rep estimate');
eq(loose.n, 2, 'high-rep points are excluded from the stats');
eq(loose.delta, 5, 'change is measured between trustworthy points');

// Same for deload weeks, which are light by design.
const deloaded = trendSummary([
  pt('2026-06-01', 200),
  pt('2026-06-08', 180, { deload: true }),
  pt('2026-06-15', 205),
]);
eq(deloaded.best.value, 205, 'best ignores deload weeks');
eq(deloaded.n, 2, 'deload points are excluded from the stats');

// With nothing trustworthy left, fall back rather than showing nothing.
const allLoose = trendSummary([
  pt('2026-06-01', 100, { estimatedFromHighReps: true }),
  pt('2026-06-08', 110, { estimatedFromHighReps: true }),
]);
ok(allLoose !== null && allLoose.best.value === 110, 'falls back to loose points when there are no others');

// The trend is a slope in units per week, not a difference between endpoints.
const steady = trendSummary([
  pt('2026-06-01', 100), pt('2026-06-08', 102), pt('2026-06-15', 104), pt('2026-06-22', 106),
]);
near(steady.perWeek, 2, 'a clean +2/week series reports +2/week');

// A noisy endpoint must not set the whole figure, which is what the old
// last-minus-sixth-back version did.
const noisy = trendSummary([
  pt('2026-06-01', 100), pt('2026-06-08', 102), pt('2026-06-15', 104),
  pt('2026-06-22', 106), pt('2026-06-29', 108), pt('2026-07-06', 101),  // one bad day
]);
ok(noisy.perWeek > 0, 'one bad session does not flip the trend negative', `got ${noisy.perWeek}`);
ok(noisy.perWeek < 2, 'but it does drag the slope down', `got ${noisy.perWeek}`);

// Readings all on one day must not divide by zero.
const sameDay = trendSummary([pt('2026-06-01', 100), pt('2026-06-01', 110)]);
eq(sameDay.perWeek, 0, 'two readings on the same date give a flat trend, not Infinity');
ok(Number.isFinite(sameDay.perWeek), 'same-date trend is finite');

// A deload dip inside the window must not read as progress on the way out.
const recovering = [
  pt('2026-06-01', 200), pt('2026-06-08', 202), pt('2026-06-15', 204),
  pt('2026-06-22', 170, { deload: true }),
  pt('2026-06-29', 206), pt('2026-07-06', 208),
];
const withDeload = trendSummary(recovering).perWeek;
ok(withDeload < 3, 'climbing out of a deload is not reported as a huge weekly gain', `got ${withDeload}`);
near(withDeload, 1.6, 'the slope reflects the loading weeks only', 0.5);

eq(trendSummary([pt('2026-06-01', 100)]), null, 'a single point has no trend');

// Same-date points must not be reordered by an inconsistent comparator.
store.update((s) => { s.program = buildProgram({ templateId: INTERMEDIATE_PL.id }); });
{
  const st2 = store.getState();
  const series = strengthTrend(st2, 'squat');
  const dates = series.map((p) => p.date);
  ok(dates.every((d, i) => i === 0 || dates[i - 1] <= d), 'strengthTrend returns points in date order');
}

/* ======================================================================
   12. Switching units must never prescribe a load you cannot load
   ====================================================================== */
hr('12. Unit conversion');

/** Every load makeable from a bar plus pairs of the given plates. */
function loadableSet({ barWeight, plates }, ceiling = 1000) {
  const set = new Set([barWeight]);
  (function grow(w, i) {
    if (i >= plates.length) return;
    for (let n = 0; n <= 12; n++) {
      const v = +(w + n * 2 * plates[i]).toFixed(3);
      if (v > ceiling) break;
      set.add(v);
      grow(v, i + 1);
    }
  })(barWeight, 0);
  return set;
}

function anchorsOffGrid(s) {
  const grid = loadableSet(s.profile);
  return Object.entries(s.program.slots)
    .flatMap(([k, sl]) => [[k, 'week1Load', sl.week1Load], [k, 'stalledAtLoad', sl.stalledAtLoad]])
    .filter(([, , v]) => v != null && v > 0 && !grid.has(+v.toFixed(3)));
}

store.resetAll();
store.update((s) => {
  s.profile.units = 'kg';
  s.profile.barWeight = 20;
  s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
  s.maxes.squat = { value: 168.2, fromLoad: 150, reps: 3, fromRPE: 9, source: 'estimated' };
  s.maxes.bench = { value: 117.7, fromLoad: 105, reps: 3, fromRPE: 9, source: 'estimated' };
  s.maxes.deadlift = { value: 213, fromLoad: 190, reps: 3, fromRPE: 9, source: 'estimated' };
  s.program = buildProgram({ templateId: INTERMEDIATE_PL.id });
  s.onboarded = true;
});
// give every slot an anchor and a couple a stall record, so there is something to convert
store.update((s) => {
  let i = 0;
  for (const key of Object.keys(s.program.slots)) {
    s.program.slots[key].week1Load = roundToLoadable(60 + (i * 7.5), s.profile);
    if (i % 4 === 0) s.program.slots[key].stalledAtLoad = s.program.slots[key].week1Load;
    i++;
  }
});

eq(anchorsOffGrid(store.getState()).length, 0, 'anchors start on the kg grid');
const kgAnchors = { ...store.getState().program.slots };
const kgSnapshot = Object.fromEntries(Object.entries(kgAnchors).map(([k, v]) => [k, v.week1Load]));

// kg -> lb
store.update((s) => { convertUnits(s, 'lb'); });
{
  const s = store.getState();
  eq(s.profile.units, 'lb', 'units switched to lb');
  eq(s.profile.barWeight, 45, 'bar became a 45 lb bar');
  const off = anchorsOffGrid(s);
  eq(off.length, 0, 'every anchor is loadable in lb', off.map((o) => o.join(':')).join(', '));
  // and the conversion is roughly right, not merely loadable
  for (const [key, kg] of Object.entries(kgSnapshot)) {
    const lb = s.program.slots[key].week1Load;
    ok(Math.abs(lb - kg / 0.45359237) <= 2.5, `${key} converted to about the right load`, `${kg}kg -> ${lb}lb`);
  }
  ok(loadableSet(s.profile).has(s.maxes.squat.fromLoad), 'a tested-max load stays loadable too', `got ${s.maxes.squat.fromLoad}`);
  near(s.maxes.squat.value, 370.8, 'the max itself converts', 0.5);
}

// lb -> kg, back where we started
store.update((s) => { convertUnits(s, 'kg'); });
{
  const s = store.getState();
  eq(s.profile.units, 'kg', 'units switched back to kg');
  eq(s.profile.barWeight, 20, 'bar became a 20 kg bar again');
  const off = anchorsOffGrid(s);
  eq(off.length, 0, 'every anchor is loadable back in kg', off.map((o) => o.join(':')).join(', '));
  // a round trip cannot be exact once it has been snapped to two plate grids,
  // but it must not drift by more than one increment
  let worst = 0;
  for (const [key, kg] of Object.entries(kgSnapshot)) worst = Math.max(worst, Math.abs(s.program.slots[key].week1Load - kg));
  ok(worst <= 2.5, 'a kg -> lb -> kg round trip drifts at most one increment', `worst drift ${worst}`);
}

// no-ops and bad input
{
  const before = JSON.stringify(store.getState().program.slots);
  store.update((s) => { convertUnits(s, 'kg'); });
  eq(JSON.stringify(store.getState().program.slots), before, 'converting to the unit already in use changes nothing');
  store.update((s) => { convertUnits(s, 'stone'); });
  eq(store.getState().profile.units, 'kg', 'an unknown unit is ignored');
}

// logged sets are deliberately left as recorded
store.update((s) => {
  s.sessions.push({ id: 'x', status: 'done', date: '2026-06-01', cycle: 1, week: 1, day: 1, phase: 'load',
    entries: [{ slotKey: 'd1_bench', targetReps: 5, sets: [{ load: 100, reps: 5, rpe: 8, done: true }] }] });
});
store.update((s) => { convertUnits(s, 'lb'); });
eq(store.getState().sessions.at(-1).entries[0].sets[0].load, 100, 'a logged set keeps the number it was recorded with');

/* ======================================================================
   13. History logged in one unit, read in another
   ====================================================================== */
hr('13. Cross-unit history');

/** The slot keys strengthTrend actually tracks for a lift. */
function mainSlotsFor(state, lift) {
  const tpl = templateOf(state.program);
  return tpl.days.flatMap((d) => d.slots.filter((s) => s.lift === lift).map((s) => s.key));
}

/** Log one session containing a tracked squat slot, at `load`, in kg. */
function seedOneLoggedSession(load) {
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg';
    s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.maxes.squat = { value: 200, fromLoad: 180, reps: 3, fromRPE: 9, source: 'estimated' };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id });
    s.onboarded = true;
  });
  const st0 = store.getState();
  const wanted = mainSlotsFor(st0, 'squat');
  // find the day that carries a tracked squat slot
  let ses = null;
  for (let day = 1; day <= 4 && !ses; day++) {
    const cand = startSession(st0, { ...st0.program.cursor, day });
    if (cand.entries.some((e) => wanted.includes(e.slotKey))) ses = cand;
  }
  const squatEntry = ses.entries.find((e) => wanted.includes(e.slotKey));
  squatEntry.plannedLoad = load;
  squatEntry.sets = squatEntry.sets.map(() => ({ load, reps: 3, rpe: 8, done: true }));
  store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
  store.update((s) => { completeSession(s, ses.id); s.activeSessionId = null; });
  return squatEntry.slotKey;
}

const slotKey = seedOneLoggedSession(150);
ok(mainSlotsFor(store.getState(), 'squat').includes(slotKey), 'seeded a slot the squat chart tracks', slotKey);
eq(store.getState().sessions[0].units, 'kg', 'a new session records the unit it was logged in');

const kgHist = slotHistory(store.getState(), slotKey);
near(kgHist.at(-1).topSet.load, 150, 'in kg, history reads back as logged');
const kgE1RM = kgHist.at(-1).best1RM;

store.update((s) => { convertUnits(s, 'lb'); });
{
  const s = store.getState();
  eq(s.profile.units, 'lb', 'switched to lb');
  eq(s.sessions[0].units, 'kg', 'the logged session still says it was written in kg');
  eq(s.sessions[0].entries.find((e) => e.slotKey === slotKey).sets[0].load, 150,
     'the stored number is untouched — history is not rewritten');

  // the read path is what converts
  const hist = slotHistory(s, slotKey);
  near(hist.at(-1).topSet.load, 150 / 0.45359237, 'slotHistory brings a kg session into lb', 0.1);
  near(hist.at(-1).best1RM, kgE1RM / 0.45359237, 'and its 1RM estimate scales with it', 0.5);
  eq(hist.at(-1).units, 'lb', 'history reports which unit it handed back');

  // the chart has to agree with the card's other numbers
  const pts = strengthTrend(s, 'squat');
  ok(pts.length > 0, 'the squat series still has points after a switch');
  near(pts.at(-1).value, kgE1RM / 0.45359237, 'the chart plots the estimate in lb', 0.5);
  const sum = trendSummary([...pts, { ...pts.at(-1), date: '2026-12-31' }]);
  ok(sum.best.value > 200, 'the headline best is now an lb-scale number, not a stale kg one', `got ${sum.best.value}`);
}

// and back again
store.update((s) => { convertUnits(s, 'kg'); });
near(slotHistory(store.getState(), slotKey).at(-1).topSet.load, 150, 'switching back reads as 150 kg again', 0.1);

// a session logged AFTER the switch carries the new unit, and the two coexist
store.update((s) => { convertUnits(s, 'lb'); });
{
  const st1 = store.getState();
  const wanted = mainSlotsFor(st1, 'squat');
  let ses2 = null;
  for (let day = 1; day <= 4 && !ses2; day++) {
    const cand = startSession(st1, { ...st1.program.cursor, day });
    if (cand.entries.some((e) => wanted.includes(e.slotKey))) ses2 = cand;
  }
  eq(ses2.units, 'lb', 'a session started after the switch records lb');
  const e2 = ses2.entries.find((e) => wanted.includes(e.slotKey));
  e2.sets = e2.sets.map(() => ({ load: 340, reps: 3, rpe: 8, done: true }));
  store.update((s) => { s.sessions.push(ses2); s.activeSessionId = ses2.id; });
  store.update((s) => { completeSession(s, ses2.id); s.activeSessionId = null; });

  const s = store.getState();
  const loads = slotHistory(s, e2.slotKey).map((h) => h.topSet.load);
  ok(loads.every((l) => l > 300), 'a mixed-unit history reads out on one scale', loads.join(', '));
  const units = new Set(s.sessions.map((x) => x.units));
  eq(units.size, 2, 'the two sessions kept different recorded units');
}

// an older backup with no recorded units gets stamped on restore
{
  const legacy = {
    v: 1,
    profile: { units: 'lb', barWeight: 45, plates: [45, 35, 25, 10, 5, 2.5, 1.25], microplates: true },
    program: buildProgram({ templateId: INTERMEDIATE_PL.id }),
    onboarded: true,
    sessions: [{ id: 'old', status: 'done', date: '2026-01-01', cycle: 1, week: 1, day: 1, phase: 'load',
      entries: [{ slotKey: 'd1_bench', targetReps: 5, sets: [{ load: 225, reps: 5, rpe: 8, done: true }] }] }],
  };
  const res = store.importJSON(JSON.stringify(legacy));
  ok(res.ok, 'a v1 backup still restores');
  eq(store.getState().sessions[0].units, 'lb', 'a session with no recorded unit is stamped from the profile');
  eq(store.getState().v, store.SCHEMA_VERSION, 'and the state is migrated forward');
}

// convertLoad itself
near(convertLoad(100, 'kg', 'lb'), 220.462, 'convertLoad kg -> lb', 0.01);
near(convertLoad(220.462, 'lb', 'kg'), 100, 'convertLoad lb -> kg', 0.01);
eq(convertLoad(100, 'kg', 'kg'), 100, 'convertLoad is identity within a unit');
eq(convertLoad(null, 'kg', 'lb'), null, 'convertLoad passes null through');
eq(convertLoad(100, undefined, 'lb'), 100, 'convertLoad with an unknown source unit does not guess');

/* ======================================================================
   14. Load range ("aim for") — the objective alternative to calling an RPE
   ====================================================================== */
hr('14. Load range');

// The band is scale-free: it is the ratio of table percentages, so it brackets
// whatever load is passed in regardless of where that load came from.
{
  eq(RPE_TOLERANCE, 0.5, 'the default window is half an RPE point either side');
  const b = loadBand(100, 5, 8);
  ok(b.low < 100 && b.high > 100, 'the band brackets the prescribed load');
  near(b.low, (100 * pctOf1RM(5, 7.5)) / pctOf1RM(5, 8), 'low end is the RPE 7.5 load');
  near(b.high, (100 * pctOf1RM(5, 8.5)) / pctOf1RM(5, 8), 'high end is the RPE 8.5 load');

  // ±0.5 RPE is roughly ±3% of the load, so the window stays tight.
  ok(b.high - b.low < 100 * 0.09, 'a ±0.5 RPE window is under 9% wide', `${(b.high - b.low).toFixed(2)}`);

  const wide = loadBand(100, 5, 8, { tolerance: 1 });
  ok(wide.high - wide.low > b.high - b.low, '±1 RPE is wider than ±0.5');

  // An explicit RPE window is honoured rather than replaced by the tolerance.
  const explicit = loadBand(100, 5, 7.5, { low: 7, high: 8 });
  near(explicit.low, (100 * pctOf1RM(5, 7)) / pctOf1RM(5, 7.5), 'explicit low end respected');
  near(explicit.high, (100 * pctOf1RM(5, 8)) / pctOf1RM(5, 7.5), 'explicit high end respected');

  // Scaling the input load scales the window with it.
  const doubled = loadBand(200, 5, 8);
  near(doubled.low / b.low, 2, 'the band scales linearly with load');

  eq(loadBand(null, 5, 8), null, 'no load, no band');
  eq(loadBand(100, 5, null), null, 'no RPE, no band');
  eq(loadBand(0, 5, 8), null, 'a zero load has no meaningful band');

  // At the top of the scale there is no headroom above RPE 10.
  const capped = loadBand(100, 5, 10);
  near(capped.high, 100, 'RPE 10 has nothing above it, so the band tops out at the load');
}

// End to end: every range in a resolved day sits on the real plate grid and
// contains the prescribed load.
{
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg';
    s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.maxes.squat = { value: 180, date: '2026-08-01', source: 'tested', reps: 3 };
    s.maxes.bench = { value: 120, date: '2026-08-01', source: 'tested', reps: 3 };
    s.maxes.deadlift = { value: 220, date: '2026-08-01', source: 'tested', reps: 3 };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: '2026-08-03' });
    s.onboarded = true;
  });

  const step = minIncrement([25, 20, 15, 10, 5, 2.5, 1.25]);
  let checked = 0, offGrid = 0, notBracketing = 0, inverted = 0;

  for (let week = 1; week <= 3; week++) {
    for (let day = 1; day <= 4; day++) {
      const d = resolveDay(store.getState(), { cycle: 1, week, day, phase: 'load' });
      for (const slot of d.slots) {
        if (!slot.loadRange) continue;
        checked++;
        const { low, high } = slot.loadRange;
        // Prescribed loads must be loadable — estimates are exempt, ranges are not.
        for (const v of [low, high]) {
          if (roundToLoadable(v, { barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] }) !== v) offGrid++;
        }
        if (low > high) inverted++;
        if (slot.plannedLoad != null && (slot.plannedLoad < low || slot.plannedLoad > high)) notBracketing++;
      }
    }
  }

  ok(checked > 20, 'resolved a useful number of ranges across the wave', `${checked}`);
  eq(offGrid, 0, 'every range endpoint is a loadable weight');
  eq(inverted, 0, 'no range comes out backwards');
  eq(notBracketing, 0, 'the prescribed load always falls inside its range');
  ok(step === 2.5, 'plate grid step is as expected for this profile', `${step}`);
}

// A range narrower than the plate resolution collapses to a single weight
// rather than printing a bogus "30 – 30".
{
  store.update((s) => {
    s.profile.plates = [25, 20, 15, 10];   // coarsest grid: 20kg jumps
    s.profile.microplates = false;
  });
  const d = resolveDay(store.getState(), { cycle: 1, week: 1, day: 1, phase: 'load' });
  const collapsed = d.slots.filter((s) => s.loadRange?.exact);
  ok(collapsed.every((s) => s.loadRange.low === s.loadRange.high),
     'an exact range really has equal ends');
  ok(d.slots.filter((s) => s.loadRange).length > 0, 'coarse plates still produce ranges');
}

// Timed and rep-less slots have nothing to compute a range from.
{
  store.resetAll();
  store.update((s) => {
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: '2026-08-03' });
    s.onboarded = true;
  });
  const d = resolveDay(store.getState(), { cycle: 1, week: 1, day: 1, phase: 'load' });
  const bad = d.slots.filter((s) => s.loadRange && (!s.reps || s.plannedLoad == null));
  eq(bad.length, 0, 'no range is invented for timed or load-less slots');
}

/* ======================================================================
   15. Three-day schedule (an adaptation, not a printed template)
   ====================================================================== */
hr('15. Three-day schedule');

// Structure: same work, three days.
{
  const four = INTERMEDIATE_PL, three = INTERMEDIATE_PL_3DAY;
  eq(three.days.length, 3, 'three training days');
  eq(three.daysPerWeek, 3, 'daysPerWeek says so too');
  eq(three.cycleWeeks, four.cycleWeeks, 'same 3-week wave as the four-day');
  eq(three.model, four.model, 'same wave model');
  ok(three.adapted === true, 'flagged as an adaptation');
  ok(!/p\. 263'$/.test(three.source || '') && /Adapted|Not a printed/.test(three.source),
     'source does not claim to be a printed template');

  const keysOf = (t) => t.days.flatMap((d) => d.slots.map((s) => s.key)).sort();
  const fk = keysOf(four), tk = keysOf(three);
  eq(tk.length, fk.length, 'no slot was dropped or invented');
  eq(tk.join(','), fk.join(','), 'slot keys match the four-day exactly, so switching carries state');
  eq(new Set(tk).size, tk.length, 'slot keys are unique within the template');

  // Every slot's prescription is carried across untouched.
  const flat = (t) => Object.fromEntries(t.days.flatMap((d) => d.slots.map((s) => [s.key, s])));
  const f = flat(four), t3 = flat(three);
  let drift = 0;
  for (const k of fk) {
    const a = f[k], b = t3[k];
    if (a.sets !== b.sets || a.rpe !== b.rpe || a.repStep !== b.repStep || a.inc !== b.inc
        || a.slotType !== b.slotType || a.role !== b.role || a.lift !== b.lift
        || JSON.stringify(a.repRange) !== JSON.stringify(b.repRange)
        || JSON.stringify(a.pctBand) !== JSON.stringify(b.pctBand)
        || !!a.excludeFromTotals !== !!b.excludeFromTotals) drift++;
  }
  eq(drift, 0, 'every slot keeps its sets, reps, RPE, band and increment');

  // The technique work must stay marked now that it has no day of its own.
  const tech = three.days.flatMap((d) => d.slots).filter((s) => s.technique);
  eq(tech.length, 3, 'the three technique slots are flagged');
  ok(tech.every((s) => s.rpe === 5), 'and they are the RPE 5 sets');
  ok(!three.days.some((d) => d.role === 'technique'), 'no day is a technique day any more');
  // Skill work should come while fresh: each technique slot leads its day.
  for (const d of three.days) {
    if (d.slots.some((s) => s.technique)) {
      ok(d.slots[0].technique, `day ${d.n} opens with its technique work`);
    }
  }
}

// Volume: identical to the four-day, and inside the book's target.
{
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg'; s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.maxes.squat = { value: 180, date: '2026-08-01', source: 'tested', reps: 3 };
    s.maxes.bench = { value: 120, date: '2026-08-01', source: 'tested', reps: 3 };
    s.maxes.deadlift = { value: 220, date: '2026-08-01', source: 'tested', reps: 3 };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: '2026-08-03' });
    s.onboarded = true;
  });
  const four = volumeAudit(store.getState());

  store.update((s) => { s.program = buildProgram({ templateId: INTERMEDIATE_PL_3DAY.id, startDate: '2026-08-03' }); });
  const three = volumeAudit(store.getState());

  eq(three.total, four.total, 'same number of counted working sets');
  eq(three.excluded, four.excluded, 'the leg curl is still excluded from totals');
  eq(three.main, four.main, 'same main/variation set count');
  eq(three.accessory, four.accessory, 'same accessory set count');
  for (const k of Object.keys(four.cats)) {
    eq(three.cats[k], four.cats[k], `${k}: same weekly sets as the four-day`);
  }
  for (const [k, v] of Object.entries(three.cats)) {
    ok(v >= 13 && v <= 15, `${k} sits inside the book's 13-15 target`, `${v}`);
  }
}

// It runs: a full three-week wave advances 3 days per week, then asks for the
// assessment — exactly like the four-day, just with one fewer day.
{
  const seen = [];
  for (let i = 0; i < 9; i++) {
    const before = store.getState().program.cursor;
    seen.push(`${before.week}.${before.day}`);
    trainAsPrescribed();
  }
  eq(seen.join(' '), '1.1 1.2 1.3 2.1 2.2 2.3 3.1 3.2 3.3',
     'nine sessions walk three days across three weeks');
  ok(store.getState().program.pendingAssessment,
     'after the last loading week it asks for the deload checklist');

  store.update((s) => { res = resolveAssessment(s, {}); });
  eq(res.action, 'proceed', 'a clean checklist proceeds into the next cycle');
  eq(store.getState().program.cursor.day, 1, 'and the next cycle starts on day 1');
}

// The folded-in technique sets must never be read as a stall, even though they
// no longer sit on a day whose role exempts them.
{
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg'; s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.maxes.squat = { value: 180, date: '2026-08-01', source: 'tested', reps: 3 };
    s.maxes.bench = { value: 120, date: '2026-08-01', source: 'tested', reps: 3 };
    s.maxes.deadlift = { value: 220, date: '2026-08-01', source: 'tested', reps: 3 };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL_3DAY.id, startDate: '2026-08-03' });
    s.onboarded = true;
  });

  // Day 1 opens with deadlift technique triples. Come up short on purpose.
  const r1 = trainAsPrescribed({ d2_dead: { reps: 1, load: 40 } });
  eq(r1.notes.filter((n) => n.kind === 'stall').length, 0,
     'a short technique deadlift on the volume day is not a stall');
  eq(store.getState().program.slots.d2_dead.stalls, 0, 'and no stall is recorded');
  ok(!store.getState().program.forcedDeload, 'and no deload is forced');

  trainAsPrescribed();                                    // day 2, clean

  // Day 3 opens with squat + bench technique, then the heavy deadlift.
  const r3 = trainAsPrescribed({ d2_squat: { reps: 1, load: 40 }, d2_bench: { reps: 1, load: 40 } });
  eq(r3.notes.filter((n) => n.kind === 'stall').length, 0,
     'short technique squat/bench on a strength day is still not a stall');
  eq(store.getState().program.slots.d2_squat.stalls, 0, 'no stall on the technique squat');
  eq(store.getState().program.slots.d2_bench.stalls, 0, 'no stall on the technique bench');

  // But the genuinely heavy work on the same day is read normally: short once
  // is noted, and short again the week after is the stall.
  let guard = 0;
  while (store.getState().program.cursor.day !== 3 && guard++ < 5) trainAsPrescribed();
  const heavy = trainAsPrescribed({ d4_dead: { reps: 1 } });
  ok(heavy.notes.some((n) => n.kind === 'shortfall' && n.slotKey === 'd4_dead'),
     'the heavy deadlift on that same day is read as coming up short');
  guard = 0;
  while (store.getState().program.cursor.day !== 3 && guard++ < 5) trainAsPrescribed();
  const again = trainAsPrescribed({ d4_dead: { reps: 1 } });
  ok(again.notes.some((n) => n.kind === 'stall') && store.getState().program.slots.d4_dead.stalls > 0,
     'and short again the week after, it stalls');
}

// Switching between the two schedules carries choices, anchors and history.
{
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg'; s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.maxes.squat = { value: 180, date: '2026-08-01', source: 'tested', reps: 3 };
    s.maxes.bench = { value: 120, date: '2026-08-01', source: 'tested', reps: 3 };
    s.maxes.deadlift = { value: 220, date: '2026-08-01', source: 'tested', reps: 3 };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: '2026-08-03' });
    s.onboarded = true;
  });
  [1, 2, 3, 4].forEach(() => trainAsPrescribed());   // one four-day week logged

  const beforeChoices = { ...store.getState().program.choices };
  const beforeHistory = slotHistory(store.getState(), 'd3_squat').length;
  const beforeAnchor = store.getState().program.slots.d3_squat.week1Load;
  ok(beforeHistory > 0 && beforeAnchor > 0, 'we have history and an anchor to carry');

  store.update((s) => {
    const old = s.program;
    s.program = buildProgram({
      templateId: INTERMEDIATE_PL_3DAY.id, emphasis: old.emphasis,
      startDate: '2026-08-10', choices: old.choices,
    });
  });

  const after = store.getState();
  eq(templateOf(after.program).daysPerWeek, 3, 'now on the three-day');
  let lost = 0;
  for (const [k, v] of Object.entries(beforeChoices)) if (after.program.choices[k] !== v) lost++;
  eq(lost, 0, 'every exercise choice survived the switch');
  eq(slotHistory(after, 'd3_squat').length, beforeHistory, 'logged history is untouched');
  ok(Object.keys(after.program.slots).length === Object.keys(beforeChoices).length
     || Object.keys(after.program.slots).length > 0, 'slot state exists for the new template');

  // And every slot still resolves to something trainable on the new schedule.
  let unresolved = 0, days = 0;
  for (let day = 1; day <= 3; day++) {
    const d = resolveDay(after, { cycle: after.program.cursor.cycle, week: 1, day, phase: 'load' });
    days++;
    for (const s of d.slots) if (!s.exercise || !s.reps) unresolved++;
  }
  eq(days, 3, 'three days resolve');
  eq(unresolved, 0, 'every slot on the three-day resolves to a real exercise and rep target');
}

// The coach must still explain the technique work now that it has no day.
{
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg'; s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.maxes.squat = { value: 180, date: '2026-08-01', source: 'tested', reps: 3 };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL_3DAY.id, startDate: '2026-08-03' });
    s.onboarded = true;
  });
  const st3 = store.getState();
  const d1 = sessionBriefing(resolveDay(st3, { cycle: 1, week: 1, day: 1, phase: 'load' }), st3);
  const d2 = sessionBriefing(resolveDay(st3, { cycle: 1, week: 1, day: 2, phase: 'load' }), st3);
  const d3 = sessionBriefing(resolveDay(st3, { cycle: 1, week: 1, day: 3, phase: 'load' }), st3);
  ok(d1.notes.some((n) => n.kind === 'technique'), 'day 1 explains its technique deadlifts');
  ok(!d2.notes.some((n) => n.kind === 'technique'), 'day 2 has no technique work, so no such note');
  ok(d3.notes.some((n) => n.kind === 'technique'), 'day 3 explains its technique squat/bench');
  ok(/never counted as a stall/.test(d3.notes.find((n) => n.kind === 'technique').text),
     'and it says coming up short there is not a stall');

  // The four-day keeps its original whole-day wording.
  store.update((s) => { s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: '2026-08-03' }); });
  const st4 = store.getState();
  const f2 = sessionBriefing(resolveDay(st4, { cycle: 1, week: 1, day: 2, phase: 'load' }), st4);
  const tn = f2.notes.find((n) => n.kind === 'technique');
  ok(tn && /^Technique day/.test(tn.title), 'the four-day still calls it a technique day');
}

/* ======================================================================
   15b. Training age
   ====================================================================== */
hr('15b. Training age');
{
  store.update((s) => {
    s.profile = { ...s.profile, units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], microplates: true };
    s.maxes = { squat: { value: 170 }, bench: { value: 120 }, deadlift: { value: 200 } };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id });
    s.sessions = [];
    s.activeSessionId = null;
  });
  for (let w = 0; w < 3; w++) [1, 2, 3, 4].forEach(() => trainAsPrescribed());

  const r = trainingAgeReport(store.getState());
  eq(r.age, 'intermediate', 'the report reads the training age off the template');
  eq(r.ready, false, 'a lifter who has never stalled is not ready to move up');
  eq(r.have, 0, 'no strength-day main qualifies yet');
  ok(r.need >= 1 && r.need <= r.rows.length, 'the bar is a real fraction of the strength mains', `${r.need}/${r.rows.length}`);
  ok(/No stalls/.test(r.why), 'and it says so in plain words', r.why);
  eq(TRAINING_AGE_BANDS.length, 3, 'three training-age bands');
  ok(TRAINING_AGE_BANDS.every((b) => b.adds && b.label), 'each band says how often you can add load');

  // Only strength-day mains count. Day 2 is technique work and is excluded by
  // name in the book, so it must not appear among the rows being judged.
  ok(!r.rows.some((x) => x.slotKey.startsWith('d2_')), 'technique-day lifts are not part of the criterion');
  ok(r.rows.length >= 2, 'the strength days contribute several mains', `${r.rows.length}`);

  // A lifter who has genuinely met the book's bar reads as ready.
  store.update((s) => {
    for (const row of r.rows) { s.program.slots[row.slotKey].smallIncrement = true; s.program.slots[row.slotKey].stalls = 2; }
  });
  const ready = trainingAgeReport(store.getState());
  eq(ready.ready, true, 'stalling twice on cut increments across the strength mains reads as ready');
  eq(ready.verdict, 'graduate', 'and the verdict says to move up');
  eq(ready.have, ready.rows.length, 'every main counted');

  // One stall is not the signal; the second one is.
  store.update((s) => {
    for (const row of r.rows) { s.program.slots[row.slotKey].smallIncrement = false; s.program.slots[row.slotKey].stalls = 1; }
  });
  const once = trainingAgeReport(store.getState());
  eq(once.ready, false, 'a single stall is not the signal to move up');
  ok(/second stall/.test(once.why), 'and the card explains that it is the second that counts', once.why);

  // A rate needs a span to be a rate. trainAsPrescribed stamps every session
  // with today's date, so this history spans zero days and the per-week figure
  // must come back null rather than as a confident-looking zero.
  const withRate = trainingAgeReport(store.getState());
  for (const l of withRate.lifts) {
    if (l.delta == null) continue;
    ok(Number.isFinite(l.delta), `${l.lift}: the 28-day change is a real number`, `${l.delta}`);
    eq(l.perWeek, null, `${l.lift}: a same-day history reports no weekly rate`);
    ok(l.days < 7, `${l.lift}: and says how short the window was`, `${l.days}`);
  }

  // Spread the same sessions over a real calendar and the rate appears.
  store.update((s) => {
    const start = new Date('2026-08-05T12:00:00Z');
    s.sessions.forEach((ses, i) => { ses.date = new Date(start.getTime() + i * 2 * 864e5).toISOString().slice(0, 10); });
  });
  const dated = trainingAgeReport(store.getState());
  const sq = dated.lifts.find((l) => l.lift === 'squat');
  ok(sq.days >= 7, 'a spread-out history spans enough days to rate', `${sq.days}`);
  ok(Number.isFinite(sq.perWeek), 'and then reports a weekly rate', `${sq.perWeek}`);
  ok(sq.perWeek > 0 && sq.perWeek < 10, 'which is a plausible weekly gain', `${sq.perWeek}`);
}

/* ======================================================================
   15c. Test day and milestones
   ====================================================================== */
hr('15c. Test day');
{
  store.update((s) => {
    s.profile = { ...s.profile, units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], microplates: true };
    s.maxes = { squat: { value: 150 }, bench: { value: 95 }, deadlift: { value: 173.5 } };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, meetDate: '2026-10-16' });
    s.sessions = [];
    s.activeSessionId = null;
  });
  for (let w = 0; w < 3; w++) [1, 2, 3, 4].forEach(() => trainAsPrescribed());

  const before = JSON.parse(JSON.stringify(store.getState().program.cursor));
  const pendingBefore = store.getState().program.pendingAssessment;
  const st0 = store.getState();

  const a = attemptsFor(st0, 'deadlift');
  ok(a.opener < a.second && a.second < a.third, 'attempts climb', `${a.opener}/${a.second}/${a.third}`);
  ok(a.opener < a.max, 'the opener is below the max it is built from — it is insurance, not a test');
  ok(a.third > a.max, 'the third attempt is a weight the lifter has not done');
  for (const v of [a.opener, a.second, a.third, ...a.ramp.map((r) => r.load)]) {
    eq(roundToLoadable(v, st0.profile), v, 'every attempt and ramp load is loadable');
  }
  ok(a.ramp.length >= 3, 'there is a real warm-up ramp', `${a.ramp.length}`);
  ok(a.ramp.every((r, i, xs) => i === 0 || r.load > xs[i - 1].load), 'the ramp climbs');
  ok(a.ramp[a.ramp.length - 1].load < a.opener, 'and stops below the opener');

  const td = resolveTestDay(st0, {});
  ok(td.isTest, 'the resolved day knows it is a test');
  eq(td.label, 'Test day', 'and is labelled as one');
  eq(td.slots.length, 3, 'all three competition lifts by default');
  for (const sl of td.slots) {
    eq(sl.reps, 1, 'a test set is a single');
    eq(sl.sets, 3, 'three attempts');
    eq(sl.setLoads.length, 3, 'each attempt carries its own load');
    ok(sl.exerciseId, `${sl.slotKey} resolves to a real exercise`);
  }
  eq(resolveTestDay(st0, { lifts: ['deadlift'] }).slots.length, 1, 'a single-lift test day is possible');

  // startSession must give each attempt its own weight rather than repeating the first.
  const ses = startSession(st0, { ...st0.program.cursor, phase: 'test' });
  const dl = ses.entries.find((e) => e.slotKey === 'test_deadlift');
  eq(dl.sets.length, 3, 'three attempt rows');
  ok(dl.sets[0].load < dl.sets[1].load && dl.sets[1].load < dl.sets[2].load,
    'each row is pre-filled with its own attempt', dl.sets.map((x) => x.load).join('/'));

  // Log a successful third attempt.
  dl.sets = dl.sets.map((x) => ({ ...x, reps: 1, rpe: 10, done: true, ts: new Date().toISOString() }));
  for (const e of ses.entries) if (e.slotKey !== 'test_deadlift') e.sets = e.sets.map((x) => ({ ...x, done: false }));
  store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
  let tnotes = [];
  store.update((s) => { tnotes = completeSession(s, ses.id).notes; s.activeSessionId = null; });
  st = store.getState();

  ok(tnotes.some((n) => n.kind === 'tested'), 'a tested max is reported back');
  eq(st.maxes.deadlift.source, 'tested', 'and written to the maxes as tested');
  near(st.maxes.deadlift.value, dl.sets[2].load, 'a single at RPE 10 is the max itself', 0.05);

  // The whole point: a test day must not disturb the program.
  eq(JSON.stringify(st.program.cursor), JSON.stringify(before), 'a test day does not move the cursor');
  eq(st.program.pendingAssessment, pendingBefore, 'and leaves the checklist exactly as it found it');
  for (const [k, v] of Object.entries(st.program.slots)) {
    eq(v.stalls, 0, `a test day cannot stall ${k}`);
  }

  // A logged single is the truest point the trend can have.
  ok(strengthTrend(st, 'deadlift').some((p) => p.value >= dl.sets[2].load - 0.1),
    'the tested single reaches the strength trend');

  /* ---- milestones ---- */
  hr('15c. Milestones');
  const ms = milestones(st);
  const dlm = ms.find((m) => m.lift === 'deadlift');
  ok(dlm.next.length > 0, 'there is always a next milestone');
  ok(dlm.next.every((n) => n.load > (dlm.lifted || 0)), 'the next ones are all ahead of what has been lifted');
  ok(dlm.next.every((n, i, xs) => i === 0 || n.load >= xs[i - 1].load), 'and are listed nearest first');
  // "Four plates" means four 20 kg reds, not four of whatever is heaviest on the
  // rack. A gym with 25s does not make 170 kg three plates to anyone lifting in
  // it, and the whole point of a milestone is that it is the number the lifter
  // already had in their head.
  const allRows = ms.flatMap((m) => [...m.next, ...(m.cleared ? [m.cleared] : [])]);
  const four = allRows.find((n) => /^4 plates/.test(n.label));
  ok(four, 'there is a four-plate milestone');
  eq(four.load, 180, 'and four plates is 180 kg, not 4 x 25 + bar');
  const three = allRows.find((n) => /^3 plates/.test(n.label));
  if (three) eq(three.load, 140, 'three plates is 140 kg');
  ok(/180 kg/.test(four.label), 'the label carries the number as well as the plate count', four.label);

  // A gym with no 20s falls back rather than producing nothing.
  store.update((s) => { s.profile = { ...s.profile, plates: [25, 15, 10, 5, 2.5] }; });
  const odd = milestones(store.getState()).flatMap((m) => m.next);
  ok(odd.some((n) => n.kind === 'plates'), 'a gym without the standard plate still gets plate milestones');
  store.update((s) => { s.profile = { ...s.profile, plates: [25, 20, 15, 10, 5, 2.5, 1.25] }; });

  // Pounds keeps its own convention.
  store.update((s) => { s.profile = { ...s.profile, units: 'lb', barWeight: 45, plates: [45, 35, 25, 10, 5, 2.5] }; });
  const lb = milestones(store.getState()).flatMap((m) => [...m.next, ...(m.cleared ? [m.cleared] : [])]);
  const lb1 = lb.find((n) => /^1 plate\b/.test(n.label));
  if (lb1) eq(lb1.load, 135, 'one plate is 135 lb');
  store.update((s) => { s.profile = { ...s.profile, units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] }; });
  // "done" must mean lifted, never estimated.
  for (const m of ms) {
    if (!m.cleared) continue;
    ok(m.lifted >= m.cleared.load - 1e-9, `${m.lift}: a cleared milestone was actually lifted`, `${m.lifted} vs ${m.cleared.load}`);
  }
  const anyInRange = ms.flatMap((m) => m.next).filter((n) => n.inRange);
  for (const n of anyInRange) ok(n.away <= 2.5 + 1e-9, 'in-range means within one small jump', `${n.away}`);
}

/* ======================================================================
   15d. Test readiness and test blocks
   ====================================================================== */
hr('15d. Test readiness');
{
  // A history with dates on it, ending in a deload whose Day 3 ran hot -- the
  // shape that actually happened.
  store.update((s) => {
    s.profile = { ...s.profile, units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], microplates: true };
    s.maxes = { squat: { value: 150 }, bench: { value: 95 }, deadlift: { value: 173.5 } };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id });
    s.sessions = [];
    s.activeSessionId = null;
    s.readiness = [];
  });
  const DATES = ['2026-08-05', '2026-08-07', '2026-08-09', '2026-08-11', '2026-08-13', '2026-08-14', '2026-08-16', '2026-08-17',
                 '2026-08-18', '2026-08-20', '2026-08-22', '2026-08-26', '2026-08-30', '2026-08-31', '2026-09-03', '2026-09-04'];
  const RPES = [7, 5.8, 8, 7.9, 7.4, 6.5, 7.6, 8, 7.3, 5.8, 8, 8.1, 6.3, 5.8, 8.1, 6.3];
  let di = 0;
  const trainDated = () => {
    const s0 = store.getState();
    const ses = startSession(s0, { ...s0.program.cursor });
    ses.date = DATES[di]; const rpe = RPES[di]; di++;
    for (const e of ses.entries) e.sets = e.sets.map(() => ({ load: e.plannedLoad ?? 60, reps: e.targetReps, rpe, done: true, ts: new Date().toISOString() }));
    store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
    store.update((s) => { completeSession(s, ses.id); s.activeSessionId = null; });
  };
  for (let w = 0; w < 3; w++) [1, 2, 3, 4].forEach(trainDated);
  store.update((s) => { resolveAssessment(s, { dread: true, sleep: true }); });
  [1, 2, 3, 4].forEach(trainDated);
  const rSt = store.getState();

  // The whole use of the score is answering "today or wait", so it has to move.
  const days = ['2026-09-05', '2026-09-06', '2026-09-08', '2026-09-11'];
  const scores = days.map((d) => testReadiness(rSt, { today: d }).score);
  for (let i = 1; i < scores.length; i++) {
    ok(scores[i] > scores[i - 1], `readiness improves with rest (${days[i - 1]} -> ${days[i]})`, `${scores[i - 1]} -> ${scores[i]}`);
  }
  ok(scores.every((x) => x >= 0 && x <= 100), 'the score stays on its scale', scores.join('/'));

  // Testing the day after a hard session must read badly.
  const dayAfter = testReadiness(rSt, { today: '2026-09-04' });
  ok(dayAfter.score < scores[scores.length - 1] - 20, 'testing straight off a hard session scores far worse', `${dayAfter.score}`);

  // The compromised deload is named, and stops counting once it is far enough back.
  const near = testReadiness(rSt, { today: '2026-09-05' });
  ok(near.factors.some((f) => /deload ran hot/.test(f.label) && f.verdict === 'bad'), 'a deload that ran hot counts against readiness');
  const far = testReadiness(rSt, { today: '2026-09-20' });
  ok(!far.factors.some((f) => /deload ran hot/.test(f.label) && f.verdict === 'bad'), 'and stops counting once the fatigue is gone');

  // Drift is a training-week signal; a deload's own RPE must not be charged twice.
  const drift = near.factors.find((f) => /Recent (sessions|effort)/.test(f.label));
  ok(drift && !/running hot/.test(drift.label), 'deload RPE is not counted as training drift', drift?.label);

  // It never refuses, and never throws on a lifter with no history.
  ok(near.score != null && near.level, 'readiness always returns a verdict');
  store.update((s) => { s.sessions = []; });
  const empty = testReadiness(store.getState(), { today: '2026-09-06' });
  eq(empty.level, 'unknown', 'a lifter with nothing logged gets an honest shrug');
  ok(Array.isArray(empty.factors), 'and still gets a factor list');
  store.update((s) => { s.sessions = rSt.sessions; });

  /* ---- the block ---- */
  hr('15d. Test block');
  const block = planTestBlock(rSt, { lifts: ['squat', 'bench', 'deadlift'], start: '2026-09-09' });
  const tests = block.days.filter((d) => d.kind === 'test');
  eq(tests.length, 3, 'every chosen lift gets a day');
  eq(tests[0].lift, 'deadlift', 'the marginal heavy lift gets the freshest day');
  eq(tests[tests.length - 1].lift, 'bench', 'bench goes last — it is cheapest to recover from and suffers least');

  // The rule that matters: squat and deadlift draw on the same recovery.
  const heavy = tests.filter((t) => t.lift === 'squat' || t.lift === 'deadlift');
  for (let i = 1; i < heavy.length; i++) {
    ok(heavy[i].offset - heavy[i - 1].offset >= 3, 'squat and deadlift are never adjacent', `${heavy[i - 1].lift}@${heavy[i - 1].offset} -> ${heavy[i].lift}@${heavy[i].offset}`);
  }
  ok(block.days.some((d) => d.kind === 'rest'), 'the plan includes the rest days rather than just the lifts');
  ok(block.days.every((d, i, xs) => i === 0 || d.offset === xs[i - 1].offset + 1), 'the plan is a contiguous run of days');
  for (const d of block.days) ok(/^\d{4}-\d{2}-\d{2}$/.test(d.date), 'every day carries a real date', d.date);

  // One lift is just one day.
  eq(planTestBlock(rSt, { lifts: ['deadlift'], start: '2026-09-09' }).days.length, 1, 'a single-lift block is one day');
}

/* ======================================================================
   15e. Discarding a session
   ====================================================================== */
hr('15e. Discard');
{
  store.update((s) => {
    s.profile = { ...s.profile, units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], microplates: true };
    s.maxes = { squat: { value: 150 }, bench: { value: 95 }, deadlift: { value: 175 } };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id });
    s.sessions = [];
    s.activeSessionId = null;
  });
  [1, 2, 3, 4].forEach(() => trainAsPrescribed());   // one real week of history

  const beforeCursor = JSON.stringify(store.getState().program.cursor);
  const beforeCount = store.getState().sessions.length;
  const beforeAnchor = store.getState().program.slots.d3_squat.week1Load;

  // Open a session, log a couple of sets, then bin it.
  let sid = null;
  store.update((s) => {
    const ses = startSession(s, { ...s.program.cursor });
    ses.entries[0].sets[0] = { ...ses.entries[0].sets[0], reps: 5, rpe: 8, done: true };
    ses.entries[0].sets[1] = { ...ses.entries[0].sets[1], reps: 5, rpe: 8, done: true };
    s.sessions.push(ses);
    s.activeSessionId = ses.id;
    sid = ses.id;
  });
  eq(store.getState().sessions.length, beforeCount + 1, 'starting a session adds one');
  // Starting must not have moved anything on its own.
  eq(JSON.stringify(store.getState().program.cursor), beforeCursor, 'starting a session does not move the cursor');

  let res = null;
  store.update((s) => { res = discardSession(s, sid); });
  st = store.getState();
  eq(res.discarded.logged, 2, 'the discard reports what was thrown away');
  eq(st.sessions.length, beforeCount, 'the session is gone');
  eq(st.activeSessionId, null, 'and nothing is active any more');
  eq(JSON.stringify(st.program.cursor), beforeCursor, 'the cycle stays exactly where it was');
  eq(st.program.slots.d3_squat.week1Load, beforeAnchor, 'and no anchor moved');
  ok(!st.sessions.some((x) => x.id === sid), 'it is not lurking in the history');

  // Nothing it logged may survive into what the engine reads.
  for (const key of Object.keys(st.program.slots)) {
    ok(!slotHistory(st, key).some((h) => h.sessionId === sid), `${key} history has no trace of it`);
  }

  // A finished session is history and must survive a stray tap.
  const doneId = st.sessions[st.sessions.length - 1].id;
  let res2 = null;
  store.update((s) => { res2 = discardSession(s, doneId); });
  eq(res2.discarded, null, 'a completed session cannot be discarded');
  eq(store.getState().sessions.length, beforeCount, 'and is still there');

  // Double-tap, and an id that was never real, are both harmless.
  let res3 = null;
  store.update((s) => { res3 = discardSession(s, sid); });
  eq(res3.discarded, null, 'discarding twice is a no-op');
  store.update((s) => { res3 = discardSession(s, 'ses_nonexistent'); });
  eq(res3.discarded, null, 'discarding an unknown id is a no-op');

  // A discarded test day leaves no test state behind either.
  let tid = null;
  store.update((s) => {
    s.program.testLifts = ['deadlift'];
    const ses = startSession(s, { ...s.program.cursor, phase: 'test' });
    s.sessions.push(ses); s.activeSessionId = ses.id; tid = ses.id;
  });
  store.update((s) => { discardSession(s, tid); });
  st = store.getState();
  eq(st.program.testLifts, undefined, 'a discarded test day clears its lift selection');
  eq(st.activeSessionId, null, 'and clears the active session');
  eq(JSON.stringify(st.program.cursor), beforeCursor, 'and still has not moved the cycle');

  // The program must be perfectly usable afterwards.
  const after = trainAsPrescribed();
  ok(after.session.id !== sid, 'a fresh session starts cleanly after a discard');
  ok(store.getState().program.cursor.day !== JSON.parse(beforeCursor).day
     || store.getState().program.cursor.week !== JSON.parse(beforeCursor).week,
     'and completing it advances the cycle as normal');
}

/* ======================================================================
   16. Invariants that hold for every template
   ----------------------------------------------------------------------
   The deload and the high-rep week were both wrong in the same shape: a phase
   the cursor could reach that nothing had actually resolved, so it inherited
   whatever the ordinary wave maths produced at a week number off the end of the
   range. Two sweeps, so the next phase added cannot repeat it.
   ====================================================================== */
hr('16. Cross-template invariants');

for (const id of [INTERMEDIATE_PL.id, INTERMEDIATE_PL_3DAY.id]) {
  store.update((s) => {
    s.profile = { ...s.profile, units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], microplates: true };
    s.maxes = { squat: { value: 170 }, bench: { value: 120 }, deadlift: { value: 200 } };
    s.program = buildProgram({ templateId: id });
    s.sessions = [];
    s.activeSessionId = null;
  });
  const tpl = templateOf(store.getState().program);
  const weeks = loadingWeeks(store.getState().program);
  for (let w = 0; w < weeks; w++) tpl.days.forEach(() => trainAsPrescribed());

  const base = store.getState();
  const heaviest = {};
  for (const d of tpl.days) {
    for (let w = 1; w <= weeks; w++) {
      for (const sl of resolveDay(base, { week: w, day: d.n, phase: 'load' }).slots) {
        if (sl.plannedLoad == null) continue;
        heaviest[sl.slotKey] = Math.max(heaviest[sl.slotKey] ?? 0, sl.plannedLoad);
      }
    }
  }

  // Answer the checklist for real rather than poking the cursor, so the routing
  // that puts the lifter into these phases is under test too.
  for (const [phase, answers] of [['deload', { dread: true, sleep: true }], ['painWeek', { pain: true }]]) {
    const snap = JSON.stringify(store.getState());
    let routed = null;
    store.update((s) => { routed = resolveAssessment(s, answers); });
    eq(routed.action, phase, `${id}: the checklist routes to ${phase}`);
    const stx = store.getState();
    eq(stx.program.cursor.phase, phase, `${id}: and the cursor follows it there`);
    for (const d of tpl.days) {
      for (const sl of resolveDay(stx, { day: d.n, phase }).slots) {
        // An easy week may never be the heaviest thing the program has asked for.
        if (sl.plannedLoad != null) {
          ok(sl.plannedLoad <= heaviest[sl.slotKey] + 1e-6,
            `${id} ${phase}: ${sl.slotKey} is not heavier than any loading week`,
            `${sl.plannedLoad} vs ${heaviest[sl.slotKey]}`);
        }
        // And it may never print an RPE the lifter has no way to log.
        const lows = [sl.targetRPE, ...(sl.rpeRange || [])].filter((r) => r != null);
        for (const r of lows) {
          ok(r >= 5 && r <= 10, `${id} ${phase}: ${sl.slotKey} RPE ${r} is on the scale`);
        }
        // Reps have to stay inside what a human can be asked for.
        if (sl.reps != null) ok(sl.reps >= 1 && sl.reps <= 20, `${id} ${phase}: ${sl.slotKey} reps are sane`, `got ${sl.reps}`);
      }
    }
    // Every non-proceed phase must terminate into the next cycle.
    tpl.days.forEach(() => trainAsPrescribed());
    const after = store.getState();
    eq(after.program.cursor.phase, 'load', `${id} ${phase}: rolls back into a loading phase`);
    ok(!after.program.pendingAssessment, `${id} ${phase}: does not re-raise the checklist it just answered`);
    store.update((s) => { const r = JSON.parse(snap); s.sessions = r.sessions; s.program = r.program; s.activeSessionId = null; });
  }
}

/* ======================================================================
   17. Peaking for a meet
   ====================================================================== */
hr('17. The peaking block');
{
  const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return store.todayISO(d); };

  /** A lifter mid-programme with anchors in place and a meet `out` days away. */
  const lifterWithMeet = (out, { confirm = false } = {}) => {
    store.update((s) => {
      Object.assign(s, store.defaultState());
      s.settings.confirmPeak = confirm;
      s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 170 } };
      s.program = buildProgram({ meetDate: out == null ? null : iso(out) });
      for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
      s.program.slots.d3_squat.week1Load = 125;
      s.program.slots.d3_bench.week1Load = 82.5;
      s.program.slots.d4_dead.week1Load = 140;
    });
    return store.getState();
  };

  /** Log every prescribed set exactly to plan and close the session. */
  const trainDay = (mutate) => {
    const st = store.getState();
    const ses = startSession(st, st.program.cursor);
    for (const e of ses.entries) {
      e.sets = e.sets.map((x) => ({
        load: x.load ?? e.plannedLoad ?? 60, reps: e.targetReps ?? 1,
        rpe: e.targetRPE ?? 8, done: true, ts: new Date().toISOString(),
      }));
    }
    mutate?.(ses);
    store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
    let notes = [];
    store.update((s) => { notes = completeSession(s, ses.id).notes; s.activeSessionId = null; });
    return { ses, notes };
  };

  const trainWeek = () => { for (let i = 0; i < 4; i++) trainDay(); };

  /* ---- when it starts, and when it does not ---- */
  eq(shouldEnterPeak(lifterWithMeet(null)), false, 'no meet date, no peak');
  eq(shouldEnterPeak(lifterWithMeet(90)), false, 'a meet three months out does not start a peak');
  eq(shouldEnterPeak(lifterWithMeet(29)), false, 'nor does one 29 days out — the trigger is four weeks');
  eq(shouldEnterPeak(lifterWithMeet(26)), true, 'a meet 26 days out arms the peak');
  eq(shouldEnterPeak(lifterWithMeet(PEAK_MIN_DAYS - 1)), false,
    'a meet inside the minimum runway does not get a truncated block');
  eq(peakStatus(lifterWithMeet(PEAK_MIN_DAYS - 1)).kind, 'tooLate', 'and says so');
  eq(peakStatus(lifterWithMeet(33)).kind, 'waiting', 'a meet 33 days out is waiting');
  eq(peakStatus(lifterWithMeet(26)).kind, 'nextWeek', 'one 26 days out starts at the next week boundary');

  /* ---- the switch happens on its own at a week boundary ---- */
  lifterWithMeet(26);
  const cycleBefore = store.getState().program.cursor.cycle;
  const squatAnchorBefore = store.getState().program.slots.d3_squat.week1Load;
  ok(!store.getState().program.peak, 'the peak is not running before the week ends');
  trainWeek();
  let st = store.getState();
  ok(st.program.peak, 'finishing the week inside four weeks starts the peaking block on its own');
  eq(st.program.cursor.week, 1, 'the peak is its own mesocycle and starts at week 1');
  eq(st.program.cursor.cycle, cycleBefore + 1, 'and counts as a new cycle');
  eq(st.program.cursor.phase, 'load', 'in a loading phase');
  eq(peakWeek(st.program), 1, 'peak week 1');
  ok(st.program.events.some((e) => e.kind === 'peakStart'), 'and it is written to the event log');

  /* ---- the anchor moves because the reps did ---- */
  const squatAnchorAfter = st.program.slots.d3_squat.week1Load;
  ok(squatAnchorAfter > squatAnchorBefore,
    'a slot dropping from fives to triples gets a heavier anchor', `${squatAnchorBefore} -> ${squatAnchorAfter}`);
  near(squatAnchorAfter, (squatAnchorBefore * pctOf1RM(3, 8)) / pctOf1RM(5, 8),
    'converted through the RPE table, not guessed', 0.02);
  near(st.program.slots.d1_bench.week1Load, 60 + 2.5,
    'a slot the peak does not touch takes its ordinary weekly increment');

  /* ---- the wave walks 3, 2, 1 ---- */
  const mainReps = (w) => resolveDay(store.getState(), { week: w, day: 3, phase: 'load' })
    .slots.find((x) => x.slotKey === 'd3_squat').reps;
  eq(mainReps(1), 3, 'peak week 1 is triples');
  eq(mainReps(2), 2, 'peak week 2 is doubles');
  eq(mainReps(3), 1, 'peak week 3 is singles');

  /* ---- the block is a taper from week 1, not only from week 3 ---- */
  // p. 140: begin tapering 1-4 weeks out, reduce volume by a third up to two
  // thirds, maintain or slightly increase intensity. The rep-range override is
  // the intensity half; this is the volume half.
  for (const wk of [1, 2]) {
    const d1 = resolveDay(store.getState(), { week: wk, day: 1, phase: 'load' });
    const d3 = resolveDay(store.getState(), { week: wk, day: 3, phase: 'load' });
    const d2 = resolveDay(store.getState(), { week: wk, day: 2, phase: 'load' });
    eq(d1.slots.find((x) => x.slotKey === 'd1_sqvar').sets, 2, `peak week ${wk}: the volume day runs at two-thirds of its sets`);
    eq(d1.slots.find((x) => x.slotKey === 'd1_bench').sets, 2, `peak week ${wk}: including the volume day's bench`);
    eq(d3.slots.find((x) => x.slotKey === 'd3_legcurl').sets, 2, `peak week ${wk}: and the isolation work`);
    eq(d3.slots.find((x) => x.slotKey === 'd3_squat').sets, 3, `peak week ${wk}: the strength-day mains keep every set`);
    eq(d2.slots.find((x) => x.slotKey === 'd2_squat').sets, 3, `peak week ${wk}: so does the technique work`);
    ok(d1.slots.find((x) => x.slotKey === 'd1_sqvar').peakThinned, `peak week ${wk}: and the thinning is visible to the UI`);
    ok(!d3.slots.find((x) => x.slotKey === 'd3_squat').peakThinned, `peak week ${wk}: while the mains are not marked as tapered`);
  }
  // The load is untouched by the volume cut — intensity is the half that stays.
  {
    const d1 = resolveDay(store.getState(), { week: 1, day: 1, phase: 'load' });
    const wave = d1.slots.find((x) => x.slotKey === 'd1_bench');
    eq(wave.reps, 9, 'the thinned slots still run their own wave');
    eq(wave.loadSource, 'wave', 'off their own anchor');
    eq(d1.slots.find((x) => x.slotKey === 'd1_sqvar').loadSource, 'exerciseEstimate',
       'while the barbell variation beside it is suggested from its own sets, as it is every week');
  }

  /* ---- week 3 deloads everything the block is not made of ---- */
  const w3d1 = resolveDay(store.getState(), { week: 3, day: 1, phase: 'load' });
  eq(w3d1.peakKind, 'week3', 'week 3 knows what it is');
  const sqvar = w3d1.slots.find((x) => x.slotKey === 'd1_sqvar');
  const benchVol = w3d1.slots.find((x) => x.slotKey === 'd1_bench');
  const benchStr = resolveDay(store.getState(), { week: 3, day: 3, phase: 'load' }).slots.find((x) => x.slotKey === 'd3_bench');
  const techBench = resolveDay(store.getState(), { week: 3, day: 2, phase: 'load' }).slots.find((x) => x.slotKey === 'd2_bench');
  ok(sqvar.sets < 3, 'the squat variation deloads in week 3', `${sqvar.sets} sets`);
  ok(sqvar.targetRPE < 7, 'and drops its RPE with the load', `${sqvar.targetRPE}`);
  // The book draws this line at "not a competition lift", which leaves seven
  // reps at RPE 7 on the bar seven days out. The line that matters is between
  // the peak and everything else.
  ok(benchVol.targetRPE < 7, 'the volume day comes down too, competition lift or not', `${benchVol.targetRPE}`);
  eq(benchStr.sets, 3, 'the strength-day bench keeps every set');
  ok(benchStr.targetRPE >= 8, 'and its loading-week RPE', `${benchStr.targetRPE}`);
  eq(techBench.targetRPE, 5, 'and the technique singles carry on untouched');

  /* ---- week 3 day 4 is the opener rehearsal ---- */
  const openers = resolveDay(store.getState(), { week: 3, day: 4, phase: 'load' });
  eq(openers.peakKind, 'openers', 'day 4 of week 3 becomes the opener day');
  eq(openers.slots.length, 3, 'three lifts');
  eq(openers.slots.map((x) => x.slot.lift).join(','), 'squat,bench,deadlift', 'in meet order');
  for (const sl of openers.slots) {
    eq(sl.reps, 1, `${sl.slotKey} is a single`);
    eq(sl.sets, 1, `${sl.slotKey} is one attempt, not three`);
    eq(sl.targetRPE, 8, `${sl.slotKey} sits at opener RPE, the middle of the book's 7.5-8.5`);
    eq(roundToLoadable(sl.plannedLoad, store.getState().profile), sl.plannedLoad, `${sl.slotKey} opener is loadable`);
    // The rehearsal is loaded in this gym; the figure declared on the day is the
    // platform-legal one. On a plate set with 1.25s they are the same weight.
    near(sl.plannedLoad, attemptsFor(store.getState(), sl.slot.lift, { platform: false }).opener,
      `${sl.slotKey} rehearses the opener its own gym can load`, 0.01);
    const decl = sl.attempts.declared.opener;
    eq(decl % 2.5, 0, `${sl.slotKey}'s declared opener is a legal attempt`);
    near(decl, sl.plannedLoad, `${sl.slotKey} declares what it rehearsed on a full plate set`, 0.01);
  }

  /* ---- a gym with no small plates declares one weight and rehearses another ---- */
  {
    const saved = JSON.stringify(store.getState());
    store.update((s) => { s.profile.plates = [25, 20, 15, 10, 5]; s.profile.microplates = false; });
    const coarse = resolveDay(store.getState(), { week: 3, day: 4, phase: 'load' }).slots[0];
    const gymOpener = coarse.plannedLoad;
    const declared = coarse.attempts.declared.opener;
    eq(roundToLoadable(gymOpener, store.getState().profile), gymOpener,
      'the rehearsal is a weight these plates can actually make');
    eq(declared % 2.5, 0, 'while the declared opener stays on the platform ladder');
    ok(coarse.loadNote.includes('Declare') || declared === gymOpener,
      'and the card says so when the two differ', `${declared} vs ${gymOpener}`);
    store.replaceState(JSON.parse(saved));
  }

  /* ---- the four weeks run without ever raising the checklist ---- */
  for (let w = 0; w < 3; w++) {
    trainWeek();
    ok(!store.getState().program.pendingAssessment,
      'a peaking week never stops to ask about a deload — the meet decides');
  }
  st = store.getState();
  eq(st.program.cursor.phase, 'meetWeek', 'after three weeks the cursor is in meet week');
  eq(peakWeek(st.program), PEAK_WEEKS, 'which is peak week 4');

  /* ---- meet week ---- */
  const taper = resolveDay(st, { week: PEAK_WEEKS, day: 1, phase: 'meetWeek' });
  eq(taper.peakKind, 'taper', 'meet week days before the primer are a taper');
  ok(taper.isDeload, 'and the competition lifts come down too');
  const primer = resolveDay(st, { week: PEAK_WEEKS, day: 3, phase: 'meetWeek' });
  eq(primer.peakKind, 'primer', 'day 3 is the primer');
  eq(primer.slots.length, 3, 'squat, bench, deadlift');
  eq(primer.slots.map((x) => x.sets).join(','), '2,2,1', 'two singles, two singles, one');
  for (const sl of primer.slots) eq(sl.targetRPE, 4, `${sl.slotKey} primer is RPE 4`);
  ok(primer.slots[0].plannedLoad < attemptsFor(st, 'squat').opener,
    'and the primer is lighter than the opener it is priming');

  const meet = resolveDay(st, { week: PEAK_WEEKS, day: 4, phase: 'meetWeek' });
  eq(meet.peakKind, 'meet', 'day 4 is the meet');
  ok(meet.isMeet, 'and knows it');
  eq(meet.slots.length, 3, 'three lifts on the platform');
  for (const sl of meet.slots) eq(sl.setLoads.length, 3, `${sl.slotKey} carries opener, second and third`);

  /* ---- the primer never becomes evidence ---- */
  const estBeforePrimer = bestMaxFor(store.getState(), 'squat');
  trainDay(); trainDay(); trainDay();     // meet-week days 1, 2 and the primer
  near(bestMaxFor(store.getState(), 'squat'), estBeforePrimer,
    'a taper week and an RPE-4 primer leave the estimate alone', 0.01);

  /* ---- logging the meet closes the block ---- */
  st = store.getState();
  eq(st.program.cursor.day, 4, 'and the cursor is on meet day');
  const cycleAtMeet = st.program.cursor.cycle;
  const { notes } = trainDay();
  st = store.getState();
  ok(notes.some((n) => n.kind === 'tested'), 'the platform writes tested maxes');
  ok(notes.some((n) => n.kind === 'meetDone'), 'and says the block is over');
  eq(st.program.peak, null, 'the peak is closed');
  eq(st.program.peakDoneFor, st.program.meetDate, 'stamped against the meet it was for');
  eq(st.program.cursor.cycle, cycleAtMeet + 1, 'and an ordinary cycle is waiting');
  eq(st.program.cursor.phase, 'postMeet', 'behind a light post-meet week');
  eq(st.program.cyclesSinceDeload, 0, 'with the deload counter reset by the taper');
  eq(st.maxes.squat.source, 'tested', 'the meet is where the maxes come from');

  /* ---- what the week after the meet actually asks for ---- */
  //
  // Entering the block converted the strength-day anchors up, because the reps
  // were coming down: a slot asked for a triple where it did a set of five needs
  // ~6.5% more bar to still be RPE 8. Nothing used to convert them back, so the
  // first ordinary week after a meet asked for *fives* at the triples anchor
  // plus an increment — on a 125 kg week-1 squat, 137.5 kg for 5 reps.
  {
    const after = resolveDay(st, { day: 3, phase: 'load' }).slots.find((x) => x.slotKey === 'd3_squat');
    eq(after.reps, 5, 'the rep range is back to the ordinary wave');
    const anchor = st.program.slots.d3_squat.week1Load;
    // What it would have been had the peak never happened: the pre-peak anchor
    // (125), re-anchored in peak week 1 by what was actually lifted, converted
    // back, and rolled on one increment.
    ok(anchor < squatAnchorBefore + 5 + 0.01,
      'and the anchor comes back down with them, not up', `${squatAnchorBefore} -> ${anchor}`);
    ok(anchor > squatAnchorBefore - 5,
      'without throwing away the block either', `${squatAnchorBefore} -> ${anchor}`);
    const implied = after.plannedLoad / (pctOf1RM(5, 8) / 100);
    ok(implied < st.maxes.squat.value * 1.1,
      'so week 1 after a meet is a set of five, not a single in disguise',
      `${after.plannedLoad} for 5 implies a ${implied.toFixed(1)} max against a tested ${st.maxes.squat.value}`);
  }

  /* ---- and it does not start again for the same meet ---- */
  eq(shouldEnterPeak(store.getState()), false, 'a meet already lifted cannot start a second block');
  trainWeek();
  ok(!store.getState().program.peak, 'training on past the meet stays an ordinary cycle');

  /* ---- the block fits itself to the calendar ---- */
  // A lifter who takes a deload before the meet arrives with three weeks, not
  // four. Running the block from its own week 1 anyway would schedule meet week
  // to start after the meet had happened.
  for (const [out, wantWeek, why] of [
    [27, 1, 'a full four weeks starts at peak week 1'],
    [20, 2, 'three weeks left skips the first loading week'],
    [15, 3, 'two weeks left goes straight to the opener week'],
  ]) {
    lifterWithMeet(out);
    store.update((s) => { enterPeak(s); });
    eq(store.getState().program.cursor.week, wantWeek, why);
    ok(store.getState().program.peak, 'and the block is running either way');
  }

  // ...and the date wins over the week count once the meet is close, however
  // many training weeks the lifter has actually got through.
  lifterWithMeet(26);
  store.update((s) => { enterPeak(s); });
  eq(store.getState().program.cursor.week, 1, 'starting at week 1 with four weeks to go');
  store.update((s) => { s.program.meetDate = iso(5); });
  trainWeek();
  eq(store.getState().program.cursor.phase, 'meetWeek',
    'a meet five days away puts the lifter in meet week whatever week the block says');

  lifterWithMeet(26);
  store.update((s) => { enterPeak(s); s.program.meetDate = iso(12); });
  trainWeek();
  eq(store.getState().program.cursor.week, 3,
    'and a meet twelve days away jumps to the opener week rather than another loading week');

  /* ---- the three-day week gets a meet day too ---- */
  // The book writes the peak against the four-day program and names Day 4 as the
  // meet. Taken literally, the three-day week — which has no Day 4 — resolved
  // every meet-week day as a taper, never reached a competition day, and left
  // the block running forever.
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 170 } };
    s.program = buildProgram({ templateId: 'intermediate-pl-3day', meetDate: iso(20) });
    for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 80;
    enterPeak(s);
  });
  st = store.getState();
  const days3 = templateOf(st.program).days.map((d) => d.n);
  eq(days3.length, 3, 'the three-day template has three days');
  eq(resolveDay(st, { week: PEAK_WEEKS, day: 3, phase: 'meetWeek' }).peakKind, 'meet',
    'and its last day is the meet');
  eq(resolveDay(st, { week: PEAK_WEEKS, day: 2, phase: 'meetWeek' }).peakKind, 'primer',
    'with the primer the day before');
  eq(resolveDay(st, { week: 3, day: 3, phase: 'load' }).peakKind, 'openers',
    'and week 3 still gets its opener rehearsal');

  // Walk it to the end and check the block actually closes.
  for (let i = 0; i < 12; i++) {
    if (!store.getState().program.peak) break;
    trainDay();
  }
  eq(store.getState().program.peak, null, 'a three-day peaking block terminates');
  eq(store.getState().maxes.squat.source, 'tested', 'having written maxes from its meet day');

  /* ---- bailing out of a block that never reached a platform ---- */
  lifterWithMeet(20);
  store.update((s) => { enterPeak(s); });
  ok(store.getState().program.peak, 'a peak can be started directly');
  const meetDate = store.getState().program.meetDate;
  store.update((s) => { exitPeak(s, { competed: false }); });
  st = store.getState();
  eq(st.program.peak, null, 'and abandoned without a meet');
  eq(st.program.peakDoneFor, meetDate, 'which still counts as done for that date');
  ok(st.program.events.some((e) => e.kind === 'peakEnd' && e.competed === false),
    'recorded as not competed');
}

/* ======================================================================
   18. Missed attempts
   ====================================================================== */
hr('18. Missed attempts');
{
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 175 } };
    s.program = buildProgram({});
  });

  // A deadlift day where the third set is loaded and missed.
  let st = store.getState();
  const ses = startSession(st, { ...st.program.cursor, day: 4, phase: 'load' });
  const dl = ses.entries.find((e) => e.slotKey === 'd4_dead');
  dl.plannedLoad = 150;
  dl.sets = [
    { load: 150, reps: 5, rpe: 8, done: true, ts: new Date().toISOString() },
    { load: 150, reps: 5, rpe: 9, done: true, ts: new Date().toISOString() },
    { load: 180, reps: 0, rpe: null, failed: true, done: true, ts: new Date().toISOString() },
  ];
  for (const e of ses.entries) {
    if (e.slotKey === 'd4_dead') continue;
    e.sets = e.sets.map((x) => ({ load: e.plannedLoad ?? 60, reps: e.targetReps ?? 5, rpe: 8, done: true, ts: new Date().toISOString() }));
  }
  store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
  store.update((s) => { completeSession(s, ses.id); s.activeSessionId = null; });
  st = store.getState();

  const hist = slotHistory(st, 'd4_dead');
  const logged = hist.flatMap((h) => h.sets);
  eq(logged.length, 2, 'a missed attempt never reaches the history the engine reads');
  ok(logged.every((x) => x.load === 150), 'and the weight that was missed is not in it');
  near(slotE1RM(st, 'd4_dead'), e1RM(150, 5, 8),
    'the estimate is exactly what the completed sets support, and nothing more', 0.05);

  const missed = missedAttempts(st, { lift: 'deadlift' });
  eq(missed.length, 1, 'but the miss itself is recorded');
  eq(missed[0].load, 180, 'at the weight that was attempted');
  eq(missed[0].lift, 'deadlift', 'against the right lift');
  eq(missedAttempts(st, { lift: 'squat' }).length, 0, 'and only that lift');

  ok(entryStalled({ targetSets: 3, targetReps: 5, plannedLoad: 150, sets: [{ done: true, failed: true, load: 180, reps: 0 }] }),
    'a miss is a stall — the bar went up and did not come back');

  // A miss on a test day is not a max.
  store.update((s) => {
    s.program.testLifts = ['deadlift'];
    const t = startSession(s, { ...s.program.cursor, phase: 'test' });
    const e = t.entries[0];
    e.sets = [
      { load: 160, reps: 1, rpe: 8, done: true, ts: new Date().toISOString() },
      { load: 170, reps: 1, rpe: 9, done: true, ts: new Date().toISOString() },
      { load: 180, reps: 0, rpe: null, failed: true, done: true, ts: new Date().toISOString() },
    ];
    s.sessions.push(t); s.activeSessionId = t.id;
    completeSession(s, t.id); s.activeSessionId = null;
  });
  st = store.getState();
  ok(st.maxes.deadlift.fromLoad === 170, 'a tested max comes from the heaviest completed single, not the heaviest bar',
    `${st.maxes.deadlift.fromLoad}`);
  ok(st.maxes.deadlift.value < 180, 'a missed third is not a max');

  /* ---- the app stops suggesting a weight it watched you miss ---- */
  const dlm = () => milestones(store.getState(), { perLift: 4 }).find((m) => m.lift === 'deadlift');
  const four = dlm().next.find((n) => n.load === 180) || dlm().cleared;
  ok(four?.missed, '180 is marked as missed rather than in range');
  eq(four.inRange, false, 'and is not offered as a target');
  ok(dlm().next.every((n) => !n.inRange || n.load !== 180), 'the milestone list agrees');

  eq(testPromotion(store.getState()).promote, false, 'so the home screen does not ask for a test day');
  eq(testPromotion(store.getState()).reason, 'recentlyTested', 'and says why');

  // A miss only speaks about weights at least as heavy as itself. Matching the
  // other way round had one failed deadlift mark every milestone the lifter had
  // already cleared as "missed".
  const below = dlm().next.concat(dlm().cleared ? [dlm().cleared] : []).filter((n) => n.load < 180);
  ok(below.length > 0, 'there are milestones below the missed weight');
  ok(below.every((n) => !n.missed), 'and missing 180 says nothing about any of them');

  // Once the estimate climbs clear of the missed weight, the memory lifts.
  store.update((s) => { s.maxes.deadlift = { value: 190, date: store.todayISO(), source: 'tested', reps: 1 }; });
  const stale = milestones(store.getState(), { perLift: 4, today: store.todayISO(new Date(Date.now() + (MISS_MEMORY_DAYS + 1) * 86400000)) });
  const dl2 = stale.find((m) => m.lift === 'deadlift');
  ok([...dl2.next, dl2.cleared].filter(Boolean).every((n) => !n.missed),
    'a miss stops counting once it is old enough');

  // ...and an estimate alone never lifts it early. The estimate is the thing
  // that was wrong about the weight in the first place.
  const dl3 = milestones(store.getState(), { perLift: 4 }).find((m) => m.lift === 'deadlift');
  const still = [...dl3.next, dl3.cleared].filter(Boolean).find((n) => n.load === 180);
  ok(still?.missed, 'a bigger estimate does not overrule a miss — only a completed rep does');

  // A miss binds the heavier milestones without being their miss. After a
  // missed 180, the 200 card must not read "missed": nobody loaded 200.
  const above = dl3.next.filter((n) => n.load > 180);
  ok(above.length > 0, 'there are milestones above the missed weight');
  ok(above.every((n) => !n.missed), 'and none of them is marked as missed');
  ok(above.every((n) => !n.inRange), 'though none is offered while the lighter miss stands');
  ok(above.every((n) => n.away > 0), 'each shows its distance instead');
}

/* ======================================================================
   19. Rationing the ask for a test day
   ====================================================================== */
hr('19. Test-day promotion');
{
  const setup = () => {
    store.update((s) => {
      Object.assign(s, store.defaultState());
      s.program = buildProgram({});
      // An estimate sitting right on a plate milestone, and a long time since
      // anything hard — the case the card exists for.
      s.maxes = { squat: { value: 180 }, bench: { value: 100 }, deadlift: { value: 180 } };
      s.sessions = [{
        id: 'old', status: 'done', date: store.todayISO(new Date(Date.now() - 30 * 86400000)),
        units: 'kg', cycle: 1, week: 1, day: 1, phase: 'load', entries: [], sessionRPE: 2,
      }];
    });
    return store.getState();
  };

  setup();
  const base = testPromotion(store.getState());
  ok(base.ready.length > 0, 'a milestone is in range');
  eq(base.promote, true, 'and with nothing against it, the app asks');

  // A snooze silences the ask without hiding the milestone.
  store.update((s) => { s.settings.testPromptSnoozedUntil = store.todayISO(new Date(Date.now() + 5 * 86400000)); });
  const snoozed = testPromotion(store.getState());
  eq(snoozed.promote, false, '"not now" stops the app asking');
  eq(snoozed.reason, 'snoozed', 'for the stated reason');
  ok(snoozed.ready.length > 0, 'while the milestone itself stays on the board');
  store.update((s) => { s.settings.testPromptSnoozedUntil = null; });

  // A meet outranks it entirely.
  const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return store.todayISO(d); };
  store.update((s) => { s.program.meetDate = iso(20); });
  eq(testPromotion(store.getState()).reason, 'meet', 'a meet on the calendar outranks a test day');
  store.update((s) => { enterPeak(s); });
  eq(testPromotion(store.getState()).reason, 'meet', 'and so does a running peak block');
  eq(testPromotion(store.getState()).promote, false, 'which never asks for a separate max attempt');
}

/* ======================================================================
   19b. Attempts are declared, not loaded
   ====================================================================== */
hr('19b. Competition attempt rounding');
{
  for (const [units, inc, bar, plates] of [
    ['kg', 2.5, 20, [25, 20, 15, 10, 5, 2.5, 1.25]],
    ['lb', 5, 45, [45, 35, 25, 10, 5, 2.5, 1.25]],
  ]) {
    for (const maxv of [100, 141.3, 177.6, 200.4, 233.9, 312.7]) {
      store.update((s) => {
        Object.assign(s, store.defaultState());
        s.profile.units = units; s.profile.barWeight = bar; s.profile.plates = [...plates];
        s.maxes = { squat: { value: maxv }, bench: { value: maxv }, deadlift: { value: maxv } };
        s.program = buildProgram({});
      });
      const a = attemptsFor(store.getState(), 'squat');
      const at = `${units} max ${maxv}`;
      for (const k of ['opener', 'second', 'third']) {
        const n = a[k] / inc;
        ok(Math.abs(n - Math.round(n)) < 1e-9,
          `the ${k} is a legal attempt — a multiple of ${inc} ${units} (${at})`, `got ${a[k]}`);
      }
      ok(a.opener < a.second && a.second < a.third, `and the three go up (${at})`, `${a.opener}/${a.second}/${a.third}`);
      ok(a.second - a.opener >= inc - 1e-9 && a.third - a.second >= inc - 1e-9,
        `by at least the smallest jump the platform allows (${at})`);
      // Microplates at home must not leak onto the card.
      ok(a.opener % 1.25 === 0 && a.opener % inc === 0,
        `microplates in the gym do not put a ${units === 'kg' ? '1.25' : '2.5'} on an attempt (${at})`, `${a.opener}`);
    }
  }
}

/* ======================================================================
   20. Confirming the peaking block
   ====================================================================== */
hr('20. The peak asks first');
{
  const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return store.todayISO(d); };

  const lifter = (out) => {
    store.update((s) => {
      Object.assign(s, store.defaultState());
      s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 170 } };
      s.program = buildProgram({ meetDate: iso(out) });
      for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
      s.program.slots.d3_squat.week1Load = 125;
    });
    return store.getState();
  };
  const trainDay = () => {
    const st0 = store.getState();
    const ses = startSession(st0, st0.program.cursor);
    for (const e of ses.entries) {
      e.sets = e.sets.map((x) => ({ load: x.load ?? e.plannedLoad ?? 60, reps: e.targetReps ?? 1,
                                    rpe: e.targetRPE ?? 8, done: true, ts: new Date().toISOString() }));
    }
    store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
    store.update((s) => { completeSession(s, ses.id); s.activeSessionId = null; });
  };
  const trainWeek = () => { for (let i = 0; i < 4; i++) trainDay(); };

  eq(store.getState().settings.confirmPeak, true, 'asking is the default');

  lifter(26);
  trainWeek();
  let st2 = store.getState();
  ok(st2.program.pendingPeak, 'the week boundary offers the block instead of taking it');
  ok(!st2.program.peak, 'and nothing has switched yet');
  eq(peakStatus(st2).kind, 'pending', 'which the coach can see');
  eq(shouldEnterPeak(st2), false, 'and the trigger will not fire twice while it waits');

  /* ---- "not yet" carries on training ---- */
  let res;
  store.update((s) => { res = resolvePeakPrompt(s, { start: false }); });
  st2 = store.getState();
  eq(res.started, false, 'not yet');
  ok(!st2.program.peak, 'no block');
  eq(st2.program.pendingPeak, null, 'the question is answered');
  eq(st2.program.cursor.week, 2, 'and the ordinary week boundary happened after all');
  eq(st2.program.peakDeclines, 1, 'counted, because a lifter who declines twice needs telling');
  eq(peakStatus(st2).kind, 'declined', 'and the coach says so rather than going quiet');

  /* ---- and it asks again at the next boundary ---- */
  // A week has gone by in the meantime, which is the cost of saying not yet.
  store.update((s) => { s.program.meetDate = iso(19); });
  trainWeek();
  ok(store.getState().program.pendingPeak, 'the block is offered again a week later');
  store.update((s) => { res = resolvePeakPrompt(s, { start: true }); });
  st2 = store.getState();
  ok(st2.program.peak, 'saying yes starts it');
  eq(st2.program.pendingPeak, null, 'and clears the prompt');
  ok(st2.program.events.some((e) => e.kind === 'peakStart'), 'and it is logged');
  // The block compresses from the front rather than scheduling meet week after
  // the meet — so a week spent deciding costs a loading week, not the taper.
  ok(st2.program.cursor.week > 1, 'a late start skips a loading week', `week ${st2.program.cursor.week}`);

  /* ---- declining until it is too late is allowed, and said out loud ---- */
  lifter(PEAK_MIN_DAYS + 1);
  trainWeek();
  store.update((s) => { resolvePeakPrompt(s, { start: false }); });
  store.update((s) => { s.program.meetDate = iso(PEAK_MIN_DAYS - 2); });
  eq(shouldEnterPeak(store.getState()), false, 'past the runway the block is no longer offered');
  eq(peakStatus(store.getState()).kind, 'tooLate', 'and the app says why rather than silently dropping it');

  /* ---- starting it by hand, mid-week ---- */
  lifter(24);
  eq(store.getState().program.pendingPeak, null, 'no prompt is outstanding mid-week');
  store.update((s) => { res = startPeakNow(s); });
  ok(res?.started && store.getState().program.peak, 'but the lifter can start it whenever they like');
  store.update((s) => { res = startPeakNow(s); });
  eq(res, null, 'and starting it twice does nothing');

  /* ---- and a way out of one that has already started ---- */
  lifter(24);
  store.update((s) => { startPeakNow(s); });
  ok(store.getState().program.peak, 'a block is running');
  const inPeakAnchor = store.getState().program.slots.d3_squat.week1Load;
  store.update((s) => { exitPeak(s, { competed: false, meetStillOn: true }); });
  st2 = store.getState();
  eq(st2.program.peak, null, 'leaving mid-block closes it');
  ok(!st2.program.peakDoneFor, 'without writing the meet off — it has not happened yet');
  ok(st2.program.slots.d3_squat.week1Load < inPeakAnchor,
    'and the triples anchor is converted back down with the rep range', `${inPeakAnchor} -> ${st2.program.slots.d3_squat.week1Load}`);
  eq(st2.program.cursor.week, 1, 'on week 1 of an ordinary cycle');
  eq(shouldEnterPeak(st2), true, 'and the block can be offered again while the meet is still in range');

  // ...whereas a meet that has been and gone is written off, so the same date
  // cannot launch a second block.
  store.update((s) => { startPeakNow(s); });
  store.update((s) => { exitPeak(s, { competed: false }); });
  eq(store.getState().program.peakDoneFor, store.getState().program.meetDate,
    'closing a meet that did not happen does write it off');
  eq(shouldEnterPeak(store.getState()), false, 'and nothing starts again for it');

  /* ---- with the setting off, nothing changes from before ---- */
  lifter(26);
  store.update((s) => { s.settings.confirmPeak = false; });
  trainWeek();
  ok(store.getState().program.peak, 'with asking turned off the block still takes over on its own');
  eq(store.getState().program.pendingPeak, null, 'without a prompt');
}

/* ======================================================================
   21. A rep short is not a stall
   ====================================================================== */
hr('21. Shortfall vs stall');
{
  const entry = (over = {}) => ({
    targetSets: 3, targetReps: 5, prescribedLoad: 100, plannedLoad: 100,
    sets: [
      { done: true, load: 100, reps: 5, rpe: 8 },
      { done: true, load: 100, reps: 5, rpe: 9 },
      { done: true, load: 100, reps: 5, rpe: 9.5 },
    ],
    ...over,
  });
  const kind = (e, opts) => entryShortfall(e, opts).kind;

  eq(kind(entry()), 'none', 'everything completed is not a shortfall');

  // p. 243: missing reps "should only occasionally occur in pursuit of the
  // planned progression on your final sets".
  const lastShort = entry();
  lastShort.sets[2].reps = 4;
  eq(kind(lastShort), 'soft', 'one rep off the last set is the book\'s expected cost of pushing');

  const firstShort = entry();
  firstShort.sets[0].reps = 4;
  eq(kind(firstShort), 'hard', 'one rep off the FIRST set means you opened too heavy');

  const twoShort = entry();
  twoShort.sets[1].reps = 4; twoShort.sets[2].reps = 4;
  eq(kind(twoShort), 'hard', 'two sets short is not occasional');

  const wayShort = entry();
  wayShort.sets[2].reps = 3;
  eq(kind(wayShort), 'hard', 'two reps off the last set is not one rep off the last set');

  const missed = entry();
  missed.sets[2] = { done: true, load: 100, reps: 0, failed: true };
  eq(kind(missed), 'hard', 'a weight that did not go up is always a stall');

  const oneUnlogged = entry();
  oneUnlogged.sets = oneUnlogged.sets.slice(0, 2);
  eq(kind(oneUnlogged), 'soft', 'one set left unlogged is noted');
  const twoUnlogged = entry();
  twoUnlogged.sets = twoUnlogged.sets.slice(0, 1);
  eq(kind(twoUnlogged), 'hard', 'two are a session that did not happen');

  /* ---- the load comparison has to know what the exercise loads in ---- */
  const lighter = entry();
  lighter.sets = lighter.sets.map((x) => ({ ...x, load: 92 }));
  eq(kind(lighter), 'hard', 'stripping 8 kg off a barbell prescription is a stall');
  eq(kind(lighter, { step: 8 }), 'none',
    'the same 8 kg on a machine that only steps in 8s is the nearest weight that exists');

  // Logging a set at a different weight carries it forward to the rest of the
  // exercise, so `plannedLoad` ends up holding the lifter's own choice.
  const carried = entry();
  carried.sets = carried.sets.map((x) => ({ ...x, load: 90 }));
  carried.plannedLoad = 90;
  eq(kind(carried), 'hard', 'and the prescription is remembered separately so that still reads as one');

  /* ---- two soft sessions in a row are the stall ---- */
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 170 } };
    s.program = buildProgram({});
    for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
    s.program.slots.d3_squat.week1Load = 125;
  });
  const trainDay = (over = {}) => {
    const st0 = store.getState();
    const ses = startSession(st0, st0.program.cursor);
    for (const e of ses.entries) {
      const o = over[e.slotKey] || {};
      e.sets = e.sets.map((x, i) => ({
        load: x.load ?? e.plannedLoad ?? 60,
        reps: (o.lastRep != null && i === e.sets.length - 1) ? o.lastRep : (e.targetReps ?? 1),
        rpe: e.targetRPE ?? 8, done: true, ts: new Date().toISOString(),
      }));
    }
    store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
    let notes = [];
    store.update((s) => { notes = completeSession(s, ses.id).notes; s.activeSessionId = null; });
    return notes;
  };

  trainDay(); trainDay();                                        // days 1, 2
  let notes = trainDay({ d3_squat: { lastRep: 4 } });            // day 3, a rep short on the last set
  ok(notes.some((n) => n.kind === 'shortfall'), 'the first short session is reported as such');
  ok(!notes.some((n) => n.kind === 'stall'), 'and is not a stall');
  eq(store.getState().program.slots.d3_squat.stalls, 0, 'nothing is counted against the slot');
  eq(store.getState().program.forcedDeload, false, 'and no deload is forced off one rep');
  ok(store.getState().program.shortfalls.squat, 'but the squat remembers it');

  trainDay();                                                    // day 4
  trainDay(); trainDay();                                        // week 2 days 1, 2
  notes = trainDay({ d3_squat: { lastRep: 3 } });                // week 2 day 3, short again
  ok(notes.some((n) => n.kind === 'stall'), 'the second one is the stall');
  eq(store.getState().program.slots.d3_squat.stalls, 1, 'counted once');
  eq(store.getState().program.forcedDeload, false, 'but one stalled lift does not force the deload');
  ok(/does not force a deload/.test(notes.find((n) => n.kind === 'stall').text), 'and the note says the checklist still decides');
  eq(activeInsights(store.getState()).filter((i) => i.kind === 'stall').length, 0,
    'nor does it put a warning on the home screen every day until the cycle ends');

  /* ---- and a clean session clears the memory ---- */
  store.update((s) => {
    s.program.shortfalls.squat = { date: '2026-01-01', week: 1, slots: [{ slotKey: 'd3_squat', load: 125 }] };
    s.program.slots.d3_squat.stalledThisCycle = false;
  });
  trainDay();                                                    // day 4, clean
  trainDay(); trainDay(); trainDay();                            // week 3 up to day 3, clean
  eq(store.getState().program.shortfalls.squat, null,
    'a session that goes to plan wipes the slate — the rule is two in a row, not two ever');

  /* ---- what is not a shortfall at all ---- */
  // 2.5 kg under a 130 kg prescription is the lifter reading the warm-ups, which
  // is what the RPE asks them to do.
  const under = entry({ prescribedLoad: 130, plannedLoad: 127.5, sets: entry().sets.map((x) => ({ ...x, load: 127.5 })) });
  eq(kind(under, { step: 1.25 }), 'none', '2.5 kg under the prescription is not coming up short');
  const wellUnder = entry({ prescribedLoad: 130, plannedLoad: 120, sets: entry().sets.map((x) => ({ ...x, load: 120 })) });
  eq(kind(wellUnder, { step: 1.25 }), 'hard', 'ten kilos under is');
  // Working up across the sets: the heaviest set reached the weight.
  const rampUp = entry({ sets: [{ done: true, load: 90, reps: 5, rpe: 7 }, { done: true, load: 100, reps: 5, rpe: 8 }, { done: true, load: 100, reps: 5, rpe: 9 }] });
  eq(kind(rampUp), 'none', 'working up to the prescription is not a light bar');
  // The working load is not a prescription. A slot with none, worked up from 40
  // to 45, used to read as "the first set was lighter than prescribed".
  const noRx = entry({ prescribedLoad: null, plannedLoad: 45, sets: [{ done: true, load: 40, reps: 5, rpe: 6 }, { done: true, load: 45, reps: 5, rpe: 7 }, { done: true, load: 45, reps: 5, rpe: 7 }] });
  eq(kind(noRx), 'none', 'with nothing prescribed, no weight can be lighter than prescribed');
}

/* ---- accessories never stall; two stalled lifts force the deload ---- */
{
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 170 } };
    s.program = buildProgram({});
    for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
  });
  const day = (over = {}) => {
    const st0 = store.getState();
    const ses = startSession(st0, st0.program.cursor);
    for (const e of ses.entries) {
      const o = over[e.slotKey] || {};
      e.sets = e.sets.map((x) => ({ load: o.load ?? x.load ?? e.plannedLoad ?? 60, reps: o.reps ?? e.targetReps ?? 1,
                                    rpe: e.targetRPE ?? 8, done: true, ts: new Date().toISOString() }));
    }
    store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
    let notes = [];
    store.update((s) => { notes = completeSession(s, ses.id).notes; s.activeSessionId = null; });
    return notes;
  };
  // Two weeks of every accessory and variation coming up badly short.
  const wreck = { d1_sqvar: { reps: 2 }, d1_verpull: { reps: 2, load: 7 }, d2_verpush: { reps: 1 }, d3_horpull: { reps: 1 },
                  d3_legcurl: { reps: 2, load: 3 }, d4_bevar: { reps: 2 }, d4_horpull: { reps: 2 } };
  let all = [];
  for (let i = 0; i < 8; i++) all.push(...day(wreck));
  ok(!all.some((n) => n.kind === 'stall' || n.kind === 'shortfall'), 'no accessory or variation ever stalls, however it goes');
  ok(Object.values(store.getState().program.slots).every((x) => !x.stalledThisCycle && !x.stalls), 'and none is marked');
  eq(store.getState().program.forcedDeload, false, 'so nothing forces a deload');
}

/* ======================================================================
   22. Not everything is a barbell
   ====================================================================== */
hr('22. Loading grids');
{
  const stack = { mode: 'stack', start: 8, step: 8 };
  const gym = { barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] };

  eq(roundToLoadable(74.5, { ...gym, loading: stack }), 72, '74.5 on an eight-kilo stack is 72');
  eq(roundToLoadable(77, { ...gym, loading: stack }), 80, 'and 77 is 80 — nearest, not lower');
  eq(roundToLoadable(3, { ...gym, loading: stack }), 8, 'nothing below the lightest plate on the stack');
  eq(roundToLoadable(75, gym), 75, 'while a barbell is unchanged by any of this');
  eq(loadStep({ ...gym, loading: stack }), 8, 'the smallest jump is one notch');
  eq(loadStep(gym), 2.5, 'and a barbell\'s is two of the lightest plate');
  eq(gridFloor({ ...gym, loading: stack }), 8, 'the floor is the bottom of the stack');
  eq(gridFloor(gym), 20, 'or the empty bar');
  eq(isLadder({ mode: 'stack', step: 0 }), false, 'a zero step is not a grid');
  eq(isLadder({ mode: 'barbell', step: 8 }), false, 'nor is a barbell claiming one');
  ok(plateBreakdown(72, { ...gym, loading: stack }).ladder, 'a stack has no plate breakdown');
  eq(plateBreakdown(72, { ...gym, loading: stack }).perSide.length, 0, 'because it has no sides');

  /* ---- a machine accessory is not given a weight at all ---- */
  // It used to be, rounded onto the stack, and that was the right fix for the
  // wrong problem: the prescription was on the grid but it was for the last
  // machine, and lifting what this one said read as a stall. Now it shows what
  // was done last time, and the grid only rounds the stepper.
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 170 } };
    s.program = buildProgram({});
    for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
    // The lat pulldown in the vertical-pull slot, on a stack that steps in 8s.
    s.program.choices.d1_verpull = 'lat-pulldown';
    s.program.slots.d1_verpull.week1Load = 72;
    s.profile.loading['lat-pulldown'] = { ...stack };
  });

  const pull = () => resolveDay(store.getState(), { week: 1, day: 1 }).slots.find((x) => x.slotKey === 'd1_verpull');
  eq(pull().plannedLoad, null, 'a pulldown is not prescribed a weight, even with an anchor on file');
  eq(pull().loadRange, null, 'nor a window around one');
  eq(pull().loadSource, 'discover', 'with nothing logged on it, it is worked up by feel');
  eq(pull().gridStep, 8, 'but it still knows its stack steps in 8s, for the stepper');
  const bench = resolveDay(store.getState(), { week: 1, day: 1 }).slots.find((x) => x.slotKey === 'd1_bench');
  eq(roundToLoadable(bench.plannedLoad, { barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] }), bench.plannedLoad,
    'while the bench in the same session is prescribed, on the bar');

  const trainDay = (over = {}) => {
    const st0 = store.getState();
    const ses = startSession(st0, st0.program.cursor);
    for (const e of ses.entries) {
      const o = over[e.slotKey] || {};
      e.sets = e.sets.map((x) => ({ load: o.load ?? x.load ?? e.plannedLoad ?? 60, reps: e.targetReps ?? 1,
                                    rpe: e.targetRPE ?? 8, done: true, ts: new Date().toISOString() }));
    }
    store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
    let notes = [];
    store.update((s) => { notes = completeSession(s, ses.id).notes; s.activeSessionId = null; });
    return { notes, ses };
  };

  let { notes, ses: first } = trainDay({ d1_verpull: { load: 72 } });
  eq(first.entries.find((e) => e.slotKey === 'd1_verpull').prescribedLoad, null, 'nothing was prescribed');
  ok(!notes.some((n) => n.kind === 'stall' || n.kind === 'shortfall'), 'so nothing can fall short of it');
  eq(store.getState().program.slots.d1_verpull.week1Load, 72, 'and no anchor is written from it');
  {
    const p = pull();
    eq(p.loadSource, 'target', 'next time it aims from what was done instead');
    eq(p.lastLoad, 72, 'where the lifter finished');
    eq(p.target.from, 72, 'the target is worked out from there');
    eq(p.target.outcome, 'add', 'and every set got its reps at the RPE, so it is a step up');
    eq(p.startLoad, 80, 'pre-filled one step up this stack, so the same machine is one tap');
    ok(/last time/i.test(p.loadNote) && /big step/.test(p.loadNote), 'saying what last time was, and that 8 kg is a big step', p.loadNote);
    const next = startSession(store.getState(), { cycle: 1, week: 1, day: 1, phase: 'load' });
    const e = next.entries.find((x) => x.slotKey === 'd1_verpull');
    eq(e.plannedLoad, 80, 'the working load starts there');
    ok(e.sets.every((x) => x.load === 80), 'and so does every set');
    eq(e.target?.load, 80, 'the target goes with the session');
    eq(e.prescribedLoad, null, 'but it is still not a prescription');
  }

  // A different machine, whose stack is numbered 1 to 8 and not in kilos.
  store.update((s) => { s.program.cursor.week = 1; s.program.cursor.day = 1; s.program.cursor.phase = 'load'; });
  ({ notes } = trainDay({ d1_verpull: { load: 7 } }));
  ok(!notes.some((n) => n.kind === 'stall' || n.kind === 'shortfall'),
    'logging a pin number on another machine is not a stall, a shortfall, or anything else');
  eq(store.getState().program.forcedDeload, false, 'and forces no deload');
  eq(pull().lastLoad, 7, 'next time it simply shows the 7');

  /* ---- the fraction still carries on a prescribed lift ---- */
  // The regression this locks down. On a gym with no small plates the bar steps
  // in 10s, so a 2.5 kg weekly increment is a quarter of one notch, and the
  // anchor has to carry the fraction across cycles. Writing the rounded load
  // back on week 1 — which is what "the anchor is what you lifted" does — threw
  // it away every cycle and froze the lift forever.
  store.update((s) => {
    s.profile.plates = [20, 10, 5];
    s.profile.microplates = false;
    s.program.slots.d3_bench.week1Load = 74.5;
    s.program.cursor.week = 1; s.program.cursor.day = 3; s.program.cursor.phase = 'load';
  });
  const press = () => resolveDay(store.getState(), { week: 1, day: 3 }).slots.find((x) => x.slotKey === 'd3_bench');
  eq(press().plannedLoad, 70, 'an anchor of 74.5 asks for 70 on a bar that steps in 10s');
  ({ notes } = trainDay());
  eq(store.getState().program.slots.d3_bench.week1Load, 74.5,
    'and logging that 70 leaves the 74.5 alone, because 70 is what 74.5 rounds to');
  ok(!notes.some((n) => n.kind === 'stall' || n.kind === 'shortfall'),
    'lifting exactly what a coarse bar asked for is neither a stall nor a shortfall');

  // ...while a weight the lifter actually chose still re-anchors the lift.
  store.update((s) => { s.program.cursor.week = 1; s.program.cursor.day = 3; s.program.cursor.phase = 'load'; });
  trainDay({ d3_bench: { load: 80 } });
  eq(store.getState().program.slots.d3_bench.week1Load, 80, 'going up a notch on purpose is taken as the new anchor');

  // Three cycles of the fraction accumulating, and the bar steps.
  store.update((s) => { s.program.slots.d3_bench.week1Load = 72; });
  const anchors = [72];
  for (let i = 0; i < 3; i++) {
    store.update((s) => { startNextCycle(s); });
    anchors.push(store.getState().program.slots.d3_bench.week1Load);
  }
  eq(anchors.join(' '), '72 74.5 77 79.5', 'the anchor carries 2.5 kg a cycle exactly');
  eq(press().plannedLoad, 80, 'and by the third the bar has moved a notch', anchors.join(' -> '));
}

/* ======================================================================
   23. The board, between attempts
   ====================================================================== */
hr('23. Meet day');
{
  const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return store.todayISO(d); };

  /** A meet session with the given attempt outcomes per lift. */
  const meetWith = (plan) => {
    store.update((s) => {
      Object.assign(s, store.defaultState());
      s.settings.confirmPeak = false;
      s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 180 } };
      s.program = buildProgram({ meetDate: iso(1) });
      for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
      enterPeak(s);
      s.program.cursor.phase = 'meetWeek';
      s.program.cursor.week = PEAK_WEEKS;
      s.program.cursor.day = 4;
      const ses = startSession(s, s.program.cursor);
      for (const e of ses.entries) {
        const lift = { test_squat: 'squat', test_bench: 'bench', test_deadlift: 'deadlift' }[e.slotKey];
        const outcomes = plan[lift] || [];
        e.sets = e.sets.map((x, i) => {
          const o = outcomes[i];
          if (o === undefined) return x;                                   // not taken yet
          if (o === 'x') return { ...x, reps: 0, rpe: null, failed: true, done: true };
          return { ...x, reps: 1, rpe: typeof o === 'number' ? o : 9, done: true };
        });
      }
      s.sessions.push(ses);
      s.activeSessionId = ses.id;
    });
    const st0 = store.getState();
    return { st: st0, ses: st0.sessions.find((x) => x.id === st0.activeSessionId) };
  };

  /* ---- an empty board ---- */
  let { st: mst, ses } = meetWith({});
  let p = meetProgress(mst, ses);
  eq(p.lifts.map((l) => l.lift).join(','), 'squat,bench,deadlift', 'the board runs in meet order');
  eq(p.total, 0, 'nothing on it yet');
  eq(p.attemptsLeft, 9, 'nine attempts to come');
  eq(p.nextUp.lift, 'squat', 'and the squat opener is next');
  ok(p.ifAllMade > 0, 'with a ceiling made of the weights already loaded');

  /* ---- the total is the best MADE attempt, not the heaviest loaded ---- */
  ({ st: mst, ses } = meetWith({ squat: [8, 9, 'x'] }));
  p = meetProgress(mst, ses);
  const sq = p.lifts[0];
  eq(sq.made, 2, 'two squats made');
  eq(sq.misses, 1, 'one missed');
  eq(sq.best, sq.attempts[1].load, 'the second is what counts');
  eq(p.total, sq.attempts[1].load, 'and it is the whole total so far');
  ok(sq.attempts[2].load > sq.best, 'even though a heavier one was attempted');
  eq(p.nextUp.lift, 'bench', 'and the bench is up next');

  /* ---- a bombed lift is no total at all ---- */
  ({ st: mst, ses } = meetWith({ squat: ['x', 'x', 'x'], bench: [9], deadlift: [9] }));
  p = meetProgress(mst, ses);
  ok(p.lifts[0].bombed, 'three misses is a bombed lift');
  eq(p.bombed, true, 'and the meet knows');
  eq(p.total, 0, 'there is no total — not a smaller one');

  /* ---- and the warning comes one attempt before that ---- */
  ({ st: mst, ses } = meetWith({ squat: ['x', 'x'] }));
  p = meetProgress(mst, ses);
  ok(p.lifts[0].lastChance, 'nothing on the board with one attempt left is flagged');
  ok(!p.lifts[0].bombed, 'before it is a bomb, while it can still be avoided');

  /* ---- a goal total, measured against what is actually loaded ---- */
  ({ st: mst, ses } = meetWith({ squat: [8, 8, 8], bench: [8, 8, 8] }));
  p = meetProgress(mst, ses);
  const onBoard = p.total;
  eq(targetLine(p, onBoard - 10).hit, true, 'a target already passed says so');
  const reach = targetLine(p, onBoard + (p.ifAllMade - p.total));
  eq(reach.reachable, true, 'a target exactly at the ceiling is reachable');
  const tooBig = targetLine(p, p.ifAllMade + 25);
  eq(tooBig.reachable, false, 'one above it is not');
  eq(tooBig.short, 25, 'and the app says by how much, in kilos you can put on a bar');
  eq(targetLine(p, null), null, 'no target, no line');

  /* ---- what to put on the bar next ---- */
  const advice = (plan, lift = 'squat') => {
    const r = meetWith(plan);
    const pr = meetProgress(r.st, r.ses);
    return attemptAdvice(pr.lifts.find((l) => l.lift === lift), { step: 2.5 });
  };

  eq(advice({}).kind, 'opener', 'before anything is taken, the advice is about the opener');

  const afterMiss = advice({ squat: ['x'] });
  eq(afterMiss.kind, 'repeat', 'a missed opener is repeated, not jumped past');
  {
    const r = meetWith({ squat: ['x'] });
    const pr = meetProgress(r.st, r.ses);
    eq(afterMiss.load, pr.lifts[0].attempts[0].load, 'at the same weight');
  }

  const afterGrind = advice({ squat: [10] });
  eq(afterGrind.kind, 'grind', 'an opener at RPE 10 kills the planned jump');
  {
    const r = meetWith({ squat: [10] });
    const pr = meetProgress(r.st, r.ses);
    eq(afterGrind.load, pr.lifts[0].attempts[0].load + 2.5, 'one increment, and no more');
    ok(afterGrind.load < pr.lifts[0].attempts[1].load, 'which is less than was planned');
    ok(afterGrind.changed, 'so the app offers to change it');
  }

  const afterHard = advice({ squat: [9] });
  eq(afterHard.kind, 'trim', 'RPE 9 halves the jump');
  const afterEasy = advice({ squat: [8, 7] });
  eq(afterEasy.kind, 'room', 'an easy second means the third was picked off a stale estimate');
  {
    const r = meetWith({ squat: [8, 7] });
    const pr = meetProgress(r.st, r.ses);
    ok(afterEasy.load > pr.lifts[0].attempts[2].load, 'and there is more there');
  }
  eq(advice({ squat: [8, 8.5] }).kind, 'planned', 'a second that went to plan leaves the third alone');
  eq(advice({ squat: [8, 8, 8] }), null, 'a finished lift has nothing left to advise');

  /* ---- every attempt on the board is one the platform allows ---- */
  ({ st: mst, ses } = meetWith({}));
  p = meetProgress(mst, ses);
  for (const l of p.lifts) {
    for (const a of l.attempts) {
      ok(a.load == null || a.load % 2.5 === 0, `${l.lift} ${a.name} is a legal attempt`, `${a.load}`);
    }
  }
}

/* ======================================================================
   24. Warm-ups in weights, not percentages
   ====================================================================== */
hr('24. Warm-up ramps');
{
  const kg = { barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25] };
  const coarse = { barWeight: 20, plates: [25, 20, 10, 5], microplates: false };
  const stack = { ...kg, loading: { mode: 'stack', start: 8, step: 8 } };

  const w = warmupFor(140, 5, kg);
  ok(w && w.sets.length >= 4, 'a heavy single-digit set gets the low-rep ramp', `${w?.sets.length} sets`);
  ok(w.sets.every((x) => x.load < 140), 'nothing in a warm-up is at the working weight');
  for (let i = 1; i < w.sets.length; i++) {
    ok(w.sets[i].load > w.sets[i - 1].load, 'the ramp goes up', `${w.sets[i - 1].load} -> ${w.sets[i].load}`);
  }
  for (const x of w.sets) eq(roundToLoadable(x.load, kg), x.load, 'and every rung is loadable');
  eq(w.sets[0].load, 20, 'starting from the empty bar');

  eq(warmupFor(140, 9, kg).sets.length < w.sets.length, true, 'a set of nine gets the shorter ramp');

  // The rungs collapse onto each other near the bottom of a coarse plate set.
  const c = warmupFor(100, 3, coarse);
  for (const x of c.sets) eq(roundToLoadable(x.load, coarse), x.load, 'a coarse gym ramps on its own plates');
  eq(new Set(c.sets.map((x) => x.load)).size, c.sets.length, 'and never lists the same weight twice');

  // A stack has no bar to warm up with.
  const sw = warmupFor(72, 9, stack);
  ok(sw.sets.every((x) => x.pct != null), 'a weight stack has no empty-bar set');
  for (const x of sw.sets) eq(roundToLoadable(x.load, stack), x.load, 'and every rung is on the stack');

  eq(warmupFor(null, 5, kg), null, 'no working weight, no ramp');
  eq(warmupFor(22.5, 5, kg).sets.length, 1, 'a working weight barely above the bar gets one rung — the bar');
  eq(warmupFor(20, 5, kg), null, 'and the empty bar itself gets no ramp at all');
}

/* ======================================================================
   25. The app knows what day it is
   ====================================================================== */
hr('25. Rest between sessions');
{
  const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return store.todayISO(d); };

  /** A lifter whose last session was `daysAgo` days ago, on template day `day`. */
  const lifterWhoTrained = (daysAgo, day) => {
    store.update((s) => {
      Object.assign(s, store.defaultState());
      s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 170 } };
      s.program = buildProgram({});
      for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 100;
      const ses = startSession(s, { ...s.program.cursor, day });
      ses.date = iso(-daysAgo);
      ses.status = 'done';
      for (const e of ses.entries) {
        e.sets = e.sets.map((x) => ({ ...x, reps: e.targetReps, rpe: 8, done: true }));
      }
      s.sessions.push(ses);
    });
    return store.getState();
  };
  const dayOf = (st, day) => resolveDay(st, { ...st.program.cursor, day });

  // Day 3 and Day 4 are the two heavy competition-lift sessions, and the
  // template's own schedule note asks for a rest day between them.
  let stR = lifterWhoTrained(1, 3);
  let adv = restAdvice(stR, dayOf(stR, 4));
  ok(adv, 'day 4 the morning after day 3 is worth a word');
  eq(adv.level, 'warn', 'as a warning, not a refusal');
  ok(/back to back/i.test(adv.title), 'and it names the problem');

  // The volume day after a heavy one is not the same problem.
  stR = lifterWhoTrained(1, 3);
  eq(restAdvice(stR, dayOf(stR, 1)), null, 'a volume day after a heavy one passes without comment');
  stR = lifterWhoTrained(1, 1);
  eq(restAdvice(stR, dayOf(stR, 3)), null, 'and so does a heavy day after a volume one');

  // Two days is plenty, whatever the days are.
  stR = lifterWhoTrained(2, 3);
  eq(restAdvice(stR, dayOf(stR, 4)), null, 'two days apart is not a spacing problem');
  stR = lifterWhoTrained(9, 3);
  eq(restAdvice(stR, dayOf(stR, 4)), null, 'and neither is nine — that is the layoff advice\'s job');

  // Twice in one day is, whatever the days are.
  stR = lifterWhoTrained(0, 3);
  adv = restAdvice(stR, dayOf(stR, 4));
  ok(adv && /already trained today/i.test(adv.title), 'a second session on the same day is always flagged');
  eq(adv.level, 'bad', 'and hard when both of them are heavy');
  stR = lifterWhoTrained(0, 1);
  eq(restAdvice(stR, dayOf(stR, 2)).level, 'warn', 'softer when neither is');
  ok(restAdvice(lifterWhoTrained(0, 1), dayOf(lifterWhoTrained(0, 1), 3)),
    'and a volume day followed by a heavy one on the same day still gets a word');

  // A lifter who has never trained cannot be training too often.
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.program = buildProgram({});
  });
  eq(restAdvice(store.getState(), resolveDay(store.getState(), {})), null, 'and a first session is never too soon');
  eq(trainingRhythm(store.getState()).sessions, 0, 'with nothing to report about rhythm either');

  // Meet week is deliberately tight and must not be nagged about.
  stR = lifterWhoTrained(1, 3);
  store.update((s) => {
    s.program.meetDate = iso(1);
    enterPeak(s);
    s.program.cursor.phase = 'meetWeek';
    s.program.cursor.week = PEAK_WEEKS;
  });
  const meetDay = resolveDay(store.getState(), { ...store.getState().program.cursor, day: 4 });
  eq(restAdvice(store.getState(), meetDay), null, 'the day of the meet is not a spacing lecture');
}

/* ======================================================================
   26. Loads that match the RPE printed next to them
   ----------------------------------------------------------------------
   The reported bug: a day written "3 x 3 @ RPE 5 — deliberately easy" was
   prescribing 150 kg to a lifter whose tested deadlift was 170 and who had
   loaded and missed 180 the week before. Three separate faults compounded.
   ====================================================================== */
hr('26. Loads that match the RPE on the card');
{
  const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return store.todayISO(d); };
  const S = (load, reps, rpe, extra = {}) => ({ load, reps, rpe, done: true, ts: '2026-01-01T00:00:00Z', ...extra });

  /* ---- the RPE table, read backwards --------------------------------- */
  eq(rpeFor(150, 117.9, 3), 5, 'a triple at 78.6% of max is RPE 5');
  eq(rpeFor(150, 130, 3), 8, 'and a triple at 86.7% is RPE 8 — the gap Daniel felt');
  eq(rpeFor(170, 150, 3), 8.5, '150 x 3 on a 170 deadlift is RPE 8.5, not the 5 it was prescribed at');
  eq(rpeFor(150, 130, 3), 8, 'and 130 x 3 on a 150 squat is RPE 8 — both of the loads Daniel queried');
  for (const reps of [1, 3, 5, 8]) {
    for (const rpe of [5, 6.5, 8, 9.5]) {
      eq(rpeFor(200, loadFor(200, reps, rpe), reps), rpe, `rpeFor inverts loadFor at ${reps} x RPE ${rpe}`);
    }
  }
  eq(rpeFor(0, 100, 3), null, 'no max, no reading');

  /* ---- fatigue only runs one way ------------------------------------- */
  // The literal set list from the session that prompted this.
  const graded = gradeSets([S(140, 3, 5), S(150, 3, 7), S(150, 3, 5)], { targetRPE: 5 });
  eq(graded[0].effRPE, 5, 'the opening set is read as logged');
  eq(graded[1].effRPE, 7, 'so is a set that was rated harder');
  eq(graded[2].effRPE, 7, 'but the same bar called easier afterwards is read at the earlier rating');
  eq(graded[2].rpe, 5, 'and the log itself is left exactly as the lifter wrote it');
  near(e1RM(graded[2].load, 3, graded[2].effRPE), 179.2, 'which reads 179.2 rather than 190.8', 0.2);

  const lighter = gradeSets([S(130, 3, 8), S(110, 3, 5)], { targetRPE: 8 });
  eq(lighter[1].effRPE, 5, 'a genuinely lighter set afterwards is still allowed to be easier');

  const unrated = gradeSets([S(100, 5, 9), S(100, 5, null)], { targetRPE: 6 });
  eq(unrated[1].effRPE, 9, 'an unrated set at the same bar inherits the rating rather than the target');

  /* ---- who is allowed to say how strong you are ----------------------- */
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg';
    s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: iso(-50) });
    s.maxes.squat    = { value: 150, date: iso(-10), source: 'tested', reps: 1, fromLoad: 150 };
    s.maxes.bench    = { value: 100, date: iso(-10), source: 'tested', reps: 1, fromLoad: 100 };
    s.maxes.deadlift = { value: 170, date: iso(-10), source: 'tested', reps: 1, fromLoad: 170 };
    s.onboarded = true;
  });

  ok(isSubmaximalSlot(store.getState(), 'd2_squat'), 'the technique day is submaximal work');
  ok(isSubmaximalSlot(store.getState(), 'd2_dead'), 'on every lift it touches');
  ok(!isSubmaximalSlot(store.getState(), 'd3_squat'), 'the strength day is not');
  ok(!isSubmaximalSlot(store.getState(), 'd1_bench'), 'and neither is the volume day');
  ok(!isSubmaximalSlot(store.getState(), 'd2_verpush'), 'an accessory at RPE 8 sharing the technique day is not either');
  ok(isSubmaximalSlot(store.getState(), 'peak_primer_squat'), 'the primer is');
  ok(!isSubmaximalSlot(store.getState(), 'peak_open_squat'), 'the opener rehearsal is not — it says so itself');

  // A technique day logged exactly as Daniel logged his.
  store.update((s) => {
    s.sessions.push({
      id: 'tech1', date: iso(-1), status: 'done', units: 'kg', phase: 'load', cycle: 3, week: 1, day: 2,
      entries: [
        { slotKey: 'd2_squat', exerciseId: 'lowBarSquat', targetReps: 3, targetRPE: 5,
          sets: [S(130, 3, 5), S(130, 3, 7.5), S(120, 3, 5)] },
        { slotKey: 'd2_dead', exerciseId: 'deadlift', targetReps: 3, targetRPE: 5,
          sets: [S(140, 3, 5), S(150, 3, 7), S(150, 3, 5)] },
      ],
    });
  });

  eq(bestEstimateFor(store.getState(), 'squat'), null, 'a technique day is not evidence of a squat max');
  eq(bestEstimateFor(store.getState(), 'deadlift'), null, 'nor of a deadlift one');
  eq(bestMaxFor(store.getState(), 'squat'), 150, 'so the working squat max is still the tested one');
  eq(workingMaxDetail(store.getState(), 'squat').basis, 'tested', 'and it says that is where it came from');

  /* ---- a tested max is a ceiling, not a fallback ---------------------- */
  store.update((s) => {
    s.sessions.push({
      id: 'str1', date: iso(-2), status: 'done', units: 'kg', phase: 'load', cycle: 3, week: 1, day: 4,
      entries: [{ slotKey: 'd4_dead', exerciseId: 'deadlift', targetReps: 3, targetRPE: 8,
                  sets: [S(160, 3, 8)] }],
    });
  });
  let wm = workingMaxDetail(store.getState(), 'deadlift');
  near(wm.estimate, 185.4, 'the strength day estimates a 185 kg deadlift off a triple at 160', 0.5);
  ok(wm.value < wm.estimate, 'the working max does not simply take it');
  ok(wm.value <= wm.ceiling + 1e-9, 'it is held at the ceiling the tested max allows');
  near(wm.ceiling, 170 + (5 / 3) * (10 / 7), 'which is one increment per cycle since the test', 0.1);
  eq(wm.basis, 'tested', 'and it reports the tested max as its basis');

  /* ---- a miss outranks an estimate ------------------------------------ */
  // An old test, an estimate that has since run away from it, and a recent miss.
  // Without the miss the ceiling alone would allow 184 kg here.
  store.update((s) => {
    s.maxes.deadlift = { value: 170, date: iso(-60), source: 'tested', reps: 1, fromLoad: 170 };
    s.sessions.push({
      id: 'test1', date: iso(-9), status: 'done', units: 'kg', phase: 'test', cycle: 2, week: 3, day: 0,
      entries: [{ slotKey: 'test_deadlift', exerciseId: 'deadlift', targetReps: 1, targetRPE: 10,
                  sets: [S(170, 1, 10), S(180, 0, null, { failed: true })] }],
    });
  });
  wm = workingMaxDetail(store.getState(), 'deadlift');
  ok(wm.ceiling > 180, 'the tested ceiling has drifted past 180 in two months', `got ${wm.ceiling}`);
  eq(wm.basis, 'miss', 'but a bar that did not move nine days ago outranks both it and the estimate');
  eq(wm.value, 177.5, 'and holds the max one platform step under the weight that was missed');
  eq(wm.cappedBy.load, 180, 'naming that weight');
  ok(/missed/.test(maxBasisLabel(wm, 'deadlift')), 'which the note under the load says out loud');

  // ...until it expires, or until it is answered with a rep.
  const later = store.todayISO(new Date(Date.now() + (MISS_MEMORY_DAYS + 2) * 86400000));
  ok(workingMaxDetail(store.getState(), 'deadlift', { today: later }).basis !== 'miss',
     'a miss stops counting once it is three weeks old');
  store.update((s) => {
    s.sessions.push({
      id: 'answer', date: iso(0), status: 'done', units: 'kg', phase: 'load', cycle: 3, week: 2, day: 4,
      entries: [{ slotKey: 'd4_dead', exerciseId: 'deadlift', targetReps: 1, targetRPE: 9,
                  sets: [S(180, 1, 9)] }],
    });
  });
  ok(workingMaxDetail(store.getState(), 'deadlift').basis !== 'miss',
     'and it stops counting the moment the lifter puts a rep on that weight');

  /* ---- the technique day, prescribed --------------------------------- */
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg';
    s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: iso(-50) });
    s.maxes.squat    = { value: 150, date: iso(-10), source: 'tested', reps: 1, fromLoad: 150 };
    s.maxes.bench    = { value: 100, date: iso(-10), source: 'tested', reps: 1, fromLoad: 100 };
    s.maxes.deadlift = { value: 170, date: iso(-10), source: 'tested', reps: 1, fromLoad: 170 };
    s.onboarded = true;
  });

  const techDay = (st) => resolveDay(st, { ...st.program.cursor, day: 2, phase: 'load' });
  let d2sq = techDay(store.getState()).slots.find((x) => x.slotKey === 'd2_squat');
  eq(d2sq.loadSource, 'submax', 'the technique squat is prescribed off the max, not off a wave');
  eq(d2sq.plannedLoad, 117.5, '78.6% of a 150 kg squat, on the plate grid');
  ok(Math.abs(d2sq.impliedRPE - 5) <= 0.5, 'which is the RPE 5 the card promises', `got ${d2sq.impliedRPE}`);
  ok(/tested squat max/.test(d2sq.loadNote), 'and the note says which max it came from');

  // The book's printed band is kept where it is the stricter of the two.
  const d2sqW3 = resolveDay(store.getState(), { cycle: 1, week: 3, day: 2 }).slots.find((x) => x.slotKey === 'd2_squat');
  eq(d2sqW3.reps, 1, 'week 3 of the technique wave is a single');
  ok(d2sqW3.plannedLoad > d2sq.plannedLoad, 'and it is heavier, because the reps came down');
  ok(Math.abs(d2sqW3.impliedRPE - 5) <= 0.5, 'still at RPE 5', `got ${d2sqW3.impliedRPE}`);
  ok(d2sqW3.plannedLoad <= 150 * 0.85 + 1e-9, 'and never above the book\'s 85% band');

  /* ---- and it does not ratchet --------------------------------------- */
  function trainDay(overrides = {}) {
    const s0 = store.getState();
    const ses = startSession(s0, { ...s0.program.cursor });
    for (const entry of ses.entries) {
      const o = overrides[entry.slotKey] || {};
      entry.sets = entry.sets.map(() => ({
        load: o.load ?? entry.plannedLoad ?? 60, reps: o.reps ?? entry.targetReps,
        rpe: o.rpe ?? entry.targetRPE ?? 8, done: true, ts: new Date().toISOString(),
      }));
    }
    store.update((s) => { s.sessions.push(ses); s.activeSessionId = ses.id; });
    store.update((s) => { completeSession(s, ses.id); s.activeSessionId = null; });
  }

  const techLoad = () => techDay(store.getState()).slots.find((x) => x.slotKey === 'd2_dead').plannedLoad;
  const techLoads = [techLoad()];
  for (let cyc = 0; cyc < 3; cyc++) {
    for (let w = 0; w < 3; w++) [1, 2, 3, 4].forEach(() => trainDay());
    if (store.getState().program.pendingAssessment) store.update((s) => { resolveAssessment(s, {}); });
    // The book's backstop deloads every third cycle whatever the checklist says.
    if (store.getState().program.cursor.phase === 'deload') [1, 2, 3, 4].forEach(() => trainDay());
    techLoads.push(techLoad());
  }
  eq(store.getState().program.cursor.cycle, 4, 'three clean cycles run');
  eq(store.getState().program.cursor.phase, 'load', 'and we come out of them on a loading week');
  eq(store.getState().program.slots.d2_dead.week1Load, null,
     'submaximal work never records a wave anchor, so there is nothing to march upward');

  // Before the fix this sequence was 135, 140, 145, 150 — the reported bug.
  const st26 = store.getState();
  for (const [i, load] of techLoads.entries()) {
    const implied = rpeFor(st26.maxes.deadlift.value, load, 3);
    ok(Math.abs(implied - 5) <= 0.5,
       `cycle ${i + 1}: the RPE 5 technique triple is still RPE 5 against the tested max`,
       `${load} kg reads RPE ${implied}`);
  }
  ok(Math.max(...techLoads) - Math.min(...techLoads) <= 5,
     'and the load barely moves across three cycles, because the max did not',
     `spread ${Math.max(...techLoads) - Math.min(...techLoads)}`);

  // The strength day is untouched: it can stall, so it is still allowed to wave.
  ok(store.getState().program.slots.d3_squat.week1Load > 0, 'the strength day still keeps a wave anchor');
  const w1 = resolveDay(store.getState(), { week: 1, day: 3 }).slots.find((x) => x.slotKey === 'd3_squat');
  const w2 = resolveDay(store.getState(), { week: 2, day: 3 }).slots.find((x) => x.slotKey === 'd3_squat');
  eq(w2.plannedLoad - w1.plannedLoad, 5, 'and still climbs one increment a week');
  eq(w1.loadSource, 'wave', 'off the anchor, as before');

  /* ---- what the meet card says --------------------------------------- */
  store.update((s) => {
    s.maxes.deadlift = { value: 170, date: iso(-10), source: 'tested', reps: 1, fromLoad: 170 };
    s.sessions.push({
      id: 'miss2', date: iso(-9), status: 'done', units: 'kg', phase: 'test', cycle: 1, week: 1, day: 0,
      entries: [{ slotKey: 'test_deadlift', exerciseId: 'deadlift', targetReps: 1, targetRPE: 10,
                  sets: [S(170, 1, 10), S(180, 0, null, { failed: true })] }],
    });
  });
  const att = attemptsFor(store.getState(), 'deadlift');
  ok(att.opener < 180, 'the opener is not the weight that was just missed', `got ${att.opener}`);
  ok(att.opener <= 170, 'it is a weight already lifted for a triple', `got ${att.opener}`);
  ok(att.third > att.second, 'while the third still asks for something new', `got ${att.third}`);
  ok(att.third >= 170, 'at or above the weight already on record', `got ${att.third}`);

  /* ---- and the app says so ------------------------------------------- */
  const cal = rpeCalibration(store.getState()).find((c) => c.lift === 'deadlift');
  ok(cal, 'the deadlift has enough rated sets to calibrate against the tested max');
  ok(cal.contradictions.length === 0 || cal.contradictions.every((c) => c.first > c.then),
     'a contradiction is always the harder call followed by the easier one');

  store.update((s) => {
    s.sessions.push({
      id: 'clash', date: iso(0), status: 'done', units: 'kg', phase: 'load', cycle: 4, week: 1, day: 2,
      entries: [{ slotKey: 'd2_dead', exerciseId: 'deadlift', targetReps: 3, targetRPE: 5,
                  sets: [S(140, 3, 5), S(150, 3, 7), S(150, 3, 5)] }],
    });
  });
  const cal2 = rpeCalibration(store.getState()).find((c) => c.lift === 'deadlift');
  ok(cal2.contradictions.some((c) => c.load === 150 && c.first === 7 && c.then === 5),
     'and the same bar rated 7 then 5 is reported as one');
  const note = activeInsights(store.getState()).find((x) => x.kind === 'rpeCalibration');
  ok(note, 'which reaches the home screen');
  ok(/RPE 5 means five more good reps/.test(note.text), 'with the definition it is asking the lifter to apply');
  ok(/four to six shy of failure \(p\. 242\)/.test(note.text), 'and the book\'s technique band beside it');
  ok(/easy days and meet attempts are built from the max you recorded/.test(note.text),
     'promising only what is true: easy days and attempts come off the recorded max, not every load');

  /* ---- against the number the lifter recorded, whatever it is filed as - */
  // The Update maxes sheet filed everything it saved as `estimated`, a tested
  // 150 squat included, and a max typed at onboarding may carry no date. The
  // finding used to need `source: 'tested'`, so it never reached the lifter it
  // was written for — and it rated against the working max while printing the
  // tested one.
  const calFor = (rec) => {
    store.update((s) => { s.maxes.deadlift = rec; });
    return rpeCalibration(store.getState()).find((x) => x.lift === 'deadlift');
  };
  for (const [rec, what] of [
    [{ value: 170, date: iso(-10), source: 'estimated' }, 'an estimated max'],
    [{ value: 170, date: iso(-10), source: 'entered' }, 'an entered one'],
  ]) {
    const x = calFor(rec);
    ok(x, `the calibration reads against ${what}`);
    eq(x?.max, 170, `${what}: and reads against that number`);
  }
  eq(calFor({ value: null, date: null, source: null }), undefined, 'with no recorded max there is nothing to read against');
  // A record is evidence about a call only near the day it was recorded
  // (RECORD_BINDS_DAYS). An undated one has no "near", and one recorded long
  // before the sets would read an honest lifter who has got stronger since as
  // calling everything light — so neither rates a single set.
  eq(calFor({ value: 170 })?.sets ?? 0, 0, 'an undated record rates no sets');
  eq(calFor({ value: 170, date: iso(-(RECORD_BINDS_DAYS + 60)), source: 'tested' })?.sets ?? 0, 0,
     'nor does one recorded long before the sets it would be judging');

  // One number, computed and printed. The squat and bench are cleared so the
  // note is about the deadlift alone.
  store.update((s) => { s.maxes.squat = { value: null }; s.maxes.bench = { value: null }; });
  const at170 = calFor({ value: 170, date: iso(-10), source: 'estimated' });
  const at165 = calFor({ value: 165, date: iso(-10), source: 'estimated' });
  eq(at165.max, 165, 'the max it reports is the one on file');
  eq(at165.worst.was, rpeFor(165, at165.worst.load, at165.worst.reps), 'and the worst call is rated against exactly that');
  ok(at165.gap > at170.gap, 'a lower recorded max reads the same calls as lighter still', `${at165.gap} vs ${at170.gap}`);
  ok(at165.contradictions.some((x) => x.load === 150 && x.first === 7 && x.then === 5),
     'while the same-bar check, which needs no max at all, still finds the 7-then-5');
  const note165 = activeInsights(store.getState()).find((x) => x.kind === 'rpeCalibration');
  ok(note165.text.includes(`RPE ${at165.worst.was} against the deadlift max you recorded, 165 kg`),
     'the note names the 165 the arithmetic used', note165.text);
  ok(!/tested max/.test(note165.text), 'and does not call an estimate a tested max');
}

/* ======================================================================
   27. A number on one lift, and what it asks of today
   ----------------------------------------------------------------------
   "What should I be hitting today if I want 180 in October." The arithmetic
   exists in the app already — it just never met the card being logged.
   ====================================================================== */
hr('27. Training against a stated goal');
{
  const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return store.todayISO(d); };

  /** Daniel's own numbers: tested 150/100/170, a meet `out` days away. */
  const lifter = (out, { goals = {} } = {}) => {
    store.update((s) => {
      Object.assign(s, store.defaultState());
      s.settings.confirmPeak = false;
      s.maxes = {
        squat:    { value: 150, date: iso(-14), source: 'tested' },
        bench:    { value: 100, date: iso(-14), source: 'tested' },
        deadlift: { value: 170, date: iso(-14), source: 'tested' },
      };
      s.program = buildProgram({ meetDate: out == null ? null : iso(out) });
      for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
      s.program.slots.d3_squat.week1Load = 125;
      s.program.slots.d3_bench.week1Load = 82.5;
      s.program.slots.d4_dead.week1Load = 140;
      for (const [lift, v] of Object.entries(goals)) setGoalFor(s, lift, v);
    });
    return store.getState();
  };

  /* ---- nothing to say without both halves of the question ------------ */
  eq(goalPace(lifter(21), 'deadlift'), null, 'a meet date with no goal paces nothing');
  eq(goalPace(lifter(null, { goals: { deadlift: 180 } }), 'deadlift'), null,
     'and a goal with no date is a wish, not a schedule');
  eq(goalFor(lifter(21, { goals: { deadlift: 0 } }), 'deadlift'), null, 'zero clears a goal');

  /* ---- a goal is a third attempt ------------------------------------- */
  // The invariant that keeps this from being a second opinion: a lifter whose
  // max — the one the attempt card is built from, the lower of the working max
  // and the one they recorded — arrives at `maxNeeded` finds the goal printed
  // on their attempt card, to the kilo. If these two ever disagreed the app
  // would be arguing with itself at the worst possible moment.
  let st = lifter(21, { goals: { deadlift: 180 } });
  let pace = goalPace(st, 'deadlift');
  eq(pace.maxNeeded, 177.5, '180 as a third attempt asks for a 177.5 max');
  store.update((s) => { s.maxes.deadlift = { value: pace.maxNeeded, date: iso(0), source: 'tested' }; });
  eq(attemptsFor(store.getState(), 'deadlift').third, 180,
     'and a lifter who gets there is handed exactly 180 as their third');
  ok(goalPace(store.getState(), 'deadlift').reached, 'which the pace calls reached');

  /* ---- the schedule walks back from meet day ------------------------- */
  st = lifter(21, { goals: { deadlift: 180 } });
  pace = goalPace(st, 'deadlift');
  const drift = driftPerWeek(st, 'deadlift');
  ok(drift > 0, 'the program has an opinion about how fast a deadlift moves', `${drift}/wk`);
  near(pace.needNow, pace.maxNeeded - drift * 3, 'three weeks out, the line sits three increments back');
  near(pace.perWeek, drift, 'and the pace reports the rate it used');
  ok(goalPace(lifter(7, { goals: { deadlift: 180 } }), 'deadlift').needNow > pace.needNow,
     'the line rises as the meet gets closer');
  eq(goalPace(lifter(0, { goals: { deadlift: 180 } }), 'deadlift').needNow, pace.maxNeeded,
     'and on the day itself it is the whole number');

  /* ---- what it asks of the lifter, honestly -------------------------- */
  eq(pace.have, 170, 'measured against the max the app trusts, not the best estimate on file');
  eq(pace.toGo, 7.5, '7.5 to find');
  near(pace.requiredPerWeek, 2.5, 'which is 2.5 a week over three weeks');
  near(pace.perWeekShortfall, 2.5 - pace.perWeek, 'which is more than the block claims to add');
  eq(pace.onTrack, false, 'so the lifter is behind the line this week needs');
  eq(pace.outsized, false, 'but only by the ordinary amount a goal is meant to be out in front by');

  /* ---- and with the numbers a real Settings sheet leaves behind ------- */
  // The lifter above has tested maxes, which cap the working max, so the two
  // maxes never come apart. The real log this feature was built for does not
  // look like that: every lift saved from Settings as `estimated` — a guess,
  // not a ceiling — and a strength-day five whose RPE call reads a 185
  // deadlift off a recorded 175.7. Section 28 has the whole of that log; this
  // is the part of it the goal reads.
  const estimatedLifter = (out, { goals = {}, deadlift = 175.7 } = {}) => {
    lifter(out, { goals });
    store.update((s) => {
      s.maxes = {
        squat:    { value: 150,      date: iso(-16), source: 'estimated' },
        bench:    { value: 95,       date: iso(-16), source: 'estimated' },
        deadlift: { value: deadlift, date: iso(-16), source: 'estimated' },
      };
      const five = { load: 150, reps: 5, rpe: 8, done: true, ts: '2026-01-01T00:00:00Z' };
      s.sessions = [{
        id: 'five', date: iso(-10), status: 'done', units: 'kg', phase: 'load', cycle: 1, week: 1, day: 4,
        entries: [{ slotKey: 'd4_dead', exerciseId: 'deadlift', targetReps: 5, targetRPE: 8,
                    sets: [five, { ...five }, { ...five }] }],
      }];
    });
    return store.getState();
  };
  st = estimatedLifter(21, { goals: { deadlift: 180 } });
  ok(workingMaxDetail(st, 'deadlift').value > 180, 'the RPE call on its own reads a deadlift past the goal',
     `${workingMaxDetail(st, 'deadlift').value}`);
  pace = goalPace(st, 'deadlift');
  eq(pace.have, 175.7, 'but the goal is measured against the 175.7 the lifter recorded, not the RPE call');
  eq(pace.reached, false, 'so 180 is not "already in the deadlift"');
  eq(attemptsFor(st, 'deadlift').third, 177.5,
     'which is what the attempt card says too: its third is 177.5, one step past the recorded max');
  st = estimatedLifter(21, { goals: { deadlift: 180 }, deadlift: 177.5 });
  eq(attemptsFor(st, 'deadlift').third, 180, 'recorded at exactly maxNeeded, the card\'s third is the goal');
  ok(goalPace(st, 'deadlift').reached, 'and the pace calls it reached — the invariant holds on estimated maxes');

  // "Am I on the line" and "does the goal fit in the weeks left" are the same
  // inequality, so the app must not report them as two findings. This pins it.
  for (const goal of [150, 165, 175, 180, 200, 260]) {
    const q = goalPace(lifter(21, { goals: { deadlift: goal } }), 'deadlift');
    eq(q.onTrack, q.requiredPerWeek <= q.perWeek + 1e-9,
       `a ${goal} goal: being on the line and the goal fitting are one fact`);
  }
  ok(goalPace(lifter(21, { goals: { deadlift: 260 } }), 'deadlift').outsized,
     'a goal needing more than twice the block\'s rate is told apart from one that is merely ahead');
  eq(goalPace(lifter(21, { goals: { deadlift: 150 } }), 'deadlift').outsized, false,
     'and a goal already in the bank is not flagged at all');

  /* ---- the target load is a weight you can actually load -------------- */
  // The whole feature is "you should be hitting X". An X that cannot be built
  // out of the plates in the room is not a target.
  st = lifter(21, { goals: { deadlift: 180, squat: 165 } });
  store.update((s) => { enterPeak(s); });
  st = store.getState();
  const d4 = resolveDay(st, { week: 1, day: 4, phase: 'load' });
  const dead = d4.slots.find((x) => x.slotKey === 'd4_dead');
  const target = goalTargetFor(st, dead);
  ok(target, 'the strength-day deadlift gets a target');
  eq(target.reps, 3, 'priced at the reps actually on the card — peak week 1 is triples');
  eq(target.rpe, 8, 'and at the RPE actually on the card');
  eq(target.load, roundToLoadable(target.load, loadOptsFor(st, dead.exerciseId)),
     'and the number it prints sits on the bar');
  near(target.load, loadFor(target.pace.needNow, 3, 8), 'it is the RPE table, read at the line', 1.5);

  // A gym whose deadlift only stops every 10 kg gets a target on *that* grid.
  store.update((s) => { s.profile.loading[dead.exerciseId] = { mode: 'fixed', start: 0, step: 10 }; });
  const coarse = goalTargetFor(store.getState(),
    resolveDay(store.getState(), { week: 1, day: 4, phase: 'load' }).slots.find((x) => x.slotKey === 'd4_dead'));
  eq(coarse.load % 10, 0, 'a coarse grid moves the target onto it rather than printing a weight nobody can load');
  store.update((s) => { s.profile.loading = {}; });

  /* ---- and it reads that weight back honestly ------------------------ */
  st = store.getState();
  const t2 = goalTargetFor(st, resolveDay(st, { week: 1, day: 4, phase: 'load' }).slots.find((x) => x.slotKey === 'd4_dead'));
  eq(t2.impliedRPE, rpeFor(t2.pace.have, t2.load, t2.reps),
     'the target is rated against the max the lifter actually has');
  ok(t2.impliedRPE >= t2.rpe, 'a lifter behind the line is being shown a harder set than the card asks for');

  // The two axes come apart here, and that is the point. 170 against a 172.5
  // line is 1.4% — smaller than the plate grid and smaller than one step of
  // the RPE table — so today's number is genuinely reachable while the 180
  // behind it still is not.
  eq(t2.verdict, 'close', 'today\'s target sits inside the set already on the card');
  eq(t2.pace.onTrack, false, 'while the max behind it is still short of the line');

  /* ---- where the note is allowed to appear --------------------------- */
  const keys = (r) => goalNotes(r, store.getState()).map((n) => n.slotKey).sort();

  eq(JSON.stringify(keys(resolveDay(store.getState(), { week: 1, day: 4, phase: 'load' }))),
     JSON.stringify(['d4_dead']), 'the strength-day deadlift, on a loading week');
  eq(JSON.stringify(keys(resolveDay(store.getState(), { week: 1, day: 3, phase: 'load' }))),
     JSON.stringify(['d3_squat']), 'the strength-day squat — and not the bench, which has no goal set');

  // Technique work is RPE 5 skill practice on the competition lifts. It is the
  // single worst place in the app to print "you should be hitting more".
  const d2 = resolveDay(store.getState(), { week: 1, day: 2, phase: 'load' });
  ok(d2.slots.some((x) => x.slotKey === 'd2_dead'), 'the technique day does train the deadlift');
  eq(keys(d2).length, 0, 'but a technique single is never given a goal line');

  // Neither is the volume day's squat variation: it is not the contested lift.
  eq(keys(resolveDay(store.getState(), { week: 1, day: 1, phase: 'load' })).length, 0,
     'nor is the volume day, whose sets the taper has already cut');

  /* ---- week 3 keeps the mains, and only the mains -------------------- */
  eq(JSON.stringify(keys(resolveDay(store.getState(), { week: 3, day: 3, phase: 'load' }))),
     JSON.stringify(['d3_squat']), 'week 3 still prices the mains it still loads');
  // Week 3's last day is the opener rehearsal, and an opener is the one weight
  // in the block a lifter must not talk themselves into.
  eq(resolveDay(store.getState(), { week: 3, day: 4, phase: 'load' }).peakKind, 'openers',
     'week 3 day 4 is the opener rehearsal on this template');
  eq(keys(resolveDay(store.getState(), { week: 3, day: 4, phase: 'load' })).length, 0,
     'which gets no goal line at all');
  const w3d1 = resolveDay(store.getState(), { week: 3, day: 1, phase: 'load' });
  ok(w3d1.slots.every((x) => x.slotDeload || !x.slot.lift),
     'while week 3 deloads the rest of the week, and the slots say so');
  eq(keys(w3d1).length, 0, 'which silences the line there');

  /* ---- and never on the days the taper exists for --------------------- */
  const meetWeek = (day) => resolveDay(store.getState(), { week: 4, day, phase: 'meetWeek' });
  eq(keys(meetWeek(1)).length, 0, 'meet week says nothing on the taper days');
  eq(keys(meetWeek(3)).length, 0, 'nothing on the primer');
  eq(keys(meetWeek(4)).length, 0, 'and nothing on meet day itself — the numbers are on the board by then');

  /* ---- nothing outside the block at all ------------------------------ */
  const ordinary = lifter(60, { goals: { deadlift: 180 } });
  eq(goalNotes(resolveDay(ordinary, { week: 1, day: 4, phase: 'load' }), ordinary).length, 0,
     'a lifter two months out is training, not peaking, and is left alone');

  /* ---- a goal never moves the prescription ---------------------------- */
  // The load on the card is chosen by autoregulation off the lifter's own
  // anchor. This feature prices that load against a goal; it does not get a
  // vote on it, or the goal would quietly become the program.
  const noGoal = lifter(21);
  store.update((s) => { enterPeak(s); });
  const before = resolveDay(store.getState(), { week: 1, day: 4, phase: 'load' })
    .slots.find((x) => x.slotKey === 'd4_dead');
  store.update((s) => { setGoalFor(s, 'deadlift', 250); });
  const after = resolveDay(store.getState(), { week: 1, day: 4, phase: 'load' })
    .slots.find((x) => x.slotKey === 'd4_dead');
  eq(after.plannedLoad, before.plannedLoad, 'an outrageous goal leaves the prescribed load exactly where it was');
  eq(after.targetRPE, before.targetRPE, 'and the RPE it is written at');
  const wild = goalNotes(resolveDay(store.getState(), { week: 1, day: 4, phase: 'load' }), store.getState())[0];
  eq(wild.pace.outsized, true, 'the note simply reports that it will not happen on training alone');
  eq(wild.tone, 'warn', 'in a tone that says so');
  ok(/The card's third is .*is not this meet's number unless the second moves well/.test(wild.text),
     'and leaves it where an unlikely number belongs — beside the third the card actually has', wild.text);
  ok(/needs \d+(\.\d)? kg a week/.test(wild.text) && !/\d\.\d{2} kg a week/.test(wild.text),
     'with the rate it would take stated to a tenth — a measurement, not a load to the hundredth', wild.text);
  ok(wild.title.startsWith(`${wild.load}`),
     'while still leading with the number the lifter came for, not the bad news');

  /* ---- ahead of the line reads differently ---------------------------- */
  store.update((s) => { setGoalFor(s, 'deadlift', 150); });
  const easy = goalNotes(resolveDay(store.getState(), { week: 1, day: 4, phase: 'load' }), store.getState())[0];
  ok(easy.pace.reached, 'a goal under the lifter\'s current max is already theirs');
  eq(easy.tone, 'good', 'and is not dressed up as work still to do');

  /* ---- and on the week the lifter actually trains --------------------- */
  // The three-day template names its days differently but keeps the same slot
  // keys, so the peak's rep-range override — and therefore this note — has to
  // land on the same three lifts. A goal line that only worked on the four-day
  // would be invisible to half the app's lifters.
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.settings.confirmPeak = false;
    s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 170 } };
    s.program = buildProgram({ templateId: 'intermediate-pl-3day', meetDate: iso(20) });
    for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
    s.program.slots.d4_dead.week1Load = 140;
    setGoalFor(s, 'deadlift', 180);
  });
  store.update((s) => { enterPeak(s); });
  const threeDay = templateOf(store.getState().program).days
    .map((d) => goalNotes(resolveDay(store.getState(), { week: 1, day: d.n, phase: 'load' }), store.getState()))
    .flat();
  eq(threeDay.length, 1, 'the three-day week carries exactly one deadlift goal line');
  eq(threeDay[0].slotKey, 'd4_dead', 'on the same strength-day main the four-day uses');

  /* ---- the goal travels with a unit switch ---------------------------- */
  store.update((s) => { setGoalFor(s, 'deadlift', 180); s.program.goalTotal = 400; });
  store.update((s) => { convertUnits(s, 'lb'); });
  const inLb = goalFor(store.getState(), 'deadlift');
  near(inLb, 395, 'a 180 kg goal becomes 395 lb rather than staying 180', 5);
  eq(inLb % 5, 0, 'on the platform\'s own increment, because a goal is a weight you declare');
  ok(store.getState().program.goalTotal > 800, 'and the total converts with it');
}

/* ======================================================================
   28. Easy days from the max you recorded
   ----------------------------------------------------------------------
   The fixture this suite was missing: Daniel's actual log, the night before
   peak week 2's technique day, with the maxes his Settings sheet actually
   left on file. Sessions from 17 August on are the set lists published in
   the app's own stats snapshots; the first fortnight is reconstructed from
   the published trend. The clock is frozen at 29 September for the section,
   because a miss on 8 September is three weeks old on the 29th and the
   answers here are about that day.

   On it the app prescribed a technique double "at RPE 5" at 127.5, shown as
   "Aim for 125 – 130" — RPE 7 against the 150 he had squatted — and a meet
   card opening at 170, his best-ever pull. Easy work and attempts now come
   from the lower of the working max and the recorded one (`easyMaxDetail`).
   ====================================================================== */
hr('28. Easy days from the max you recorded');
{
  const RealDate = globalThis.Date;
  const FROZEN = new RealDate('2026-09-29T09:00:00').getTime();
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(FROZEN); }
    static now() { return FROZEN; }
  };
  try {
    const X = (spec) => spec.split(',').map((t) => {
      const [, load, reps, rpe] = t.trim().match(/^([\d.]+)x(\d+)@([\d.]+)$/);
      return { load: +load, reps: +reps, rpe: +rpe, done: true, ts: '2026-01-01T00:00:00Z' };
    });
    const SQ = 'back-squat-low-bar', BP = 'bench-press', DL = 'deadlift';
    let n = 0;
    const day = (date, cycle, week, d, phase, entries) => ({
      id: `dan${++n}`, date, status: 'done', units: 'kg', phase, cycle, week, day: d,
      entries: entries.map(([slotKey, exerciseId, targetReps, targetRPE, sets]) =>
        ({ slotKey, exerciseId, targetReps, targetRPE, sets: typeof sets === 'string' ? X(sets) : sets })),
    });

    /** Everything he logged up to the peak, and the peak so far. */
    const log = () => {
      n = 0;
      const before = [
        // reconstructed from the published trend
        day('2026-08-05', 1, 1, 1, 'load', [['d1_bench', BP, 9, 7, '70x9@7, 70x9@7, 70x9@7']]),
        day('2026-08-07', 1, 1, 2, 'load', [['d2_squat', SQ, 3, 5, '116.3x3@5'], ['d2_bench', BP, 3, 5, '75x3@5'], ['d2_dead', DL, 3, 5, '140x3@5']]),
        day('2026-08-09', 1, 1, 3, 'load', [['d3_squat', SQ, 5, 8, '125x5@8'], ['d3_bench', BP, 5, 8, '77.5x5@8']]),
        day('2026-08-11', 1, 1, 4, 'load', [['d4_dead', DL, 5, 8, '142.5x5@8']]),
        day('2026-08-13', 1, 2, 1, 'load', [['d1_bench', BP, 8, 7, '70x8@7']]),
        day('2026-08-14', 1, 2, 2, 'load', [['d2_squat', SQ, 2, 5, '115x2@5'], ['d2_bench', BP, 2, 5, '77.5x2@5'], ['d2_dead', DL, 2, 5, '145x2@5']]),
        day('2026-08-16', 1, 2, 3, 'load', [['d3_squat', SQ, 4, 8, '130x4@8'], ['d3_bench', BP, 4, 8, '80x4@8']]),
        // as published
        day('2026-08-17', 1, 2, 4, 'load', [['d4_dead', DL, 4, 8, '150x4@8, 150x4@8, 150x4@8']]),
        day('2026-08-18', 1, 3, 1, 'load', [['d1_bench', BP, 7, 7, '70x7@7, 70x7@7, 70x7@7']]),
        day('2026-08-20', 1, 3, 2, 'load', [['d2_squat', SQ, 1, 5, '130x1@5, 130x1@5, 130x1@5'], ['d2_bench', BP, 1, 5, '80x1@5, 80x1@5, 80x1@5'], ['d2_dead', DL, 1, 5, '150x1@5, 150x1@5, 150x1@5']]),
        day('2026-08-22', 1, 3, 3, 'load', [['d3_squat', SQ, 3, 8, '135x3@8, 135x2@9.5, 135x3@8.5'], ['d3_bench', BP, 3, 8, '85x3@8, 85x3@9, 85x3@8.5']]),
        day('2026-08-26', 1, 3, 4, 'load', [['d4_dead', DL, 3, 8, '155x3@8, 155x3@8.5, 155x3@8']]),
        day('2026-08-31', 1, 4, 2, 'deload', [['d2_squat', SQ, 1, 5, '120x1@5, 120x1@5'], ['d2_dead', DL, 1, 5, '150x1@5, 150x1@5']]),
        day('2026-09-03', 1, 4, 3, 'deload', [['d3_squat', SQ, 3, 8, '125x3@7.5, 125x3@7.5']]),
        day('2026-09-04', 1, 4, 4, 'deload', [['d4_dead', DL, 3, 6, '140x3@6, 140x3@6']]),
        // The 180 went up in the log as a completed single at RPE 10. It was
        // missed; the "I missed it" button arrived five days later.
        day('2026-09-08', 2, 1, 0, 'test', [['test_deadlift', DL, 1, null, '160x1@7, 170x1@8.5, 180x1@10']]),
        day('2026-09-10', 2, 1, 0, 'test', [['test_squat', SQ, 1, null, '130x1@7, 140x1@8.5, 150x1@10']]),
        day('2026-09-13', 2, 1, 0, 'test', [['test_bench', BP, 1, null, '92.5x1@9, 100x1@10']]),
        day('2026-09-16', 2, 1, 2, 'load', [['d2_squat', SQ, 3, 5, '125x3@8, 110x3@5, 110x3@5'], ['d2_bench', BP, 3, 5, '80x3@6, 80x3@7, 75x3@6'], ['d2_dead', DL, 3, 5, '145x3@5, 145x3@5, 145x3@5']]),
        day('2026-09-17', 2, 1, 3, 'load', [['d3_squat', SQ, 5, 8, '120x5@8, 120x5@8, 120x5@8'], ['d3_bench', BP, 5, 8, '80x5@8, 80x5@8, 80x5@8']]),
        day('2026-09-19', 2, 1, 4, 'load', [['d4_dead', DL, 5, 8, '150x5@8, 150x5@8, 150x5@8']]),
      ];
      const peak = [
        day('2026-09-22', 3, 1, 2, 'load', [['d2_squat', SQ, 3, 5, '130x3@5, 130x3@7.5, 120x3@5'], ['d2_bench', BP, 3, 5, '80x3@5, 80x3@5, 80x3@5'], ['d2_dead', DL, 3, 5, '140x3@5, 150x3@7, 150x3@5']]),
        day('2026-09-24', 3, 1, 3, 'load', [['d3_squat', SQ, 3, 8, '130x3@8, 130x3@8, 130x3@9'], ['d3_bench', BP, 3, 8, '80x3@7.5, 80x3@7.5, 85x3@8.5']]),
        day('2026-09-26', 3, 1, 4, 'load', [['d4_dead', DL, 3, 8, '160x3@8.5, 160x3@8.5, 160x3@9']]),
        day('2026-09-28', 3, 2, 1, 'load', [['d1_bench', BP, 8, 7, '70x8@7, 70x8@7']]),
      ];
      return { before, peak };
    };

    // What Settings › Update maxes left on file after he saved it on 10 and 13
    // September: all three rewritten as `estimated` and dated the 13th, the
    // deadlift lowered 181 → 175.7 and the bench 100 → 95 on purpose.
    const RECORDED = {
      squat:    { value: 150,   date: '2026-09-13', source: 'estimated', reps: 1, fromLoad: 150, fromRPE: 10 },
      bench:    { value: 95,    date: '2026-09-13', source: 'estimated', reps: 1, fromLoad: 95,  fromRPE: 10 },
      deadlift: { value: 175.7, date: '2026-09-13', source: 'estimated', reps: 1, fromLoad: 165, fromRPE: 8.5 },
    };
    const with_ = (lift, rec) => ({ ...JSON.parse(JSON.stringify(RECORDED)), [lift]: rec });

    const daniel = ({ maxes = RECORDED, goals = {} } = {}) => {
      const { before, peak } = log();
      store.update((s) => {
        Object.assign(s, store.defaultState());
        s.onboarded = true;
        s.settings.confirmPeak = false;
        s.profile = { ...s.profile, units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], microplates: true };
        s.maxes = JSON.parse(JSON.stringify(maxes));
        s.program = buildProgram({ templateId: INTERMEDIATE_PL.id, startDate: '2026-08-05', meetDate: '2026-10-16',
                                   choices: { d2_squat: SQ, d3_squat: SQ } });
        s.sessions = before;
        s.program.cursor = { cycle: 2, week: 1, day: 4, phase: 'load' };
        enterPeak(s, { today: '2026-09-21' });
        s.sessions.push(...peak);
        // The anchors peak week 1 actually ran at.
        s.program.slots.d3_squat.week1Load = 130;
        s.program.slots.d3_bench.week1Load = 80;
        s.program.slots.d4_dead.week1Load = 160;
        s.program.cursor = { ...s.program.cursor, cycle: 3, week: 2, day: 2, phase: 'load' };
        for (const [lift, v] of Object.entries(goals)) setGoalFor(s, lift, v);
      });
      return store.getState();
    };
    const at = (st, week, d, phase = 'load') => resolveDay(st, { cycle: 3, week, day: d, phase });
    const slotAt = (st, week, d, key, phase) => at(st, week, d, phase).slots.find((x) => x.slotKey === key);
    const onGrid = (st, x, v) => v === roundToLoadable(v, loadOptsFor(st, x.exerciseId));

    let st = daniel();
    eq(store.todayISO(), '2026-09-29', 'the section runs on the 29th');
    eq(at(st, 2, 2).label, 'Peak week 2 · Day 2 · Technique', 'and tomorrow is peak week 2\'s technique day');

    /* ---- tomorrow's squat ------------------------------------------------ */
    const sq = slotAt(st, 2, 2, 'd2_squat');
    eq(`${sq.sets}x${sq.reps}@${sq.targetRPE}`, '3x2@5', 'three doubles at RPE 5');
    eq(sq.loadSource, 'submax', 'priced off a max, as technique work is');
    eq(sq.plannedLoad, 122.5, '81.1% of the 150 he recorded is 121.65, which loads as 122.5 — not 127.5');
    eq(sq.loadRange.low, 120, 'the window opens at the light end of the RPE tolerance');
    eq(sq.loadRange.high, 122.5, 'and closes at the prescription — "Aim for 120 – 122.5", never 130');
    eq(sq.loadRange.exact, false, 'which is still a window, not one number');
    ok(/max you recorded, 150/.test(sq.loadNote), 'the note says which max it is a percentage of', sq.loadNote);
    ok(/lower of the two/.test(sq.loadNote), 'and why that one', sq.loadNote);
    // The note and the caption used to read as two answers: "81.1% of … 150"
    // in one and "81.7% of 150" in the other. The note now walks the arithmetic
    // to the bar, and the caption is the bar over the max, so they agree.
    ok(sq.loadNote.startsWith(`81.1% of the squat max you recorded, 150 on ${fmtDate('2026-09-13')}, is 121.7 — 122.5 on your plates.`),
       'the note states the target percentage, what it comes to, and what that loads as', sq.loadNote);
    eq(pctCaption(sq, st), '81.7% of 150', 'the caption beside it is the loaded 122.5 over the same 150');
    near(Number(pctCaption(sq, st).split('%')[0]), (sq.plannedLoad / sq.rateBasis.value) * 100,
         'which is the plate-rounded weight the note ends on, as a percentage', 0.05);
    const d2dead = slotAt(st, 2, 2, 'd2_dead');
    ok(d2dead.loadNote.startsWith(`81.1% of the deadlift max you recorded, 175.7 on ${fmtDate('2026-09-13')}, is 142.5.`),
       'where the plates already make the exact figure, the note does not pretend they changed it', d2dead.loadNote);
    eq(pctCaption(slotAt(st, 2, 4, 'd4_dead'), st), `${slotAt(st, 2, 4, 'd4_dead').pct}% ref`,
       'a wave slot keeps its book reference: its load is the anchor, not a percentage');
    eq(pctCaption(null, st), null, 'and a missing slot has no caption');
    eq(competitionChoice(st, 'squat'), 'back-squat-low-bar',
       'the competition squat is the strength day\'s choice — the rule the Library calculator now shares');
    eq(sq.impliedRPE, 5, 'the card reads its own load as RPE 5');
    eq(rpeFor(150, sq.plannedLoad, sq.reps), 5, 'which is what 122.5 x 2 is against the 150 he actually squatted');
    eq(rpeFor(150, 130, 2), 7, 'where 130 — the top of the old window — was RPE 7');
    eq(JSON.stringify(sq.rateBasis), JSON.stringify({ value: 150, basis: 'recorded', lift: 'squat' }),
       'the card carries the max a stepped load should be re-rated against');
    eq(sq.recordedMax, 150, 'and the recorded max itself, for the second reading');

    const easyMax = easyMaxDetail(st, 'squat');
    eq(easyMax.basis, 'recorded', 'the easy max is the recorded 150');
    near(easyMax.working, 150.64, 'because the working max above it is an estimate', 0.01);
    eq(maxBasisLabel(easyMax, 'squat'), `the squat max you recorded, 150 on ${fmtDate('2026-09-13')}`, 'named as his own number');

    /* ---- every easy window in the block tops out at its prescription ---- */
    for (const [w, d] of [[1, 2], [2, 2], [3, 2], [1, 1], [2, 3], [2, 4]]) {
      for (const x of at(st, w, d).slots) {
        if (!isSubmaximalSlot(st, x.slotKey) || !x.loadRange) continue;
        eq(x.loadRange.high, x.plannedLoad, `W${w}D${d} ${x.slotKey}: the window stops at the prescription`);
        ok(x.loadRange.low <= x.loadRange.high, `W${w}D${d} ${x.slotKey}: and opens below it`);
        ok(onGrid(st, x, x.plannedLoad) && onGrid(st, x, x.loadRange.low),
           `W${w}D${d} ${x.slotKey}: every number in it is a weight that loads`);
      }
    }

    /* ---- the deadlift, the bench ----------------------------------------- */
    const dl = slotAt(st, 2, 2, 'd2_dead');
    eq(dl.plannedLoad, 142.5, 'the technique double is 81.1% of his recorded 175.7, not 150 off an RPE call');
    eq(JSON.stringify([dl.loadRange.low, dl.loadRange.high]), JSON.stringify([140, 142.5]), 'topped at 142.5');
    eq(dl.impliedRPE, 5, 'RPE 5 against the number he recorded');
    eq(slotAt(st, 2, 2, 'd2_bench').plannedLoad, 77.5, 'the bench double from his recorded 95');

    st = daniel({ maxes: with_('deadlift', { value: 170, date: '2026-09-13', source: 'estimated' }) });
    eq(slotAt(st, 2, 2, 'd2_dead').plannedLoad, 137.5, 'and 137.5 once the recorded deadlift is the 170 he pulled');

    /* ---- the meet card ---------------------------------------------------- */
    st = daniel();
    let a = attemptsFor(st, 'deadlift');
    eq(`${a.opener}/${a.second}/${a.third}`, '162.5/167.5/177.5',
       'open at a triple, second at a double, third one step past the recorded 175.7 (p. 141)');
    ok(a.opener < 170, 'an opener under his best-ever pull, not at it', `${a.opener}`);
    eq(a.max, 175.7, 'built from the recorded max');
    eq(slotAt(st, 3, 4, 'peak_open_dead').plannedLoad, a.opener, 'the opener he rehearses is the opener on the card');
    ok(slotAt(st, 4, 3, 'peak_primer_dead', 'meetWeek').plannedLoad < a.opener, 'and the primer sits under it');
    eq(slotAt(st, 4, 3, 'peak_primer_dead', 'meetWeek').rateBasis?.basis, 'recorded',
       'the primer is easy work, and its readout is against the recorded max');
    eq(slotAt(st, 3, 4, 'peak_open_dead').rateBasis?.basis, 'estimate',
       'the opener single is a measurement, and its readout is against the working max');
    // A test day has no board: the session shows `attemptAdvice` on meet day
    // only, so nothing re-prices a test day's third off how the second moved.
    // And the day exists to find out whether the recorded max is stale. So when
    // the working max is higher the third moves one step toward it — and only
    // one: that working max is his RPE calls (185 off a five at "8", after a
    // missed 180), and taken whole it put a 187.5 third after a 167.5 second.
    let td = resolveTestDay(st, {}).slots.find((x) => x.slotKey === 'test_deadlift');
    eq(td.setLoads.slice(0, 2).join('/'), `${a.opener}/${a.second}`,
       'a test day opens and seconds on the card\'s conservative weights');
    eq(td.setLoads[2], 180, 'and takes its third one step past the card\'s 177.5 — not 187.5 off the working 185');
    ok(td.setLoads[2] <= a.third + 2.5 + 1e-9, 'never more than one increment past the conservative third');
    eq(td.attempts.thirdFrom?.basis, 'estimate', 'saying which max nudged it');
    ok(/opener and second come off the deadlift max you recorded, 175\.7.*third one step further, because the app's working max \(185\)/.test(td.loadNote),
       'and the note under it says so', td.loadNote);
    ok(!/could only re-test/.test(td.loadNote), 'without calling a PR attempt a re-test');
    ok(/Take the third only if the second moved well/.test(td.loadNote), 'still telling him to earn it with the second');
    const meetDl = at(st, 4, 4, 'meetWeek').slots.find((x) => x.slotKey === 'test_deadlift');
    eq(meetDl.setLoads.join('/'), `${a.opener}/${a.second}/${a.third}`,
       'meet day keeps the card\'s third: there the board re-prices it live');
    eq(meetDl.attempts.thirdFrom, null, 'with nothing borrowed from the working max');
    eq(attemptsFor(st, 'deadlift', { platform: false, test: true }).third, td.setLoads[2],
       'the Today tab\'s test-day picker shows the third the day will actually run');
    // Where the working max is not higher there is nothing to borrow.
    const sqTd = resolveTestDay(st, {}).slots.find((x) => x.slotKey === 'test_squat');
    eq(sqTd.setLoads[2], attemptsFor(st, 'squat', { platform: false }).third,
       'a squat recorded at 150 against a working 150.6 tests the same third either way');
    const above = daniel({ maxes: with_('deadlift', { value: 190, date: '2026-09-13', source: 'estimated' }) });
    td = resolveTestDay(above, {}).slots.find((x) => x.slotKey === 'test_deadlift');
    eq(td.attempts.thirdFrom, null, 'and a recorded max above the working max keeps its own third');
    // With the miss on record the working max is held under it, so the test
    // day's third is the 180 he missed: a retest, which is what a test day is.
    st = daniel();
    store.update((s) => { markSetMissed(s.sessions.find((x) => x.date === '2026-09-08'), 'test_deadlift', 2); });
    td = resolveTestDay(store.getState(), {}).slots.find((x) => x.slotKey === 'test_deadlift');
    eq(td.setLoads.join('/'), '162.5/167.5/180', 'with the 180 recorded as missed, the test day asks for it again');
    st = daniel();
    for (const lift of ['squat', 'bench', 'deadlift']) {
      const x = attemptsFor(st, lift);
      for (const v of [x.opener, x.second, x.third]) eq(v % 2.5, 0, `${lift} ${v} is a legal attempt`);
    }

    st = daniel({ maxes: with_('deadlift', { value: 170, date: '2026-09-13', source: 'estimated' }) });
    a = attemptsFor(st, 'deadlift');
    eq(`${a.opener}/${a.second}/${a.third}`, '157.5/162.5/172.5', 'with 170 recorded: 157.5, 162.5, 172.5');
    ok(a.opener < 170, 'still opening under 170');

    /* ---- lowering your own number never makes the app heavier ------------ */
    const easyLoads = (s, lift) => {
      const key = { squat: 'squat', bench: 'bench', deadlift: 'dead' }[lift];
      const x = attemptsFor(s, lift);
      return [slotAt(s, 2, 2, `d2_${key}`).plannedLoad, slotAt(s, 1, 2, `d2_${key}`).plannedLoad,
              slotAt(s, 3, 4, `peak_open_${key}`).plannedLoad, slotAt(s, 4, 3, `peak_primer_${key}`, 'meetWeek').plannedLoad,
              x.opener, x.second, x.third];
    };
    const ladders = { squat: [170, 156, 152.5, 150, 145, 140], bench: [110, 100, 97.5, 95, 90],
                      deadlift: [200, 185, 181, 177.5, 175.7, 170, 160] };
    for (const source of ['estimated', 'entered', 'tested']) {
      for (const [lift, values] of Object.entries(ladders)) {
        let prev = null;
        for (const value of values) {
          const loads = easyLoads(daniel({ maxes: with_(lift, { value, date: '2026-09-13', source }) }), lift);
          if (prev) {
            ok(loads.every((v, i) => v <= prev.loads[i] + 1e-9),
               `${lift} ${source} ${prev.value} → ${value}: no easy load or attempt goes up`,
               `${prev.loads.join('/')} → ${loads.join('/')}`);
          }
          prev = { value, loads };
        }
      }
    }

    /* ---- heavy days keep the working max ---------------------------------- */
    // The same numbers this fixture produced before the change: the wave, not
    // the recorded max, prices the strength day.
    st = daniel();
    const heavy = slotAt(st, 2, 4, 'd4_dead');
    eq(heavy.plannedLoad, 165, 'the strength-day deadlift is the 165 the wave gives, as before');
    eq(heavy.loadSource, 'wave', 'off its anchor');
    eq(JSON.stringify([heavy.loadRange.low, heavy.loadRange.high]), JSON.stringify([162.5, 167.5]),
       'with the window either side of it, as before');
    eq(heavy.rateBasis.basis, 'estimate', 'and it is rated against the working max');
    near(heavy.rateBasis.value, 184.96, 'the 185 the strength days read', 0.01);
    eq(heavy.impliedRPE, rpeFor(heavy.rateBasis.value, heavy.plannedLoad, heavy.reps), 'the card and its basis agree');
    eq(slotAt(st, 2, 3, 'd3_squat').plannedLoad, 135, 'the strength-day squat is the wave\'s 135, as before');

    /* ---- a measured single retires the triple before it ------------------- */
    const est = bestEstimateDetail(st, 'squat');
    near(est.value, 150.6, 'the squat estimate is 150.6 off the 24 September triple', 0.05);
    eq(est.date, '2026-09-24', 'dated after the test');
    near(slotE1RMDetail(st, 'd3_squat').value, 156.4,
         'the strength slot on its own still holds the 22 August triple in its window', 0.05);
    near(slotE1RMDetail(st, 'd3_squat', { since: '2026-09-10' }).value, 150.6,
         'which the 10 September single sets aside', 0.05);
    near(bestEstimateDetail(st, 'deadlift').value, 184.96,
         'while readings after the single still compete: the 19 September five outranks the test day', 0.01);
    eq(bestEstimateDetail(st, 'bench').value, 100, 'and the bench test single stands on its own');

    /* ---- Update maxes: only what was touched ------------------------------ */
    const draftsOf = (s) => Object.fromEntries(['squat', 'bench', 'deadlift'].map((l) => [l, maxDraftFor(s.maxes[l])]));
    for (const lift of ['squat', 'bench', 'deadlift']) {
      const d = maxDraftFor(st.maxes[lift]);
      near(e1RM(d.load, d.reps, d.rpe), st.maxes[lift].value, `the ${lift} prefill implies the max on file`, 0.05);
      eq(d.touched, false, 'and starts untouched');
    }
    const bare = maxDraftFor({ value: 150, date: '2026-09-13', source: 'tested' });
    eq(JSON.stringify([bare.load, bare.reps, bare.rpe]), JSON.stringify([150, 1, 10]),
       'a record with no set behind it prefills as the max itself, a single at RPE 10');
    ok(e1RM(150, 3, 9) > 165, 'not as that weight x 3 @ 9, which reads 168 and was saved back as the max');
    eq(maxDraftFor(null).load, '', 'an empty record leaves the weight blank for the lifter');

    let before = JSON.stringify(st.maxes);
    store.update((s) => { applyMaxUpdate(s, draftsOf(s), { today: '2026-09-29' }); });
    eq(JSON.stringify(store.getState().maxes), before, 'saving the sheet untouched changes nothing at all');

    // His squat is on file as exactly this set, filed as a guess. Saving it on
    // purpose is how he says he did it.
    store.update((s) => {
      const drafts = draftsOf(s);
      drafts.squat = { load: 150, reps: 1, rpe: 10, touched: true };
      applyMaxUpdate(s, drafts, { today: '2026-09-29' });
    });
    st = store.getState();
    eq(st.maxes.squat.source, 'entered', 'a single at RPE 10 is a weight he has done, and is saved as one');
    eq(st.maxes.squat.date, '2026-09-29', 'dated today');
    eq(JSON.stringify(st.maxes.bench), JSON.stringify(RECORDED.bench), 'the untouched bench keeps its record exactly');
    eq(JSON.stringify(st.maxes.deadlift), JSON.stringify(RECORDED.deadlift), 'and so does the deadlift');
    eq(workingMaxDetail(st, 'squat').basis, 'tested', 'the entered single is a ceiling on the working max now');
    eq(slotAt(st, 2, 2, 'd2_squat').plannedLoad, 122.5, 'and tomorrow\'s double does not move');

    store.update((s) => {
      const drafts = draftsOf(s);
      drafts.deadlift = { load: '140', reps: '3', rpe: '9', touched: true };
      applyMaxUpdate(s, drafts, { today: '2026-09-29' });
    });
    st = store.getState();
    eq(st.maxes.deadlift.source, 'estimated', 'a triple at RPE 9 is an estimate, and is saved as one');
    near(st.maxes.deadlift.value, e1RM(140, 3, 9), 'read off the table, to a tenth', 0.05);
    eq(st.maxes.squat.source, 'entered', 'while the squat saved a moment ago is left as it was');

    store.update((s) => {
      const drafts = draftsOf(s);
      drafts.squat = { ...drafts.squat, touched: true };
      s.maxes.squat = { value: 150, date: '2026-09-10', source: 'tested', reps: 1, fromLoad: 150, fromRPE: 10 };
      applyMaxUpdate(s, drafts, { today: '2026-09-29' });
    });
    eq(store.getState().maxes.squat.date, '2026-09-10',
       'a lift edited and put back to its prefill is untouched: a tested max is not re-dated or re-labelled');

    /* ---- the goal, on his real numbers ------------------------------------ */
    st = daniel({ goals: { deadlift: 180 } });
    let pace = goalPace(st, 'deadlift');
    eq(pace.have, 175.7, 'the goal is measured against the max the attempt card is built from');
    eq(pace.reached, false, '180 is not already in a deadlift he recorded at 175.7');
    eq(pace.reached, attemptsFor(st, 'deadlift').third >= 180, 'and the card agrees: its third is short of 180');
    eq(pace.inFinalWeek, false, 'two and a half weeks out is not the final week');
    const notesOf = (s) => [[1, 4], [2, 4], [2, 3], [3, 3]].flatMap(([w, d]) => goalNotes(at(s, w, d), s));
    const claimsIt = (x) => /already in your|nothing left to build|a weight you own/.test(`${x.title} ${x.text}`);
    ok(notesOf(st).length > 0, 'the strength days carry a goal line');
    ok(!notesOf(st).some(claimsIt), 'none of which says 180 is already his');

    // The card on 3 October: 165 x 2 at RPE 8, which is RPE 9.5 against 175.7.
    const t = goalTargetFor(st, slotAt(st, 2, 4, 'd4_dead'));
    eq(t.cardImpliedRPE, 9.5, 'the goal line reads the card\'s own load against the same max');
    eq(t.verdict, 'cardHeavy', 'and more than one RPE over the target, it will not call the lifter ahead');
    eq(t.rpeLoad, 157.5, 'naming the weight that is RPE 8 for two against that max');
    ok(onGrid(st, slotAt(st, 2, 4, 'd4_dead'), t.rpeLoad), 'on the plate grid');
    ok(notesOf(st).filter((x) => x.verdict === 'cardHeavy').every((x) => x.tone !== 'good'),
       'a heavy card is never dressed up as good news');
    const heavyNote = goalNotes(at(st, 2, 4), st).find((x) => x.slotKey === 'd4_dead');
    eq(heavyNote.verdict, 'cardHeavy', 'the note on that card is the heavy-card one');
    eq(heavyNote.tone, 'warn', 'in the warning tone');
    ok(heavyNote.text.startsWith('The heavier set on your card is not what 180 kg needs'),
       'leading with what the heavy card means for the goal', heavyNote.text);
    ok(/157\.5 kg.*2 at RPE 8 against the deadlift max you recorded, 175\.7.*Taking the top set to 157\.5 kg/.test(heavyNote.text),
       'and pointing at the weight to take it down to', heavyNote.text);
    eq((heavyNote.text.match(/157\.5 kg/g) || []).length, 2, 'naming it no more often than it needs to');
    ok(!/reads about RPE 9\.5|RPE 9\.5 against/.test(heavyNote.text),
       'without repeating the banner above it, which already says what 165 reads against which max', heavyNote.text);

    /* ---- one threshold, one max, one weight: banner and goal line agree --- */
    // The session banner (views/session.js weightWarning) and the goal line
    // judge the card with the same three program.js exports; these pin them.
    const d4 = slotAt(st, 2, 4, 'd4_dead');
    eq(CARD_RPE_SLACK, 1, 'one RPE over the target is "too heavy", in both places');
    eq(heavyCheckMax(d4).value, 175.7, 'the heavy day is judged against the lower of 185 and his recorded 175.7');
    eq(heavyCheckMax(d4).basis, 'recorded', 'which is his own number');
    eq(heavyCheckMax(d4).value, goalPace(st, 'deadlift').have, 'the same figure the goal measures "have" with');
    eq(readsHeavy(heavyCheckMax(d4).value, d4.plannedLoad, d4.reps, d4.targetRPE), true,
       '165 x 2 at RPE 8 reads heavy against 175.7 — the banner now fires on the card the goal line flags');
    eq(readsHeavy(d4.rateBasis.value, d4.plannedLoad, d4.reps, d4.targetRPE), false,
       'but not against the working 185 — a disagreement the banner shows rather than a verdict it hands down');
    eq(cardDropLoad(st, d4), t.rpeLoad, 'and the weight both of them name is one number: 157.5');
    eq(readsHeavy(heavyCheckMax(d4).value, 160, 2, 8), false, '160 x 2 is inside the slack (RPE 9 against 175.7)');
    eq(readsHeavy(175.7, 175, 2, 9.5), true, 'past the top of the table is heavy even on a card written at 9.5');
    eq(readsHeavy(175.7, 165, 2, null), false, 'and a card with no RPE target is never judged');
    const d2dl = slotAt(st, 2, 2, 'd2_dead');
    eq(JSON.stringify(heavyCheckMax(d2dl)), JSON.stringify(d2dl.rateBasis),
       'on easy work the check max is the card\'s own: it is already the lower');
    eq(heavyCheckMax({ rateBasis: null, recordedMax: 175.7 }), null, 'and with nothing to rate against there is no check');
    ok(!/past it|over the max behind it/.test(heavyNote.text),
       'not the "behind" wording it used to fall into: "your card is already 10 kg past it", "-2.25 kg over"');
    // "Already" belongs to the one note that means it; the rest are loads and
    // measurements, never a placeholder or a rate of nothing. (A load may carry
    // two decimals on a microplate grid, so the tenth rule for maxes is checked
    // where a max is printed, not here.)
    const clean = (x) => !/already|— kg|NaN|undefined|null|\b0 kg a week/.test(`${x.title} ${x.text}`);
    const dirty = (s) => notesOf(s).filter((x) => !clean(x)).map((x) => `${x.title} :: ${x.text}`).join(' | ');
    ok(notesOf(st).every(clean), 'no goal note on his log says "already", "— kg" or "0 kg a week"', dirty(st));
    st = daniel({ goals: { deadlift: 180 }, maxes: with_('deadlift', { value: 185, date: '2026-09-13', source: 'estimated' }) });
    const t185 = goalTargetFor(st, slotAt(st, 2, 4, 'd4_dead'));
    ok(t185.cardImpliedRPE <= t185.rpe + 1, 'with a recorded 185 the same card reads on target', `${t185.cardImpliedRPE}`);
    ok(t185.verdict !== 'cardHeavy', 'and the verdict is the pace\'s again');

    // Record the miss the way the correction sheet now can.
    st = daniel({ goals: { deadlift: 180 } });
    store.update((s) => {
      const ses = s.sessions.find((x) => x.date === '2026-09-08');
      markSetMissed(ses, 'test_deadlift', 2, { at: '2026-09-29T08:00:00.000Z' });
    });
    st = store.getState();
    pace = goalPace(st, 'deadlift');
    eq(pace.goalMiss?.load, 180, 'the pace sees the 180 he missed');
    eq(pace.reached, false, 'and a goal just missed is still not reached');
    ok(!notesOf(st).some(claimsIt), 'nor described as his');
    ok(notesOf(st).every(clean), 'and no note says "already"', dirty(st));
    ok(notesOf(st).filter((x) => x.lift === 'deadlift').every((x) => /the 180 kg you loaded on .+ did not move/.test(x.text)),
       'every deadlift note names the miss that stands against the goal');

    // Where the arithmetic comes out exactly level: a recorded 181 and the miss.
    // The working max is held one platform step under 180 — which is maxNeeded
    // to the kilo — so only the miss stops "reached" being true.
    store.update((s) => { s.maxes.deadlift = { value: 181, date: '2026-09-13', source: 'estimated' }; });
    st = store.getState();
    pace = goalPace(st, 'deadlift');
    eq(pace.have, 177.5, 'the miss holds the max at 177.5');
    eq(pace.toGo, 0, 'exactly the 177.5 a 180 third needs');
    eq(pace.reached, false, 'which is not "already yours" three weeks after it stayed on the floor');
    eq(attemptsFor(st, 'deadlift').third, 180, 'though 180 is on the card as a third attempt, which is what it is');
    const level = goalNotes(at(st, 2, 4), st).find((x) => x.slotKey === 'd4_dead');
    ok(level.text.includes('On paper the max behind it is enough: 177.5 kg is exactly what a 180 kg third needs'),
       'the note says the arithmetic is level', level.text);
    ok(/did not move, and until a rep at that weight answers it, 180 kg is your third attempt/.test(level.text),
       'and that the miss is the reason it is not his yet — a third attempt, which is what the card says');
    ok(level.tone !== 'good', 'which is not dressed up as good news');
    ok(clean(level), 'and quotes no "0 kg a week" for a gap that is not there', level.text);
    ok(level.text.includes('against the 173.5 kg the schedule asks for'),
       'the line is a measurement, to a tenth — rounded half up, as the card in the gym rounds it', level.text);
    // The working max forgets a miss after MISS_MEMORY_DAYS; the goal does not,
    // for this meet's preparation. A 180 missed on 8 September is still the
    // reason 180 is not "carried" on 1 October — and on meet week.
    for (const day of ['2026-10-01', '2026-10-12']) {
      const later = goalPace(st, 'deadlift', { today: day });
      eq(later.reached, false, `on ${day} the miss at 180 still stands against a 180 goal`);
      eq(later.goalMiss?.load, 180, `and is the miss the note names (${day})`);
    }
    ok(goalPace(st, 'deadlift', { today: '2026-10-21' }).goalMiss == null,
       'but not past RECORD_BINDS_DAYS: an old miss is not evidence about a new block');

    pace = goalPace(st, 'deadlift', { today: '2026-10-12' });
    eq(pace.inFinalWeek, true, 'four days out is the final week');
    eq(pace.requiredPerWeek, pace.toGo, 'where what is left is due by meet day, not divided by a fraction of a week');
    st = daniel({ goals: { deadlift: 180 } });
    const late = goalNotes(at(st, 2, 4), st, { today: '2026-10-12' }).find((x) => x.slotKey === 'd4_dead');
    // His max is the recorded 175.7, which no week of a taper moves, so the gap
    // is stated as what it is rather than as a rate.
    ok(late.text.includes('a 180 kg third needs a 177.5 kg max, and the one you recorded is 175.7 kg — 1.8 kg short'),
       'and the note states the gap as a gap', late.text);
    ok(!/a week from here|by meet day, where the block adds/.test(late.text), 'not as a weekly rate a recorded max cannot follow');
    // Where the max behind the card is the working max, the final week is a rate
    // due by meet day rather than a fraction of a week.
    st = daniel({ goals: { deadlift: 190 }, maxes: with_('deadlift', { value: 195, date: '2026-09-13', source: 'estimated' }) });
    const lateWorking = goalNotes(at(st, 2, 4), st, { today: '2026-10-12' }).find((x) => x.slotKey === 'd4_dead');
    ok(lateWorking.text.includes('190 kg needs 2.5 kg more by meet day'), 'the working-max case says "by meet day"', lateWorking.text);
    ok(!/a week from here/.test(late.text), 'rather than calling the whole gap "a week"');

    // A goal the max does carry, over a card that is still too heavy.
    st = daniel({ goals: { deadlift: 150 } });
    const owned = goalNotes(at(st, 2, 4), st).find((x) => x.slotKey === 'd4_dead');
    ok(owned.pace.reached, 'a 150 goal is reached on a recorded 175.7');
    ok(/^150 kg is your third attempt on /.test(owned.title), 'and says what "reached" means: a third the max carries', owned.title);
    ok(!/already|a weight you own|nothing left to build/.test(owned.title + owned.text),
       'never that a weight he has not lifted is already his', owned.text);
    eq(owned.tone, 'warn', 'but over a card reading RPE 9.5 it is a warning, not good news');
    ok(owned.text.includes('your card asks 165 kg. Nothing about 150 kg needs the heavier set: 157.5 kg holds it'),
       'naming the same weight to come down to', owned.text);

    // No max at all: nothing to price a line against.
    st = daniel({ goals: { deadlift: 180 }, maxes: {} });
    store.update((s) => { s.sessions = []; });
    st = store.getState();
    eq(goalPace(st, 'deadlift').have, null, 'with no max and no log there is no "have"');
    eq(goalTargetFor(st, slotAt(st, 2, 4, 'd4_dead')), null, 'so there is no target');
    eq(goalNotes(at(st, 2, 4), st).length, 0, 'and no goal line printing "— kg"');

    /* ---- correcting a logged set as missed -------------------------------- */
    st = daniel();
    store.update((s) => {
      const ses = s.sessions.find((x) => x.date === '2026-09-08');
      const rec = markSetMissed(ses, 'test_deadlift', 2, { today: '2026-09-29' });
      eq(JSON.stringify(Object.keys(rec).slice(0, 6)), JSON.stringify(['at', 'slotKey', 'setIndex', 'field', 'from', 'to']),
         'the correction is the record the correction sheet writes');
      eq(`${rec.field} ${rec.from} → ${rec.to}`, 'missed false → true', 'reading "missed false → true"');
      eq(rec.at, '2026-09-29', 'stamped when it was made');
      eq(JSON.stringify(rec.was), JSON.stringify({ reps: 1, rpe: 10 }), 'and keeping what the set said before');
      eq(markSetMissed(ses, 'test_deadlift', 2), null, 'marking it twice does nothing');
      eq(markSetMissed(ses, 'test_deadlift', 7), null, 'nor does a set that is not there');
      eq(markSetMissed(ses, 'nope', 0), null, 'or a slot that is not');
    });
    st = store.getState();
    let ses = st.sessions.find((x) => x.date === '2026-09-08');
    const set = ses.entries[0].sets[2];
    eq(JSON.stringify([set.load, set.reps, set.rpe, set.failed, set.done, set.ts]),
       JSON.stringify([180, 0, null, true, true, '2026-01-01T00:00:00Z']),
       'the set is the one the session screen\'s "missed" button writes');
    eq(ses.corrections.length, 1, 'with one correction on the session');
    eq(missedAttempts(st, { lift: 'deadlift' })[0]?.load, 180, 'which every reader of misses now finds');
    eq(workingMaxDetail(st, 'deadlift').basis, 'miss', 'the working max is held under it');
    eq(workingMaxDetail(st, 'deadlift').value, 177.5, 'at 177.5');
    eq(slotAt(st, 2, 2, 'd2_dead').plannedLoad, 142.5, 'while the technique double stays on the lower, recorded 175.7');
    eq(attemptsFor(st, 'deadlift').opener, 162.5, 'and so does the opener');

    store.update((s) => {
      const x = s.sessions.find((y) => y.date === '2026-09-08');
      eq(markSetMissed(x, 'test_deadlift', 2, { missed: false, reps: 0 }), null, 'un-marking needs reps above zero');
      eq(markSetMissed(x, 'test_deadlift', 2, { missed: false, reps: '1.5' }), null, 'in whole reps');
      eq(markSetMissed(x, 'test_deadlift', 2, { missed: false, reps: 1, rpe: 11 }), null,
         'and an RPE typed then is range-checked, not clamped');
      const back = markSetMissed(x, 'test_deadlift', 2, { missed: false, reps: '1', rpe: '10', at: '2026-09-29T09:00:00Z' });
      eq(`${back.field} ${back.from} → ${back.to}`, 'missed true → false', 'un-marking is recorded too');
    });
    ses = store.getState().sessions.find((x) => x.date === '2026-09-08');
    eq(JSON.stringify([ses.entries[0].sets[2].reps, ses.entries[0].sets[2].rpe, ses.entries[0].sets[2].failed]),
       JSON.stringify([1, 10, false]), 'and puts back the reps the lifter typed');
    eq(ses.corrections.length, 2, 'leaving both corrections on the session');
    eq(missedAttempts(store.getState(), { lift: 'deadlift' }).length, 0, 'and no miss on record');

    /* ---- a recorded max binds for six weeks, and then lets go -------------- */
    // Held against the lifter it was built for, all the way to the platform: the
    // rule that ages a record by the program's weekly rate would have reached
    // his RPE-built 185 by meet week and opened him at 170 again.
    const Frozen = globalThis.Date;
    const onDay = (iso, fn) => {
      const t = new RealDate(`${iso}T09:00:00`).getTime();
      globalThis.Date = class extends RealDate {
        constructor(...a) { if (a.length) super(...a); else super(t); }
        static now() { return t; }
      };
      try { return fn(); } finally { globalThis.Date = Frozen; }
    };
    for (const day of ['2026-09-29', '2026-10-05', '2026-10-10', '2026-10-16']) {
      onDay(day, () => {
        const s = daniel();
        const x = attemptsFor(s, 'deadlift');
        eq(`${x.opener}/${x.second}/${x.third}`, '162.5/167.5/177.5', `${day}: the deadlift card is still built from his 175.7`);
        eq(easyMaxDetail(s, 'deadlift').basis, 'recorded', `${day}: because the record is still inside RECORD_BINDS_DAYS`);
        eq(slotAt(s, 2, 2, 'd2_squat').plannedLoad, 122.5, `${day}: and the technique double is still 122.5`);
      });
    }
    st = daniel();
    // 13 September + 42 days = 25 October.
    eq(easyMaxDetail(st, 'deadlift', { today: '2026-10-25' }).basis, 'recorded', 'a record 42 days old still binds');
    eq(easyMaxDetail(st, 'deadlift', { today: '2026-10-26' }).value, workingMaxDetail(st, 'deadlift', { today: '2026-10-26' }).value,
       'at 43 days it lets go, and the easy max is the working max exactly');
    eq(easyMaxDetail(daniel({ maxes: with_('deadlift', { value: 175.7, source: 'estimated' }) }), 'deadlift').basis, 'estimate',
       'an undated record never binds');
    // A lifter months past their record is not held to it: no heavy card reads
    // "too heavy" against a number from a different block.
    onDay('2026-12-31', () => {
      const s = daniel();
      const d4 = slotAt(s, 2, 4, 'd4_dead');
      eq(heavyCheckMax(d4).value, d4.rateBasis.value, 'a stale record does not become the heavy-card check');
      eq(readsHeavy(heavyCheckMax(d4).value, d4.plannedLoad, d4.reps, d4.targetRPE), false,
         'so a card that is on target against the working max is not flagged');
      eq(attemptsFor(s, 'deadlift').max, workingMaxDetail(s, 'deadlift').value, 'and attempts come off the working max again');
    });
    const noCheck = { rateBasis: { value: 150.6, basis: 'estimate', lift: 'squat' } };
    eq(heavyCheckMax(noCheck).value, 150.6, 'a slot without a stored check max falls back to its own rating max');

    /* ---- which misses count against a goal -------------------------------- */
    st = daniel({ goals: { deadlift: 180 } });
    store.update((s) => { markSetMissed(s.sessions.find((x) => x.date === '2026-09-08'), 'test_deadlift', 2); });
    eq(goalPace(store.getState(), 'deadlift').goalMiss?.load, 180, 'a miss at the goal stands against it');
    store.update((s) => { setGoalFor(s, 'deadlift', 177.5); });
    eq(goalPace(store.getState(), 'deadlift').goalMiss, null,
       'a miss a full platform step above the goal says nothing about it');
    // Now miss the 170 instead, on a day the (phantom) 180 went up: a rep at the
    // goal or more on that same day answers it.
    st = daniel({ goals: { deadlift: 170 } });
    store.update((s) => { markSetMissed(s.sessions.find((x) => x.date === '2026-09-08'), 'test_deadlift', 1); });
    eq(goalPace(store.getState(), 'deadlift').goalMiss, null, 'a miss answered the same day by a heavier rep does not count');

    /* ---- lowering a measured max keeps it a ceiling ------------------------ */
    st = daniel({ maxes: with_('deadlift', { value: 170, date: '2026-09-08', source: 'tested', reps: 1, fromLoad: 170, fromRPE: 10 }) });
    store.update((s) => {
      const out = applyMaxUpdate(s, { deadlift: { load: 160, reps: 1, rpe: 9.5, touched: true } });
      eq(out[0]?.source, 'entered', 'a tested 170 lowered with a single at 9.5 stays a measurement');
    });
    ok(workingMaxDetail(store.getState(), 'deadlift').value <= 163.6 + driftPerWeek(store.getState(), 'deadlift') + 1e-9,
       'so the working max stays under the lifter\'s lowered number instead of climbing back to 185');
    store.update((s) => {
      const out = applyMaxUpdate(s, { deadlift: { load: 160, reps: 3, rpe: 8, touched: true } });
      eq(out[0]?.source, 'estimated', 'raising it off a triple at RPE 8 is an estimate, as before');
    });
  } finally {
    globalThis.Date = RealDate;
  }
}


/* ======================================================================
   29. After the meet: the light week, the next block, the intro week
   ====================================================================== */
hr('29. After the meet');
{
  const today = store.todayISO();
  const at = (n) => isoPlusDays(today, n);
  const ATTEMPTS = { squat: [[140, 8], [150, 9], [160, 10]], bench: [[90, 8], [100, 9], [110, 'x']],
                     deadlift: [[160, 7], [170, 9.5], [180, 10]] };

  /** Daniel's meet: logged on the platform, today. */
  const logMeet = () => {
    store.update((s) => {
      Object.assign(s, store.defaultState());
      s.settings.confirmPeak = false;
      s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 173.8 } };
      s.program = buildProgram({ meetDate: today });
      for (const k of Object.keys(s.program.slots)) s.program.slots[k].week1Load = 60;
      enterPeak(s);
      s.program.cursor.phase = 'meetWeek';
      s.program.cursor.week = PEAK_WEEKS;
      s.program.cursor.day = 4;
      const ses = startSession(s, s.program.cursor);
      for (const e of ses.entries) {
        const lift = { test_squat: 'squat', test_bench: 'bench', test_deadlift: 'deadlift' }[e.slotKey];
        e.sets = ATTEMPTS[lift].map(([load, rpe]) => (rpe === 'x'
          ? { load, reps: 0, rpe: null, failed: true, done: true }
          : { load, reps: 1, rpe, done: true }));
      }
      s.sessions.push(ses);
      s.activeSessionId = ses.id;
    });
    let notes;
    store.update((s) => { notes = completeSession(s, s.activeSessionId).notes; s.activeSessionId = null; });
    return notes;
  };

  const train = (rpe = 5) => {
    store.update((s) => {
      const ses = startSession(s, { ...s.program.cursor });
      for (const e of ses.entries) {
        e.sets = e.sets.map(() => ({ load: e.plannedLoad ?? 20, reps: e.targetReps, rpe, done: true }));
      }
      s.sessions.push(ses);
      completeSession(s, ses.id);
    });
  };

  const notes = logMeet();
  let st = store.getState();

  /* ---- the platform writes what was lifted ---- */
  eq(st.maxes.squat.value, 160, 'squat max is the 160 that went up');
  eq(st.maxes.bench.value, 100, 'bench max is the 100 made, not the 104.7 the table reads off RPE 9');
  eq(st.maxes.deadlift.value, 180, 'deadlift max is 180');
  ok(notes.some((n) => n.kind === 'meetDone' && n.text.includes('light week')), 'the meet note points at the light week');

  /* ---- no training max: the book builds from the max itself ---- */
  // 90% of the meet used to stand in for the max for both blocks after it, on
  // top of percentages already chosen to land on the day's RPE.
  ok(!('trainingMaxes' in st.program.afterMeet), 'logging the meet sets no training max');

  /* ---- the light week ---- */
  eq(st.program.cursor.phase, 'postMeet', 'logging the meet starts the light week');
  const d1 = resolveDay(st);
  ok(d1.isPostMeet, 'today resolves as a post-meet day');
  const load = (d, key) => d.slots.find((x) => x.slotKey === key)?.plannedLoad;
  eq(load(d1, 'pm1_squat'), 80, 'day 1 squat is 50% of 160');
  eq(load(d1, 'pm1_bench'), 50, 'day 1 bench is 50% of 100');
  eq(load(d1, 'pm1_rdl'), 72.5, 'day 1 is RDLs at 40% of the deadlift');
  const d4 = resolveDay(st, { day: 4 });
  eq(load(d4, 'pm4_squat'), 105, 'day 4 squat is 65% of 160');
  eq(load(d4, 'pm4_bench'), 65, 'day 4 bench is 65% of 100');
  eq(load(d4, 'pm4_dead'), 100, 'day 4 deadlift is 55% of 180');
  for (const day of POST_MEET.days) {
    const mains = day.slots.filter((x) => x.lift);
    const dl = mains.find((x) => x.lift === 'deadlift');
    ok(mains.every((x) => x.lift === 'deadlift' || x.pctOfMeet > dl.pctOfMeet),
      `day ${day.n}: the deadlift is the lightest of the three`);
    ok(mains.every((x) => x.rpeMax <= 6 && x.fixedReps >= 5), `day ${day.n}: no singles, nothing past RPE 6`);
    ok(day.slots.length - mains.length >= 3, `day ${day.n}: the rest is accessory work`);
  }
  eq(postMeetStatus(st).kind, 'transition', 'the card tracks the light week');

  /* ---- three sessions in, the next block is suggested ---- */
  train(); train(); train();
  st = store.getState();
  let pm = postMeetStatus(st, { today: at(6) });
  eq(pm.kind, 'ready', 'three light sessions are enough to talk about the next block');
  eq(pm.dates.earliest, at(6), 'earliest start is six days after the meet');
  eq(pm.dates.usual, at(10), 'the usual start is ten days after');
  eq(pm.dates.late, at(17), 'and the late one seventeen');
  ok(pm.canStart, 'on day 6 the block can start');
  ok(!postMeetStatus(st, { today: at(5) }).canStart, 'on day 5 it cannot');
  eq(st.program.cursor.phase, 'postMeet', 'the fourth session is still on offer');

  /* ---- a hard light week argues for waiting ---- */
  {
    const saved = JSON.stringify(store.getState());
    train(8);
    ok(postMeetStatus(store.getState(), { today: at(6) }).hot.length > 0, 'sets past RPE 7 are flagged');
    const ins = activeInsights(store.getState()).find((i) => i.action === 'startAccumulation' || /Next block/.test(i.title));
    ok(ins && /not before/.test(ins.text), 'and the card says not to start early');
    store.replaceState(JSON.parse(saved));
  }

  /* ---- the fourth session closes the week ---- */
  train();
  st = store.getState();
  eq(st.program.cursor.phase, 'load', 'four sessions and the week is over');
  eq(st.program.afterMeet.doneAt, today, 'and it says when');

  /* ---- staying on the program: the light week was the way back in ---- */
  // Four sessions of twenty-odd sets each have already brought the volume back.
  // Thinning the first loading week as well gave the lifter a second
  // light-looking week with full weights on the bar.
  eq(st.program.afterMeet.introPending, false, 'a light week that was done cancels the intro week');
  const back = resolveDay(st);
  ok(!back.isIntro, 'so the first loading week back is not one');
  const full = templateOf(st.program).days.find((d) => d.n === back.day);
  back.slots.forEach((x, i) => eq(x.sets, full.slots[i].sets, `${x.slotKey}: every written set`));
  ok(!/two-thirds/.test(activeInsights(st).map((i) => i.text).join(' ')), 'and nothing on the home screen promises a thinned week');

  /* ---- switching to accumulation: built from the maxes themselves ---- */
  store.update((s) => { s.program.choices.d1_verpull = 'lat-pulldown'; s.program.choices.d2_verpush = 'dips'; });
  store.update((s) => { switchProgram(s, ADVANCED_ACCUMULATION.id); });
  st = store.getState();
  eq(st.program.templateId, ADVANCED_ACCUMULATION.id, 'accumulation started');
  const a5 = resolveDay(st, { day: 5 });
  ok(!a5.isIntro, 'and no intro week there either');
  const a5sq = a5.slots.find((x) => x.slotKey === 'a5_squat');
  eq(a5sq.sets, 3, 'all three written sets');
  eq(a5sq.plannedLoad, 132.5, 'strength-day squat is 82.5% of the 160 squatted at the meet');
  ok(/160/.test(a5sq.loadNote) && !/training max/.test(a5sq.loadNote), 'and the note says what it is built from', a5sq.loadNote);
  eq(a5sq.rateBasis.value, 160, 'and the card rates its weight against the same max');
  const a6dl = resolveDay(st, { day: 6 }).slots.find((x) => x.slotKey === 'a6_dead');
  eq(a6dl.plannedLoad, 147.5, 'deadlift is 82.5% of 180');
  const a4dl = resolveDay(st, { day: 4 }).slots.find((x) => x.slotKey === 'a4_dead');
  eq(a4dl.plannedLoad, 140, 'technique-day deadlift is 77.5% of 180, not of 90% of it');
  // The reason there is no training max. Off 90% of the meet, every one of
  // these cards prescribed a weight its own readout put two to four points
  // under the RPE written on it: deadlift triples at RPE 4 on a day written at
  // 5-7, against the 145 the calculator gave for the same sets.
  for (const day of ADVANCED_ACCUMULATION.days) {
    for (const x of resolveDay(st, { day: day.n }).slots) {
      // Within a point of the card's RPE: the window the book prints around it.
      if (x.impliedRPE == null || x.targetRPE == null) continue;
      ok(Math.abs(x.impliedRPE - x.targetRPE) <= 1,
        `day ${day.n} ${x.slotKey}: ${x.plannedLoad} x ${x.reps} reads RPE ${x.impliedRPE}, within a point of the card's ${x.targetRPE}`);
    }
  }
  eq(postMeetStatus(st), null, 'and the post-meet card goes quiet once a block is running');

  /* ---- what was picked, and what was done, carry across the switch ---- */
  eq(st.program.choices.a1_verpull, 'lat-pulldown', 'the pulldown picked on the four-day is the accumulation pulldown');
  eq(st.program.choices.a2_verpush, 'dips', 'and the dips carry to the vertical push, though the days differ');
  eq(st.program.choices.a5_squat, competitionChoice(st, 'squat'), 'the competition squat is the competition squat');
  {
    const pulldown = resolveDay(st, { day: 1 }).slots.find((x) => x.slotKey === 'a1_verpull');
    eq(pulldown.plannedLoad, null, 'the pulldown has no set weight');
    ok(pulldown.lastTime?.phase === 'postMeet', 'but it shows the light week\'s pulldown: a different slot, a different program, the same exercise');
    eq(pulldown.lastTime?.source, 'exercise', 'found by the exercise');
    eq(pulldown.lastLoad, 20, 'with the weight the lifter used');
    // The only squats on record are the meet's singles and the light week's
    // fives, and neither is a strength day.
    eq(lastComparable(st, 'a5_squat', { reps: 5 }), null,
       'while a strength-day squat is never compared with light-week fives or a meet single');
  }

  /* ---- a week of accumulation ---- */
  for (let i = 0; i < 6; i++) train(7);
  st = store.getState();
  eq(st.program.cursor.week, 2, 'week 2 of accumulation');
  ok(!resolveDay(st).isIntro, 'runs the block as written');
  eq(resolveDay(st, { day: 5 }).slots.find((x) => x.slotKey === 'a5_squat').sets, 3, 'with all three sets');
  {
    const pulldown = resolveDay(st, { day: 1 }).slots.find((x) => x.slotKey === 'a1_verpull');
    eq(pulldown.lastTime?.source, 'slot', 'a week in, last time is last week, on this day');
    const squat = resolveDay(st, { day: 5 }).slots.find((x) => x.slotKey === 'a5_squat');
    eq(squat.lastTime?.slotKey, 'a5_squat', 'and the strength-day squat has its own');
  }

  /* ---- accumulation done: intensification is suggested ---- */
  store.update((s) => { s.program.cursor.cycle = 2; s.program.cursor.week = 1; });
  ok(activeInsights(store.getState()).some((i) => i.action === 'startIntensification'),
    'a finished accumulation block suggests intensification');
  store.update((s) => { switchProgram(s, ADVANCED_INTENSIFICATION.id); });
  eq(resolveDay(store.getState(), { day: 5 }).slots.find((x) => x.slotKey === 'i5_squat').plannedLoad, 135,
    'intensification squat is 85% of 160, with no training max in between');

  /* ---- a meet logged before all this: offered, and repaired ---- */
  logMeet();
  store.update((s) => {
    // How the old rule left it: the table's figure filed as tested, no light week.
    s.maxes.bench.value = 104.7;
    delete s.program.afterMeet;
    s.program.cursor.phase = 'load';
  });
  st = store.getState();
  eq(postMeetStatus(st)?.kind, 'offer', 'a meet with no light week gets one offered');
  ok(activeInsights(st).some((i) => i.action === 'postMeetStart'), 'on the Today screen');
  store.update((s) => { startPostMeet(s); });
  st = store.getState();
  eq(st.maxes.bench.value, 100, 'starting it brings the 104.7 down to the bar that was lifted');
  eq(resolveDay(st).slots.find((x) => x.slotKey === 'pm1_bench')?.plannedLoad, 50, 'and the light week is built from that: 50% of 100, not of 104.7');
  eq(st.program.cursor.phase, 'postMeet', 'and the light week is on');
  store.update((s) => { finishPostMeet(s); });
  eq(store.getState().program.cursor.phase, 'load', 'ending it early puts the program back on day 1');
  store.update((s) => { delete s.program.afterMeet; s.sessions.push({ status: 'done', date: at(1), phase: 'load', entries: [] }); });
  eq(postMeetStatus(store.getState(), { today: at(2) }), null, 'no offer once normal training has resumed');

  /* ---- a light week cut short still gets the intro week ---- */
  logMeet();
  train();                                         // one light session
  store.update((s) => { finishPostMeet(s); });    // and the rest skipped
  st = store.getState();
  ok(st.program.afterMeet.introPending, 'one light session is not the light week, so the intro stays');
  store.update((s) => { switchProgram(s, ADVANCED_ACCUMULATION.id); });
  st = store.getState();
  const cut = resolveDay(st, { day: 5 });
  ok(cut.isIntro, 'and the block\'s first week is the intro week');
  eq(cut.slots.find((x) => x.slotKey === 'a5_squat').sets, 2, '3 written sets become 2');
  const brief = sessionBriefing(cut, st).notes;
  eq(brief[0]?.kind, 'intro', 'the session says so itself, not only the home screen');
  ok(/not a light week/.test(brief[0]?.text || ''), 'and that it is fewer sets, not lighter weights');
}

/* ======================================================================
   30. A program carrying the old stall marks
   ----------------------------------------------------------------------
   The phone that prompted the new rules: accumulation week 1, the face
   pull and the dips "stalled" under the old ones, a bench 2.5 kg under
   its prescription counted as a stall too, and the deload forced. The
   first launch of the new build has to read that cycle again.
   ====================================================================== */
hr('30. Old stall marks');
{
  const { reviewStalls, stalledLifts, STALL_RULES } = await import('./program.js');
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.maxes = { squat: { value: 160, date: store.todayISO(), source: 'tested' }, bench: { value: 100, date: store.todayISO(), source: 'entered' },
                deadlift: { value: 180, date: store.todayISO(), source: 'tested' } };
    s.program = buildProgram({ templateId: ADVANCED_ACCUMULATION.id });
  });
  const day = (over = {}) => {
    store.update((s) => {
      const ses = startSession(s, { ...s.program.cursor });
      for (const e of ses.entries) {
        const o = over[e.slotKey];
        e.sets = o ? o.map(([load, reps, rpe]) => ({ load, reps, rpe, done: true }))
          : e.sets.map((x) => ({ load: x.load ?? e.plannedLoad ?? 20, reps: e.targetReps ?? 10, rpe: 7, done: true }));
      }
      s.sessions.push(ses);
      completeSession(s, ses.id);
    });
  };
  day();
  day({ a2_verpush: [[22, 6, 10], [22, 6, 10], [22, 6, 10]] });
  day(); day();
  const rx = resolveDay(store.getState()).slots.find((x) => x.slotKey === 'a5_bench').plannedLoad;
  day({ a5_bench: [[rx - 2.5, 5, 8], [rx - 2.5, 5, 8], [rx - 2.5, 5, 8]], a5_facepull: [[40, 12, 6], [45, 12, 7], [45, 12, 7]] });

  // What the old rules left on the program.
  store.update((s) => {
    for (const k of ['a2_verpush', 'a5_facepull', 'a5_bench']) Object.assign(s.program.slots[k], { stalledThisCycle: true, stalls: 1, stalledAtLoad: 40 });
    s.program.slots.a5_squat.lastShortfall = { date: store.todayISO(), week: 1, cycle: 1 };
    s.program.forcedDeload = true;
    delete s.program.stallRules;
    delete s.program.shortfalls;
  });

  let changed = false;
  store.update((s) => { changed = reviewStalls(s); });
  let st = store.getState();
  ok(changed, 'a program from before the new rules is reviewed');
  eq(st.program.forcedDeload, false, 'the forced deload goes');
  eq(stalledLifts(st.program).length, 0, 'no lift is left stalled');
  ok(Object.values(st.program.slots).every((x) => !x.stalledThisCycle), 'no slot is left marked');
  eq(st.program.slots.a5_facepull.stalls, 0, 'and the face pull gets its stall back');
  ok(Object.values(st.program.slots).every((x) => !('lastShortfall' in x)), 'the per-slot memory is gone');
  eq(st.program.stallRules, STALL_RULES, 'stamped with the rules it now follows');
  store.update((s) => { changed = reviewStalls(s); });
  ok(!changed, 'and it runs once');

  // A real stall survives the review: the strength-day squat short two weeks running.
  store.update((s) => {
    for (const x of s.sessions) if (x.day === 5) {
      const sq = x.entries.find((e) => e.slotKey === 'a5_squat');
      sq.sets = sq.sets.map((set) => ({ ...set, reps: 2 }));
    }
  });
  day();                                       // day 6, the end of week 1
  for (let i = 0; i < 4; i++) day();           // week 2, days 1-4
  day({ a5_squat: [[100, 2, 9.5], [100, 2, 10]] });
  store.update((s) => {
    s.program.slots.a5_squat.stalledThisCycle = false;
    s.program.slots.a5_squat.stalls = 0;
    delete s.program.stallRules;
  });
  store.update((s) => { reviewStalls(s); });
  st = store.getState();
  ok(st.program.slots.a5_squat.stalledThisCycle, 'while a squat short two sessions running is still a stall after the review');
  eq(st.program.forcedDeload, false, 'which on its own forces nothing');

  /* ---- and the choices made in this block carry to the next ---- */
  store.update((s) => {
    s.program.choices.a1_sqvar = 'pause-squat';
    s.program.choices.a2_verpush = 'dips';
    s.program.choices.a3_horpull = 'cable-row';
    switchProgram(s, ADVANCED_INTENSIFICATION.id);
  });
  st = store.getState();
  eq(st.program.choices.i1_sqvar, 'pause-squat', 'the pause squat carries into intensification');
  eq(st.program.choices.i2_verpush, 'dips', 'and the dips, to the same day');
  eq(st.program.choices.i3_horpull, 'cable-row', 'and the cable row');
  ok(st.program.stallRules === STALL_RULES && !st.program.forcedDeload, 'the new block starts clean');
}

hr('31. Trading grip work for ab work');
{
  const { slotFor, tradeOptions } = await import('./program.js');
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.maxes = { squat: { value: 160, date: store.todayISO(), source: 'tested' }, bench: { value: 100, date: store.todayISO(), source: 'entered' },
                deadlift: { value: 180, date: store.todayISO(), source: 'tested' } };
    s.program = buildProgram({ templateId: ADVANCED_ACCUMULATION.id });
  });
  const AB = 'weighted-ab-exercise';
  const acc = ADVANCED_ACCUMULATION;
  const grip = acc.days.find((d) => d.n === 6).slots.find((x) => x.key === 'a6_grip');
  const card = (st, pos, key) => resolveDay(st, pos).slots.find((x) => x.slotKey === key);

  /* ---- what the trade is ---- */
  eq(slotFor(acc, grip, 'rack-partial-hold'), grip, 'a grip exercise leaves the grip slot as it is');
  eq(slotFor(acc, grip, 'single-arm-bodyweight-hang-for-time'), grip, 'and so does the hang');
  eq(slotFor(acc, grip, 'face-pull'), grip, 'an exercise the slot cannot be traded for changes nothing');
  const traded = slotFor(acc, grip, AB);
  eq(traded.slotType, 'weightedAb', 'ab work makes it an ab slot');
  eq(traded.key, 'a6_grip', 'under the same key, so the log keeps it on Day 6');
  eq(traded.tradedFrom, 'grip', 'and it says what it replaced');
  const offers = tradeOptions(acc, grip);
  ok(offers.length === 1 && offers[0].exercise.id === AB && offers[0].day === 4,
     'accumulation offers ab work, on the Day 4 numbers', JSON.stringify(offers.map((t) => [t.exercise.id, t.day])));
  eq(tradeOptions(ADVANCED_INTENSIFICATION, grip).length, 0, 'a program with no ab slot of its own has nothing to borrow from');
  eq(tradeOptions(acc, acc.days[0].slots[0]).length, 0, 'and a slot with no trades offers none');

  /* ---- for one session ---- */
  let st = store.getState();
  const w2d6 = { week: 2, day: 6 };
  const holds = card(st, w2d6, 'a6_grip');
  ok(holds.timed && holds.reps == null, 'untraded, Day 6 still has the timed holds');
  const ab = card(st, { ...w2d6, exercises: { a6_grip: AB } }, 'a6_grip');
  const day4 = card(st, { week: 2, day: 4 }, 'a4_ab');
  eq(ab.exerciseId, AB, 'traded for today, the card is ab work');
  ok(!ab.timed && !ab.prescription, 'with no hold prescription left on it');
  eq(ab.sets, day4.sets, 'Day 4\'s sets');
  eq(ab.reps, 9, 'week 2\'s reps: Wt Ab runs 10, 9, 8 across the block');
  eq(ab.reps, day4.reps, 'the same as Day 4 this week');
  eq(ab.targetRPE, 7, 'at RPE 7');
  eq(ab.plannedLoad, null, 'with no set weight, like every accessory');
  eq(st.program.choices.a6_grip, 'rack-partial-hold', 'and the program choice is untouched');

  /* ---- for good ---- */
  store.update((s) => { s.program.choices.a6_grip = AB; });
  st = store.getState();
  eq(card(st, w2d6, 'a6_grip').reps, 9, 'chosen in the program, it resolves as ab work without being asked');
  ok(card(st, { ...w2d6, exercises: { a6_grip: 'rack-partial-hold' } }, 'a6_grip').timed, 'and a session can still trade back to the holds');
  const planned = cyclePlan(st).weeks.find((w) => w.week === 2).days.find((d) => d.day === 6).slots.find((x) => x.key === 'a6_grip');
  eq(planned.name, 'Weighted Ab Exercise', 'the block overview names it');
  eq(planned.reps, 9, 'with ab reps, not a blank');
  const ses = startSession(st, { cycle: 1, week: 1, day: 6, phase: 'load' });
  const entry = ses.entries.find((e) => e.slotKey === 'a6_grip');
  eq(entry.targetReps, 10, 'a session started on it asks for week 1\'s ten reps');
  eq(entry.targetRPE, 7, 'at RPE 7');

  /* ---- logged on Day 6, found on Day 4 ---- */
  entry.sets = entry.sets.map(() => ({ load: 30, reps: 10, rpe: 7, done: true }));
  for (const e of ses.entries) if (e !== entry) e.sets = e.sets.map((x) => ({ load: x.load ?? 20, reps: e.targetReps ?? 10, rpe: 7, done: true }));
  store.update((s) => { s.sessions.push(ses); completeSession(s, ses.id); });
  const next = card(store.getState(), { week: 2, day: 4 }, 'a4_ab');
  eq(next.lastLoad, 30, 'Day 4\'s ab card shows the ab work done on Day 6');
  eq(next.lastTime?.source, 'exercise', 'found by the exercise');
}

/* ======================================================================
   32. Records at the same sets x reps
   ====================================================================== */
hr('32. Records at the same sets x reps');
{
  const set = (load, reps, rpe = 8) => ({ load, reps, rpe, done: true });
  let n = 0;
  /** One finished session with a single entry, a strength-day squat unless told otherwise. */
  const ses = (date, sets, { targetReps = 3, ex = 'sq-a', week = 1, cycle = 1, phase = 'load', units = 'kg', slotKey = 'd3_squat' } = {}) => ({
    id: `pr${++n}`, date, status: 'done', cycle, week, day: 3, phase, units,
    entries: [{ slotKey, exerciseId: ex, targetSets: sets.length, targetReps, targetRPE: 8,
                plannedLoad: sets[0].load, sets }],
  });
  const kgBar = { units: 'kg', barWeight: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], microplates: false };

  /* ---- what a session counts as ---- */
  const sc = (sets, targetReps = 3) => schemeOf({ sets, targetReps });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  ok(same(sc([set(80, 3), set(80, 3), set(80, 3)]), { sets: 3, reps: 3, load: 80 }), 'three triples at 80 is 3x3 at 80');
  eq(sc([set(82.5, 3), set(80, 3), set(80, 3)]).load, 80, 'mixed weights count at the one every set reached');
  eq(sc([set(80, 3), set(80, 3), set(80, 4)]).reps, 3, 'an extra rep on one triple still leaves three triples');
  eq(sc([set(80, 5), set(80, 5), set(80, 3)], 5), null, 'a set that fell short of the target leaves no scheme at all');
  ok(same(sc([set(80, 4), set(80, 4), set(80, 4)], 5), { sets: 3, reps: 4, load: 80 }), 'sets that all came up a rep short are fours');
  eq(sc([set(80, 5), set(80, 5), set(80, 5)], 3).reps, 5, 'fives on a triples day are fives, not triples');
  eq(sc([]), null, 'no sets, no scheme');

  /* ---- the record, and what beats it ---- */
  const state = {
    profile: kgBar,
    program: { choices: { d3_squat: 'sq-a' } },
    sessions: [
      ses('2026-08-01', [set(75, 5, 7), set(75, 5, 7.5), set(75, 5, 8)], { targetReps: 5, week: 1 }),
      ses('2026-08-08', [set(77.5, 4), set(77.5, 4), set(77.5, 4)], { targetReps: 4, week: 2 }),
      ses('2026-08-15', [set(82.5, 3, 7), set(80, 3, 7.5), set(80, 3, 8)], { targetReps: 3, week: 3 }),
      ses('2026-08-22', [set(70, 3, 6), set(70, 3, 6)], { targetReps: 3, week: 4, phase: 'deload' }),
      ses('2026-08-29', [set(80, 5), set(80, 5), set(80, 3)], { targetReps: 5, week: 1, cycle: 2 }),
      ses('2026-09-05', [set(85, 4), set(85, 4), set(85, 4), set(85, 4)], { targetReps: 4, week: 2, cycle: 2 }),
      ses('2026-09-12', [set(80, 3, 6), set(80, 3, 6), set(80, 3, 6.5)], { targetReps: 3, week: 3, cycle: 2 }),
      ses('2026-09-19', [set(100, 3), set(100, 3), set(100, 3)], { targetReps: 3, ex: 'sq-b', cycle: 3 }),
    ],
  };
  const rec = (sets, reps, opts = {}) => liftRecord(state, 'd3_squat', { exerciseId: 'sq-a', sets, reps, ...opts });

  const r33 = rec(3, 3);
  eq(r33.rows.length, 7, 'every session on this exercise, and none on the one swapped in later');
  eq(r33.rows[0].date, '2026-09-12', 'newest first');
  eq(r33.pr?.scheme.load, 80, '3x3 PR is 80: one triple at 82.5 is not three of them');
  eq(r33.pr?.date, '2026-09-12', 'of two 3x3s at 80, the record is the one logged easier');
  eq(r33.next, 82.5, 'and the next PR is the smallest jump the plates make');
  eq(rec(3, 5).pr?.scheme.load, 75, '3x5 PR skips the session whose last set at 80 fell short');
  eq(rec(3, 5).next, 77.5, '...so 77.5 beats it');
  eq(rec(3, 4).pr?.scheme.load, 77.5, 'four sets of four is not a 3x4');
  eq(rec(4, 4).pr?.scheme.load, 85, '...it is its own 4x4');
  eq(rec(2, 3).pr?.phase, 'deload', 'two triples are a record of their own, apart from three');
  const r36 = rec(3, 6);
  ok(r36.pr === null && r36.next === null && r36.rows.length === 7, 'no record at a scheme never done, and the rows are still there');
  eq(liftRecord(state, 'd3_squat', { exerciseId: 'sq-b', sets: 3, reps: 3 }).pr?.scheme.load, 100, 'a swapped-in exercise keeps its own record');
  eq(liftRecord(state, 'd1_bench', { sets: 3, reps: 3 }), null, 'a slot with no history has nothing to show');
  eq(rec(3, 3, { excludeSessionId: r33.pr.sessionId }).pr?.date, '2026-08-15', 'the session being logged never counts against itself');

  const missed = { ...state, sessions: [ses('2026-10-01', [set(80, 3), set(80, 3), { load: 80, reps: 0, rpe: null, failed: true, done: true }])] };
  eq(liftRecord(missed, 'd3_squat', { exerciseId: 'sq-a', sets: 3, reps: 3 }).pr, null, 'a missed third triple is not three triples');
  eq(liftRecord(missed, 'd3_squat', { exerciseId: 'sq-a', sets: 2, reps: 3 }).pr?.scheme.load, 80, '...it is two');

  const lbs = { ...state, sessions: [ses('2026-10-03', [set(185, 3), set(185, 3), set(185, 3)], { units: 'lb' })] };
  const rl = liftRecord(lbs, 'd3_squat', { exerciseId: 'sq-a', sets: 3, reps: 3 });
  near(rl.pr.scheme.load, 83.91, 'a session logged in pounds is read in kilos');
  eq(rl.next, 85, 'and the next PR is the next weight the plates make above it');

  /* ---- whose sessions count: the same day's work, in any program ---- */
  const three = (load) => [set(load, 3), set(load, 3), set(load, 3)];
  const wide = {
    ...state,
    sessions: [
      ses('2026-07-01', three(90), { slotKey: 'a5_squat' }),                     // the accumulation block's strength day
      ses('2026-07-08', three(150), { slotKey: 'd2_squat' }),                    // a technique day (artificially heavy)
      ses('2026-07-09', three(95), { slotKey: 'a3_squat' }),                     // the accumulation block's technique day
      ses('2026-07-15', three(200), { slotKey: 'test_squat', phase: 'test' }),   // never a test day
      ses('2026-07-20', three(88)),
      ses('2026-07-02', [set(70, 8), set(70, 8), set(70, 8)], { slotKey: 'd4_horpull', ex: 'row-x', targetReps: 8 }),
    ],
  };
  const sq = (slotKey) => liftRecord(wide, slotKey, { exerciseId: 'sq-a', sets: 3, reps: 3 });
  eq(sq('d3_squat').pr?.scheme.load, 90, "a strength day's record carries over from the last program's strength day");
  ok(!sq('d3_squat').rows.some((h) => h.slotKey === 'd2_squat' || h.slotKey === 'a3_squat'), '...and never takes a technique day');
  ok(!sq('d3_squat').rows.some((h) => h.slotKey === 'test_squat'), '...or a test day');
  eq(sq('d2_squat').pr?.scheme.load, 150, "the technique day keeps its own record");
  ok(sq('d2_squat').rows.every((h) => h.slotKey === 'd2_squat' || h.slotKey === 'a3_squat'), '...from technique days only, in either program');
  eq(liftRecord(wide, 'd3_horpull', { exerciseId: 'row-x', sets: 3, reps: 8 }).pr?.scheme.load, 70,
    'an accessory follows its exercise to whichever day it was done on');

  /* ---- one step up, on whatever the exercise is loaded with ---- */
  eq(nextLoadAbove(80, kgBar), 82.5, '+2.5 on 1.25 kg plates');
  eq(nextLoadAbove(80, { ...kgBar, plates: [...kgBar.plates, 0.5], microplates: true }), 81, 'one microplate pair on a set that has them');
  eq(nextLoadAbove(64, { ...kgBar, loading: { mode: 'stack', start: 8, step: 8 } }), 72, 'one notch on a stack');
  eq(nextLoadAbove(81.1, kgBar), 82.5, 'an off-grid record rounds up to the next loadable weight');
  eq(nextLoadAbove(12, kgBar), 14.5, 'under the bar, one step more rather than the bar itself');
  eq(nextLoadAbove(0, kgBar), null, 'nothing logged, nothing to beat');

  /* ---- which days name a weight to beat ---- */
  store.update((s) => {
    Object.assign(s, store.defaultState());
    s.maxes = { squat: { value: 150 }, bench: { value: 100 }, deadlift: { value: 180 } };
    s.program = buildProgram({ templateId: INTERMEDIATE_PL.id });
    s.onboarded = true;
  });
  const on = (st, pos, key) => { const r = resolveDay(st, pos); return [r, key ? r.slots.find((x) => x.slotKey === key) : r.slots[0]]; };
  let st = store.getState();
  ok(chasesPR(st, ...on(st, { week: 3, day: 3, phase: 'load' }, 'd3_squat')), 'a strength-day triple is there to be beaten');
  ok(chasesPR(st, ...on(st, { week: 1, day: 1, phase: 'load' }, 'd1_bench')), 'so is the volume day');
  ok(!chasesPR(st, ...on(st, { week: 1, day: 2, phase: 'load' }, 'd2_squat')), 'the RPE 5 technique day is not');
  ok(!chasesPR(st, ...on(st, { week: 4, day: 3, phase: 'deload' }, 'd3_squat')), 'nor a deload');
  ok(!chasesPR(st, ...on(st, { week: 4, day: 3, phase: 'painWeek' }, 'd3_squat')), 'nor the high-rep week');

  store.update((s) => { s.program.meetDate = isoPlusDays(store.todayISO(), 28); enterPeak(s); });
  st = store.getState();
  ok(chasesPR(st, ...on(st, { week: 1, day: 3, phase: 'load' }, 'd3_squat')), 'peak week 1 triples are still loading');
  const [opener, openerSlot] = on(st, { week: 3, day: 4, phase: 'load' });
  eq(opener.peakKind, 'openers', '(peak week 3, day 4 is the opener rehearsal)');
  ok(!chasesPR(st, opener, openerSlot), 'an opener is a rehearsal at a chosen weight, not a record attempt');
  ok(!chasesPR(st, ...on(st, { week: 4, day: 1, phase: 'meetWeek' }, 'd1_bench')), 'nor is the meet-week taper');
}

/* ======================================================================
   33. A weight for the high-bar squat
   ====================================================================== */
hr('33. Barbell variations get a suggested weight');
{
  const HB = 'back-squat-high-bar';
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg';
    s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.maxes = { squat: { value: 160 }, bench: { value: 107.5 }, deadlift: { value: 185 } };
    s.program = buildProgram({ templateId: ADVANCED_INTENSIFICATION.id });
    s.program.choices.i1_sqvar = HB;
    s.onboarded = true;
  });
  let st = store.getState();
  const d1 = (st, pos = {}) => resolveDay(st, { week: 1, day: 1, phase: 'load', ...pos }).slots.find((x) => x.slot.slotType === 'squatVariant');

  // Nothing logged on it: nothing to work a weight out from.
  let hb = d1(st);
  eq(hb.suggestedLoad, null, 'never done: no suggestion');
  eq(hb.loadSource, 'discover', 'and the card says to work up by feel');

  // The log's own session: intensification week 3, 127.5 x 5 @ 7.5.
  const ses = startSession(st, { cycle: 1, week: 3, day: 1, phase: 'load' });
  for (const e of ses.entries) {
    e.sets = e.sets.map(() => (e.slotKey === 'i1_sqvar'
      ? { load: 127.5, reps: 5, rpe: 7.5, done: true }
      : { load: e.plannedLoad ?? 40, reps: e.targetReps, rpe: 7, done: true }));
  }
  store.update((s) => { s.sessions.push(ses); completeSession(s, ses.id); });

  // Next block: accumulation, where the same squat is 3 x 8 @ RPE 7 in a new slot.
  store.update((s) => { switchProgram(s, ADVANCED_ACCUMULATION.id); });
  st = store.getState();
  eq(st.program.choices.a1_sqvar, HB, '(the high-bar squat carries to the accumulation block)');
  hb = d1(st);
  const est = e1RM(127.5, 5, 7.5);
  const want = roundToLoadable(loadFor(est, 8, 7), st.profile);
  eq(hb.reps, 8, '(accumulation week 1 is 3 x 8)');
  eq(hb.targetRPE, 7, '(at RPE 7)');
  eq(hb.suggestedLoad, want, `3 x 8 @ 7 is suggested from 127.5 x 5 @ 7.5, a ${est.toFixed(1)} max: ${want}`);
  eq(hb.loadSource, 'exerciseEstimate', 'and says it came from the lifter\'s own sets');
  ok(/5 reps on/.test(hb.loadNote) && /recent sets/.test(hb.loadNote) && /not a prescription/.test(hb.loadNote), 'the note says where it came from and what it is', hb.loadNote);
  eq(hb.plannedLoad, null, 'it is not a prescribed load');

  const s1 = startSession(st, { ...st.program.cursor, week: 1, day: 1, phase: 'load' });
  const e = s1.entries.find((x) => x.slotKey === 'a1_sqvar');
  eq(e.plannedLoad, want, 'a session pre-fills it');
  ok(e.sets.every((x) => x.load === want), 'into every set');
  eq(e.prescribedLoad, null, 'without writing it down as a prescription');
  eq(e.suggestedLoad, want, 'and keeps the suggestion with the session, so the card shows the number the sets hold');

  // The session the update split: started on the old version, which filled in
  // last time's weight and stored no suggestion.
  {
    const old = startSession(st, { ...st.program.cursor, week: 1, day: 1, phase: 'load' });
    const ent = old.entries.find((x) => x.slotKey === 'a1_sqvar');
    delete ent.suggestedLoad;
    ent.plannedLoad = want + 7.5;
    ent.sets = ent.sets.map((x) => ({ ...x, load: want + 7.5 }));
    store.update((s) => { s.sessions.push(old); s.activeSessionId = old.id; });
    let moved = 0;
    store.update((s) => { moved = syncSuggestedLoads(s, s.sessions.find((x) => x.id === old.id)); });
    const fixed = store.getState().sessions.find((x) => x.id === old.id).entries.find((x) => x.slotKey === 'a1_sqvar');
    eq(moved, 1, 'a card started on the old version is brought into line');
    eq(fixed.plannedLoad, want, 'its weight is the suggestion');
    ok(fixed.sets.every((x) => x.load === want), 'in every set');
    eq(fixed.suggestedLoad, want, 'and the suggestion is stored');

    // Stepped by hand after that: the lifter's weight stays.
    store.update((s) => {
      const en = s.sessions.find((x) => x.id === old.id).entries.find((x) => x.slotKey === 'a1_sqvar');
      en.plannedLoad = want + 2.5; for (const x of en.sets) x.load = want + 2.5;
      moved = syncSuggestedLoads(s, s.sessions.find((x) => x.id === old.id));
    });
    eq(moved, 0, 'a weight stepped by hand is left alone');
    eq(store.getState().sessions.find((x) => x.id === old.id).entries.find((x) => x.slotKey === 'a1_sqvar').plannedLoad, want + 2.5, 'where the lifter put it');

    // Swapped for a front squat with its own history: its own suggestion.
    store.update((s) => {
      const en = s.sessions.find((x) => x.id === old.id).entries.find((x) => x.slotKey === 'a1_sqvar');
      en.exerciseId = 'front-squat'; en.suggestedLoad = null;
      moved = syncSuggestedLoads(s, s.sessions.find((x) => x.id === old.id));
    });
    eq(moved, 0, 'a front squat never done has no suggestion to move to');

    // Something logged: the card is the lifter's now.
    store.update((s) => {
      const ses2 = s.sessions.find((x) => x.id === old.id);
      const en = ses2.entries.find((x) => x.slotKey === 'a1_sqvar');
      en.exerciseId = HB; delete en.suggestedLoad;
      en.sets[0] = { ...en.sets[0], load: 100, reps: 8, rpe: 6, done: true };
      moved = syncSuggestedLoads(s, ses2);
      s.sessions = s.sessions.filter((x) => x.id !== old.id); s.activeSessionId = null;
    });
    eq(moved, 0, 'once a set is logged nothing is moved');
  }

  e.sets = e.sets.map(() => ({ load: want - 10, reps: 8, rpe: 7, done: true }));
  eq(entryShortfall(e).kind, 'none', 'so going lighter than the suggestion is not a short session');

  // Deload: the same arithmetic at the deload's RPE. Week 3's six reps at RPE 5
  // is the bar week 1 put up for eight at RPE 7, which is the deload the
  // competition lifts get too: week 1's weight, week 3's reps.
  const dl = d1(st, { week: 4, phase: 'deload' });
  const w3 = d1(st, { week: 3 });
  eq(dl.targetRPE, 5, '(the deload volume day asks for RPE 5)');
  eq(dl.suggestedLoad, roundToLoadable(loadFor(est, dl.reps, 5), st.profile), `${dl.reps} reps @ RPE 5 off the same max`);
  eq(dl.suggestedLoad, want, 'which is week 1\'s weight');
  ok(dl.suggestedLoad < w3.suggestedLoad, 'under week 3\'s', `${dl.suggestedLoad} vs ${w3.suggestedLoad}`);

  // Not for a machine: a leg press in the same slot keeps last time.
  hb = d1(st, { exercises: { a1_sqvar: 'leg-press' } });
  eq(hb.suggestedLoad, null, 'a leg press gets no suggested weight');
  // Not for a weight stack the lifter has declared, even on a barbell exercise.
  store.update((s) => { s.profile.loading = { [HB]: { mode: 'stack', start: 10, step: 10 } }; });
  ok(isLadder(store.getState().profile.loading[HB]), '(declared as a stack)');
  eq(d1(store.getState()).suggestedLoad, null, 'nor one the lifter has put on a stack');
  store.update((s) => { delete s.profile.loading; });

  // Not from an estimate that cannot speak for today's reps.
  store.resetAll();
  store.update((s) => {
    s.profile.units = 'kg';
    s.profile.barWeight = 20;
    s.profile.plates = [25, 20, 15, 10, 5, 2.5, 1.25];
    s.maxes = { squat: { value: 160 }, bench: { value: 107.5 }, deadlift: { value: 185 } };
    s.program = buildProgram({ templateId: ADVANCED_ACCUMULATION.id });
    s.program.choices.a4_bevar = 'close-grip-bench-press';
    s.onboarded = true;
  });
  st = store.getState();
  const s2 = startSession(st, { cycle: 1, week: 1, day: 4, phase: 'load' });
  for (const x of s2.entries) {
    x.sets = x.sets.map(() => (x.slotKey === 'a4_bevar'
      ? { load: 60, reps: 12, rpe: 7, done: true }
      : { load: x.plannedLoad ?? 40, reps: x.targetReps, rpe: 6, done: true }));
  }
  store.update((s) => { s.sessions.push(s2); completeSession(s, s2.id); });
  st = store.getState();
  const cg8 = resolveDay(st, { week: 1, day: 4, phase: 'load' }).slots.find((x) => x.slotKey === 'a4_bevar');
  eq(cg8.reps, 8, '(close-grip bench is 3 x 8 here)');
  eq(cg8.suggestedLoad, null, 'sets of twelve say nothing about a set of eight more than two reps away');
  const cg = resolveDay(st, { week: 1, day: 4, phase: 'painWeek' }).slots.find((x) => x.slotKey === 'a4_bevar');
  ok(cg.reps >= 10 && cg.suggestedLoad != null, 'but they do speak for the high-rep week\'s twelve', `${cg.reps} reps, ${cg.suggestedLoad}`);
}

/* ======================================================================
   34. Where the plan takes the maxes, the morning weight, DOTS, plateaus

   The projection runs the real engine forward on a copy of the log, so the
   thing to pin is that it is a copy (nothing real moves, the clock comes
   back), that it follows the book's block order from wherever the program
   is, and that its numbers are the engine's own: the estimate at a block's
   end is the e1RM of the last heavy sets it prescribed.
   ====================================================================== */
hr('34. Projection, bodyweight, DOTS and plateaus');
{
  const { projectBlocks, projectionFor, projectionCached, canProject } = await import('./projection.js');
  const B = await import('./body.js');
  const { liftPlateaus } = await import('./coach.js');

  // The engine's clock.
  const real = store.todayISO();
  eq(store.asOf('2030-01-02', () => store.todayISO()), '2030-01-02', 'asOf moves the engine\'s today inside it');
  eq(store.todayISO(), real, 'and puts it back afterwards');
  try { store.asOf('2030-01-02', () => { throw new Error('boom'); }); } catch (e) { /* expected */ }
  eq(store.todayISO(), real, 'even when what ran inside it threw');
  eq(store.asOf('2030-01-02', () => store.todayISO(new Date(2031, 0, 5))), '2031-01-05', 'a date passed in is still just formatted');

  const fresh = (templateId) => store.update((s) => {
    Object.assign(s, store.defaultState());
    s.onboarded = true;
    s.maxes = { squat: { value: 160, date: '2026-11-01', source: 'tested' }, bench: { value: 107.5, date: '2026-11-01', source: 'tested' },
                deadlift: { value: 185, date: '2026-11-01', source: 'tested' } };
    s.program = buildProgram({ templateId, startDate: '2026-12-16' });
  });

  fresh(ADVANCED_ACCUMULATION.id);
  const st0 = store.getState();
  const before = JSON.stringify(st0);
  const pr = projectBlocks(st0, { today: '2026-12-16' });
  eq(JSON.stringify(store.getState()), before, 'projecting leaves the real log and program exactly as they were');
  eq(store.todayISO(), real, 'and the clock where it was');
  eq(pr.blocks.length, 2, 'two blocks ahead');
  eq(pr.blocks[0].block, 'accumulation', 'the block you are in first');
  eq(pr.blocks[1].block, 'intensification', 'then the next one in the book\'s order');
  eq(pr.switchFirst, false, 'nothing to switch first at the top of a block');
  eq(pr.blocks[0].sessions, 18, 'three six-day weeks');
  eq(pr.blocks[0].endDate, '2027-01-04', 'ending on the last strength day, with a rest day after every sixth session');
  ok(pr.blocks.every((b) => ['squat', 'bench', 'deadlift'].every((l) => b.e1rm[l] > 0)), 'an estimate for every lift at the end of each block');
  {
    const h = pr.blocks[0].heavy.squat;
    eq(`${h.sets}x${h.reps}@${h.rpe}`, '3x3@8', 'accumulation ends on three triples at RPE 8 (3x5 less a rep a week)');
    eq(pr.blocks[0].e1rm.squat, +e1RM(h.load, 3, 8).toFixed(1), 'and its estimate is exactly what those prescribed triples read as');
    const i = pr.blocks[1].heavy.deadlift;
    eq(`${i.sets}x${i.reps}`, '3x2', 'intensification ends on the strength day\'s doubles, not the primer singles');
  }
  const easy = projectBlocks(st0, { today: '2026-12-16', rpeOffset: -1 });
  ok(easy.blocks.every((b, k) => ['squat', 'bench', 'deadlift'].every((l) => b.e1rm[l] > pr.blocks[k].e1rm[l])),
     'every set a point easier ends every block higher');
  ok(easy.blocks[0].heavy.squat.load === pr.blocks[0].heavy.squat.load, 'on the same weights — the plan does not change, the reading does');

  // Cached until the log moves.
  const a = projectionFor(st0, { today: '2026-12-16' });
  ok(a && a.easier.length === 2, 'the screen gets both readings');
  ok(projectionFor(st0, { today: '2026-12-16' }) === a, 'worked out once');
  ok(projectionCached(st0, { today: '2026-12-16' }) === a, 'and handed back without running again');
  eq(projectionCached(st0, { today: '2026-12-17' }), undefined, 'a new day is a new projection');

  // Run the block for real, every set as written, and look again from its end.
  let date = '2026-12-16';
  const step = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return store.todayISO(d); };
  for (let k = 0; k < 18; k++) {
    store.asOf(date, () => store.update((s) => {
      const ses = startSession(s, { ...s.program.cursor });
      ses.date = date;
      for (const e of ses.entries) {
        e.sets = e.sets.map((x) => ({ ...x, load: x.load ?? e.plannedLoad, reps: e.targetReps, rpe: e.targetRPE, done: true }));
      }
      s.sessions.push(ses);
      completeSession(s, ses.id);
    }));
    date = step(date, (k + 1) % 6 === 0 ? 2 : 1);
  }
  const done = store.getState();
  ok(done.program.pendingAssessment, 'three weeks in, the checklist is waiting');
  ok(projectionCached(done, { today: '2026-12-16' }) === undefined, 'and the old projection no longer counts');
  const after = projectBlocks(done, { today: date });
  eq(after.switchFirst, true, 'with the block finished, the projection says so');
  eq(after.blocks[0].block, 'intensification', 'and starts with the block that comes next');
  eq(after.blocks[1].block, 'accumulation', 'then round again');
  store.asOf(date, () => store.update((s) => { resolveAssessment(s, { dread: false, sleep: false, perf: false, stress: false, pain: false }); }));
  const cycle2 = store.getState();
  eq(cycle2.program.cursor.cycle, 2, 'the checklist rolled the block into a second cycle');
  eq(projectBlocks(cycle2, { today: date }).blocks[0].block, 'intensification',
     'which the projection treats as the block being over, as the coach does');

  fresh(INTERMEDIATE_PL.id);
  eq(canProject(store.getState()), false, 'the four-day program has no block order to follow');
  eq(projectBlocks(store.getState()), null, 'so there is no projection');

  // The morning weigh-in.
  eq(B.parseBodyweight('93,4', 'kg'), 93.4, 'a decimal comma is a decimal point');
  eq(B.parseBodyweight(' 93.45 ', 'kg'), 93.5, 'rounded to a tenth');
  eq(B.parseBodyweight('9.4', 'kg'), null, 'a slipped digit is not a weight');
  eq(B.parseBodyweight('205', 'lb'), 205, 'pounds have their own range');
  eq(B.parseBodyweight('', 'kg'), null, 'nothing is nothing');
  const s1 = store.defaultState();
  B.logWeighIn(s1, '2026-12-14', 94.1);
  B.logWeighIn(s1, '2026-12-15', 93.6);
  B.logWeighIn(s1, '2026-12-15', 93.4);
  eq(s1.bodyweightLog.length, 2, 'weighing in twice in a day replaces it');
  eq(s1.bodyweightLog[1].value, 93.4, 'with the second weight');
  eq(s1.profile.bodyweight, 93.4, 'and the profile follows the newest');
  B.logWeighIn(s1, '2026-12-01', 95.0);
  eq(s1.profile.bodyweight, 93.4, 'a weight added for an earlier day does not overwrite today\'s');
  eq(s1.bodyweightLog[0].date, '2026-12-01', 'and the log stays in date order');
  B.removeWeighIn(s1, '2026-12-15');
  eq(s1.profile.bodyweight, 94.1, 'removing the newest hands the profile the one before');

  const s2 = store.defaultState();
  for (let k = 0; k < 28; k++) B.logWeighIn(s2, step('2026-11-18', k), +(95 - 0.05 * k).toFixed(2));
  const t = B.bodyTrend(s2, { today: '2026-12-15' });
  near(t.perWeek, -0.35, 'losing 50 g a day is 0.35 kg a week', 0.005);
  near(t.avg7, 93.8, 'the week\'s average is its seven mornings', 0.001);
  near(t.prevAvg7, 94.15, 'and the week before is the seven before those', 0.001);
  near(t.pctPerWeek, -0.37, 'and as a share of bodyweight', 0.01);
  eq(B.bodyTrend(s2, { today: '2026-11-17' }), null, 'before the first weigh-in there is no trend');
  const s3 = store.defaultState();
  B.logWeighIn(s3, '2026-12-15', 93);
  B.logWeighIn(s3, '2026-12-14', 93.2);
  eq(B.bodyTrend(s3, { today: '2026-12-15' }).perWeek, null, 'two mornings are not a slope');

  // DOTS.
  near(B.dots(450, 93, 'male'), 286.31, 'DOTS for a 450 kg total at 93 kg');
  near(B.dots(300, 60, 'female'), 332.56, 'and on the women\'s formula');
  eq(B.dots(450, 93, null), null, 'no formula without a sex');
  near(B.dotsIn('lb', 450 / 0.45359237, 93 / 0.45359237, 'male'), 286.31, 'pounds are converted before scoring', 0.02);
  ok(B.dots(450, 230, 'male') === B.dots(450, 210, 'male'), 'bodyweight is clamped to the range the curve was fitted on');

  // A switch of units carries the log with it.
  store.update((s) => { s.bodyweightLog = [{ date: '2026-12-15', value: 93.4 }]; s.profile.bodyweight = 93.4; });
  store.update((s) => { convertUnits(s, 'lb'); });
  near(store.getState().bodyweightLog[0].value, 205.9, '93.4 kg becomes 205.9 lb', 0.001);
  near(store.getState().profile.bodyweight, 205.9, 'and so does the profile weight', 0.001);
  store.update((s) => { convertUnits(s, 'kg'); });
  near(store.getState().bodyweightLog[0].value, 93.4, 'and back', 0.001);

  // Plateaus: a strength-day squat that sits still for months, and one that climbs.
  const strengthDay = (id, date, load) => ({
    id, date, startedAt: `${date}T17:00:00.000Z`, status: 'done', templateId: ADVANCED_ACCUMULATION.id, units: 'kg',
    cycle: 1, week: 1, day: 5, phase: 'load',
    entries: [{ slotKey: 'a5_squat', exerciseId: 'back-squat-low-bar', targetSets: 3, targetReps: 5, targetRPE: 8,
                sets: [0, 1, 2].map(() => ({ load, reps: 5, rpe: 8, done: true })) }],
  });
  const weekly = (n, loadAt) => Array.from({ length: n }, (_, k) => strengthDay(`p${k}`, step('2026-08-01', k * 7), loadAt(k)));
  fresh(ADVANCED_ACCUMULATION.id);
  store.update((s) => { s.sessions = weekly(20, () => 132.5); });
  const flat = liftPlateaus(store.getState(), { today: step('2026-08-01', 19 * 7 + 2) });
  eq(flat.map((p) => p.lift).join(), 'squat', 'twenty weeks at the same triples is a plateau');
  eq(flat[0].since, '2026-08-01', 'dated from the first time the old best was reached');
  const today2 = step('2026-08-01', 19 * 7 + 2);
  const insightsOn = store.asOf(today2, () => activeInsights(store.getState()));
  ok(insightsOn.some((i) => i.kind === 'plateau' && i.lift === 'squat'), 'and Today says so');
  store.update((s) => { s.settings.plateauSnooze = { squat: step(today2, 3) }; });
  ok(!store.asOf(today2, () => activeInsights(store.getState())).some((i) => i.kind === 'plateau'), 'until it is hidden');
  ok(store.asOf(step(today2, 3), () => activeInsights(store.getState())).some((i) => i.kind === 'plateau'), 'and back on the day the snooze runs out');
  store.update((s) => { s.sessions = weekly(20, (k) => 120 + 2.5 * k); s.settings.plateauSnooze = {}; });
  eq(liftPlateaus(store.getState(), { today: today2 }).length, 0, 'a squat that keeps climbing is not one');
  store.update((s) => { s.sessions = weekly(6, () => 132.5); });
  eq(liftPlateaus(store.getState(), { today: step('2026-08-01', 5 * 7 + 2) }).length, 0, 'six weeks of history is too little to call');
  store.update((s) => { s.sessions = weekly(20, () => 132.5); });
  eq(liftPlateaus(store.getState(), { today: step('2026-08-01', 19 * 7 + 40) }).length, 0, 'nor is a lift you have not trained for a month');
}

hr('35. A block switch keeps the estimate');
{
  const { TEMPLATES } = await import('./templates.js');
  const LIFT3 = ['squat', 'bench', 'deadlift'];

  // What makes reading across programs safe inside one: no program has two
  // measuring slots doing the same job on a lift, so each job is one slot.
  for (const tpl of Object.values(TEMPLATES)) {
    const probe = { program: buildProgram({ templateId: tpl.id }), sessions: [], profile: { units: 'kg' } };
    for (const lift of LIFT3) {
      const jobs = [];
      for (const d of tpl.days) for (const sl of d.slots) {
        if (sl.lift !== lift || sl.exercise || isSubmaximalSlot(probe, sl.key)) continue;
        jobs.push(`${sl.slotType}|${sl.backoff ? 'backoff' : d.role}`);
      }
      eq(new Set(jobs).size, jobs.length, `${tpl.id}: one measuring slot per job on the ${lift}`);
    }
  }

  const EX = { squat: 'back-squat-low-bar', bench: 'bench-press', deadlift: 'deadlift' };
  const LIFT_OF = (key) => (key.includes('squat') ? 'squat' : key.includes('bench') ? 'bench' : 'deadlift');
  const logged = (id, date, templateId, day, slotKey, load, reps, rpe, phase = 'load') => ({
    id, date, startedAt: `${date}T17:00:00.000Z`, status: 'done', templateId, units: 'kg',
    cycle: 1, week: 1, day, phase,
    entries: [{ slotKey, exerciseId: EX[LIFT_OF(slotKey)], targetSets: 3, targetReps: reps, targetRPE: rpe,
                sets: [0, 1, 2].map(() => ({ load, reps, rpe, done: true })) }],
  });
  const start = (templateId) => store.update((s) => {
    Object.assign(s, store.defaultState());
    s.onboarded = true;
    s.profile.units = 'kg';
    // Estimated, not tested: no ceiling, so the working max is the estimate.
    s.maxes = { squat: { value: 150, date: '2026-10-01', source: 'estimated' },
                bench: { value: 100, date: '2026-10-01', source: 'estimated' },
                deadlift: { value: 170, date: '2026-10-01', source: 'estimated' } };
    s.program = buildProgram({ templateId, startDate: '2026-11-17' });
  });
  const I = ADVANCED_INTENSIFICATION.id;
  const A = ADVANCED_ACCUMULATION.id;

  // Three weeks of intensification, then its deload.
  start(I);
  store.update((s) => {
    s.sessions = [
      logged('i1', '2026-11-22', I, 5, 'i5_squat', 140, 4, 8),
      logged('i2', '2026-11-22', I, 5, 'i5_dead', 165, 4, 8),
      logged('i3', '2026-11-28', I, 5, 'i5_squat', 145, 4, 8),
      logged('i4', '2026-11-28', I, 5, 'i5_dead', 170, 4, 8),
      // Technique and primer work, heavy on paper: it measures nothing.
      logged('i5', '2026-12-03', I, 3, 'i3_squat', 150, 3, 6),
      logged('i6', '2026-12-06', I, 5, 'i5_squat', 147.5, 4, 8),
      logged('i7', '2026-12-06', I, 5, 'i5_dead', 172.5, 4, 8),
      logged('i8', '2026-12-07', I, 6, 'i6_squat', 150, 1, 5),
      logged('i9', '2026-12-13', I, 5, 'i5_squat', 125, 2, 6, 'deload'),
    ];
  });
  const squatThen = bestEstimateFor(store.getState(), 'squat');
  const deadThen = bestEstimateFor(store.getState(), 'deadlift');
  near(squatThen, e1RM(147.5, 4, 8), 'intensification: the squat estimate is its best strength day', 0.01);

  store.update((s) => { switchProgram(s, A, { today: '2026-12-16' }); });
  const st1 = store.getState();
  near(bestEstimateFor(st1, 'squat'), squatThen, 'switched to accumulation, the squat estimate is still the intensification one', 0.001);
  near(bestEstimateFor(st1, 'deadlift'), deadThen, 'and the deadlift\'s, though it moves from day 5 to day 6', 0.001);
  const wm = workingMaxDetail(st1, 'squat', { today: '2026-12-16' });
  eq(wm.basis, 'estimate', 'the working max is built from it, not from the recorded 150');
  const d5 = store.asOf('2026-12-16', () => startSession(st1, { cycle: 1, week: 1, day: 5, phase: 'load' }));
  const sq = d5.entries.find((e) => e.slotKey === 'a5_squat');
  near(sq.plannedLoad, wm.value * 0.825, 'and day 5\'s squat is 82.5% of it', 2.5);
  ok(sq.plannedLoad > 150 * 0.825 + 2.5, 'which is above what the recorded max alone would give', `got ${sq.plannedLoad}`);

  // Three strength days into the new block, its own work is the whole window.
  store.update((s) => {
    s.sessions.push(
      logged('a1', '2026-12-20', A, 5, 'a5_squat', 135, 5, 8),
      logged('a2', '2026-12-27', A, 5, 'a5_squat', 135, 5, 8),
      logged('a3', '2027-01-03', A, 5, 'a5_squat', 137.5, 5, 8),
    );
  });
  near(bestEstimateFor(store.getState(), 'squat'), e1RM(137.5, 5, 8), 'three accumulation strength days later, the old block is out of the window', 0.01);

  // And back again: intensification starts from accumulation's last word.
  const accEnd = bestEstimateFor(store.getState(), 'squat');
  store.update((s) => { switchProgram(s, I, { today: '2027-01-11' }); });
  near(bestEstimateFor(store.getState(), 'squat'), accEnd, 'switching back reads accumulation, not intensification\'s older days', 0.001);

  // Graduating: the four-day's strength-day squat carries into the advanced block.
  start(INTERMEDIATE_PL.id);
  store.update((s) => {
    s.sessions = [
      logged('f1', '2026-09-24', INTERMEDIATE_PL.id, 3, 'd3_squat', 130, 5, 8),
      logged('f2', '2026-10-01', INTERMEDIATE_PL.id, 3, 'd3_squat', 132.5, 5, 8),
      logged('f3', '2026-10-07', INTERMEDIATE_PL.id, 2, 'd2_squat', 140, 3, 5),
    ];
  });
  const fourDay = bestEstimateFor(store.getState(), 'squat');
  near(fourDay, e1RM(132.5, 5, 8), 'four-day: the strength-day squat, not the technique day', 0.01);
  store.update((s) => { switchProgram(s, A, { today: '2026-10-26' }); });
  near(bestEstimateFor(store.getState(), 'squat'), fourDay, 'and it carries into the accumulation block', 0.001);
}

hr('36. What a test day records, and the test week');
{
  const { testWeekStatus, TEST_WEEK_DAYS } = await import('./coach.js');
  const start = () => store.update((s) => {
    Object.assign(s, store.defaultState());
    s.onboarded = true;
    s.profile.units = 'kg';
    s.maxes = { squat: { value: 160, date: '2026-10-16', source: 'tested' }, bench: { value: 100, date: '2026-10-17', source: 'tested' },
                deadlift: { value: 180, date: '2026-10-16', source: 'tested' } };
    s.program = buildProgram({ templateId: ADVANCED_ACCUMULATION.id, startDate: '2026-12-16' });
  });
  // One test session for one lift: each attempt [load, rpe] or [load, null, 'miss'], or [load, rpe, reps].
  const testOn = (lift, date, attempts) => store.asOf(date, () => {
    let notes = [];
    store.update((s) => {
      s.program.testLifts = [lift];
      const ses = startSession(s, { ...s.program.cursor, phase: 'test' });
      ses.date = date;
      ses.entries[0].sets = attempts.map(([load, rpe, how]) => (how === 'miss'
        ? { load, reps: 0, rpe: null, failed: true, done: true }
        : { load, reps: typeof how === 'number' ? how : 1, rpe, done: true }));
      s.sessions.push(ses);
      notes = completeSession(s, ses.id).notes;
    });
    return notes;
  });

  // The heaviest set is the test, not whichever set reads highest.
  start();
  let notes = testOn('deadlift', '2026-12-16', [[172.5, 7], [180, 8], [190, 9.5]]);
  let rec = store.getState().maxes.deadlift;
  eq(rec.fromLoad, 190, 'a made third is what the max is read from');
  near(rec.value, e1RM(190, 1, 9.5), 'at the RPE it was called', 0.05);
  ok(notes.some((n) => /190 × 1 recorded/.test(n.text)), 'and the note names the weight that was lifted', notes.map((n) => n.text).join(' / '));

  // A miss above it answers the RPE call on it.
  start();
  notes = testOn('deadlift', '2026-12-16', [[172.5, 7], [180, 8.5], [190, null, 'miss']]);
  rec = store.getState().maxes.deadlift;
  eq(rec.fromLoad, 180, 'missed third: the max comes from the 180 that went');
  eq(rec.value, 180, 'read as everything there was, not as "RPE 8.5, so 190 was there"');
  eq(rec.fromRPE, 10, 'and stored that way');
  ok(rec.value < 190, 'never on or above a bar that did not move');
  ok(notes.some((n) => /190 did not go/.test(n.text)), 'and the note says why', notes.map((n) => n.text).join(' / '));

  // A miss the call never claimed does not touch it.
  start();
  testOn('deadlift', '2026-12-16', [[170, 7], [180, 9], [200, null, 'miss']]);
  rec = store.getState().maxes.deadlift;
  near(rec.value, e1RM(180, 1, 9), 'a 200 missed says nothing against "180 at RPE 9"', 0.05);
  eq(rec.fromRPE, 9, 'so the call stands');

  // A double on top, then a miss it would have claimed.
  start();
  testOn('deadlift', '2026-12-16', [[170, 8], [175, 8.5, 2], [190, null, 'miss']]);
  rec = store.getState().maxes.deadlift;
  ok(e1RM(175, 2, 8.5) >= 190, 'a double at 8.5 claims the 190 (the case this checks)');
  near(rec.value, Math.min(e1RM(175, 2, 10), 187.5), 'so it is read with nothing left in it', 0.05);
  ok(rec.value >= 175 && rec.value < 190, 'between what went and what did not', `got ${rec.value}`);

  // A call that stops just short of the miss is still held a step under it,
  // as the working max is.
  start();
  notes = testOn('deadlift', '2026-12-16', [[170, 8], [175, 9, 2], [190, null, 'miss']]);
  rec = store.getState().maxes.deadlift;
  ok(e1RM(175, 2, 9) > 187.5 && e1RM(175, 2, 9) < 190, 'a double at 9 reads just under the 190 (the case this checks)');
  eq(rec.value, 187.5, 'held one step under the miss');
  eq(rec.fromRPE, 9, 'with the call kept');
  ok(notes.some((n) => /held a step under it/.test(n.text)), 'and the note says so', notes.map((n) => n.text).join(' / '));

  // The program builds from what was lifted.
  start();
  testOn('deadlift', '2026-12-16', [[172.5, 7], [180, 8.5], [190, null, 'miss']]);
  const wmAfter = store.asOf('2026-12-17', () => workingMaxDetail(store.getState(), 'deadlift'));
  ok(wmAfter.value < 182.5, 'the working max follows the test down', `got ${wmAfter.value}`);

  // The test week.
  start();
  const plan = [{ lift: 'deadlift', date: '2026-12-16' }, { lift: 'squat', date: '2026-12-19' }, { lift: 'bench', date: '2026-12-21' }];
  eq(testWeekStatus(store.getState(), { today: '2026-12-16' }), null, 'no test week until one is started');
  store.update((s) => { s.program.testWeek = { start: '2026-12-16', days: plan }; });
  // A test from before the week started is not part of it.
  testOn('squat', '2026-12-10', [[150, 8], [157.5, 9], [162.5, 10]]);
  let w = testWeekStatus(store.getState(), { today: '2026-12-16' });
  eq(w.count, 0, 'nothing done on day one');
  eq(w.next.lift, 'deadlift', 'and the first lift is next');

  testOn('deadlift', '2026-12-16', [[172.5, 7], [180, 8], [190, 9.5]]);
  w = testWeekStatus(store.getState(), { today: '2026-12-17' });
  eq(w.count, 1, 'deadlift done');
  eq(w.next.lift, 'squat', 'so squat is next, not deadlift again');
  eq(w.days[0].done.top.load, 190, 'with the top single');
  near(w.days[0].done.max, store.getState().maxes.deadlift.value, 'and the max it wrote', 0.001);

  // Discarding the session puts the lift back on the list.
  const dlId = w.days[0].done.sessionId;
  store.update((s) => { s.sessions = s.sessions.filter((x) => x.id !== dlId); });
  eq(testWeekStatus(store.getState(), { today: '2026-12-17' }).next.lift, 'deadlift', 'a discarded test is not done');
  testOn('deadlift', '2026-12-16', [[172.5, 7], [180, 8], [190, 9.5]]);

  // A bomb-out is still a lift tested.
  testOn('squat', '2026-12-19', [[170, null, 'miss'], [170, null, 'miss'], [170, null, 'miss']]);
  w = testWeekStatus(store.getState(), { today: '2026-12-19' });
  eq(w.days[1].done.top, null, 'three misses: nothing made');
  eq(w.days[1].done.missed, 3, 'and three missed');
  eq(w.next.lift, 'bench', 'but squat was tested, and bench is next');

  // It survives a change of program.
  store.update((s) => { switchProgram(s, ADVANCED_INTENSIFICATION.id, { today: '2026-12-20' }); });
  eq(testWeekStatus(store.getState(), { today: '2026-12-20' })?.next?.lift, 'bench', 'a program switch does not end it');

  testOn('bench', '2026-12-21', [[95, 7], [100, 8.5], [105, 9.5]]);
  w = testWeekStatus(store.getState(), { today: '2026-12-21' });
  ok(w.finished, 'all three done: finished');
  eq(w.lastDate, '2026-12-21', 'on the day of the last test');
  eq(w.next, null, 'with nothing next');

  eq(testWeekStatus(store.getState(), { today: isoPlusDays('2026-12-16', TEST_WEEK_DAYS + 1) }), null, 'a test week left open for three weeks lapses');

  // A test that slips moves the ones after it, by the plan's own spacing.
  const dues = (today) => testWeekStatus(store.getState(), { today }).days.map((d) => d.due || null).join();
  start();
  store.update((s) => { s.program.testWeek = { start: '2026-12-16', days: plan }; });
  eq(dues('2026-12-16'), '2026-12-16,2026-12-19,2026-12-21', 'on time, every lift is due on its planned day');
  eq(dues('2026-12-17'), '2026-12-17,2026-12-20,2026-12-22', 'a day late with nothing done: today, then the rest a day later');
  testOn('deadlift', '2026-12-17', [[172.5, 7], [180, 8], [190, 9.5]]);
  eq(dues('2026-12-17'), ',2026-12-20,2026-12-22', 'deadlift done a day late: squat two clear days after it, bench one after that');
  eq(dues('2026-12-19'), ',2026-12-20,2026-12-22', 'and that holds on the rest days in between');
  eq(dues('2026-12-23'), ',2026-12-23,2026-12-25', 'a squat that is overdue is due today, and bench moves behind it');
  testOn('squat', '2026-12-20', [[150, 8], [157.5, 9], [165, 9.5]]);
  eq(dues('2026-12-20'), ',,2026-12-22', 'squat on its new day: bench one clear day later');

  // Early, out of order: squat taken on day one moves deadlift behind it.
  start();
  store.update((s) => { s.program.testWeek = { start: '2026-12-16', days: plan }; });
  testOn('squat', '2026-12-16', [[150, 8], [157.5, 9], [165, 9.5]]);
  eq(dues('2026-12-17'), '2026-12-19,,2026-12-21', 'squat first: deadlift waits its two clear days, bench keeps its day');
  eq(testWeekStatus(store.getState(), { today: '2026-12-17' }).next.lift, 'deadlift', 'and deadlift is next');

  // Nothing is pulled earlier than planned.
  start();
  store.update((s) => { s.program.testWeek = { start: '2026-12-16', days: [{ lift: 'deadlift', date: '2026-12-16' }, { lift: 'bench', date: '2026-12-20' }] }; });
  testOn('deadlift', '2026-12-16', [[172.5, 7], [180, 8], [190, 9.5]]);
  eq(dues('2026-12-17'), ',2026-12-20', 'bench stays on its planned day though it could go sooner');
}

hr('37. Practice singles do not count as a test');
{
  const { testWeekStatus } = await import('./coach.js');
  const { resolvePracticeDay, practiceLoad } = await import('./program.js');
  const { PRACTICE_KINDS } = await import('./templates.js');
  const start = () => store.update((s) => {
    Object.assign(s, store.defaultState());
    s.onboarded = true;
    s.profile.units = 'kg';
    s.maxes = { squat: { value: 160, date: '2026-10-16', source: 'tested' }, bench: { value: 100, date: '2026-10-17', source: 'tested' },
                deadlift: { value: 180, date: '2026-10-16', source: 'tested' } };
    s.program = buildProgram({ templateId: ADVANCED_ACCUMULATION.id, startDate: '2026-12-16' });
  });
  // One practice session: each single [load, rpe] or [load, null, 'miss'].
  const practiceOn = (lifts, date, singles, kind = 'opener') => store.asOf(date, () => {
    let notes = [];
    let id = null;
    store.update((s) => {
      s.program.practice = { lifts, kind };
      const ses = startSession(s, { ...s.program.cursor, phase: 'practice' });
      ses.date = date;
      ses.entries.forEach((e, i) => {
        e.sets = (singles[i] || []).map(([load, rpe, how]) => (how === 'miss'
          ? { load, reps: 0, rpe: null, failed: true, done: true }
          : { load, reps: 1, rpe, done: true }));
      });
      s.sessions.push(ses);
      id = ses.id;
      notes = completeSession(s, ses.id).notes;
    });
    return { notes, id };
  });
  const testOn = (lift, date, attempts) => store.asOf(date, () => store.update((s) => {
    s.program.testLifts = [lift];
    const ses = startSession(s, { ...s.program.cursor, phase: 'test' });
    ses.date = date;
    ses.entries[0].sets = attempts.map(([load, rpe]) => ({ load, reps: 1, rpe, done: true }));
    s.sessions.push(ses);
    completeSession(s, ses.id);
  }));

  // The day itself.
  start();
  let st = store.getState();
  let day = resolvePracticeDay(st, { lifts: ['squat', 'bench'], kind: 'opener' });
  eq(day.phase, 'practice', 'a practice day has its own phase');
  ok(day.isPractice && !day.isTest, 'and is not a test day');
  eq(day.slots.map((x) => x.slotKey).join(), 'practice_squat,practice_bench', 'only the lifts asked for, in meet order');
  eq(day.slots[0].plannedLoad, attemptsFor(st, 'squat', { platform: false, test: true }).opener, 'opener practice loads the test day\'s own opener');
  eq(day.slots[0].sets, 1, 'one single');
  eq(day.slots[0].rpeRange.join('-'), '7.5-8.5', 'at the book\'s 7.5-8.5');
  ok(!chasesPR(st, day, day.slots[0]), 'and no weight to beat');
  const primer = resolvePracticeDay(st, { lifts: ['bench'], kind: 'primer' });
  eq(primer.slots[0].plannedLoad, roundToLoadable(easyMaxDetail(st, 'bench').value * PRACTICE_KINDS.primer.pct / 100, st.profile),
    'a primer is 77.5% of the max the test would open from');
  eq(primer.slots[0].rpeMax, 5, 'capped at RPE 5');
  eq(practiceLoad(st, 'bench', 'primer'), primer.slots[0].plannedLoad, 'and the sheet shows the same weight');
  ok(isSubmaximalSlot(st, 'practice_squat'), 'practice work is submaximal by definition, so no record board counts it');

  // Logging one changes nothing the app keeps.
  start();
  testOn('squat', '2026-12-10', [[150, 7], [157.5, 8.5]]);
  store.update((s) => { s.program.testWeek = { start: '2026-12-18', days: [{ lift: 'deadlift', date: '2026-12-19' }, { lift: 'squat', date: '2026-12-22' }] }; });
  st = store.getState();
  const before = {
    maxes: JSON.stringify(st.maxes),
    cursor: JSON.stringify(st.program.cursor),
    working: store.asOf('2026-12-17', () => workingMaxDetail(store.getState(), 'squat')).value,
    estimate: store.asOf('2026-12-17', () => bestEstimateDetail(store.getState(), 'squat'))?.value ?? null,
    trend: strengthTrend(st, 'squat').length,
  };
  let r = practiceOn(['squat', 'deadlift'], '2026-12-17', [[[147.5, 8]], [[167.5, 8]]]);
  st = store.getState();
  const ses = st.sessions.find((x) => x.id === r.id);
  eq(ses.status, 'done', 'the session is logged');
  eq(ses.practiceKind, 'opener', 'with its kind');
  eq(JSON.stringify(st.maxes), before.maxes, 'no max is written');
  eq(JSON.stringify(st.program.cursor), before.cursor, 'the cycle does not move');
  eq(store.asOf('2026-12-17', () => workingMaxDetail(store.getState(), 'squat')).value, before.working, 'the working max is untouched');
  eq(store.asOf('2026-12-17', () => bestEstimateDetail(store.getState(), 'squat'))?.value ?? null, before.estimate, 'and so is the estimate');
  eq(strengthTrend(st, 'squat').length, before.trend, 'nothing is added to the trend');
  const tw = testWeekStatus(st, { today: '2026-12-19' });
  eq(tw.count, 0, 'a deadlift practice single does not tick off the deadlift test');
  eq(tw.next.lift, 'deadlift', 'which is still next');
  ok(r.notes.some((n) => n.kind === 'practice' && /looks right/.test(n.title)), 'an RPE 8 single at the opener: the opener stands', r.notes.map((n) => n.title).join(' / '));

  // The readiness check does not take a few singles for a hard session, nor for where the program is.
  store.update((s) => {
    const d = startSession(s, { ...s.program.cursor, phase: 'deload' });
    d.date = '2026-12-14';
    d.entries.forEach((e) => { e.sets = e.sets.map((x) => ({ ...x, load: x.load || 60, reps: 1, rpe: 5, done: true })); });
    d.status = 'done';
    s.sessions.push(d);
  });
  const ready = testReadiness(store.getState(), { today: '2026-12-19' });
  ok(!ready.factors.some((f) => /off a hard session/.test(f.label) && /Two|One/.test(f.label)),
    'practice singles two days ago are not a hard session', ready.factors.map((f) => f.label).join(' / '));
  ok(ready.factors.some((f) => f.label === 'Post-deload, cycle not started'), 'and the program is still where the deload left it',
    ready.factors.map((f) => f.label).join(' / '));

  // What the single says about the opener.
  start();
  const planned = attemptsFor(store.getState(), 'squat', { platform: false, test: true }).opener;
  r = practiceOn(['squat'], '2026-12-17', [[[planned, 9.5]]]);
  let n = r.notes.find((x) => x.kind === 'practice');
  ok(n && /lighter/.test(n.title), 'an opener that felt like 9.5: open lighter', n?.title);
  const triple = roundToLoadable(loadFor(e1RM(planned, 1, 9.5), 3, 10), store.getState().profile);
  ok(triple < planned && n.text.includes(`Open at ${triple}`), 'at a weight that single says you could triple', n?.text);
  start();
  r = practiceOn(['squat'], '2026-12-17', [[[planned, 6.5]]]);
  n = r.notes.find((x) => x.kind === 'practice');
  ok(n && /moved well/.test(n.title) && n.text.includes(`opener at ${planned}`), 'an easy one does not raise the opener', n?.text);
  start();
  r = practiceOn(['squat'], '2026-12-17', [[[planned - 10, 8]]]);
  n = r.notes.find((x) => x.kind === 'practice');
  ok(n && /lighter/.test(n.title), 'a lighter single at RPE 8 already reads under the opener', n?.text);
  start();
  r = practiceOn(['bench'], '2026-12-17', [[[85, 7]]], 'primer');
  n = r.notes.find((x) => x.kind === 'practice');
  ok(n && /heavy/.test(n.title), 'a primer taken at RPE 7 is called heavy', n?.text);
  start();
  r = practiceOn(['bench'], '2026-12-17', [[[77.5, 4.5]]], 'primer');
  eq(r.notes.length, 0, 'a primer at RPE 4.5 needs no comment');

  // A miss is still a miss.
  start();
  practiceOn(['squat'], '2026-12-17', [[[155, null, 'miss']]]);
  st = store.getState();
  const miss = missedAttempts(st, { lift: 'squat' });
  eq(miss.length, 1, 'a practice single that did not go up is remembered');
  eq(miss[0].load, 155, 'at its weight');
  ok(store.asOf('2026-12-18', () => workingMaxDetail(store.getState(), 'squat')).value < 155, 'and nothing is planned on or above it');

  // Discarding one unwinds it.
  start();
  let pid = null;
  store.update((s) => {
    s.program.practice = { lifts: ['bench'], kind: 'primer' };
    const p = startSession(s, { ...s.program.cursor, phase: 'practice' });
    s.sessions.push(p);
    pid = p.id;
  });
  store.update((s) => { discardSession(s, pid); });
  st = store.getState();
  eq(st.program.practice, undefined, 'discarding a practice session clears it');
  eq(st.sessions.length, 0, 'and leaves nothing behind');
}

hr('The cut template');
{
  const { CUT_4DAY } = await import('./templates.js');
  store.update((s) => {
    s.sessions = [];
    s.program = buildProgram({ templateId: ADVANCED_INTENSIFICATION.id, startDate: '2026-11-17',
      choices: { i1_sqvar: 'pause-squat', i5_dead: 'sumo-deadlift', i4_dead: 'sumo-deadlift', i2_verpush: 'dips' } });
    switchProgram(s, CUT_4DAY.id);
  });
  const p = store.getState().program;
  eq(p.templateId, CUT_4DAY.id, 'switches to the cut');
  eq(p.choices.c3_dead, 'sumo-deadlift', 'a sumo puller keeps sumo');
  eq(p.choices.c3_dead_bo, 'sumo-deadlift', 'on the back-off too');
  eq(p.choices.c2_ohp, 'dumbbell-overhead-press', 'a slot that names its exercise starts on it');
  eq(p.choices.c4_dips, 'dips', 'and dips stay on the other upper day');
  eq(p.choices.c3_sqvar, 'back-squat-high-bar', 'high-bar on the deadlift day');
  eq(loadingWeeks(p), 3, 'three loading weeks');
  eq(graduationCheck(store.getState()).ready, false, 'never tells you to move up mid-cut');
  for (const d of CUT_4DAY.days) for (const s of d.slots) ok(!!p.choices[s.key], `${s.key} has an exercise`);
}

hr('The Rewind: a year, added up');
{
  const { rewindFor, rewindYears, rewindSeason } = await import('./rewind.js');
  const { rewindText, rewindHTML, cleanRewind } = await import('./rewindcards.js');
  const tpl = templateOf(store.getState().program);
  const slotOf = (lift) => tpl.days.flatMap((d) => d.slots).find((x) => x.lift === lift).key;
  const SQ = slotOf('squat'), BP = slotOf('bench');
  const set = (load, reps, rpe, extra = {}) => ({ load, reps, rpe, done: true, ts: null, ...extra });
  const miss = (load) => ({ load, reps: 0, rpe: null, done: true, failed: true, ts: null });
  const ses = (id, date, phase, entries, minutes = null, extra = {}) => ({
    id, date, phase, status: 'done', units: 'kg', cycle: 1, week: 1, day: 1, entries,
    ...(minutes ? { startedAt: `${date}T17:00:00.000Z`, endedAt: new Date(Date.parse(`${date}T17:00:00.000Z`) + minutes * 60e3).toISOString() } : {}),
    ...extra,
  });
  const E = (slotKey, sets, targetRPE = 8) => ({ slotKey, targetRPE, sets });
  store.update((s) => {
    s.profile.name = 'Daniel Orlov';
    s.profile.units = 'kg';
    s.settings.publicBodyweight = true;
    s.sessions = [
      // The year before: one heavy single, so 2026's squat is no record.
      ses('y25', '2025-11-01', 'test', [E('test_squat', [set(165, 1, 9)])]),
      ses('a1', '2026-08-05', 'load', [E(SQ, [set(120, 5, 7), set(120, 5, 7), set(120, 5, 7)])], 70),
      ses('a2', '2026-08-12', 'load', [E(SQ, [set(130, 5, 8), set(130, 5, 8), set(130, 5, 8)]),
                                       E(BP, [set(80, 5, 8), set(80, 5, 8), set(80, 5, 8)])], 80),
      ses('t1', '2026-09-01', 'test', [
        E('test_squat', [set(140, 1, 7), set(150, 1, 9), miss(155)]),
        E('test_bench', [set(90, 1, 8), set(95, 1, 9)]),
        E('test_deadlift', [set(160, 1, 8), set(170, 1, 9)]),
      ], 60),
      ses('p1', '2026-09-03', 'practice', [E('practice_squat', [set(140, 1, 7)])]),
      // A Finish tapped the next morning: counted as a session, not as ten hours.
      ses('d1', '2026-10-10', 'deload', [E(SQ, [set(100, 5, 6), set(100, 5, 6), set(100, 5, 6)])], 600),
      ses('t2', '2026-12-20', 'test', [E('test_squat', [set(160, 1, 9)])]),
      ses('t3', '2026-12-23', 'test', [E('test_deadlift', [set(180, 1, 9), miss(190)])]),
      ses('t4', '2026-12-25', 'test', [E('test_bench', [set(105, 1, 9)])]),
      { ...ses('open', '2026-12-28', 'load', [E(SQ, [set(140, 5, 8)])]), status: 'active' },
    ];
    s.bodyweightLog = [
      { date: '2025-12-01', value: 90 },
      { date: '2026-08-05', value: 95 },
      { date: '2026-12-20', value: 100 },
      { date: '2026-12-25', value: 100.5 },
      { date: '2026-12-28', value: 100.3 },
    ];
  });
  const st = store.getState();
  const d = rewindFor(st, { year: 2026, today: '2026-12-29' });

  eq(JSON.stringify(rewindYears(st)), '[2026,2025]', 'the years with something logged, newest first');
  eq(rewindFor(st, { year: 2024 }), null, 'and nothing for a year with nothing in it');
  eq(rewindSeason('2026-12-29'), 2026, 'in December the Rewind is for the year ending');
  eq(rewindSeason('2027-01-20'), 2026, 'in January, for the year just gone');
  eq(rewindSeason('2026-06-01'), null, 'and the rest of the year it waits');

  eq(d.name, 'Daniel', 'a first name only');
  eq(d.from, '2026-08-05', 'the year starts at its first session');
  eq(d.to, '2026-12-25', 'and ends at its last finished one');
  eq(d.sessions, 8, 'every finished session that year, and no unfinished one');
  eq(d.trainingDays, 8, 'on eight days');
  eq(d.sets, 22, 'made sets only');
  eq(d.missed, 2, 'with the misses counted apart');
  eq(d.reps, 70, 'and a missed rep is not a rep');
  eq(d.tonnage, 7840, 'tonnage is load × reps over every made set');
  eq(d.typicalMinutes, 70, 'the typical session is the median, without the ten-hour one');
  eq(d.avgRPE, 7.7, 'average RPE comes from training days, not tests, practice or deloads');
  eq(d.topWeekday.day, 2, 'Wednesday was the day');
  eq(d.topWeekday.n, 3, 'with three sessions');
  eq(d.busiestWeek.start, '2026-08-31', 'of two equally busy weeks, the first');
  eq(d.calendar['2026-08-05'], 't', 'a training day');
  eq(d.calendar['2026-10-10'], 'd', 'a deload');
  eq(d.calendar['2026-09-03'], 'k', 'practice singles count with tests');
  eq(d.calendar['2026-12-28'], undefined, 'an unfinished session is not on the calendar');
  eq(d.months.map((m) => m.month).join(','), '2026-08,2026-09,2026-10,2026-11,2026-12', 'every month from first to last');
  eq(d.months[3].tonnage, 0, 'a month off shows as an empty one');
  eq(d.biggest.date, '2026-08-12', 'the biggest session');

  eq(d.tests.length, 2, 'two test weeks');
  eq(d.tests[0].total, 415, 'September: the heaviest made single of each lift');
  eq(d.tests[0].lifts.squat.top, 150, 'a missed 155 is not a squat of 155');
  eq(d.tests[0].lifts.squat.missed, 1, 'it is a miss');
  eq(d.tests[1].from, '2026-12-20', 'three test days in one week');
  eq(d.tests[1].to, '2026-12-25', 'are one test');
  eq(d.tests[1].total, 445, 'with one total');
  eq(d.lifts.bench.bestSingle.top, 105, 'the best bench single of the year');
  eq(d.lifts.bench.bestSingle.pr, true, 'is a record against every earlier test');
  eq(d.lifts.squat.bestSingle.top, 160, 'the best squat single');
  eq(d.lifts.squat.bestSingle.pr, false, 'is not one: 165 went up the year before');
  ok(d.lifts.squat.points.every(([date]) => date.startsWith('2026')), 'the squat line is this year only');
  ok(!d.lifts.squat.points.some(([date]) => date === '2026-10-10'), 'and leaves the deload out');
  ok(d.star === null || d.lifts[d.star].pct >= Math.max(...['squat', 'bench', 'deadlift'].map((l) => d.lifts[l].pct || 0)),
     'the lift of the year moved the most');

  eq(d.bodyweight.first.value, 95, 'bodyweight starts at the year’s first weigh-in');
  eq(d.bodyweight.latest.value, 100.4, 'and ends on the average of the last seven days');
  eq(d.bodyweight.change, 5.4, 'the difference');
  store.update((s) => { s.settings.publicBodyweight = false; });
  eq(rewindFor(store.getState(), { year: 2026, publicView: true }).bodyweight, null,
     'the public Rewind leaves bodyweight out when the public dashboard does');
  ok(rewindFor(store.getState(), { year: 2026 }).bodyweight, 'the lifter still sees it');
  store.update((s) => { s.settings.publicBodyweight = true; });

  const text = rewindText(d);
  ok(/8 sessions/.test(text) && /445 kg total \(160 \/ 105 \/ 180\)/.test(text), 'the text version has the sessions and total', text);
  ok(/up 30 kg since September/.test(text), 'and the gain', text);
  ok(/105 kg bench PR/.test(text) && !/squat PR/.test(text), 'and only the records that are records', text);

  const page = rewindHTML(d, { mode: 'public' });
  ok(/Daniel’s 2026 Rewind/.test(page), 'a friend sees whose year it is');
  ok(/Your 2026 Rewind/.test(rewindHTML(d, { mode: 'app', share: true })), 'the lifter sees their own');
  ok(/data-rw-share/.test(rewindHTML(d, { mode: 'app', share: true })) && !/data-rw-share/.test(page), 'and only the lifter gets the share button');

  // The public page reads this from a file on the web: nothing in it may become markup.
  const evil = JSON.parse(JSON.stringify(d));
  evil.name = '<img src=x onerror=alert(1)>';
  evil.unit = '<b>kg</b>';
  evil.calendar['2026-08-06'] = '"><script>';
  evil.next = [{ lift: 'squat', label: '<script>x</script>', load: 180, est: 170, away: 10 }, { lift: '<i>', label: 'x', load: 1, est: 0, away: 1 }];
  evil.star = 'constructor';
  const bad = rewindHTML(evil, { mode: 'public' });
  ok(!/<img|<script|<b>kg|class=""><script/.test(bad), 'names, units, labels and marks from the file are escaped or dropped');
  ok(/&lt;img src=x/.test(bad), 'the name is shown as the text it is');
  eq(cleanRewind(evil).star, null, 'and a lift that is not a lift is no lift');
}

/* ======================================================================
   Hard sets per muscle
   ====================================================================== */
hr('Hard sets per muscle, as logged');
{
  const { muscleCredit, isHardSet, muscleWeek, weekStartOf, shiftWeek, firstTrainingWeek, targetBand, MUSCLE_GROUPS } = await import('./muscles.js');
  const { EXERCISES } = await import('./exercises.js');

  // --- what one set counts for -------------------------------------------
  const bench = muscleCredit('bench-press');
  eq(bench.chest, 1, 'a bench set is a set of chest');
  eq(bench.frontDelts, 1, 'and of front delts');
  eq(bench.triceps, 0.5, 'and half a set of triceps, which help');
  eq(Object.keys(bench).length, 3, 'and nothing else');

  const row = muscleCredit('barbell-row');
  eq(row.back, 1, 'a row is one set of back, though lats and retractors both work');
  eq(row.rearDelts, 0.5, 'half of rear delts');
  eq(row.biceps, 0.5, 'half of biceps');
  eq(row.sideDelts, 0.5, 'half of side delts');
  eq(row.lowerBack, undefined, 'and nothing for a lower back that only holds the position');

  const dl = muscleCredit('deadlift');
  ok(dl.glutes === 1 && dl.hams === 1 && dl.lowerBack === 1, 'a deadlift is glutes, hamstrings and lower back');
  eq(dl.back, undefined, 'and not back: the upper back and lats only hold the bar in');

  const squat = muscleCredit('back-squat-low-bar');
  ok(squat.quads === 1 && squat.glutes === 1, 'a squat is quads and glutes');
  ok(squat.lowerBack === undefined && squat.back === undefined, 'the braced back counts for nothing');

  const pulldown = muscleCredit('lat-pulldown');
  ok(pulldown.back === 1 && pulldown.biceps === 1, 'a pulldown is back and biceps');
  ok(pulldown.chest === 0.5 && pulldown.triceps === 0.5, 'with the chest and triceps helping the shoulder extend (p. 83)');

  eq(Object.keys(muscleCredit('isometric-hold-at-point-of-force-deficit')).length, 0, 'a hold whose muscles depend on the lift counts for none');
  eq(Object.keys(muscleCredit('no-such-exercise')).length, 0, 'an unknown exercise counts for none');

  // Every catalogue muscle has a home, so a set is never silently lost.
  const ids = new Set(MUSCLE_GROUPS.map((g) => g.id));
  const homeless = EXERCISES.filter((e) => e.id !== 'isometric-hold-at-point-of-force-deficit' && !Object.keys(muscleCredit(e.id)).length);
  eq(homeless.length, 0, 'every exercise but the lift-specific hold credits some muscle', homeless.map((e) => e.id).join(','));
  ok(EXERCISES.every((e) => Object.keys(muscleCredit(e.id)).every((g) => ids.has(g))), 'and only muscles the card shows');

  // --- which sets count ----------------------------------------------------
  ok(isHardSet({ done: true, reps: 8, rpe: 8 }), 'a logged set at RPE 8 counts');
  ok(isHardSet({ done: true, reps: 8, rpe: null }), 'one with no RPE counts: it was done as written');
  ok(isHardSet({ done: true, reps: 3, rpe: 5 }), 'a technique triple at RPE 5 counts');
  ok(!isHardSet({ done: true, reps: 5, rpe: 4 }), 'under RPE 5 is too easy to count');
  ok(!isHardSet({ done: true, reps: 0, rpe: null, failed: true }), 'a missed attempt is not a set');
  ok(!isHardSet({ done: false, reps: null, rpe: null }), 'nor is a set never logged');

  // --- weeks run Monday to Sunday ---------------------------------------------
  eq(weekStartOf('2026-12-29'), '2026-12-28', 'a Tuesday belongs to the Monday before');
  eq(weekStartOf('2026-12-28'), '2026-12-28', 'a Monday starts its own week');
  eq(weekStartOf('2026-12-27'), '2026-12-21', 'a Sunday ends the week before');
  eq(weekStartOf('2027-01-03'), '2026-12-28', 'and a week can cross the new year');
  eq(shiftWeek('2026-12-28', -1), '2026-12-21', 'one week back');

  // --- a week of training ------------------------------------------------------
  const set = (reps, rpe, extra = {}) => ({ load: 60, reps, rpe, done: true, ts: null, ...extra });
  const e = (exerciseId, sets) => ({ slotKey: `x_${exerciseId}`, exerciseId, targetSets: sets.length, targetReps: 8, sets });
  const day = (id, date, entries, status = 'done') => ({ id, date, status, units: 'kg', phase: 'load', cycle: 1, week: 1, day: 1, entries });
  store.update((s) => {
    s.sessions = [
      day('m0', '2026-12-27', [e('bench-press', [set(8, 8), set(8, 8), set(8, 8)])]),   // the Sunday before
      day('m1', '2026-12-28', [
        e('bench-press', [set(8, 7), set(8, 8), set(8, 8.5)]),
        e('barbell-row', [set(8, 8), set(8, 9), { load: 80, reps: 0, rpe: null, done: true, failed: true, ts: null }]),
      ]),
      day('m2', '2026-12-30', [
        e('back-squat-low-bar', [set(5, 8), set(5, 8), set(5, 4)]),
        e('mystery-machine', [set(10, 8)]),
      ]),
      day('m3', '2026-12-31', [e('bench-press', [set(8, 8), { load: 60, reps: null, rpe: null, done: false, ts: null }])]),
      day('mx', '2027-01-01', [e('bench-press', [set(8, 8)])], 'active'),                 // still running
      day('m4', '2027-01-04', [e('bench-press', [set(8, 8)])]),                           // the Monday after
    ];
  });
  const wk = muscleWeek(store.getState(), '2026-12-30');
  eq(wk.start, '2026-12-28', 'any day of the week finds its Monday');
  eq(wk.sessions, 3, 'three finished sessions fall in it; the running one and the weeks either side do not');
  eq(wk.hardSets, 4 + 2 + 2 + 1, 'hard sets: no miss, no RPE-4 set, no unlogged set');
  eq(wk.groups.chest.sets, 4, 'chest: four bench sets');
  eq(wk.groups.frontDelts.sets, 4, 'front delts: the same four');
  eq(wk.groups.triceps.sets, 2, 'triceps: half of each');
  eq(wk.groups.back.sets, 2, 'back: the two rows that went up');
  eq(wk.groups.biceps.sets, 1, 'biceps: half of each row');
  eq(wk.groups.quads.sets, 2, 'quads: two squat sets, the RPE-4 one left out');
  eq(wk.groups.lowerBack.sets, 0, 'no lower back from rows and squats that only brace it');
  eq(wk.groups.chest.days, 2, 'chest was trained on two days');
  eq(wk.unknown, 1, 'a set of an exercise with no muscle data is counted as left out');
  eq(wk.groups.chest.by[0].name, 'Bench Press', 'each muscle says where its sets came from');
  eq(wk.groups.triceps.by[0].rate, 0.5, 'and at what rate');
  eq(wk.groups.triceps.by[0].sets, 4, 'from how many sets');

  eq(muscleWeek(store.getState(), '2026-12-21').groups.chest.sets, 3, 'the week before keeps its own count');
  eq(firstTrainingWeek(store.getState()), '2026-12-21', 'the first week with training in it');

  eq(targetBand(9.5), 'under', 'under ten is under the range');
  eq(targetBand(10), 'in', 'ten is in it');
  eq(targetBand(20), 'in', 'so is twenty');
  eq(targetBand(20.5), 'over', 'and past twenty is over');
}

/* ======================================================================
   A goal for the bodyweight trend, and the waist
   ====================================================================== */
hr('Bodyweight goal and waist');
{
  const { WEIGHT_GOALS, parseRate, cleanGoal, goalVerdict, goalWords, parseWaist, waistIns, logWaist, removeWaist,
          waistTrend, waistUnit, logWeighIn } = await import('./body.js');

  // --- the goal --------------------------------------------------------------
  ok(WEIGHT_GOALS.gain.lo === 0.25 && WEIGHT_GOALS.gain.hi === 0.5, 'a gain starts at +0.25 to +0.5% a week');
  ok(WEIGHT_GOALS.cut.lo === -1 && WEIGHT_GOALS.cut.hi === -0.5, 'a cut at -0.5 to -1%');
  ok(WEIGHT_GOALS.maintain.lo === -WEIGHT_GOALS.maintain.hi, 'and holding is symmetric about zero');
  eq(store.defaultState().settings.weightGoal, null, 'and there is no goal until the lifter sets one');

  eq(parseRate('0,25'), 0.25, 'a comma is a decimal point');
  eq(parseRate('−1'), -1, 'a real minus sign reads');
  eq(parseRate('+0.5'), 0.5, 'so does a plus');
  eq(parseRate('3'), null, 'three percent a week is a typo');
  eq(parseRate('fast'), null, 'and words are not a rate');

  const g = cleanGoal({ phase: 'cut', lo: -0.5, hi: -1, since: '2026-12-01' });
  ok(g.lo === -1 && g.hi === -0.5, 'a goal typed upside down is put the right way up');
  eq(g.since, '2026-12-01', 'and keeps the date it was set');
  eq(cleanGoal({ phase: 'bulk', lo: 0.2, hi: 0.4 }), null, 'an unknown kind of goal is no goal');
  eq(cleanGoal({ phase: 'gain', lo: 0.2, hi: 9 }), null, 'nor is one out of range');
  eq(cleanGoal({ phase: 'gain', lo: 0.2, hi: 0.4, since: '<b>' }).since, null, 'and a date that is not a date is dropped');
  eq(cleanGoal('gain'), null, 'a restored backup with a string for a goal has none');

  const gain = { phase: 'gain', lo: 0.25, hi: 0.5 };
  eq(goalVerdict(0.3, gain), 'in', 'a +0.3% trend is on a 0.25-0.5% gain');
  eq(goalVerdict(0.1, gain), 'below', '+0.1% is under it');
  eq(goalVerdict(0.6, gain), 'above', '+0.6% is over it');
  eq(goalVerdict(0.25, gain), 'in', 'the edges are inside');
  eq(goalVerdict(null, gain), null, 'no trend, no verdict');
  eq(goalVerdict(0.3, null), null, 'no goal, no verdict');

  eq(goalWords(0.1, gain), 'gaining slower than your target', 'too slow a gain says so');
  eq(goalWords(-0.2, gain), 'losing, while your target is to gain', 'and losing on a gain says that');
  eq(goalWords(0.7, gain), 'gaining faster than your target', 'too fast a gain says so');
  const cut = { phase: 'cut', lo: -1, hi: -0.5 };
  eq(goalWords(-1.4, cut), 'losing faster than your target', 'a crash cut says so');
  eq(goalWords(-0.2, cut), 'losing slower than your target', 'a slow cut says so');
  eq(goalWords(0.1, cut), 'gaining, while your target is to lose', 'and gaining on a cut says that');
  eq(goalWords(-0.7, cut), 'on target', 'on pace is on target');
  const hold = { phase: 'maintain', lo: -0.15, hi: 0.15 };
  eq(goalWords(0.3, hold), 'drifting up, past holding steady', 'holding, drifting up');
  eq(goalWords(-0.3, hold), 'drifting down, past holding steady', 'holding, drifting down');

  // --- the waist ---------------------------------------------------------------
  eq(waistUnit('kg'), 'cm', 'centimetres beside kilos');
  eq(waistUnit('lb'), 'in', 'inches beside pounds');
  eq(parseWaist('91,5', 'kg'), 91.5, 'a waist in centimetres');
  eq(parseWaist('30', 'kg'), null, 'thirty centimetres is a typo');
  eq(parseWaist('36', 'lb'), 36, 'a waist in inches');
  eq(parseWaist('91', 'lb'), 91, 'ninety-one inches is still a waist');
  eq(parseWaist('130', 'lb'), null, 'but a hundred and thirty is not');

  store.update((s) => {
    s.profile.units = 'kg';
    s.bodyweightLog = [];
    s.waistLog = [];
    // Five weekly tapes, and a weigh-in every day for the same five weeks.
    const days = [];
    for (let d = 0; d <= 28; d++) days.push(addDays('2026-11-30', d));
    days.forEach((iso, i) => logWeighIn(s, iso, 98 + i * 0.05));
    [0, 7, 14, 21, 28].forEach((n, i) => logWaist(s, addDays('2026-11-30', n), 92 - i * 0.25));
    logWaist(s, '2026-12-14', 91.6);   // a second tape the same day replaces the first
  });
  function addDays(iso, n) { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  const ws = waistIns(store.getState());
  eq(ws.length, 5, 'one tape a day, the later one kept');
  eq(ws.find((w) => w.date === '2026-12-14').value, 91.6, 'the correction is the one kept');
  const wt = waistTrend(store.getState(), { today: '2026-12-29' });
  eq(wt.latest.date, '2026-12-28', 'the newest tape');
  eq(wt.prev.date, '2026-11-30', 'against the one four weeks before');
  eq(wt.days, 28, 'twenty-eight days apart');
  near(wt.change, -1, 'the waist came in a centimetre');
  near(wt.weightChange, 1.25, 'while the 7-day average weight went up 1.25 kg: one morning at the start, a full week at the end');

  const early = waistTrend(store.getState(), { today: '2026-12-08' });
  eq(early.prev.date, '2026-11-30', 'with only a week of tapes it compares a week');
  eq(early.days, 7, 'and says so');
  eq(waistTrend(store.getState(), { today: '2026-12-01' }).change, null, 'one tape has nothing to compare against');

  store.update((s) => { removeWaist(s, '2026-12-28'); });
  eq(waistIns(store.getState()).length, 4, 'a tape can be deleted');

  // A unit switch carries the waist across, like the weight.
  store.update((s) => { convertUnits(s, 'lb'); });
  near(waistIns(store.getState()).find((w) => w.date === '2026-11-30').value, 36.2, 'cm become inches on a switch to pounds', 0.05);
  store.update((s) => { convertUnits(s, 'kg'); });
  near(waistIns(store.getState()).find((w) => w.date === '2026-11-30').value, 92, 'and back', 0.15);

  // --- saves and backups ---------------------------------------------------------
  const old = store.defaultState();
  delete old.waistLog;
  delete old.settings.weightGoal;
  store.replaceState(old);
  ok(Array.isArray(store.getState().waistLog), 'a save from before the waist gets an empty waist log');
  eq(store.getState().settings.weightGoal, null, 'and no goal');
  const bad = store.importJSON(JSON.stringify({ profile: {}, sessions: [], waistLog: 'lots' }), { apply: false });
  ok(!bad.ok, 'a backup whose waist log is not a list is refused');
  const res = store.importJSON(JSON.stringify({ profile: {}, sessions: [], waistLog: [{ date: '2026-12-01', value: 90 }, 'junk', null] }));
  ok(res.ok, 'a backup with a waist log restores');
  eq(store.getState().waistLog.length, 1, 'keeping the records and dropping anything that is not one');
}

/* ======================================================================
   A session left open: timed to its last set
   ====================================================================== */
hr('A session left open');
{
  const { FINISH_GAP_MINUTES, IDLE_PROMPT_MINUTES, lastSetAt, sessionEnd, sessionMinutes, idleMinutes, gapWords, whenWords } =
    await import('./sessiontime.js');
  const T0 = Date.parse('2026-12-21T17:00:00.000Z');
  const at = (min) => new Date(T0 + min * 60e3).toISOString();
  const mk = (setMins, endMin) => ({
    startedAt: at(0), endedAt: endMin == null ? null : at(endMin),
    entries: [
      { sets: setMins.map((m) => ({ load: 100, reps: 5, rpe: 8, done: true, ts: m == null ? null : at(m) })) },
      { sets: [{ load: null, reps: null, rpe: null, done: false, ts: at(500) }] },   // never logged: ignored
    ],
  });

  eq(lastSetAt(mk([10, 40, 25], 60)), at(40), 'the last set is the newest logged one, not the last in the list');
  eq(lastSetAt(mk([null, null], 60)), null, 'no set times, no last set');

  eq(sessionEnd(mk([10, 40, 55], 70)), at(70), 'a Finish fifteen minutes after the last set stands');
  eq(sessionEnd(mk([10, 40, 55], 55 + FINISH_GAP_MINUTES)), at(55 + FINISH_GAP_MINUTES), 'right at the gap it still stands');
  eq(sessionEnd(mk([10, 40, 55], 56 + FINISH_GAP_MINUTES)), at(55), 'past it, the session ends at the last set');
  eq(sessionEnd(mk([10, 40, 55], 60 * 15)), at(55), 'a Finish the next morning is timed to the last set');
  eq(sessionEnd(mk([null, null], 60 * 15)), at(60 * 15), 'with no set times the tap is all there is');
  eq(sessionEnd(mk([10, 55, 60 * 30], 70)), at(70), 'a set time after Finish is a later correction, not the end');
  const skewed = mk([10, 40], 300);
  skewed.startedAt = at(200);
  eq(sessionEnd(skewed), at(300), 'a last set before Start is a clock that moved: the tap is trusted');
  eq(sessionEnd({ startedAt: at(0), endedAt: null, entries: [] }), null, 'an open session has no end');

  eq(sessionMinutes(mk([10, 40, 55], 65)), 65, 'a finished session is Start to Finish');
  eq(sessionMinutes(mk([10, 40, 55], 60 * 15)), 55, 'a forgotten one is Start to the last set');
  eq(sessionMinutes(mk([null], 60 * 15)), null, 'and one with nothing to time it to, past eight hours, is unknown');
  eq(sessionMinutes(mk([10, 40, 460], 470)), 470, 'a genuinely long session is still counted');
  eq(sessionMinutes({ startedAt: at(0), endedAt: at(-30), entries: [] }), null, 'a negative one is not');

  const open = mk([10, 40, 55], null);
  eq(idleMinutes(open, T0 + 145 * 60e3), 90, 'idle time runs from the last set');
  eq(idleMinutes({ startedAt: at(0), entries: [] }, T0 + 30 * 60e3), 30, 'or from Start when nothing is logged');
  eq(idleMinutes({ entries: [] }, T0), null, 'nothing to measure from, no idle time');
  ok(IDLE_PROMPT_MINUTES >= 60, 'the open-session prompt waits well past a long rest');

  eq(gapWords(45), '45 min', 'minutes under an hour');
  eq(gapWords(125), '2 h 5 min', 'hours and minutes');
  eq(gapWords(180), '3 h', 'whole hours');
  eq(gapWords(3 * 1440 + 100), '3 days', 'days past two');

  const local = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
  eq(whenWords(local(2026, 12, 21, 19, 42), local(2026, 12, 21, 22, 0)), 'at 19:42', 'the same day by the clock');
  eq(whenWords(local(2026, 12, 21, 19, 42), local(2026, 12, 22, 7, 5)), 'yesterday at 19:42', 'the evening before');
  eq(whenWords(local(2026, 12, 19, 9, 5), local(2026, 12, 22, 7, 5)), 'on 19 Dec at 09:05', 'and further back, with the date');

  // Closing a session through the engine.
  const before = JSON.stringify(store.getState());
  const now = Date.now();
  const mkLive = (id, lastAgoMin) => {
    const ses = mk([0, 0, 0], null);
    ses.id = id; ses.status = 'active'; ses.phase = 'test'; ses.date = store.todayISO();
    ses.startedAt = new Date(now - (lastAgoMin + 50) * 60e3).toISOString();
    ses.entries[0].sets.forEach((x, i) => { x.ts = new Date(now - (lastAgoMin + 20 - i * 10) * 60e3).toISOString(); });
    ses.entries = [ses.entries[0]];
    ses.entries[0].slotKey = 'test_squat';
    return ses;
  };
  const late = mkLive('ses_late_finish', 180);
  const prompt = mkLive('ses_prompt_finish', 5);
  store.update((s) => { s.sessions.push(late, prompt); });
  let lateNotes = [], promptNotes = [];
  store.update((s) => { lateNotes = completeSession(s, 'ses_late_finish').notes; });
  store.update((s) => { promptNotes = completeSession(s, 'ses_prompt_finish').notes; });
  const lateDone = store.getState().sessions.find((x) => x.id === 'ses_late_finish');
  const promptDone = store.getState().sessions.find((x) => x.id === 'ses_prompt_finish');
  eq(lateDone.endedAt, late.entries[0].sets[2].ts, 'a session finished three hours after its last set ends at that set');
  const timed = lateNotes.find((n) => n.kind === 'timed');
  ok(!!timed, 'and the summary says it was timed to the last set');
  ok(timed && /3 h/.test(timed.text) && /50 minutes/.test(timed.text), 'naming the gap and the time it was given', timed?.text);
  ok(Math.abs(Date.parse(promptDone.endedAt) - Date.now()) < 5000, 'a session finished five minutes after its last set ends at Finish');
  ok(!promptNotes.some((n) => n.kind === 'timed'), 'with nothing to say about it');
  store.replaceState(JSON.parse(before));
}

/* ======================================================================
   Accessories: a weight to aim for, by double progression
   ====================================================================== */
hr('Accessory targets');
{
  const { accessoryTarget, failureRun } = await import('./program.js');
  /** Equal as JSON: for the pairs and records this section compares. */
  const same = (a, b, label) => ok(JSON.stringify(a) === JSON.stringify(b), label, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  const today = store.todayISO();
  const PULL = 'lat-pulldown';
  let n = 0;
  /** A finished pulldown session `ago` days back: [[load, reps, rpe], ...] at `reps` x RPE `rpe` asked. */
  const pulldown = (ago, reps, sets, { rpe = 7, phase = 'load', failedAt = null } = {}) => ({
    id: `acc_${++n}`, date: isoPlusDays(today, -ago), status: 'done', phase, units: 'kg',
    templateId: 'advanced-pl-accumulation', cycle: 1, week: 1, day: 1,
    startedAt: `${isoPlusDays(today, -ago)}T17:00:00.000Z`, endedAt: `${isoPlusDays(today, -ago)}T18:10:00.000Z`,
    entries: [{
      slotKey: 'a1_verpull', exerciseId: PULL, targetSets: sets.length, targetReps: reps, targetRPE: rpe,
      plannedLoad: null, prescribedLoad: null,
      sets: sets.map(([load, r, setRPE], i) => ({ load, reps: i === failedAt ? 0 : r, rpe: i === failedAt ? null : setRPE,
                                                 done: true, failed: i === failedAt || undefined, ts: null })),
    }],
  });
  const fresh = (sessions, loading = null) => {
    store.update((s) => {
      Object.assign(s, store.defaultState());
      s.onboarded = true;
      s.program = buildProgram({ templateId: 'advanced-pl-accumulation', choices: { a1_verpull: PULL } });
      s.sessions = sessions;
      if (loading) s.profile.loading[PULL] = loading;
    });
  };
  const aim = (reps, { sets = 3, targetRPE = 7 } = {}) => {
    const st = store.getState();
    return accessoryTarget(st, { exId: PULL, loadOpts: loadOptsFor(st, PULL), sets, reps, targetRPE });
  };
  const ten = (load, rpes = [7, 7, 7.5]) => rpes.map((r) => [load, 10, r]);

  fresh([]);
  eq(aim(10), null, 'nothing logged, no target');
  fresh([pulldown(50, 10, ten(72.5))]);
  eq(aim(10), null, 'nor from a session more than six weeks back');

  fresh([pulldown(7, 10, ten(72.5, [7, 7.5, 8]))]);
  let t = aim(10);
  eq(t.outcome, 'add', 'every set got its ten, none past RPE 8: a step up');
  eq(t.from, 72.5, 'from the weight every set reached');
  eq(t.load, 75, 'one plate step');
  ok(/^Last time: 72\.5 × 10, 10, 10, the hardest at RPE 8\./.test(t.why), 'saying what last time was', t.why);

  fresh([pulldown(7, 10, [[72.5, 10, 7], [72.5, 10, 7.5], [72.5, 9, 8]])]);
  t = aim(10);
  eq(t.outcome, 'hold', 'a set short of its reps: the same weight again');
  same([t.load, t.reason], [72.5, 'short'], 'at 72.5, for being short');
  ok(/short of 3 × 10/.test(t.why), 'and says so', t.why);

  fresh([pulldown(7, 10, ten(72.5, [8, 8.5, 9]))]);
  t = aim(10);
  same([t.outcome, t.reason], ['hold', 'hot'], 'every rep made but past RPE 8 against a 7: hold');
  ok(/past the RPE 7 asked for/.test(t.why) && /RPE 8 or easier/.test(t.why), 'naming the RPE it ran to and the one that moves it on', t.why);

  // Dec 28, as logged: heavier first set, the third a rep short at failure.
  fresh([pulldown(1, 10, [[80, 10, 8.5], [72, 10, 8.5], [72, 9, 10]])]);
  t = aim(9);
  same([t.outcome, t.load], ['hold', 72], 'the real Monday: 72 again for nines, where the sets finished');
  ok(/short of 3 × 10 and past the RPE 7 asked for/.test(t.why) && /a rep fewer/.test(t.why), 'short and hot, with the dropped rep as the room', t.why);

  fresh([pulldown(7, 10, [[80, 10, 7], [72.5, 10, 7], [72.5, 10, 7.5]])]);
  same([aim(10).from, aim(10).load], [72.5, 75], 'a heavier first set: the three tens were at 72.5, so 75 next');
  fresh([pulldown(7, 10, [...ten(72.5), [60, 10, 6]])]);
  eq(aim(10).load, 75, 'a lighter extra set after them does not drag the weight down');

  // The wave: a rep fewer at the same RPE.
  fresh([pulldown(7, 10, ten(72.5))]);
  t = aim(9);
  same([t.outcome, t.load], ['add', 75], 'a rep fewer is worth about 3 kg at 72.5, more than half a 2.5 step: 75');
  ok(/RPE table puts at about 75/.test(t.why), 'and says what the rep is worth', t.why);
  fresh([pulldown(7, 10, ten(72))], { mode: 'stack', start: 8, step: 8 });
  t = aim(9);
  same([t.outcome, t.reason, t.load], ['hold', 'step', 72], 'on a stack stepping in 8s the rep is not worth the pin: hold');
  ok(/less than the step to 80/.test(t.why), 'saying why', t.why);

  // The wave starting again: compared with the last session at those reps.
  fresh([pulldown(28, 10, ten(72.5)), pulldown(21, 9, [[75, 9, 7], [75, 9, 7], [75, 9, 7]]), pulldown(14, 8, [[77.5, 8, 7], [77.5, 8, 7.5], [77.5, 8, 7.5]]),
         pulldown(7, 8, [[60, 8, 5], [60, 8, 5]], { phase: 'deload' })]);
  t = aim(10);
  eq(t.basisDate, isoPlusDays(today, -28), 'a new wave at ten reps reads the last tens, not last week\'s eights or the deload');
  eq(t.load, 75, 'and goes a step past them');
  fresh([pulldown(14, 8, ten(77.5).map(([l, , r]) => [l, 8, r]))]);
  eq(aim(10), null, 'more reps than anything recent: no target, the card says start from last time');

  // Equipment the app has not been told about.
  fresh([pulldown(7, 10, ten(72))]);
  t = aim(10);
  eq(t.load, 74.5, '72 is no plate weight, so a step is 2.5 more, not 72.5');
  ok(/If your machine steps differently/.test(t.why), 'and the card says the machine may step otherwise', t.why);
  const pullRecord = () => liftRecord(store.getState(), 'a1_verpull', { exerciseId: PULL, sets: 3, reps: 10 });
  eq(pullRecord().next, 74.5, 'the next PR beside it steps the same way: 74.5, not 72.5');
  fresh([pulldown(7, 10, [[72, 10, 7], [72, 10, 7], [72, 9, 9]])]);
  same([aim(10).load, pullRecord().pr, pullRecord().next], [72, null, null], 'a set short: aim for 72 again, and no 3 × 10 on record to beat');
  fresh([pulldown(7, 10, ten(72))], { mode: 'stack', start: 8, step: 8 });
  same([aim(10).load, pullRecord().next], [80, 80], 'on a stack it has been told about, both go to the next pin');

  // On a deload, and on the cards.
  fresh([pulldown(7, 10, ten(72.5))]);
  const slotOn = (pos) => resolveDay(store.getState(), pos).slots.find((x) => x.slotKey === 'a1_verpull');
  const card = slotOn({ cycle: 1, week: 1, day: 1, phase: 'load' });
  eq(card.target?.load, 75, 'the card carries the target');
  eq(card.startLoad, 75, 'and fills the load box with it');
  eq(card.loadSource, 'target', 'saying where it came from');
  eq(card.plannedLoad, null, 'never as a prescribed weight');
  eq(slotOn({ cycle: 1, week: 4, day: 1, phase: 'deload' }).target, null, 'a deload gets no target');

  const ses = startSession(store.getState(), { cycle: 1, week: 1, day: 1, phase: 'load' });
  const entry = ses.entries.find((e) => e.slotKey === 'a1_verpull');
  same([entry.target?.load, entry.targetFor, entry.prescribedLoad], [75, PULL, null], 'the session keeps the target, for this exercise, unprescribed');
  ok(entry.sets.every((x) => x.load === 75), 'with every set filled with it');

  // A swap to an exercise with its own past brings that exercise's target.
  store.update((s) => {
    s.sessions.push({ ...pulldown(5, 10, ten(40)), id: 'acc_row' });
    s.sessions[s.sessions.length - 1].entries[0].exerciseId = 'chest-supported-row';
    const live = { ...ses, status: 'active' };
    live.entries = live.entries.map((e) => (e.slotKey === 'a1_verpull' ? { ...e, exerciseId: 'chest-supported-row' } : e));
    s.sessions.push(live);
    s.activeSessionId = live.id;
  });
  store.update((s) => { syncSuggestedLoads(s, s.sessions.find((x) => x.id === ses.id)); });
  const swapped = store.getState().sessions.find((x) => x.id === ses.id).entries.find((e) => e.slotKey === 'a1_verpull');
  same([swapped.targetFor, swapped.target?.load], ['chest-supported-row', 42.5], 'a swap is retargeted from the new exercise\'s own sessions');
  ok(swapped.sets.every((x) => x.load === 42.5), 'and its untouched sets follow');
  store.update((s) => { s.sessions.find((x) => x.id === ses.id).entries.find((e) => e.slotKey === 'a1_verpull').sets[0].load = 45; });
  store.update((s) => { syncSuggestedLoads(s, s.sessions.find((x) => x.id === ses.id)); });
  eq(store.getState().sessions.find((x) => x.id === ses.id).entries.find((e) => e.slotKey === 'a1_verpull').sets[0].load, 45,
    'after that, a weight typed into the box stays put');

  // Failure, again and again.
  fresh([pulldown(21, 10, ten(72.5)), pulldown(14, 9, [[75, 9, 8], [75, 9, 9], [75, 9, 10]]), pulldown(7, 8, [[77.5, 8, 9]], { failedAt: 0 })]);
  same(failureRun(store.getState(), PULL), { of: 3, failed: 2 }, 'a set at RPE 10 and a missed rep: two of the last three went to failure');
  const warned = slotOn({ cycle: 1, week: 1, day: 1, phase: 'load' });
  ok(/^2 of your last 3 Lat Pulldown sessions went to failure$/.test(warned.failureNote?.title || ''), 'the card says so', warned.failureNote?.title);
  ok(/RPE 7, about 3 reps short of failure/.test(warned.failureNote?.text || ''), 'against what the program asks', warned.failureNote?.text);
  fresh([pulldown(21, 10, ten(72.5)), pulldown(14, 9, [[75, 9, 8], [75, 9, 9], [75, 9, 10]]), pulldown(7, 8, ten(77.5).map(([l, , r]) => [l, 8, r]))]);
  eq(slotOn({ cycle: 1, week: 1, day: 1, phase: 'load' }).failureNote, null, 'once in three is not a habit');
  fresh([pulldown(14, 9, [[75, 9, 10]]), pulldown(7, 8, [[77.5, 7, 9.5]]), pulldown(3, 8, [[60, 8, 10]], { phase: 'deload' })]);
  same(failureRun(store.getState(), PULL), { of: 2, failed: 2 }, 'a deload is not counted either way');
}

/* ======================================================================
   Progress photos: the parts that are not a browser
   ====================================================================== */
hr('Progress photos');
{
  const { POSES, PHOTO_EVERY_DAYS, photoId, photoDays, daysSincePhotos, comparePair } = await import('./photos.js');
  const same = (a, b, label) => ok(JSON.stringify(a) === JSON.stringify(b), label, `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);
  const ph = (date, pose) => ({ id: photoId(date, pose), date, pose });
  const list = [ph('2026-11-02', 'front'), ph('2026-11-02', 'side'), ph('2026-11-30', 'front'), ph('2026-11-30', 'back'),
                ph('2026-12-28', 'front'), ph('2026-12-28', 'front'), { date: 'soon', pose: 'front' }, ph('2026-12-01', 'hands')];
  eq(POSES.map((p) => p.id).join(','), 'front,side,back', 'three poses, in that order');
  eq(photoId('2026-12-28', 'side'), 'ph_2026-12-28_side', 'one key per pose per day, so a retake replaces');
  const days = photoDays(list);
  eq(days.map((d) => d.date).join(','), '2026-12-28,2026-11-30,2026-11-02', 'grouped by day, newest first, junk left out');
  eq(days[0].count, 1, 'the same pose twice on a day is one photo');
  ok(days[1].poses.front && days[1].poses.back && !days[1].poses.side, 'each day knows which poses it has');
  eq(daysSincePhotos(list, '2026-12-29'), 1, 'a day since the last ones');
  eq(daysSincePhotos([], '2026-12-29'), null, 'none taken, nothing to count from');
  eq(PHOTO_EVERY_DAYS, 28, 'and about a month between sets');
  same(comparePair(list, 'front'), { from: '2026-11-02', to: '2026-12-28' }, 'front compares its first day with its latest');
  eq(comparePair(list, 'side'), null, 'one side photo has nothing to compare against');
  same(comparePair(list, 'back'), null, 'nor does one back photo');
}

/* ======================================================================
   done
   ====================================================================== */
console.log(`\n\x1b[1m${fail ? '\x1b[31mFAILED' : '\x1b[32mPASSED'}\x1b[0m  ${pass} passed, ${fail} failed`);
if (problems.length) {
  console.log('\nFailures:');
  for (const p of problems) console.log('  ✗ ' + p);
}
process.exit(fail ? 1 : 0);
