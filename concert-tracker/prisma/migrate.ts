/**
 * `prisma migrate deploy` for a database that is in use (#130). An ALTER TABLE waits for
 * every open transaction that has read the table, and everyone who reads it next waits
 * behind the ALTER: one job with a forgotten transaction stops the whole app. MariaDB
 * waits a day by default.
 *
 * So when a migration is pending, this first asks for each table on its own, a second
 * at a time, and lets the readers through in between. A table still held after a minute
 * ends it here, exit 1, with nothing changed: the container is started again later. Should a
 * transaction start right after that, the migration's own `lock_wait_timeout` stops it
 * (tests/migrations.test.ts); README, "Staging and releases", has the way back from there.
 *
 *   node prisma/migrate.js [schema.prisma]     (bundled by the Dockerfile)
 */
import { PrismaClient } from '@prisma/client';
import { spawnSync } from 'child_process';
import { existsSync, readdirSync } from 'fs';
import path from 'path';

const schema = path.resolve(process.argv[2] ?? 'prisma/schema.prisma');
/** How long to try, all tables together. */
const GIVE_UP_MS = Number(process.env.MIGRATE_LOCK_WAIT ?? 60) * 1000;
/** The longest a reader waits behind this. */
const TRY_SECONDS = 1;
const PAUSE_MS = 3_000;

const LOCK_WAIT_TIMEOUT = '1205';
const isLockTimeout = (e: unknown) => (e as { meta?: { code?: string } })?.meta?.code === LOCK_WAIT_TIMEOUT;

async function pending(db: PrismaClient, tables: string[]): Promise<string[]> {
  const applied = tables.includes('_prisma_migrations')
    ? await db.$queryRaw<{ name: string }[]>`SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`
    : [];
  const done = new Set(applied.map((m) => m.name));
  const dir = path.join(path.dirname(schema), 'migrations');
  return readdirSync(dir).filter((name) => existsSync(path.join(dir, name, 'migration.sql')) && !done.has(name)).sort();
}

/** Whether every table was free once: nothing holds one for long. */
async function everyTableIsFree(db: PrismaClient, tables: string[]): Promise<boolean> {
  await db.$executeRawUnsafe(`SET SESSION lock_wait_timeout = ${TRY_SECONDS}`);
  const giveUpAt = Date.now() + GIVE_UP_MS;
  for (const table of tables) {
    for (;;) {
      try {
        await db.$executeRawUnsafe(`LOCK TABLES \`${table}\` WRITE`);
        await db.$executeRawUnsafe('UNLOCK TABLES');
        break;
      } catch (e) {
        if (!isLockTimeout(e)) throw e;
      }
      if (Date.now() >= giveUpAt) {
        console.error(
          `[migrate] ${table} is still in use after ${GIVE_UP_MS / 1000} s: an open transaction has read it. Nothing was changed. ` +
            'Usually a job is running (a crawl, or what follows it); start this again when it is done.',
        );
        return false;
      }
      console.log(`[migrate] waiting for ${table}`);
      await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
  }
  return true;
}

async function main(): Promise<number> {
  const url = new URL(process.env.DATABASE_URL ?? '');
  url.searchParams.set('connection_limit', '1'); // LOCK TABLES and SET SESSION belong to a connection
  const db = new PrismaClient({ datasourceUrl: url.toString() });
  try {
    const tables = (await db.$queryRaw<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' ORDER BY table_name`).map((t) => t.name);
    const waiting = await pending(db, tables);
    if (waiting.length > 0) {
      console.log(`[migrate] to apply: ${waiting.join(', ')}`);
      if (!(await everyTableIsFree(db, tables))) return 1;
    }
  } finally {
    await db.$disconnect();
  }
  // Always, also with nothing to apply: it refuses to go on after a migration that failed.
  const cli = ['/opt/prisma', process.cwd()].map((dir) => path.join(dir, 'node_modules/prisma/build/index.js')).find(existsSync);
  if (!cli) throw new Error('the Prisma CLI is not installed');
  return spawnSync(process.execPath, [cli, 'migrate', 'deploy', '--schema', schema], { stdio: 'inherit' }).status ?? 1;
}

main()
  .catch((e) => { console.error('[migrate]', e); return 1; })
  .then((code) => process.exit(code));
