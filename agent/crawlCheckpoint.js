/*
 * crawlCheckpoint.js — remember how far the current crawl got, so a restarted
 * agent finishes it instead of starting over at the next scheduled run.
 *
 * Why a file, written after every page: a rollout, a pod crash, an OOM kill or
 * a node reboot all end the process, and only some of them run the quit path
 * (a SIGKILL or an OOM kill runs nothing). So the checkpoint can't be written
 * "on the way out": it is rewritten every time the crawl moves forward. It lives
 * in userData (the /data PersistentVolume in the pod), next to the profile.
 *
 * It never moves past a page the backend hasn't acknowledged (#66): the crawl
 * runs ahead of it while such pages wait in the outbox (createTracker).
 *
 * Lifecycle (driven by crawlRun.js):
 *   fresh crawl start  → create()            (overwrites any older checkpoint)
 *   page acknowledged  → pageAccepted()
 *   country finished   → countryDone(), once all its pages are acknowledged
 *   crawl finished     → clear()             (every country read to its end, or
 *                                            "Stop this crawl")
 *   country not read to its end (an error, a page that never loaded)
 *                      → keep it; retry after retryDelayMs()
 *   agent start        → read() → planResume() → resume, or clear() and say why
 *
 * Everything except read()/write()/clear() is free of I/O (no Electron, no
 * clock: `now` is passed in), unit-tested in test/. Checkpoint objects are never mutated: each step
 * returns a new one.
 */
const fs = require('fs');
const path = require('path');
const { atomicWrite } = require('./atomicWrite');

const FILE_NAME = 'crawl-checkpoint.json';
const VERSION = 1;

// A checkpoint whose last progress is older than this is thrown away, and the
// next scheduled crawl starts from p1. Why 6 h:
//  • every interruption this is for (rollout, crash, reboot, a quit and a
//    relaunch, a kill while paused up to 15 min on a check) is over in minutes,
//    at worst an hour or two; 6 h is a wide margin for all of them;
//  • the listings are sorted by date and shift as concerts pass and new ones
//    are added, so "p9" slowly stops meaning the same rows. Over hours the shift
//    is a handful of rows (the writer dedups by eventUrl, so overlap is free);
//    over a day it can skip real concerts;
//  • 6 h is half of the default 12 h cadence: past that a full scheduled crawl
//    is near (or has already been missed), and it re-reads every page anyway.
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

// Resumes in a row that made no progress: none read a page, or finished a
// country, that the crawl hadn't before (`reached`). If a page crashes the agent every time (OOM on it, a renderer
// crash that kills the process), resuming at that page would crash-loop the
// pod forever. After this many, the checkpoint is dropped.
const MAX_RESUMES_WITHOUT_PROGRESS = 3;

// A crawl that ended before every country was read to its end (a page that
// never loaded, an error on a page) is tried again from there after 10, 20,
// then 40 min: that rides out a site or network outage of over an hour. The same
// counter as the crash-loop guard counts these tries (each is a resume that got
// no further), so after the 3rd the checkpoint is dropped.
const LOAD_RETRY_BASE_MS = 10 * 60 * 1000;

/** Delay before going on with an unfinished `cp`, or null = give up. (pure) */
function retryDelayMs(cp, maxResumes = MAX_RESUMES_WITHOUT_PROGRESS) {
  const n = cp && Number.isInteger(cp.resumesWithoutProgress) ? cp.resumesWithoutProgress : 0;
  if (n >= maxResumes) return null;
  return LOAD_RETRY_BASE_MS * 2 ** n;
}

// Clocks can step back a little (NTP after a reboot). A checkpoint written
// "in the future" by more than this is not trusted.
const CLOCK_SKEW_MS = 60 * 1000;

const isPosInt = (n) => Number.isInteger(n) && n >= 1;
const isNonNegInt = (n) => Number.isInteger(n) && n >= 0;
const isStrArr = (a) => Array.isArray(a) && a.every((s) => typeof s === 'string' && s);

