/**
 * Unit tests for the pure concert helpers: dates (#31), ticket links (#25),
 * search, artist options and sorting (#27, #36). No database.
 *
 *   npx tsx tests/concert-helpers.test.ts
 */
import {
  DAY_SECONDS,
  concertDay,
  concertDayKey,
  earliestToday,
  isSingleDay,
  isUpcoming,
  viewerToday,
} from '@/lib/concertDates';
import { normalizeTicketLinks } from '@/lib/ticketLinks';
import {
  followedArtistOptions,
  matchesSearch,
  sortConcerts,
  userArtistOn,
  type ListConcert,
} from '@/lib/concertList';
import { format } from 'date-fns';

let passed = 0;
let failed = 0;
function check(cond: boolean, msg: string) {
  if (cond) {
    passed++;
    console.log(`  ✅ ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ ${msg}`);
  }
}
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(ok, ok ? msg : `${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// ── Dates ────────────────────────────────────────────────────────────────────
console.log('\nConcert dates (#31)');
const MAR15 = Date.UTC(2027, 2, 15) / 1000; // a concert on 15 March 2027, stored as midnight UTC
const concert = { dateStart: MAR15, dateEnd: MAR15 };

for (const tz of ['America/New_York', 'UTC', 'Asia/Tbilisi']) {
  process.env.TZ = tz; // Node re-reads TZ on change
  eq(format(concertDay(MAR15), 'yyyy-MM-dd'), '2027-03-15', `${tz}: shows the concert's own day`);
  eq(concertDayKey(MAR15), '2027-03-15', `${tz}: day key`);

  // Every hour of the viewer's local 15 March: still upcoming. Local 16 March: not.
  let allDay = true;
  for (let h = 0; h < 24; h++) {
    const local = new Date(2027, 2, 15, h, 30);
    if (!isUpcoming(concert, viewerToday(local))) allDay = false;
    // The server keeps it too, whatever the viewer's zone.
    if (concert.dateEnd < earliestToday(Math.floor(local.getTime() / 1000))) allDay = false;
  }
  check(allDay, `${tz}: listed for the whole of its day`);
  check(!isUpcoming(concert, viewerToday(new Date(2027, 2, 16, 0, 30))), `${tz}: gone the next day`);
}
process.env.TZ = 'UTC';

const fest = { dateStart: MAR15, dateEnd: MAR15 + 2 * DAY_SECONDS };
check(isUpcoming(fest, MAR15 + 2 * DAY_SECONDS), 'a 3-day festival stays until its last day');
check(!isUpcoming(fest, MAR15 + 3 * DAY_SECONDS), '…and goes the day after');
check(isUpcoming({ dateStart: MAR15, dateEnd: MAR15 - DAY_SECONDS }, MAR15), 'dateEnd before dateStart falls back to dateStart');
check(isSingleDay(concert) && !isSingleDay(fest), 'single-day detection');

// ── Ticket links ─────────────────────────────────────────────────────────────
console.log('\nTicket links (#25)');
const EVENT = 'https://en.concerts-metal.com/concert_-_X-237655.html';
eq(
  normalizeTicketLinks(
    '[{"vendor": "Cdiscount", "url": "lkt_78128.html", "price": "66.4 EUR"},' +
      ' {"vendor": "Cdiscount", "url": "lkt_78128.html", "price": "66.4 EUR"},' +
      ' {"vendor": "Fnacspectacles", "url": "lkt_78136.html"}]',
    EVENT
  ),
  [
    { url: 'https://en.concerts-metal.com/lkt_78128.html', vendor: 'Cdiscount', price: '66.4 EUR', label: 'Cdiscount · 66.4 EUR' },
    { url: 'https://en.concerts-metal.com/lkt_78136.html', vendor: 'Fnacspectacles', price: null, label: 'Fnacspectacles' },
  ],
  'objects: relative URL resolved, label "vendor · price", duplicates dropped'
);
eq(
  normalizeTicketLinks(['https://tickets.example.com/a'], EVENT).map((l) => [l.url, l.label]),
  [['https://tickets.example.com/a', 'Tickets']],
  'old rows: plain URL strings'
);
eq(normalizeTicketLinks('[]', EVENT), [], 'empty');
eq(normalizeTicketLinks('not json', EVENT), [], 'broken JSON');
eq(normalizeTicketLinks(['javascript:alert(1)', { url: 'data:text/html,x' }], EVENT), [], 'non-http URLs dropped');

// ── Search, options, sort ────────────────────────────────────────────────────
console.log('\nSearch, artist options, sorting (#27, #36)');
const a = (id: number, name: string, playcount: number, followed: boolean) => ({ id, name, playcount, followed });
const HEAD = a(1, 'Zeta Headliner', 5, false);
const SUPPORT = a(2, 'Alpha Support', 900, true);
const OTHER = a(3, 'Mid Band', 50, true);
const concerts: ListConcert[] = [
  {
    id: 10, eventName: 'Zeta Headliner Tour', venue: 'Halle', dateStart: 300, createdAt: 1,
    cityMapping: { originalCity: 'Düsseldorf' }, countryObj: { name: 'Germany' },
    artist: HEAD,
    artists: [
      { artistId: 1, isPrimary: true, artist: HEAD },
      { artistId: 2, isPrimary: false, artist: SUPPORT },
    ],
  },
  {
    id: 11, eventName: 'Mid Band live', venue: 'Club', dateStart: 100, createdAt: 3,
    cityMapping: { originalCity: 'Paris' }, countryObj: { name: 'France' },
    artist: OTHER,
    artists: [{ artistId: 3, isPrimary: true, artist: OTHER }],
  },
  {
    id: 12, eventName: 'Fest', venue: 'Field', dateStart: 200, createdAt: 2,
    cityMapping: { originalCity: 'Lyon' }, countryObj: { name: 'France' },
    artist: HEAD,
    artists: [{ artistId: 1, isPrimary: true, artist: HEAD }],
  },
];
check(matchesSearch(concerts[0], 'alpha support'), 'search finds a support act');
check(matchesSearch(concerts[0], 'dusseldorf') && matchesSearch(concerts[0], 'DÜSSELDORF'), 'search ignores case and diacritics');
check(!matchesSearch(concerts[1], 'alpha'), 'search does not match other concerts');
eq(userArtistOn(concerts[0])?.name, 'Alpha Support', "the user's artist is the followed one, not the headliner");
eq(followedArtistOptions(concerts), [{ id: 2, name: 'Alpha Support' }, { id: 3, name: 'Mid Band' }], 'artist filter lists every followed performer');
eq(sortConcerts(concerts, 'date').map((c) => c.id), [11, 12, 10], 'date');
eq(sortConcerts(concerts, 'recent').map((c) => c.id), [11, 12, 10], 'recently added uses createdAt');
eq(sortConcerts(concerts, 'artist').map((c) => c.id), [10, 11, 12], "artist name uses the user's artist");
eq(sortConcerts(concerts, 'playcount').map((c) => c.id), [10, 11, 12], "popularity uses the user's artist");
check(sortConcerts(concerts, 'date') !== concerts, 'sorting returns a copy');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
