/*
 * main.js — Electron lifecycle + wiring for the concerts-metal scraper agent.
 *
 * Two windows:
 *   • dashboard  — control/status UI (config, live log, Run now). preload + IPC,
 *                  contextIsolation on, nodeIntegration off, sandboxed.
 *   • scraper    — the real visible Chromium that crawls concerts-metal with the
 *                  persistent profile; created lazily on the first crawl and
 *                  surfaced when a Turnstile needs a human.
 * Modules: config + scraper + ingestClient + scheduler + interference bus.
 *
 * ┌─ CRITICAL — DO NOT CHANGE ───────────────────────────────────────────────┐
 * │ The scraper window's webPreferences.partition MUST stay 'persist:cm', and │
 * │ the app name (below) MUST stay pinned. Electron derives userData (where    │
 * │ the persistent profile + Cloudflare clearance live) from the app name;     │
 * │ renaming either relocates/abandons the warmed profile. Keep both forever.  │
 * └───────────────────────────────────────────────────────────────────────────┘
 *
 * Run:
 *   cd agent
 *   CM_INGEST_TOKEN=<token> CM_INGEST_URL=http://localhost:3000/api/ingest npm start
 *   CM_RUN_ONCE=1 ... npm start     # headless: crawl once, push, then quit
 *   CM_AUTOSTART=0 ... npm start    # open the dashboard WITHOUT a launch crawl
 *   CM_COUNTRY=ge ... npm start     # single country
 */
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, dialog, session } = require('electron');
const fs = require('fs');
const path = require('path');

const config = require('./config');
const scraper = require('./scraper');
const ingest = require('./ingestClient');
const { createScheduler } = require('./scheduler');
const bus = require('./interference');
const sessionCookies = require('./sessionCookies');
const checkpoint = require('./crawlCheckpoint');
const agentMetrics = require('./metrics');
const {
  isLoginUrl, isLimitUrl, loginUrlFor, isSignedInLanding,
  buildLoginPageProbeScript, buildLoginAutofillScript,
} = require('./loginAutofill');

// Pin the app name → stable userData → stable 'persist:cm' profile. (See header.)
app.setName('concerts-metal-browser-poc');

// Single-instance: a second launch must NOT spin up a rival process against the
// same userData — that profile-lock collision can leave the new window unmapped.
// Instead the second launch exits and the already-running instance surfaces.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();
app.on('second-instance', () => showDashboard());

let scrapeWin = null;
let dashWin = null;
let settingsWin = null;
let scheduler = null;
let cfg = null;
let lastError = null;
let tray = null;
let isQuitting = false; // true once a real quit is in progress (vs. minimize-to-tray)
let crawlAborted = false; // set when the user picks "Stop this crawl" at a pause

// Linux system trays (especially under WSLg) are unreliable, so only turn the
// dashboard's close button into "minimize to tray" where the tray is
// dependable. Elsewhere the tray is a bonus menu and closing the window exits
// (so we never strand the user with an unrecoverable hidden window).
const HIDE_ON_CLOSE = process.platform !== 'linux';

// ── manual "Continue" gate ───────────────────────────────────────────────────
// When a crawl is redirected to a challenge / sign-in / register page, the agent
// PAUSES and hands the (full-navigation) scraper window to the user. It resumes
// when the user clicks Continue (dashboard banner or the floating prompt), when a
// sign-in auto-resumes it, or after a long timeout.
let awaitContinue = null; // resolver while paused
let awaitTimer = null;
let pauseWin = null;      // floating "Crawl paused" prompt (closable, unlike a native dialog)

function requestContinue(reason, timeoutMs = 900000) {
  // If somehow already waiting, release the previous one.
  if (awaitContinue) resolveContinue('superseded');
  return new Promise((resolve) => {
    awaitContinue = resolve;
    agentMetrics.metrics.verificationStarted();
    console.log(`[agent] verification: waiting (reason=${String(reason || '').split(' — ')[0]})`);
    sendToDash('agent:awaiting', { waiting: true, reason });
    updateTray();
    if (scrapeWin && !scrapeWin.isDestroyed()) { scrapeWin.show(); scrapeWin.focus(); }
    sendToDash('agent:status-update', buildStatus()); // scraper now visible → refresh Show/Hide label
    showPauseWindow(reason);
    // All resolution paths (incl. timeout) funnel through resolveContinue so the
    // prompt window is always torn down and the await never dangles.
    awaitTimer = setTimeout(() => resolveContinue('timeout'), timeoutMs);
  });
}

