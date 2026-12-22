/**
 * Unit tests for the Tours view (#44): grouping, the closest date, the orders.
 * What makes one tour (tourKey) is in news.test.ts. No database.
 *
 *   npx tsx tests/tours.test.ts
 */
import type { FlightBrief } from '@/lib/flights/view';
import { closestDate, groupTours, leadDate, listedDates, sortTours, tourArtists, TOUR_SORTS, type Tour, type TourDateConcert } from '@/lib/tours';

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed++;
    console.log(`  ✅ ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

const DAY = 86_400;
const T = 1_800_057_600; // midnight UTC
type Act = [id: number, name: string, playcount?: number];
let id = 0;
/** `acts`: the first is the headliner; the ones with a playcount are followed. */
function date(day: number, acts: Act[], over: Partial<TourDateConcert> = {}): TourDateConcert {
  return {
    id: ++id, eventName: `${acts[0][1]} - Tour`, dateStart: T + day * DAY, dateEnd: T + day * DAY, performers: '[]', distanceKm: null,
    artists: acts.map(([aid, name, playcount], i) => ({
      isPrimary: i === 0, artist: { id: aid, name, playcount: playcount ?? null, followed: playcount !== undefined } as never,
    })),
    ...over,
  };
}
const A: Act = [1, 'Ashen Meridian', 500];
const B: Act = [2, 'Saint Voltage', 900];
const C: Act = [3, 'Vow of Salt', 50];
const D: Act = [4, 'Copper Teeth'];

console.log('groupTours');
const a2 = date(20, [A, C], { distanceKm: 900 });
const b1 = date(5, [B], { distanceKm: 3000 });
const a1 = date(10, [A], { distanceKm: 2000 });
const a3 = date(30, [A], { distanceKm: 100, delistedAt: T });
const fest1 = date(60, [B], { eventName: 'Open Air', dateEnd: T + 62 * DAY });
const fest2 = date(425, [B], { eventName: 'Open Air', dateEnd: T + 427 * DAY });
const all = [a2, b1, a1, a3, fest1, fest2];
const ids = (list: { id: number }[]) => list.map((c) => c.id);
{
  const tours = groupTours(all);
  eq(tours.map((t) => ids(t.dates)), [ids([a1, a2, a3]), [b1.id], [fest1.id], [fest2.id]], 'each tour once, its dates in order; the editions of a festival apart');
  eq(tours.flatMap((t) => t.dates).length, all.length, 'no concert is lost');
  const near = groupTours(all, (c) => c.id === a2.id);
  eq(near.map((t) => [ids(t.dates), ids(t.matching)]), [[ids([a1, a2, a3]), [a2.id]]], 'a tour with one date that passes keeps all its dates');
  eq(groupTours(all, () => false), [], 'no date passes: no tour');
  eq(ids(all), ids([a2, b1, a1, a3, fest1, fest2]), 'the list it was given keeps its order');
}

console.log('\nThe dates to plan with');
eq(closestDate([a1, a2, a3])?.id, a3.id, 'the closest');
eq(ids(listedDates([a1, a2, a3])), ids([a1, a2]), 'one the source dropped does not count');
eq(ids(listedDates([a3])), [a3.id], 'unless it is the only one');
eq(closestDate([fest1]), null, 'no distance known');
eq(closestDate([]), null, 'no dates');

console.log('leadDate');
{
  const flight = (price: number, fits = true) => ({ price, fits, toKm: 10, outMinutes: 200, backMinutes: 200 }) as FlightBrief;
  const at = (distanceKm: number | null, f?: FlightBrief) => ({ ...date(1, [A], { distanceKm }), flight: f ?? null });
  const near = at(900, flight(300));
  const far = at(2300, flight(95));
  const home = at(5);
  const lead = (dates: (typeof near)[], byDistance = false) => {
    const { date: d, is } = leadDate(dates, byDistance);
    return [d.id, is];
  };
  eq(lead([near, far]), [far.id, 'flight'], 'the best flight, not the closest date');
  eq(lead([near, far], true), [near.id, 'closest'], 'sorted by distance: the closest');
  eq(lead([far, home]), [home.id, 'closest'], 'a date at home beats any flight');
  eq(lead([at(900), at(2300, flight(95, false))])[1], 'closest', 'a flight for other days only is not one');
  eq(lead([at(null)])[1], 'next', 'nothing known: the next date');
}

console.log('\ntourArtists');
eq(tourArtists([a1, a2]), ['Ashen Meridian', 'Vow of Salt'], 'a support of one date is on the card, the most played first');
eq(tourArtists([date(1, [D, C]), date(2, [D, A])]), ['Ashen Meridian', 'Vow of Salt'], 'only followed artists, whoever headlines');
eq(tourArtists([date(1, [A, D])], 'copper'), ['Copper Teeth', 'Ashen Meridian'], 'the one searched for comes first');

console.log('\nsortTours');
{
  const order = (sort: (typeof TOUR_SORTS)[number], list: TourDateConcert[] = all, passes?: (c: TourDateConcert) => boolean) =>
    sortTours(groupTours(list, passes), sort).map((t: Tour) => t.matching[0].id);
  eq(order('date'), [b1.id, a1.id, fest1.id, fest2.id], 'soonest');
  eq(order('playcount'), [b1.id, fest1.id, fest2.id, a1.id], 'most listened, then soonest');
  const elsewhere = [date(1, [C]), date(2, [C, B]), date(1, [A])];
  const alone = (c: TourDateConcert) => c.artists?.length === 1;
  eq(
    sortTours(groupTours(elsewhere, alone), 'playcount').map((t) => tourArtists(t.matching)[0]),
    ['Ashen Meridian', 'Vow of Salt'],
    'most listened among those who play the dates that pass, not a support elsewhere on the tour'
  );
  eq(order('distance'), [a1.id, b1.id, fest1.id, fest2.id], 'closest by a listed date (900 km, not the dropped 100); unknown distances last, soonest first');
  eq(order('dates'), [a1.id, b1.id, fest1.id, fest2.id], 'most dates');
  eq(order('date', all, (c) => c.id !== a1.id && c.id !== b1.id), [a2.id, fest1.id, fest2.id], 'by the dates that pass the filters');
  eq(order('dates', [...all, date(6, [B]), date(7, [B])], (c) => c.id !== a1.id), [b1.id, a2.id, fest1.id, fest2.id], 'also when counting them');
  const tours = groupTours(all);
  const before = tours.map((t) => t.key);
  sortTours(tours, 'date');
  eq(tours.map((t) => t.key), before, 'returns a copy');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
