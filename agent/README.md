# concerts-metal scraper agent

A desktop **scraper agent**: instead of a server scraper (dead — Cloudflare Turnstile), it runs a
**real Chromium browser in a visible window** with a *persistent profile*. When the site asks
"are you human" (a Turnstile on its `check_bot.html`), you tick it in that window and the crawl
carries on by itself; the profile keeps that state across restarts for as long as the site's
session lives. It reads concerts
straight from the rendered DOM and **pushes them to the backend's `POST /api/ingest`** (outbound
HTTPS, bearer-token auth) — which hands them to `ingest_json.py` → the global concert tables.

Grew out of the PoC ([git history of `main.js`]); now split into modules.

## Modules

| file | role |
|------|------|
| `main.js`         | Electron lifecycle; owns the visible scrape window; wires everything |
| `config.js`       | config persisted in `userData` (`agent-config.json`) + env overrides |
| `scraper.js`      | `EXTRACTOR` (in-page microdata reader) + `crawl()` over countries/pages |
| `ingestClient.js` | `pushBatch()` → `POST /api/ingest`, `fetchUserCountries()` → `GET /api/ingest/countries`, with `Authorization: Bearer` |
| `crawlRun.js`     | one crawl from its first page to the last one delivered: ties `scraper.js`, the outbox and the checkpoint together; no Electron, so the tests run whole crawls |
| `crawlCountries.js` | which countries a run crawls: what users have active in the web app, or the agent's own list (see *Which countries are crawled*) |
| `outbox.js`       | pages the backend hasn't acknowledged yet (`userData/outbox/`), sent oldest first (see *Outbox*) |
| `scheduler.js`    | which slot is next + daily-with-jitter loop, no-overlap guard; the last slot is kept in `userData/schedule.json` (see *Schedule*) |
| `interference.js` | shared event bus (`challenge`/`progress`/`pushed`/`done`/`error`) |
| `loginAutofill.js`| pure helpers for the sign-in flow: detect limit/login/profile URLs + build the page-probe and the fill/submit scripts |
| `crawlCheckpoint.js` | how far the current crawl got (`userData/crawl-checkpoint.json`), so a restarted agent finishes it; pure planning functions + atomic file I/O (see *Resuming an interrupted crawl*) |
| `atomicWrite.js`  | write a file so that a kill leaves the old or the new one, never half of one |
| `metrics.js`      | Prometheus `/metrics` |
| `sessionCookies.js` | saves the site's session cookies (PHPSESSID) to `userData` and restores them on start: Chromium never writes session cookies to disk |
| `countries.js`    | pure country code↔name helpers (ICU-backed), shared by `config.js` and the Settings renderer: `resolveCountry`, `allCountries`, `normalizeCountryState` |
| `dashboard.*` / `settings.*` | the control window (status + activity + run) and the separate tabbed Settings window (Connection / Sign-in / Crawl) |

## ⚠️ The persistent profile holds the "you are human" state

`main.js` creates the scrape window with `webPreferences.partition: 'persist:cm'`. Two things in
`userData` decide whether the next run is asked again:

- **the site's PHP session** (`PHPSESSID`). This is where concerts-metal.com records that the
  check was passed. It is a session cookie, which Chromium keeps in memory only, so
  `sessionCookies.js` saves it to `userData/session-cookies.json` (mode 0600) after every page
  load and on quit, and restores it on start. Once the site forgets the session on its side, the
  check comes back: then a human ticks it again.
- **Cloudflare's `cf_clearance`** (a persistent cookie in `userData/Partitions/cm`). It is kept as
  well, but on its own it does not skip the site's check.

**Never rename the partition and never wipe `userData` on update**, or every run starts with the
check.

⚠️ **Also: do not change the app name.** Electron derives `userData` from the app name. `main.js`
pins `app.setName('concerts-metal-browser-poc')` so the profile path is stable regardless of
`package.json`. Changing the package `"name"` *without* that pin silently relocates `userData` to a
brand-new empty profile — the same as wiping `userData`.

## Run

