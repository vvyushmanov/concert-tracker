---
paths:
  - "concert-tracker/tests/**"
  - "concert-tracker/scripts/tests/**"
  - "tools/test-db.sh"
  - "tools/ts-tests.sh"
---
# Unit and database tests

- **Never against a real database.** `tools/test-db.sh up` starts a throwaway MariaDB for this checkout (CI's version, grants, migrations and seed, on a free port) and prints `DATABASE_URL`; `tools/test-db.sh down` removes it. Each worktree has its own. A test refuses a database whose name doesn't end in `_test`, and blocks the network.
- The database has only the seed: `admin`, three countries. Name rows after the test (`__test_mytest_…`) and create what you need.
- A new test needs no list: they are found, and CI runs them all.

## TypeScript: `concert-tracker/tests/*.test.ts`
`tools/ts-tests.sh` runs all of them on four copies of the database; `npm run test:unit` and `npm run test:db` one kind. One that needs a database imports `./require-test-db` first.

## Python: `concert-tracker/scripts/tests/test_*.py`
`run_tests.py` runs them in random order and fails one that leaves the database other than it found it.

```python
import sys

import testenv  # first: refuses a real database, blocks the network, ignores .env

from database.models import Concert
from database.writer import ConcertDatabaseWriter

fx = testenv.Fixtures('mytest')          # at exit the database is put back to this moment
fx.city('Testville', 'Germany')          # one the writer knows, with coordinates
user = fx.user()

with ConcertDatabaseWriter(user_id=user.id) as writer:
    writer.write_concerts([...])

concert = fx.fresh().query(Concert)...   # fresh(): see what the writer's session committed

done = testenv.run_script('ingest_json.py', '--input-json', path)   # a script, behind the same guard

sys.exit(1 if failures else 0)
```

Print each check with ✅ or ❌ and exit 1 on any failure; `test_lineup_links.py` is a short example. `--db-path` runs a script on a scratch SQLite file.
