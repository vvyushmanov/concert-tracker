/**
 * The first import of every test that uses the database. Tests delete rows, so they stop
 * here unless DATABASE_URL names a test database, one whose name ends in "_test": CI's, or
 *
 *   eval "$(tools/test-db.sh up)"
 *
 * It must be set in the shell: Prisma would otherwise take it from a .env file. The Python
 * tests have the same rule in scripts/tests/testenv.py.
 */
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

/**
 * Nor do they ask anybody outside: a test that forgot its stand-in fails, and doesn't write to a
 * real provider. The code under test takes the refusal for an outage, and the test may end with
 * process.exit(0): so it fails at its very end.
 */
const real = globalThis.fetch;
let refused = false;
process.on('exit', () => { if (refused) process.exitCode = 1; });
globalThis.fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input);
  if (hostname === 'localhost' || hostname === '127.0.0.1') return real(input, init);
  console.error(`REFUSED: a test asked ${hostname}`);
  refused = true;
  return Promise.reject(new Error(`a test must not ask ${hostname}`));
};

export {};
