/**
 * The price of the flights of a saved trip (#220): which prices are compared and when a drop is told
 * (lib/trips/fares.ts), and the looks for them (lib/flights/savedTrips.ts): what is asked, how often, and
 * within which limits. The two sources are played by a fake fetch; any other request fails the test.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/trip-fares.test.ts
 */
import './require-test-db';
import { DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { airport } from '@/lib/flights/airports';
import { MonthRoutes, Paid } from '@/lib/flights/ask';
import { flightKeys, runFlights } from '@/lib/flights/job';
import { Guard, PAID_FOR_TRIPS } from '@/lib/flights/limits';
import { watchTrips } from '@/lib/flights/savedTrips';
import { dayOf } from '@/lib/flights/tripDays';
import { setDepartures, setHome, toDeparture } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { openPlan } from '@/lib/trips/address';
import { dropOf, fareOf, isWatched, type Look } from '@/lib/trips/fares';
import { loadTrip } from '@/lib/trips/load';
import { changePlan, changeTells, deleteTrip, listTrips, saveTrip, type SavedPlan } from '@/lib/trips/saved';

const P = '__test_fares_';
const today = serverToday();
const now = today + DAY / 2; // not the real hour: some looks are two hours later on the same day
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

/** A look on each day, `null`: nothing was found. The last one is today's. */
const looks = (prices: (number | null)[], more: Partial<Look> = {}, told: number[] = []): Look[] =>
  prices.map((euros, i) => ({ day: today - (prices.length - 1 - i) * DAY, live: true, euros, minutes: euros && 400, route: 'LIS-VIE VIE-LIS', told: told.includes(i), ...more }));
const drop = (list: Look[]) => {
  const d = dropOf(list, today);
  return d && [d.from, d.to];
};

function rules() {
  console.log('Is it a drop?');
  eq([drop(looks([200])), drop(looks([200, 171])), drop(looks([200, 170])), drop(looks([200, 260, 180]))], [null, null, [200, 170], null], '15% below the first price, not below a dearer one in between');
  eq(drop(looks([200, 150, 140], {}, [1])), null, 'told once');
  eq([drop(looks([200, 150, 180, 150], {}, [1])), drop(looks([200, 150, 190, 150], {}, [1]))], [null, [200, 150]], 'again only after it was up in between');
  eq([drop(looks([200, 160, 137], {}, [1])), drop(looks([200, 160, 136], {}, [1]))], [null, [200, 136]], 'or when it falls as much once more');
  eq([drop(looks([200, 150, null])), drop([...looks([200]).map((l) => ({ ...l, day: today - 3 * DAY })), { ...looks([150])[0], day: today - DAY }])], [null, null], 'today’s price only');
  const [first, last] = looks([200, 150]);
  eq([drop([first, { ...last, route: 'OPO-VIE VIE-OPO' }]), drop([first, { ...last, minutes: 581 }]), drop([first, { ...last, minutes: 580 }])], [null, null, [200, 150]], 'by the same airports, and not three hours longer');
  // What others found was €100; what is on sale costs €160
  const mixed = [{ ...first, euros: 100, live: false }, { ...last, euros: 160 }];
  eq([drop(mixed), fareOf('k', mixed, today).prices.map((p) => p.euros)], [null, [160]], 'the two sources are never compared');
  eq(drop([...looks([200, 150], { live: false }, [1]), ...looks([200, 150])].sort((a, b) => a.day - b.day)), null, 'and tell the same drop once');
  const old = looks([200, 180]).map((l) => ({ ...l, day: l.day - 30 * DAY }));
  eq(fareOf('k', [...old, { ...first, live: false, euros: 90 }], today).live, false, 'prices on sale from a month ago give way to newer ones of the other kind');
}

// -- the sources -----------------------------------------------------------------
interface Asked { source: string; legs: string }
let asked: Asked[] = [];
/** A price for a route, "LIS-VIE VIE-LIS"; null: nothing. */
let price: (source: string, route: string) => number | null = () => null;
let status = 200;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const segment = (from: string, to: string, day: string) => ({ departure_airport: from, arrival_airport: to, departure_time_local: `${day}T14:00:00`, arrival_time_local: `${day}T18:00:00` });
  const way = (from: string, to: string, day: string) => ({ carrier: 'easyJet', duration_minutes: 200, segments: [segment(from, to, day)] });
  let body: unknown;
  if (url.host === 'api.travelpayouts.com') {
    const [from, to] = [url.searchParams.get('origin')!, url.searchParams.get('destination')!];
    const route = `${from}-${to} ${to}-${from}`;
    asked.push({ source: 'free', legs: route });
    const euros = price('free', route);
    body = { data: euros === null ? [] : [{ origin_airport: from, destination_airport: to, airline: 'U2', price: euros, departure_at: `${dayOf(OUT)}T14:00:00+00:00`, return_at: `${dayOf(BACK)}T14:00:00+01:00`, transfers: 0, return_transfers: 0, duration_to: 200, duration_back: 200, link: '/x' }] };
  } else if (url.host === 'ignav.com') {
    const b = JSON.parse(String(init?.body));
    const trip = url.pathname.endsWith('round-trip');
    const legs: { origin: string; destination: string; departure_date: string }[] = trip
      ? [{ origin: b.origin, destination: b.destination, departure_date: b.departure_date }, { origin: b.destination, destination: b.origin, departure_date: b.return_date }] : b.legs;
    const route = legs.map((l) => `${l.origin}-${l.destination}`).join(' ');
    asked.push({ source: trip ? 'live' : 'legs', legs: route });
    const euros = price('live', route);
    const ways = legs.map((l) => way(l.origin, l.destination, l.departure_date));
    body = { itineraries: euros === null ? [] : [{ price: { amount: euros, currency: 'EUR', status: 'confirmed' }, ...(trip ? { outbound: ways[0], inbound: ways[1] } : { legs: ways }) }] };
  } else throw new Error(`unexpected request to ${url.host}`);
  return new Response(JSON.stringify(status === 200 ? body : {}), { status });
}) as typeof fetch;

