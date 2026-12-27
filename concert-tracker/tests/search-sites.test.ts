/**
 * Which sites a search is told to leave out (lib/concertSearch/sites.ts). No database, no network.
 *
 *   npx tsx tests/search-sites.test.ts
 */
import { countedSite, sitesToLeaveOut, type Attempt } from '@/lib/concertSearch/sites';
import { CLOSED_SITES } from '@/lib/pageCheck/sites';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  g === w ? passed++ : failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};

const DAY = 86_400;
const START = Date.UTC(2027, 0, 10) / 1000;
/** '-': in vain, '+': it could be read; one answer a day. */
const days = (site: string, what: string, from = START): Attempt[] => [...what].map((c, i) => ({ site, at: from + i * DAY, good: c === '+' }));
const out = (attempts: Attempt[], after = 5) => sitesToLeaveOut(attempts, START + after * DAY);
const isOut = (attempts: Attempt[], after?: number) => out(attempts, after).includes('a.example');

eq(CLOSED_SITES.every((site) => out([]).includes(site)), true, 'the closed ones, always');
eq([out([]).includes('jambase.com'), out([], 60).includes('jambase.com')], [true, false], 'what the trials couldn\'t read, for six weeks');
eq(sitesToLeaveOut([{ site: 'jambase.com', at: START, good: true }], START).includes('jambase.com'), false, 'unless it can be read now');
eq(['--', '---', '+---', '---+', '-+--', '+--'].map((what) => isOut(days('a.example', what))), [false, true, true, false, false, false], 'three times in vain, and not since');
eq(isOut(days('a.example', '---').map((a) => ({ ...a, at: START }))), false, 'not when all was on one day');
eq([isOut(days('a.example', '---'), 43), isOut(days('a.example', '---'), 45)], [true, false], 'six weeks later it gets another chance');
eq(isOut([...days('a.example', '---'), ...days('a.example', '-', START + 45 * DAY)], 50), true, 'in vain again: out again');
eq(isOut(days('a.example', '---').reverse()), true, 'in whatever order they come');
eq(out(days('3.4', '---')).includes('3.4'), false, 'only names of sites');
eq(['https://www.a.example/x', 'http://tickets.shop.co.uk', 'https://Band.WordPress.com/tour', 'https://band.bandcamp.com/'].map(countedSite), ['a.example', 'shop.co.uk', 'band.wordpress.com', 'band.bandcamp.com'], 'where everybody has a site of their own, each counts for itself');
const many = out(Array.from({ length: 100 }, (_, i) => days(`s${i}.example`, '---')).flat());
eq([many.length, CLOSED_SITES.every((site) => many.includes(site))], [60, true], 'at most sixty, the closed ones among them');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
