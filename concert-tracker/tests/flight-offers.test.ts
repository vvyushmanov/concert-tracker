/**
 * Unit tests for flights (#39): what the two sources answer, which offer a concert
 * shows, and which airports it is reached through. No database, no network.
 *
 *   npx tsx tests/flight-offers.test.ts
 */
import { airport, arrivalAirports, searchAirports, suggestDepartures } from '@/lib/flights/airports';
import { dayOf, fitsConcert, otherDays, tripDays, unixOf } from '@/lib/flights/tripDays';
import { liveEvery, maxAge } from '@/lib/flights/rules';
import { isCloser } from '@/lib/closer';
import { distanceFromHome } from '@/lib/distance';
import { bestFlight, briefFlight, flightDays, flightPrice, flightTime, flightWays, offerCost, searchDays, searchUrl, type Flight } from '@/lib/flights/view';
import { bestOffer, bestPerDays, fromAviasales, fromIgnav, OTHER_DAYS_EURO, type Offer } from '@/lib/flights/offers';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console[ok ? 'log' : 'error'](`  ${ok ? '✅' : `❌ expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}:`} ${msg}`);
}

// -- Aviasales ----------------------------------------------------------------
const direct = {
  origin: 'LIS', destination: 'BER', origin_airport: 'LIS', destination_airport: 'BER', airline: 'U2', flight_number: '5108', price: 141,
  departure_at: '2027-01-14T06:10:00+00:00', return_at: '2027-01-19T12:35:00+01:00', transfers: 0, return_transfers: 0,
  duration: 445, duration_to: 225, duration_back: 220,
  link: '/search/LIS1401BER19011?t=U217993986001799412100000225LISBER17998357001799848900000220BERLIS_0a1b_141&search_date=21122026',
};
const viaNight = {
  ...direct, airline: 'PC', price: 122, transfers: 1, return_transfers: 1, duration: 1970, duration_to: 345, duration_back: 340,
  link: '/search/LIS1401BER19011?t=PC17993986001799483500001415LISSAWBER17998357001799869000000555BERSAWLIS_0a1b_122&search_date=21122026',
};
eq(
  fromAviasales(direct),
  { from: 'LIS', to: 'BER', price: 141, outMinutes: 225, backMinutes: 220, outStops: 0, backStops: 0, outDay: '2027-01-14', backDay: '2027-01-19', airline: 'easyJet', landsAt: '2027-01-14T10:55', leavesAt: '2027-01-19T12:35', pricedAt: unixOf('2026-12-21') },
  'Aviasales: a non-stop round trip'
);
const night = fromAviasales(viaNight)!;
eq([night.outMinutes, night.backMinutes], [1415, 555], 'Aviasales: the waits count, not only the time in the air');
eq(fromAviasales({ ...viaNight, link: '/search/LIS1401BER19011' }), null, 'Aviasales: with stops and no ticket in the link the length is unknown');
eq(fromAviasales({ ...direct, link: undefined })?.outMinutes, 225, 'Aviasales: non-stop needs no ticket');
eq(fromAviasales({ ...direct, return_at: undefined }), null, 'Aviasales: one way is not a round trip');
eq([fromAviasales(null), fromAviasales('x'), fromAviasales({}), fromAviasales({ ...direct, price: '141' })], [null, null, null, null], 'Aviasales: nonsense is no offer');

// -- Ignav --------------------------------------------------------------------
const leg = (departure_airport: string, arrival_airport: string, departure_time_local: string, arrival_time_local = departure_time_local) => ({
  departure_airport, arrival_airport, departure_time_local, arrival_time_local,
});
const live = {
  price: { amount: 327.4, currency: 'EUR', status: 'verified' },
  outbound: { carrier: 'TAP', duration_minutes: 1030, segments: [leg('LIS', 'WAW', '2027-03-31T04:10:00'), leg('WAW', 'LUX', '2027-03-31T17:15:00', '2027-03-31T19:20:00')] },
  inbound: { carrier: 'TAP', duration_minutes: 165, segments: [leg('LUX', 'LIS', '2027-04-02T10:25:00')] },
};
eq(
  fromIgnav(live),
  { from: 'LIS', to: 'LUX', price: 327, outMinutes: 1030, backMinutes: 165, outStops: 1, backStops: 0, outDay: '2027-03-31', backDay: '2027-04-02', airline: 'TAP', pricedAt: null, landsAt: '2027-03-31T19:20', leavesAt: '2027-04-02T10:25' },
  'Ignav: a trip with one stop on the way there'
);
eq(fromIgnav({ ...live, inbound: { ...live.inbound, carrier: 'LOT' } })?.airline, null, 'Ignav: two airlines, none is named');
eq(
  [fromIgnav({ ...live, price: { ...live.price, currency: 'USD' } }), fromIgnav({ ...live, price: null }), fromIgnav({ ...live, inbound: undefined }), fromIgnav(null)],
  [null, null, null, null],
  'Ignav: another currency, no price, no way back or nonsense is no offer'
);