// A floating, always-reachable prompt shown on every pause so Continue isn't
// buried behind the scraper window. Its own BrowserWindow (not a native
// dialog.showMessageBox) precisely BECAUSE we must be able to close it
// programmatically — e.g. when sign-in auto-resumes the crawl. alwaysOnTop +
// parentless → it floats above the scraper window without blocking the
// interaction the user needs there. Buttons reuse the dashboard's continue/stop
// IPC (see pause.js); resolveContinue() is idempotent, so whichever path wins.
function showPauseWindow(reason) {
  if (pauseWin && !pauseWin.isDestroyed()) {
    try { pauseWin.show(); pauseWin.focus(); return; } catch { /* recreate below */ }
  }
  pauseWin = new BrowserWindow({
    width: 470,
    height: 250,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    title: 'Scraper Agent — action needed',
    backgroundColor: '#0b0d10',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  pauseWin.setMenuBarVisibility(false);
  pauseWin.loadFile(path.join(__dirname, 'pause.html'), { query: { reason: reason || '' } });
  // Capture this instance: if a later pause already swapped in a new prompt, a
  // stale 'closed' from the old one must NOT null the live reference.
  const mine = pauseWin;
  mine.on('closed', () => { if (pauseWin === mine) pauseWin = null; });
}

function closePauseWindow() {
  if (pauseWin && !pauseWin.isDestroyed()) { try { pauseWin.destroy(); } catch { /* noop */ } }
  pauseWin = null;
}

function resolveContinue(how) {
  if (!awaitContinue) return false;
  if (awaitTimer) { clearTimeout(awaitTimer); awaitTimer = null; }
  const r = awaitContinue;
  awaitContinue = null;
  closePauseWindow(); // tear down the floating prompt so it never lingers post-resume
  agentMetrics.metrics.verificationEnded(how);
  // how: 'timeout' | 'stop' | 'superseded' | 'manual' (the Continue button) |
  // 'auto' (listing reached by itself) | 'signed-in' (sign-in detected)
  console.log(how === 'timeout' ? '[agent] verification: timed out'
    : how === 'stop' || how === 'superseded' ? `[agent] verification: ended (${how})`
    : how === 'manual' ? '[agent] verification: resumed by user'
    : '[agent] verification: passed');
  sendToDash('agent:awaiting', { waiting: false });
  updateTray();
  r(how);
  return true;
}

// ── sign-in automation ────────────────────────────────────────────────────────
// concerts-metal gates the crawl: once Cloudflare passes it can drop us on
// limit.html, from which signing in unlocks the listings. Depending on loginMode:
//   'auto' — on limit.html navigate to login.html; on login.html fill the saved
//            creds and click Sign in (fully hands-off).
//   'fill' — on login.html fill the creds only; the user clicks Sign in.
//   'off'  — do nothing.
// Small attempt caps stop a wrong password (or a bouncing gate) from looping
// limit→login→submit forever; all reset the moment we land past the gate (any
// non-limit/non-login page). The pure detection/script helpers live in
// ./loginAutofill (unit-tested).
//
// login.html itself can trip a FRESH Cloudflare check. We must NOT inject the
// autofill script into that interstitial — a DOM script looping inside a live
// Cloudflare challenge can wedge it to a blank/white screen that only a manual
// reload clears. So handleLoginPage PROBES first and only fills the real form;
// on a check it surfaces the window for the human; on a blank render it nudges
// Cloudflare with a single reload to summon the interactive widget.
const AUTOLOGIN_MAX = 3;
const LOGIN_RELOAD_MAX = 2; // blank-screen reload nudges before we just surface it
let autoLoginAttempts = 0;
let limitNavs = 0;          // limit→login navigations (cap even if we never reach a form)
let loginReloads = 0;       // blank-login-page reload nudges

function haveLoginCreds() { return !!(cfg && (cfg.loginEmail || cfg.loginPassword)); }
function loginMode() { return (cfg && cfg.loginMode) || 'auto'; }
function signedInAt(url) {
  return isSignedInLanding(url, { mode: loginMode(), marker: cfg && cfg.loginSuccessMarker });
}
function surfaceScraper() {
  if (scrapeWin && !scrapeWin.isDestroyed()) { scrapeWin.show(); scrapeWin.focus(); }
}

// Bound to the scraper window's did-finish-load — runs on every settled nav.
function onScraperLoaded(wc) {
  const url = (() => { try { return wc.getURL(); } catch { return ''; } })();
  if (!url) return;
  if (isLimitUrl(url)) { handleLimitPage(wc, url); return; }
  if (isLoginUrl(url)) { handleLoginPage(wc); return; }
  // Past the gate. Reset every loop guard, then — if we landed on the member's
  // profile page — treat it as a successful sign-in and resume the paused crawl.
  // (Skipped in 'off' = full-manual.)
  autoLoginAttempts = 0; limitNavs = 0; loginReloads = 0;
  // Paused on a check, and the window has reached a concert listing by itself:
  // the check passed (the user solved it, or Turnstile let us through without a
  // click). Resume without waiting for the Continue button.
  if (scraper.isListingUrl(url) && resolveContinue('auto')) {
    bus.emit('progress', 'check passed — resuming the crawl');
    return;
  }
  // (The sign-in can also finish BEFORE the crawl pauses; resumeIfSignedIn
  // covers that case.)
  if (signedInAt(url) && resolveContinue('signed-in')) bus.emit('progress', 'signed in — resuming crawl');
}

// The crawl is about to pause because it didn't land on the listing it asked
// for. If the window is already on the member's profile page, the sign-in has
// finished: limit → login → Sign in → profile can all happen within the 2.5 s
// the crawl lets a page settle. The profile page's load then fired while
// nothing was paused, so onScraperLoaded had nothing to resume, and no later
// load would come. So look at where the window is now, and carry on. Bounded:
// getPage gives up after 5 tries, so a site that keeps bouncing us can't loop.
function resumeIfSignedIn(win) {
  const url = (() => { try { return win.webContents.getURL(); } catch { return ''; } })();
  if (!signedInAt(url)) return null;
  bus.emit('progress', 'signed in — resuming crawl');
  return Promise.resolve('auto');
}

function handleLimitPage(wc, url) {
  if (loginMode() !== 'auto' || !haveLoginCreds()) return;
  if (limitNavs >= AUTOLOGIN_MAX || autoLoginAttempts >= AUTOLOGIN_MAX) {
    surfaceScraper();
    bus.emit('progress', `auto sign-in gave up after ${AUTOLOGIN_MAX} tries — sign in manually in the scraper window, then Continue`);
    return;
  }
  limitNavs += 1;
  bus.emit('progress', 'limit page reached → opening the sign-in page');
  wc.loadURL(loginUrlFor(url)).catch(() => {});
}

// Decide what to do on login.html from what ACTUALLY rendered there (form vs.
// Cloudflare check vs. blank), so we never inject into a challenge.
function handleLoginPage(wc) {
  const mode = loginMode();
  if (mode === 'off' || !haveLoginCreds()) return;
  wc.executeJavaScript(buildLoginPageProbeScript(), true)
    .then((state) => {
      if (state === 'form') { fillLoginForm(wc, mode); return; }
      if (state === 'challenge') {
        // A human check stands between us and the form — hand it to the user.
        // (bus 'challenge' surfaces + focuses the window and logs "solve it".)
        bus.emit('challenge');
        bus.emit('progress', 'sign-in needs a human check — solve it in the scraper window, then Continue');
        return;
      }
      if (state === 'blank' && loginReloads < LOGIN_RELOAD_MAX) {
        // The check rendered as a white screen — a reload usually makes
        // Cloudflare draw the interactive widget. Nudge it (capped).
        loginReloads += 1;
        bus.emit('progress', `sign-in page came up blank — reloading to summon the check (${loginReloads}/${LOGIN_RELOAD_MAX})`);
        surfaceScraper();
        setTimeout(() => { try { if (!wc.isDestroyed()) wc.reload(); } catch { /* gone */ } }, 600);
        return;
      }
      // 'other' / 'error' / reloads exhausted: surface the window for the user.
      surfaceScraper();
    })
    .catch((e) => { surfaceScraper(); bus.emit('progress', 'sign-in probe failed: ' + (e && e.message)); });
}

// The real form is present — fill it (and, in 'auto', click Sign in). Counts each
// auto-submit so a bad password can't loop limit→login→submit endlessly.
const AUTOFILL_WORLD_ID = 1001; // any id > 0 other than Electron's own (999 is used for contextIsolation preloads)
function fillLoginForm(wc, mode) {
  loginReloads = 0; // a real form means Cloudflare cleared
  // The probe ran a moment ago; check the page is still the site's sign-in page
  // right before the password goes into it.
  if (wc.isDestroyed() || !isLoginUrl(wc.getURL())) return;
  const submit = mode === 'auto' && autoLoginAttempts < AUTOLOGIN_MAX;
  if (submit) autoLoginAttempts += 1;
  // An isolated world: the page shares the DOM but not our JS globals, so a
  // hostile page can't hook String/querySelector to read the password or fake
  // the location check inside the script.
  wc.executeJavaScriptInIsolatedWorld(AUTOFILL_WORLD_ID, [{ code: buildLoginAutofillScript(cfg.loginEmail, cfg.loginPassword, submit) }], true)
    .then((r) => {
      if (r === 'submitted') bus.emit('progress', `sign-in submitted (attempt ${autoLoginAttempts}/${AUTOLOGIN_MAX})`);
      else if (typeof r === 'string' && r.indexOf('filled') === 0) { surfaceScraper(); bus.emit('progress', 'sign-in form filled — click Sign in in the scraper window'); }
      else if (r === 'no-form') bus.emit('progress', 'on login.html but found no sign-in form to fill');
      else if (r === 'wrong-page') bus.emit('progress', 'the page changed before the sign-in form was filled — nothing filled');
    })
    .catch((e) => bus.emit('progress', 'sign-in auto-fill failed: ' + (e && e.message)));
}

// ── windows ────────────────────────────────────────────────────────────────
function createScrapeWindow() {
  scrapeWin = new BrowserWindow({
    width: 1280,
    height: 950,
    show: true,
    title: 'Scraper — concerts-metal.com',
    // ⚠️ The persistent profile keeps the site's "you are human" state — never change this.
    webPreferences: { partition: 'persist:cm' },
  });
  const wc = scrapeWin.webContents;

  // NOTE: this window is deliberately a FULL browser — the user drives it by hand
  // to solve Turnstile, register, and log in (which navigate freely, sometimes to
  // other hosts / popups). So we do NOT restrict navigation or window.open here.
  // It's the user's own trusted browsing surface; the pause/Continue flow (below)
  // hands control to them when interference is needed.

  // Drive the sign-in flow (limit → login → fill → submit) as the window navigates.
  wc.on('did-finish-load', () => { onScraperLoaded(wc); flushProfile(); });

  // Surface (and recover from) a crashed/hung remote renderer.
  wc.on('render-process-gone', (_e, details) => {
    bus.emit('error', new Error('scraper renderer gone: ' + (details && details.reason)));
    try { if (scrapeWin && !scrapeWin.isDestroyed()) scrapeWin.destroy(); } catch { /* noop */ }
  });
  wc.on('unresponsive', () => bus.emit('error', new Error('scraper window unresponsive')));

  // Closing the scraper window must NOT kill an in-flight crawl. While a crawl is
  // running we intercept the close and just HIDE the window — the crawl keeps going
  // in the background (re-show it any time from the dashboard). When idle (or on a
  // real app quit) we let it close normally so nothing lingers.
  scrapeWin.on('close', (e) => {
    const crawling = scheduler && scheduler.isRunning();
    if (!isQuitting && crawling && scrapeWin && !scrapeWin.isDestroyed()) {
      e.preventDefault();
      scrapeWin.hide();
      bus.emit('progress', 'scraper window hidden — crawl continues in the background');
      sendToDash('agent:status-update', buildStatus());
    }
  });
  scrapeWin.on('closed', () => { scrapeWin = null; sendToDash('agent:status-update', buildStatus()); });
  sendToDash('agent:status-update', buildStatus()); // window now exists & visible → refresh Show/Hide label
  return scrapeWin;
}

function ensureScrapeWindow() {
  if (!scrapeWin || scrapeWin.isDestroyed()) createScrapeWindow();
  return scrapeWin;
}

function createDashboardWindow() {
  dashWin = new BrowserWindow({
    width: 900,
    height: 760,
    show: true,
    title: 'Concerts-Metal Scraper Agent',
    backgroundColor: '#0b0d10',
    icon: path.join(__dirname, 'assets', 'tray.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  dashWin.setMenuBarVisibility(false);
  dashWin.loadFile(path.join(__dirname, 'dashboard.html'));
  dashWin.on('close', (e) => {
    // Closing the window minimizes to the tray instead of quitting the agent
    // (where the tray is dependable). A real quit sets isQuitting first.
    if (!isQuitting && tray && HIDE_ON_CLOSE) { e.preventDefault(); dashWin.hide(); }
  });
  dashWin.on('closed', () => { dashWin = null; });
  return dashWin;
}

// The tabbed Settings window (Connection / Sign-in / Crawl). Its own window so the
// dashboard stays lean (status + activity + run controls). Reuses the dashboard
// preload (window.agent) for config:get/save; the Countries widget resolves
// names↔codes in-page via countries.js. Created lazily, singleton, focuses if open.
function showSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.show(); settingsWin.focus();
    return settingsWin;
  }
  settingsWin = new BrowserWindow({
    width: 620,
    height: 660,
    show: true,
    parent: dashWin && !dashWin.isDestroyed() ? dashWin : undefined,
    title: 'Scraper Agent — Settings',
    backgroundColor: '#0a0c0f',
    icon: path.join(__dirname, 'assets', 'tray.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWin.setMenuBarVisibility(false);
  settingsWin.loadFile(path.join(__dirname, 'settings.html'));
  settingsWin.on('closed', () => { settingsWin = null; });
  return settingsWin;
}

function sendToDash(channel, payload) {
  if (dashWin && !dashWin.isDestroyed()) dashWin.webContents.send(channel, payload);
}

// ── tray ──────────────────────────────────────────────────────────────────
function showDashboard() {
  if (!dashWin || dashWin.isDestroyed()) return createDashboardWindow();
  if (dashWin.isMinimized()) dashWin.restore();
  dashWin.show();
  dashWin.focus();
  return dashWin;
}

function updateTray() {
  if (!tray) return;
  const running = scheduler ? scheduler.isRunning() : false;
  tray.setToolTip(
    awaitContinue ? 'Scraper Agent — waiting for you'
      : running ? 'Scraper Agent — crawling…'
      : 'Scraper Agent — idle'
  );
}

function createTray() {
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
    if (img.isEmpty()) { console.warn('[agent] tray icon missing — running without a tray'); return; }
    tray = new Tray(img);
    tray.setToolTip('Scraper Agent — idle');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open dashboard', click: () => showDashboard() },
      { label: 'Settings…', click: () => showSettings() },
      { label: 'Show scraper window', click: () => { if (scrapeWin && !scrapeWin.isDestroyed()) { scrapeWin.show(); scrapeWin.focus(); } } },
      { type: 'separator' },
      { label: 'Run crawl now', click: () => { if (scheduler) scheduler.runNow().catch((e) => bus.emit('error', e)); } },
      { type: 'separator' },
      { label: 'Quit', click: () => requestQuit() },
    ]));
    // Clicking the tray always surfaces the dashboard (reliable across WMs;
    // a stale isVisible() under WSLg could otherwise hide an off-screen window).
    tray.on('click', () => showDashboard());
  } catch (e) {
    console.warn('[agent] could not create tray:', e && e.message);
    tray = null;
  }
}

// Quit, but guard against killing a crawl mid-flight (incl. one paused for a
// manual challenge/sign-in — scheduler.isRunning() stays true the whole time).
function requestQuit() {
  if (scheduler && scheduler.isRunning()) {
    const choice = dialog.showMessageBoxSync(dashWin && !dashWin.isDestroyed() ? dashWin : undefined, {
      type: 'warning',
      buttons: ['Keep running', 'Stop & quit'],
      defaultId: 0,
      cancelId: 0,
      title: 'Crawl in progress',
      message: 'A crawl is currently running.',
      detail: 'Concerts already pushed to the backend are saved. The rest of this crawl continues '
        + 'from where it stopped when the agent starts again (within 6 h). To drop it instead, '
        + 'use "Stop this crawl" first.',
    });
    if (choice === 0) return; // user chose to keep it running
  }
  isQuitting = true;
  app.quit();
}

// The dashboard's "next" time: the scheduled run, or a pending load-failure
// retry if that comes first.
function nextRunIso() {
  const sched = scheduler && cfg && cfg.runsPerDay > 0 && scheduler.nextRunTime ? scheduler.nextRunTime : null;
  const next = retryAt && (!sched || retryAt < sched) ? retryAt : sched;
  return next ? next.toISOString() : null;
}

function buildStatus() {
  const scraperExists = !!(scrapeWin && !scrapeWin.isDestroyed());
  return {
    running: scheduler ? scheduler.isRunning() : false,
    nextRunAt: nextRunIso(),
    lastResult: scheduler ? scheduler.lastResult : null,
    lastError,
    scraperExists,
    scraperVisible: scraperExists && scrapeWin.isVisible(),
  };
}

// ── crawl checkpoint (see crawlCheckpoint.js) ──────────────────────────────
// The checkpoint is rewritten each time the crawl moves forward, so a restart
// (rollout, crash, reboot, quit) can carry on from there. Two moments must not
// touch it: after the user picked "Stop this crawl" (it's cleared then, and the
// rest of that crawl must not bring it back), and once the app is quitting (the
// windows are being torn down; the crawl loop may still race through its
// remaining countries with "window closed" errors, and must not record them as
// finished or delete the checkpoint the next start needs).
function checkpointDir() { return app.getPath('userData'); }
function checkpointFrozen() { return isQuitting || crawlAborted; }
function saveCheckpoint(cp) {
  if (checkpointFrozen()) return;
  try { checkpoint.write(checkpointDir(), cp); }
  catch (e) { console.warn('[agent] could not write the crawl checkpoint:', e && e.message); }
}
function clearCheckpoint() { checkpoint.clear(checkpointDir()); }

// After a page that never loaded (site or network down), the crawl stops with
// its checkpoint kept, and this timer continues it from that page later. A
// fresh crawl (Run now, the schedule) cancels it: that crawl starts over anyway.
let retryTimer = null;
let retryAt = null;
function cancelRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retryAt = null;
}
function scheduleLoadRetry(cp, f) {
  cancelRetry();
  const what = `${f.cc} p${f.page} didn't load (${f.reason})`;
  const delay = checkpoint.retryDelayMs(cp);
  if (delay == null) {
    clearCheckpoint();
    bus.emit('error', new Error(`${what}; gave up after ${checkpoint.MAX_RESUMES_WITHOUT_PROGRESS} retries — the next scheduled crawl starts from p1`));
    return;
  }
  retryAt = new Date(Date.now() + delay);
  bus.emit('error', new Error(`${what} — crawl stopped; it continues from there at ${retryAt.toISOString()} (in ${Math.round(delay / 60000)} min) or on the next start`));
  retryTimer = setTimeout(() => {
    retryTimer = null;
    retryAt = null;
    if (scheduler.isRunning()) return; // a crawl started meanwhile
    const resume = findResumableCrawl();
    if (resume) scheduler.runNow({ resume }).catch((e) => bus.emit('error', e));
  }, delay);
  sendToDash('agent:status-update', buildStatus());
}

// On start: is there an interrupted crawl to finish? Returns the resume plan, or
// null (after deleting an unusable checkpoint and saying why).
function findResumableCrawl() {
  const { cp, reason } = checkpoint.read(checkpointDir());
  if (!cp) {
    if (reason === 'unreadable') {
      bus.emit('progress', 'crawl checkpoint unreadable — dropped it');
      clearCheckpoint();
    }
    return null;
  }
  const plan = checkpoint.planResume(cp, { countries: cfg.countries, maxPages: scraper.pageLimit(cfg.maxPages) }, Date.now());
  for (const c of plan.changes) bus.emit('progress', `settings changed since the crawl started — ${c}`);
  if (!plan.resume) {
    bus.emit('progress', `not resuming: ${plan.reason}`);
    clearCheckpoint();
    return null;
  }
  return plan.resume;
}

// ── one crawl + push cycle ──────────────────────────────────────────────────
// opts.resume (from findResumableCrawl) continues an interrupted crawl: same
// runId, so every batchId is the same as in the first attempt and re-pushing a
// page the backend already has is a no-op.
async function runScrapeAndPush(opts = {}) {
  agentMetrics.metrics.crawlStarted();
  let result;
  try {
    result = await runScrapeAndPushInner(opts);
  } catch (e) {
    agentMetrics.metrics.crawlEnded('failed');
    throw e;
  }
  agentMetrics.metrics.crawlEnded(result.crawlOutcome); // null (nothing to crawl) is not counted
  return result;
}

async function runScrapeAndPushInner(opts = {}) {
  const resume = opts.resume || null;
  cancelRetry(); // this crawl is the retry, or a fresh one that makes it moot
  lastError = null;
  crawlAborted = false;
  updateTray();
  // Nothing ticked in Settings → nothing to crawl. Bail with a clear message
  // instead of opening the scraper window for an empty loop.
  if (!resume && (!cfg.countries || cfg.countries.length === 0)) {
    bus.emit('progress', 'no active countries — tick at least one in Settings → Crawl');
    const empty = { received: 0, scraped: 0, batches: 0, pushErrors: 0, crawlOutcome: null };
    bus.emit('done', empty);
    return empty;
  }
  const win = ensureScrapeWindow();

  // runId namespaces this crawl's batch ids so a re-run re-enqueues fresh batches
  // (page batchIds are idempotent WITHIN a run, so a retried push never dupes).
  const runId = resume ? resume.runId : `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const countries = resume ? resume.countries : cfg.countries;
  const maxPages = resume ? resume.maxPages : scraper.pageLimit(cfg.maxPages);
  // Counters carry over a resume, so the final summary covers the whole run.
  let queued = resume ? resume.counters.queued : 0;         // concerts the backend accepted
  let batches = resume ? resume.counters.batches : 0;       // pages successfully enqueued
  let pushErrors = resume ? resume.counters.pushErrors : 0; // pages that failed to enqueue (after retries)

  let cp = resume ? resume.checkpoint
    : checkpoint.create({ runId, countries, maxPages, now: Date.now() });
  saveCheckpoint(cp); // before the first page: a kill on p1 resumes too
  if (resume) {
    bus.emit('progress', `resuming crawl ${runId} from ${resume.from.cc} p${resume.from.page}`
      + ` (left: ${countries.join(',')}; ≤${maxPages} pages each)`);
  } else {
    bus.emit('progress', `crawl start: ${countries.join(',')} (≤${maxPages} pages each)`);
  }

  let countriesDone = 0;
  let countryErrors = resume ? (resume.counters.countryErrors || 0) : 0; // carried over a resume
  let loadFailure = null; // set if a page never loaded: the crawl stopped there
  const concerts = await scraper.crawl(win, {
    ...cfg, countries, maxPages,
    startPage: resume ? resume.startPage : 1,
    priorTotals: resume ? resume.priorTotals : {},
  }, {
    onChallenge: () => bus.emit('challenge'),
    onProgress: (m) => bus.emit('progress', m),
    // Pause the crawl and wait for the user to act in the scraper window.
    waitForContinue: (reason) => resumeIfSignedIn(win) || requestContinue(reason),
    // True once the user picks "Stop this crawl" — bails the whole crawl. Also
    // true once the app is quitting: don't start pages in a dying window.
    shouldAbort: () => crawlAborted || isQuitting,
    // Async delivery: push each scraped page to the backend queue, then scrape on.
    onPage: async (events, meta) => {
      if (!events.length) return;
      const batchId = `${runId}-${meta.cc}-p${meta.page}`;
      try {
        const res = await ingest.pushBatch(events, {
          url: cfg.ingestUrl, token: cfg.ingestToken, batchId, source: `${meta.cc} p${meta.page}`,
        });
        agentMetrics.metrics.pagePushed();
        queued += events.length;
        batches += 1;
        bus.emit('progress', `  ↑ queued ${meta.cc} p${meta.page}: ${events.length} (${(res && res.status) || 'accepted'})`);
        // The backend has this page: the next start continues after it.
        cp = checkpoint.pageAccepted(cp, {
          cc: meta.cc, page: meta.page, total: meta.total,
          counters: { queued, batches, pushErrors }, now: Date.now(),
        });
        saveCheckpoint(cp);
      } catch (err) {
        pushErrors += 1;
        agentMetrics.metrics.pagePushFailed();
        bus.emit('progress', `  ⚠ push ${meta.cc} p${meta.page} failed: ${err.message}`);
      }
    },
    onCountryDone: (cc, { total, error }) => {
      countriesDone += 1;
      if (error) countryErrors += 1;
      cp = checkpoint.countryDone(cp, { cc, total, error: !!error, now: Date.now() });
      saveCheckpoint(cp);
    },
    // The checkpoint already points at this page (it moves only past accepted
    // pages), so keeping it is all a later retry needs.
    onLoadFailure: (f) => { loadFailure = f; },
  });

  // Finished, or stopped by the user: either way there is nothing to resume.
  // A quit keeps the checkpoint (the next start continues the crawl), and so
  // does a page that never loaded (a timer continues from it, see above).
  if (isQuitting) { /* keep it */ }
  else if (loadFailure && !crawlAborted) scheduleLoadRetry(cp, loadFailure);
  else clearCheckpoint();

  // Local debug dump of everything scraped this run.
  try {
    const outDir = path.join(__dirname, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'last-run.json'), JSON.stringify(concerts, null, 2));
  } catch (e) {
    bus.emit('progress', 'could not write debug dump: ' + e.message);
  }

  if (pushErrors > 0) {
    bus.emit('error', new Error(`${pushErrors} page push(es) failed this run — see log; they'll re-send next crawl`));
  }
  // Complete = every country of this run finished without giving up on one: no
  // page that never loaded, no country ended by an error (verification timeout,
  // closed window...), no page lost to a failed push, no stop or quit.
  const complete = !isQuitting && !crawlAborted && !loadFailure && pushErrors === 0
    && countryErrors === 0 && countriesDone === countries.length;
  const result = { received: queued, scraped: concerts.length, batches, pushErrors,
    crawlOutcome: complete ? 'complete' : 'partial' };
  bus.emit('pushed', result);
  bus.emit('done', result);
  return result;
}

