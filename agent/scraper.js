/*
 * scraper.js — drive a real Chromium window over concerts-metal.com and read
 * concerts out of the rendered DOM.
 *
 * Lifted verbatim from the proven PoC (main.js): the in-page EXTRACTOR is a
 * faithful JS port of the Python html_extractor.py schema.org-microdata reader,
 * and getPage() polls while a Cloudflare/Turnstile challenge is on screen so a
 * human can solve it once. Parameterized by the BrowserWindow + hooks so main.js
 * owns the window lifecycle and the interference bus.
 *
 * Output objects use the snake_case keys ConcertDatabaseWriter.write_concerts()
 * consumes — no field mapping needed downstream.
 */

// In-page extractor — faithful JS port of concert-tracker html_extractor.py.
const EXTRACTOR = `(function () {
  const base = location.origin;
  const abs = (u) => { if (!u) return null; try { return new URL(u, base).href; } catch (e) { return u; } };
  const txt = (el) => (el ? (el.getAttribute('content') || '').trim() : null);

  const divs = Array.from(document.querySelectorAll('div[itemtype="https://schema.org/MusicEvent"]'));
  const events = divs.map((div) => {
    let event_name = null;
    div.querySelectorAll('meta[itemprop="name"]').forEach((m) => {
      if (event_name) return;
      if (!m.closest('div[itemprop="location"]')) event_name = (m.getAttribute('content') || '').trim();
    });
    const urlA = div.querySelector('a[itemprop="url"]');
    const event_url = urlA ? abs(urlA.getAttribute('href')) : null;

    const loc = div.querySelector('div[itemprop="location"]');
    let venue = null, city = null, country = null, postal_code = null;
    if (loc) {
      venue = txt(loc.querySelector('meta[itemprop="name"]'));
      const addr = loc.querySelector('div[itemprop="address"]');
      if (addr) {
        city = txt(addr.querySelector('meta[itemprop="addressLocality"]'));
        country = txt(addr.querySelector('meta[itemprop="addressCountry"]'));
        postal_code = txt(addr.querySelector('meta[itemprop="postalCode"]'));
      }
    }
    const performers = Array.from(div.querySelectorAll('div[itemprop="performer"]'))
      .map((p) => txt(p.querySelector('meta[itemprop="name"]'))).filter(Boolean);

    let organizer = null, organizer_url = null;
    const orgDiv = div.querySelector('div[itemprop="organizer"]');
    if (orgDiv) {
      organizer = txt(orgDiv.querySelector('meta[itemprop="name"]'));
      organizer_url = txt(orgDiv.querySelector('meta[itemprop="url"]'));
    }
    const ticket_links = Array.from(div.querySelectorAll('span[itemprop="offers"]')).map((off) => {
      const link = off.querySelector('a[itemprop="url"]');
      if (!link) return null;
      const t = { vendor: link.textContent.trim(), url: link.getAttribute('href') };
      const price = txt(off.querySelector('meta[itemprop="price"]'));
      const cur = txt(off.querySelector('meta[itemprop="priceCurrency"]'));
      if (price && cur) t.price = price + ' ' + cur;
      return t;
    }).filter(Boolean);

    return {
      event_name, event_url,
      date_start: txt(div.querySelector('meta[itemprop="startDate"]')),
      date_end: txt(div.querySelector('meta[itemprop="endDate"]')),
      venue, city, country, postal_code, performers,
      image_url: txt(div.querySelector('meta[itemprop="image"]')),
      organizer, organizer_url, ticket_links,
    };
  });

  const hay = (document.title + ' ' + location.pathname + ' ' + (document.body ? document.body.innerText.slice(0, 300) : '')).toLowerCase();
  const isChallenge = /check_bot|human verification|turnstile|just a moment/.test(hay) && events.length === 0;
  return { url: location.href, title: document.title, isChallenge, count: events.length, events };
})()`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Build the listing URL for a country code + page number. (pure / testable) */
function buildPageUrl(cc, page) {
  return `https://en.concerts-metal.com/next_${cc}_p${page}.html`;
}

/** True if `url` is a concert listing page (any country/page). (pure / testable) */
function isListingUrl(url) {
  try {
    const u = new URL(url);
    return /(^|\.)concerts-metal\.com$/.test(u.hostname) && /^\/next_[a-z]{2}_p\d+\.html$/.test(u.pathname);
  } catch { return false; }
}

function isDead(win) {
  return !win || win.isDestroyed() || win.webContents.isDestroyed();
}

const LOAD_TIMEOUT_MS = 30000;