/** A new checkpoint for a crawl that is just starting. */
function create({ runId, countries, maxPages, now }) {
  return {
    v: VERSION,
    runId,
    countries: [...countries], // the plan of this run, in crawl order
    maxPages,
    startedAt: now,
    updatedAt: now,  // last write of any kind
    progressAt: now, // last time the crawl moved forward (the staleness clock)
    cc: countries[0] || null, // country to continue with; null = nothing left
    nextPage: 1,              // page of `cc` to continue with
    pages: {},                // the same for every country begun; absent before #66
    done: [],                 // countries read to their end in this run
    totals: {},               // concerts scraped per country
    counters: { queued: 0, batches: 0 }, // concerts and pages
    resumesWithoutProgress: 0,
    reached: { pages: {}, done: [] }, // the furthest this run ever read, delivered or not
  };
}

/** The page of `cc` to continue with. */
function nextPageOf(cp, cc) {
  return cc === cp.cc ? cp.nextPage : (cp.pages && cp.pages[cc]) || 1;
}

/** Page `page` of `cc`, with `count` concerts, is done; `total` = the country's running total. */
function pageAccepted(cp, { cc, page, total, count, now }) {
  return {
    ...cp,
    cc,
    nextPage: page + 1,
    pages: { ...cp.pages, [cc]: page + 1 },
    totals: { ...cp.totals, [cc]: total },
    counters: { queued: cp.counters.queued + count, batches: cp.counters.batches + 1 },
    updatedAt: now,
    progressAt: now,
  };
}

/**
 * Country `cc` was read to its end (or to the page limit). A country that ended
 * on an error is not done: it keeps its page, and the run isn't over (`cc` is not
 * null) until a later try has read the rest of it.
 */
function countryDone(cp, { cc, total, now }) {
  const done = cp.done.includes(cc) ? cp.done : [...cp.done, cc];
  const next = cp.countries.find((c) => !done.includes(c)) || null;
  return {
    ...cp,
    done,
    totals: { ...cp.totals, [cc]: total },
    cc: next,
    nextPage: (cp.pages && cp.pages[next]) || 1,
    updatedAt: now,
    progressAt: now,
  };
}

/** `reached`, moved on to where `cp` is. The same object if `cp` is nowhere beyond it. */
function further(reached, cp) {
  const pages = Object.entries(cp.pages || {}).filter(([c, p]) => p > (reached.pages[c] || 1));
  const done = cp.done.filter((c) => !reached.done.includes(c));
  if (!pages.length && !done.length) return reached;
  return { pages: { ...reached.pages, ...Object.fromEntries(pages) }, done: [...reached.done, ...done] };
}

/**
 * Follow a crawl whose pages may still be waiting in the outbox. `crawled` is how
 * far the crawl got; what `save` gets is how far every page before that point has
 * been acknowledged. A step (a page, a finished country) reaches the saved
 * checkpoint only after all the pages taken before it.
 *
 * So a resumed crawl may do over what came after an undelivered page. That is no
 * progress: the count of resumes without any starts over only when the crawl gets
 * beyond `reached`. Both are saved as the crawl has them, because a crawl that reads
 * on while the backend is down is getting further.
 * @param {object} start  the checkpoint to begin with
 * @param {(cp:object)=>void} save
 */
function createTracker(start, save) {
  let crawled = start;
  let delivered = start;
  let reached = further(start.reached || { pages: {}, done: [] }, start);
  const waiting = []; // steps between the two, oldest first: {step, page|null}
  const settle = () => {
    while (waiting.length && !waiting[0].page) delivered = waiting.shift().step(delivered);
    save({ ...delivered, reached, resumesWithoutProgress: crawled.resumesWithoutProgress });
  };
  settle();
  return {
    get crawled() { return crawled; },
    /** The pages taken and not acknowledged, wherever they are now. */
    get undelivered() { return waiting.map((w) => w.page).filter(Boolean); },
    /** step: (cp) => cp. page: the one it stands for, {batchId, …}; none = nothing to wait for. */
    take(step, page = null) {
      crawled = step(crawled);
      const now = further(reached, crawled);
      if (now !== reached) crawled = { ...crawled, resumesWithoutProgress: 0 };
      reached = now;
      waiting.push({ step, page });
      settle();
    },
    acknowledged(batchId) {
      for (const w of waiting) if (w.page && w.page.batchId === batchId) w.page = null;
      settle();
    },
  };
}

