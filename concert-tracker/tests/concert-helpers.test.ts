/**
 * Unit tests for the pure concert helpers: dates (#31), ticket links (#25),
 * search, artist options and sorting (#27, #36), concert rows (#41, #42).
 * No database.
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
  localDay,
  monthKey,
  parseMonthKey,
  viewerToday,
} from '@/lib/concertDates';
import { airbnbUrl, bookingUrl, calendarHref, hotelsUrl, inItsCity, inItsCountry, listHref, routeUrl, stayFor, venueMapUrl } from '@/lib/concertLinks';
import { normalizeTicketLinks } from '@/lib/ticketLinks';
import { matchesFilters, parseFilters, type FilterableConcert } from '@/lib/concertFilters';
import {
  followedArtistOptions,
  matchesSearch,
  sortConcerts,
  userArtistOn,
  type ListConcert,
} from '@/lib/concertList';
import {
  artistsLabel,
  eventLine,
  formatPrice,
  groupByMonth,
  isFestival,
  lowestPrice,
  leadName,
  rowArtists,
  tourName,
  type RowConcert,
} from '@/lib/concertRow';
import type { FlightInfo } from '@/lib/flights/view';
import { toCalendarConcert, toCardConcert, toCountryConcert, toPageConcert } from '@/lib/pageConcert';
import { initial, standIn } from '@/lib/standIn';
import { tourKey } from '@/lib/tours';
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
  eq(localDay(concertDay(MAR15)), MAR15, `${tz}: a day of the calendar is the concert's day`);
  eq(localDay(new Date(2027, 2, 15, 23, 59, 59)), MAR15, `${tz}: to its last second`);

  eq([new Date(2027, 2, 1), new Date(2027, 2, 31, 23, 59, 59)].map(monthKey), ['2027-03', '2027-03'], `${tz}: a month, from its first day to its last second`);
  eq(monthKey(parseMonthKey('2027-03')!), '2027-03', `${tz}: a month from the URL is that month`);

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

eq(
  [null, '', '2027', '2027-3', '2027-13', '2027-00', '2027-03-15', '0001-01', '1969-12', '3000-01', ' 2027-03'].map(parseMonthKey).filter(Boolean),
  [],
  'what is no month, or far from any concert, is none'
);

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
      { isPrimary: true, artist: HEAD },
      { isPrimary: false, artist: SUPPORT },
    ],
  },
  {
    id: 11, eventName: 'Mid Band live', venue: 'Club', dateStart: 100, createdAt: 3,
    cityMapping: { originalCity: 'Paris' }, countryObj: { name: 'France' },
    artist: OTHER,
    artists: [{ isPrimary: true, artist: OTHER }],
  },
  {
    id: 12, eventName: 'Fest', venue: 'Field', dateStart: 200, createdAt: 2,
    cityMapping: { originalCity: 'Lyon' }, countryObj: { name: 'France' },
    artist: HEAD,
    artists: [{ isPrimary: true, artist: HEAD }],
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
{
  const km: Record<number, number | null> = { 10: 900, 11: null, 12: 0 };
  const withKm = concerts.map((c) => ({ ...c, distanceKm: km[c.id] }));
  eq(sortConcerts(withKm, 'distance').map((c) => c.id), [12, 10, 11], 'closest first, unknown distances last');
}

// ---- Concert rows (#41, #42) ----
const D = Date.UTC(2027, 0, 12) / 1000;
const art = (name: string, followed: boolean, playcount = 0, isPrimary = false) => ({
  isPrimary,
  artist: { id: name.length, name, followed, playcount },
});
const tour: RowConcert = {
  eventName: 'Big Head - Europe 2027',
  dateStart: D,
  dateEnd: D,
  performers: JSON.stringify(['Big Head', 'Small One', 'Loved Band']),
  artists: [art('Big Head', false, 0, true), art('Small One', true, 10), art('Loved Band', true, 500)],
};
eq(rowArtists(tour), ['Loved Band', 'Small One'], 'row title: followed artists, most played first');
{
  const [head, small, loved] = tour.artists!;
  const withFavorite = { ...tour, artists: [head, { ...small, artist: { ...small.artist, favorite: true } }, loved] };
  eq(rowArtists(withFavorite), ['Small One', 'Loved Band'], 'a favorite before the more played');
  eq([leadName(tour), leadName(withFavorite), leadName({ artists: [] })], ['Big Head', 'Small One', 'Unknown Artist'], 'one name: the favorite, otherwise the headliner');
  const festival = ['A', 'B', 'C', 'D', 'E'].map((name, i) => ({ ...small, artist: { ...small.artist, name, playcount: i, favorite: true } }));
  eq(leadName({ artists: festival }), 'E · D · C +2', 'a festival with many favorites names the three most played');
  eq(rowArtists(withFavorite, 'loved'), ['Loved Band', 'Small One'], 'but after what the search found');
}
eq(rowArtists(tour, 'big'), ['Big Head', 'Loved Band', 'Small One'], 'a searched artist comes first');
eq(rowArtists(tour, 'small'), ['Small One', 'Loved Band'], 'a searched followed artist is not listed twice');
eq(tourName(tour), 'Europe 2027', 'tour name drops the "Headliner - " prefix');
eq(eventLine(tour, rowArtists(tour)), 'with headliner Big Head · Europe 2027', 'an unfollowed headliner is named');
const own: RowConcert = { eventName: 'Loved Band', dateStart: D, dateEnd: D, artists: [art('Loved Band', true, 5, true)] };
eq(eventLine(own, rowArtists(own)), null, 'no event line when it would repeat the artist');
const ownTour: RowConcert = { ...own, eventName: 'Loved Band - Winter Tour' };
eq(eventLine(ownTour, rowArtists(ownTour)), 'Winter Tour', 'a followed headliner: just the tour');
eq(eventLine({ ...own, eventName: 'Loved Band - Tour 2027' }, ['Loved Band']), null, '"Tour 2027" says nothing');
eq(eventLine({ ...tour, eventName: 'Big Head - Tour 2027' }, ['Loved Band']), 'with headliner Big Head', 'headliner without a generic tour name');
const many: RowConcert = {
  eventName: 'Hellish Gathering 2027',
  dateStart: D,
  dateEnd: D,
  performers: JSON.stringify(Array.from({ length: 12 }, (_, i) => `Band ${i}`)),
  artists: [art('Band 0', false, 0, true), art('Band 5', true, 3)],
};
check(isFestival(many), 'many performers make a festival');
check(isFestival({ ...own, dateEnd: D + 2 * DAY_SECONDS }), 'several days make a festival');
check(!isFestival({ ...tour, eventName: 'Shred Fest 2027' }), '"Fest" in the name alone is not a festival');
eq(eventLine(many, rowArtists(many)), 'Festival · Hellish Gathering 2027', 'festival line');
eq(artistsLabel(['A', 'B', 'C', 'D', 'E']), 'A · B · C +2', 'more than three artists collapse to +N');
eq(artistsLabel(['A', 'B']), 'A · B', 'two artists');
const tickets = JSON.stringify([
  { vendor: 'A', url: 'lkt_1.html', price: '66.4 EUR' },
  { vendor: 'B', url: 'lkt_2.html', price: '0 EUR' },
  { vendor: 'C', url: 'lkt_3.html', price: '45 EUR' },
  { vendor: 'D', url: 'lkt_4.html', price: '20 GBP' },
  { vendor: 'E', url: 'lkt_5.html' },
]);
const EV = 'https://en.concerts-metal.com/concert_1.html';
eq(lowestPrice(tickets, EV), { amount: 45, currency: 'EUR' }, 'lowest price in the main currency; zero means unknown');
eq(
  lowestPrice(JSON.stringify([{ url: 'javascript:alert(1)', price: '5 EUR' }, { url: 'lkt_9.html', price: '30 EUR' }]), EV),
  { amount: 30, currency: 'EUR' },
  'an offer without a usable link has no price'
);
eq(
  lowestPrice(JSON.stringify([
    { url: 'lkt_1.html', price: '9 GBP' }, { url: 'lkt_1.html', price: '9 GBP' }, { url: 'lkt_1.html', price: '9 GBP' },
    { url: 'lkt_2.html', price: '40 EUR' }, { url: 'lkt_3.html', price: '50 EUR' },
  ]), EV),
  { amount: 40, currency: 'EUR' },
  'duplicate offers count once when choosing the currency'
);
eq(lowestPrice('[]', EV), null, 'no prices');
eq(lowestPrice('not json'), null, 'broken JSON');
eq(formatPrice({ amount: 45.4, currency: 'EUR' }), '€45', 'price format');
const months = groupByMonth([
  { dateStart: Date.UTC(2027, 0, 31) / 1000 },
  { dateStart: Date.UTC(2027, 1, 1) / 1000 },
  { dateStart: Date.UTC(2027, 1, 20) / 1000 },
]);
eq(months.map((m) => [m.label, m.items.length]), [['January 2027', 1], ['February 2027', 2]], 'month groups by concert day');

// ── What the concerts page is sent ───────────────────────────────────────────
console.log('\nThe concert the browser gets (#12)');
{
  const HOME = { home: { name: 'Köln, Germany', lat: 50.9, lon: 6.9 }, nearHours: 4 };
  /** As getRelevantConcerts() returns it, and with what the filters are told of the distance. */
  const stored = (over: object) => ({
    id: 1, eventUrl: EV, imageUrl: null, venue: 'Halle', createdAt: 1, updatedAt: 1, delistedAt: null, status: 'INTERESTED', notes: 'a note', isPrivate: true,
    distanceKm: 100, near: true, ticketLinks: tickets, performers: '[]',
    cityMapping: { id: 7, originalCity: 'Düsseldorf', latitude: '51.2', longitude: '6.8', cityNormalized: { normalizedCity: 'dusseldorf' } },
    countryObj: { id: 3, name: 'Germany', code: 'de', createdAt: 1 },
    ...tour,
    ...over,
  });
  const cases = [stored({}), stored({ ...many, id: 2 }), stored({ ...own, id: 3, dateEnd: D + DAY_SECONDS }), stored({ artists: tour.artists!.map((x) => ({ ...x, artist: { ...x.artist, favorite: x.artist.name === 'Small One' } })), id: 4, ticketLinks: '[]' })];
  for (const full of cases) {
    const slim = toPageConcert(full, HOME);
    const shown = (c: RowConcert & ListConcert) => [
      isFestival(c), rowArtists(c), rowArtists(c, 'big'), eventLine(c, rowArtists(c)), leadName(c), tourKey(c), userArtistOn(c)?.name, followedArtistOptions([c]),
      ['big head', 'dusseldorf', 'germany', 'halle', 'europe', 'metallica'].map((q) => matchesSearch(c, q)),
    ];
    eq(shown(slim), shown(full as RowConcert & ListConcert), `"${full.eventName}" reads the same as the whole record`);
    eq(slim.price, lowestPrice(full.ticketLinks, full.eventUrl), 'and has the same price');
  }
  const filters = ['q=big head', 'q=halle', 'q=metallica', 'city=dusseldorf', 'cc=de', 'cc=fr', 'fav=1', 'wknd=1', 'lens=saved', 'lens=near'].map((f) => parseFilters(new URLSearchParams(f)));
  for (const full of cases) {
    const shown = (c: FilterableConcert) => [leadName(c), followedArtistOptions([c]), filters.map((f) => matchesFilters(c, f, D))];
    const slim = toCalendarConcert(full, HOME);
    eq(shown(slim), shown(full as FilterableConcert), `"${full.eventName}" is the same on the calendar (#267)`);
    eq(slim.eventUrl, EV, 'with the link to its page');
  }
  const slim = toPageConcert(cases[0], HOME, null, 'tour');
  check(!/lkt_|a note|normalized/.test(JSON.stringify(slim)), 'no ticket links, notes or city records are sent');
  for (const to of [toCalendarConcert, toCardConcert, toCountryConcert]) {
    const sent = JSON.stringify(to({ ...cases[0], artist: { id: 8, name: 'Big Head', playcount: 0 } }, HOME));
    check(!/lkt_|a note|normalized|latitude|performers/.test(sent), `nor by ${to.name}()`);
  }
  eq(slim.artists[0].artist, { id: 8, name: 'Big Head' }, 'an artist the user does not follow is only a name');
}