/**
 * Navigate and wait for the load to stop. Resolves with what the browser said
 * about the load — this is the only place that knows it, and the DOM doesn't:
 *   failure  — the main-frame navigation failed (no network, DNS, TLS, reset…),
 *              as "<description> (<net error code>)", else null
 *   status   — HTTP status of the last main-frame navigation that committed
 *   timedOut — the load hadn't stopped after LOAD_TIMEOUT_MS
 * A failed load does NOT change webContents.getURL() (it still reports the URL
 * we asked for) and leaves Chromium's error page with no events in it, so
 * without these signals it looked exactly like an empty listing.
 */
function loadURL(win, url) {
  return new Promise((resolve) => {
    const info = { failure: null, status: null, timedOut: false };
    if (isDead(win)) { resolve(info); return; }
    const wc = win.webContents;
    let done = false;
    let timer = null;
    // ERR_ABORTED (-3) is not a failure: a redirect to the check page, or the
    // page's own script, replaced this navigation with another one.
    const onFail = (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) info.failure = `${desc || 'load failed'} (${code})`;
    };
    const onNavigate = (_e, _url, httpCode) => {
      if (typeof httpCode === 'number' && httpCode > 0) info.status = httpCode;
    };
    const finish = (timedOut) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      info.timedOut = !!timedOut;
      try {
        wc.removeListener('did-fail-load', onFail);
        wc.removeListener('did-navigate', onNavigate);
        wc.removeListener('did-stop-loading', onStop);
      } catch { /* window gone */ }
      resolve(info);
    };
    const onStop = () => finish(false);
    try {
      wc.on('did-fail-load', onFail);
      wc.on('did-navigate', onNavigate);
      wc.once('did-stop-loading', onStop);
      win.loadURL(url).catch(() => {}); // failures arrive through did-fail-load
    } catch { finish(false); return; } // window torn down between checks
    timer = setTimeout(() => finish(true), LOAD_TIMEOUT_MS); // safety
  });
}

/**
 * Did this page fail to load, rather than load with no concerts on it?
 * Returns the reason, or null. (pure / testable)
 *
 * Only a zero-event page is in question: a page with concerts on it is usable
 * whatever the transport said. A human check is not a load failure either (a
 * Cloudflare interstitial can come with a 503); getPage handles it as before.
 * Everything else that loaded — a 2xx, or a 404 for a page past the end — is a
 * genuine empty listing, i.e. the end of pagination.
 */
function loadFailure(load, res) {
  if (!res || res.count > 0 || res.isChallenge) return null;
  if (load && load.failure) return load.failure;
  if (typeof res.url === 'string' && res.url.startsWith('chrome-error:')) return "the browser's error page";
  const st = load && load.status;
  if (st && (st >= 500 || st === 429 || st === 408)) return `HTTP ${st}`;
  if (load && load.timedOut) return `no full load within ${LOAD_TIMEOUT_MS / 1000} s`;
  return null;
}

// Retries of a page that didn't load, before the crawl gives up on it: short
// network or site blips are over within these (~100 s in all).
const LOAD_RETRY_DELAYS_MS = [10000, 30000, 60000];

// Wait `ms`, but return false as soon as hooks.shouldAbort() says so (a stop
// or a quit must not sit out a minute-long retry delay).
async function waitUnlessAborted(ms, hooks) {
  const step = 500;
  for (let t = 0; t < ms; t += step) {
    if (hooks.shouldAbort && hooks.shouldAbort()) return false;
    await wait(Math.min(step, ms - t));
  }
  return !(hooks.shouldAbort && hooks.shouldAbort());
}

async function extract(win) {
  if (isDead(win)) return { isChallenge: false, count: 0, events: [], error: 'scraper window closed' };
  try { return await win.webContents.executeJavaScript(EXTRACTOR, true); }
  catch (e) { return { isChallenge: false, count: 0, events: [], error: e.message }; }
}

function currentUrl(win) {
  try { return (!isDead(win) && win.webContents.getURL()) || ''; } catch { return ''; }
}

function pathOf(u) {
  try { return new URL(u).pathname; } catch { return '?'; }
}

/** True if `landed` is the same page (by path) we asked for. */
function samePath(requested, landed) {
  try { return new URL(landed).pathname === new URL(requested).pathname; }
  catch { return false; }
}

/**
 * Load a listing page and return its extraction. If we DON'T land on the page we
 * asked for — redirected to a Cloudflare challenge, a sign-in, or a register
 * page — or a Turnstile is detected, the agent hands the full-navigation scraper
 * window to the user (hooks.waitForContinue) and retries on their Continue. A
 * genuinely empty listing (same URL, 0 events) is NOT interference — it just
 * means end-of-pagination. Headless callers (no waitForContinue) fall back to
 * polling the gate for ~3min.
 *
 * A page that didn't load (see loadFailure) is retried after each of
 * LOAD_RETRY_DELAYS_MS (hooks.loadRetryDelaysMs overrides, for tests); if it
 * still doesn't load, the result has `loadFailed: true` and an error — never
 * the "0 events" that would end the country as if it had no more pages.
 */
