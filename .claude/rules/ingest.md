---
paths:
  - "concert-tracker/app/api/ingest/**"
  - "concert-tracker/app/admin/ingest/**"
  - "concert-tracker/lib/ingest*/**"
  - "concert-tracker/lib/ingest*.ts"
  - "concert-tracker/lib/{crawlCoverage,delisted,duplicates,sameShow,sameEvening,tell,dataSanity}.ts"
  - "concert-tracker/tests/{same-*,tell*,ingest*}"
  - "agent/**"
---
# From the source site to the database

1. **`agent/`** crawls concerts-metal.com country by country, page by page, in a real browser: the site's bot check stops a plain HTTP client. It only reads pages and delivers them, one `POST /api/ingest` per page (`Bearer INGEST_TOKEN`). Which countries: those some user has active (`/api/ingest/countries`). **A merge that touches `agent/**` or `.github/workflows/agent.yml` rolls out to production at once.**
2. **`app/api/ingest/route.ts`** stores the page as an `IngestBatch` and answers 202.
3. **`app/api/ingest/worker.ts`**, in the web process, takes one batch at a time: PENDING → PROCESSING → DONE | PARTIAL | ERROR. The rows survive a restart: a PROCESSING one older than 5 minutes is taken again, and only the run that holds a batch completes it (`startedAt` of its own claim). A failure is tried up to 4 times. Then PARTIAL keeps only the records that weren't written, ERROR the whole page, both with the reason. Writes are idempotent: the same page twice changes nothing.
4. When no page has come for a while, the jobs that look after the catalogue run (`jobs.md`). `/admin/ingest` shows all of it (`lib/ingestHealth.ts`).

`INGEST_WORKER_ENABLED=false` turns the worker off (staging, UI tests). `INGEST_KEEP_PAYLOAD_DAYS=3` keeps stored pages for 3 days.

## What a crawled record may overwrite
- A field the source left out (null or blank) keeps the stored value. `ticket_links: []` is an answer (no offers) and clears it.
- Unless what it belongs to changed: no old venue in a new city, no old postal code at a new venue, no old last day after a new date, no old link of a new organizer.
- No `date_start`, or one that isn't YYYY-MM-DD: the record is rejected as `invalid` (#60).
- The writer finds a concert by its listing (`ConcertSource`, the number at the end of the URL): a renamed one keeps its number, a show posted again has a second one (#33). Never by `eventUrl`: that is the page to show, and a band's tour page is the page of all its dates (#345). An address without a listing's number is rejected as `invalid`.
- What is one show (#89, #135): same days, city and headliner, and the same venue, an unknown one (TBD), or another one posted weeks later: it moved. Two venues posted together are two shows. Under two headliners it is one show when everybody of one lineup plays in the other and that one is right about the venue too. Lineups that only overlap are two. The concert says what the listing in its `eventUrl` says: the one that knows the venue, else the fuller lineup, else the later one.
- Cities: every spelling is a `CityMapping`, a city with its suburbs is one `CityNormalized` (once per country, without diacritics; `lib/cityGroups.ts`). A suburb lies within the city's reach (`suburbOf`), one of 100,000 or more inhabitants within half of it: neighbouring cities stay apart, also those an older rule had put together (`areTwoCities`). Which place a spelling is, and whose suburb, the list that comes with the app says (`lib/places.ts`, `tools/places.ts`); those it knows get coordinates at once, the others later (`lib/cityCoords.ts`). What is stored is regrouped only by an admin (`lib/regroup.ts`, /admin/ingest); saved trips follow (`lib/trips/regrouped.ts`), and the data check names what is left to do.

## What each source says (#345)
`ConcertSource` has a row for each source of a concert: `said` is what that one has said itself, merged by the same rules as above (`lib/ingest/said.ts`), `leads` marks the one the concert follows, `firstSeenAt`, `lastSeenAt` and `goneAt` say since when, when last, and since when it is missing. `cm:<number>` is a listing of concerts-metal.com, and `leadingOf` (`lib/sameShow.ts`) says which one leads. Before a release has filled them everywhere, `said` and `firstSeenAt` may be null.

`tell()` (`lib/tell.ts`) works out what a concert shows from what its sources say, and `findEvening` (`lib/sameEvening.ts`) which stored show a search has found for an artist. **Nothing uses them yet:** the writer has rules of its own, and `tests/ingest-page.test.ts` compares every concert it stores with `tell()`. Whoever changes one of the two changes both.

## Vanished concerts (#92, `lib/delisted.ts`)
`Concert.delistedAt` is set once 3 crawls over at least 20 h looked where the concert should be and didn't find it. What a page held (`IngestBatch.listings`, `firstDay`) says how far a crawl looked (`lib/crawlCoverage.ts`): a page limit, a stopped crawl or a lost page never marks anything. It is cleared when the concert is listed again, also under another number. Only a concert that has a `cm:` source can vanish: a crawl can't miss what it never had. `ConcertSource.goneAt` says the same of each listing by itself, and nobody is told.
