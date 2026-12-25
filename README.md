# concert-tracker

Tracks upcoming concerts for the artists you care about: date, city, venue, and
where each one sits on a map.

Follow artists by hand, or connect a Spotify account and pick the ones you
listen to there. Either is enough on its own, and Spotify is optional. A desktop
agent then scrapes concert listings for the countries you select and pushes them
into the app, which fills in artist metadata from MusicBrainz, images from
fanart.tv, Spotify or the Cover Art Archive, and plots what it finds. Cities within 35 km of one another are
folded into a single metro area by great-circle distance, so a venue one town
over still reads as nearby. A timeline slider sets the date window, which
defaults to the next 90 days.

Self-hosted, with no account anywhere except your own: k3s and Flux in
production, or one `docker compose up`.

## Run it

```bash
cp .env.example .env      # DB credentials; the rest is optional
docker compose -f docker-compose.dev.yml up
```

Then open http://localhost:3000. The first run takes two to three minutes.

### First sign-in

On a database without an admin, the seed creates the user `admin`. Its password
is `ADMIN_INITIAL_PASSWORD` from `.env` (at least 6 characters, in single quotes
so that docker compose leaves a `$` alone). If that is empty, the seed generates a random one and prints it once in the web
container's log:

```bash
docker compose -f docker-compose.dev.yml logs web | grep -A3 'created one'
```

The variable is only read at that moment. Changing it later does nothing: an
existing admin is never touched, and passwords are reset on the Users page.

After five wrong passwords in a row the next attempt has to wait: a minute at
first, 15 at most. The sign-in page says how long.

People can also sign in with Google or Spotify, and join by an invitation link:
[docs/SIGN_IN.md](docs/SIGN_IN.md). With Google, the concerts one goes to can also be in one's own
Google Calendar ([docs/GOOGLE_CALENDAR.md](docs/GOOGLE_CALENDAR.md)), and a copy of all that is one's own on
one's Google Drive ([docs/BACKUP.md](docs/BACKUP.md)).

### On one machine, without a cluster

The deployed app runs on Kubernetes (next section). The same image also runs
from `docker-compose.yml`, on the machine that will serve it:

```bash
cp .env.example .env      # fill in AUTH_SECRET and INGEST_TOKEN as well
./deploy.sh               # build, start, then prune all build cache
```

To try the production image locally next to the dev stack (its own database,
port 3001): `WEB_PORT=3001 docker compose up -d --build`.

It is sized for a small always-on box. Measured with real
data, the web container peaks around 180 MB (plus ~55 MB while a Python ingest
runs) and MariaDB sits near 110 MB; the images are about 360 MB (web) and
460 MB (MariaDB). Each container also has a hard `mem_limit`.

## Staging and releases

The deployed app runs in two environments, both rolled out by Flux from the
fleet repo:

- **Staging** runs every build of `main`, a few minutes after the merge. Its
  database began as a copy of production's and has had its own sign-ins, keys
  and marks since. Its ingest worker is off (`INGEST_WORKER_ENABLED=false`).