```bash
cd agent
npm install        # one-time; the first start downloads Electron itself (bundles Chromium)

# Point at the backend + authenticate. The token must match the backend's
# INGEST_TOKEN (in the repo-root .env / the web service's environment).
CM_INGEST_TOKEN=$(grep '^INGEST_TOKEN=' ../.env | cut -d= -f2) \
CM_INGEST_URL=http://localhost:3000/api/ingest \
CM_RUN_ONCE=1 CM_COUNTRY=ge CM_MAX_PAGES=1 \
npm start
```

### Config / env vars

| env | meaning | default |
|-----|---------|---------|
| `CM_INGEST_TOKEN`  | bearer token for `/api/ingest` (**required to push**) | — |
| `CM_INGEST_URL`    | ingest endpoint URL | `http://localhost:3000/api/ingest` |
| `CM_COUNTRIES`     | comma-separated country codes: exactly these are crawled, not what users have active | — |
| `CM_COUNTRY`       | single country (shorthand) | — |
| `CM_MAX_PAGES`     | pages per country; `0` = all of them | `3` |
| `CM_RUNS_PER_DAY`  | `1` (once) or `2` (twice) daily | `2` |
| `CM_RUN_ONCE`      | crawl once, push, then quit (no scheduling) | — |
| `CM_METRICS_PORT`  | Prometheus `/metrics` listener port; `0` or `off` disables | `9464` |
| `CM_METRICS_HOST`  | address `/metrics` binds to; a non-loopback value (e.g. `0.0.0.0` for an in-cluster scrape) requires `CM_METRICS_TOKEN`, else the listener refuses to start | `127.0.0.1` |
| `CM_METRICS_TOKEN` | optional bearer token required on `/metrics` (unset: no auth) | — |
| `CM_LOGIN_EMAIL`   | concerts-metal sign-in email | — |
| `CM_LOGIN_PASSWORD`| concerts-metal sign-in password | — |
| `CM_LOGIN_MODE`    | `auto` / `fill` / `off` (see below) | `auto` |
| `CM_LOGIN_SUCCESS_MARKER` | URL substring that means "signed in" (your member id/slug, e.g. `u25849`) | — (auto-detect) |

Anything not set by env falls back to `agent-config.json` in `userData`, then built-in defaults.
All of this is editable in the **Settings** window (⚙ in the dashboard footer), split into three
tabs — **Connection** (backend URL + ingest token), **Sign-in** (email / password / mode / profile
marker), **Crawl** (countries, pages, schedule, launch). Saved to `agent-config.json` — never to the
repo (the password lives only in `userData`).

#### Which countries are crawled

At the start of every run the agent asks the web app (`GET <ingest URL>/countries`) for the union of
all users' active countries, and crawls those. A country a user has just enabled is in the next
scheduled run, with nothing to change here. One that no user has active any more is no longer
crawled; the log names it if it is on the agent's own list.

- **A user without any active country adds nothing.** In the web app that means "no country filter",
  so they see every concert there is. It doesn't mean "crawl every country there is": they see what
  the others' choices bring in.
- **The agent's own list** (below) is the fallback: for when the web app doesn't answer (3 tries), has
  no such route yet, or no user has a country active.
- **It can also override:** untick *Crawl the countries users have active in the web app* in Settings,
  or set `CM_COUNTRIES` / `CM_COUNTRY`, and exactly the own list is crawled. As with every setting, a
  choice saved in Settings wins over the environment.
- An interrupted crawl is continued with today's countries (see *Settings changed between the two
  starts?*); if the web app can't be reached just then, with the ones it had.

#### The agent's own list (Settings → Crawl)

Add a country by **name or ISO code** — type `Turkey` or `tr`, `Germany` or `de` — resolved via the
platform's own Intl/ICU data (so `countries.js` keeps no hand-maintained list). Each country sits in a
**roster** with a tick box: ticked → on the own list; unticked → kept here but **left out** of it; `✕`
removes it. Two persisted fields back this (reconciled by `config.load` → `normalizeCountryState`):
`countries` is the own list of codes (`next_<cc>_…`), and `countryRoster` is the
full `[{code,name}]` list including de-selected entries. `CM_COUNTRIES=fr,ge,…` still seeds the own
list on a fresh profile.

