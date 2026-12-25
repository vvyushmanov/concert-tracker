/**
 * Which sites a search is told to leave out (lib/concertSearch/sites.ts). No database, no network.
 *
 *   npx tsx tests/search-sites.test.ts
 */
import { sitesToLeaveOut, type Attempt } from '@/lib/concertSearch/sites';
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
const out = (attempts: Attempt[], after = 5, ofArtist?: string[]) => sitesToLeaveOut(attempts, START + after * DAY, ofArtist);
const isOut = (attempts: Attempt[], after?: number) => out(attempts, after).includes('a.example');

eq(CLOSED_SITES.every((site) => out([]).includes(site)), true, 'the closed ones, always');
eq([out([]).includes('jambase.com'), out([], 60).includes('jambase.com')], [true, false], 'what the trials couldn\'t read, for six weeks');
eq(sitesToLeaveOut([{ site: 'jambase.com', at: START, good: true }], START).includes('jambase.com'), false, 'unless it can be read now');
eq(['--', '---', '+---', '---+', '-+--', '+--'].map((what) => isOut(days('a.example', what))), [false, true, true, false, false, false], 'three times in vain, and not since');
eq(isOut(days('a.example', '---').map((a) => ({ ...a, at: START }))), false, 'not when all was on one day');
eq([isOut(days('a.example', '---'), 43), isOut(days('a.example', '---'), 45)], [true, false], 'six weeks later it gets another chance');
eq(isOut([...days('a.example', '---'), ...days('a.example', '-', START + 45 * DAY)], 50), true, 'in vain again: out again');
eq(isOut(days('a.example', '---').reverse()), true, 'in whatever order they come');
eq(out([], 5, ['b.example']).includes('b.example'), true, 'one artist\'s last answer');
eq(out([], 5, ['3.4', 'localhost', 'B ad']).filter((s) => ['3.4', 'localhost', 'B ad'].includes(s)), [], 'only names of sites');
const many = out(Array.from({ length: 100 }, (_, i) => days(`s${i}.example`, '---')).flat());
eq([many.length, CLOSED_SITES.every((site) => many.includes(site))], [60, true], 'at most sixty, the closed ones among them');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