// ── lifecycle ────────────────────────────────────────────────────────────────
app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return; // a prior instance owns this profile
  watchClearanceCookie();
  const siteSessionRestored = restoreSiteSession(); // before the first page load
  cfg = config.load();
  if (!cfg.ingestToken) {
    console.warn('[agent] WARNING: ingestToken not set (CM_INGEST_TOKEN or in the dashboard) — pushes will fail.');
  }
  createDashboardWindow();
  const metricsPort = agentMetrics.resolvePort(process.env.CM_METRICS_PORT);
  if (metricsPort) agentMetrics.startServer({ port: metricsPort, host: process.env.CM_METRICS_HOST, token: process.env.CM_METRICS_TOKEN });

  // interference bus → console + dashboard
  bus.on('progress', (m) => { console.log('[agent]', m); sendToDash('agent:log', { level: 'info', msg: m }); });
  bus.on('pushed', (s) => {
    const msg = `queued ${s.received} concert(s) in ${s.batches} batch(es)`
      + (s.pushErrors ? `, ${s.pushErrors} failed` : '') + ` (backend ingests them async)`;
    console.log('[agent] ✅', msg);
    sendToDash('agent:log', { level: s.pushErrors ? 'warn' : 'ok', msg });
  });
  bus.on('done', () => { sendToDash('agent:challenge', false); sendToDash('agent:status-update', buildStatus()); updateTray(); });
  bus.on('challenge', () => {
    sendToDash('agent:log', { level: 'warn', msg: 'Turnstile detected — solve it in the scraper window' });
    sendToDash('agent:challenge', true);
    if (scrapeWin && !scrapeWin.isDestroyed()) { scrapeWin.show(); scrapeWin.focus(); }
  });
  bus.on('error', (e) => {
    lastError = e && e.message ? e.message : String(e);
    console.error('[agent] ❌', lastError);
    sendToDash('agent:log', { level: 'error', msg: lastError });
    sendToDash('agent:status-update', buildStatus());
    updateTray();
  });

  scheduler = createScheduler({
    runsPerDay: cfg.runsPerDay,
    anchorHour: cfg.anchorHour,
    jitterMinutes: cfg.jitterMinutes,
    runJob: runScrapeAndPush,
    log: (m) => bus.emit('progress', m),
    // Push fresh status on every scheduler state change (run start/end, next-run
    // armed) so the dashboard never gets stuck on "running…" after a crawl ends —
    // covers scheduled ticks, runNow, and the tray "Run crawl now" alike.
    onChange: () => { sendToDash('agent:status-update', buildStatus()); updateTray(); },
  });

  // Tray runs in the background (a real desktop install). Skip in headless
  // run-once mode, which has no UI lifetime to attach to.
  if (!process.env.CM_RUN_ONCE) createTray();

  // ── IPC (dashboard ↔ main) ──────────────────────────────────────────────
  ipcMain.handle('config:get', () => config.load());
  ipcMain.handle('config:save', (_e, partial) => {
    const merged = config.save(partial || {});
    cfg = config.load();
    // Re-arm the schedule to reflect any cadence change.
    scheduler.stop();
    if (cfg.runsPerDay > 0) scheduler.start();
    sendToDash('agent:status-update', buildStatus());
    return merged;
  });
  ipcMain.handle('settings:open', () => { showSettings(); return { ok: true }; });
  ipcMain.handle('agent:status', () => buildStatus());
  ipcMain.handle('agent:runNow', async () => {
    sendToDash('agent:status-update', { ...buildStatus(), running: true });
    try {
      const result = await scheduler.runNow();
      sendToDash('agent:status-update', buildStatus());
      return { ok: true, result };
    } catch (e) {
      lastError = e && e.message ? e.message : String(e);
      sendToDash('agent:status-update', buildStatus());
      return { ok: false, error: lastError };
    }
  });
  // Only surface the scraper window if it already exists (during a crawl).
  // Creating a blank one on demand makes a hard-to-close empty window (esp.
  // under WSLg software rendering); the window opens automatically on a crawl.
  ipcMain.handle('agent:showScraper', () => {
    if (scrapeWin && !scrapeWin.isDestroyed()) {
      scrapeWin.show(); scrapeWin.focus();
      sendToDash('agent:status-update', buildStatus());
      return { exists: true, visible: true };
    }
    return { exists: false, visible: false };
  });
  // Footer button: show ⇄ hide the scraper window. Hiding keeps the crawl running
  // in the background; the window only exists while/after a crawl has opened it.
  ipcMain.handle('agent:toggleScraper', () => {
    if (!scrapeWin || scrapeWin.isDestroyed()) return { exists: false, visible: false };
    if (scrapeWin.isVisible()) scrapeWin.hide();
    else { scrapeWin.show(); scrapeWin.focus(); }
    const visible = !scrapeWin.isDestroyed() && scrapeWin.isVisible();
    sendToDash('agent:status-update', buildStatus());
    return { exists: true, visible };
  });
  // Stop the current crawl. Sets the abort flag (honored at the next page/country
  // boundary) and, if the crawl is paused waiting for Continue, unblocks it as a
  // stop so it bails immediately instead of waiting out the pause.
  ipcMain.handle('agent:stop', () => {
    if (!scheduler || !scheduler.isRunning()) return { ok: false, error: 'no crawl running' };
    crawlAborted = true;
    clearCheckpoint(); // a manual stop means "don't continue this crawl", even after a restart
    const wasPaused = resolveContinue('stop');
    bus.emit('progress', wasPaused
      ? 'stop requested — halting the paused crawl'
      : 'stop requested — halting after the current page');
    return { ok: true };
  });
  // User clicked "Continue" after handling a challenge / sign-in in the window.
  ipcMain.handle('agent:continue', () => ({ ok: resolveContinue('manual') }));

  // Runtime flags (always honored, independent of saved config):
  //   CM_RUN_ONCE  → crawl once then quit (headless test)
  //   CM_AUTOSTART=0 → open the dashboard WITHOUT a launch crawl (dev)
  //
  // An interrupted crawl (see crawlCheckpoint.js) is resumed on every start,
  // whatever autoStartOnLaunch says: it was already running, and the user
  // didn't stop it. It takes the place of the launch crawl. It starts after the
  // site session is restored (or the first page meets the check again), and
  // through scheduler.runNow(), the same no-overlap guard as scheduled runs.
  const launchCrawl = !!process.env.CM_RUN_ONCE ||
    (cfg.autoStartOnLaunch && process.env.CM_AUTOSTART !== '0');
  setTimeout(() => {
    siteSessionRestored
      .then(() => {
        const resume = findResumableCrawl();
        if (resume) return scheduler.runNow({ resume });
        if (launchCrawl) return scheduler.runNow();
        return null;
      })
      .catch((e) => bus.emit('error', e))
      .finally(() => { if (process.env.CM_RUN_ONCE) { isQuitting = true; console.log('[agent] CM_RUN_ONCE — quitting'); app.quit(); } });
  }, 3000);

  // Scheduled cadence runs only when enabled (runsPerDay > 0) and not headless.
  if (!process.env.CM_RUN_ONCE && cfg.runsPerDay > 0) scheduler.start();
});

