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
| `CONCERT_SEARCH_AT_ONCE` | artists one user may have searched for at once in 24 hours; empty: 10; 0: none |
| `CONCERT_SEARCH_AT_ONCE_NEW_USER` | the same for a new user, once: they come with a whole list; empty: 100 |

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
   countries far away that a follower has on their list, with the artist's own site if MusicBrainz knows one,
   and the names other alphabets have for them (below). Any change of it needs a new `VERSION`: a test sees to
   that. Sites whose pages our check can't read are left out for a while (`sites.ts`).
4. **The check** (`check.ts`, `lib/pageCheck/`): opens the pages the answer names and looks for artist, day
   and city, under any of the artist's names. Stored is what was seen there, never what the answer says
   besides: a venue that isn't on the page is left out. A page that is down is tried in three runs.
5. **Storing** (`store.ts`): through the ingest queue, in batches whose id begins with `web-`. With `keep` the
   same writer does it in a transaction that is taken back.

**At once** (`soon.ts`, #350). Who has just followed somebody, or added a country far away, doesn't wait for the daily
run: with `store` their artists are asked about right then, five side by side, and the pages say "Looking for concerts
of…" until the answer is checked and stored. That takes about a minute for one artist, some ten for a list of a hundred.

- Asked is about whom nobody was asked in the last four weeks, and about countries that weren't in the last question. A
  second user who follows the same artist waits for the same answer. Who is still choosing countries has a minute and a
  half for it, so three new ones are one question.
- There is no queue: who is due is read from the follows and countries of the last 24 hours, after each of them and once
  a minute. So a restart loses nothing, and what is left after a day belongs to the daily run.
- Favorites come first, then artists without any concert, then the most played; and whoever has had the fewest questions
  today comes before the others. Each user has a limit of their own (above), and all of them together 70% of the month's
  money, so the daily run always has the rest. They don't count against `CONCERT_SEARCH_PER_DAY`.
- With `keep`, or where no job runs (`INGEST_WORKER_ENABLED=false`), nobody is asked at once.
- When the API is busy it tries again after five minutes; when the key is refused, or three questions in a row fail,
  after an hour.

**Who is meant** (`lib/artistLookup.ts`, `lib/artistNames.ts`, #350). A name typed in "Follow an artist" that nobody
here has is looked up at MusicBrainz before it becomes an artist: the only one of that name is followed at once, of
several the user chooses, and whom it doesn't know can be added as typed. So a typo isn't paid for, and the question
says which Gojira. Whoever is "none of these" never gets the MBID of one later (`Artist.mbidSource` = `none`). The
artist is kept under the name MusicBrainz has, or, if that is in another alphabet than what was typed, under the one
it has in those letters: Mgzavrebi, not მგზავრები. That and their names in other languages then go with the question
and the page check (`ArtistSearch.names`). Artists with a Latin name have none: it is on every poster. Names that are
other people's misspellings only help to find somebody.

Only the artist's name, the countries and what MusicBrainz knows of them are sent, never who follows them.

Every question is a row of `SearchAnswer`, every concert it named one of `SearchClaim`, with what became of it:
verdict, what was new, which concert. A run that is cut off goes on where it was. The text of an answer and the
words it cites are deleted after 90 days, the numbers stay.

**News.** The first answers name whole tours that were announced long ago. They are news only for who followed
the artist by then (`ArtistConcert.tellSince`), not for everybody who comes later. What was asked at once is no news for
whoever has just followed the artist: they see it on the page.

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

`tests/concert-search.test.ts` plays a whole run, `tests/search-at-once.test.ts` those that somebody waits for, `tests/search-numbers.test.ts` counts, `tests/search-question.test.ts` has the API. No test asks the real one.
