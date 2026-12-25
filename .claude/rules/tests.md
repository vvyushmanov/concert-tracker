---
paths:
  - "concert-tracker/tests/**"
  - "tools/test-db.sh"
  - "tools/ts-tests.sh"
---
# Unit and database tests

- **Never against a real database.** `tools/test-db.sh up` starts a throwaway MariaDB for this checkout (CI's version, grants, migrations and seed, on a free port) and prints `DATABASE_URL`; `tools/test-db.sh down` removes it. Each worktree has its own. A test refuses a database whose name doesn't end in `_test`, and blocks the network.
- The database has only the seed: `admin`, three countries. Name rows after the test (`__test_mytest_…`) and create what you need.
- A new test needs no list: they are found, and CI runs them all.

`concert-tracker/tests/*.test.ts`: `tools/ts-tests.sh` runs all of them on four copies of the database; `npm run test:unit` and `npm run test:db` one kind. One that needs a database imports `./require-test-db` first.