/** Shape check of a parsed checkpoint. Returns null if fine, else the reason. */
function invalidReason(cp) {
  if (!cp || typeof cp !== 'object') return 'not an object';
  if (cp.v !== VERSION) return `unknown version ${JSON.stringify(cp.v)}`;
  if (typeof cp.runId !== 'string' || !cp.runId) return 'no runId';
  if (!isStrArr(cp.countries) || cp.countries.length === 0) return 'no countries';
  if (!isPosInt(cp.maxPages)) return 'bad maxPages';
  for (const k of ['startedAt', 'updatedAt', 'progressAt']) {
    if (typeof cp[k] !== 'number' || !Number.isFinite(cp[k])) return `bad ${k}`;
  }
  if (cp.cc !== null && (typeof cp.cc !== 'string' || !cp.countries.includes(cp.cc))) return 'bad current country';
  if (!isPosInt(cp.nextPage)) return 'bad nextPage';
  if (cp.pages !== undefined && (!cp.pages || typeof cp.pages !== 'object' || !Object.values(cp.pages).every(isPosInt))) return 'bad pages';
  if (!isStrArr(cp.done)) return 'bad done list';
  if (!cp.totals || typeof cp.totals !== 'object' || Array.isArray(cp.totals)) return 'bad totals';
  if (!Object.values(cp.totals).every(isNonNegInt)) return 'bad totals';
  const c = cp.counters;
  if (!c || !isNonNegInt(c.queued) || !isNonNegInt(c.batches)) return 'bad counters';
  if (!isNonNegInt(cp.resumesWithoutProgress)) return 'bad resume count';
  const r = cp.reached; // absent before #66
  if (r !== undefined && !(r && r.pages && typeof r.pages === 'object' && Object.values(r.pages).every(isPosInt) && isStrArr(r.done))) return 'bad reached';
  return null;
}

function fmtAge(ms) {
  const m = Math.round(ms / 60000);
  return m < 120 ? `${m} min` : `${(m / 60).toFixed(1)} h`;
}

/**
 * Decide whether (and how) to resume `cp` under the CURRENT settings.
 *
 * Settings changed between the interrupted run and now? The run finishes
 * under the current settings, without redoing what it already did:
 *  • countries: the ones still ticked that this run hasn't finished. The
 *    country it stopped in goes first (if still ticked), then the rest in the
 *    order Settings lists them, newly ticked ones included, each from the page
 *    it had reached. An unticked country is not crawled, even if this run had it
 *    planned.
 *  • maxPages: the current value. Lowered below the page a country stopped at →
 *    that country counts as finished. Raised → the run goes deeper.
 * The reason: Settings are what the user wants now; the checkpoint only says
 * what's already been fetched. Nothing left under the new settings → discard.
 *
 * @param {object} cp       parsed checkpoint (anything — validated here)
 * @param {{countries:string[], maxPages:number}} current  the live config
 * @param {number} now
 * @returns {{resume: object|null, reason: string, changes: string[]}}
 *   resume (when non-null) = { countries, checkpoint }: what is left to crawl, and
 *   the updated checkpoint to begin with (it counts this resume).
 */
