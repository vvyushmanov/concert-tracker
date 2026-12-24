/**
 * The migrated database is what prisma/schema.prisma describes (#71). A change of the schema without its
 * migration fails here, and a column the code gave up is listed until the migration that drops it: Prisma
 * offers that DROP COLUMN in whatever migration comes next, while the release before still selects the
 * column. Needs a test database (tools/test-db.sh):
 *   npx tsx tests/schema.test.ts
 */
import './require-test-db';
import { execFileSync } from 'child_process';
import { join } from 'path';
import { prisma } from '@/lib/prisma';

/** "Table.column": given up, and dropped in the release after the one that did. With its issue. */
const WAITING: string[] = [];

let failed = 0;
const check = (ok: boolean, m: string) => {
  if (!ok) failed++;
  console.log((ok ? '  ✅ ' : '  ❌ ') + m);
};

async function main() {
  const top = join(__dirname, '..');
  // What Prisma would do to the database to make it what the schema says
  const sql = execFileSync(join(top, 'node_modules/.bin/prisma'),
    ['migrate', 'diff', '--from-url', process.env.DATABASE_URL!, '--to-schema-datamodel', 'prisma/schema.prisma', '--script'],
    { cwd: top, encoding: 'utf8' });
  const steps = sql.split('\n').filter((l) => l.trim() && !l.startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
  const dropped = steps.flatMap((step) => {
    const table = /^ALTER TABLE `(\w+)` DROP COLUMN/.exec(step)?.[1];
    return table ? [...step.matchAll(/DROP COLUMN `(\w+)`/g)].map(([, column]) => `${table}.${column}`) : [];
  });
  const others = steps.filter((step) => !/^ALTER TABLE `\w+` (DROP COLUMN `\w+`(,\s*)?)+$/.test(step));
  check(others.length === 0, `the migrations make what the schema says${others.map((s) => `\n     missing: ${s}`).join('')}`);
  check(dropped.sort().join() === [...WAITING].sort().join(), `a column that isn't in the schema any more waits in the list here (there: ${dropped.join(', ') || 'none'}; listed: ${WAITING.join(', ') || 'none'})`);

  // "Düsseldorf" and "Dusseldorf" are two spellings with a mapping each (a hand-written migration; Prisma
  // can't say it, so a rebuilt table would lose it). Every other text compares without accents
  const [city] = await prisma.$queryRaw<{ collation: string }[]>`
    SELECT COLLATION_NAME AS collation FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'CityMapping' AND COLUMN_NAME = 'originalCity'`;
  check(city?.collation === 'utf8mb4_bin', `CityMapping.originalCity compares letter by letter (${city?.collation})`);
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await prisma.$disconnect();
    console.log(failed ? `\n${failed} failed` : '\nall good');
    process.exit(failed ? 1 : 0);
  });
