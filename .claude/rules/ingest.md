---
paths:
  - "concert-tracker/app/api/ingest/**"
  - "concert-tracker/app/admin/ingest/**"
  - "concert-tracker/lib/ingest*/**"
  - "concert-tracker/lib/ingest*.ts"
  - "concert-tracker/lib/{crawlCoverage,delisted,duplicates,sameShow,dataSanity,runScript}.ts"
  - "concert-tracker/scripts/**/*.py"
  - "concert-tracker/scripts/requirements.txt"
  - "concert-tracker/tests/{compare-writers*,same-show*,run-script*,ingest*}"
  - "agent/**"
---
# From the source site to the database

1. **`agent/`** crawls concerts-metal.com country by country, page by page, in a real browser: the site's bot check stops a plain HTTP client. It only reads pages and delivers them, one `POST /api/ingest` per page (`Bearer INGEST_TOKEN`). Which countries: those some user has active (`/api/ingest/countries`). **A merge that touches `agent/**` or `.github/workflows/agent.yml` rolls out to production at once.**
2. **`app/api/ingest/route.ts`** stores the page as an `IngestBatch` and answers 202.
3. **`app/api/ingest/worker.ts`**, in the web process, takes one batch at a time: PENDING → PROCESSING → DONE | PARTIAL | ERROR. The rows survive a restart: a PROCESSING one older than 5 minutes is taken again, and only the run that holds a batch completes it (`startedAt` of its own claim). A failure is tried up to 4 times. Then PARTIAL keeps only the records that weren't written, ERROR the whole page, both with the reason. Writes are idempotent: the same page twice changes nothing.
4. When no page has come for a while, the jobs that look after the catalogue run (`jobs.md`). `/admin/ingest` shows all of it (`lib/ingestHealth.ts`).

`INGEST_WORKER_ENABLED=false` turns the worker off (staging, UI tests). `INGEST_KEEP_PAYLOAD_DAYS=3` keeps stored pages for 3 days.

## Two writers, until #71 is done
`scripts/ingest_json.py` with `database/writer.py`, and `lib/ingest/` (`INGEST_WRITER=typescript`). They store the same: **a rule changes in both**, also `same_show.py` and `lib/sameShow.ts` (`tests/same-show-cases.json` holds those two together). `tests/compare-writers.ts` runs the same pages through each and compares.

A Python script is started by `lib/runScript.ts` and nowhere else (`tests/run-script.test.ts` checks), with a deadline in `DEADLINE_S`; it can be killed at any moment, so it saves as it goes, and returns 0 or 1. Python logs through `utils/logging_config.py` (`setup_logging()`, `get_logger(__name__)`). By hand: `python ingest_json.py --input-json page.json`; the last line is `INGEST_RESULT {...}`.

## What a crawled record may overwrite
- A field the source left out (null or blank) keeps the stored value. `ticket_links: []` is an answer (no offers) and clears it.
- Unless what it belongs to changed: no old venue in a new city, no old postal code at a new venue, no old last day after a new date, no old link of a new organizer.
- No `date_start`, or one that isn't YYYY-MM-DD: the record is rejected as `invalid` (#60).
- The writer finds a concert by its listing (`ConcertSource`, the number at the end of the URL) first, then by `eventUrl`: a renamed listing keeps its number, a show posted again has a second one (#33).
- What is one show (#89, #135): same days, city and headliner, and the same venue, an unknown one (TBD), or another one posted weeks later: it moved. Two venues posted together are two shows. Under two headliners it is one show when everybody of one lineup plays in the other and that one is right about the venue too. Lineups that only overlap are two. The concert says what the listing in its `eventUrl` says: the one that knows the venue, else the fuller lineup, else the later one.
- Cities: every spelling is a `CityMapping`, all of one place share a `CityNormalized` (once per country, without diacritics). The writer asks no provider: coordinates come later (`lib/cityCoords.ts`).

## Vanished concerts (#92, `lib/delisted.ts`)
`Concert.delistedAt` is set once 3 crawls over at least 20 h looked where the concert should be and didn't find it. What a page held (`IngestBatch.listings`, `firstDay`) says how far a crawl looked (`lib/crawlCoverage.ts`): a page limit, a stopped crawl or a lost page never marks anything. It is cleared when the concert is listed again, also under another number.
