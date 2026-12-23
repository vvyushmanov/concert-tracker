# Concert Tracker - Architecture Guide for Claude Code

A full-stack concert tracking application that discovers upcoming concerts based on Last.fm music taste, with social features, interactive maps, and metadata enrichment.

## Rule number one: automate it, don't write a rule

When something has to happen every time, make it happen by itself, or make it impossible to skip: a hook, a CI check, a GitHub Action, a setting. Write a rule in prose only where that can't be done, or to say what the automation does. A rule gets forgotten, and every session pays for reading it.

## ⚠️ IMPORTANT: Python Environment

**ALWAYS use the project's virtual environment when executing Python scripts:**

```bash
# Correct way to run Python scripts:
~/lastfm-parser/venv/bin/python concert-tracker/scripts/sync_user_artists.py --user-id 1

# Correct way to run tests:
~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/run_tests.py

# NEVER use system python3 directly for project scripts
```

**Virtual Environment Location:** `venv/` (in project root)

## Project Overview

**Purpose**: Monitor upcoming metal/rock concerts for artists you listen to across specified countries.

**Key Features**:
- **Flexible artist sources**: followed by hand, synced from Last.fm (optional), or both
- A desktop agent (`agent/`, Electron) crawls concerts-metal.com and delivers its pages to the app
- Every concert is stored once for everybody; each user sees those of their artists and countries
- Interactive concert map with friend features
- User authentication and multi-user support
- Concert metadata enrichment (MBIDs from MusicBrainz, images, playcounts)
- Friend network for sharing concert interests
- Per-user concert tracking and interest management

## Project Structure

```
lastfm-parser/
├── concert-tracker/                # Main Next.js application
│   ├── app/                        # Next.js App Router
│   │   ├── api/                    # API routes
│   │   │   ├── concerts/           # Concert CRUD operations
│   │   │   ├── friends/            # Friend management & requests
│   │   │   ├── auth/               # NextAuth handlers
│   │   │   ├── settings/           # User settings & config
│   │   │   ├── map/                # Map data endpoints
│   │   │   ├── stats/              # User statistics
│   │   │   ├── admin/              # Admin panel endpoints
│   │   │   ├── artists/, user-artists/ # Search, follow, Last.fm sync
│   │   │   ├── metadata/           # A user's playcounts: refresh, status
│   │   │   └── ingest/             # The agent's pages: queue, worker, retry, metrics
│   │   ├── components/             # Shared React components
│   │   │   ├── AppShell.tsx        # The bars around every page (not /login)
│   │   │   ├── ProviderButtons.tsx # "Continue with Google / Spotify"
│   │   │   ├── nav.ts              # Navigation items, admin tools apart: add a page here
│   │   │   ├── TopBar.tsx          # Main nav from 1024 px, notifications, account
│   │   │   ├── BottomBar.tsx       # Main nav below 1024 px, "More" menu
│   │   │   ├── ConcertDrawer.tsx
│   │   │   ├── SpotifyPlayer.tsx   # Spotify's player, and a line-up whose performers open it
│   │   │   ├── Sheet.tsx           # Filters or a list: a bottom sheet on narrow screens
│   │   │   └── NotificationPanel.tsx
│   │   ├── [page routes]/          # Feature pages
│   │   │   ├── page.tsx            # Home/concerts list
│   │   │   ├── map/                # Interactive map
│   │   │   ├── concerts/[id]/      # Concert detail page
│   │   │   ├── trips/plan/         # A trip around a concert (#216)
│   │   │   ├── artists/            # Artist browse pages
│   │   │   ├── calendar/           # Calendar view
│   │   │   ├── countries/          # Country filters
│   │   │   ├── friends/            # Friend management UI
│   │   │   ├── notifications/      # Notification center
│   │   │   ├── settings/           # User settings
│   │   │   ├── admin/              # Admin tools: users, deliveries, global settings, audit log
│   │   │   ├── invite/[token]/     # Joining by an invitation (#196)
│   │   │   ├── welcome/            # The setup of a new user's first visit (#198)
│   │   │   └── login/              # Authentication
│   │   └── types/                  # TypeScript interfaces
│   ├── scripts/                    # Python CLI tools
│   │   ├── ingest_json.py          # Stores one delivered page (the ingest worker runs it, or lib/ingest/ with INGEST_WRITER=typescript)
│   │   ├── sync_user_artists.py    # A user's Last.fm library → UserArtist
│   │   ├── refresh_playcounts.py   # Their play counts from Last.fm again, for whom they follow
│   │   ├── config/                 # Configuration management
│   │   │   ├── manager.py          # DB-first config (singleton)
│   │   │   └── user.py             # User-specific config
│   │   ├── database/               # Database layer
│   │   │   ├── models.py           # SQLAlchemy ORM models
│   │   │   ├── writer.py           # Concert data insertion
│   │   │   ├── config.py           # DB engine setup
│   │   │   └── normalizers/        # Data normalization
│   │   ├── services/               # Last.fm; the web app asks everybody else (lib/providers/)
│   │   │   ├── lastfm_service.py   # Last.fm API client
│   │   │   └── provider_result.py  # What a reply of Last.fm means
│   │   ├── utils/                  # Shared utilities
│   │   │   ├── credentials.py      # Centralized credential loading
│   │   │   ├── validation.py       # ValidationResult, MBID format
│   │   │   ├── user_agent.py       # The one User-Agent for outside APIs
│   │   │   ├── job_result.py       # The JOB_RESULT line: what a job tells the web app about its run
│   │   │   └── logging_config.py   # Structured logging setup
│   │   ├── tests/                  # Integration tests
│   │   ├── requirements.txt        # Python dependencies
│   │   └── startup.sh              # Docker initialization (generate client, migrate, seed, start)
│   ├── prisma/                     # Database ORM
│   │   ├── schema.prisma           # Prisma schema (single source of truth, MariaDB via `mysql` provider)
│   │   └── migrations/             # Database migrations
│   ├── lib/                        # Shared utilities
│   │   ├── addCountry.ts           # Adds a country, and puts it on a user's list
│   │   ├── ingest/                 # Stores one delivered page, as ingest_json.py does (#71): page.ts, one concert.ts per record, city.ts, record.ts
│   │   ├── ingestHealth.ts         # What the Deliveries page shows of the queue
│   │   ├── jobRuns.ts              # A JobRun row for every background run: runJob() for a script, runTask() for code (a deadline, one run at a time)
│   │   ├── jobSchedule.ts          # Which job is due, looked up once a minute in those rows and the pages: a new job's rule goes into RULES
│   │   ├── jobHealth.ts            # What the Deliveries page and the metrics make of those rows
│   │   ├── dataSanity.ts           # Records that look wrong; read-only, runs after each crawl
│   │   ├── duplicates.ts           # Merges stored concerts that are one show, after each crawl; more than 10 wait for an admin
│   │   ├── marks.ts                # Stores a user's mark, notes and privacy of a concert (UserConcert)
│   │   ├── sameShow.ts             # Which listings are one show; the writer's same_show.py has the same rules
│   │   ├── jobProgress.ts          # How far a run is (#192), and its words: a new step of lib/metadata/run.ts goes here too
│   │   ├── pageConcert.ts          # What the browser gets of a concert on the concerts page: a new field of a row goes here (#12)
│   │   ├── concertDetail.ts        # One concert as its panel, its page and its calendar file need it
│   │   ├── concertLinks.ts         # Where the facts of a concert lead: the list, the calendar, Google Maps (venue, route, hotels)
│   │   ├── calendarEvent.ts        # A concert as a calendar entry: Google's link and the .ics file. All day: no start time is known
│   │   ├── news.ts                 # Which concerts are new to a user
│   │   ├── newsRules.ts            # Which of the new ones they are told about (their choice)
│   │   ├── newsDigest.ts           # The message after a crawl, and the list it opens (/?news=<id>)
│   │   ├── runScript.ts            # The one way to start a Python script: each has a deadline
│   │   ├── deadline.ts             # The same for work inside the web process
│   │   ├── providers/              # Asking an outside provider (#71): lookup.ts what a reply means, clock.ts whose turn it is, guard.ts its pause;
│   │   │                           #   musicbrainz.ts, fanart.ts, coverArt.ts, spotifyPhotos.ts, nominatim.ts
│   │   ├── metadataJobs.ts         # Runs the metadata job: for the schedule, a new follow, a button; one after another
│   │   ├── metadata/               # What it does: job.ts the steps, mbids.ts, spotifyIds.ts, images.ts (docs/ARTIST_IMAGES.md)
│   │   ├── cityCoords.ts           # Coordinates of new cities, after a crawl
│   │   ├── placeSearch.ts          # The search for a home city in the settings
│   │   ├── telegram*.ts            # The same message in Telegram (docs/TELEGRAM.md): client, connecting, text, sending
│   │   ├── spotify/                # A user's Spotify (docs/SPOTIFY.md): account.ts connects, collect.ts gets plays, count.ts counts them,
│   │   │                           #   token.ts gives everybody access, sources.ts + artists.ts import artists, follows.ts keeps two lists in step,
│   │   │                           #   historyFile.ts reads the history file in the browser, history.ts stores it
│   │   │                           #   playlist.ts + concertSongs.ts: a concert's songs, also as a playlist
│   │   ├── oauth/                  # To Google or Spotify and back (docs/SIGN_IN.md): flow.ts for both, ticket.ts opens the session
│   │   ├── google/api.ts           # Who somebody is at Google
│   │   ├── identities.ts           # Which account signs in as whom; invites.ts, account.ts, users.ts: joining, passwords, a new user
│   │   ├── setlists/               # What bands have played lately, from setlist.fm (docs/SETLISTS.md)
│   │   ├── plays.ts                # Play counts to show: Last.fm's plus Spotify's. Pages read them through here only
│   │   ├── trips/                  # A trip around a concert (docs/TRIPS.md): load.ts what it is made of, rules.ts the plan, costs.ts, address.ts
│   │   ├── flights/                # Flight times and prices (docs/FLIGHTS.md): job.ts asks, read.ts shows
│   │   └── prisma.ts               # Prisma client singleton
│   ├── ui-tests/                   # The app in a real browser (Playwright): tools/ui-tests.sh
│   ├── patches/                    # A fix of React that Next 15 doesn't have (#189); `npm run build` applies it
│   ├── auth.ts                     # NextAuth configuration
│   ├── middleware.ts               # Request authentication
│   ├── Dockerfile                  # Production container
│   ├── Dockerfile.dev              # Development container
│   ├── package.json                # Node dependencies
│   └── tsconfig.json               # TypeScript config
├── agent/                          # The Electron agent that crawls concerts-metal.com
├── docker-compose.yml              # The production image on one machine, without a cluster
├── docker-compose.dev.yml          # Development compose
├── .env.example                    # Configuration template
├── docs/                           # Architecture documentation
└── README.md                       # Getting started
```

