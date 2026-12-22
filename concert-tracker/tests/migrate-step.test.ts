/**
 * The migrate step against a database that is in use (#130, prisma/migrate.ts): it waits for
 * a table without stopping its readers, gives up with nothing changed, and works once the
 * table is free. And the way back when a migration itself ran out of time (README, "Staging
 * and releases"). Uses a scratch database next to the test one, <name>_shadow:
 *   npx tsx tests/migrate-step.test.ts
 */
import './require-test-db';
import { PrismaClient } from '@prisma/client';
import { spawn } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

const ROOT = path.join(__dirname, '..');
const url = new URL(process.env.DATABASE_URL!);
const scratch = `${url.pathname.slice(1)}_shadow`;
url.pathname = `/${scratch}`;
const client = () => new PrismaClient({ datasourceUrl: `${url}?connection_limit=1` });

let passed = 0;
let failed = 0;
const eq = <T>(actual: T, expected: T, m: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log((ok ? '  ✅ ' : '  ❌ ') + (ok ? m : `${m}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`));
};

// -- migrations of its own ---------------------------------------------------------
const dir = mkdtempSync(path.join(tmpdir(), 'migrate-step-'));
const schema = path.join(dir, 'schema.prisma');
const migration = (name: string, sql: string) => {
  mkdirSync(path.join(dir, 'migrations', name), { recursive: true });
  writeFileSync(path.join(dir, 'migrations', name, 'migration.sql'), sql);
};
writeFileSync(schema, 'datasource db {\n  provider = "mysql"\n  url      = env("DATABASE_URL")\n}\n');
migration('1_init', 'CREATE TABLE Other (id INT PRIMARY KEY);\nCREATE TABLE Thing (id INT PRIMARY KEY);\n');
writeFileSync(path.join(dir, 'migrations', 'migration_lock.toml'), 'provider = "mysql"\n');

/** Run a program; its exit code and everything it said. */
const run = (args: string[]) => new Promise<{ code: number | null; said: string }>((resolve) => {
  const p = spawn('npx', args, { cwd: ROOT, env: { ...process.env, DATABASE_URL: url.toString(), MIGRATE_LOCK_WAIT: '8' } });
  let said = '';
  p.stdout.on('data', (d) => (said += d));
  p.stderr.on('data', (d) => (said += d));
  p.on('close', (code) => resolve({ code, said }));
});
const migrate = () => run(['tsx', 'prisma/migrate.ts', schema]);
const prisma = (...args: string[]) => run(['prisma', 'migrate', ...args, '--schema', schema]);

// -- the database ------------------------------------------------------------------
const db = client();
const columns = async (table: string) =>
  (await db.$queryRaw<{ c: string }[]>`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ${table} ORDER BY ordinal_position`).map((r) => r.c);
const history = async () => (await db.$queryRaw<{ m: string }[]>`SELECT migration_name AS m FROM _prisma_migrations ORDER BY started_at`).map((r) => r.m);

/** A job that has read `Thing` in a transaction it doesn't end, for as long as `work` takes. */
async function whileHeld<T>(work: () => Promise<T>): Promise<T> {
  const job = client();
  try {
    return await job.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT * FROM Thing`;
      return work();
    }, { timeout: 60_000 });
  } finally {
    await job.$disconnect();
  }
}
/** The longest a page that reads `Thing` waits meanwhile, in ms. */
async function slowestRead<T>(work: () => Promise<T>): Promise<[T, number]> {
  const page = client();
  let done = false;
  let slowest = 0;
  const reading = (async () => {
    while (!done) {
      const start = Date.now();
      await page.$queryRaw`SELECT * FROM Thing`;
      slowest = Math.max(slowest, Date.now() - start);
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  const result = await work();
  done = true;
  await reading;
  await page.$disconnect();
  return [result, slowest];
}

async function main() {
  const server = new PrismaClient();
  await server.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${scratch}\``);
  await server.$executeRawUnsafe(`CREATE DATABASE \`${scratch}\``);
  await server.$disconnect();

  console.log('An empty database');
  eq((await migrate()).code, 0, 'the first start works');
  eq(await columns('Thing'), ['id'], 'and makes the tables');

  console.log('Nothing to apply');
  eq((await whileHeld(migrate)).code, 0, 'a restart during a job doesn\'t wait for it');

  console.log('A table in use');
  migration('2_two', 'SET SESSION lock_wait_timeout = 1;\nALTER TABLE Other ADD a INT;\nALTER TABLE Thing ADD a INT;\n');
  const [gaveUp, slowest] = await whileHeld(() => slowestRead(migrate));
  eq([gaveUp.code, gaveUp.said.includes('Thing is still in use')], [1, true], 'it gives up and names the table');
  eq(slowest < 5_000, true, `a page waits ${slowest} ms at most, not all of the 8 s`);
  eq([await history(), await columns('Other')], [['1_init'], ['id']], 'nothing was changed or recorded');
  eq((await migrate()).code, 0, 'the next try, with the table free, works');
  eq([await columns('Other'), await columns('Thing')], [['id', 'a'], ['id', 'a']], 'and applies all of it');

  console.log('A transaction that starts just before the ALTER');
  migration('3_three', 'SET SESSION lock_wait_timeout = 1;\nALTER TABLE Other ADD b INT;\nALTER TABLE Thing ADD b INT;\n');
  const late = await whileHeld(() => prisma('deploy'));
  eq([late.code, late.said.includes('P3018'), late.said.includes('query number 3')], [1, true, true], 'the migration stops by itself and says at which statement');
  eq([await columns('Other'), await columns('Thing')], [['id', 'a', 'b'], ['id', 'a']], 'what came before it stays');
  const refused = await migrate();
  eq([refused.code, refused.said.includes('P3009')], [1, true], 'every later start is refused');
  await db.$executeRawUnsafe('ALTER TABLE Other DROP COLUMN b');
  eq((await prisma('resolve', '--rolled-back', '3_three')).code, 0, 'undone by hand and marked as rolled back');
  eq((await migrate()).code, 0, 'it is applied again');
  eq([await columns('Other'), await columns('Thing')], [['id', 'a', 'b'], ['id', 'a', 'b']], 'completely');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS \`${scratch}\``).catch(() => {});
    await db.$disconnect();
    rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