// -- the choice ---------------------------------------------------------------
const offer = (o: Partial<Offer>): Offer => ({ ...fromAviasales(direct)!, ...o });
const at = (km: Record<string, number>) => (code: string) => km[code] ?? 0;
const quick = offer({ price: 141, outMinutes: 250, backMinutes: 230 });
const long = offer({ price: 120, outMinutes: 1500, backMinutes: 700 });
eq(bestOffer([long, quick], at({}))?.price, 141, 'a direct flight beats a 25-hour trip that is €21 cheaper');
eq(bestOffer([offer({ price: 900, outMinutes: 300, backMinutes: 300 }), offer({ price: 250, outMinutes: 600, backMinutes: 600 })], at({}))?.price, 250, 'but not at any price');
eq(bestOffer([offer({ to: 'HHN', price: 100 }), offer({ to: 'LUX', price: 130 })], at({ HHN: 180, LUX: 50 }))?.to, 'LUX', 'an airport next door is worth €30 more than one three hours away');
eq(bestOffer([long], at({}))?.price, 120, 'the only trip there is counts, however long');
eq(bestOffer([], at({})), null, 'no offers, no choice');
eq(bestOffer([offer({ price: 100, outDay: '2027-01-02' }), offer({ price: 180 })], at({}), (o) => (o.outDay === '2027-01-14' ? 0 : 100))?.price, 180, 'other days have to be much cheaper');
eq(bestPerDays([long, quick, offer({ price: 90, outDay: '2027-01-15' })]).map((o) => o.price), [141, 90], 'one offer for each pair of days');
{
  // Whatever the concert is, the best offer for it is among those that are kept
  let seed = 1; // the same ones each time
  const upTo = (n: number) => Math.floor(((seed = (seed * 48_271) % 0x7fffffff) / 0x7fffffff) * n);
  const pick = <T>(list: T[]): T => list[upTo(list.length)];
  const days = Array.from({ length: 9 }, (_, i) => dayOf(unixOf('2027-02-24') + i * 86_400));
  const lost = Array.from({ length: 1000 }, () => {
    const offers = Array.from({ length: 40 }, () => {
      const [out, back] = [upTo(5), 5 + upTo(3)];
      return offer({
        price: 40 + upTo(200), outMinutes: pick([150, 250, 900]), backMinutes: pick([150, 250, 900]), outDay: days[out], backDay: days[back],
        landsAt: pick([undefined, `${days[out]}T14:55`, `${days[out]}T22:10`, `${days[out + 1]}T03:20`, `${days[out + 1]}T16:00`]), leavesAt: pick([undefined, `${days[back]}T01:15`, `${days[back]}T05:00`]),
      });
    });
    const first = unixOf(pick(days)), show = { dateStart: first, dateEnd: first + pick([0, 0, 86_400]) };
    const cost = (list: Offer[]) => {
      const best = bestOffer(list, () => 0, (o) => (fitsConcert(o, show) ? 0 : OTHER_DAYS_EURO))!;
      return offerCost(best, 0) + (fitsConcert(best, show) ? 0 : OTHER_DAYS_EURO);
    };
    return cost(bestPerDays(offers)) - cost(offers);
  }).filter((more) => more > 1e-6);
  eq(lost.length, 0, 'the best offer for a concert is kept, whichever concert it is');
}
eq(Math.round(offerCost({ price: 100, outMinutes: 120, backMinutes: 120 }, 80)), 190, 'the cost: €15 for each of 4 h in the air and 2 h on the ground');