## Technology Stack

### Frontend
- **Next.js 15**: React framework with App Router, Server Components
- **React 18.3**: UI component library
- **TypeScript 5.6**: Type-safe development
- **TailwindCSS 3.4**: Utility-first CSS
- **NextAuth 5.0-beta**: Authentication & session management
- **Leaflet 1.9.4**: Interactive maps
- **date-fns 3.0**: Date utilities

### Backend
- **Next.js API Routes**: TypeScript-based REST API
- **Prisma 5.22**: ORM with automatic migrations
- **MariaDB 11.8**: the single database backend, via Prisma's `mysql` provider (`prisma/schema.prisma`); low-memory profile in `scripts/mariadb.cnf`
- **NextAuth**: Credential-based authentication

### Python Scripts
- **SQLAlchemy 2.0**: ORM for Python
- **Requests**: HTTP client
- **python-dotenv**: Environment configuration
- **PyMySQL**: MySQL/MariaDB connector (pure Python)

### DevOps
- **k3s + Flux**: production and staging, from the fleet repo
- **Docker & Docker Compose**: images, local development
- **Alpine Linux**: Lightweight base images
- **Prisma Migrations**: Database versioning

## Database Schema

### Core Models

```
User
├── id (PK)
├── username (unique)
├── hashedPassword ('' = none: they sign in with Google or Spotify, #196)
├── role (USER | ADMIN)
├── lastLoadAt, seenUntil (the visit behind the "New" view, #40), notifiedUntil (the last message about new concerts, #9)
└── relationships: concerts, artists, settings, friends, notifications, telegramChat, spotifyAccount, identities, invites

Identity (#196, docs/SIGN_IN.md)
├── userId + provider (google | spotify; unique), provider + subject (its ID there; unique, capitals count), name (to show)
└── signs in as this user. Never found by an email address; the last way in can't be disconnected (lib/identities.ts)

Invite (#196)
└── tokenHash (the link itself is stored nowhere), createdById, expiresAt (7 days); deleted when somebody joins

Artist
├── id (PK)
├── name (unique)
├── mbid (MusicBrainz ID)
├── imageUrl
├── imageSource (fanart | spotify | coverart, best first: docs/ARTIST_IMAGES.md)
├── spotifyId (from MusicBrainz's link for the MBID, #178, or chosen by a user, #179: spotifyIdSource), spotifyCheckedAt (it has none)
└── relationships: concerts (via ArtistConcert junction)

Concert
├── id (PK)
├── eventName
├── eventUrl (unique)
├── dateStart / dateEnd (Unix timestamps)
├── venue, postalCode
├── cityMappingId (FK)
├── countryId (FK)
├── performers (JSON array)
├── ticketLinks (JSON array)
├── imageUrl
└── relationships: artists (via ArtistConcert junction), users (via UserConcert)

ArtistConcert (Junction)
├── id (PK)
├── artistId (FK)
├── concertId (FK)
├── isPrimary (Boolean - marks headliner)
├── unique constraint: (artistId, concertId)
└── follows the lineup (#57): a record with every performer removes the links of artists
    who left it and makes its first performer the headliner; a filtered write
    (matched_artists) and a listing that doesn't own the content only add

ConcertSource (one listing on the source site)
├── sourceId (PK, "cm:<number>" from the URL's trailing -<number>.html)
├── concertId (FK), eventUrl
├── lastSeenAt (its record last reached the writer), listedAt (it was last on a crawled
│   page, even if that record was skipped or rejected)
└── the writer finds a concert by this first, then by eventUrl: a renamed
    listing keeps its number, a reposted show adds a second listing (#33).
    What is one show (#89, database/same_show.py and lib/sameShow.ts): same days, city and headliner, and
    the same venue, an unknown one (TBD), or another one posted weeks later: it moved.
    Two venues posted together are two shows. Under two headliners (#135) it is one show
    when everybody of one lineup plays in the other and that one is right about the venue
    too: a band's own evening at a festival, one bill in two orders. Lineups that only
    overlap are two. The concert says what the listing in its eventUrl says: the one that
    knows the venue, else the fuller lineup, else the later one. A second listing under
    another headliner that names somebody the concert's bill doesn't is looked up again as
    if new, once the concert's own listing was seen too: a rename may be on its way to both

Concert.delistedAt (#92): vanished from the source, probably cancelled or moved
├── IngestBatch.listings + firstDay (what a page held) say how far each crawl of a
│   country looked (lib/crawlCoverage.ts)
├── lib/delisted.ts sets it once 3 crawls over at least 20 h looked where the concert
│   should be and didn't find it; cleared when it is listed again, also under
│   another number (same day, city and an artist in common)
└── a page limit, a stopped crawl or a lost page never marks anything

ConcertAlias
├── oldId (PK, id of a duplicate merged away: lib/duplicates.ts), concertId (FK)
└── old links (/?concert=<oldId>, /concerts/<oldId>) resolve to the survivor

ProviderCooldown (#64)
├── provider (PK: musicbrainz | fanart | spotify | coverartarchive | nominatim | aviasales | ignav | setlistfm), nextAttemptAt, reason
└── written by ProviderGuard after repeated failures; every job skips the
    provider until nextAttemptAt. A 503 with a short Retry-After is no failure of
    this kind: MusicBrainz sheds load at random, so it is asked again at once, and
    paused only after ten lookups in a row were turned away (#157). A provider lookup is FOUND / NOT_FOUND /
    RETRYABLE / CONFIG_ERROR (lib/providers/lookup.ts; services/provider_result.py for Last.fm): only NOT_FOUND
    may be cached (mbidCheckedAt, imageCheckedAt, coordsCheckedAt), at once and
    each in its own transaction: a run that is killed loses nothing (#65). A failure
    stores nothing and the run ends as PARTIAL, or FAILED if a write failed

JobRun (#65, lib/jobRuns.ts)
├── one row per run of a background job: job (metadata | coords | delisted | duplicates | news | data-sanity | flights | spotify),
│   scope ("artist-12", "u1", "u1-playcounts"; NULL: everything that is due), startedBy (schedule | user)
├── outcome: RUNNING, then DONE | PARTIAL | FAILED, written only while it is still RUNNING; exitCode,
│   summary and error, the last two in the script's own words (its JOB_RESULT line)
├── of a script: exit 0 is DONE; 2 PARTIAL, if the script said so itself; the rest, a kill and a deadline FAILED
├── INTERRUPTED: its process is gone. A process that has run for 5 minutes, longer than two overlap in
│   a rollout, says so of RUNNING rows older than that which aren't its own
├── how far a run is (#192) is only in the memory of the process that runs it (runsHere()); a run that was
│   stopped has its last position in the summary
├── the schedule (lib/jobSchedule.ts) reads them once a minute, so a restart forgets nothing: due is a job with pages
│   since its last good run, one that ended badly (after 30 min, 1, 2, 4, then 6 h; INTERRUPTED at once), and
│   metadata and coords every day. Nothing is while a page waits, or in a process's first 5 minutes.
│   flights and spotify still have timers of their own
└── kept for 30 days, the last good run of each job for longer

FlightOffer (#39, docs/FLIGHTS.md)
├── concertId + origin (departure airport) + kind (month: Aviasales | live: Ignav) (PK)
├── nextAt: set before asking, so nothing is asked twice; price NULL = asked, no flight
└── ProviderUsage (provider, day, requests): what the paid source's limits are checked against

ArtistSetlist (#17, docs/SETLISTS.md)
├── artistId (PK), nextAt (not asked again before), songs (JSON: [name, at how many of the last shows])
└── ConcertPlaylist (userId, concertId): the playlist on Spotify (#182); basis: what it was made from
    SpotifySong (Spotify's artist ID, name): which track a song is

UserConcert
├── userId (FK)
├── concertId (FK)
├── status (NONE | INTERESTED | GOING; "saved" = the last two, #35)
├── notes (Text)
├── isPrivate (Boolean)
└── tracks user interest in concerts

UserArtist
├── userId (FK)
├── artistId (FK)
├── playcount, playcount12month (Last.fm's numbers), playcountAt (when they were read)
├── viaSpotify (followed from the user's Spotify and not touched since, #179)
├── extraPlays, extraPlays12 (what Spotify adds to them, #165: docs/SPOTIFY.md; show the sum, lib/plays.ts)
├── favorite (Boolean, the user's own mark, #15: a filter on Concerts, Calendar and Map; a Last.fm sync never touches it)
└── tracks user's artist listening stats

SpotifyAccount (#165, docs/SPOTIFY.md)
├── userId (PK), refreshToken (encrypted, lib/secretBox.ts), connectedAt (it lasts 180 days)
├── state (ok | retry | refused | ended), problem, nextAt (set before asking)
├── pullFollows, pushFollows, followsNextAt (#179: compare both lists of followed artists once a day)
├── SpotifyFollow (userId, spotifyId): whom the comparison has seen there; it only ever adds
├── SpotifyFileRange (userId, fromAt, toAt): the time the user's own history file covers (#180); no collected play in it
└── SpotifyPlay (userId, playedAt, trackId): one row per play, collected every half hour or from the file;
    stays when the user disconnects, unless they delete it

Country
├── id (PK)
├── name (unique, e.g., "Turkey")
├── code (unique, ISO 3166-1 alpha-2, e.g., "tr")
└── relationships: concerts, cities

CityNormalized
├── id (PK)
├── normalizedCity (e.g., "istanbul")
├── countryId (FK)
└── unique: (normalizedCity, countryId)

CityMapping
├── id (PK)
├── originalCity (e.g., "Istanbul", "İstanbul")
├── normalizedCity relation
├── countryId (FK)
├── latitude, longitude (geocoded coordinates)
├── source (manual | geocoded | text_normalized)
└── Note: uses binary collation in MySQL to preserve diacritics

Friendship
├── id (PK)
├── userId (requester)
├── friendId (recipient)
├── status (PENDING | ACCEPTED | DECLINED)
└── relationships: both directions to User

Notification
├── id (PK)
├── userId (recipient)
├── type (FRIEND_REQUEST | FRIEND_ACCEPTED | CONCERT_GONE | CONCERT_BACK | NEW_CONCERTS | SPOTIFY)
├── fromUserId (FK - who triggered it)
├── concertId (FK), or concertIds (JSON array: a NEW_CONCERTS message about several, #9)
├── inApp (false: for Telegram only, the bell doesn't show it)
├── telegramAt (to be sent in Telegram, not before this; NULL: nothing to send), telegramTries
├── message (Text)
├── read (Boolean)
└── auto-trims to 100 per user

Setting (Global config)
├── key (unique)
├── value (JSON-compatible)
├── valueType (string | int | bool | json)

UserSetting (Per-user config)
├── userId, key (unique pair)
├── value, valueType
└── includes: MAP_PRIVACY_GLOBAL, HOME_CITY, NEWS_RULES, TRIP_LIMITS, SETUP (docs/CONFIGURATION_HIERARCHY.md)

UserActiveCountry
├── userId, countryId (unique pair)
└── tracks countries user is monitoring
```

