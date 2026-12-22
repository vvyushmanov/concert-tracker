/*
 * scheduler.js — fire the crawl on a daily cadence with jitter.
 *
 * `nextRunAt` is a PURE function (testable without Electron): given the current
 * time and the cadence, it returns the next wall-clock slot. The scheduler wraps
 * it with a setTimeout loop, an isRunning guard (never overlap a crawl), and a
 * manual runNow(). Which slot ran last is kept in userData/schedule.json.
 */
const fs = require('fs');
const path = require('path');
const { atomicWrite } = require('./atomicWrite');

/**
 * Next scheduled run strictly after `now`.
 * Slots are spread evenly across the day from `anchorHour` (e.g. runsPerDay=2,
 * anchorHour=9 -> 09:00 and 21:00 local).
 * @param {number|Date} now
 * @param {{runsPerDay?:number, anchorHour?:number}} opts
 * @returns {Date}
 */
function nextRunAt(now, opts = {}) {
  const runsPerDay = Math.max(1, opts.runsPerDay || 2);
  const anchorHour = opts.anchorHour == null ? 9 : opts.anchorHour;
  const t = typeof now === 'number' ? now : now.getTime();
  const intervalH = 24 / runsPerDay;

  const slots = [];
  for (let i = 0; i < runsPerDay; i++) slots.push((anchorHour + i * intervalH) % 24);
  slots.sort((x, y) => x - y); // past midnight they wrap: 9, 17, 1

  const d = new Date(t);
  for (let dayOffset = 0; dayOffset <= 1; dayOffset++) {
    for (const h of slots) {
      const cand = new Date(
        d.getFullYear(), d.getMonth(), d.getDate() + dayOffset,
        Math.floor(h), Math.round((h % 1) * 60), 0, 0
      );
      if (cand.getTime() > t) return cand;
    }
  }
  // Defensive fallback (shouldn't be reached): one interval out.
  return new Date(t + intervalH * 3600 * 1000);
}

const HOUR_MS = 3600 * 1000;

/**
 * The slot to arm next: the first one after `lastSlot`, the last one that ran.
 * Jitter moves a run up to `jitterMinutes` off its slot, so the clock alone can't
 * tell which slots have run: after a run 40 minutes early its own slot is still
 * ahead, and an agent restarted while waiting out a late one has it behind.
 * Without a (believable) lastSlot, it is the first slot after `now`. (pure)
 */
function nextSlot(now, lastSlot, opts = {}) {
  if (typeof lastSlot !== 'number' || lastSlot > now + 24 * HOUR_MS) return nextRunAt(now, opts); // none, or the clock was set back
  return nextRunAt(Math.max(lastSlot, now - (opts.jitterMinutes || 0) * 60 * 1000), opts);
}

const FILE_NAME = 'schedule.json';

/** The last slot that ran, in ms, or null. */
function readLastSlot(dir) {
  try {
    const { lastSlot } = JSON.parse(fs.readFileSync(path.join(dir, FILE_NAME), 'utf8'));
    return Number.isFinite(lastSlot) ? lastSlot : null;
  } catch { return null; }
}

function writeLastSlot(dir, lastSlot) {
  atomicWrite(path.join(dir, FILE_NAME), JSON.stringify({ lastSlot }));
}

/**
 * Create a scheduler around a runJob() that resolves when a crawl+push is done.
 * @param {{runsPerDay?:number, anchorHour?:number, jitterMinutes?:number,
 *          runJob:(opts?:object)=>Promise<any>, log?:(m:string)=>void, randomFn?:()=>number,
 *          lastSlot?:number|null, onSlot?:(slot:number)=>void,
 *          onFailure?:(e:Error)=>void, onChange?:()=>void}} cfg
 *   lastSlot / onSlot: the last slot that ran, from before a restart, and where to
 *   store a new one. onFailure: a scheduled run was rejected.
 */