// -- the days -----------------------------------------------------------------
const show = { dateStart: unixOf('2027-03-01'), dateEnd: unixOf('2027-03-01') };
const festival = { dateStart: unixOf('2027-07-02'), dateEnd: unixOf('2027-07-04') };
eq(tripDays(show), { out: '2027-02-28', back: '2027-03-02' }, 'in the day before, out the day after, across a month');
eq(tripDays(festival), { out: '2027-07-01', back: '2027-07-05' }, 'a festival: after its last day');
eq(tripDays({ ...show, dateEnd: 0 }).back, '2027-03-02', 'no last day: the first one');
eq(otherDays(show, 0), [{ nights: 3, firstOut: '2027-02-27', lastOut: '2027-02-28' }, { nights: 4, firstOut: '2027-02-26', lastOut: '2027-02-28' }], 'the days around: three each way');
eq(otherDays(festival, 0).map((d) => d.nights), [5, 6], 'the days around a festival');
eq(otherDays(show, unixOf('2027-02-28')).map((d) => d.firstOut), ['2027-02-28', '2027-02-28'], 'not before the first day one can still leave');
const trip = (landsAt: string, leavesAt: string, outDay = '2027-02-28') => fitsConcert(offer({ outDay, backDay: leavesAt.slice(0, 10), landsAt, leavesAt }), show);
eq(
  [trip('2027-02-28T23:50', '2027-03-02T10:00'), trip('2027-03-01T11:00', '2027-03-02T05:00'), trip('2027-03-01T19:00', '2027-03-02T10:00'), trip('2027-02-28T12:00', '2027-03-02T00:45')],
  [true, true, false, false],
  'landing in the morning is fine; after the doors, or leaving an hour after the show, is not'
);
eq(
  [trip('2027-02-26T10:00', '2027-03-04T10:00', '2027-02-26'), trip('2027-02-25T10:00', '2027-03-02T10:00', '2027-02-25'), trip('2027-02-28T10:00', '2027-03-05T10:00')],
  [true, false, false],
  'three days more on either side, not four'
);

// -- as shown -----------------------------------------------------------------
const flight = (f: Partial<Flight> = {}): Flight => ({
  from: 'LIS', fromCity: 'Lisbon', to: 'BER', toCity: 'Berlin', toKm: 18, price: 141, outMinutes: 225, backMinutes: 252, outStops: 0, backStops: 0,
  outDay: unixOf('2027-01-14'), backDay: unixOf('2027-01-19'), firstNight: unixOf('2027-01-14'), live: true, fits: true, airline: 'easyJet', pricedAt: unixOf('2026-12-21'), ...f,
});
eq([flightTime(flight()), flightTime(flight({ outMinutes: 1030 })), flightTime(flight({ outMinutes: 594 })), flightTime(flight({ outMinutes: 595 }))], ['4.2 h', '17 h', '9.9 h', '10 h'], 'the longer way, whole hours from ten on');
eq(
  [flightPrice(flight()), flightPrice(flight({ live: false })), flightPrice(flight({ live: false, fits: false })), flightPrice(flight({ price: 1240 }))],
  ['€141', '~€141', 'from €141', '€1,240'],
  '"~" for a price seen lately, "from" for one of other days'
);
const LISBON = { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 };
const near = (nearHours: number, [code, latitude, longitude]: [string, number, number], minutes: number | null, home: typeof LISBON | null = LISBON) =>
  isCloser({ home, nearHours }, { distanceKm: distanceFromHome(home, { latitude, longitude }), cityMapping: { latitude, longitude }, countryObj: { code } }, minutes === null ? null : { outMinutes: 100, backMinutes: minutes });
