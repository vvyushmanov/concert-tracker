/**
 * The good weeks a user sees (#218): from the concerts of their list, around their saved trips, and without
 * those they have turned down. What makes a week good is in tests/trip-rules.test.ts.
 *
 *   eval "$(tools/test-db.sh up)" && npx tsx tests/good-weeks.test.ts
 */
import './require-test-db';
import { concertDayKey, DAY_SECONDS as DAY, parseDayKey } from '@/lib/concertDates';
import { setDepartures, setHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';
import { readAddress } from '@/lib/trips/address';
import { getGoodWeeks, parseTurnedDown, takeBack, turnDown, type GoodWeek } from '@/lib/trips/suggestions';

const P = '__test_weeks_';
const now = Date.UTC(2027, 0, 6, 12) / 1000; // a Wednesday, always
const day = (key: string) => parseDayKey(key)!;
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
  const country = await prisma.country.create({ data: { name: `${P}Here`, code: 'x4', ...stamps } });
  made.countries.push(country.id);
  const city = async (name: string, latitude: number, longitude: number) => {
    const { id } = await prisma.cityNormalized.create({ data: { normalizedCity: P + name, countryId: country.id, ...stamps } });
    return (await prisma.cityMapping.create({ data: { originalCity: name, countryId: country.id, cityNormalizedId: id, latitude, longitude, source: 'manual', ...stamps } })).id;
  };
  const [wien, praha] = [await city('Wien', 48.2082, 16.3738), await city('Praha', 50.0755, 14.4378)];
  const show = async (name: string, cityMappingId: number, on: string) => {
    const a = await prisma.artist.create({ data: { name, ...stamps } });
    made.artists.push(a.id);
    for (const userId of [me, other]) await prisma.userArtist.create({ data: { userId, artistId: a.id, playcount: 50, ...stamps } });
    return (await prisma.concert.create({ data: {
      eventName: P + name, eventUrl: `https://test.local/${P}${name}`, dateStart: day(on), dateEnd: day(on), venue: 'Hall', cityMappingId, countryId: country.id,
      performers: '[]', ticketLinks: '[]', ...stamps, artists: { create: { artistId: a.id, isPrimary: true, createdAt: now } },
    } })).id;
  };
  const alder = await show('Alder', wien, '2027-03-16'), birch = await show('Birch', praha, '2027-03-18');
  const cedar = await show('Cedar', wien, '2027-04-13'), dogwood = await show('Dogwood', wien, '2027-04-15');
  const elm = await show('Elm', praha, '2027-04-13'); // the same evening as Cedar
  await show('Soon', wien, '2027-02-16');
  await show('Sooner', wien, '2027-02-18');

  const weeks = async (userId = me) => (await getGoodWeeks(userId, now))?.map((w) => `${concertDayKey(w.out)} ${w.who}`);
  eq(await weeks(), undefined, 'no home city: no weeks');
  for (const userId of [me, other]) {
    await setHome(userId, { name: 'Lisbon, Portugal', lat: 38.7223, lon: -9.1393 });
    await setDepartures(userId, []);
  }

  console.log('\nthe list');
  const [march, april] = ['2027-03-13 Alder,Birch', '2027-04-10 Cedar,Dogwood'];
  eq((await weeks())?.sort(), [march, april], 'two good weeks, none in the next two months');
  const find = async (who: string) => (await getGoodWeeks(me, now))!.find((w) => w.who.includes(who))!;
  const first = await find('Alder');
  eq([first.cities, first.busy.map(concertDayKey), concertDayKey(first.back), first.euros > 560], [['Wien', 'Praha'], ['2027-03-16', '2027-03-18'], '2027-03-21', true], 'its cities, days and price');
  const address = readAddress(new URL(first.href, 'https://test.local').searchParams);
  eq(address, { must: [], length: null, days: { out: first.out, back: first.back }, picks: [alder, birch] }, 'it opens as a plan');

  console.log('\nsaved trips');
  const trip = await prisma.trip.create({ data: { userId: me, name: 'Spring', dayOut: day('2027-03-20'), dayBack: day('2027-03-28'), ...stamps } });
  eq((await weeks())?.includes(march), false, 'not over a saved one');
  eq((await weeks(other))?.includes(march), true, 'of the user’s own');
  await prisma.trip.update({ where: { id: trip.id }, data: { deletedAt: now } });
  eq((await weeks())?.includes(march), true, 'a deleted one leaves its days free');

  console.log('\nturned down');
  const down = (w: GoodWeek) => turnDown(me, { back: w.back, known: w.known }, now);
  const second = await find('Dogwood');
  eq(second.known.sort((a, b) => a - b), [cedar, dogwood, elm], 'all the concerts of its days');
  await down(second);
  eq(await weeks(), [march], 'it is gone, and Elm with Dogwood doesn’t take its place');
  eq((await weeks(other))?.length, 2, 'for this user only');
  let again = await turnDown(me, { back: second.back, known: [...second.known].reverse() }, now);
  eq((await prisma.turnedDownWeek.findMany({ where: { userId: me } })).map((w) => w.id), [again], 'pressed again because the answer was lost: still once');
  await takeBack(me, again);
  const atOnce = await Promise.all(Array.from({ length: 8 }, () => down(second)));
  eq([new Set(atOnce).size, await prisma.turnedDownWeek.count({ where: { userId: me } })], [1, 1], 'in several tabs at once: once, and each can take it back (#295)');
  again = atOnce[0];
  await takeBack(other, again);
  eq(await weeks(), [march], 'nobody else can take that back');
  await prisma.concert.update({ where: { id: cedar }, data: { id: 2_000_000_011 } });
  await prisma.concertAlias.create({ data: { oldId: cedar, concertId: 2_000_000_011, createdAt: now } });
  eq(await weeks(), [march], 'two that are merged are no new concert');
  const fir = await show('Fir', wien, '2027-04-17');
  eq((await weeks())?.sort(), [march, '2027-04-10 Cedar,Dogwood,Fir'], 'it is back when a new one joins it');
  await down(await find('Fir'));
  eq(await weeks(), [march], 'and can be turned down again');
  await prisma.concert.delete({ where: { id: fir } });
  await prisma.turnedDownWeek.deleteMany({ where: { userId: me, id: { not: again } } });
  await takeBack(me, again);
  eq((await weeks())?.sort(), [march, april], 'taken back: it is there again');
  await turnDown(me, { back: day('2027-01-05'), known: [1] }, now);
  await turnDown(me, { back: day('2027-03-21'), known: [1] }, now);
  eq((await prisma.turnedDownWeek.findMany({ where: { userId: me } })).map((w) => concertDayKey(w.dayBack)), ['2027-03-21'], 'weeks that are over are forgotten');

  console.log('\nwhat a browser sends');
  eq(parseTurnedDown({ back: first.back, known: [1, 2] }), { back: first.back, known: [1, 2] }, 'a day and concerts');
  for (const wrong of [null, 7, {}, { back: 1.5, known: [1] }, { back: 2 ** 31, known: [1] }, { back: 1, known: [] }, { back: 1, known: ['1'] }, { back: 1, known: [0] }, { back: 1, known: Array(1001).fill(1) }]) {
    eq(parseTurnedDown(wrong), null, `not ${JSON.stringify(wrong)?.slice(0, 40)}`);
  }
}

run()
  .catch((e) => {
    failed++;
    console.error(e);
  })
  .finally(async () => {
    await prisma.concert.deleteMany({ where: { eventName: { startsWith: P } } });
    await prisma.concertAlias.deleteMany({ where: { concertId: 2_000_000_011 } });
    await prisma.user.deleteMany({ where: { id: { in: made.users } } });
    await prisma.artist.deleteMany({ where: { id: { in: made.artists } } });
    await prisma.cityMapping.deleteMany({ where: { countryId: { in: made.countries } } });
    await prisma.cityNormalized.deleteMany({ where: { countryId: { in: made.countries } } });
    await prisma.country.deleteMany({ where: { id: { in: made.countries } } });
    await prisma.$disconnect();
    console.log(failed ? `\n${failed} failed` : '\nall passed');
    process.exit(failed ? 1 : 0);
  });
