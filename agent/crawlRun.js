/*
 * crawlRun.js — one crawl, from its first page to the last one delivered.
 *
 * Ties the scraper to the outbox (outbox.js: pages the backend hasn't acknowledged)
 * and the checkpoint (crawlCheckpoint.js: how far the crawl got). No Electron here:
 * main.js owns the windows and the timers and passes in the rest, so the tests can
 * run whole crawls on a fake window and a fake backend.
 */
const scraper = require('./scraper');
const checkpoint = require('./crawlCheckpoint');
const { createOutbox } = require('./outbox');

// After a failed push the crawl goes on, and its next pages only queue up behind
// that one for this long: a backend that hangs must not cost every page a timeout.
const PUSH_PAUSE_MS = 60 * 1000;

// The backend takes a page's arrival for the time it was scraped, and calls a
// concert gone after three crawls over 20 h that didn't find it. A page that comes
// later than this would stretch or shift those crawls. So it goes under an id the
// backend doesn't read as a page of a crawl (parsePageBatchId in
// concert-tracker/lib/crawlCoverage.ts): its concerts are stored, but the crawl
// proves nothing about what comes after the page before it.
const LATE_MS = 60 * 60 * 1000;

/** The id to send a page under. (pure) */
function sentBatchId(page, now) {
  return now - page.scrapedAt > LATE_MS ? `${page.batchId}-late` : page.batchId;
}

/**
 * @param {{
 *   dir: string,                        userData: the outbox and the checkpoint live here
 *   push: (concerts:object[], meta:{batchId:string, source:string}) => Promise<object>,
 *   log: (m:string)=>void,
 *   metrics: {pagePushed:Function, pagePushFailed:Function},
 *   isQuitting?: ()=>boolean,           the app is going down: leave the files as they are
 *   onOutboxChange?: ()=>void,
 *   now?: ()=>number }} deps
 */