### Key Relationships
- **Many-to-Many**: Artist ↔ Concert (via `ArtistConcert`)
- **One-to-Many**: Country ↔ CityNormalized ↔ CityMapping ↔ Concert
- **User-Concert**: Per-user interest tracking (UserConcert, UserArtist)
- **Social**: Friendship (bidirectional with status), Notification

## Data Flow Architecture

### Concert Discovery & Storage

```
1. DELIVERY
   agent/ (Electron, its own container)
   ├── Crawls concerts-metal.com country by country, page by page
   └── POST /api/ingest, one batch per page (Bearer INGEST_TOKEN)

2. INGEST
   app/api/ingest/
   ├── route.ts stores the batch in IngestBatch and answers 202
   ├── worker.ts, inside the web process, takes one batch at a time
   │   └── ingest_json.py → ConcertDatabaseWriter, or lib/ingest/ (no user: concerts are everybody's)
   │       ├── Normalizes cities (original → normalized mapping)
   │       ├── Links artists via ArtistConcert junction
   │       └── Creates/updates Concert, Artist, ConcertSource
   ├── a record that can't be stored stays in the batch and is retried; what never
   │   works ends as PARTIAL (some records) or ERROR (the whole page)
   ├── a minute after the last batch (lib/jobSchedule.ts): vanished concerts (lib/delisted.ts), the coordinates
   │   (lib/cityCoords.ts) and the metadata (below)
   ├── 15 minutes after it: stored concerts that are one show are merged (lib/duplicates.ts;
   │   more than 10 at once wait for an admin, on /admin/ingest), then the message about new
   │   concerts (below) and the data check (lib/dataSanity.ts)
   └── /admin/ingest shows the queue, the last page and each country's last crawl
       (lib/ingestHealth.ts); "Retry all" there puts PARTIAL and ERROR back. Below: how each
       background job last ended, and how much waits for it (lib/jobHealth.ts)

3. METADATA ENRICHMENT
   lib/metadata/job.ts, in the web process (lib/metadataJobs.ts: when; one run over many artists at a time)
   ├── MBIDs: MusicBrainz's search by name, one artist at a time (1.1 s apart)
   ├── Spotify IDs: MusicBrainz's links by MBID, 50 artists at once (docs/SPOTIFY.md)
   ├── Images, by MBID or Spotify ID (docs/ARTIST_IMAGES.md)
   │   ├── Fanart.tv (OPTIONAL), then Spotify (OPTIONAL), then a Cover Art Archive front cover
   │   └── Updates Artist.imageUrl + imageSource
   ├── each answer is stored at once; "nothing found" is asked again after 30 days, a failure by the next run
   └── play counts are Last.fm's: refresh_playcounts.py, for one user, when they press the button

4. PRESENTATION
   Frontend (Next.js)
   ├── API routes fetch from Prisma
   ├── Components render concerts with enriched data
   └── User interactions stored in UserConcert
```