### Sign-in automation

concerts-metal gates the crawl: once Cloudflare passes it can drop you on **`limit.html`**, and
signing in unlocks the listings. The agent automates that whole chain. **Mode** (dashboard *Sign-in*
select / `loginMode`):

| mode | behaviour |
|------|-----------|
| `auto` *(default)* | on `limit.html` → open `login.html`; on `login.html` → fill creds **and click Sign in**; on landing back at your profile → **resume the crawl** |
| `fill` | on `login.html` → fill creds only; you click Sign in (and Continue) |
| `off`  | don't touch the sign-in form |

Field detection is heuristic (the live form is behind Cloudflare, so exact names aren't known):
password by `type=password`; the login field by `type=email` → a name/id/placeholder hint → the
visible text input just before the password box; the Sign-in button by `type=submit` → a button
labelled log in/sign in/connexion/valider/…. A **3-try cap** stops a wrong password from looping
`limit → login → submit`; it resets once you're past the gate.

**Cloudflare on `login.html`.** Opening the sign-in page can itself trip a *fresh* Cloudflare
check. The agent never injects the autofill into that interstitial — a DOM script looping inside a
live challenge can wedge it to a **blank/white screen** that only a reload clears. Instead it
**probes** what rendered (`buildLoginPageProbeScript`) and branches: a real form → fill it; a
human check (Cloudflare text, or a `challenges.cloudflare.com` / Turnstile iframe) → surface the
window so **you can solve the captcha**, no injection; a blank render → one capped reload to summon
the widget. So when a check is required you get the interactive challenge, not a dead white page.

**Resume signal.** After a successful sign-in concerts-metal lands you on your member profile
(e.g. `https://en.concerts-metal.com/u25849__Headbanger`). Set **Profile marker**
(`loginSuccessMarker`) to your member id or slug (`u25849` is enough) so the agent recognises that
page and auto-resumes a paused crawl. Leave it blank to auto-detect any `/u<digits>__…` profile path.

The agent checks for that page at two moments, because the sign-in can finish on either side of
the pause:

- **The profile page loads while the crawl is paused** (a slow sign-in, or you signed in by hand):
  the load resumes the crawl.
- **The sign-in finishes before the crawl pauses.** The crawl gives each page 2.5 s to settle;
  `limit → login → Sign in → profile` can be faster than that. Then the profile page's load came
  while nothing was paused, so it resumed nothing. That's why the crawl, just before it pauses, also
  looks at where the window already is. If that's the profile page, it doesn't pause at all.

Every pause is logged with the path it stopped at, e.g. `paused — redirected — … (at /login.html)`.

### What you'll see

A Chromium window opens on `https://en.concerts-metal.com/next_<cc>_p<page>.html`.

- If a **Turnstile / "Human Verification"** appears → **solve it in the window**. The agent
  surfaces the window and pauses; as soon as the window reaches a listing again (the check passed,
  with or without a click) it resumes on its own. With sign-in creds set, a sign-in resumes it
  too (see *Resume signal*). Continue is only needed when you sign in or register by hand in
  `off` mode, or the agent can't tell where it ended up.
- Console logs `[agent] …` progress and, on success, `[agent] ✅ ingested → {received, before, after, new, …}`.
- A debug copy of the last crawl is written to `out/last-run.json`.

## Outbox

A page is written to `userData/outbox/` **before** the first attempt to push it, and deleted once the
backend has acknowledged it. So a page that was read is lost neither to a backend that is down nor
to an agent that dies. `ingestClient.js` tries each push 4 times within a few seconds; if that
fails, the page waits and the crawl goes on.

- **When it is sent again:** with the next page of the same crawl (at most once a minute, so a
  backend that hangs doesn't slow the crawl down), at the end of the crawl, every 10 minutes between
  crawls, on start, and at the beginning of the next run.
- **Order:** strictly oldest first; nothing overtakes a page that waits. The backend dates a page by
  its arrival, so an old page that came after a newer one would overwrite its facts.
- **A late page** (more than an hour after it was read) goes under `<batchId>-late`. The backend
  counts how far each crawl of a country looked, to notice concerts that vanished from the site
  (`concert-tracker/lib/crawlCoverage.ts`), and takes a page's arrival for the time of the crawl. Its
  rule for batch ids doesn't match this one: the concerts are stored, but the page is no evidence
  that others are gone.
- **A page the backend refuses for its content** (400, 413) stays queued and is tried again at the
  next run, but doesn't hold up the others. Any other answer (401, 5xx, a login page) is about the
  backend, and everything waits.
- **A page the disk can't read** just now is treated the same way. Only a file that is gone or damaged
  is given up, or one of an earlier process that can't be read at the next run either. Its crawl
  doesn't count as complete then.
- **Such a page has an end:** once a newer crawl has delivered a page of the same country, it is
  dropped. That crawl reads the country anew, and the old page would only overwrite its facts.
- No limit on age or size: a whole crawl is a few MB.

The dashboard shows how many pages wait and since when. Metrics: `agent_outbox_pages`,
`agent_outbox_oldest_timestamp_seconds`; `agent_page_push_failures_total` counts the pages that
weren't taken when they were read. A crawl counts as `complete` in `agent_crawl_runs_total` only if
all its pages were delivered by its end.

## Schedule

`runsPerDay` slots a day, counted from `anchorHour`, each moved by up to `jitterMinutes` either way.

- **The next run is always armed**, whatever the last one did. A scheduled run that fails shows in the
  dashboard under *Next scheduled*, and in `agent_schedule_failures` (failures in a row; 0 once a run
  works). `agent_next_run_timestamp_seconds` is the next run.
- **A slot runs once.** The last one is kept in `userData/schedule.json`, written before the run
  starts. A run 40 minutes early doesn't come again at its slot's own time, also after a restart; a
  restart while a late run is being waited for doesn't lose it.
- Saving Settings applies a new cadence at once.

## Resuming an interrupted crawl

A rollout, a pod crash or OOM kill, a homeserver reboot, or a Quit used to throw away the crawl in
progress: the next one came with the schedule and started at p1. Now the agent writes down how far
it got and, on the next start, **finishes that crawl from the page it stopped at**, without waiting
for the schedule.

**The checkpoint** is `userData/crawl-checkpoint.json` (the `/data` volume in the pod). It holds the
run's `runId`, its countries and `maxPages`, the page each country has reached, the finished
countries, per-country totals, the counters and timestamps. It is rewritten (temp file +
`rename`, so a kill mid-write leaves the old or the new file, never half of one):

- when the crawl starts (a kill on p1 resumes too);
- after **every page the backend accepted** → "continue with the next page";
- when a country is finished → "continue with the next country". Finished means read to its end: a
  country that ended on an error keeps its page.

It has to be written as the crawl goes, not on exit: a SIGKILL or an OOM kill runs no exit code at
all. **It never moves past a page the backend hasn't taken.** While such a page waits in the outbox,
the crawl goes on and the checkpoint stays; once the page is delivered, it catches up. A resumed crawl
sends the pages in the outbox first and doesn't read them again.

**On start**, after the site session is restored, the agent reads it (`planResume`) and, if it is
usable, starts the crawl through `scheduler.runNow({ resume })`, the same no-overlap guard as a
scheduled run. It does this whatever *Run a crawl on launch* says (the crawl was already running and
nobody stopped it), and instead of the launch crawl. The log says:

```
[agent] resuming crawl 1766300000000-123456 from fr p9 (left: fr,ge,de,tr; ≤50 pages each)
```

**Why a repeated page is harmless.** The resume keeps the `runId`, so a page's `batchId`
(`<runId>-fr-p9`) is the same as in the first attempt. If the agent died after the backend took the
page but before the checkpoint was written, the page is pushed again, and `/api/ingest` ignores a
`batchId` it already has. (The writer also dedups concerts by `eventUrl`.) The final
`crawl totals` line and the push summary include what the first attempt did.

**When the checkpoint is deleted (no resume):**

| what happened | next start |
|---|---|
| the crawl read every country to its end (pages may still wait in the outbox) | nothing to resume |
| **Stop this crawl** (a manual stop means "don't continue") | nothing to resume |
| rollout / crash / OOM / reboot / Quit, also while paused on a check or a sign-in | **resumes** |
| last progress more than **6 h** ago | dropped (`not resuming: … too old …`), next scheduled crawl starts at p1 |
| resumed 3× in a row without reading a page further (a page that crashes the agent every time) | dropped, so the pod can't crash-loop on it |
| unreadable / unknown format | dropped |
| a page didn't load, even after retries (site or network down, or nobody passed the check within 15 min) | **kept**: the agent continues from that page after 10, 20, then 40 min, see below |
| a country ended on another error (its page couldn't be read) | **kept**: the other countries are crawled, then the rest of this one after the same 10, 20, 40 min |

Why 6 h: every interruption above is over in minutes (an hour or two at worst). The listings are
sorted by date and shift as concerts pass, so over hours "p9" moves by a few rows (overlap is free:
dedup), but over a day a resume could skip real concerts. And 6 h is half the default 12 h cadence:
past that, a full scheduled crawl is near anyway.

**Settings changed between the two starts?** The rest of the crawl runs under the **current**
settings, without redoing what is done:

- a country no longer to be crawled (dropped by its last user, or unticked in the own list) → not crawled, even if it was planned (or was the one in progress);
- a new country → added after the others;
- the country in progress goes first, the rest in Settings order;
- `maxPages` lowered below the page it stopped at → that country counts as finished; raised →
  it goes deeper.

The log lists each change: `settings changed since the crawl started — no longer wanted, skipped: de`.
If nothing is left, nothing is resumed. Settings saved *during* a crawl don't change that crawl (it
keeps its plan); they matter only if it gets interrupted.

`out/last-run.json` (debug dump) holds only what the current process scraped.

### A page that doesn't load is not the end of a country

A country ends on the first page with no concerts: that is how the end of the listing looks. A
page that failed to load used to look the same. Chromium shows its own error page, which has no
concerts on it, and `webContents.getURL()` still reports the URL that was asked for. So a network
blip, a 502 from the site or a hung load silently cut the country short, and the crawl moved on as
if it had no more pages.

The DOM can't tell these apart, but the browser knows how the load went. `loadURL()` now records
it: `did-fail-load` (main frame; `ERR_ABORTED` is ignored, that's a redirect replacing the
navigation), the HTTP status from `did-navigate`, and whether the 30 s safety timer had to end the
load. `loadFailure()` (pure, unit-tested) decides, for a page with no concerts on it:

| what happened | meaning |
|---|---|
| navigation failed, Chromium's `chrome-error:` page, HTTP 5xx / 429 / 408, or the load never finished | **didn't load**: retry |
| a human check, even one served with a 503 | the check handling; if nobody passes it in time, the page **didn't load** |
| 200 or 404 with no concerts | **end of the listing**: the country is done |

A page with concerts on it is used whatever the transport said.

**What happens when a page didn't load:**
1. `getPage()` tries it again after 10 s, 30 s and 60 s. Each retry is logged
   (`/next_fr_p12.html didn't load (ERR_INTERNET_DISCONNECTED (-106)) — retry 1/3 in 10 s`).
   This rides out short blips. A stop or a quit cuts the wait short.
2. If it still doesn't load, **the whole crawl stops there**, and not just the country. If the site
   or the network is down for minutes, every next page fails the same way, and ending each country
   on it would throw away the rest of the run.
3. The checkpoint already points at that page (it only moves past pages the backend accepted), so it
   is kept. The agent continues from that page after **10, then 20, then 40 min** (≈70 min of
   outage covered). The error panel and the log say when; the dashboard's *Next scheduled* shows the
   retry time if it comes first. A restart in the meantime continues at once. Each retry is a
   resume and counts toward the same 3-resumes-without-progress limit, so after the third failed
   retry the checkpoint is dropped and the next scheduled crawl starts from p1. A retry that reads
   at least a page further than the crawl ever got starts the backoff over, even if that page then
   waits in the outbox. Pages it does over (they come after an undelivered one) don't count.
4. A fresh crawl (Run now, the schedule) cancels a pending retry: it starts over anyway.

## The proof (M2 acceptance)

1. Run the command above. Solve the Turnstile once if shown → confirm `✅ ingested` with `new > 0`,
   and that the concerts appear in the backend DB.
2. **Run the exact same command again soon after → no check appears**: the log says
   `restored the site session (PHPSESSID, …)`, and the site still knows that session.

## In a container (Kubernetes)

`Dockerfile` builds an image that runs the same agent without a desktop. CI
(`.github/workflows/agent.yml`) tests, smoke-tests and publishes it as
`ghcr.io/vvyushmanov/concert-tracker-agent`; the fleet repo (`homeserver-fleet`,
`apps/concert-tracker/agent.yaml`) runs it on homeserver. One pod, five containers of this image:

| container | runs | why |
|---|---|---|
| `xvfb` (sidecar) | `Xvfb :99` | a virtual screen for the browser to draw on |
| `wm` (sidecar) | `openbox` | lets you move and close windows over VNC |
| `vnc` (sidecar) | `x11vnc` on 5901: VNC, plain and over WebSocket | you watch and drive the browser from any VNC client |
| `novnc` (sidecar) | `nginx` on 6080 (`novnc-nginx.conf`) | the same from a web browser: the noVNC page, and its WebSocket passed on to 5901 |
| `agent` | Electron (`--no-sandbox`) | the agent; profile on a PersistentVolume at `/data` |

They share the X socket through an `emptyDir` at `/tmp`. `tini` is PID 1 in each, so SIGTERM
reaches the agent, which saves the profile before it exits (`profile saved — quitting`).
Chromium renders in software (SwiftShader), no GPU needed, Turnstile included. WebGL too, because
`main.js` asks for it (`enable-unsafe-swiftshader`): without a GPU, Chromium no longer offers it by itself.

When a crawl pauses on the check, open **http://homeserver:6080/** (LAN or tailnet, any browser,
a phone too), tick the box, done. A VNC app works as well: `homeserver:5901`.

The page is [noVNC](https://github.com/novnc/noVNC), a VNC client written in JavaScript. Its files
are baked into the image (pinned release + checksum). How the browser reaches the screen:

```
browser ──> nginx :6080 ─┬─ /            the noVNC page (/opt/novnc)
                         └─ /websockify  WebSocket ──> x11vnc :5901 ──> Xvfb :99
```

- x11vnc speaks VNC over WebSocket by itself, so nginx only has to pass the connection on: no
  websockify, no Python in the image.
- Page and WebSocket share one origin, so noVNC needs no host or port. `defaults.json` only turns on
  autoconnect, reconnect and scaling to the window. URL parameters still win, e.g. `/?view_only=1`.
- Why not x11vnc's own web server (`-httpdir`): it serves one connection at a time and closes any
  idle connection as soon as another one arrives. Browsers open connections ahead of time, so now
  and then one of noVNC's modules came back empty and the page never started.
- x11vnc drops a WebSocket handshake without an `Origin` header. Browsers always send one; Node's
  built-in `WebSocket` doesn't, which is why the CI smoke test does the handshake by hand.

### Updating Electron

Electron supports its latest three majors, about half a year each
([schedule](https://releases.electronjs.org/schedule)). In `agent/`:

1. `npm install --save-dev electron@<version>`, and read its
   [breaking changes](https://www.electronjs.org/docs/latest/breaking-changes) for every major in between.
2. Build the image and crawl a stand-in for the site with it, as CI does. `test/image-crawl.js` says how, and
   also how to check that a profile written by the old version opens in the new one, and the other way round.

A merge to `main` rolls out to production.

## Note on WSL

Node is on your WSL host. On Windows 11, WSLg shows the Electron window on your Windows desktop
automatically. If no window appears, run from a Windows terminal instead (Node needed there too).
