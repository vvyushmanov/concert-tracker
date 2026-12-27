/**
 * Which concerts a trip can be made of, the way to each, and the limits (#216).
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/trip-load.test.ts
 */
import './require-test-db';
import { concertDayKey, DAY_SECONDS as DAY, serverToday } from '@/lib/concertDates';
import { getRates } from '@/lib/exchangeRates';
import { airport } from '@/lib/flights/airports';
import { tripKey } from '@/lib/flights/rules';
import { setDepartures, setHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { readAddress } from '@/lib/trips/address';
import { getTripLimits, setTripLimits } from '@/lib/trips/limits';
import { currentIds, loadTrip, type TripData } from '@/lib/trips/load';
import { DEFAULT_LIMITS } from '@/lib/trips/rules';
import { getTripTeaser } from '@/lib/trips/teaser';

const P = '__test_trip_';
/** A Wednesday, always: which days a trip has depends on the weekday. */
const now = Date.UTC(2027, 0, 6, 12) / 1000;
const today = serverToday(now);
const stamps = { createdAt: now, updatedAt: now };
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}
const made = { users: [] as number[], countries: [] as number[], artists: [] as number[] };

async function run() {
  const user = async (name: string) => {
    const u = await prisma.user.create({ data: { username: P + name, hashedPassword: '', ...stamps } });
    made.users.push(u.id);
    return u.id;
  };
  const [me, other] = [await user('me'), await user('other')];
  const country = async (name: string, code: string) => {
    const c = await prisma.country.create({ data: { name: P + name, code, ...stamps } });
    made.countries.push(c.id);
    return c.id;
  };
  const [here, abroad] = [await country('Here', 'pt'), await country('Abroad', 'x2')];
  await prisma.userActiveCountry.create({ data: { userId: me, countryId: here, createdAt: now } });
  const city = async (name: string, countryId: number, lat: number | null, lon: number | null, spellings = [name]) => {
    const { id } = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId, ...stamps } });
    return Promise.all(spellings.map(async (s) => (await prisma.cityMapping.create({ data: { originalCity: P + s, countryId, cityNormalizedId: id, latitude: lat, longitude: lon, source: 'manual', ...stamps } })).id));
  };
  const [vienna, wien] = await city('Wien', here, 48.2082, 16.3738, ['Vienna', 'Wien']);
  const [evora] = await city('Evora', here, 38.57, -7.91); // 110 km from Lisbon
  const [lisbon] = await city('Lisbon', here, 38.72, -9.14);
  const [sintra] = await city('Sintra', here, 38.8, -9.38);
  const [nowhere] = await city('Nowhere', here, null, null);
  const [paris] = await city('Paris', abroad, 48.8566, 2.3522);

  const artist = async (name: string, by: number | null, favorite = false) => {
    const a = await prisma.artist.create({ data: { name: P + name, ...stamps } });
    made.artists.push(a.id);
    if (by) await prisma.userArtist.create({ data: { userId: by, artistId: a.id, playcount: 50, extraPlays: 7, favorite, ...stamps } });
    return a.id;
  };
  const [mine, theirs] = [await artist('Mine', me, true), await artist('Theirs', other)];
  const show = async (name: string, cityMappingId: number, day: number, artistId = mine, more: { days?: number; delistedAt?: number; tickets?: string } = {}) => {
    const dateStart = today + day * DAY;
    const { countryId } = await prisma.cityMapping.findUniqueOrThrow({ where: { id: cityMappingId } });
    return prisma.concert.create({ data: {
      eventName: P + name, eventUrl: `https://test.local/${P}${name}`, dateStart, dateEnd: dateStart + ((more.days ?? 1) - 1) * DAY, venue: 'Hall', cityMappingId, countryId, delistedAt: more.delistedAt,
      performers: '[]', ticketLinks: more.tickets ?? '[]', ...stamps, artists: { create: { artistId, isPrimary: true, createdAt: now } },
    } });
  };
  const main = await show('main', wien, 60, mine, { tickets: JSON.stringify([{ vendor: 'x', price: '30.5 EUR', url: 'https://test.local/t' }]) });
  const [before, after] = [await show('before', vienna, 37), await show('after', vienna, 83)];
  await show('too-early', wien, 36);
  await show('too-late', wien, 84);
  await show('not-mine', wien, 61, theirs);
  await show('not-my-country', paris, 62);
  await show('home', lisbon, 63);
  await show('no-place', nowhere, 64);
  await show('next-door', sintra, 64);
  const near = await show('near', evora, 65);
  const gone = await show('gone', wien, 66, mine, { delistedAt: now });
  const friends = await show('friends', paris, 90, theirs);
  await prisma.userConcert.create({ data: { userId: other, concertId: main.id, status: 'GOING', notes: 'secret', ...stamps } });

  const load = (query: string) => loadTrip(me, readAddress(new URLSearchParams(query)), now);
  const names = (t: TripData | { problem: string }) => ('problem' in t ? t.problem : t.concerts.map((c) => c.id).sort((a, b) => a - b));
  const ids = (...list: { id: number }[]) => list.map((c) => c.id).sort((a, b) => a - b);

  console.log('\nwithout a home, and concerts nobody can travel to');
  eq(names(await load(`must=${main.id}`)), 'home', 'no home city: no trip');
  await setHome(me, { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 });
  await setDepartures(me, [airport('LIS')!]);
  eq(names(await load('must=999999999')), 'gone', 'no such concert');
  eq(names(await load('')), 'gone', 'nothing at all');
  eq(names(await load(`must=${(await show('today', wien, 0)).id}`)), 'over', 'today');
  eq(names(await load(`must=${(await prisma.concert.findFirstOrThrow({ where: { eventName: `${P}home` } })).id}`)), 'here', 'in the home city');
  eq(names(await load(`must=${(await prisma.concert.findFirstOrThrow({ where: { eventName: `${P}no-place` } })).id}`)), 'nowhere', 'in a city without coordinates');

  console.log('\nwhich concerts');
  const trip = (await load(`must=${main.id}`)) as TripData;
  eq(names(trip), ids(main, before, after, near, gone), '23 days around it, a week more than the longest trip, of my artists and countries, away from home and what is next to it; a vanished one is known, not offered');
  const by = (id: number) => trip.concerts.find((c) => c.id === id)!;
  eq(by(main.id).city.key === by(before.id).city.key, true, 'two spellings are one city');
  eq([by(main.id).status, by(gone.id).delisted], ['NONE', true], 'another user’s mark is not mine');
  eq(by(main.id).acts, [{ id: mine, favorite: true, plays: 57 }], 'who I follow, with all plays');
  eq(by(main.id).ticket, { amount: 30.5, currency: 'EUR' }, 'the lowest ticket');
  const sold = async (...prices: string[]) => {
    await prisma.concert.update({ where: { id: near.id }, data: { ticketLinks: JSON.stringify(prices.map((price, i) => ({ vendor: `Shop ${i}`, price, url: `https://test.local/shop${i}` }))) } });
    return ((await load(`must=${main.id}`)) as TripData).concerts.find((c) => c.id === near.id)!.ticket;
  };
  eq(await sold('900 CZK', '40 EUR', '950 CZK', '36 EUR', '890 CZK'), { amount: 36, currency: 'EUR' }, 'the lowest one in euros, which is what the sum is in, also when most shops sell in another currency');
  eq(await sold('900 CZK', '890 CZK'), { amount: 890, currency: 'CZK' }, 'or what there is');
  eq(JSON.stringify(trip).includes('secret'), false, 'nobody’s notes');
  eq(names(await load(`must=${main.id},${friends.id}`)), ids(main, before, near, gone, friends, await prisma.concert.findFirstOrThrow({ where: { eventName: `${P}too-late` } }), after), 'a friend’s concert abroad, when the address names it, and the days around both');

  const past = await show('past', wien, -2);
  const began = (await load(`must=${past.id}&out=${concertDayKey(today - 3 * DAY)}&back=${concertDayKey(today + 5 * DAY)}&with=${past.id}`)) as TripData;
  eq(names(began), ids(past), 'a trip that has begun keeps its concerts');

  console.log('\nwhat the user is going to');
  const atHome = await prisma.concert.findFirstOrThrow({ where: { eventName: `${P}home` } });
  const elsewhere = await show('elsewhere', paris, 58, theirs);
  await prisma.userConcert.createMany({ data: [atHome, elsewhere].map((c) => ({ userId: me, concertId: c.id, status: 'GOING' as const, ...stamps })) });
  const busy = (await load(`must=${main.id}`)) as TripData;
  eq(busy.rules.going.map((g) => [g.id, g.atHome]), [[elsewhere.id, false], [atHome.id, true]], 'wherever it is, of whatever artist, also at home');
  eq([busy.concerts.some((c) => c.id === elsewhere.id), busy.concerts.some((c) => c.id === atHome.id)], [true, false], 'one away can be a part of the trip');
  await prisma.concert.update({ where: { id: elsewhere.id }, data: { dateEnd: 0 } });
  eq(((await load(`must=${main.id}`)) as TripData).rules.going.map((g) => g.id), [elsewhere.id, atHome.id], 'also one stored with a last day before its first');
  await prisma.concert.update({ where: { id: atHome.id }, data: { dateStart: main.dateStart, dateEnd: main.dateStart } });
  const over = await getTripTeaser(me, main.id, now);
  eq(over.problem ?? over.missed.includes(`${P}Mine in ${P}Lisbon`), true, 'the concert says what the trip would miss');
  await prisma.userConcert.deleteMany({ where: { userId: me } });

  console.log('\nthe way');
  eq([by(main.id).way.by, by(main.id).way.basis, by(main.id).way.from, by(main.id).way.to, by(main.id).way.euros], ['air', 'guess', 'LIS', 'VIE', 87], 'no fare seen: a guess from the distance');
  eq([by(near.id).way.by, by(near.id).way.hours < 2, by(near.id).way.from], ['land', true, null], 'a city next door: by train or bus');
  const [portalegre] = await city('Portalegre', here, 39.29, -7.43); // 160 km from Lisbon, whose airport is the nearest large one
  const inland = await show('inland', portalegre, 64);
  const offer = (c: typeof main, price: number, origin = 'LIS', destination = 'VIE') => prisma.flightOffer.create({ data: {
    concertId: c.id, origin, kind: 'live', tripKey: tripKey(c), nextAt: now + DAY, checkedAt: now, destination, price, outMinutes: 210, backMinutes: 240, outStops: 0, backStops: 0,
    outDay: c.dateStart - DAY, backDay: c.dateStart + DAY, fits: true, pricedAt: now,
  } });
  await offer(after, 200);
  const way = async () => ((await load(`must=${main.id}`)) as TripData).concerts.find((c) => c.id === main.id)!.way;
  eq(await way(), { by: 'air', hours: 4, hoursOut: 3.5, euros: 100, basis: 'fare', from: 'LIS', to: 'VIE', lands: 'at', airportKm: 18, kmFrom: { VIE: 18, BTS: 62, GRZ: 152, LNZ: 162, JCL: 165 }, fareDays: { out: after.dateStart - DAY, back: after.dateStart + DAY }, ahead: 2 }, 'a fare seen for another concert there: half of it, and the longer way');
  const days = (out: number, back: number) => `out=${concertDayKey(today + out * DAY)}&back=${concertDayKey(today + back * DAY)}`;
  const few = (await load(`${days(58, 62)}&with=${main.id}`)) as TripData;
  eq([few.concerts.some((c) => c.id === after.id), few.concerts.find((c) => c.id === main.id)!.way], [false, await way()], 'the same in a plan of a few days, without that other concert');
  const late = await show('late', wien, 117);
  const far = async (query: string) => ((await load(query)) as TripData).concerts.find((c) => c.id === late.id)!.way.basis;
  eq([await far(`${days(115, 120)}&with=${late.id}`), await far(`must=${late.id}`)], ['guess', 'guess'], 'one of more than 30 days before says nothing');
  await prisma.concert.delete({ where: { id: late.id } });
  // Two on one evening, each with a fare; and one between two others
  const [cheaper, dearer] = [await show('cheaper', wien, 140), await show('dearer', wien, 140)];
  const [between, later] = [await show('between', wien, 145), await show('later', wien, 150)];
  await offer(cheaper, 100);
  await offer(dearer, 180);
  await offer(later, 60);
  const spring = (await load(`${days(139, 151)}&with=${between.id}`)) as TripData;
  eq([cheaper, dearer, between].map((c) => spring.concerts.find((o) => o.id === c.id)!.way.euros), [50, 90, 30], 'each its own; between two as near: the cheaper one');
  await prisma.concert.deleteMany({ where: { id: { in: [cheaper, dearer, between, later].map((c) => c.id) } } });
  await offer(main, 140);
  eq((await way()).euros, 70, 'its own fare comes first');

  const flown = async (c: typeof main) => {
    const w = ((await load(`must=${c.id}`)) as TripData).concerts.find((o) => o.id === c.id)!.way;
    return [w.by, w.from, w.to];
  };
  eq(await flown(inland), ['land', null, null], 'a city served by the airport at home: no flight from there to itself');
  await setDepartures(me, [airport('LIS')!, airport('FAO')!, airport('MAD')!]);
  await offer(inland, 60, 'FAO', 'LIS');
  eq(await flown(inland), ['land', null, null], 'nor one from another airport of the user’s back home, also at a price');
  const [madrid] = await city('Madrid', here, 40.4168, -3.7038);
  eq(await flown(await show('madrid', madrid, 64)), ['air', 'LIS', 'MAD'], 'but one to a far city whose airport the user leaves from, too');
  await setHome(me, { name: 'Stockholm, Sweden', lat: 59.3293, lon: 18.0686 });
  await setDepartures(me, [airport('ARN')!, airport('VST')!, airport('NYO')!]);
  eq(((await load(`must=${main.id}`)) as TripData).currencies.home, 'se', 'whose money is offered: the country of the home city');
  await setDepartures(me, [airport('CPH')!, airport('ARN')!]);
  eq(((await load(`must=${main.id}`)) as TripData).currencies.home, 'se', 'also for one who leaves from an airport abroad');
  await setDepartures(me, [airport('ARN')!, airport('VST')!, airport('NYO')!]);
  const [orebro] = await city('Orebro', await country('Sweden', 'se'), 59.2753, 15.2134);
  eq(await flown(await show('orebro', orebro, 64)), ['land', null, null], 'served by another airport at home: no flight there either');
  await setHome(me, { name: 'Palma, Spain', lat: 39.5696, lon: 2.6502 });
  await setDepartures(me, [airport('PMI')!, airport('IBZ')!, airport('MAH')!]);
  const [ibiza] = await city('Ibiza', here, 38.9067, 1.4206);
  eq(await flown(await show('ibiza', ibiza, 64)), ['air', 'PMI', 'IBZ'], 'and one to the next island');
  await setHome(me, { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 });
  await setDepartures(me, [airport('LIS')!]);

  console.log('\nmerged concerts');
  await prisma.concertAlias.create({ data: { oldId: 2_000_000_001, concertId: main.id, createdAt: now } });
  eq(await currentIds([2_000_000_001, main.id, 5]), [main.id, 5], 'an old id is the concert that is left, once');

  console.log('\nlimits');
  eq(await getTripLimits(me), DEFAULT_LIMITS, 'the usual ones at first');
  await setTripLimits(me, { rideHours: 3, maxDays: 9, nightEuros: 40 });
  eq(((await load(`must=${main.id}`)) as TripData).rules, { rideHours: 3, maxDays: 9, nightEuros: 40, rates: await getRates(), nearHours: 4, today, visas: null, going: [] }, 'my own in the plan');
  eq(await getTripLimits(other), DEFAULT_LIMITS, 'and nobody else’s');
  const atOnce = [];
  for (let i = 0; i < 5; i++) {
    await prisma.userSetting.deleteMany({ where: { userId: other, key: 'TRIP_LIMITS' } });
    atOnce.push(...(await Promise.allSettled([3, 4, 5].map((rideHours) => setTripLimits(other, { ...DEFAULT_LIMITS, rideHours })))));
  }
  eq(atOnce.filter((a) => a.status === 'rejected').length, 0, 'the first ones, changed quickly one after another: each is saved');
  await prisma.userSetting.updateMany({ where: { userId: me, key: 'TRIP_LIMITS' }, data: { value: '{"rideHours":7' } });
  eq(await getTripLimits(me), DEFAULT_LIMITS, 'a broken value: the usual ones');

  console.log('\nwhat a concert says');
  const teaser = await getTripTeaser(me, 2_000_000_001, now);
  eq(teaser.problem ?? teaser.href, `/trips/plan?must=${main.id}`, 'the way to the plan');
  eq(teaser.problem ?? (teaser.busy.includes(main.dateStart) && teaser.euros > 0), true, 'its days and a price');
  eq((await getTripTeaser(me, (await show('tomorrow', wien, 1)).id, now)).problem, 'late', 'tomorrow is too late');
  const [melbourne] = await city('Melbourne', here, -37.8136, 144.9631);
  eq((await getTripTeaser(me, (await show('far', melbourne, 2)).id, now)).problem, 'late', 'and so is the day after on the other side of the world');
  const long = await show('long', wien, 100, mine, { days: 20 });
  eq(await getTripTeaser(me, long.id, now), { problem: 'unfit', why: 'The concert doesn’t fit into two weeks' }, 'a festival that is longer than any trip');
  await setTripLimits(me, { rideHours: 6, maxDays: 9, nightEuros: 70 });
  const eight = await show('eight-days', wien, 130, mine, { days: 9 });
  eq(await getTripTeaser(me, eight.id, now), { problem: 'unfit', why: 'The concert doesn’t fit into one week' }, 'or than the user’s limit');
  eq((await getTripTeaser(me, 0, now)).problem, 'gone', 'no concert');
}

run()
  .catch((e) => {
    failed++;
    console.error(e);
  })
  .finally(async () => {
    await prisma.userConcert.deleteMany({ where: { userId: { in: made.users } } });
    await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
    await prisma.user.deleteMany({ where: { id: { in: made.users } } });
    await prisma.artist.deleteMany({ where: { id: { in: made.artists } } });
    await prisma.cityMapping.deleteMany({ where: { countryId: { in: made.countries } } });
    await prisma.cityNormalized.deleteMany({ where: { countryId: { in: made.countries } } });
    await prisma.country.deleteMany({ where: { id: { in: made.countries } } });
    await prisma.$disconnect();
    console.log(failed ? `\n${failed} failed` : '\nall passed');
    process.exit(failed ? 1 : 0);
  });
