/**
 * Integration test for the flights job (#39, lib/flights/job.ts) and what the
 * pages read from it: what is asked, how often, and what a failure costs. The
 * two sources are played by a fake fetch; any other request fails the test.
 * Needs a test database (tools/test-db.sh):
 *   npx tsx tests/flights-job.test.ts
 */
import './require-test-db';
import { PrismaClient } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { flightKeys, kickFlights, runFlights, scheduleFlights } from '@/lib/flights/job';
import { endPause, Guard, PAID_PER_DAY } from '@/lib/flights/limits';
import { flightsFor } from '@/lib/flights/read';
import { dayOf, unixOf } from '@/lib/flights/tripDays';
import { airport } from '@/lib/flights/airports';
import { setDepartures, setHome, toDeparture } from '@/lib/homeCity';
import { serverToday } from '@/lib/concertDates';

const P = '__test_flights_';
const DAY = 86_400;
let passed = 0;
let failed = 0;
const check = (c: boolean, m: string) => {
  c ? passed++ : failed++;
  console.log((c ? '  ✅ ' : '  ❌ ') + m);
};
const eq = <T>(actual: T, expected: T, m: string) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  check(ok, ok ? m : `${m}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
};

// -- the sources -----------------------------------------------------------------
const today = serverToday();
/** The concert: far enough that a live price is refreshed every 30 days. */
const SHOW = today + 100 * DAY;
const [OUT, BACK] = [dayOf(SHOW, -1), dayOf(SHOW, 1)];
const compact = (day: string) => day.slice(8, 10) + day.slice(5, 7);

/** An Aviasales entry for Lisbon–Berlin or the like. */
const seen = (from: string, to: string, price: number, out: string, back: string, transfers = 0) => ({
  origin_airport: from, destination_airport: to, airline: 'U2', price, departure_at: `${out}T06:10:00+00:00`, return_at: `${back}T12:35:00+01:00`,
  transfers, return_transfers: transfers, duration_to: 225, duration_back: 220,
  link: `/search/${from}${compact(out)}${to}${compact(back)}1?t=U217993986001799412100000225${from}${to}17998357001799848900000220${to}${from}_0a_${price}&search_date=21122026`,
});
/** An Ignav itinerary. */
const onSale = (from: string, to: string, price: number, out: string, back: string, minutes = 230, via?: string) => {
  const leg = (a: string, b: string, day: string) => ({ departure_airport: a, arrival_airport: b, departure_time_local: `${day}T08:00:00`, arrival_time_local: `${day}T13:00:00` });
  const way = (a: string, b: string, day: string) => ({ carrier: 'easyJet', duration_minutes: minutes, segments: via ? [leg(a, via, day), leg(via, b, day)] : [leg(a, b, day)] });
  return { price: { amount: price, currency: 'EUR' }, outbound: way(from, to, out), inbound: way(to, from, back) };
};

interface Asked { source: 'aviasales' | 'round-trip' | 'cheapest-dates'; from: string; to: string; days: string }
type Reply = [status: number, body: unknown, headers?: Record<string, string>];
let asked: Asked[] = [];
let reply: (a: Asked) => Reply = () => [200, {}];
/** What else happens while the source thinks. */
let meanwhile: (a: Asked) => Promise<void> = async () => {};
const nothing = (a: Asked): Reply => [200, a.source === 'aviasales' ? { data: [] } : a.source === 'round-trip' ? { itineraries: [] } : { dates: [] }];

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  let a: Asked | null = null;
  if (url.host === 'api.travelpayouts.com') {
    const q = url.searchParams;
    a = { source: 'aviasales', from: q.get('origin')!, to: q.get('destination')!, days: `${q.get('departure_at')} ${q.get('return_at')}` };
  } else if (url.host === 'ignav.com') {
    const b = JSON.parse(String(init?.body));
    const source = url.pathname.split('/').pop() as Asked['source'];
    a = { source, from: b.origin, to: b.destination, days: source === 'round-trip' ? `${b.departure_date} ${b.return_date}` : `${b.departure_date_range.start} ${b.stay_days}` };
  }
  if (!a) throw new Error(`unexpected request to ${url.host}`);
  asked.push(a);
  await meanwhile(a);
  const [status, body, headers] = reply(a);
  return new Response(JSON.stringify(body), { status, headers });
}) as typeof fetch;

/** What the last run says of itself (lib/jobRuns.ts). */
let said: Awaited<ReturnType<typeof runFlights>>;
/** One run of the job with these answers; what it asked. */
async function run(answers: (a: Asked) => Reply): Promise<Asked[]> {
  asked = [];
  reply = answers;
  said = await runFlights(await flightKeys());
  return asked;
}
const of = (list: Asked[], source: Asked['source']) => list.filter((a) => a.source === source);

// -- the data --------------------------------------------------------------------
const KEYS = ['TRAVELPAYOUTS_TOKEN', 'IGNAV_API_KEY'];
const stamp = { createdAt: today, updatedAt: today };
let countryId = 0, normalizedId = 0, mappingId = 0, artistId = 0, userId = 0, concertId = 0;
const setKeys = async (keys: string[]) => {
  await prisma.setting.deleteMany({ where: { key: { in: KEYS } } });
  await prisma.setting.createMany({ data: keys.map((key) => ({ key, value: 'test', valueType: 'string', ...stamp })) });
};
const mark = (status: 'NONE' | 'GOING') => prisma.userConcert.upsert({
  where: { userId_concertId: { userId, concertId } }, update: { status }, create: { userId, concertId, status, ...stamp },
});
const from = (...codes: string[]) => setDepartures(userId, codes.map((c) => toDeparture(airport(c)!)));
const allDue = () => prisma.flightOffer.updateMany({ data: { nextAt: 0 } });
const forget = async () => {
  await prisma.flightOffer.deleteMany({});
  await prisma.providerUsage.deleteMany({});
  await prisma.providerCooldown.deleteMany({ where: { provider: { in: ['aviasales', 'ignav'] } } });
};
const rows = () => prisma.flightOffer.findMany({ where: { concertId }, orderBy: [{ kind: 'asc' }, { origin: 'asc' }] });
const paid = async () => (await prisma.providerUsage.findMany({ where: { provider: 'ignav' } })).reduce((n, r) => n + r.requests, 0);
const show = async (codes: string[], at?: number, distanceKm = 2300) => {
  const c = await prisma.concert.findUniqueOrThrow({ where: { id: concertId }, include: { cityMapping: true } });
  return (await flightsFor(codes.map((x) => toDeparture(airport(x)!)), [{ ...c, distanceKm }], at)).get(concertId);
};

async function cleanup() {
  await forget();
  await prisma.jobRun.deleteMany({});
  await prisma.setting.deleteMany({ where: { key: { in: KEYS } } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.concert.deleteMany({ where: { id: concertId } });
  await prisma.artist.deleteMany({ where: { id: artistId } });
  await prisma.cityMapping.deleteMany({ where: { id: mappingId } });
  await prisma.cityNormalized.deleteMany({ where: { id: normalizedId } });
  await prisma.country.deleteMany({ where: { id: countryId } });
}

async function main() {
  countryId = (await prisma.country.create({ data: { name: `${P}land`, code: 'zy', ...stamp } })).id;
  normalizedId = (await prisma.cityNormalized.create({ data: { normalizedCity: `${P}city`, countryId, ...stamp } })).id;
  mappingId = (await prisma.cityMapping.create({
    data: { originalCity: `${P}city`, cityNormalizedId: normalizedId, countryId, source: 'manual', latitude: 52.52, longitude: 13.405, ...stamp },
  })).id;
  artistId = (await prisma.artist.create({ data: { name: `${P}artist`, ...stamp } })).id;
  userId = (await prisma.user.create({ data: { username: `${P}user`, hashedPassword: 'x', ...stamp } })).id;
  await prisma.userArtist.create({ data: { userId, artistId, ...stamp } });
  concertId = (await prisma.concert.create({
    data: {
      eventName: `${P}show`, eventUrl: `https://example.org/${P}show`, dateStart: SHOW, dateEnd: SHOW, venue: 'Hall', cityMappingId: mappingId, countryId,
      performers: '[]', ticketLinks: '[]', ...stamp, artists: { create: { artistId, isPrimary: true, ...stamp } },
    },
  })).id;
  await setHome(userId, { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 });
  await from('LIS');
  await mark('NONE');

  console.log('Without keys');
  await setKeys([]);
  eq(await run(nothing), [], 'nothing is asked');

  console.log('What others found');
  await setKeys(KEYS);
  const otherDays: [string, string] = [dayOf(SHOW, -8), dayOf(SHOW, -4)];
  let got = await run((a) => (a.source === 'aviasales' && a.to === 'BER' ? [200, { data: [seen('LIS', 'BER', 60, ...otherDays), seen('LIS', 'BER', 141, OUT, BACK)] }] : nothing(a)));
  eq([of(got, 'aviasales')[0].from, of(got, 'aviasales')[0].days], ['LIS', `${OUT.slice(0, 7)} ${BACK.slice(0, 7)}`], 'asked for the months of the trip');
  eq(got.length, of(got, 'aviasales').length, 'nothing paid for a concert that isn\'t saved');
  let flight = (await show(['LIS']))?.flight;
  eq([flight?.price, flight?.to, flight?.live, flight?.fits, flight?.airline], [141, 'BER', false, true, 'easyJet'], 'the offer for the concert\'s days wins over a cheaper one a week off');
  eq([said.outcome, said.summary?.replace(/\d+ request/, 'n request'), said.error], ['DONE', 'aviasales: 1 trip(s) with an offer, 0 without, 0 not answered; n request(s)', null], 'and the run says so');
  eq([flight?.outDay, flight?.firstNight].map((d) => d && dayOf(d)), [OUT, OUT], 'its first night there is on the day it leaves');
  eq(await run(nothing), [], 'not asked again until it is due');
  eq([said.outcome, said.summary, said.error], ['DONE', 'nothing was due', null], 'a run without work is a good one');
  // Both leave at 23:10 and fly for 3 h 45: one lands at 3:55 there, the other, further east, at 5:55.
  for (const [zone, night, what] of [['+01:00', OUT, 'who lands in the small hours needs a bed for that night (#244)'], ['+03:00', dayOf(SHOW), 'who lands in the morning does not']]) {
    await allDue();
    await run((a) => (a.source === 'aviasales' && a.to === 'BER' ? [200, { data: [{ ...seen('LIS', 'BER', 141, OUT, BACK), departure_at: `${OUT}T23:10:00+00:00`, return_at: `${BACK}T12:35:00${zone}` }] }] : nothing(a)));
    flight = (await show(['LIS']))?.flight;
    eq([flight?.outDay, flight?.firstNight].map((d) => d && dayOf(d)), [OUT, night], what);
  }
  await allDue();
  got = await run((a) => (a.source === 'aviasales' && a.to === 'BER' ? [200, { data: [seen('LIS', 'BER', 60, ...otherDays)] }] : nothing(a)));
  flight = (await show(['LIS']))?.flight;
  eq([flight?.price, flight?.fits], [60, false], 'only other days on offer: shown as such');

  // Two on the same days: the cheaper one is too late for the concert, or leaves in the middle of the night after it
  for (const [out, wrong, what] of [[dayOf(SHOW), { departure_at: `${dayOf(SHOW)}T17:10:00+00:00` }, 'lands in the evening'], [OUT, { return_at: `${BACK}T01:30:00+01:00` }, 'leaves right after it']] as const) {
    await allDue();
    await run((a) => (a.source === 'aviasales' && a.to === 'BER' ? [200, { data: [{ ...seen('LIS', 'BER', 60, out, BACK), ...wrong }, seen('LIS', 'BER', 90, out, BACK)] }] : nothing(a)));
    flight = (await show(['LIS']))?.flight;
    eq([flight?.price, flight?.fits], [90, true], `the flight that suits the concert, not the cheaper one of the same days that ${what}`);
  }

  console.log('A failure');
  await allDue();
  const before = JSON.stringify((await rows()).map((r) => r.price));
  got = await run(() => [500, {}]);
  eq(JSON.stringify((await rows()).map((r) => r.price)), before, 'keeps what is known');
  check((await prisma.providerCooldown.findUnique({ where: { provider: 'aviasales' } })) !== null, 'three in a row pause the source');
  check((await rows()).every((r) => r.nextAt > Date.now() / 1000), 'and the trip waits for its next turn');
  check(said.outcome === 'PARTIAL' && !!said.error?.startsWith('aviasales is paused: HTTP 500') && said.pausedUntil !== null, `the run is not a good one (${said.error})`);
  await run(nothing);
  eq([said.outcome, said.error, said.pausedUntil !== null], ['DONE', null, true], 'a pause while nothing is due keeps nobody waiting');
  await allDue();
  eq(await run(nothing), [], 'a paused source is not asked');
  check(said.outcome === 'PARTIAL' && !!said.error?.startsWith('aviasales is paused: HTTP 500'), 'and what was due is still to do');
  await forget();
  got = await run((a) => (a.to === 'BER' ? [429, {}, { 'retry-after': '120' }] : nothing(a)));
  const pause = (await prisma.providerCooldown.findUnique({ where: { provider: 'aviasales' } }))!.nextAttemptAt - Date.now() / 1000;
  check(pause > 60 && pause <= 121, 'Retry-After sets the pause');
  eq((await rows()).map((r) => [r.kind, r.checkedAt]), [['month', null]], 'no answer is not "no flights"');

  console.log('On sale');
  await forget();
  await mark('GOING');
  const direct = (a: Asked): Reply => (a.source === 'aviasales' && a.to === 'BER' ? [200, { data: [seen('LIS', 'BER', 141, OUT, BACK)] }] : nothing(a));
  got = await run((a) => (a.source === 'round-trip' ? [200, { itineraries: [onSale('LIS', 'BER', 155, OUT, BACK), onSale('LIS', 'BER', 120, OUT, BACK, 1500)] }] : direct(a)));
  eq(got.filter((a) => a.source !== 'aviasales'), [{ source: 'round-trip', from: 'LIS', to: 'BER', days: `${OUT} ${BACK}` }], 'a saved concert: one paid search, the day before to the day after');
  flight = (await show(['LIS']))?.flight;
  eq([flight?.price, flight?.live, flight?.fits], [155, true, true], 'the live price replaces what others found');
  eq(await paid(), 1, 'the request is counted');
  eq((await run(direct)).length, 0, 'and not repeated');
  eq((await show(['LIS'], Math.floor(Date.now() / 1000) + 40 * DAY))?.flight ?? null, null, 'not shown once it is long out of date');

  eq((await show(['LIS'], undefined, 100)) ?? null, null, 'nor to a user who lives an hour\'s drive from the concert');
  const far = { dateStart: today + 80 * DAY, dateEnd: today + 80 * DAY };
  await prisma.concert.update({ where: { id: concertId }, data: far });
  await run((a) => (a.source === 'round-trip' ? [200, { itineraries: [onSale('LIS', 'BER', 155, dayOf(far.dateStart, -1), dayOf(far.dateStart, 1))] }] : a.to === 'BER' ? [200, { data: [seen('LIS', 'BER', 141, dayOf(far.dateStart, -1), dayOf(far.dateStart, 1))] }] : nothing(a)));
  const next = (await rows()).find((r) => r.kind === 'live')!.nextAt;
  eq([Math.round((next - Date.now() / 1000) / DAY), (await show(['LIS'], next))?.flight?.price], [20, 155], '80 days ahead: searched again at 60, and shown until then');
  await prisma.concert.update({ where: { id: concertId }, data: { dateStart: SHOW, dateEnd: SHOW } });

  console.log('On sale, but others found a better one');
  await forget();
  /** Others found this for the days given; on sale for the concert's own days is only a dear one. */
  const besides = async (price: number, out: string, back: string, via?: string, around: (a: Asked) => Reply | null = () => null) => {
    await forget();
    await run((a) => (a.days !== `${OUT} ${BACK}` && around(a)) || (a.source === 'round-trip' ? [200, { itineraries: [onSale('LIS', 'BER', 219, OUT, BACK, 380, via)] }] : a.source === 'aviasales' && a.to === 'BER' ? [200, { data: [seen('LIS', 'BER', price, out, back)] }] : nothing(a)));
    eq((await rows()).filter((r) => r.price !== null).map((r) => r.kind).sort(), ['live', 'month'], 'both are known');
    const f = (await show(['LIS']))?.flight;
    return [f?.price, f?.live];
  };
  eq(await besides(113, dayOf(SHOW, -2), dayOf(SHOW, 3)), [113, false], 'a better flight that suits the concert on other days stays');
  eq(await besides(350, dayOf(SHOW, -2), dayOf(SHOW, 3)), [219, true], 'a worse one doesn\'t');
  eq(await besides(113, OUT, BACK), [219, true], 'nor one for the days that were searched: it is sold out or dearer now');
  eq(await besides(60, ...otherDays), [219, true], 'nor one for days that don\'t suit the concert');
  // With a change of planes the search looks at the days around too, and finds nothing there.
  for (const [out, back] of [[-2, 1], [-1, 2], [-3, 1], [-2, 2], [-1, 3]]) {
    eq(await besides(113, dayOf(SHOW, out), dayOf(SHOW, back), 'FRA'), [219, true], `nor one for ${out}/+${back} days when they were searched too`);
  }
  eq(await besides(113, dayOf(SHOW, -2), dayOf(SHOW, 1)), [113, false], 'but it stays when they weren\'t');
  eq(await besides(113, dayOf(SHOW, -2), dayOf(SHOW, 3), 'FRA'), [113, false], 'and when they are outside that search');
  // The search around the concert's days says the lowest price of each, and gets the flights of the cheapest only.
  const [D2, D1] = [[dayOf(SHOW, -2), dayOf(SHOW, 1)], [dayOf(SHOW, -1), dayOf(SHOW, 2)]] as const;
  const prices = (two: number, one: number, flights: (days: string) => Reply) => (a: Asked): Reply | null =>
    a.source === 'round-trip' ? flights(a.days) : a.source !== 'cheapest-dates' ? null
      : [200, { dates: [[D2, two] as const, [D1, one] as const].map(([[out, back], amount]) => ({ departure_date: out, return_date: back, price: { amount, currency: 'EUR' } })) }];
  /** A flight nobody would take: 25 hours each way. */
  const long = (price: number, [out, back]: readonly [string, string]) => (): Reply => [200, { itineraries: [onSale('LIS', 'BER', price, out, back, 1500, 'FRA')] }];
  eq(await besides(113, ...D2, 'FRA', prices(110, 300, () => [500, {}])), [113, false], 'it stays when its day has a price and the search for its flights failed');
  eq(await besides(113, ...D2, 'FRA', prices(110, 95, long(95, D1))), [113, false], 'and when only another, cheaper day was looked at');
  eq(await besides(113, ...D2, 'FRA', prices(113.4, 95, long(95, D1))), [113, false], 'and when its day still costs the same, to the cent');
  eq(await besides(113, ...D2, 'FRA', prices(180, 95, long(95, D1))), [219, true], 'but not when its day is dearer now');
  await prisma.flightOffer.updateMany({ where: { concertId, kind: 'month' }, data: { price: 180 } });
  eq((await show(['LIS']))?.flight?.price, 180, 'what others find later is compared with that day\'s price again');
  await besides(113, ...D2, 'FRA', prices(110, 95, long(95, D1)));
  const others = async (data: { price?: number; pricedAt?: number; destination?: string }) => {
    await prisma.flightOffer.updateMany({ where: { concertId, kind: 'month' }, data });
    return (await show(['LIS']))?.flight?.price;
  };
  eq(await others({ price: 108 }), 219, 'an offer below that day\'s lowest price is gone');
  eq(await others({ pricedAt: Math.floor(Date.now() / 1000) + 3 * DAY }), 108, 'unless somebody found it after our search');
  eq(await others({ pricedAt: today, destination: 'LEJ' }), 108, 'or it goes to another airport');
  eq(await besides(113, ...D2, 'FRA', prices(110, 300, long(110, D2))), [219, true], 'nor when its day was looked at and has only a bad one');
  await besides(113, dayOf(SHOW, -2), dayOf(SHOW, 3), 'FRA');
  // A row from before the column: the concert's own days and the offer's are known.
  await prisma.flightOffer.updateMany({ where: { concertId }, data: { searched: null } });
  eq((await show(['LIS']))?.flight?.price, 113, 'an older row works as well');

  console.log('No direct flight on the day');
  await forget();
  const [altOut, altBack] = [dayOf(SHOW, -2), dayOf(SHOW, 1)];
  got = await run((a) => {
    if (a.source === 'cheapest-dates') return [200, { dates: [{ departure_date: altOut, return_date: altBack, price: { amount: 90, currency: 'EUR' } }, { departure_date: OUT, return_date: dayOf(SHOW, 2), price: null }] }];
    if (a.source === 'round-trip') return [200, { itineraries: a.days === `${altOut} ${altBack}` ? [onSale('LIS', 'BER', 92, altOut, altBack)] : [] }];
    return direct(a);
  });
  eq(got.filter((a) => a.source !== 'aviasales').map((a) => [a.source, a.days]), [['round-trip', `${OUT} ${BACK}`], ['cheapest-dates', `${altOut} 3`], ['round-trip', `${altOut} ${altBack}`]], 'looks at the days around it');
  flight = (await show(['LIS']))?.flight;
  eq([flight?.price, flight?.outDay], [92, unixOf(altOut)], 'and finds the flight a day earlier');
  // What others found for the concert's own days is gone: that search came back empty.
  await prisma.flightOffer.updateMany({ where: { concertId, kind: 'month' }, data: { price: 40 } });
  eq((await show(['LIS']))?.flight?.price, 92, 'also when others had a cheaper one on the day');

  console.log('Nothing on sale');
  await forget();
  const connecting = (a: Asked): Reply => (a.source === 'aviasales' && a.to === 'BER' ? [200, { data: [seen('LIS', 'BER', 141, ...otherDays, 1)] }] : nothing(a));
  got = await run(connecting);
  eq(got.filter((a) => a.source !== 'aviasales').length, 1, 'no direct flights on the route: the days around are not searched');
  const info = await show(['LIS']);
  check(info?.flight?.price === 141 && !info.flight.live && info.noneCheckedAt !== null, 'the month\'s price stays, with a word that the days have none');

  console.log('Two airports');
  await forget();
  await from('LIS', 'OPO');
  got = await run((a) => (a.source === 'aviasales' && a.from === 'OPO' && a.to === 'BER' ? [200, { data: [seen('OPO', 'BER', 99, OUT, BACK)] }] : a.source === 'round-trip' ? [200, { itineraries: [onSale('OPO', 'BER', 105, OUT, BACK)] }] : nothing(a)));
  eq(got.filter((a) => a.source !== 'aviasales').map((a) => a.from), ['OPO'], 'paid searches only where others found a route');
  eq([(await show(['LIS', 'OPO']))?.flight?.from, (await show(['LIS']))?.flight ?? null], ['OPO', null], 'the best of the user\'s airports, and only of theirs');
  await forget();
  await run((a) => (a.source === 'aviasales' && a.to === 'BER' ? [200, { data: [seen(a.from, 'BER', a.from === 'OPO' ? 99 : 141, OUT, BACK)] }] : nothing(a)));
  await prisma.flightOffer.deleteMany({ where: { concertId, origin: 'OPO', kind: 'live' } });
  const [both, lisbon] = [await show(['LIS', 'OPO']), await show(['LIS'])];
  eq([both?.flight?.from, both?.noneCheckedAt, lisbon?.flight?.from, typeof lisbon?.noneCheckedAt], ['OPO', null, 'LIS', 'number'], 'none on sale from one airport is not said of a flight from the other');
  await forget();
  got = await run(nothing);
  eq(got.filter((a) => a.source !== 'aviasales').map((a) => a.from), ['LIS'], 'no route at all: one search, from the first airport');
  eq((await run(nothing)).length, 0, 'and the second airport is not tried in the next run');
  const unpaid = { nextAttemptAt: Math.floor(Date.now() / 1000) + 3600, reason: 'refused: HTTP 402', updatedAt: 0 };
  await prisma.providerCooldown.upsert({ where: { provider: 'ignav' }, create: { provider: 'ignav', ...unpaid }, update: unpaid });
  await run(nothing);
  eq([said.outcome, said.error], ['DONE', null], 'nor does it wait for the paid source while that is paused');
  await from('LIS');

  console.log('Limits of the paid source');
  await forget();
  await prisma.providerUsage.create({ data: { provider: 'ignav', day: today, requests: PAID_PER_DAY - 1 } });
  got = await run(direct);
  eq(got.filter((a) => a.source !== 'aviasales').length, 0, 'the day\'s limit holds');
  check(said.outcome === 'DONE' && !!said.summary?.includes('ignav: enough for now, ') && said.error === null, 'which is no failure');
  await forget();
  got = await run((a) => (a.source === 'aviasales' ? direct(a) : [500, {}]));
  eq([got.filter((a) => a.source !== 'aviasales').length, await paid()], [2, 2], 'a failed search is tried twice, and both count');
  eq((await run(direct)).length, 0, 'then it waits for the next day');
  await forget();
  await run((a) => (a.source === 'aviasales' ? direct(a) : [402, { error: { code: 'billing_required' } }]));
  const refused = await prisma.providerCooldown.findUnique({ where: { provider: 'ignav' } });
  check(refused !== null && refused.nextAttemptAt - Date.now() / 1000 > 23 * 3600 && refused.reason.includes('billing_required'), 'no requests left: a pause of a day');
  check(said.outcome === 'PARTIAL' && /^ignav is paused: refused: .*billing_required/.test(said.error ?? ''), `and a run that says so (${said.error})`);

  await forget();
  await from('LIS', 'OPO');
  got = await run((a) => (a.source === 'aviasales' ? [401, { error: 'Unauthorized' }] : [200, { itineraries: [onSale(a.from, a.to, 155, OUT, BACK)] }]));
  eq([of(got, 'round-trip').map((a) => a.from).sort(), (await show(['LIS']))?.flight?.price], [['LIS', 'OPO'], 155], 'a refused key of the other source: the paid one works as if it had none');
  await prisma.flightOffer.deleteMany({});
  got = await run((a) => [200, { itineraries: [onSale(a.from, a.to, 155, OUT, BACK)] }]);
  eq([of(got, 'aviasales').length, of(got, 'round-trip').length], [0, 2], 'also during the pause that follows');
  await prisma.providerCooldown.updateMany({ where: { provider: 'aviasales' }, data: { nextAttemptAt: 0 } });
  await allDue();
  await run(direct);
  eq(await prisma.providerCooldown.findUnique({ where: { provider: 'aviasales' } }), null, 'until the key works again');
  const guard = await Guard.load('aviasales');
  await guard.record({ kind: 'refused', status: 401, detail: 'HTTP 401' });
  await guard.record({ kind: 'ok', value: [] });
  eq([guard.refused, guard.paused, (await Guard.load('aviasales')).refused], [true, true, true], 'an answer that was on its way doesn\'t undo the refusal');
  await from('LIS');

  console.log('Two processes at once');
  await forget();
  asked = [];
  reply = (a) => (a.source === 'round-trip' ? [200, { itineraries: [onSale('LIS', 'BER', 155, OUT, BACK)] }] : direct(a));
  await Promise.all([runFlights(await flightKeys()), runFlights(await flightKeys())]);
  await runFlights(await flightKeys());
  eq(of(asked, 'round-trip').length, 1, 'one paid search');

  console.log('The database refuses each write of the job once (#185)');
  await forget();
  const writes = new Set<string>();
  const { flightOffer, providerUsage, providerCooldown } = prisma;
  const real = { flightOffer, providerUsage, providerCooldown };
  for (const [model, delegate] of Object.entries(real)) {
    Object.assign(prisma, { [model]: new Proxy<object>(delegate, {
      get: (t, method) => (!/^(create|update|upsert|delete)/.test(String(method)) ? Reflect.get(t, method) : async (args: { where?: object; data?: object }) => {
        const write = `${model}.${String(method)}(${Object.keys(args.where ?? {})}; ${Object.keys(args.data ?? {})})`;
        if (!writes.has(write)) {
          writes.add(write);
          throw Object.assign(new Error('Transaction failed due to a write conflict or a deadlock'), { code: 'P2034' });
        }
        return (Reflect.get(t, method) as (a: object) => Promise<unknown>).call(t, args);
      }),
    }) });
  }
  const bothFound = (a: Asked): Reply => (a.source === 'round-trip' ? [200, { itineraries: [onSale('LIS', 'BER', 155, OUT, BACK)] }] : direct(a));
  try {
    await run(bothFound);
    eq([said.outcome, (await rows()).map((r) => r.price), await paid()], ['DONE', [155, 141], 1], 'the first run stores both prices');
    await flightOffer.updateMany({ data: { nextAt: 0 } });
    await run(bothFound);
    eq([said.outcome, await paid()], ['DONE', 2], 'so does the next one, for rows that are there');
    await flightOffer.updateMany({ data: { nextAt: 0 } });
    await run((a) => (a.source === 'round-trip' ? [401, {}] : direct(a)));
    eq((await Guard.load('ignav')).refused, true, 'a pause is stored');
    await endPause('ignav');
    eq((await Guard.load('ignav')).refused, false, 'and ended');
  } finally {
    Object.assign(prisma, real);
  }
  eq(writes.size, 7, `every write was refused: ${[...writes].join(', ')}`);

  console.log('The row of a run (lib/jobRuns.ts)');
  await forget();
  await prisma.jobRun.deleteMany({});
  const newRow = async () => {
    for (let i = 0; i < 500; i++) {
      const row = await prisma.jobRun.findFirst({ where: { job: 'flights', outcome: { not: 'RUNNING' } } });
      if (row) return row;
      await new Promise((r) => setTimeout(r, 10));
    }
    return null;
  };
  // The job's own timers: at once, the first one after a start and the one after a change
  const setTimer = globalThis.setTimeout;
  const timers: (() => void)[] = [];
  globalThis.setTimeout = ((f: () => void, ms: number) => (ms >= 5_000 ? (timers.push(f), { unref() {} }) : setTimer(f, ms))) as typeof setTimeout;
  try {
    reply = nothing;
    scheduleFlights();
    timers.pop()!();
    const row = await newRow();
    eq([row?.startedBy, row?.outcome, row?.summary?.startsWith('aviasales: 0 trip(s) with an offer, 1 without')], ['schedule', 'DONE', true], 'by the clock');
    await prisma.jobRun.deleteMany({});
    kickFlights();
    timers.pop()!();
    eq((await newRow())?.startedBy, 'user', 'after a change');
    await prisma.jobRun.deleteMany({});
    await setKeys([]);
    const before = timers.length;
    kickFlights();
    timers.pop()!();
    while (timers.length <= before) await new Promise((r) => setTimer(r, 10)); // it has planned the next one: it is over
    eq(await prisma.jobRun.count(), 0, 'without a key there is no run');
  } finally {
    globalThis.setTimeout = setTimer;
    await setKeys(KEYS);
  }

  console.log('A migration while the job waits for an answer (#130)');
  await forget();
  // A connection of its own: a setting of the session, and an ALTER is not to wait for the job's pool.
  const migration = new PrismaClient({ datasourceUrl: `${process.env.DATABASE_URL}?connection_limit=1` });
  await migration.$executeRawUnsafe('SET SESSION lock_wait_timeout = 1');
  const tables = (await migration.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`).map((t) => t.name);
  /** The tables an ALTER can't change now. */
  const held = async () => {
    const names: string[] = [];
    for (const t of tables) await migration.$executeRawUnsafe(`ALTER TABLE \`${t}\` FORCE`).catch(() => names.push(t));
    return names;
  };
  const during: Record<string, string[]> = {};
  meanwhile = async (a) => {
    if (during[a.source]) return;
    during[a.source] = [];
    during[a.source] = await held();
  };
  await run((a) => (a.source === 'aviasales' ? direct(a) : nothing(a)));
  meanwhile = async () => {};
  eq(during, { aviasales: [], 'round-trip': [], 'cheapest-dates': [] }, `every one of ${tables.length} tables can be changed`);
  eq(await prisma.$transaction(async (tx) => { await tx.country.count(); return held(); }, { timeout: 60_000 }), ['Country'], 'only an open transaction would stop it');
  await migration.$disconnect();

  console.log('An airport the source doesn\'t know');
  await forget();
  const other = of(await run(direct), 'aviasales').find((a) => a.to !== 'BER')!.to;
  const unknown = (a: Asked): Reply => (a.to === other ? [400, { error: `bad request: unknown location code \`${other}\``, data: null }] : direct(a));
  await forget();
  eq([(await run(unknown)).some((a) => a.to === other), (await show(['LIS']))?.flight?.price], [true, 141], 'the other airports\' flights are found all the same');
  await allDue();
  got = await run(unknown);
  eq([got.some((a) => a.to === other), got.some((a) => a.to === 'BER')], [false, true], 'and it is not asked about again');

  console.log('A change of the concert');
  await prisma.concert.update({ where: { id: concertId }, data: { dateStart: SHOW + 7 * DAY, dateEnd: SHOW + 7 * DAY } });
  eq((await show(['LIS']))?.flight ?? null, null, 'moved: the old offer is not shown');
  got = await run(nothing);
  check(of(got, 'round-trip')[0]?.days === `${dayOf(SHOW, 6)} ${dayOf(SHOW, 8)}`, 'and it is searched again for the new days');
  await prisma.concert.update({ where: { id: concertId }, data: { delistedAt: today } });
  await allDue();
  eq([(await run(nothing)).length, (await show(['LIS'])) ?? null], [0, null], 'no longer listed: not searched, not shown');
}

main()
  .catch((e) => { failed++; console.error(e); })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
