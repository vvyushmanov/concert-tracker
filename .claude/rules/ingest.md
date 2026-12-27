---
paths:
  - "concert-tracker/app/api/ingest/**"
  - "concert-tracker/app/admin/ingest/**"
  - "concert-tracker/lib/ingest*/**"
  - "concert-tracker/lib/ingest*.ts"
  - "concert-tracker/lib/{crawlCoverage,delisted,standing,lookAgain,duplicates,sameShow,sameEvening,tell,dataSanity}.ts"
  - "concert-tracker/tests/{same-*,tell*,ingest*}"
  - "agent/**"
---
# From the source site to the database

1. **`agent/`** crawls concerts-metal.com country by country, page by page, in a real browser: the site's bot check stops a plain HTTP client. It only reads pages and delivers them, one `POST /api/ingest` per page (`Bearer INGEST_TOKEN`). Which countries: those some user has active (`/api/ingest/countries`). **A merge that touches `agent/**` or `.github/workflows/agent.yml` rolls out to production at once.**
2. **`app/api/ingest/route.ts`** stores the page as an `IngestBatch` and answers 202.
3. **`app/api/ingest/worker.ts`**, in the web process, takes one batch at a time: PENDING → PROCESSING → DONE | PARTIAL | ERROR. The rows survive a restart: a PROCESSING one older than 5 minutes is taken again, and only the run that holds a batch completes it (`startedAt` of its own claim). A failure is tried up to 4 times. Then PARTIAL keeps only the records that weren't written, ERROR the whole page, both with the reason. Writes are idempotent: the same page twice changes nothing.
4. When no page has come for a while, the jobs that look after the catalogue run (`jobs.md`). `/admin/ingest` shows all of it (`lib/ingestHealth.ts`).

`INGEST_WORKER_ENABLED=false` turns the worker off (staging, UI tests). `INGEST_KEEP_PAYLOAD_DAYS=3` keeps stored pages for 3 days.

## What a record may overwrite
Of what the same source has said before (`lib/ingest/said.ts`):
- A field the source left out (null or blank) keeps the stored value. `ticket_links: []` is an answer (no offers) and clears it.
- Unless what it belongs to changed: no old venue in a new city, no old postal code at a new venue, no old last day after a new date, no old link of a new organizer.
- No `date_start`, or one that isn't YYYY-MM-DD: the record is rejected as `invalid` (#60).
- The writer finds a concert by its listing (`ConcertSource`, the number at the end of the URL): a renamed one keeps its number, a show posted again has a second one (#33). Never by `eventUrl`: that is the page to show, and a band's tour page is the page of all its dates (#345). An address without a listing's number is rejected as `invalid`, unless the record names the `artist` a search was asked about.
- What is one show (#89, #135): same days, city and headliner, and the same venue, an unknown one (TBD), or another one posted weeks later: it moved. Two venues posted together are two shows. Under two headliners it is one show when everybody of one lineup plays in the other and that one is right about the venue too. Lineups that only overlap are two. The concert says what the listing in its `eventUrl` says: the one that knows the venue, else the fuller lineup, else the later one.
- Cities: every spelling is a `CityMapping`, a city with its suburbs is one `CityNormalized` (once per country, without diacritics; `lib/cityGroups.ts`). A suburb lies within the city's reach (`suburbOf`), one of 100,000 or more inhabitants within half of it: neighbouring cities stay apart, also those an older rule had put together (`areTwoCities`). Which place a spelling is, and whose suburb, the list that comes with the app says (`lib/places.ts`, `tools/places.ts`); those it knows get coordinates at once, the others later (`lib/cityCoords.ts`). What is stored is regrouped only by an admin (`lib/regroup.ts`, /admin/ingest); saved trips follow (`lib/trips/regrouped.ts`), and the data check names what is left to do.

## What each source says (#345)
`ConcertSource` has a row for each source of a concert: `said` is what that one has said itself, `leads` marks the one the concert follows, `firstSeenAt`, `lastSeenAt` and `goneAt` say since when, when last, and since when it is missing. The part before the colon is its kind, and `ORDER` in `lib/tell.ts` says which kind leads:
- `cm:<number>`: a listing of concerts-metal.com (`lib/ingest/concert.ts`). `leadingOf` (`lib/sameShow.ts`) says which one speaks for them.
- `web:<artist's id>:<day>`: what a search has found of one artist, seen on a page by our own check (`lib/ingest/found.ts`, `FoundRecord` in `record.ts`). It has no number: `findEvening` (`lib/sameEvening.ts`) knows it, and the concert it belongs to, by artist, days and place. Answers differ from week to week, so what one leaves out stays; only `dropped` takes something back. `pages` are the addresses our check has seen it on, no others: the weekly look would take them for pages that dropped it. `lib/concertSearch/` asks, checks and hands it on once a day (#344, `docs/CONCERT_SEARCH.md`), in batches whose id begins with `web-`: whatever asks if the crawl is alive leaves those out (`OF_CRAWL` in `lib/crawlCoverage.ts`). A record's `claim` gets back what became of it.

**A concert shows what `tell()` (`lib/tell.ts`) makes of its sources:** the one that leads, its gaps filled from the others. Nothing else writes these columns: whoever writes, moves or ends a source calls `retell()` (`lib/ingest/retell.ts`) after it.

Two concerts that turn out to be one are merged by the job `duplicates` (`lib/duplicates.ts`): two listings by `lib/sameShow.ts`, one that only a search knows when all its answers mean the same other show. What nobody can decide is in the data check (`lib/dataSanity.ts`).

## Vanished concerts (#92, #349)
Each source by itself first (`ConcertSource.goneAt`; the concert is told anew without it, and nobody gets a message):
- A listing is gone once 3 crawls over at least 20 h looked where it should be and didn't find it (`lib/delisted.ts`). What a page held (`IngestBatch.listings`, `firstDay`) says how far a crawl looked (`lib/crawlCoverage.ts`): a page limit, a stopped crawl or a lost page never marks anything.
- What a search has found is looked for once a week on the pages that named it (`lib/lookAgain.ts`; it asks nobody and costs nothing). The second look in a row that opens a page and doesn't find it ends it; three weeks when it may only have gone to another page (taken down, no dates at all any more, a whole tour missing), or be on another of its pages that doesn't open; at once when the page says cancelled. When no page opens, that says nothing. What an admin has called wrong (`ConcertSource.wrongAt`, `lib/concertSearch/judge.ts`) stays gone, whatever page or answer has it there: this artist's source only, another artist's has to be judged itself. The same house on one other day: it moved, and the source says the new day.

`lib/standing.ts` makes one answer of them: a concert is on while a source has it, and `gone` when none does and all of its listings are gone, or all that searches have found. A source nobody has looked at for 15 days says nothing, so without the crawl nothing vanishes. Only `lib/delisted.ts` writes `Concert.delistedAt` of a stored concert and tells users; it is cleared when a source has the concert again, also under another number. Too many at once are a broken parser or check, and wait two or three weeks.
