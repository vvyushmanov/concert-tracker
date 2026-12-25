# The concert search

A second source of concerts beside the crawl of concerts-metal.com (#342): each artist somebody follows is
searched for on the web, through the Claude API, about once a week. The crawl knows one site and only metal;
the search knows every site, but only the artists it is asked about. What it finds is believed only when our
own check has seen it on the page it names.

## Setting it up

It is off, and costs nothing, until an admin turns it on in **Global settings**:

| Setting | |
|---|---|
| `CONCERT_SEARCH_KEY` | a key of the Claude API ([platform.claude.com](https://platform.claude.com)); `CONCERT_SEARCH_KEY` in the environment fills it on the first start |
| `CONCERT_SEARCH` | `off`; `keep`: it searches and checks, and only counts what it finds; `store`: that becomes concerts |
| `CONCERT_SEARCH_MONTH_USD` | what it may spend in a calendar month (UTC); empty: 20 |
| `CONCERT_SEARCH_PER_DAY` | questions a day; empty: 60 |
| `CONCERT_SEARCH_NEW_PER_USER` | of artists that only one user follows, so many are asked about for the first time in one run; empty: 40 |

Give the key a workspace of its own with a spending limit there, too. In December 2026 a question cost some
2.5 cents, and never more than 8.

**Start with `keep` for a few days.** It does everything but store, so the numbers show what storing would do.
What it found meanwhile isn't lost: with `store` the next run hands it on.

## How it works (`lib/concertSearch/`)

One run a day (the job `search`), when no page of a crawl waits:

1. **Who** (`due.ts`): once for all users. A week after the last answer if the artist has a concert to come,
   else after four; sooner, but never twice in a week, when somebody new follows them, a follower adds a
   country far away, or a concert of theirs has vanished.
2. **The money** (`budget.ts`): each question is written down before it is asked, at the highest price it can
   have, and corrected by what the answer says it used. So one that never comes back counts as well. A failed
   question is never repeated at once: it may be on the bill.
3. **The question** (`question.ts`, `claude.ts`): one per artist, for Europe and its neighbours and the
   countries far away that a follower has on their list, with the artist's own site if MusicBrainz knows one.
   Any change of it needs a new `VERSION`: a test sees to that. Sites whose pages our check can't read are
   left out for a while (`sites.ts`).
4. **The check** (`check.ts`, `lib/pageCheck/`): opens the pages the answer names and looks for artist, day and
   city. Stored is what was seen there, never what the answer says besides: a venue that isn't on the page is
   left out. A page that is down is tried in three runs.
5. **Storing** (`store.ts`): through the ingest queue, in batches whose id begins with `web-`. With `keep` the
   same writer does it in a transaction that is taken back.

Only the artist's name, the countries and what MusicBrainz knows of them are sent, never who follows them.

Every question is a row of `SearchAnswer`, every concert it named one of `SearchClaim`, with what became of it:
verdict, what was new, which concert. A run that is cut off goes on where it was. The text of an answer and the
words it cites are deleted after 90 days, the numbers stay.

**News.** The first answers name whole tours that were announced long ago. They are news only for who followed
the artist by then (`ArtistConcert.tellSince`), not for everybody who comes later.

## Its numbers (#348)

**Admin → Concert search** shows what it is set to and has spent, what became of the concerts it named (7 and 30
days beside the time before), why concerts were lost, the versions of the question side by side, the sites whose
pages can't be read, and the last questions with every concert and page. "Search now" asks about the next
artists at once, within the same limits.

What to look at:

- **Seen, of those the crawl knew**: how much of concerts-metal.com the search would replace. In the trials of
  December 2026 it was about 83%.
- **Cost of a new one**, and **In the next answer again**: answers differ from week to week, so one that is missing
  once says little.
- **Wrong, of those looked at**: no number finds a concert that our check has taken for right though it isn't.
  Somebody has to open the page. So **To look at** lists the new concerts that only the search knows, those with a
  single page first. "Wrong" (`judge.ts`) ends what was found for this artist there for good, also when its page
  still has it. If another artist's page has the concert, too, it stays, and is the next to look at; else who had
  saved it is told that it is no longer listed. "Undo" brings it back: what was judged in the last two weeks stands
  below the list.

The same numbers as JSON, with the newest cases of each way a concert is lost, for whoever improves the question
or the check: `tools/search-numbers.sh`, or `GET /api/ingest/search?days=30&examples=3` with the bearer
`METRICS_TOKEN`. Artists and pages are in them, no users.

For the monitoring `/api/ingest/metrics` has `concert_search_*`: the month's money and its limit, questions
answered and failed, concerts by verdict, and how many of the crawl's concerts were named and seen, each of the
last 7 days.

`tests/concert-search.test.ts` plays a whole run, `tests/search-numbers.test.ts` counts, `tests/search-question.test.ts` has the API. No test asks the real one.