console.log('\nA concert without a poster (#352)');
{
  const bare = { cityMapping: { originalCity: 'Köln' }, countryObj: null, ticketLinks: '[]', performers: '[]', dateStart: D, dateEnd: D, venue: 'Halle', eventUrl: EV, status: 'NONE' };
  const act = (name: string, photo: string | null, over: object = {}) => ({ isPrimary: false, artist: { id: name.length, name, imageUrl: photo, ...over } });
  const mine = (playcount: number) => ({ followed: true, playcount });
  const night = (...artists: ReturnType<typeof act>[]) => ({ eventName: 'Night', dateStart: D, imageUrl: null, artists: artists.map((a, i) => ({ ...a, isPrimary: i === 0 })) });
  const [head, small, big] = [act('Head', 'head.jpg'), act('Small', 'small.jpg', mine(5)), act('Big', 'big.jpg', mine(50))];
  eq(standIn({ ...night(head, big), imageUrl: 'poster.jpg' }), null, 'a poster needs nobody');
  eq(standIn(night(head, small, big)), { photo: 'big.jpg', name: 'Big' }, 'the artist the row names first');
  eq(standIn(night(head, small, act('Big', null, mine(50)))), { photo: 'small.jpg', name: 'Small' }, 'without a photo of them: the next one the user follows');
  eq(standIn(night(head, act('Big', null, mine(50)))), { photo: 'head.jpg', name: 'Head' }, 'then the headliner');
  eq(standIn(night(act('Head', null), act('Big', null, mine(50)), act('Guest', 'guest.jpg'))), { photo: null, name: 'Big' }, 'never somebody else on the bill');
  eq([standIn(night()), standIn({ eventName: 'Night', dateStart: D, imageUrl: null })].map((s) => s?.name), ['Night', 'Night'], 'nobody on the bill: the name of the evening');
  eq(['Big', 'élan', '…And Oceans', '3 Doors', 'мгла', '!!!', ''].map(initial), ['B', 'É', 'A', '3', 'М', '!', ''], 'the letter');
  const sent = toPageConcert({ ...bare, ...night(head, big) }, { home: null, nearHours: 0 });
  eq([sent.imageUrl, sent.standIn], [null, { photo: 'big.jpg', name: 'Big' }], 'the browser gets it beside the poster, never as the poster');
  check(!('standIn' in toCardConcert({ ...bare, ...night(head), imageUrl: 'poster.jpg' })) && !/big.jpg/.test(JSON.stringify(sent.artists)), 'and no photo it has no use for');
}