function planResume(cp, current, now, opts = {}) {
  const maxAgeMs = opts.maxAgeMs || MAX_AGE_MS;
  const maxResumes = opts.maxResumes || MAX_RESUMES_WITHOUT_PROGRESS;
  const none = (reason, changes = []) => ({ resume: null, reason, changes });

  const bad = invalidReason(cp);
  if (bad) return none(`unusable checkpoint (${bad})`);
  if (cp.cc === null) return none(`crawl ${cp.runId} had already finished`);

  const age = now - cp.progressAt;
  if (age < -CLOCK_SKEW_MS) return none(`checkpoint of ${cp.runId} is dated in the future (clock changed?)`);
  if (age > maxAgeMs) {
    return none(`crawl ${cp.runId} is too old to resume: last progress ${fmtAge(age)} ago (limit ${fmtAge(maxAgeMs)}); the next scheduled crawl starts from p1`);
  }
  if (cp.resumesWithoutProgress >= maxResumes) {
    return none(`crawl ${cp.runId} was resumed ${cp.resumesWithoutProgress}× at ${cp.cc} p${cp.nextPage} without getting further; giving up on it (crash loop?)`);
  }

  const curCountries = isStrArr(current && current.countries) ? current.countries : [];
  const curMax = isPosInt(current && current.maxPages) ? current.maxPages : cp.maxPages;

  // What changed since the run started (for the log only).
  const changes = [];
  const removed = cp.countries.filter((c) => !curCountries.includes(c) && !cp.done.includes(c));
  const added = curCountries.filter((c) => !cp.countries.includes(c));
  if (removed.length) changes.push(`no longer ticked, skipped: ${removed.join(',')}`);
  if (added.length) changes.push(`newly ticked, added: ${added.join(',')}`);
  if (curMax !== cp.maxPages) changes.push(`maxPages ${cp.maxPages} → ${curMax}`);

  // A country that already has maxPages pages counts as finished.
  const doneNow = [...cp.done];
  for (const c of curCountries) {
    const page = nextPageOf(cp, c);
    if (doneNow.includes(c) || page <= curMax) continue;
    doneNow.push(c);
    changes.push(`${c} already has ${page - 1} page(s), maxPages is ${curMax}: counted as finished`);
  }
  const left = curCountries.filter((c) => !doneNow.includes(c));
  if (left.length === 0) {
    return none(`crawl ${cp.runId} has nothing left to do under the current settings`, changes);
  }
  const countries = left.includes(cp.cc) ? [cp.cc, ...left.filter((c) => c !== cp.cc)] : left;

  // Carried into the resumed crawl: the page each country had reached, and its total.
  const pages = {};
  const totals = {};
  for (const c of [...doneNow, ...countries]) {
    if (nextPageOf(cp, c) > 1) pages[c] = nextPageOf(cp, c);
    if (cp.totals[c] != null) totals[c] = cp.totals[c];
  }
  return {
    resume: {
      countries,
      checkpoint: {
        ...cp,
        countries: [...doneNow, ...countries],
        maxPages: curMax,
        done: doneNow,
        cc: countries[0],
        nextPage: nextPageOf(cp, countries[0]),
        pages,
        totals,
        updatedAt: now,
        resumesWithoutProgress: cp.resumesWithoutProgress + 1,
      },
    },
    reason: 'ok',
    changes,
  };
}

// ── file I/O (the only impure part) ─────────────────────────────────────────
function fileIn(dir) { return path.join(dir, FILE_NAME); }

/** Read the checkpoint: {cp, reason:'ok'} | {cp:null, reason:'none'|'unreadable'}. */
function read(dir) {
  let text;
  try { text = fs.readFileSync(fileIn(dir), 'utf8'); } catch { return { cp: null, reason: 'none' }; }
  try { return { cp: JSON.parse(text), reason: 'ok' }; } catch { return { cp: null, reason: 'unreadable' }; }
}

function write(dir, cp) { atomicWrite(fileIn(dir), JSON.stringify(cp)); }

function clear(dir) {
  try { fs.rmSync(fileIn(dir), { force: true }); } catch { /* already gone */ }
}

module.exports = {
  FILE_NAME, VERSION, MAX_AGE_MS, MAX_RESUMES_WITHOUT_PROGRESS, LOAD_RETRY_BASE_MS,
  create, retryDelayMs, nextPageOf, pageAccepted, countryDone, createTracker, invalidReason, planResume, read, write, clear,
};
