/**
 * Whom the search asks about and when (lib/concertSearch/due.ts), and what of an answer is looked at on its pages and
 * stored (check.ts, yardstick.ts). No database, no network: the pages are made up.
 *
 *   npx tsx tests/search-due.test.ts
 */
import { parseDayKey } from '@/lib/concertDates';
import { checkOne, heldBack, recordOf, type Seen } from '@/lib/concertSearch/check';
import { nextAfter, whoIsDue, type Followed } from '@/lib/concertSearch/due';
import type { Named } from '@/lib/concertSearch/question';
import { searchProblem } from '@/lib/concertSearch/settings';
import { attemptsOf } from '@/lib/concertSearch/sites';
import { measure } from '@/lib/concertSearch/yardstick';
import type { Opened } from '@/lib/pageCheck/openPage';
import { reader } from '@/lib/pageCheck/verify';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  g === w ? passed++ : failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};
const DAY = 86400;
const day = (key: string) => parseDayKey(key)!;
const NOW = Date.UTC(2027, 0, 4, 9) / 1000;

function due() {
  console.log('— whose turn it is —');
  const artist = (id: number, more: Partial<Followed> = {}): Followed =>
    ({ id, name: `a${id}`, followers: [{ userId: 1, since: NOW - 100 * DAY }], beyond: [], isActive: true, lostAt: null, search: null, ...more });
  const asked = (daysAgo: number, more: Partial<NonNullable<Followed['search']>> = {}): Followed['search'] =>
    ({ askedAt: NOW - daysAgo * DAY, answeredAt: NOW - daysAgo * DAY, nextAt: nextAfter(NOW - daysAgo * DAY, { isActive: true }), failures: 0, beyond: [], ...more });
  const why = (a: Followed, now = NOW) => whoIsDue([a], { now, newPerUser: 9 }).due[0]?.why ?? null;

  eq([why(artist(1)), why(artist(1, { followers: [] }))], ['followed', null], 'one that nobody was asked about, if somebody follows them');
  eq([3, 6, 7].map((d) => why(artist(1, { search: asked(d) }))), [null, null, 'round'], 'after a week');
  eq([why(artist(1, { search: asked(6.6) })), why(artist(1, { search: asked(7, { nextAt: NOW + 1 }) }))], ['round', null], 'the run of a week later may begin a little earlier');
  const quiet = (d: number) => asked(d, { nextAt: nextAfter(NOW - d * DAY, { isActive: false }) });
  eq([7, 27, 28].map((d) => why(artist(1, { search: quiet(d) }))), [null, null, 'round'], 'four weeks when they have no concert');
  const fan = [{ userId: 1, since: NOW - 100 * DAY }, { userId: 2, since: NOW - 2 * DAY }];
  eq([5, 8].map((d) => why(artist(1, { search: quiet(d), followers: fan }))), [null, 'followed'], 'a new follower brings it forward, but not within a week');
  eq([why(artist(1, { search: quiet(8), beyond: ['jp'] })), why(artist(1, { search: { ...quiet(8)!, beyond: ['jp', 'us'] }, beyond: ['jp'] }))], ['country', null], 'and so does a country that no answer was asked for');
  eq([NOW - 9 * DAY, NOW - DAY].map((lostAt) => why(artist(1, { search: quiet(8), lostAt }))), [null, 'lost'], 'and a concert that has vanished since');
  eq([1, 2, 3, 4, 9].map((failures) => (nextAfter(NOW, { failures, isActive: true }) - NOW) / DAY), [0.5, 1.5, 3.5, 6.5, 6.5], 'after failures it waits longer and longer');
  const broken = (d: number) => artist(1, { search: { askedAt: NOW - d * DAY, answeredAt: null, nextAt: nextAfter(NOW - d * DAY, { failures: 2, isActive: true }), failures: 2, beyond: [] }, followers: fan });
  eq([why(broken(1)), why(broken(2))], [null, 'followed'], 'and a new follower doesn’t change that');

  const many = [
    artist(1, { search: asked(9) }), artist(2, { search: asked(20) }), artist(3), artist(4, { followers: fan }),
    ...[5, 6, 7].map((id) => artist(id, { followers: [{ userId: 3, since: NOW - id * DAY }] })), artist(8, { search: asked(8), lostAt: NOW }),
  ];
  const plan = whoIsDue(many, { now: NOW, newPerUser: 2 });
  eq([plan.due.map((d) => d.artist.id), plan.later], [[4, 3, 7, 6, 8, 2, 1], 1], 'first whom most wait for, then the longest wait; one user’s list doesn’t take the day');
}