async function getPage(win, url, hooks = {}) {
  if (isDead(win)) return { isChallenge: false, count: 0, events: [], error: 'scraper window closed' };
  const retryDelays = hooks.loadRetryDelaysMs || LOAD_RETRY_DELAYS_MS;

  let attempts = 0;
  let loadFailures = 0;
  while (true) {
    const load = await loadURL(win, url);
    await wait(2500); // settle / JS render
    if (isDead(win)) return { isChallenge: false, count: 0, events: [], error: 'scraper window closed' };

    const res = await extract(win);
    const failure = loadFailure(load, res);
    if (failure) {
      loadFailures += 1;
      if (loadFailures > retryDelays.length) {
        return {
          isChallenge: false, count: 0, events: [], loadFailed: true, loadError: failure,
          error: `didn't load after ${loadFailures} tries: ${failure}`,
        };
      }
      const delay = retryDelays[loadFailures - 1];
      if (hooks.onProgress) {
        hooks.onProgress(`  ${pathOf(url)} didn't load (${failure}) — retry ${loadFailures}/${retryDelays.length} in ${Math.round(delay / 1000)} s`);
      }
      if (!(await waitUnlessAborted(delay, hooks))) {
        return { isChallenge: false, count: 0, events: [], error: 'stopped while waiting to retry' };
      }
      continue;
    }
    const onListing = samePath(url, currentUrl(win));
    if (!res.isChallenge && onListing) return res; // landed on the listing → done

    if (hooks.onChallenge) hooks.onChallenge();

    if (!hooks.waitForContinue) {
      // Headless fallback: poll for the gate to clear on its own.
      let waited = 0;
      let r = res;
      while ((r.isChallenge || !samePath(url, currentUrl(win))) && waited < 180000) {
        await wait(5000); waited += 5000;
        if (isDead(win)) break;
        r = await extract(win);
      }
      return r;
    }

    attempts += 1;
    if (attempts > 5) return { ...res, error: 'repeated interference — gave up after 5 tries' };
    const reason = res.isChallenge
      ? 'verification needed — solve it in the scraper window, then Continue'
      : 'redirected — sign in / register in the scraper window, then Continue';
    // Where we ended up, by path: tells a sign-in page from a check from a
    // profile page when reading the log afterwards.
    if (hooks.onProgress) hooks.onProgress(`paused — ${reason} (at ${pathOf(currentUrl(win))})`);
    const how = await hooks.waitForContinue(reason);
    if (how === 'timeout' || how === 'stop') {
      return {
        isChallenge: false, count: 0, events: [],
        error: how === 'stop' ? 'stopped by user' : 'paused — timed out waiting for Continue',
      };
    }
    // loop: re-load the requested listing now that the user has acted
  }
}

// "All pages" still ends somewhere, in case the site never returns an empty page.
const ALL_PAGES_CAP = 500;
// No crawl has gone past page 100 yet. If the site refuses deeper pages, that must
// not stop the crawl before the countries that come after (see crawl()).
const PROVEN_PAGES = 100;

/** The page limit to crawl with: 0 = every page the country has. (pure) */
function pageLimit(maxPages) {
  return maxPages === 0 ? ALL_PAGES_CAP : (maxPages || 3);
}

/** Two pages with exactly the same listings: the site repeats its last page. (pure) */
function samePage(a, b) {
  return a.length > 0 && a.length === b.length
    && a.every((e, i) => e.event_url && e.event_url === b[i].event_url);
}

/**
 * Crawl the configured countries/pages and return the combined concerts array.
 * @param {BrowserWindow} win
 * @param {{countries:string[], maxPages:number, pageDelayMs?:number,
 *          startPage?:number, priorTotals?:Object<string,number>}} cfg
 *   startPage / priorTotals continue an interrupted run (see crawlCheckpoint.js):
 *   the FIRST country starts at startPage, and priorTotals (finished countries
 *   plus the running total of the first one) are carried into the totals line.
 * @param {{onChallenge?:Function, onProgress?:(m:string)=>void, shouldAbort?:()=>boolean,
 *          onPage?:(events:object[], meta:{cc:string,page:number,total:number})=>Promise<void>|void,
 *          onCountryDone?:(cc:string, meta:{total:number, error:string|null})=>Promise<void>|void,
 *          onLoadFailure?:(f:{cc:string, page:number, reason:string})=>Promise<void>|void}} hooks
 *   onPage is awaited after each non-empty page — the agent uses it to push that
 *   page's batch to the backend before moving on (async delivery); `total` is the
 *   country's running total including this page. onCountryDone is awaited when a
 *   country is finished (last page, empty page, or an error that ends it) — NOT
 *   when the crawl is stopped part-way through it.
 *   A page that still doesn't load after getPage's retries STOPS THE WHOLE CRAWL
 *   (onLoadFailure, then no onCountryDone): when the site or the network stays
 *   down for minutes, every next page would fail the same way, and ending each
 *   country there would throw away the rest of the run. The caller keeps the
 *   checkpoint and continues from that page later. The exception is a page past
 *   PROVEN_PAGES while the country's p1 does load: the site refuses that page, so
 *   it ends its country with an error and the crawl goes on.
 *   cfg.maxPages 0 = until the country has no more pages.
 */
