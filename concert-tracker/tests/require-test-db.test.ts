/** What tests/require-test-db.ts stops: a real database, and a request to anybody outside.  npx tsx tests/require-test-db.test.ts */
import { spawnSync } from 'child_process';
import { join } from 'path';

let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(ok ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${got}\n       want ${want}`);
};
/** The exit code of a test that does this and is content with itself. */
const run = (test: string, database = 'mysql://u:p@localhost:1/some_test') =>
  spawnSync('npx', ['tsx', '-e', `import './require-test-db';\n(async () => { ${test}; process.exit(0); })();`], {
    cwd: __dirname, env: { ...process.env, DATABASE_URL: database }, encoding: 'utf8',
  }).status;

eq(run(''), 0, 'a test database: it runs');
eq(run('', 'mysql://u:p@localhost:1/concerts'), 1, 'another one: it does not');
eq(run('await fetch("http://localhost:1/").catch(() => {})'), 0, 'a server of its own may be asked');
eq(run('await fetch("https://provider.invalid/").catch(() => {})'), 1, 'anybody else fails the test, though it caught the error');

process.exit(failed ? 1 : 0);