const named = (more: Partial<Named> = {}): Named & { day: number } =>
  ({ day: day('2027-03-12'), city: 'Berlin', country: 'de', venue: 'Hall', with: [], urls: ['https://ironvale.example/tour'], evidence: '', status: 'on', byOthers: false, ...more } as Named & { day: number });

function held() {
  console.log('— what isn’t looked at —');
  const why = (more: Partial<Named>, beyond: string[] = []) => heldBack(named(more), { today: day('2027-01-04'), beyond });
  eq(why({}), null, 'a concert is');
  eq([why({ status: 'cancelled' }), why({ status: 'postponed' }), why({ byOthers: true }), why({ day: null }), why({ city: '' }), why({ country: null }), why({ urls: [] })],
    ['cancelled', 'postponed', 'by others', 'no day', 'no city', 'no country', 'no page'], 'what is off, by a tribute band, or says too little isn’t');
  eq([why({ day: day('2027-01-03') }), why({ day: day('2027-01-03'), from: day('2027-01-02'), to: day('2027-01-05') })], ['over', null], 'nor what is over, but a festival that lasts');
  eq([why({ country: 'jp' }), why({ country: 'jp' }, ['jp']), why({ country: 'ge' })], ['not asked for', null, null], 'nor a country far away that nobody has on their list');
}

const pages: Record<string, string | Opened> = {
  'https://ironvale.example/tour': '<title>Iron Vale – Official Website</title><h1>Iron Vale on tour</h1><div class="row"><span>12.03.2027</span> <span>Berlin</span> <span>Hall</span> <a href="https://www.eventim.de/event/iron-vale-1/">Tickets</a></div><div class="row"><span>14.03.2027</span> <span>Bonn</span> <span>Club</span></div>',
  'https://bigfest.example/': '<title>Big Fest 2027</title><h1>Big Fest 2027</h1><p>11.06.2027 – 13.06.2027, Berlin</p><h2>Line-up</h2><ul><li>Iron Vale</li><li>Mire</li></ul>',
  'https://silent.example/': '<title>Iron Vale</title><p>Tour dates soon</p>',
  'https://down.example/': { kind: 'unopened', why: 'HTTP 503', again: true },
};
async function checks() {
  console.log('— what the pages say —');
  let opened = 0;
  const read = reader(undefined, async (url) => { opened++; const p = pages[url]; return typeof p === 'object' ? p : p ? { kind: 'page', url, on: '2027-01-04', html: `<html><body>${p}</body></html>` } : { kind: 'unopened', why: 'HTTP 404', again: false }; });
  const of = { artist: 'Iron Vale', longerNames: [], cities: ['Berlin'] };
  const seen = await checkOne(named({ with: ['Nobody'] }), of, read);
  eq([seen.verdict, seen.confirmed], ['confirmed', {
    event_url: 'https://ironvale.example/tour', pages: ['https://ironvale.example/tour'], date_start: '2027-03-12', date_end: null, venue: 'Hall', event_name: null, performers: [],
    ticket_links: [{ vendor: 'Eventim', url: 'https://www.eventim.de/event/iron-vale-1/' }],
  }], 'what is confirmed has what the page shows, and not who the answer says plays too');
  eq((await checkOne(named({ venue: 'Arena' }), of, read)).confirmed?.venue ?? null, null, 'a venue that isn’t on it is left out');
  const wrong = await checkOne(named({ day: day('2027-03-13') }), of, read);
  eq([wrong.verdict, wrong.confirmed, wrong.pages], ['not there', null, [{ site: 'ironvale.example', url: 'https://ironvale.example/tour', opened: true, days: true, has: false }]], 'a day that isn’t there');
  eq(opened, 1, 'and the page was opened once for all of them');
  const fest = named({ day: day('2027-06-12'), from: day('2027-06-11'), to: day('2027-06-13'), event: 'Big Fest', venue: undefined, urls: ['https://bigfest.example/'] });
  const { confirmed } = await checkOne(fest, of, read);
  eq([confirmed?.date_start, confirmed?.date_end, confirmed?.event_name], ['2027-06-11', '2027-06-13', 'Big Fest'], 'a festival has the days of its page');
  const down = await checkOne(named({ urls: ['https://down.example/', 'https://gone.example/'] }), of, read);
  eq([down.verdict, down.again, down.pages.map((p) => [p.opened, p.why, p.again ?? false])], ['unopened', true, [[false, 'HTTP 503', true], [false, 'HTTP 404', false]]], 'no page opens, and one of them may later');
  eq((await checkOne(named({ urls: ['https://silent.example/', 'https://ironvale.example/tour'] }), of, read)).pages.map((p) => [p.site, p.days, p.has]),
    [['silent.example', false, false], ['ironvale.example', true, true]], 'each page by itself: one without days, one with the concert');
}