async function crawl(win, cfg, hooks = {}) {
  const countries = cfg.countries || ['fr', 'ge', 'de', 'tr'];
  const maxPages = pageLimit(cfg.maxPages);
  const baseDelay = cfg.pageDelayMs || 2200;
  const startPage = cfg.startPage || 1;
  const priorTotals = cfg.priorTotals || {};
  const all = [];
  const perCountry = { ...priorTotals };
  const aborted = () => !!(hooks.shouldAbort && hooks.shouldAbort());

  let loadFailed = null;
  for (let i = 0; i < countries.length && !loadFailed; i++) {
    const cc = countries[i];
    if (aborted()) { if (hooks.onProgress) hooks.onProgress('crawl stopped (by the user, or the agent is quitting)'); break; }
    let page = i === 0 ? startPage : 1;
    let total = i === 0 ? (priorTotals[cc] || 0) : 0;
    let error = null;
    let previous = [];
    let ended = false; // saw the end of the listing (an empty or repeated page)
    while (page <= maxPages) {
      if (aborted()) break;
      const url = buildPageUrl(cc, page);
      if (hooks.onProgress) hooks.onProgress(`→ ${cc} p${page} …`);
      const res = await getPage(win, url, hooks);
      // Past PROVEN_PAGES: is it this page, or the site / the network? p1 tells.
      const refused = res.loadFailed && page > PROVEN_PAGES
        && !(await getPage(win, buildPageUrl(cc, 1), hooks)).loadFailed;
      if (aborted()) break; // stopped during the check: the checkpoint stays here
      if (refused) {
        error = `p${page} ${res.error}`;
        if (hooks.onProgress) hooks.onProgress(`  ⚠ ${cc} ${error} — later ${cc} listings are missing, going on with the next country`);
        break;
      }
      if (res.loadFailed) {
        loadFailed = { cc, page, reason: res.loadError };
        if (hooks.onProgress) hooks.onProgress(`  ${cc} p${page} ${res.error} — stopping the crawl here`);
        if (hooks.onLoadFailure) await hooks.onLoadFailure(loadFailed);
        break;
      }
      if (res.error) { error = res.error; if (hooks.onProgress) hooks.onProgress(`  ${cc} p${page} error: ${res.error}`); break; }
      if (hooks.onProgress) hooks.onProgress(`  ${cc} p${page}: ${res.count} events`);
      if (res.count === 0) { ended = true; break; }
      if (samePage(res.events, previous)) {
        ended = true;
        if (hooks.onProgress) hooks.onProgress(`  ${cc} p${page} repeats p${page - 1} — end of the listing`);
        break;
      }
      previous = res.events;
      for (const e of res.events) { e._sourceCountry = cc; all.push(e); }
      total += res.count;
      // Hand this page's batch to the caller to push now, before scraping on.
      if (hooks.onPage) await hooks.onPage(res.events, { cc, page, total });
      page += 1;
      await wait(baseDelay + Math.floor(Math.random() * 1600)); // human-paced jitter
    }
    if (page > maxPages && !ended && hooks.onProgress) {
      hooks.onProgress(`  ⚠ ${cc}: stopped at the page limit (${maxPages}); later listings, if any, are missing`);
    }
    perCountry[cc] = total;
    if (!aborted() && !loadFailed && hooks.onCountryDone) await hooks.onCountryDone(cc, { total, error });
  }
  const sum = Object.values(perCountry).reduce((a, b) => a + b, 0);
  if (hooks.onProgress) hooks.onProgress(`crawl totals: ${JSON.stringify(perCountry)} → ${sum} concerts`);
  return all;
}

module.exports = {
  EXTRACTOR, LOAD_RETRY_DELAYS_MS, buildPageUrl, isListingUrl, loadURL, loadFailure, extract, getPage, crawl, pageLimit,
};
