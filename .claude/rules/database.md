---
paths:
  - "concert-tracker/prisma/**"
  - "concert-tracker/scripts/database/**"
  - "concert-tracker/scripts/tests/test_models_match_schema.py"
  - "concert-tracker/tests/migrat*.ts"
  - "concert-tracker/lib/retryWrite.ts"
  - "concert-tracker/scripts/startup.sh"
  - "concert-tracker/scripts/mariadb.cnf"
---
# The database

`prisma/schema.prisma` describes it, with a comment at every model and column that needs one. Times are unix seconds, days are midnight UTC. `scripts/database/models.py` is the second description, for Python.

## A change of the schema
1. Edit `prisma/schema.prisma`. Then, inside the web container (`docker compose -f docker-compose.dev.yml exec web …`), or against a database of `tools/test-db.sh`: `npx prisma migrate dev --create-only --name <what>`. Its name must sort after the last one: some are dated ahead of the calendar.
2. The first statement of its `migration.sql` is `SET SESSION lock_wait_timeout = 60;`. Without it, a migration can block every reader for a day (#130; `tests/migrations.test.ts` checks). README, "When a table is in use during a migration", has the way back.
3. **It must not break the release before it**: a new pod migrates while the old one still serves, and the old Prisma client selects every column it knows. So a column is dropped only in the release after the one that stopped using it. Until then `NOT_IN_MODELS` of `test_models_match_schema.py` lists it with its issue, and Prisma offers its `DROP COLUMN` in whatever migration comes next: take out every one you didn't mean. CI starts the last release on the migrated database (`tools/image-test.sh`): it migrates, stores a page, follows, marks, and opens the main pages, no more than that.
4. The same change in `scripts/database/models.py`, or a line in `NOT_IN_MODELS` for a column only the web app uses. CI fails otherwise.
5. `npx prisma migrate deploy` (`migrate dev` would ask for one more migration, with the same drops), then restart `web`: a running dev server has the old client in memory. No `prisma format`: it moves the comments.

## Writing
The ingest and a user write at the same time, and each looks for a row before it inserts it. MariaDB refuses the slower one (1062, 1020, 1213), and nothing repairs that inside the same transaction: its snapshot is too old to see the other's row.

- TypeScript: `retryWrite(() => prisma.$transaction(…))` (`lib/retryWrite.ts`). Python: `run_in_transaction(session, work)` (`database/transaction.py`), `writer.in_transaction(work)`. The whole work runs again, up to four times, so it changes nothing outside the database.
- One piece of work, one transaction: a record with its city, artists and links. Python's helpers (`normalizers/`, `get_or_create_*`) add and flush. They never commit, roll back or catch an `IntegrityError`: that is the caller's.
- Nothing waits for a network inside a transaction.

## Easy to get wrong
- `ArtistConcert` follows the lineup (#57): a record with every performer removes the links of artists who left it and makes its first performer the headliner (`isPrimary`). A filtered write and a listing that doesn't own the content only add.
- An old concert ID can be a merged one: `ConcertAlias`, `lib/concertAlias.ts`.
- `CityMapping.originalCity` has a binary collation, so that "Istanbul" and "İstanbul" are two spellings (`migrations/README_COLLATION.md`).
- `Friendship` is one row for both directions.
- `scripts/mariadb.cnf` (16 MB buffer pool, 50 connections) is what development and production run with. CI and `tools/test-db.sh` start MariaDB with its defaults, so green tests say nothing about those limits; only `tools/image-test.sh` has them.