### User-Specific Data Flow

```
Last.fm library (optional)
├── POST /api/artists/sync → sync_user_artists.py --user-id {userId}
│   └── The artists above the user's MIN_PLAYCOUNT → UserArtist
└── POST /api/metadata/refresh → refresh_playcounts.py --user-id {userId}, then the metadata of their artists
    └── GET /api/metadata/status says whether it still runs

Following by hand
└── POST /api/user-artists

User Views Concerts
└── GET / (app/page.tsx)
    ├── Fetches the concerts of the user's artists in their active countries (lib/concerts.ts)
    ├── Includes the user's mark and notes (UserConcert)
    ├── Loads UserArtist playcount stats
    └── Renders in concert grid/map

User Marks Interest
└── PATCH /api/concerts/{id}
    ├── Updates UserConcert.status (INTERESTED | GOING | NONE)
    └── Triggers friend notifications (if public)
```

### Social Features Flow

```
Friend Discovery
└── GET /api/friends
    ├── Finds accepted Friendship records
    ├── Loads friend stats: concert count, upcoming concerts
    └── Returns friend list with stats

Concert Sharing
└── Map Filter: Select friends
    ├── GET /api/map/concerts?friendIds=[1,2,3]
    ├── Fetches concerts attended by selected friends
    ├── Respects MAP_PRIVACY_GLOBAL user setting
    ├── Returns union of concerts
    └── Shows on interactive Leaflet map with markers

New Concerts (#9)
└── lib/newsDigest.ts announceNewConcerts(), at the end of a crawl (a background job of its own, `news`)
    ├── what is new (lib/news.ts) since User.notifiedUntil, among the concerts of the user's list
    ├── of that, what fits NEWS_RULES: favorites always, the others all / by country and
    │   distance from home / none. The Concerts page itself stays as wide as it is
    ├── one Notification for all of it; nothing fits: none. notifiedUntil moves on either way
    ├── a tap opens /?news=<notification id>: exactly those concerts
    └── lib/telegramOutbox.ts sendDue(), once a minute, sends it in Telegram to those who connected a chat
        (docs/TELEGRAM.md); a failure is tried again, and in the end it is under the bell

Notifications
└── Friendship state changes
    ├── POST /api/friends/requests (create request)
    ├── PATCH /api/friends/{id} (accept/decline)
    ├── Creates Notification record
    ├── Capped at 100 per user
    └── The bell asks for new ones every 30 seconds (AppShell.tsx)
```

## API Endpoints

