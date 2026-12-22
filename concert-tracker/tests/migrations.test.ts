/**
 * Every new migration gives up a lock after a minute (#130). An ALTER TABLE waits for each
 * open transaction that has read the table, a day by default, and everyone who reads the
 * table next waits behind it. Needs no database:
 *   npx tsx tests/migrations.test.ts
 */
import { readdirSync, readFileSync } from 'fs';
import path from 'path';

const DIR = path.join(__dirname, '../prisma/migrations');
const RULE = 'SET SESSION lock_wait_timeout = 60;';
/** The last one before the rule. Applied migrations are never edited. */
const LAST_WITHOUT = '20261224000000_flight_offer_searched';
const WITHOUT = 27;

let failed = 0;
const check = (ok: boolean, m: string) => {
  if (!ok) failed++;
  console.log((ok ? '  ✅ ' : '  ❌ ') + m);
};

const names = readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
const later = names.filter((n) => n > LAST_WITHOUT);
check(
  names.length - later.length === WITHOUT,
  `${WITHOUT} migrations up to ${LAST_WITHOUT} (some are dated ahead of the calendar: a new one needs a name that sorts after the last)`,
);
for (const name of later) {
  const sql = readFileSync(path.join(DIR, name, 'migration.sql'), 'utf8');
  const first = sql.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('--'));
  check(first === RULE, `${name} starts with: ${RULE}`);
}
console.log(failed ? `\n${failed} failed` : `\nall good, ${later.length} migration(s) under the rule`);
process.exit(failed ? 1 : 0);