const [OUT, BACK] = [today + 59 * DAY, today + 66 * DAY];

async function cleanup() {
  await prisma.userConcert.deleteMany({ where: { concert: { eventName: { startsWith: P } } } });
  await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
  await prisma.artist.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.cityMapping.deleteMany({ where: { originalCity: { startsWith: P } } });
  await prisma.cityNormalized.deleteMany({ where: { normalizedCity: { startsWith: P } } });
  await prisma.country.deleteMany({ where: { name: { startsWith: P } } });
  await prisma.setting.deleteMany({ where: { key: { in: ['TRAVELPAYOUTS_TOKEN', 'IGNAV_API_KEY'] } } });
  await forget();
}
const forget = async () => {
  await prisma.providerUsage.deleteMany();
  await prisma.providerCooldown.deleteMany({ where: { provider: { in: ['aviasales', 'ignav'] } } });
  await prisma.flightOffer.deleteMany();
};

async function watch() {
  await cleanup();
  const stamps = { createdAt: now, updatedAt: now };
  const country = await prisma.country.create({ data: { name: `${P}Here`, code: 'ad', ...stamps } });
  const city = async (name: string, latitude: number, longitude: number) => {
    const { id } = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId: country.id, ...stamps } });
    return (await prisma.cityMapping.create({ data: { originalCity: P + name, countryId: country.id, cityNormalizedId: id, latitude, longitude, source: 'manual', ...stamps } })).id;
  };
  const [wien, praha, evora] = [await city('Wien', 48.2082, 16.3738), await city('Praha', 50.0755, 14.4378), await city('Évora', 38.5714, -7.9135)];
  const { id: me } = await prisma.user.create({ data: { username: `${P}me`, hashedPassword: '', ...stamps } });
  await prisma.userActiveCountry.create({ data: { userId: me, countryId: country.id, createdAt: now } });
  await setHome(me, { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 });
  const from = (...codes: string[]) => setDepartures(me, codes.map((c) => toDeparture(airport(c)!)));
  await from('LIS');
  const show = async (name: string, cityMappingId: number, day: number) => {
    const a = await prisma.artist.create({ data: { name: P + name, ...stamps } });
    await prisma.userArtist.create({ data: { userId: me, artistId: a.id, playcount: 50, ...stamps } });
    const dateStart = today + day * DAY;
    return (await prisma.concert.create({ data: {
      eventName: P + name, eventUrl: `https://test.local/${P}${name}`, dateStart, dateEnd: dateStart, venue: 'Hall', cityMappingId, countryId: country.id,
      performers: '[]', ticketLinks: '[]', ...stamps, artists: { create: { artistId: a.id, isPrimary: true, createdAt: now } },
    } })).id;
  };
  const [alder, birch, cedar, near] = [await show('Alder', wien, 60), await show('Birch', wien, 64), await show('Cedar', praha, 64), await show('Near', evora, 61)];
  const plan = (picks: number[], back = 66): SavedPlan => ({ must: [], length: null, days: { out: OUT, back: today + back * DAY }, picks });
  /** One pass so many days from now, by a process of its own → what it asked. */
  const look = async (days: number, { free = true, live = true, hours = 0 } = {}) => {
    asked = [];
    await watchTrips(free ? new MonthRoutes('t', await Guard.load('aviasales')) : null, live ? new Paid('k', await Guard.load('ignav')) : null, now + days * DAY + hours * 3600);
    return asked.map((a) => `${a.source} ${a.legs}`).sort();
  };
  const told = async () => (await prisma.notification.findMany({ where: { userId: me, type: 'TRIP' }, orderBy: { id: 'asc' } })).map((n) => n.message);
  const fares = async (tripId: number) => (await prisma.tripFare.findMany({ where: { tripId }, orderBy: [{ day: 'asc' }, { live: 'asc' }] })).map((f) => [(f.day - today) / DAY, f.live ? 'live' : 'free', f.euros]);
  const same = 'LIS-VIE VIE-LIS';

  console.log('Who looks for them:');
  const known = async (picks: number[], back = 66, today_ = today) => {
    const p = plan(picks, back);
    const data = await loadTrip(me, p, now);
    if ('problem' in data) throw new Error(data.problem);
    const opened = openPlan(p, data.concerts, data.rules, () => [], true).plan!;
    return [{ free: true, live: false }, { free: false, live: true }, { free: false, live: false }].map((s) => isWatched(opened, s, today_));
  };
  eq([await known([alder, birch]), await known([alder, cedar]), await known([near])], [[true, true, false], [false, true, false], [false, false, false]], 'there and back: both sources; home from another city: the paid one only; by train: nobody');
  eq([await known([alder, birch], 64), await known([alder, birch], 66, OUT - DAY)], [[false, false, false], [false, false, false]], 'nobody either when the last concert is on the day of return, or from the day before the trip on');

  console.log('The looks:');
  const id = (await saveTrip(me, 'Wien', plan([alder, birch])))!.id;
  await saveTrip(me, 'By train', plan([near]));
  await saveTrip(me, 'Long over', { ...plan([alder]), days: { out: today - 9 * DAY, back: today - 5 * DAY } });
  const empty = (await saveTrip(me, 'Empty', plan([alder])))!.id;
  await changePlan(me, empty, 1, plan([]));
  price = (source, route) => (route === same ? (source === 'free' ? 120 : 200) : null);
  const first = await look(0);
  eq([first.filter((a) => a.startsWith('live')), first.some((a) => a === `free ${same}`), first.some((a) => a.startsWith('legs'))], [[`live ${same}`], true, false], 'one trip takes a flight, and has one paid search');
  eq(await fares(id), [[0, 'free', 120], [0, 'live', 200]], 'both prices are kept');
  eq([await look(0, { hours: 1 }), await look(2)], [[], []], 'not asked again until it is due');
  eq((await look(3)).every((a) => a.startsWith('free')), true, 'the free source after three days');
  eq((await look(7)).filter((a) => a.startsWith('live')).length, 1, 'the paid one after a week');
  eq([await told(), (await listTrips(me)).coming.find((t) => t.id === id)!.now!.euros > 200], [[], true], 'the same price: no message');
  const costs = async () => (await listTrips(me)).coming.find((t) => t.id === id)!.now!.euros;
  const before = await costs();

  console.log('Cheaper:');
  price = (source, route) => (route === same ? (source === 'free' ? 120 : 164) : null);
  const pass = async (days: number) => {
    asked = [];
    const at = now + days * DAY;
    await Promise.all([1, 2].map(async () => watchTrips(null, new Paid('k', await Guard.load('ignav')), at)));
    return asked.length;
  };
  eq(await pass(14), 1, 'two processes at the same moment ask once');
  eq(await told(), ['The flights for your trip “Wien” are 18% cheaper now: €164 instead of €200.'], 'and tell it once');
  await look(21, { free: false });
  eq((await told()).length, 1, 'the next look at the same price tells nothing');
  await prisma.trip.updateMany({ where: { id }, data: { paidNextAt: 0 } });
  await changeTells(me, id, { price: false });
  price = () => 100;
  await look(28, { free: false });
  eq([(await told()).length, (await fares(id)).at(-1)], [1, [28, 'live', 100]], 'switched off: no message, but the page has the price');
  await changeTells(me, id, { price: true });
  eq(before - (await costs()), 100, 'and what the trip costs follows it');

  console.log('Other days, other airports:');
  await prisma.tripFare.deleteMany();
  await prisma.trip.updateMany({ where: { id }, data: { fareKey: '', fareNextAt: 0, paidNextAt: 0 } });
  await forget();
  price = (source, route) => (route.startsWith('OPO') ? 90 : null);
  await from('LIS', 'OPO');
  eq([await look(0, { free: false }), await look(0, { free: false, hours: 2 })], [[`live ${same}`], []], 'one route a day');
  eq(await look(1, { free: false }), ['live OPO-VIE VIE-OPO'], 'nothing from the first airport: the other one the next day');
  eq(await look(2, { free: false }), [], 'then it has a price, and time');
  eq(await look(8, { free: false }), ['live OPO-VIE VIE-OPO'], 'and stays with these flights');
  await changePlan(me, id, 1, plan([alder, birch], 67));
  eq([await look(8, { free: false, hours: 2 }), (await look(9, { free: false })).length], [[], 1], 'other days: no second paid search on the same day');
  await changePlan(me, id, 2, plan([alder, birch]));
  eq(await look(10, { free: false }), [], 'back to the old days: their prices are still there');
  await changePlan(me, id, 3, plan([alder, cedar]));
  await from('LIS');
  price = (_, route) => (route === 'LIS-VIE PRG-LIS' ? 210 : null);
  eq([await look(11), await look(11, { hours: 2 })], [[], ['legs LIS-VIE PRG-LIS']], 'into one city and home from another: one ticket for both, an hour after the change, and nothing to ask the free source');
  eq((await fares(id)).at(-1), [11, 'live', 210], 'with its price');

  console.log('Limits:');
  await prisma.trip.deleteMany({ where: { userId: me } });
  await forget();
  for (let i = 0; i < PAID_FOR_TRIPS + 1; i++) await saveTrip(me, `T${i}`, plan([alder, birch]));
  price = () => 100;
  const many = await look(0, { free: false });
  eq([many.length <= PAID_FOR_TRIPS && many.length >= PAID_FOR_TRIPS - 1, await prisma.trip.count({ where: { userId: me, paidNextAt: 0 } })], [true, PAID_FOR_TRIPS + 1 - many.length], 'no more paid searches a day than trips may have; the others wait');
  await prisma.trip.deleteMany({ where: { userId: me } });
  await forget();
  const gone = (await saveTrip(me, 'Gone', plan([alder, birch])))!.id;
  await deleteTrip(me, gone);
  eq(await look(0), [], 'nothing for a deleted trip');
  await prisma.trip.deleteMany({ where: { userId: me } });
  const failing = (await saveTrip(me, 'Fails', plan([alder, birch])))!.id;
  status = 500;
  await look(0, { free: false });
  status = 200;
  eq([await fares(failing), (await look(0, { free: false, hours: 3 })).length], [[], 0], 'no answer is no price, and is tried the next day');
  eq((await look(1, { free: false })).length, 1, 'then');

  console.log('In the flight job:');
  await prisma.trip.deleteMany({ where: { userId: me } });
  await prisma.userConcert.deleteMany({ where: { userId: me } });
  await forget();
  await prisma.setting.createMany({ data: ['TRAVELPAYOUTS_TOKEN', 'IGNAV_API_KEY'].map((key) => ({ key, value: 'test', valueType: 'string', ...stamps })) });
  await saveTrip(me, 'Job', plan([alder, birch]));
  asked = [];
  const run = await runFlights(await flightKeys());
  const paid = asked.filter((a) => a.source !== 'free');
  eq([run.outcome, run.summary?.includes('saved trips: 1 watched, 2 price(s) found, 0 message(s)'), paid.length], ['DONE', true, 1], 'its concerts, Interested because of it, have no paid search of their own beside the trip’s');
  await prisma.userConcert.updateMany({ where: { userId: me, concertId: alder }, data: { status: 'GOING' } });
  asked = [];
  await runFlights(await flightKeys());
  eq(asked.some((a) => a.source === 'live'), true, 'but one the user is going to does');
}

rules();
watch()
  .catch((e) => {
    failed++;
    console.error(e);
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    console.log(failed ? `\n${failed} failed` : '\nAll passed');
    process.exit(failed ? 1 : 0);
  });