function records() {
  console.log('— what becomes of it —');
  const seen = (from: string, to: string | null = null): Seen => ({ event_url: 'https://a.example/', pages: ['https://a.example/'], date_start: from, date_end: to, venue: null, event_name: null, performers: [], ticket_links: null });
  const berlin = { id: 7, city: 'Berlin', country: 'de', seen: seen('2027-03-12') };
  const { also: none, ...record } = recordOf(berlin, 'Iron Vale', [{ city: 'Bonn', country: 'de', seen: seen('2027-03-14') }], 5);
  eq([record.artist, record.city, record.country, record.claim, record.tell_since, none], ['Iron Vale', 'Berlin', 'Germany', 7, 5, undefined], 'a record knows its claim, and since when it is news');
  eq(recordOf(berlin, 'Iron Vale', [{ city: 'Wien', country: 'at', seen: seen('2027-03-11', '2027-03-13') }], null).also, [{ city: 'Wien', country: 'Austria' }], 'another city on the same day is named: two shows, or a mistake');

  console.log('— held against the crawl —');
  const known = [{ id: 1, country: 'de', from: day('2027-03-12'), to: day('2027-03-12') }, { id: 2, country: 'de', from: day('2027-06-11'), to: day('2027-06-13') }, { id: 3, country: 'fr', from: day('2027-04-01'), to: day('2027-04-01') }];
  const claim = (country: string, d: string, isConfirmed = true) => ({ country, from: day(d), to: day(d), isConfirmed });
  eq(measure(known, [claim('de', '2027-03-12'), claim('de', '2027-06-12', false), claim('de', '2027-04-01')]), { known: 3, named: 2, confirmed: 1, missed: [3] }, 'by country and day, a day of a festival for all of it');
  eq(measure([], [claim('de', '2027-03-12')]), { known: 0, named: 0, confirmed: 0, missed: [] }, 'nothing known, nothing missed');

  console.log('— sites and settings —');
  const page = (site: string, days: boolean, again = false) => ({ site, url: `https://${site}/`, opened: days, days, has: false, ...(again && { again }) });
  eq(attemptsOf([{ answerId: 1, at: 5, pages: [page('a.example', false), page('b.example', false, true)] }, { answerId: 1, at: 5, pages: [page('a.example', true)] }, { answerId: 2, at: 6, pages: [page('a.example', false)] }]),
    [{ site: 'a.example', at: 5, good: true }, { site: 'a.example', at: 6, good: false }], 'a site counts once for an answer, and not when it was only down');
  eq([['CONCERT_SEARCH', 'Keep'], ['CONCERT_SEARCH', 'on'], ['CONCERT_SEARCH_MONTH_USD', '12.5'], ['CONCERT_SEARCH_MONTH_USD', '-1'], ['CONCERT_SEARCH_PER_DAY', '1.5'], ['CONCERT_SEARCH_PER_DAY', ''], ['FANART_API_KEY', 'x']]
    .map(([key, value]) => searchProblem(key, value) === null), [true, false, true, false, false, true, true], 'what an admin may type');
}

async function main() {
  due();
  held();
  await checks();
  records();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