- **The rehearsal** answers what staging can't: does the newest build of `main`
  work with production's data? Every night one pod loads production's last
  backup, runs the build's migrations, starts the app and opens every page as
  production's users; a minute later it is gone. It has no network, so nobody
  gets a message from it. A failed one alerts. Before a release, start it by
  hand (the fleet repo's README has the command).
- **Production** runs releases only. First take a backup of production's
  database (nightly ones exist too; the fleet repo's README has the command
  and the restore steps): a release runs its migrations on production's data,
  and migrations are not rolled back. Then publish a GitHub release `vX.Y.Z`
  on a commit of `main` that you checked on staging:

  ```bash
  tools/release-checklist.py write v1.2.0 --commit <sha> --items <file>
  # tick its boxes, then
  gh release create v1.2.0 --target <sha> --generate-notes
  ```

  The first command makes the release's checklist, an issue. The file has the
  headings `## Before the release` and `## After the release` with a box
  (`- [ ] …`) for each thing to look at. `release.yml` stops while a box under
  the first heading is open, or when the list is for another commit. Tick it,
  then run the failed job again.

  `release.yml` adds the tag `v1.2.0` to the image CI already built and tested
  for that commit, after checking its signed provenance. Nothing is rebuilt, so
  production runs exactly what staging ran. Flux picks the highest `vX.Y.Z`.

  **Release when no crawl is running, nor a job after it** (artists' images,
  coordinates, the data report, which comes 15 minutes after the crawl's last
  batch). A migration changes tables, and a table can't be changed while a
  transaction that has read it is open. The Deliveries page says which of these
  jobs is running and how each last ended ("Background jobs").

### When a table is in use during a migration

An `ALTER TABLE` waits for such a transaction, and everybody who reads the
table next waits behind it: the app stands still. Two things keep that short.

- `prisma/migrate.ts`, which the image runs before the server starts, first
  checks that every table is free. If one isn't for a minute, it says which and
  exits with 1. Nothing was changed; the container is started again and tries
  again, and the previous pod serves meanwhile.
- Every migration starts with `SET SESSION lock_wait_timeout = 60;`
  (`tests/migrations.test.ts` checks it), for a transaction that starts right
  after that check, or where `prisma migrate deploy` is run directly.

In the second case the migration has failed halfway: MariaDB can't undo an
`ALTER TABLE`. Prisma prints `Lock wait timeout exceeded` with the number of the
statement that failed, and every later start stops with `P3009`. To recover:

1. Find the statement in the migration's `migration.sql`; the `SET` is number 1.
   Undo by hand the ones before it (drop the added column, and so on). Often
   there are none.
2. Mark it as rolled back, in the web container that still runs (it needn't know
   the migration):

   ```bash
   node /opt/prisma/node_modules/prisma/build/index.js migrate resolve --rolled-back <migration>
   ```

3. The next start of the new container applies it from the beginning.

## Database

MariaDB 11.8 through Prisma's `mysql` provider, with a low-memory profile in
`concert-tracker/scripts/mariadb.cnf` (16 MB buffer pool; raise it first if the
data ever outgrows it). Migrations and the seed run on every start of the web
container and are idempotent.

Back up and restore with a logical dump:

The database has no host port; reach it through the container:

```bash
docker compose exec -T db sh -c 'mariadb-dump -uroot -p"$MARIADB_ROOT_PASSWORD" concerts' > backup.sql
docker compose exec -T db sh -c 'mariadb -uroot -p"$MARIADB_ROOT_PASSWORD" concerts' < backup.sql
```

Dev databases from before the MariaDB switch live in `data/db` (MySQL 8.0),
which MariaDB cannot open. The dev stack now uses `data/mariadb`; to carry the
data over, dump it once with a throwaway `mysql:8.0` container started on
`data/db`, then load the dump into the new database. `data/db` is never touched.

## What is in it

| Layer | Built with |
|---|---|
| Web | Next.js 16 (App Router), TypeScript, Tailwind, NextAuth v5 |
| Data | Prisma and MariaDB 11.8 |
| Map | Leaflet with marker clustering |
| Ingest | A queue in the database; Python 3.12 stores the pages; the web app asks MusicBrainz, fanart.tv, the Cover Art Archive, Spotify and Nominatim |
| Agent | Electron desktop scraper, pushing to `POST /api/ingest` |
| API | Next.js route handlers under `app/api` |

## The parts worth reading

`concert-tracker/scripts/startup.sh` (dev) waits for the database, applies
migrations only when `_prisma_migrations` says they are needed, seeds the first
admin, and then starts the server. Running it again never destroys data.

Both compose files pair a database healthcheck with
`depends_on: condition: service_healthy`, so the app cannot race the database
on a cold start.

`concert-tracker/Dockerfile` builds in three stages (builder, Prisma CLI,
runner). The runner is plain Alpine 3.23 with its own `nodejs` package (Node 24)
and Python 3.12 without pip, which is about 80 MB lighter than the official Node
image. It drops to a non-root `nextjs` user and carries the Python ingest scripts
alongside the standalone Next.js build.

`.env.example` lists what a deployment sets. API keys can also be entered in the
app; `docs/CONFIGURATION_HIERARCHY.md` says which setting is global and which is
a user's own.

`agent/` is the only scraper. The server-side one it replaced is gone:
concerts-metal put Cloudflare Turnstile in front of its listings, and no amount
of header juggling gets past that. The agent is an Electron app
that drives a real Chromium window against a persistent profile, which keeps the
clearance cookie between runs, so a challenge is solved once rather than every
crawl. It reads listings out of the rendered DOM as microdata and pushes them to
`POST /api/ingest` over bearer-authenticated HTTPS; the admin's Deliveries page
shows what arrived, and how the jobs that run after a crawl ended. `agent/README.md` documents the two ways to break it, both of
which throw the profile away.

## Status

A personal project running on my own hardware, with no public instance. Every
pull request runs the typecheck, the Python and TypeScript test suites against
MariaDB, and the app in a real browser (Playwright) in GitHub Actions
(`.github/workflows/ci.yml`); a merge to `main` publishes an image that Flux
rolls out to the cluster.

The roadmap lives in [GitHub Issues](https://github.com/vvyushmanov/concert-tracker/issues):
Telegram notifications, [Spotify](https://github.com/vvyushmanov/concert-tracker/issues/16),
pagination, a UI redesign and the rest.

## Licence

[MIT](LICENSE). Two files are not under it: `concert-tracker/lib/trips/entryRules.json` is made from Wikipedia and keeps
its licence, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/); `concert-tracker/lib/places.tsv.gz`, the
places the app knows the names of, is made from [GeoNames](https://www.geonames.org)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)) by `tools/places.ts`.