function createCrawlRunner({ dir, push, log, metrics, isQuitting = () => false, onOutboxChange = () => {}, now = Date.now }) {
  const outbox = createOutbox(dir, { log });
  let tracker = null;  // of the current crawl, or of one that is to be continued
  let running = false;
  let stopped = false; // the user picked "Stop this crawl"
  let pushPausedUntil = 0;

  // Not after a stop (the checkpoint is gone, and the rest of that crawl must not
  // bring it back), and not while quitting (the windows are being torn down).
  function saveCheckpoint(cp) {
    if (stopped || isQuitting()) return;
    try { checkpoint.write(dir, cp); } catch (e) { log(`couldn't write the crawl checkpoint: ${e.message}`); }
  }

  /** Send what waits in the outbox. Resolves with whether the backend took all it was offered. */
  async function deliver() {
    const err = await outbox.flush(
      (page, concerts) => push(concerts, { batchId: sentBatchId(page, now()), source: `${page.cc} p${page.page}` }),
      (page, reply) => {
        metrics.pagePushed();
        log(`  ↑ queued ${page.cc} p${page.page}: ${page.count} (${(reply && reply.status) || 'accepted'})`);
        if (tracker) tracker.acknowledged(page.batchId);
        onOutboxChange();
      },
    );
    pushPausedUntil = err ? now() + PUSH_PAUSE_MS : 0;
    if (err) log(`  ⚠ push failed: ${err.message}; ${outbox.size} page(s) wait in the outbox`);
    return !err;
  }

  const pageStep = (e) => (cp) => checkpoint.pageAccepted(cp, {
    cc: e.cc, page: e.page, total: e.total, count: e.count, now: e.scrapedAt,
  });

  /**
   * An interrupted crawl to continue under the current settings, or null (its checkpoint is deleted then).
   * @param {object} cfg
   * @param {(fallback:string[])=>Promise<string[]>} countriesNow  what a new crawl would crawl, or
   *   `fallback` if the web app can't be reached now; called only if there is a checkpoint
   */
  async function findResumable(cfg, countriesNow) {
    if (running) return null; // the checkpoint is the running crawl's
    const { cp: before, reason } = checkpoint.read(dir);
    if (!before) {
      if (reason === 'unreadable') {
        log('crawl checkpoint unreadable — dropped it');
        checkpoint.clear(dir);
      }
      return null;
    }
    const countries = await countriesNow(before.countries);
    // While the web app was asked, a crawl can have started, or "Stop" can have ended this one for good.
    const { cp } = checkpoint.read(dir);
    if (running || isQuitting() || !cp || cp.runId !== before.runId) return null;
    const plan = checkpoint.planResume(cp, { countries, maxPages: scraper.pageLimit(cfg.maxPages) }, now());
    for (const c of plan.changes) log(`settings changed since the crawl started — ${c}`);
    if (!plan.resume) {
      log(`not resuming: ${plan.reason}`);
      checkpoint.clear(dir);
      return null;
    }
    return plan.resume;
  }

  /**
   * What a fresh crawl is to crawl, or null if it was stopped (or the app quit) while
   * the web app was asked: that can take half a minute, and "Stop" is shown by then.
   * @param {()=>Promise<string[]>} countriesNow
   */
  async function askCountries(countriesNow) {
    stopped = false;
    const countries = await countriesNow();
    return stopped || isQuitting() ? null : countries;
  }

  /**
   * Crawl, delivering page by page.
   * @param {object} win   the scraper window
   * @param {object} cfg   the agent's settings; `countries`: what to crawl (crawlCountries.js)
   * @param {object} opts  resume: from findResumable(); the rest: more hooks for scraper.crawl()
   * @returns {Promise<{result:object, concerts:object[], retry:{reason:string, delayMs:number|null}|null}>}
   *   retry: not every country was read to its end; go on after delayMs (null: given up).
   */
  async function run(win, cfg, opts = {}) {
    running = true;
    try { return await crawlAndDeliver(win, cfg, opts); } finally { running = false; }
  }

  async function crawlAndDeliver(win, cfg, { resume = null, ...hooks }) {
    stopped = false;
    // The runId is part of every batchId: a page pushed twice within a run is a no-op
    // for the backend, and a resumed crawl keeps its runId.
    const start = resume ? resume.checkpoint : checkpoint.create({
      runId: `${now()}-${Math.floor(Math.random() * 1e6)}`,
      countries: cfg.countries, maxPages: scraper.pageLimit(cfg.maxPages), now: now(),
    });
    const { runId, maxPages } = start;
    const countries = resume ? resume.countries : start.countries;
    tracker = checkpoint.createTracker(start, saveCheckpoint);
    outbox.retrySetAside();
    // Pages of this crawl that were still undelivered when it was interrupted: no need
    // to read them again, but the checkpoint waits for them as before.
    for (const e of outbox.pages()) {
      if (e.runId === runId && countries.includes(e.cc) && e.page === checkpoint.nextPageOf(tracker.crawled, e.cc)) {
        tracker.take(pageStep(e), e);
      }
    }
    log(resume
      ? `resuming crawl ${runId} from ${countries[0]} p${checkpoint.nextPageOf(tracker.crawled, countries[0])} (left: ${countries.join(',')}; ≤${maxPages} pages each)`
      : `crawl start: ${countries.join(',')} (≤${maxPages} pages each)`);

    if (outbox.size) {
      log(`${outbox.size} page(s) of earlier crawls wait in the outbox: sending them first`);
      await deliver();
    }

    const unfinished = []; // countries that ended on an error
    let loadFailure = null; // a page never loaded: the crawl stopped there
    const concerts = await scraper.crawl(win, {
      ...cfg, countries, maxPages, startPages: tracker.crawled.pages, priorTotals: tracker.crawled.totals,
    }, {
      ...hooks,
      onProgress: log,
      shouldAbort: () => stopped || isQuitting(),
      onPage: async (events, { cc, page, total }) => {
        const e = { batchId: `${runId}-${cc}-p${page}`, runId, cc, page, total, count: events.length, scrapedAt: now() };
        outbox.put({ ...e, concerts: events });
        tracker.take(pageStep(e), e);
        if (now() >= pushPausedUntil) await deliver();
        if (outbox.has(e.batchId)) {
          metrics.pagePushFailed();
          log(`  … ${cc} p${page} waits in the outbox (${outbox.size} in all)`);
        }
        onOutboxChange();
      },
      onCountryDone: (cc, { total, error }) => {
        // Not done: the checkpoint stays at the page the error came on.
        if (error) unfinished.push(`${cc} p${checkpoint.nextPageOf(tracker.crawled, cc)} (${error})`);
        else tracker.take((cp) => checkpoint.countryDone(cp, { cc, total, now: now() }));
      },
      onLoadFailure: (f) => { loadFailure = f; },
    });
    if (outbox.size) await deliver();

    // Undelivered = waiting in the outbox, or lost from it (its file was damaged).
    const { crawled, undelivered } = tracker;
    const waiting = outbox.pages().some((e) => e.runId === runId);
    const allRead = crawled.cc === null;
    let retry = null;
    if (!isQuitting()) { // a quit keeps the checkpoint: the next start continues
      if (!stopped && !allRead) {
        retry = {
          reason: loadFailure ? `${loadFailure.cc} p${loadFailure.page} didn't load (${loadFailure.reason})`
            : `not read to the end: ${unfinished.join(', ')}`,
          delayMs: checkpoint.retryDelayMs(crawled),
        };
      }
      // Nothing left to crawl. Pages that still wait are the outbox's business.
      if (!retry || retry.delayMs === null) {
        checkpoint.clear(dir);
        tracker = null;
      }
    }
    // Complete = every country read to its end and every page of it delivered.
    const complete = !isQuitting() && !stopped && allRead && !waiting && undelivered.length === 0;
    return {
      concerts,
      retry,
      result: {
        received: crawled.counters.queued - undelivered.reduce((n, e) => n + e.count, 0), // concerts the backend accepted
        batches: crawled.counters.batches - undelivered.length,
        scraped: concerts.length,
        waiting: outbox.size,
        crawlOutcome: complete ? 'complete' : 'partial',
      },
    };
  }

  return {
    outbox,
    deliver,
    findResumable,
    askCountries,
    run,
    /** "Stop this crawl": it is not continued, not even after a restart. */
    stop() {
      stopped = true;
      checkpoint.clear(dir);
    },
  };
}

module.exports = { LATE_MS, PUSH_PAUSE_MS, sentBatchId, createCrawlRunner };
