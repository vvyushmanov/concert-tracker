/*
 * crawlCheckpoint.js — remember how far the current crawl got, so a restarted
 * agent finishes it instead of starting over at the next scheduled run.
 *
 * Why a file, written after every page: a rollout, a pod crash, an OOM kill or
 * a node reboot all end the process, and only some of them run the quit path
 * (a SIGKILL or an OOM kill runs nothing). So the checkpoint can't be written
 * "on the way out": it is rewritten every time the crawl moves forward, i.e.
 * after each page the backend accepted and when a country is finished. It lives
 * in userData (the /data PersistentVolume in the pod), next to the profile.
 *
 * Lifecycle (driven by main.js):
 *   fresh crawl start  → create() + write()   (overwrites any older checkpoint)
 *   page accepted      → pageAccepted() + write()
 *   country finished   → countryDone() + write()
 *   crawl finished     → clear()             (normal end, or "Stop this crawl")
 *   page never loaded  → keep it; retry after retryDelayMs() (main.js)
 *   agent start        → read() → planResume() → resume, or clear() and say why
 *
 * Everything except read()/write()/clear() is a pure function over plain
 * objects (no Electron, no clock: `now` is passed in), unit-tested in
 * test/agent-units.test.js. Checkpoint objects are never mutated: each step
 * returns a new one.
 */
const fs = require('fs');
const path = require('path');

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

// Resumes in a row that made no progress (no page accepted, no country
// finished). If a page crashes the agent every time (OOM on it, a renderer
// crash that kills the process), resuming at that page would crash-loop the
// pod forever. After this many, the checkpoint is dropped.
const MAX_RESUMES_WITHOUT_PROGRESS = 3;

// A page that still didn't load after the scraper's own retries stops the
// crawl, and the agent tries again from that page after 10, 20, then 40 min:
// that rides out a site or network outage of over an hour. The same counter
// as the crash-loop guard counts these tries (each is a resume that got no
// further), so after the 3rd the checkpoint is dropped.
const LOAD_RETRY_BASE_MS = 10 * 60 * 1000;

/** Delay before retrying `cp` after a load failure, or null = give up. (pure) */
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
    done: [],                 // countries finished in this run
    totals: {},               // concerts scraped per country (finished + current)
    counters: { queued: 0, batches: 0, pushErrors: 0 },
    resumesWithoutProgress: 0,
  };
}

/** The backend accepted page `page` of `cc`; `total` = the country's running total. */
function pageAccepted(cp, { cc, page, total, counters, now }) {
  return {
    ...cp,
    cc,
    nextPage: page + 1,
    totals: { ...cp.totals, [cc]: total },
    counters: { ...cp.counters, ...(counters || {}) },
    updatedAt: now,
    progressAt: now,
    resumesWithoutProgress: 0,
  };
}

/** Country `cc` is finished (last page, empty page, or an error that ends it). */
function countryDone(cp, { cc, total, error, now }) {
  const done = cp.done.includes(cc) ? cp.done : [...cp.done, cc];
  const next = cp.countries.find((c) => !done.includes(c)) || null;
  return {
    ...cp,
    done,
    totals: { ...cp.totals, [cc]: total },
    // Countries that ended on an error, so a resumed run is not reported complete.
    // Absent in checkpoints written before this field: read as 0.
    counters: { ...cp.counters, countryErrors: (cp.counters.countryErrors || 0) + (error ? 1 : 0) },
    cc: next,
    nextPage: 1,
    updatedAt: now,
    progressAt: now,
    resumesWithoutProgress: 0,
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
  if (!isStrArr(cp.done)) return 'bad done list';
  if (!cp.totals || typeof cp.totals !== 'object' || Array.isArray(cp.totals)) return 'bad totals';
  if (!Object.values(cp.totals).every(isNonNegInt)) return 'bad totals';
  const c = cp.counters;
  if (!c || !isNonNegInt(c.queued) || !isNonNegInt(c.batches) || !isNonNegInt(c.pushErrors)) return 'bad counters';
  if (!isNonNegInt(cp.resumesWithoutProgress)) return 'bad resume count';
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
 *    order Settings lists them, newly ticked ones included. An unticked country
 *    is not crawled, even if this run had it planned.
 *  • maxPages: the current value. Lowered below the page the run stopped at →
 *    that country counts as finished. Raised → the run goes deeper.
 * The reason: Settings are what the user wants now; the checkpoint only says
 * what's already been fetched. Nothing left under the new settings → discard.
 *
 * @param {object} cp       parsed checkpoint (anything — validated here)
 * @param {{countries:string[], maxPages:number}} current  the live config
 * @param {number} now
 * @returns {{resume: object|null, reason: string, changes: string[]}}
 *   resume (when non-null) = { runId, from:{cc,page}, countries, maxPages,
 *   startPage, priorTotals, counters, checkpoint } — `checkpoint` is the updated
 *   object to write before crawling (it counts this resume).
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

  // The country the run stopped in: continue it, count it as finished (it
  // already has maxPages pages), or skip it (no longer ticked).
  let startCc = null;
  let doneNow = cp.done;
  if (curCountries.includes(cp.cc)) {
    if (cp.nextPage <= curMax) startCc = cp.cc;
    else {
      doneNow = [...cp.done, cp.cc];
      changes.push(`${cp.cc} already has ${cp.nextPage - 1} page(s), maxPages is ${curMax}: counted as finished`);
    }
  }
  const rest = curCountries.filter((c) => c !== startCc && !doneNow.includes(c));
  const countries = startCc ? [startCc, ...rest] : rest;
  const startPage = startCc ? cp.nextPage : 1;
  if (countries.length === 0) {
    return none(`crawl ${cp.runId} has nothing left to do under the current settings`, changes);
  }

  // Totals carried into the resumed crawl: finished countries, plus the
  // running total of the one it continues in.
  const priorTotals = {};
  for (const c of doneNow) if (cp.totals[c] != null) priorTotals[c] = cp.totals[c];
  if (startCc && cp.totals[startCc] != null) priorTotals[startCc] = cp.totals[startCc];

  const checkpoint = {
    ...cp,
    countries: [...doneNow, ...countries],
    maxPages: curMax,
    done: doneNow,
    cc: countries[0],
    nextPage: startPage,
    totals: priorTotals,
    updatedAt: now,
    resumesWithoutProgress: cp.resumesWithoutProgress + 1,
  };
  return {
    resume: {
      runId: cp.runId,
      from: { cc: countries[0], page: startPage },
      countries,
      maxPages: curMax,
      startPage,
      priorTotals,
      counters: { ...cp.counters },
      checkpoint,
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

// Atomic: write a temp file, then rename it over the old one. rename() within
// one filesystem is atomic, so a kill mid-write leaves either the old or the
// new checkpoint, never half a file.
function write(dir, cp) {
  const file = fileIn(dir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cp));
  fs.renameSync(tmp, file);
}

function clear(dir) {
  try { fs.rmSync(fileIn(dir), { force: true }); } catch { /* already gone */ }
}

module.exports = {
  FILE_NAME, VERSION, MAX_AGE_MS, MAX_RESUMES_WITHOUT_PROGRESS, LOAD_RETRY_BASE_MS,
  create, retryDelayMs, pageAccepted, countryDone, invalidReason, planResume, read, write, clear,
};