// Any genuine quit path (tray Quit, Cmd/Ctrl+Q, OS shutdown) flips this so the
// dashboard's close handler stops minimizing-to-tray and lets the app exit.
app.on('before-quit', () => { isQuitting = true; });

// ── keep the site's "you are human" state across restarts ───────────────────
// Two things live in the scraper profile and both must reach the disk:
//  • persistent cookies (cf_clearance): Chromium writes them lazily, about every
//    30 s, so a process killed in that window loses a fresh one → flushStore();
//  • the site's PHP session (PHPSESSID), which is where concerts-metal.com keeps
//    "passed the check". It is a session cookie that Chromium never writes to
//    disk → sessionCookies.save() / restore() (see sessionCookies.js).
// Both run after every scraper page load and once more on the way out.
function cmCookies() { return session.fromPartition('persist:cm').cookies; }

function flushProfile() {
  if (!app.isReady()) return Promise.resolve();
  const store = cmCookies();
  return Promise.all([store.flushStore(), sessionCookies.save(store, app.getPath('userData'))])
    .catch((e) => console.warn('[agent] profile flush failed:', e && e.message));
}

function restoreSiteSession() {
  return sessionCookies.restore(cmCookies(), app.getPath('userData'))
    .then(({ names, ageMs, reason }) => console.log(names.length
      ? `[agent] restored the site session (${names.join(', ')}), saved ${Math.round(ageMs / 60000)} min ago`
      : `[agent] no site session to restore (${reason})`))
    .catch((e) => console.warn('[agent] site session restore failed:', e && e.message));
}

