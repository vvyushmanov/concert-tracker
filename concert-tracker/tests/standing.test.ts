/**
 * When a concert is on, gone, or nobody knows (lib/standing.ts, #349). No database.
 *   npx tsx tests/standing.test.ts
 */
import { standingOf, type Seen } from '@/lib/standing';

let failed = 0;
const DAY = 86400;
const NOW = 1_800_000_000;
const is = (sources: Seen[], want: string, m: string) => {
  const got = standingOf(sources, NOW);
  if (got !== want) failed++;
  console.log(got === want ? `  ✅ ${m}` : `  ❌ ${m}: ${got}, not ${want}`);
};
/** Seen so many days ago; `gone`: missing since then. */
const seen = (days: number, gone?: number): Seen => ({ lastSeenAt: NOW - days * DAY, listedAt: null, goneAt: gone === undefined ? null : NOW - gone * DAY });

is([seen(1)], 'on', 'its only source has it');
is([seen(9, 2)], 'gone', 'its only source has dropped it');
is([seen(9, 2), seen(3)], 'on', 'one has dropped it, another has it');
is([seen(9, 2), seen(12, 1)], 'gone', 'both have');
is([seen(30)], 'unknown', 'nobody has looked for a month: a crawl that is off makes nothing vanish');
is([seen(9, 2), seen(30)], 'gone', 'nor does it keep one that the other has dropped');
is([{ ...seen(30), listedAt: NOW - DAY }], 'on', 'seen on a page, and not written since');
is([seen(15)], 'unknown', 'two weeks, and a day for a look that comes late');
is([], 'unknown', 'none at all');

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
