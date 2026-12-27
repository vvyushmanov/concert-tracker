---
paths:
  - "concert-tracker/instrumentation.ts"
  - "concert-tracker/lib/{job*,deadline,metadataJobs,cityCoords,placeSearch,news*,hints,plays,notifications,telegram*}.ts"
  - "concert-tracker/lib/{metadata,providers,spotify,flights,setlists,googleCalendar,driveBackup,concertSearch}/**"
  - "concert-tracker/tests/fake-*.ts"
---
# Background jobs, outside providers, messages

## Jobs
- Every run has a row in `JobRun` (`lib/jobRuns.ts`): RUNNING, then DONE | PARTIAL | FAILED, or INTERRUPTED when its process is gone. `runTask()` gives it a deadline and lets one run at a time.
- `lib/jobSchedule.ts` looks once a minute which job is due, in those rows and the pages, so a restart forgets nothing. A new job's rule goes into `RULES` there, its name into `JOBS`. Due is a job with pages since its last good run, one that ended badly (after 30 min, 1, 2, 4, then 6 h; INTERRUPTED at once), and metadata, coords, vanished concerts, the calendars, the messages to users, the entry rules for visas, the copies of backups on Google Drive and the look at the pages of found concerts every day (the last three have nothing to do with crawled pages: `pages: false`). Nothing is while a page waits, or in a process's first 5 minutes. Flights, Spotify and the copies have a time of their own per concert and account (`nextAt`, set before asking, so nothing is asked twice).
- After a crawl, a minute after its last page: vanished concerts, coordinates, metadata. 15 minutes after it: double concerts are merged (more than 10 at once wait for an admin), the Google Calendars follow, the message about new concerts, the data check. When the merge went wrong, those three wait for its second try, not longer.
- The concert search (`lib/concertSearch/`, #344) runs once a day after all that. Pages keep it waiting but don't start it, and it is the only job that spends money: whatever asks its engine goes through `book()` (`budget.ts`) first. Whom somebody has just followed is searched for at once (`soon.ts`, #350): runs of the same job with the scope `at-once`, which no schedule looks at. What makes somebody due, a new way to follow or to add a country, calls `void searchSoon()`; the look once a minute finds it anyway.
- How far a run is (`lib/jobProgress.ts`, #192) is only in memory. A new step of `lib/metadata/run.ts` goes there too.
- During a rollout two processes overlap for some minutes: a job must bear that.

## Asking a provider (`lib/providers/`; `musicbrainz.ts` is a whole one)
```
const answer = await askAgain(() => ask(url, timeoutS, read), what, { tag, signal })
```
- An answer is `found`, `not_found`, `retryable` or `config_error` (`lookup.ts`). **Only `not_found` may be stored as "nothing there"** (`mbidCheckedAt`, `imageCheckedAt`, `coordsCheckedAt`, …; asked again after 30 days). A failure stores nothing: the next run asks again.
- Each answer is stored at once, in a transaction of its own: a run that is killed loses nothing.
- `clock.ts`: each provider has its turns, for all jobs of the process together. `guard.ts`: after repeated failures it is left alone for a while (`ProviderCooldown`), by every job. MusicBrainz sheds load at random with a 503: it is asked again at once, and paused only after ten lookups in a row were turned away (#157).
- Every request sent with `fetch` is counted by itself, by service, status and time (`lib/outbound.ts`, #396); give a new service its short name there. Pauses and limits come from `ProviderCooldown` and `lib/apiUsage.ts`: a limit of a new service goes there. The alerts and the dashboard are in the fleet repo. The app's own responses are counted the same way (`lib/inbound.ts`, #390).
- A quota that is used up is no failure of a run over everything: it ends DONE (`ProviderGuard.outOfQuota`, #389).
- Tests play a provider with `tests/fake-provider.ts`, which has the clock too, so nobody waits; the UI tests with `tests/fake-spotify.ts`. A test that asks a real one fails.

## Which source for what
- MBIDs: MusicBrainz's search by exact name; of a typed name nobody here has, the one the user chooses there (`lib/artistLookup.ts`). Spotify IDs: MusicBrainz's link for the MBID, never a search by name. Images: Fanart.tv, Spotify, then a Cover Art Archive front cover (`docs/ARTIST_IMAGES.md`). Coordinates: Nominatim. Last.fm isn't asked any more (#77).

## Telling users
- `lib/news.ts` says which concerts are new to a user since `User.notifiedUntil`, `lib/newsRules.ts` which of them they are told about (`NEWS_RULES`), `lib/newsDigest.ts` makes one `Notification` of it all, and `/?news=<id>` opens exactly those. The concerts page itself stays as wide as it is.
- The job `news` first tells what is due about saved trips (`lib/trips/reminders.ts`, #220), then the new concerts, without those it named for a trip. Something new about a trip goes through `holdTrip()` and `tell()` (`lib/trips/tell.ts`), which never tell twice.
- `lib/telegramOutbox.ts` sends it in Telegram too, once a minute, to those who connected a chat. What can't be sent in the end is under the bell.