// Log Cloudflare's clearance cookie (never its value): what was loaded from disk
// at start and every later change. That is how to tell "the profile lost it"
// from "the site asked again although it was there".
function describeCookie(c) {
  const exp = c.expirationDate ? new Date(c.expirationDate * 1000).toISOString() : 'session-only';
  return `domain=${c.domain} expires=${exp} partitioned=${!!c.partitionKey}`;
}
function watchClearanceCookie() {
  const cookies = cmCookies();
  cookies.get({ name: 'cf_clearance' })
    .then((list) => console.log(`[agent] cf_clearance at start: ${list.length ? list.map(describeCookie).join('; ') : 'none'}`))
    .catch(() => {});
  cookies.on('changed', (_e, cookie, cause, removed) => {
    if (cookie.name !== 'cf_clearance') return;
    console.log(`[agent] cf_clearance ${removed ? 'removed' : 'set'} (${cause}) ${describeCookie(cookie)}`);
  });
}

// Every way out ends here: tray Quit, closing the last window, and SIGTERM (how
// Kubernetes and systemd stop a process), which Electron itself turns into a
// normal app quit. will-quit can be postponed: hold it once, save, quit again.
let profileSavedOnQuit = false;
app.on('will-quit', (e) => {
  if (profileSavedOnQuit) return;
  e.preventDefault();
  isQuitting = true;
  flushProfile().finally(() => {
    profileSavedOnQuit = true;
    console.log('[agent] profile saved — quitting');
    app.quit();
  });
});

// With a dependable tray the agent keeps running in the background when its
// windows close; otherwise (Linux/WSLg, headless, or tray unavailable) closing
// the last window exits.
app.on('window-all-closed', () => { if (!tray || !HIDE_ON_CLOSE) app.quit(); });