### Concert Management
- `GET /api/concerts/past?before=` - The user's past concerts, a page at a time (the list); with `from=` too, all of those days (a month of the calendar, #140)
- `GET /api/concerts/{id}` - Concert detail
- `GET /api/concerts/{id}/songs` - What will probably be played, as far as it is known, and the user's playlist of it; `?ask=1` asks setlist.fm first
- `GET /api/concerts/{id}/calendar` - The concert as an `.ics` file (#232)
- `POST /api/concerts/{id}/playlist` - Make that playlist on Spotify, or bring it up to date (`{ everybody }`)
- `GET /api/concerts/{id}/trip` - What else of the user's list fits into a trip there, and what it costs
- `PATCH /api/concerts/{id}` - Update user interest/notes

### Map & Visualization
- `GET /api/map/concerts` - Filtered concerts for map (with friend overlays)
- `GET /api/map/friends` - List friends for map filtering

### Friend System
- `GET /api/friends` - List accepted friends with stats
- `POST /api/friends` - Create friend request
- `GET /api/friends/requests` - List pending requests
- `PATCH /api/friends/{id}` - Accept/decline request
- `GET /api/invites`, `POST`, `DELETE ?id=` - The user's own invitation links (#196, #227); `?all=1`: everybody's, for an admin

### Followed Artists
- `GET /api/spotify/artists?source=&cursor=` - One page of the user's artists on Spotify (or `source=playlists`)
- `POST /api/spotify/artists` - Follow the picked ones (`{ artists: [{ id, name }] }`)
- `POST /api/user-artists` - Follow an artist, by id or by name
- `PATCH /api/user-artists` - Mark followed artists as favorites, or take the mark off (`{ artistIds, favorite }`)
- `DELETE /api/user-artists?artistId=` - Unfollow; the mark goes with it

### Settings & Configuration
- `GET /api/settings/user` - User settings
- `PATCH /api/settings/user` - Update user settings
- `GET /api/settings/countries` - Available countries
- `POST /api/settings/user-countries` - Set active countries
- `GET /api/settings/news`, `PATCH /api/settings/news` - Which new concerts the user is told about
- `GET /api/settings/trips`, `PUT` - The user's limits for a trip (`{ rideHours, maxDays, nightEuros }`)
- `GET /api/settings/telegram`, `POST`, `DELETE` - Whether a chat is connected (and look for its code), a link to connect one, forget it
- `GET /api/settings/spotify`, `PATCH`, `DELETE` - The Spotify connection, the switches (`{ collectPlays, pullFollows, pushFollows }`), disconnect (`?data=1`: delete the plays too, `&follows=1`: and the follows from there)
- `POST /api/spotify/history` - One part of the user's history file, read by their browser; `?end=1`: count them
- `GET /api/spotify/connect`, `GET /api/spotify/callback`, `GET /api/google/connect`, `GET /api/google/callback` - To the provider's page and back: to connect it, to sign in (`?to=sign-in`), to join (`?invite=`)
- `PATCH /api/settings/setup`, `DELETE` - Where a new user is in the setup of their first visit; it is over
- `GET /api/settings/account`, `PATCH`, `DELETE` - How the user can sign in; a new password (`{ password, current }`), disconnect Google
- `GET /api/settings/audit` - Audit log (admin)
- `GET /api/settings/global` - Global settings (admin)

### Ingest
- `POST /api/ingest` - One page of a crawl, from the agent (Bearer `INGEST_TOKEN`)
- `GET /api/ingest/status` - The queue's counts and recent batches (Bearer `INGEST_TOKEN`)
- `POST /api/ingest/retry` - Put failed batches back in the queue
- `GET /api/ingest/metrics` - Prometheus metrics of the queue and the background jobs (Bearer `METRICS_TOKEN`)

### Statistics
- `GET /api/stats` - User statistics

### Admin
- `GET /api/admin/users` - List all users
- `PATCH /api/admin/users/{id}` - Manage user roles
- `POST /api/admin/duplicates` - Merge the shows an admin has seen on the Deliveries page (`{ shows: [[id, …], …] }`)

## Key Implementation Patterns

### 1. Database (MariaDB only)
- `prisma/schema.prisma` is the single source of truth (no more dual MySQL/SQLite templates or `switch_db.sh`)
- `startup.sh`: `prisma generate` → wait for DB → `prisma migrate deploy` → seed → start
- `DATABASE_URL` (`mysql://…`) is read from env by both Prisma and the Python `get_engine()` — never add Prisma-only query params (e.g. `connection_limit`): pymysql rejects them
- Prod: the image runs `migrate deploy` + seed before the server starts (on k3s in the pod's init container)
- Python tests can still pass `--db-path` for a throwaway SQLite scratch DB

### 2. Configuration Management (Python)
```
Priority: Database Setting table > .env > Hardcoded defaults

ConfigManager (Singleton, config/manager.py): get(key), cached for 60 s
└── LASTFM_API_KEY - Last.fm API key
The web app reads the other keys from the Setting table itself: FANART_API_KEY, the flight keys
(TRAVELPAYOUTS_TOKEN, IGNAV_API_KEY), Spotify's (SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET),
Google's (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET). The seed fills an empty one from the environment.
A new global key also goes into KEYS of app/api/settings/global/route.ts, or the
settings page neither shows nor saves it.

Credential Loading (utils/credentials.py)
├── load_credentials(user_id, db_path, require_lastfm)
├── Returns: (UserCredentials, ValidationResult)
└── docs/CONFIGURATION_HIERARCHY.md: which setting is whose
    ├── LASTFM_USER, MIN_PLAYCOUNT: ALWAYS user-specific
    ├── LASTFM_API_KEY: the user's own if set, otherwise the global one
    └── FANART_API_KEY: ALWAYS global (shared resource)

Countries are not a setting: UserActiveCountry has each user's, and the agent's
own settings say which ones it crawls. COUNTRY_CODES (env) is read once, by the
seed of an empty database.
```

### 3. City Normalization
```
Concerts-metal.com provides: "Istanbul", "İstanbul", "ISTANBUL"
└── CityNormalizer (it asks nobody: the coordinates come later, lib/cityCoords.ts)
    ├── One spelling, without diacritics: "Istanbul" (normalizers/city_text.py)
    ├── Creates CityNormalized record (once per country)
    ├── Creates CityMapping for each variation
    ├── Stores original+normalized in DB
    └── Enables finding all concerts in a city despite spelling variations
```

### 4. The Ingest Queue (Node.js)
```
IngestBatch, one row per delivered page: PENDING → PROCESSING → DONE | PARTIAL | ERROR
├── app/api/ingest/worker.ts runs inside the web process, one batch at a time
├── the rows survive a restart: a PROCESSING row older than 5 minutes is taken again
├── only the run that holds a batch completes it: the update asks for the startedAt of its own claim
├── a failure is retried up to 4 times; then PARTIAL keeps only the records that
│   weren't written, ERROR the whole page, both with the reason
├── INGEST_WORKER_ENABLED=false turns the worker off (staging, UI tests)
├── INGEST_WRITER=typescript stores the pages with lib/ingest/ instead of ingest_json.py (#71). For one release
│   there are both, and they store the same: a rule changes in both. tests/compare-writers.ts runs the same
│   pages through each and compares
├── INGEST_KEEP_PAYLOAD_DAYS=3 keeps the pages it has stored for 3 days, to compare another writer with this one (#71)
└── writes are idempotent: the same page twice changes nothing
```

A Python script is started by `lib/runScript.ts` and nowhere else (`tests/run-script.test.ts` checks).
Each has a deadline there (`DEADLINE_S`), then gets SIGTERM and 10 s later SIGKILL, so one that hangs can't
stop the queue. A Last.fm sync runs once at a time per user (`lib/artistSync.ts`): a second one gets a 409.

### 5. Authentication (NextAuth)
```
Credentials Provider
├── Username/password
├── bcryptjs hashing
├── JWT tokens in session
├── Role-based access (USER | ADMIN)
├── Failed attempts are limited (#146, lib/signInLimit.ts, in memory): 5 in a row under a
│   username, then a wait of 1, 2, 4, 8, at most 15 minutes. The same after 20 from one address,
│   if SIGN_IN_LIMIT_BY_ADDRESS=true (only behind a proxy that writes X-Forwarded-For itself).
│   The browser a user was the last to sign in on (cookie `known-device`) has a count of its own,
│   so others can't keep them out there. An unknown username gets the same answers after the same work (lib/signIn.ts)
├── Google and Spotify (#196, docs/SIGN_IN.md): lib/oauth/flow.ts, then the provider `identity` in auth.ts.
│   An unknown account never makes a user: that takes an invitation
└── Middleware: requires auth for all routes except /login, /invite/, /api/auth and the ways to Google and Spotify
```

### 6. Many-to-Many Artist-Concert
```
Before: Concert.artistId (single artist - outdated)
After: ArtistConcert junction table
├── Supports multiple artists per concert
├── isPrimary flag marks headliner
├── Unique constraint: (artistId, concertId)
└── Replaced by: Concert.artists[] with full metadata
```

### 7. Structured Logging (Python)
```
All Python scripts use centralized logging via utils/logging_config.py:

Setup:
from utils import get_logger, setup_logging
setup_logging(verbose=args.verbose)    # Call at script startup
logger = get_logger(__name__)          # Get logger for module

Features:
├── Color-coded terminal output (red=error, yellow=warning, blue=info)
├── Module name display for context
├── Configurable log levels (DEBUG, INFO, WARNING, ERROR, CRITICAL)
├── Optional file logging support
└── Thread-safe

Usage:
logger.info("Processing started")
logger.warning("No artists found")
logger.error("Database connection failed", exc_info=True)
logger.debug("Detailed debug info")
```

### 8. Validation Result Logging
```
ValidationResult.log() auto-selects appropriate log level:

from utils.credentials import load_credentials

credentials, validation = load_credentials(user_id=1, db_path=db)
if validation.is_error():
    validation.log(logger)  # Logs at ERROR level
    return 1
validation.log(logger)      # Logs at INFO level for success

Log levels:
├── ERROR: Validation failures
├── WARNING: Degraded conditions
└── INFO: Successful validations
```

### 9. Asking an Outside Provider (lib/providers/)
```
const answer = await askAgain(() => ask(url, timeoutS, read), what, { tag, signal })   # musicbrainz.ts is a whole one

├── lookup.ts: found | not_found | retryable | config_error. Only not_found may be stored as "nothing there"
├── tried again after 1 s, 2 s, ... or what Retry-After says, if that is short enough to wait
├── clock.ts: each provider has its turns, for all jobs of the process together
├── guard.ts: after repeated failures it is left alone for a while (ProviderCooldown)
└── tests play it with tests/fake-provider.ts, which has the clock too, so nobody waits;
    the UI tests with tests/fake-spotify.ts. With require-test-db.ts a test that asks a real one fails
```

### 10. Writing to the Database from Python (database/transaction.py)
```
The ingest, a Last.fm sync and a manual follow write at the same time, and each looks for
a row before it inserts it. MariaDB refuses the slower one (1062, 1020, 1213), and nothing
repairs that inside the same transaction: its snapshot is too old to see the other's row.

run_in_transaction(session, work)       # writer.in_transaction(work): the counters too
├── one piece of work, one transaction: a record with its city, artists and links;
│   50 artists of a sync; a country with its place on a user's list
├── a conflict → rollback and the whole work again, up to 4 times
└── work() may run more than once: it changes nothing outside the database

Helpers (normalizers, get_or_create_*) add and flush. They never commit, roll back or
catch an IntegrityError: that is the caller's. Nothing waits for a network inside a
transaction: the writer asks no provider, coordinates come later (lib/cityCoords.ts).

The same in TypeScript: retryWrite(() => prisma.$transaction(…)) (lib/retryWrite.ts), one per record in lib/ingest/page.ts.
```

### 11. What a Crawled Record May Overwrite (database/writer.py, lib/ingest/concert.ts)
```
├── a field the source left out (null or blank) keeps the stored value; `ticket_links: []`
│   is an answer (no offers) and clears it
├── unless what it belongs to changed: no old venue in a new city, no old postal code at a
│   new venue, no old last day after a new date, no old link of a new organizer
└── no date_start, or one that isn't YYYY-MM-DD: the record is rejected as `invalid`
    (quarantine, #60). It used to become "today".
```

## Development Workflow

### Local Development
```bash
# 1. Setup environment
cp .env.example .env
# Edit .env with API keys and passwords

# 2. Start containers
docker compose -f docker-compose.dev.yml up

# 3. What happens automatically:
#    - Install npm dependencies
#    - Generate Prisma client
#    - Wait for MariaDB health
#    - Apply migrations (prisma migrate deploy)
#    - Seed (default admin/countries/settings)
#    - Start Next.js dev server (port 3000)
#    - Hot reload on file changes

# 4. Access application
# http://localhost:3000
```

### First-Time Setup
1. Database initializes via `startup.sh` → migrations → seed (user `admin`, README "First sign-in")
2. Create further users on the Users page (`/admin/users`)
3. Follow artists by hand, or enter a Last.fm user in the settings and sync
4. Start the agent (`agent/README.md`) with this app's URL and `INGEST_TOKEN`; `/admin/ingest` shows its pages arrive

### Python Script Usage
The web process starts these itself; run one by hand to debug it.

```bash
# Inside container or with venv
cd concert-tracker/scripts

# === ingest_json.py ===
# Stores one page of concerts, as the ingest worker does. The last line is INGEST_RESULT {...}.
python ingest_json.py --input-json page.json

# === sync_user_artists.py ===
python sync_user_artists.py --user-id 1     # that user's Last.fm library → UserArtist

# === refresh_playcounts.py ===
python refresh_playcounts.py --user-id 1    # their play counts, for the artists they follow
```

### Schema changes
```bash
# Edit prisma/schema.prisma, then inside the web container:
docker compose -f docker-compose.dev.yml exec web npx prisma migrate dev --create-only --name <desc>
# put `SET SESSION lock_wait_timeout = 60;` first in its migration.sql (#130), take out a DROP COLUMN
# of a column that waits for its own release ("Schema Changes" below), then apply it:
docker compose -f docker-compose.dev.yml exec web npx prisma migrate deploy
# (the running dev server holds the old client in memory — restart web to load the new one)
docker compose -f docker-compose.dev.yml restart web
```

## Build & Production

Production and staging run on k3s, rolled out by Flux from the fleet repo: README "Staging and releases".
CI builds the image (`concert-tracker/Dockerfile`). A new pod's init container applies the migrations
while the old pod still serves, so **a migration must not break the release before it**: a column is
dropped only in the release after the one that stopped using it, because the old Prisma client selects
every column it knows.

`docker-compose.yml` runs the same image on one machine, without a cluster: `./deploy.sh`.

**Differences from dev**:
- Single `Dockerfile` (optimized)
- No hot reload or debug tools
- MariaDB in a named volume (`db-data`); per-container `mem_limit` + rotated logs
- Environment variables from `.env`

### Database Persistence
- **Prod**: a persistent volume of the cluster (compose: the named volume `db-data`)
- **Dev**: `./data/mariadb/` (`./data/db/` is the pre-MariaDB MySQL 8.0 datadir, kept untouched)
- **Backups**: `mariadb-dump` (see README "Database")

### Environment Variables
See `.env.example` for all options:
- Database credentials (`MYSQL_*` names, used for MariaDB too)
- Last.fm API key (optional)
- Fanart.tv API key (optional)
- Flight sources (optional)
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` (optional)
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (optional)
- `SETLISTFM_API_KEY` (optional)
- `TELEGRAM_BOT_TOKEN`, `PUBLIC_URL` (optional)
- `INGEST_TOKEN`: what the agent signs its pages with

## Important Architecture Decisions

### 1. MariaDB (single database)
- MariaDB 11.8 is the only backend (switched from MySQL 8.0 in Oct 2026: ~1/4 the RAM, ~0.4× the image, same Prisma provider + migrations); `prisma/schema.prisma` is the single source of truth
- Prisma (Next.js) and SQLAlchemy (Python) both read `DATABASE_URL`
- (SQLite/`DB_TYPE`/`switch_db.sh` were removed — they were dev friction; Python keeps an optional `--db-path` for isolated tests)

### 2. Per-User Concert Tracking
- Concerts shared globally, interest/notes per-user
- UserConcert junction table enables flexible filtering
- UserArtist stores per-user playcount stats

### 3. The Agent Crawls, the App Stores
- concerts-metal.com's bot check stops a plain HTTP client, so the crawl runs in a real browser (`agent/`)
- The agent only reads pages and delivers them; every rule about what is stored is in `scripts/database/writer.py` and, until that goes, also in `lib/ingest/` (#71)
- The queue is a table (`IngestBatch`) and its worker runs in the web process: no extra service

### 4. City Normalization Strategy
- Solves diacritics problem (Düsseldorf vs Dusseldorf)
- Preserves original venue names
- Single normalized entry per country
- Multiple mappings point to same normalized city

### 5. Configuration DB-First
- Settings stored in Setting table (per-app)
- UserSetting for per-user overrides
- ENV fallback for missing keys
- ConfigManager singleton caches (60s)

### 6. Last.fm Optional Architecture
- **Last.fm is optional** - system works with UserArtist table alone
- **MusicBrainz priority** - MBIDs come from MusicBrainz; Last.fm only fills empty ones, and a refresh of play counts only those MusicBrainz doesn't know
- **Artist sources** - followed by hand or synced from Last.fm, both end up in `UserArtist`
- **Graceful degradation** - without a key the Last.fm steps are skipped, with a clear message

## Testing

### Unit/Integration Tests (Python)
Located in: `concert-tracker/scripts/tests/`

- `run_tests.py` - runs every `test_*.py` in random order; CI runs exactly this, so a new test needs no list. It fails a test that leaves the database other than it found it.
- `testenv.py` - the first import of every test (`import testenv`). It refuses a database whose name doesn't end in `_test`, blocks the network, ignores `.env`, and never lets a missing table be created. Its `Fixtures` makes users, cities, artists and follows, and puts the database back afterwards.
- `fake_http.py` - canned replies of Last.fm. An unexpected request fails the test.
- `smoke/` - what calls Last.fm for real. Run it by hand; nothing else does.

**Test database:** `eval "$(tools/test-db.sh up)"` starts a throwaway MariaDB for this checkout (CI's version, grants, migrations and seed, on a free port) and exports `DATABASE_URL`; `tools/test-db.sh down` removes it. Each worktree gets its own. The TypeScript database tests have the same `_test` rule (`concert-tracker/tests/require-test-db.ts`, their first import). `npm run test:unit` and `npm run test:db` find every `concert-tracker/tests/*.test.ts` themselves (`tests/run.ts`): one that imports `./require-test-db` belongs to the second.

**Running Tests:**
```bash
eval "$(tools/test-db.sh up)"

# All of them, or those whose name contains a word (-v shows the output of passing ones too)
~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/run_tests.py
~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/run_tests.py ingest -v

# One file
~/lastfm-parser/venv/bin/python concert-tracker/scripts/tests/test_lineup_links.py

# All TypeScript tests, on four copies of the database: less than a minute. It starts the database itself
tools/ts-tests.sh
tools/ts-tests.sh ingest -v
```

### Writing a Python test

```python
import sys

import testenv  # first: refuses a real database, blocks the network
from fake_http import FakeHTTP, reply

from database.models import Concert
from database.writer import ConcertDatabaseWriter

fx = testenv.Fixtures('mytest')          # at exit the database is put back to this moment
fx.city('Testville', 'Germany')          # one the writer knows, with coordinates
user = fx.user()

with ConcertDatabaseWriter(user_id=user.id) as writer:
    writer.write_concerts([...])

concert = fx.fresh().query(Concert)...   # fresh(): see what the writer's session committed

done = testenv.run_script('ingest_json.py', '--input-json', path)   # a script, behind the same guard

with FakeHTTP() as http:                 # Last.fm's answer
    http.on('audioscrobbler.com', reply(503))
    ...

sys.exit(1 if failures else 0)
```

- Name rows after the test (`__test_mytest_...`) and create what you need. The database has only the seed: `admin`, three countries.
- Print each check with ✅ or ❌ and exit 1 on any failure; `test_lineup_links.py` is a short example.

### UI tests (Playwright)
Located in: `concert-tracker/ui-tests/`. They go through the app in a real browser, as a user would, on a computer's and a phone's screen: sign-in, the list and its filters, marks, tours, flights, settings, friends, notifications. `pages.spec.ts` opens every page and checks that nothing scrolls sideways and nothing is unreadable (axe).

```bash
tools/ui-tests.sh                          # database, production build, all tests (~1.5 min)
UI_BUILD=0 tools/ui-tests.sh marks         # the last build again, one file; any Playwright argument works
(cd concert-tracker && npx playwright show-report ui-tests/out/report)   # after a failure: screenshots, traces
```

- **Nobody has to remember them.** CI runs them on every PR (job `ui`), and without them nothing is merged and no image is built, so neither staging nor production gets it. A page that `pages.spec.ts` doesn't know fails it.
- **Every change of the interface (new, changed or fixed) adds or changes a UI test, in the same PR. Enforced:** `tools/ui-tests-needed.py` compares the PR with its base; when files users see changed (`app/` without `app/api/`, `lib/` files it imports, the Tailwind config) and no `ui-tests/*.spec.ts` did, the hook blocks `gh pr create` and the CI job `check` fails. The only way around is a line in the PR's text, `No UI test: <reason>`, for a change nobody can see or a test covers already. Never write it to save the work. The review before a PR checks that the test is the right one (`AGENTS.md`, "Review guidelines").
- `import { test, expect } from './fixtures'`: every test gets a user of its own (`user`, a copy of the seed's admin) and a page signed in as that user. It fails on an error in the browser console (`allowErrors(/…/)` for expected ones) and on a request that leaves the machine.
- The concerts are made up (`ux/seed.ts`, dates counted from today). Need another case? Add it there.
- The concerts page starts with 50 rows and adds more on the way down (`app/useListRows.ts`, #12), so what a test looks for must be among them. How fast is it with a long list: `npm run ux:seed`, `npm run ux:seed-many -- 1000`, then `npm run ux:measure -- /` against a production build.
- Wait for what the user sees (`expect(…).toBeVisible()`), never for time. A test that fails once in a while is a bug, in the test or in the app: `--repeat-each 20` shows which. The first such one was a real bug in the app.

### Manual Testing
1. Deliveries (`/admin/ingest`): the agent's pages arrive, nothing failed
2. Map: Add friends, filter by interests
3. Settings: Toggle countries & privacy
4. Admin: Create users, view audit logs

## Common Development Tasks

### Add New API Endpoint
1. Create `app/api/feature/route.ts`
2. Import Prisma: `import { prisma } from '@/lib/prisma'`
3. Use auth: `const session = await auth()`
4. Return JSON: `NextResponse.json(data)`

### Add Frontend Page
1. Create `app/feature/page.tsx` (Server Component), and add the page to `ui-tests/pages.spec.ts`
2. Create `app/feature/FeatureClient.tsx` (Client Component if interactive)
3. Use `app/page.tsx` pattern for authentication
4. A page as tall as the screen uses `min-h-page` / `h-page` (Tailwind: the height between the bars), not `100vh`
5. Icons come from `lucide-react`, not emoji; big headings use `font-head` (`h1` has it already)
6. Fetch API within component or server functions

### Add Python Script Feature
1. Create in `scripts/feature.py`
2. Import from library modules: `from config import ConfigManager`, `from database import ...`
3. For user-specific scripts:
   - Use `from utils.credentials import load_credentials`
   - Call `credentials, validation = load_credentials(user_id, db_path, ...)`
   - Check validation errors before proceeding
4. For global settings: Use ConfigManager
5. Return exit code 0 (success) or 1 (failure)
6. Started by the web app: through `lib/runScript.ts`, with a deadline in `DEADLINE_S`. It can be killed at any moment, so save as you go
7. A background job: through `runJob()` (`lib/jobRuns.ts`), which stores how it ended. The script says what it did with `job_result()` before it returns, and starts with `run_job(main)` (`utils/job_result.py`)

### Schema Changes
1. Edit `prisma/schema.prisma`
2. Run: `npx prisma migrate dev --create-only --name description`
3. Review generated migration and make `SET SESSION lock_wait_timeout = 60;` its first statement: without it, it can block every reader for a day (#130; `tests/migrations.test.ts` checks). Take out every `DROP COLUMN` you didn't mean: a column the code gave up stays in the database for one more release (`NOT_IN_MODELS`, step 4, lists it with its issue), and Prisma offers to drop it in whatever migration comes next. Then apply it: `npx prisma migrate deploy` (`migrate dev` would ask for one more migration, with the same drops)
4. The same change in `scripts/database/models.py`, or a line in `NOT_IN_MODELS` of `scripts/tests/test_models_match_schema.py` for a column only the web app uses. CI fails otherwise.
5. Test with `docker compose -f docker-compose.dev.yml restart web`

### Debugging
- Frontend: Browser DevTools + React DevTools
- Backend: Check logs in Docker: `docker logs concert-tracker-web-1`
- Python: Add `print()` statements, run scripts directly
- Database: `docker compose exec db mariadb -uroot -p` (or any MySQL client)

## Documentation Files

Key docs in `/docs/`:
- `CONFIGURATION_HIERARCHY.md` - Which setting is global, which is a user's
- `FLIGHTS.md` - Flight times and prices
- `TELEGRAM.md` - Messages in Telegram: setting up the bot, how a chat is connected
- `SIGN_IN.md` - Signing in with Google and Spotify, invitations, setting up the Google app
- `SPOTIFY.md` - Connecting Spotify, how plays are collected and counted
- `SETLISTS.md` - What bands have played lately, from setlist.fm
- `TRIPS.md` - Planning a trip around a concert: the rules, what it costs
- `ARTIST_IMAGES.md` - Where artist images come from
- `BACKEND_CHANGES_SUMMARY.md` - Artist-Concert M2M implementation
- `CITY_RESTRUCTURING_SUMMARY.md` - City normalization design
- `ARTIST_CONCERT_MANY_TO_MANY_GUIDE.md` - M2M detailed guide
- `DEPLOYMENT_DATABASE.md` - Database grants and collation

The other files there are notes from when a feature was built; the code has moved on since.

## Git Workflow

Main branch: `main`
- Uses conventional commits
- Test before pushing
- Deploy: a merge to `main` goes to staging; a GitHub release `vX.Y.Z` promotes that commit's image to production (`.github/workflows/release.yml`, README "Staging and releases"). Check a change on staging before releasing it.
- **A branch merged into `main` is deleted, always.** GitHub does it on origin: the repo has "Automatically delete head branches" on, so merging a PR removes its branch. Locally, after a merge: `git fetch --prune` and `git branch -d <branch>`, and remove the worktree it was checked out in. `-d` (not `-D`) refuses to delete unmerged work. Never keep a merged branch around "just in case": main has all of it.

Roadmap and backlog: GitHub Issues + the "Concert Tracker Roadmap" Project, not markdown files.

**Everything goes on GitHub, in English.** Every bug, feature and planned piece of work that comes up gets an issue in this repo. The issue is added to the "Concert Tracker Roadmap" project (`gh project item-add 3 --owner vvyushmanov --url <issue>`, Status `Todo`). It does not stay only in a chat, a report or a local file. Before filing, search the open issues so you don't create a duplicate. Use the existing shape (`## Why`, `## Scope` checkboxes, `## Done when`) and labels (`bug` / `enhancement` / `epic` / `cleanup`, plus `area:*`). Group bigger work as sub-issues of an epic. Everything written on GitHub is in English: issues, comments, commits, PR titles and bodies. The repo is public: never write down weaknesses of the running deployment (credentials, exposed ports and the like).

**Issues keep their own status** (`tools/issues.py`, a hook and the workflow `issues.yml`). What they need is the issue's number: `(#65)` in the commit's subject, `Closes #65` or `Part of #65` in the PR's text.
- The commit or the PR sets the issue and its parents In Progress.
- A box the PR completes goes into its text as `- [x] <start of the box>`; the merge ticks it in the issue.
- An issue whose boxes are all ticked and whose sub-issues are all closed is closed, then its parent. So whatever it still waits for (a look at production, a decision) is an unticked box in it, and a leftover nobody has started is an issue of its own.

## Subagents: which model does what

The main session's context is the scarce resource: every file dump read there stays until the next compaction. Subagents read in their own context and send back only a summary. A cheaper model runs the cheap work. These rules apply to subagents (the `Agent` tool, its `model` parameter); Codex keeps its own rules below.

| Who | Model | Use it for |
|---|---|---|
| Main session | the session's model (Opus) | Talking to the user, plans and design decisions, the hard code, integrating, checking subagent work, commits and PRs. |
| `Explore` subagent | `haiku` | Finding things: where X is defined or used, what calls an endpoint, which files a change touches. Returns `file:line` and one line each, never whole files. |
| `general-purpose` subagent | `haiku` | Running something and reporting only what matters: the test suite (failures only), `npm run lint`/`tsc` (errors only), `ux:capture`, long command output. |
| `general-purpose` subagent | `sonnet` | Well-specified implementation in files the main session isn't editing: a component to a written spec, tests for an agreed behaviour, a mechanical change across many call sites, fixing lint/type errors. |
| `fork` | inherits Opus | Rare: a side investigation that needs this whole conversation (a second hypothesis for a bug). Not for plain searches. |

Rules:
- **Don't delegate a handful of tool calls.** A subagent starts from nothing and costs its brief plus its own reading. If you already know the file, read it yourself.
- **Brief like a peer:** the goal, the files, what's already ruled out, what done looks like, and the shape of the answer ("a list of `file:line` — reason", "≤ 20 lines"). Give it the code, not your conclusion, when you want an independent read.
- **One writer per file.** A subagent that edits gets files nobody else touches at the same time. Read its diff before committing: a subagent's report says what it meant to do, the diff says what it did.
- **Independent work runs in parallel:** several subagents in one message.
- **Up a model only when the cheaper one failed** at that exact task (wrong answer, not just slow). Don't send Opus to search.
- Codex (below) is the second opinion and the PR gate; subagents are not reviewers of the main session's own work, except where Codex's fallback says so.

## Second Opinions and Log Triage

Two helpers besides Claude Code itself. Each has its own trigger and its own budget.

### Codex: independent review (`codex` CLI, ChatGPT Pro plan, no API credits)
A different model family, so it catches what Claude misses. Give it the code or the plan, **not my conclusions**: a reviewer given the answer tends to agree with it.
- **Before every PR (enforced).** The `.claude/hooks/codex-pr-gate.py` hook blocks `gh pr create` until `tools/codex-review.sh` has reviewed exactly what the PR proposes: the head branch's commit on origin against the PR's base, both read from origin at that moment. So review, push, then create the PR. The review runs in a clean temporary worktree, so uncommitted changes don't count. When the gate can't tell what a command would do (computed branch names, `--repo`, odd quoting), it blocks: write a plain `gh pr create --base … --head … --body-file …`. The review takes minutes: run it in the background. Fix each finding or say why not, and add a short "Codex review" section to the PR body (found / fixed / declined + why). After the fixes, run it again: it reviews only the new commits.
- **At most 3 review rounds per PR.** Codex keeps finding ever more exotic cases, and each round costs plan limits. Round 1 is a full review. After round 2, fix only what breaks real use (a wrong result for commands people or Claude actually run, data loss, security, money) and decline the rest in the PR body with a reason. After round 3, `tools/codex-review.sh` calls no reviewer and writes a marker that lists the later commits as not reviewed: name them in the PR body. `--force` adds a round only when the user asks.
- **Codex unavailable** (plan limit, no login, an outage): `tools/codex-review.sh` falls back by itself to Claude Opus 5.6 at xhigh effort, in a clean read-only context (`claude -p`, on the Claude plan). Same gate, same rounds, same rules for findings. The review names its reviewer and the reason: call the PR body section "Opus review" then. Nothing to switch back: every run tries Codex first. The other Codex jobs below (plan review, design critique) go to a fresh `general-purpose` subagent on Opus while Codex is out: give it the plan or the screenshots, not my conclusions.
- **Model per round** (`tools/codex-review.sh`). Round 1, the full review, runs on `gpt-6.3-astra` at high effort: it finds the most, so it gets the most thought. Follow-up rounds review a few fix commits on `gpt-6.2-sol` at medium effort. `CODEX_REVIEW_MODEL` / `CODEX_REVIEW_EFFORT` override both; the marker records what ran. Without these flags Codex defaults to `gpt-6.3-astra` with no reasoning effort.
- **Before implementing a non-trivial plan.** Schema or migration changes, a new subsystem, anything that touches the cluster or Flux. Use `/codex:adversarial-review <what to challenge>`, or `codex exec -s read-only "<plan + file paths>. What is wrong or missing?"`.
- **Stuck.** After two failed approaches to the same bug, hand it to `/codex:rescue` (in a separate worktree if it should edit).
- **Design and UI work.** Take before/after screenshots: headless Chromium for the web app, noVNC (`:6080`) for the agent window. Then `codex exec -s read-only -i before.png -i after.png "<what changed>. Critique layout, hierarchy, contrast, mobile."`.
- Don't turn on the plugin's Stop-hook review gate (`/codex:setup --enable-review-gate`): it can loop and burn the plan's limits.

### Log triage over the Claude API (prepaid credits: spend only where it pays)
- **A log over ~2000 lines or ~200 KB is never read raw into the session.** Compress it first, for free: `log-triage --show-compressed <file>` (local only; repeats grouped, line refs kept). If the result is small (under ~20 KB), read that instead.
- If it is still big, do the API pass: `log-triage <file>` or `kubectl logs … | log-triage -q "<question>"`. It runs on Haiku 5.5 by default, `--dry-run` prints the cost, and `--max-cost` (default $0.50) is a hard ceiling on what one run can spend. Then open only the cited lines (`sed -n '1200,1260p' file`).
- The key lives only in `~/.claude/secrets/anthropic-triage.key`. **Never set `ANTHROPIC_API_KEY`** in the shell profile or in Claude Code settings: Claude Code would switch itself to API billing.
- Nothing else spends API credits. There is no Claude review in CI; reviews run locally, on the Codex or Claude plan.

---

**Last Updated**: December 2026
**Technology Version**: Next.js 15.5, Prisma 5.22, MariaDB 11.8, Node 24, Python 3.12
