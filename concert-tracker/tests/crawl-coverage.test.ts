/**
 * What a crawl has proven (lib/crawlCoverage.ts, #92). Pure, no database:
 *   npx tsx tests/crawl-coverage.test.ts
 */
import {
  coverageOf, dayToUnix, firstDayOf, isMissing, pageFacts, parsePageBatchId, PAGE_SIZE, type CrawlPage,
} from '@/lib/crawlCoverage';

let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};

const day = (d: string) => dayToUnix(d) as number;
const page = (n: number, firstDay: string | null, listings = PAGE_SIZE, more: Partial<CrawlPage> = {}): CrawlPage => ({
  runId: 'run1', country: 'de', page: n, seenAt: 1000 + n, listings, firstDay: firstDay ? day(firstDay) : null, ...more,
});

console.log('— parsePageBatchId —');
const id = parsePageBatchId('1797916625996-445530-de-p100');
check(id?.runId === '1797916625996-445530' && id.country === 'de' && id.page === 100, 'the agent’s id');
check(parsePageBatchId('auto-1797916625996-3f2c') === null, 'a batch that is not a page');
check(parsePageBatchId('run-de-p0') === null, 'pages start at 1');

console.log('— days —');
check(dayToUnix('2027-05-20') === 1810771200, 'midnight UTC, like the writer');
check(dayToUnix('2027-02-30') === null && dayToUnix('soon') === null && dayToUnix(null) === null, 'not a day: null');
check(dayToUnix('0207-05-20') === null && dayToUnix('2038-01-20') === null, 'a day the INT column can’t hold: null');
check(firstDayOf([{ date_start: '0207-05-20' }, { date_start: '2027-05-20' }]) === day('2027-05-20'), 'a typo does not hide the others');
check(firstDayOf([{ date_start: '2027-05-21' }, { date_start: '2027-05-20' }, {}, null]) === day('2027-05-20'), 'the earliest of a page');
check(firstDayOf([]) === null, 'an empty page has none');

console.log('— pageFacts —');
const rec = (event_url: unknown) => ({ event_url, date_start: '2027-05-20' });
const good = rec('https://en.concerts-metal.com/concert_-_X-233624.html');
check(pageFacts([good, good]).listings === 2, 'every listing has its number');
check([null, 7, 'x', 'https://en.concerts-metal.com/', 'https://example.com/a-1.html', 'https://notconcerts-metal.com/a-1.html']
  .every((u) => pageFacts([good, rec(u)]).listings === null), 'one without it: the page proves nothing');
check(pageFacts([null]).listings === null && pageFacts([]).listings === 0, 'a broken record is one without it, an empty page is not');

console.log('— coverageOf —');
let c = coverageOf([page(2, '2027-02-01'), page(1, '2027-01-01'), page(3, '2027-03-01')]);
check(c.length === 1 && c[0].until === day('2027-03-01') && c[0].startedAt === 1001,
  'full pages only (a page limit, a stopped crawl): up to the last page’s first day');
c = coverageOf([page(1, '2027-01-01'), page(2, '2027-02-01', 7)]);
check(c[0].until === Infinity, 'a short last page: the whole country');
c = coverageOf([page(1, '2027-01-01'), page(2, '2027-02-01'), page(4, '2027-04-01', 3)]);
check(c[0].until === day('2027-02-01'), 'a lost page: only up to the gap');
c = coverageOf([page(1, '2027-01-01'), page(2, '2027-02-01', 24), page(4, '2027-04-01')]);
check(c[0].until === day('2027-02-01'), 'a short page before a gap is not the end');
check(coverageOf([page(2, '2027-02-01')]).length === 0, 'without the first page: nothing');
check(coverageOf([page(1, null)]).length === 0, 'a full page without dates: nothing');
c = coverageOf([page(1, '2027-01-01', 2), page(1, '2027-01-01', 2, { country: 'ge' }), page(1, '2027-01-01', 2, { runId: 'run2' })]);
check(c.length === 3, 'each crawl of each country on its own');

console.log('— isMissing —');
const H = 3600;
const at = (hours: number, until = Infinity) => ({ country: 'de', startedAt: hours * H, until });
const jan = { dateStart: day('2027-01-15'), lastSeenAt: 0 };
const daily = [at(12), at(24), at(36)];
check(isMissing(daily, jan), 'missed by three crawls, two a day');
check(!isMissing(daily.slice(1), jan), 'two are not enough');
check(!isMissing(daily, { ...jan, lastSeenAt: 12 * H }), 'only crawls after it was seen count');
check(!isMissing([at(30), at(30.2), at(30.4)], jan), 'three within one glitch, long after it was seen, are not enough');
check(isMissing([at(30), at(30.2), at(30.4), at(51)], jan), 'one more on the next day is');
const feb = [at(12), at(24, day('2027-02-01')), at(36, day('2027-03-01'))];
check(isMissing(feb, jan), 'crawls that stopped after its day count');
check(!isMissing(feb, { ...jan, dateStart: day('2027-02-01') }), 'one that stopped on its day does not');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