console.log('\nWhere the facts of a concert lead (#191)');
{
  const c = { venue: 'Große Halle & Café', postalCode: '80639', cityMapping: { originalCity: 'München' }, countryObj: { name: 'Germany', code: 'DE' } };
  const asked = (url: string | null) => url && new URL(url).searchParams.get('query');
  eq(asked(venueMapUrl(c)), 'Große Halle & Café, 80639 München, Germany', 'the map gets the whole address');
  eq(asked(venueMapUrl({ ...c, postalCode: null, countryObj: null })), 'Große Halle & Café, München', 'or what is known of it');
  for (const venue of ['', ' ', 'TBD', 'tbc', 'T.B.A.', 'Venue TBA', 'To be announced']) eq(venueMapUrl({ ...c, venue }), null, `"${venue}" is no place`);
  for (const venue of ['TBD Bar', 'LUX', 'P8']) check(venueMapUrl({ ...c, venue }) !== null, `"${venue}" is one`);
  eq(routeUrl(c), `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', destination: 'Große Halle & Café, 80639 München, Germany' })}`, 'the way there (#232)');
  eq(routeUrl({ ...c, venue: 'TBD' }), null, 'no way to a venue nobody knows');
  eq(asked(hotelsUrl(c)), 'hotels near Große Halle & Café, 80639 München, Germany', 'hotels near the venue');
  eq(asked(hotelsUrl({ ...c, venue: 'TBD', postalCode: null })), 'hotels in München, Germany', 'or in the city');
  {
    const day = (key: string) => Date.parse(`${key}T00:00:00Z`) / 1000;
    const [one, fest] = [{ dateStart: day('2027-02-28'), dateEnd: day('2027-02-28') }, { dateStart: day('2027-06-10'), dateEnd: day('2027-06-12') }];
    const flight = (fits: boolean, lands: string | null = null) => ({ flights: { flight: { fits, outDay: day('2027-02-26'), firstNight: lands && day(lands), backDay: day('2027-03-02') }, noneCheckedAt: null } as FlightInfo });
    const params = (url: string) => Object.fromEntries(new URL(url).searchParams);
    const nights = (concert: typeof one, today = '2027-01-01') => { const { checkin, checkout } = params(bookingUrl(c, stayFor(concert, day(today)))); return `${checkin} ${checkout}`; };
    eq(nights(one), '2027-02-28 2027-03-01', 'the night of the concert (#244)');
    eq(nights(fest), '2027-06-10 2027-06-13', 'all nights of a festival');
    eq(nights(fest, '2027-06-12'), '2027-06-12 2027-06-13', 'only those that are left of it');
    eq(nights({ ...one, ...flight(true) }), '2027-02-26 2027-03-02', 'the days of the flight');
    eq(nights({ ...one, ...flight(true, '2027-02-27') }), '2027-02-27 2027-03-02', 'not the night on the way there');
    eq(nights({ ...one, ...flight(false) }), '2027-02-28 2027-03-01', 'not of one for other days');
    const stay = stayFor(one, day('2027-01-01'));
    eq(params(bookingUrl(c, stay)).ss, 'München, Germany', 'Booking.com gets the city');
    eq(params(airbnbUrl(c, stay)), { query: 'Große Halle & Café, 80639 München, Germany', checkin: '2027-02-28', checkout: '2027-03-01' }, 'Airbnb the venue');
    eq(params(airbnbUrl({ ...c, venue: 'TBD' }, stay)).query, '80639 München, Germany', 'or the city');
  }
  eq(listHref(inItsCity(c)), '/?city=M%C3%BCnchen&cc=de', 'the city, in its country');
  eq(listHref(inItsCountry(c)), '/?cc=de', 'the country');
  eq(listHref(inItsCity({ ...c, countryObj: null })), '/?city=M%C3%BCnchen', 'a city without a country');
  eq(calendarHref(Date.UTC(2026, 11, 31) / 1000), '/calendar?month=2026-12', 'the last day of a year is in its own month');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
