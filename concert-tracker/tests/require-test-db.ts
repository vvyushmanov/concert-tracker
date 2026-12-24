/**
 * The first import of every test that uses the database. Tests delete rows, so they stop
 * here unless DATABASE_URL names a test database, one whose name ends in "_test": CI's, or
 *
 *   eval "$(tools/test-db.sh up)"
 *
 * It must be set in the shell: Prisma would otherwise take it from a .env file. The Python
 * tests have the same rule in scripts/tests/testenv.py.
 */
import './no-network';

let database = '';
try {
  database = decodeURIComponent(new URL(process.env.DATABASE_URL ?? '').pathname.slice(1));
} catch {
  // unset or not a URL
}
if (!database.endsWith('_test')) {
  console.error(
    `REFUSED: tests delete rows, and DATABASE_URL ${database ? 'does not name a *_test database' : 'is not set'}. ` +
      'Start one: eval "$(tools/test-db.sh up)"',
  );
  process.exit(1);
}