const WIEN: [string, number, number] = ['at', 48.2082, 16.3738];
const PORTO: [string, number, number] = ['PT', 41.1579, -8.6291];
const FUNCHAL: [string, number, number] = ['pt', 32.6669, -16.9241];
eq([near(4, WIEN, null), near(4, WIEN, 252), near(5, WIEN, 252)], [true, false, true], '"Closer to home" is by the longer way of the flight, by the distance where none is known');
eq([near(10, WIEN, 629), near(10, WIEN, 630)], [true, false], 'by the hours as shown: "10 h" is up to 10 h');
eq([near(5, PORTO, 400), near(4, PORTO, 400), near(2, PORTO, 60)], [true, false, true], 'or by the ride, where that is quicker than a flight with a change');
eq(near(8, FUNCHAL, 600), false, 'but not across the sea');
eq(near(8, WIEN, 60, null), false, 'and nothing without a home');
const listed = (id: number, f: Partial<Flight> | null) => ({ id, flight: f && briefFlight(flight(f)) });
eq(
  bestFlight([listed(1, null), listed(2, { price: 60, fits: false }), listed(3, { price: 100, outMinutes: 1000, backMinutes: 1000 }), listed(4, { price: 150 })])?.id,
  4,
  'the best flight of a tour: not one for other days, nor a 17-hour trip that is €50 cheaper'
);
eq(bestFlight([listed(1, null), listed(2, { fits: false })]), null, 'no flight for any date');
eq(bestFlight([listed(1, { price: 60, toKm: 200 }), listed(2, { price: 100, toKm: 5 })])?.id, 2, 'an airport 200 km from the city costs more than €40');
eq(briefFlight(flight()).search, 'https://www.aviasales.com/search/LIS1401BER19011', 'a price opens the trip it is for');
eq([searchDays(unixOf('2027-04-22'), unixOf('2027-04-24')), searchDays(unixOf('2026-12-29'), unixOf('2027-01-01'))], ['22 – 24 Apr', '29 Dec – 1 Jan'], 'the days of a search');
eq(
  [flightWays(flight()), flightWays(flight({ outStops: 1, backStops: 1 })), flightWays(flight({ outStops: 2, outMinutes: 1030 }))],
  ['3.8 h there, 4.2 h back, non-stop', '3.8 h there, 4.2 h back, 1 stop each way', '17 h there (2 stops), 4.2 h back (non-stop)'],
  'each way'
);
eq([flightDays(flight()), flightDays(flight({ outDay: unixOf('2027-01-30'), backDay: unixOf('2027-02-02') }))], ['Thu 14 – Tue 19 Jan', 'Sat 30 Jan – Tue 2 Feb'], 'the days, across a month');
eq(searchUrl('LIS', 'BER', unixOf('2027-01-14'), unixOf('2027-02-02')), 'https://www.aviasales.com/search/LIS1401BER02021', 'the search for the same trip');
eq([maxAge('month', 5), maxAge('live', 10), maxAge('live', 60), maxAge('live', 200)].map((s) => s / 86400), [10, 10, 14, 37], 'how long an offer is shown');
eq([10, 22, 25, 60, 62, 80, 200].map((d) => liveEvery(d) / 86400), [3, 3, 4, 7, 7, 20, 30], 'a live search comes no later than the next, shorter interval begins');

// -- airports -----------------------------------------------------------------
const codes = (l: { code: string }[]) => l.map((a) => a.code);
eq(airport('LIS')?.city, 'Lisbon', 'an airport by code');
eq(airport('XXX'), undefined, 'an unknown code');
eq(codes(suggestDepartures({ name: 'Lisbon, Portugal', lat: 38.72, lon: -9.14 })), ['LIS', 'FAO'], 'from Lisbon: its airport and the next one of the country');
eq(codes(suggestDepartures({ name: 'Luxembourg', lat: 49.61, lon: 6.13 })), ['LUX', 'HHN'], 'from Luxembourg: also the one behind the border');
eq(codes(suggestDepartures({ name: 'Nowhere', lat: -50, lon: -140 })), [], 'from the middle of an ocean: none');
eq(arrivalAirports({ lat: 48.85, lon: 2.35 }).map((a) => a.code).includes('BVA'), true, 'to Paris: Beauvais too, 70 km away');
eq(codes(searchAirports('zürich'))[0], 'ZRH', 'a search ignores accents');
eq(['wroclaw', 'lodz', 'Tromso', 'sanliurfa', 'Wrocław'].map((q) => codes(searchAirports(q))[0]), ['WRO', 'LCJ', 'TOS', 'GNY', 'WRO'], 'and letters no keyboard abroad has');
eq(codes(searchAirports('Lis'))[0], 'LIS', 'a code comes first');
eq(searchAirports('a'), [], 'one letter is no search');

if (failed) process.exit(1);
