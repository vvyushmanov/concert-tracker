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
let number = 1;
/** A listing that was seen so many days ago; `gone`: missing since then. */
const seen = (days: number, gone?: number): Seen => ({ sourceId: `cm:${number++}`, lastSeenAt: NOW - days * DAY, listedAt: null, goneAt: gone === undefined ? null : NOW - gone * DAY });

/** The same of what a search has found. */
const found = (days: number, gone?: number): Seen => ({ ...seen(days, gone), sourceId: `web:${number++}:2027-01-01` });

is([seen(1)], 'on', 'its only source has it');
is([seen(9, 2)], 'gone', 'its only source has dropped it');
is([seen(9, 2), seen(3)], 'on', 'one has dropped it, another has it');
is([seen(9, 2), seen(12, 1)], 'gone', 'both have');
is([seen(30)], 'unknown', 'nobody has looked for a month: a crawl that is off makes nothing vanish');
is([found(9, 2), seen(30)], 'gone', 'nor does it keep one that its pages have dropped');
is([seen(9, 2), found(30)], 'gone', 'nor do pages that don’t open keep one that the crawl has dropped');
is([seen(40, 30), seen(16)], 'unknown', 'posted again under a new number, and then no crawl: nobody has missed the new one');
is([seen(40, 30), seen(16), found(9, 2)], 'gone', 'but its pages have');
is([found(9, 2), found(30)], 'unknown', 'one band is off the bill, the page of the other doesn’t open');
is([{ ...seen(30), listedAt: NOW - DAY }], 'on', 'seen on a page, and not written since');
is([seen(15)], 'unknown', 'two weeks, and a day for a look that comes late');
is([], 'unknown', 'none at all');

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