function createScheduler(cfg) {
  const { runJob } = cfg;
  let cadence;
  const setCadence = (c) => {
    cadence = {
      runsPerDay: c.runsPerDay || 2,
      anchorHour: c.anchorHour == null ? 9 : c.anchorHour,
      jitterMinutes: c.jitterMinutes || 0,
    };
  };
  setCadence(cfg);
  const log = cfg.log || (() => {});
  const rand = cfg.randomFn || Math.random;
  // Observers must never break the schedule: guarded, so they can't throw into it.
  const guarded = (fn) => (...args) => {
    if (typeof fn !== 'function') return;
    try { fn(...args); } catch (e) { log(`scheduler: ${e && e.message ? e.message : e}`); }
  };
  // Fired on every observable state change (run start, run end, next-run armed) so
  // the UI can refresh. Without notifying on run END, a finished crawl leaves the
  // dashboard stuck on "running…" until the next event.
  const notify = guarded(cfg.onChange);
  const saveSlot = guarded(cfg.onSlot);
  const reportFailure = guarded(cfg.onFailure);

  let enabled = false; // start() … stop()
  let timer = null;
  let running = false;
  let lastResult = null;
  let nextRunTime = null;
  let slot = null; // the slot the timer is armed for
  let lastSlot = cfg.lastSlot == null ? null : cfg.lastSlot;
  let failures = 0; // scheduled runs rejected in a row
  let lastFailure = null; // { at, message } of the newest of them

  function scheduleNext() {
    if (timer) clearTimeout(timer);
    const now = Date.now();
    slot = nextSlot(now, lastSlot, cadence).getTime();
    const jitterMs = (rand() * 2 - 1) * cadence.jitterMinutes * 60 * 1000;
    const delay = Math.max(60 * 1000, slot - now + jitterMs);
    nextRunTime = new Date(now + delay);
    log(`next run ~ ${nextRunTime.toISOString()} (in ${Math.round(delay / 60000)}m)`);
    timer = setTimeout(tick, delay);
    notify(); // next-run time changed
  }

  // Never rejects, and always arms the next run: one bad run must not end the schedule.
  async function tick() {
    lastSlot = slot;
    saveSlot(lastSlot); // before the run: one that kills the agent isn't repeated either
    try {
      if (running) log('scheduled tick skipped — a crawl is already running');
      else {
        await run();
        failures = 0;
        lastFailure = null;
      }
    } catch (e) {
      failures += 1;
      lastFailure = { at: Date.now(), message: e && e.message ? e.message : String(e) };
      reportFailure(e);
    } finally {
      if (enabled) scheduleNext();
    }
  }

  // `opts` reaches runJob as is: a scheduled tick passes nothing (a fresh
  // crawl), runNow({ resume }) continues an interrupted one. Either way it goes
  // through the same `running` guard, so the two can never overlap.
  async function run(opts) {
    running = true;
    notify(); // crawl started
    try {
      lastResult = await runJob(opts);
      return lastResult;
    } catch (e) {
      log('crawl job failed: ' + (e && e.message ? e.message : String(e)));
      throw e;
    } finally {
      running = false;
      notify(); // crawl ended (success or failure) — clears the "running…" state
    }
  }

  return {
    /** Arm the next run; `newCadence` ({runsPerDay, anchorHour, jitterMinutes}) replaces the old one. */
    start(newCadence) {
      if (newCadence) setCadence(newCadence);
      enabled = true;
      scheduleNext();
    },
    stop() {
      enabled = false;
      if (timer) clearTimeout(timer);
      timer = null;
      nextRunTime = null;
    },
    /** Manual trigger; ignored (returns last result) if a crawl is in flight. */
    async runNow(opts) {
      if (running) { log('runNow ignored — a crawl is already running'); return lastResult; }
      return run(opts);
    },
    isRunning() { return running; },
    get lastResult() { return lastResult; },
    get nextRunTime() { return nextRunTime; },
    get failures() { return failures; },
    get lastFailure() { return lastFailure; },
  };
}

module.exports = { FILE_NAME, nextRunAt, nextSlot, readLastSlot, writeLastSlot, createScheduler };
